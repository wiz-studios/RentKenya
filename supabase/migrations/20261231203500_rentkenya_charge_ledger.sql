BEGIN;
-- Existing bills retain amounts, references, allocations and status. They are rent by default.
ALTER TABLE public.rk_leases ADD COLUMN first_month_policy text NOT NULL DEFAULT 'prorate' CHECK(first_month_policy IN ('prorate','full'));
ALTER TABLE public.rk_bills
 ADD COLUMN charge_type text NOT NULL DEFAULT 'rent' CHECK(charge_type IN ('rent','security_deposit','water','electricity','service_charge','parking','other')),
 ADD COLUMN charge_description text NOT NULL DEFAULT '' CHECK(length(charge_description)<=240),
 ADD COLUMN charge_request_id uuid,
 ADD CONSTRAINT rk_bills_charge_request_unique UNIQUE(owner_id,charge_request_id);
DROP INDEX public.rk_bills_active_period;
CREATE UNIQUE INDEX rk_bills_active_period ON public.rk_bills(owner_id,lease_id,period) WHERE voided_at IS NULL AND charge_type='rent';

-- Reuse the existing safe mutation implementation for unchanged operations.
ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_platform_internal;
REVOKE ALL ON FUNCTION public.rk_mutate_platform_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); result jsonb; target uuid; request_id uuid; bill_id uuid; v_lease_id uuid;
 policy text; category text; description text; why text;
 month_start date; month_end date; first_day date; last_day date; charge_due date; end_on date;
 amount bigint; n integer:=0; l public.rk_leases%ROWTYPE; existing public.rk_bills%ROWTYPE;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;

 CASE p_action
 WHEN 'lease' THEN
  policy:=COALESCE(p_payload->>'first_month_policy','prorate');
  IF policy NOT IN ('prorate','full') THEN RAISE EXCEPTION 'Choose a first-month billing policy'; END IF;
  result:=public.rk_mutate_platform_internal(p_action,p_payload);
  UPDATE public.rk_leases SET first_month_policy=policy WHERE owner_id=actor AND id=(result->>'id')::uuid;
  RETURN result;
 WHEN 'lease_billing_policy' THEN
  target:=(p_payload->>'id')::uuid;policy:=p_payload->>'first_month_policy';
  IF policy IS NULL OR policy NOT IN ('prorate','full') THEN RAISE EXCEPTION 'Choose a first-month billing policy'; END IF;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lease unavailable'; END IF;
  IF l.first_month_policy=policy THEN RETURN jsonb_build_object('id',target); END IF;
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=target AND charge_type='rent' AND period=date_trunc('month',l.start_date)::date AND voided_at IS NULL) THEN
   RAISE EXCEPTION 'First-month rent already issued. Void an unpaid incorrect bill before changing the policy.';
  END IF;
  UPDATE public.rk_leases SET first_month_policy=policy WHERE owner_id=actor AND id=target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('first_month_policy',policy));
  RETURN jsonb_build_object('id',target);
 WHEN 'generate' THEN
  month_start:=(p_payload->>'period')::date;
  IF month_start IS NULL OR extract(day FROM month_start)<>1 OR month_start>'2100-01-01'::date OR month_start<'2000-01-01'::date THEN RAISE EXCEPTION 'Choose a valid billing month'; END IF;
  month_end:=(month_start+interval '1 month - 1 day')::date;
  FOR l IN SELECT * FROM public.rk_leases WHERE owner_id=actor AND start_date<=month_end AND COALESCE(end_date,'infinity'::date)>=month_start LOOP
   first_day:=greatest(l.start_date,month_start);last_day:=least(COALESCE(l.end_date,month_end),month_end);
   IF l.first_month_policy='full' AND l.start_date>=month_start AND l.start_date<=month_end THEN amount:=l.rent_minor;
   ELSE amount:=round(l.rent_minor::numeric*(last_day-first_day+1)/(month_end-month_start+1)); END IF;
   IF amount>0 THEN
    INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type)
    VALUES(actor,l.id,month_start,greatest(first_day,month_start+(l.due_day-1)),amount,'rent')
    ON CONFLICT(owner_id,lease_id,period) WHERE voided_at IS NULL AND charge_type='rent' DO NOTHING;
    IF FOUND THEN n:=n+1; END IF;
   END IF;
  END LOOP;
  INSERT INTO public.rk_audit(owner_id,action,detail) VALUES(actor,p_action,jsonb_build_object('period',month_start,'created',n));
  RETURN jsonb_build_object('created',n);
 WHEN 'charge' THEN
  category:=p_payload->>'charge_type'; description:=trim(COALESCE(p_payload->>'description',''));
  v_lease_id:=(p_payload->>'lease_id')::uuid;request_id:=(p_payload->>'request_id')::uuid;charge_due:=(p_payload->>'due_date')::date;
  IF category IS NULL OR category NOT IN ('security_deposit','water','electricity','service_charge','parking','other') OR length(description)>240 OR (category='other' AND length(description)<3) THEN RAISE EXCEPTION 'Choose a charge type and describe other charges'; END IF;
  IF request_id IS NULL OR charge_due IS NULL OR charge_due<'2000-01-01'::date OR charge_due>'2100-12-31'::date OR jsonb_typeof(p_payload->'amount_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'amount_minor') ~ '^[0-9]{1,10}$',false) THEN RAISE EXCEPTION 'Invalid charge details'; END IF;
  amount:=(p_payload->>'amount_minor')::bigint;
  IF amount NOT BETWEEN 1 AND 1000000000 THEN RAISE EXCEPTION 'Charge amount must be positive and within the permitted range'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.rk_leases WHERE owner_id=actor AND id=v_lease_id) THEN RAISE EXCEPTION 'Lease unavailable'; END IF;
  SELECT * INTO existing FROM public.rk_bills WHERE owner_id=actor AND charge_request_id=request_id;
  IF FOUND THEN
   IF existing.lease_id<>v_lease_id OR existing.charge_type<>category OR existing.amount_minor<>amount OR existing.due_date<>charge_due OR existing.charge_description<>description THEN RAISE EXCEPTION 'Charge request conflicts with an existing bill'; END IF;
   RETURN jsonb_build_object('id',existing.id,'reference',existing.reference,'created',false);
  END IF;
  INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type,charge_description,charge_request_id)
  VALUES(actor,v_lease_id,date_trunc('month',charge_due)::date,charge_due,amount,category,description,request_id) RETURNING id INTO bill_id;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,bill_id,jsonb_build_object('charge_type',category,'amount_minor',amount));
  RETURN (SELECT jsonb_build_object('id',id,'reference',reference,'created',true) FROM public.rk_bills WHERE owner_id=actor AND id=bill_id);
 WHEN 'end_lease' THEN
  target:=(p_payload->>'id')::uuid;end_on:=(p_payload->>'end_date')::date;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND OR end_on IS NULL OR end_on<l.start_date OR (l.end_date IS NOT NULL AND end_on>l.end_date) THEN RAISE EXCEPTION 'Invalid end date'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=target AND charge_type='rent'
   AND voided_at IS NULL AND (period+interval '1 month - 1 day')::date>end_on AND (l.end_date IS NULL OR l.end_date>end_on))
  THEN RAISE EXCEPTION 'Existing issued rent bills extend past that date; resolve the bills before ending the lease'; END IF;
  UPDATE public.rk_leases SET end_date=end_on WHERE owner_id=actor AND id=target;
  INSERT INTO public.rk_audit(owner_id,action,target_id) VALUES(actor,p_action,target);
  RETURN jsonb_build_object('id',target);
 ELSE
  RETURN public.rk_mutate_platform_internal(p_action,p_payload);
 END CASE;
END $$;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
