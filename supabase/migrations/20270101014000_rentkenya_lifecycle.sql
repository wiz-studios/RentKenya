BEGIN;
-- Private scheduled rent billing: one active charge per lease/month, never reinstate a voided bill.
CREATE FUNCTION public.rk_generate_rent_internal(p_owner uuid,p_month date,p_as_of date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.rk_leases%ROWTYPE; month_end date; first_day date; last_day date; amount bigint; n integer:=0;
BEGIN
 IF p_month IS NULL OR extract(day FROM p_month)<>1 OR p_month<'2000-01-01' OR p_month>'2100-12-01' OR p_as_of IS NULL OR date_trunc('month',p_as_of)::date<>p_month THEN RAISE EXCEPTION 'Invalid automatic billing month'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
 IF NOT EXISTS(SELECT 1 FROM public.rk_landlord_accounts a JOIN auth.users u ON u.id=a.owner_id WHERE a.owner_id=p_owner AND a.status='approved' AND u.email_confirmed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.rk_platform_admins x WHERE x.user_id=a.owner_id)) THEN RETURN 0; END IF;
 month_end:=(p_month+interval '1 month - 1 day')::date;
 FOR l IN SELECT * FROM public.rk_leases WHERE owner_id=p_owner AND start_date<=p_as_of AND COALESCE(end_date,'infinity'::date)>=p_as_of LOOP
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=p_owner AND lease_id=l.id AND period=p_month AND charge_type='rent') THEN CONTINUE; END IF;
  first_day:=greatest(l.start_date,p_month);last_day:=least(COALESCE(l.end_date,month_end),month_end);
  IF l.first_month_policy='full' AND l.start_date>=p_month AND l.start_date<=month_end THEN amount:=l.rent_minor;
  ELSE amount:=round(l.rent_minor::numeric*(last_day-first_day+1)/(month_end-p_month+1)); END IF;
  IF amount>0 THEN
   INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type)
   VALUES(p_owner,l.id,p_month,greatest(first_day,p_month+(l.due_day-1)),amount,'rent')
   ON CONFLICT(owner_id,lease_id,period) WHERE voided_at IS NULL AND charge_type='rent' DO NOTHING;
   IF FOUND THEN n:=n+1; END IF;
  END IF;
 END LOOP;
 IF n>0 THEN INSERT INTO public.rk_audit(owner_id,action,detail) VALUES(p_owner,'automatic_rent',jsonb_build_object('period',p_month,'created',n)); END IF;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.rk_generate_rent_internal(uuid,date,date) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_daily_rent_billing() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record; local_today date:=(now() AT TIME ZONE 'Africa/Nairobi')::date; total integer:=0;
BEGIN
 FOR r IN SELECT owner_id FROM public.rk_landlord_accounts WHERE status='approved' ORDER BY owner_id LOOP
  total:=total+public.rk_generate_rent_internal(r.owner_id,date_trunc('month',local_today)::date,local_today);
 END LOOP;
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION public.rk_daily_rent_billing() FROM PUBLIC,anon,authenticated;

-- Actual outgoing deposit refund records, separate from incoming rent allocations.
CREATE TABLE public.rk_deposit_refunds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL,lease_id uuid NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 1000000000),
 refunded_on date NOT NULL, method text NOT NULL CHECK(length(trim(method)) BETWEEN 1 AND 100),
 reference text NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 120),
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=500),created_at timestamptz NOT NULL DEFAULT now(),
 voided_at timestamptz,void_reason text,
 CHECK((voided_at IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND length(trim(void_reason)) BETWEEN 3 AND 240)),
 FOREIGN KEY(owner_id,lease_id) REFERENCES public.rk_leases(owner_id,id)
);
CREATE UNIQUE INDEX rk_refunds_active_reference ON public.rk_deposit_refunds(owner_id,reference) WHERE voided_at IS NULL;
CREATE INDEX rk_refunds_lease ON public.rk_deposit_refunds(owner_id,lease_id);
ALTER TABLE public.rk_deposit_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rk_deposit_refunds FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.rk_deposit_refunds TO authenticated;
CREATE POLICY owner_read ON public.rk_deposit_refunds FOR SELECT TO authenticated USING(owner_id=(SELECT auth.uid()) AND (SELECT public.rk_owner_active()));
CREATE OR REPLACE FUNCTION public.rk_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 RETURN public.rk_snapshot_internal() || jsonb_build_object('water_readings',COALESCE(
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY period DESC,created_at DESC) FROM public.rk_water_readings r WHERE owner_id=auth.uid()),'[]'),
  'deposit_refunds',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY refunded_on DESC,created_at DESC) FROM public.rk_deposit_refunds r WHERE owner_id=auth.uid()),'[]'));
