BEGIN;
-- Safe correction workflow: owner-scoped, audited, and no changes to settled or partially paid bills.
ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_recurring_internal;
REVOKE ALL ON FUNCTION public.rk_mutate_recurring_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid();target uuid;why text;rent_v bigint;due_day_v integer;amount_v bigint;
 due_v date; first_day date;last_day date;month_end date; changed integer:=0; protected integer:=0;
 l public.rk_leases%ROWTYPE; b public.rk_bills%ROWTYPE;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;

 CASE p_action
 WHEN 'lease_terms' THEN
  target:=(p_payload->>'id')::uuid;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide a correction reason'; END IF;
  IF jsonb_typeof(p_payload->'rent_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'rent_minor')~'^[0-9]{1,10}$',false)
   OR jsonb_typeof(p_payload->'due_day') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'due_day')~'^[0-9]{1,2}$',false)
   OR (p_payload ? 'adjust_unpaid' AND jsonb_typeof(p_payload->'adjust_unpaid') IS DISTINCT FROM 'boolean') THEN RAISE EXCEPTION 'Invalid lease amount or due day'; END IF;
  rent_v:=(p_payload->>'rent_minor')::bigint;due_day_v:=(p_payload->>'due_day')::integer;
  IF rent_v NOT BETWEEN 1 AND 1000000000 OR due_day_v NOT BETWEEN 1 AND 28 THEN RAISE EXCEPTION 'Enter valid rent and due day'; END IF;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lease unavailable'; END IF;
  UPDATE public.rk_leases SET rent_minor=rent_v,due_day=due_day_v WHERE owner_id=actor AND id=target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,
   jsonb_build_object('old_rent_minor',l.rent_minor,'new_rent_minor',rent_v,'old_due_day',l.due_day,'new_due_day',due_day_v,'reason',why));
  IF COALESCE((p_payload->>'adjust_unpaid')::boolean,false) THEN
   FOR b IN SELECT * FROM public.rk_bills WHERE owner_id=actor AND lease_id=target AND charge_type='rent' AND voided_at IS NULL LOOP
    IF EXISTS(SELECT 1 FROM public.rk_allocations a JOIN public.rk_receipts r ON r.owner_id=a.owner_id AND r.id=a.receipt_id WHERE a.owner_id=actor AND a.bill_id=b.id AND r.reversed_at IS NULL) THEN protected:=protected+1;CONTINUE; END IF;
    month_end:=(b.period+interval '1 month - 1 day')::date;first_day:=greatest(l.start_date,b.period);last_day:=least(COALESCE(l.end_date,month_end),month_end);
    IF first_day>last_day THEN CONTINUE; END IF;
    IF l.first_month_policy='full' AND l.start_date>=b.period AND l.start_date<=month_end THEN amount_v:=rent_v;
    ELSE amount_v:=round(rent_v::numeric*(last_day-first_day+1)/(month_end-b.period+1)); END IF;
    -- Amount can round to zero for tiny prorated rent; retain the bill and let the landlord void it.
    due_v:=greatest(first_day,b.period+(due_day_v-1));
    IF amount_v<=0 OR (amount_v=b.amount_minor AND due_v=b.due_date) THEN CONTINUE; END IF;
    UPDATE public.rk_bills SET amount_minor=amount_v,due_date=due_v WHERE owner_id=actor AND id=b.id;
    INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'correct_bill_amount',b.id,
     jsonb_build_object('old_amount_minor',b.amount_minor,'new_amount_minor',amount_v,'old_due_date',b.due_date,'new_due_date',due_v,'reason',why,'source','lease_terms'));
    changed:=changed+1;
   END LOOP;
  END IF;
  RETURN jsonb_build_object('id',target,'bills_corrected',changed,'bills_protected',protected);
 WHEN 'correct_bill_amount' THEN
  target:=(p_payload->>'bill_id')::uuid;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 OR jsonb_typeof(p_payload->'amount_minor') IS DISTINCT FROM 'number'
    OR NOT COALESCE((p_payload->>'amount_minor')~'^[0-9]{1,10}$',false) THEN RAISE EXCEPTION 'Enter a valid amount and correction reason'; END IF;
  amount_v:=(p_payload->>'amount_minor')::bigint;
  IF amount_v NOT BETWEEN 1 AND 1000000000 THEN RAISE EXCEPTION 'Charge amount must be positive and within the permitted range'; END IF;
  SELECT * INTO b FROM public.rk_bills WHERE owner_id=actor AND id=target AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active bill unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_allocations a JOIN public.rk_receipts r ON r.owner_id=a.owner_id AND r.id=a.receipt_id WHERE a.owner_id=actor AND a.bill_id=target AND r.reversed_at IS NULL)
   THEN RAISE EXCEPTION 'Cannot change a bill with active payments; resolve the payment first'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_water_readings WHERE owner_id=actor AND bill_id=target AND voided_at IS NULL)
   THEN RAISE EXCEPTION 'Correct the latest meter reading instead of overriding the calculated water charge'; END IF;
  IF amount_v<>b.amount_minor THEN
   UPDATE public.rk_bills SET amount_minor=amount_v WHERE owner_id=actor AND id=target;
   IF b.charge_type='security_deposit' AND b.charge_request_id IS NULL AND b.charge_description='Move-in refundable deposit' THEN
    UPDATE public.rk_leases SET deposit_minor=amount_v WHERE owner_id=actor AND id=b.lease_id;
   END IF;
   INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('old_amount_minor',b.amount_minor,'new_amount_minor',amount_v,'reason',why,'reference',b.reference));
  END IF;
  RETURN jsonb_build_object('id',target,'reference',b.reference);
 ELSE
  RETURN public.rk_mutate_recurring_internal(p_action,p_payload);
 END CASE;
END $$;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