END $$;
REVOKE ALL ON FUNCTION public.rk_snapshot() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_snapshot() TO authenticated;

ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_batch_internal;
REVOKE ALL ON FUNCTION public.rk_mutate_batch_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); target uuid; l public.rk_leases%ROWTYPE; amount bigint; received bigint; returned bigint; refunded_on_v date; end_on date; why text; ref text; method_v text; notes_v text; old public.rk_deposit_refunds%ROWTYPE; allocation_v public.rk_allocations%ROWTYPE; source_v public.rk_sources%ROWTYPE; output jsonb; row_v jsonb; revised_rows jsonb:='[]'; receipt_v public.rk_receipts%ROWTYPE; ext text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 CASE p_action
 WHEN 'source' THEN
  IF COALESCE(p_payload->>'id','')='' AND (
   (COALESCE(p_payload->>'kind','other') IN ('bank','mpesa_paybill','mpesa_till','mobile_money') AND COALESCE(trim(p_payload->>'destination'),'')='')
   OR (COALESCE(p_payload->>'kind','other') IN ('bank','mobile_money') AND COALESCE(trim(p_payload->>'provider'),'')='')
  ) THEN RAISE EXCEPTION 'Provide the electronic receiving account and, for bank or mobile money, its provider'; END IF;
  IF COALESCE(p_payload->>'id','')='' AND COALESCE(trim(p_payload->>'destination'),'')<>'' AND EXISTS(
   SELECT 1 FROM public.rk_sources x WHERE x.owner_id=actor AND x.kind=COALESCE(p_payload->>'kind','other')
    AND (trim(x.provider)='' OR COALESCE(trim(p_payload->>'provider'),'')='' OR lower(regexp_replace(trim(x.provider),'[[:space:]]+','','g'))=lower(regexp_replace(trim(COALESCE(p_payload->>'provider','')),'[[:space:]]+','','g')))
    AND lower(regexp_replace(trim(x.destination),'[[:space:]]+','','g'))=lower(regexp_replace(trim(p_payload->>'destination'),'[[:space:]]+','','g'))
  ) THEN RAISE EXCEPTION 'This receiving destination already exists; use or reactivate its payment method'; END IF;
  RETURN public.rk_mutate_batch_internal(p_action,p_payload);
 WHEN 'import' THEN
  SELECT * INTO source_v FROM public.rk_sources WHERE owner_id=actor AND id=(p_payload->>'source_id')::uuid AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active payment method required'; END IF;
  IF jsonb_typeof(p_payload->'rows') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Import requires an array'; END IF;
  IF jsonb_array_length(p_payload->'rows') NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Import requires 1 to 500 rows'; END IF;
  -- Old equivalent sources may exist; never credit the same provider transaction twice across them.
  IF trim(source_v.destination)<>'' AND EXISTS(
   SELECT 1 FROM jsonb_array_elements(p_payload->'rows') x
   JOIN public.rk_receipts r ON r.owner_id=actor AND r.external_id=trim(x->>'external_id') AND r.source_id<>source_v.id
   JOIN public.rk_sources a ON a.owner_id=r.owner_id AND a.id=r.source_id
   WHERE a.kind=source_v.kind AND (trim(a.provider)='' OR trim(source_v.provider)='' OR lower(regexp_replace(trim(a.provider),'[[:space:]]+','','g'))=lower(regexp_replace(trim(source_v.provider),'[[:space:]]+','','g')))
    AND lower(regexp_replace(trim(a.destination),'[[:space:]]+','','g'))=lower(regexp_replace(trim(source_v.destination),'[[:space:]]+','','g'))
  ) THEN RAISE EXCEPTION 'A transaction already exists under another nickname for this receiving destination'; END IF;
  output:=public.rk_mutate_batch_internal(p_action,p_payload);
  FOR row_v IN SELECT value FROM jsonb_array_elements(output->'rows') LOOP
   IF (row_v->>'receipt_id') IS NOT NULL THEN
    SELECT * INTO STRICT receipt_v FROM public.rk_receipts WHERE owner_id=actor AND id=(row_v->>'receipt_id')::uuid;
    row_v:=row_v||jsonb_build_object('remaining_minor',receipt_v.amount_minor-(row_v->>'allocated_minor')::bigint);
    IF (row_v->>'bill_id') IS NOT NULL AND receipt_v.amount_minor>(row_v->>'allocated_minor')::bigint THEN row_v:=row_v||jsonb_build_object('status','overpayment'); END IF;
   END IF;
   revised_rows:=revised_rows||jsonb_build_array(row_v);
  END LOOP;
  RETURN output||jsonb_build_object('rows',revised_rows);
 WHEN 'release_allocation' THEN
  target:=(p_payload->>'id')::uuid;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide an allocation correction reason'; END IF;
  SELECT a.* INTO allocation_v FROM public.rk_allocations a JOIN public.rk_receipts r ON r.owner_id=a.owner_id AND r.id=a.receipt_id WHERE a.owner_id=actor AND a.id=target AND r.reversed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active allocation unavailable'; END IF;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('receipt_id',allocation_v.receipt_id,'bill_id',allocation_v.bill_id,'amount_minor',allocation_v.amount_minor,'reason',why));
  DELETE FROM public.rk_allocations WHERE owner_id=actor AND id=target;
  RETURN jsonb_build_object('id',target);
 WHEN 'end_lease' THEN
  IF p_payload->'retain_issued_charges' IS DISTINCT FROM 'true'::jsonb THEN RETURN public.rk_mutate_batch_internal(p_action,p_payload); END IF;
  target:=(p_payload->>'id')::uuid;end_on:=(p_payload->>'end_date')::date;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Explain why final-month issued charges are retained'; END IF;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND OR end_on IS NULL OR end_on<l.start_date OR (l.end_date IS NOT NULL AND end_on>l.end_date) THEN RAISE EXCEPTION 'Invalid end date'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=target AND voided_at IS NULL AND period>date_trunc('month',end_on)::date)
   THEN RAISE EXCEPTION 'Resolve bills for months after move-out before ending the lease'; END IF;
  UPDATE public.rk_leases SET end_date=end_on WHERE owner_id=actor AND id=target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'end_lease',target,jsonb_build_object('old_end_date',l.end_date,'new_end_date',end_on,'retain_issued_charges',true,'reason',why));
  RETURN jsonb_build_object('id',target);
 WHEN 'record_deposit_refund' THEN
  target:=(p_payload->>'lease_id')::uuid;
  IF jsonb_typeof(p_payload->'amount_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'amount_minor')~'^[0-9]{1,10}$',false) THEN RAISE EXCEPTION 'Enter a valid refund amount'; END IF;
  amount:=(p_payload->>'amount_minor')::bigint;refunded_on_v:=(p_payload->>'refunded_on')::date;
  ref:=upper(trim(p_payload->>'reference'));method_v:=trim(p_payload->>'method');notes_v:=trim(COALESCE(p_payload->>'notes',''));
  IF amount NOT BETWEEN 1 AND 1000000000 OR refunded_on_v IS NULL OR refunded_on_v>(now() AT TIME ZONE 'Africa/Nairobi')::date OR COALESCE(length(ref),0) NOT BETWEEN 1 AND 120 OR COALESCE(length(method_v),0) NOT BETWEEN 1 AND 100 OR length(notes_v)>500 OR p_payload->'confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Confirm the refund was actually paid and provide its details'; END IF;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND OR l.end_date IS NULL OR l.end_date>refunded_on_v THEN RAISE EXCEPTION 'Only ended tenancies can receive a deposit refund'; END IF;
  SELECT * INTO old FROM public.rk_deposit_refunds WHERE owner_id=actor AND reference=ref AND voided_at IS NULL;
  IF FOUND THEN
   IF old.lease_id=target AND old.amount_minor=amount AND old.refunded_on=refunded_on_v AND old.method=method_v AND old.notes=notes_v THEN RETURN jsonb_build_object('id',old.id,'created',false); END IF;
   RAISE EXCEPTION 'Refund reference already used with different details';
  END IF;
  SELECT COALESCE(sum(a.amount_minor),0) INTO received FROM public.rk_allocations a JOIN public.rk_bills b ON b.owner_id=a.owner_id AND b.id=a.bill_id JOIN public.rk_receipts r ON r.owner_id=a.owner_id AND r.id=a.receipt_id WHERE a.owner_id=actor AND b.lease_id=target AND b.charge_type='security_deposit' AND b.voided_at IS NULL AND r.reversed_at IS NULL AND r.booked_date<=refunded_on_v;
  SELECT COALESCE(sum(amount_minor),0) INTO returned FROM public.rk_deposit_refunds WHERE owner_id=actor AND lease_id=target AND voided_at IS NULL;
  IF amount>received-returned THEN RAISE EXCEPTION 'Refund exceeds confirmed deposit funds held'; END IF;
  INSERT INTO public.rk_deposit_refunds(owner_id,lease_id,amount_minor,refunded_on,method,reference,notes) VALUES(actor,target,amount,refunded_on_v,method_v,ref,notes_v) RETURNING id INTO target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('amount_minor',amount,'refunded_on',refunded_on_v,'reference',ref));
  RETURN jsonb_build_object('id',target,'created',true);
 WHEN 'void_deposit_refund' THEN
  target:=(p_payload->>'id')::uuid;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide a correction reason'; END IF;
  UPDATE public.rk_deposit_refunds SET voided_at=now(),void_reason=why WHERE owner_id=actor AND id=target AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active refund record unavailable'; END IF;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('reason',why));
  RETURN jsonb_build_object('id',target);
 ELSE
  RETURN public.rk_mutate_batch_internal(p_action,p_payload);
 END CASE;
END $$;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
