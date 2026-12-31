BEGIN;
-- Additive configuration only: existing portfolios, leases and issued bills are untouched.
ALTER TABLE public.rk_properties
 ADD COLUMN monthly_waste_minor bigint NOT NULL DEFAULT 0 CHECK(monthly_waste_minor BETWEEN 0 AND 1000000000),
 ADD COLUMN waste_effective_month date CHECK(waste_effective_month IS NULL OR extract(day FROM waste_effective_month)=1),
 ADD COLUMN water_rate_minor bigint NOT NULL DEFAULT 0 CHECK(water_rate_minor BETWEEN 0 AND 1000000000);
ALTER TABLE public.rk_leases
 ADD COLUMN deposit_minor bigint NOT NULL DEFAULT 0 CHECK(deposit_minor BETWEEN 0 AND 1000000000),
 ADD COLUMN meter_opening_milli bigint CHECK(meter_opening_milli BETWEEN 0 AND 999999999999);
ALTER TABLE public.rk_bills DROP CONSTRAINT rk_bills_charge_type_check;
ALTER TABLE public.rk_bills ADD CONSTRAINT rk_bills_charge_type_check CHECK(charge_type IN ('rent','security_deposit','water','electricity','service_charge','parking','waste','other'));
CREATE UNIQUE INDEX rk_bills_active_waste ON public.rk_bills(owner_id,lease_id,period)
 WHERE voided_at IS NULL AND charge_type='waste';
CREATE TABLE public.rk_water_readings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, lease_id uuid NOT NULL,
 period date NOT NULL CHECK(extract(day FROM period)=1),
 previous_milli bigint NOT NULL CHECK(previous_milli BETWEEN 0 AND 999999999999),
 current_milli bigint NOT NULL CHECK(current_milli BETWEEN 0 AND 999999999999 AND current_milli>=previous_milli),
 rate_minor bigint NOT NULL CHECK(rate_minor BETWEEN 1 AND 1000000000),
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 0 AND 1000000000),
 bill_id uuid, created_at timestamptz NOT NULL DEFAULT now(), voided_at timestamptz, void_reason text,
 CHECK((amount_minor=0)=(bill_id IS NULL)),
 CHECK((voided_at IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND length(trim(void_reason)) BETWEEN 3 AND 240)),
 FOREIGN KEY(owner_id,lease_id) REFERENCES public.rk_leases(owner_id,id),
 FOREIGN KEY(owner_id,bill_id) REFERENCES public.rk_bills(owner_id,id)
);
CREATE UNIQUE INDEX rk_water_readings_active_period ON public.rk_water_readings(owner_id,lease_id,period) WHERE voided_at IS NULL;
ALTER TABLE public.rk_water_readings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rk_water_readings FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.rk_water_readings TO authenticated;
CREATE POLICY owner_read ON public.rk_water_readings FOR SELECT TO authenticated
 USING (owner_id=(SELECT auth.uid()) AND (SELECT public.rk_owner_active()));

CREATE OR REPLACE FUNCTION public.rk_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 RETURN public.rk_snapshot_internal() || jsonb_build_object('water_readings',COALESCE(
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY period DESC,created_at DESC) FROM public.rk_water_readings r WHERE owner_id=auth.uid()),'[]'));
END $$;

-- A fixed fee per tenancy per occupied month; scheduler never recreates a deliberately voided bill.
-- Only approved owners can be billed, under the same owner-wide lock used by other writes.
CREATE FUNCTION public.rk_generate_waste_internal(p_owner uuid,p_month date,p_as_of date,p_reissue boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE count_new integer:=0; month_end date; r record;
BEGIN
 IF p_month IS NULL OR extract(day FROM p_month)<>1 OR p_month<'2000-01-01'::date OR p_month>'2100-01-01'::date THEN RAISE EXCEPTION 'Choose a valid billing month'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
 IF NOT EXISTS(SELECT 1 FROM public.rk_landlord_accounts a JOIN auth.users u ON u.id=a.owner_id WHERE a.owner_id=p_owner AND a.status='approved' AND u.email_confirmed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.rk_platform_admins x WHERE x.user_id=a.owner_id)) THEN RETURN 0; END IF;
 month_end:=(p_month+interval '1 month - 1 day')::date;
 FOR r IN SELECT l.id,l.start_date,l.due_day,p.monthly_waste_minor
  FROM public.rk_leases l JOIN public.rk_units u ON u.owner_id=l.owner_id AND u.id=l.unit_id
  JOIN public.rk_properties p ON p.owner_id=u.owner_id AND p.id=u.property_id
  WHERE l.owner_id=p_owner AND p.monthly_waste_minor>0 AND p.waste_effective_month<=p_month
  AND l.start_date<=month_end AND COALESCE(l.end_date,'infinity'::date)>=p_month
  AND (p_as_of IS NULL OR (l.start_date<=p_as_of AND COALESCE(l.end_date,'infinity'::date)>=p_as_of))
 LOOP
  IF NOT p_reissue AND EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=p_owner AND lease_id=r.id AND period=p_month AND charge_type='waste') THEN CONTINUE; END IF;
  INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type,charge_description)
  VALUES(p_owner,r.id,p_month,greatest(r.start_date,p_month+(r.due_day-1)),r.monthly_waste_minor,'waste','Monthly property waste fee')
  ON CONFLICT(owner_id,lease_id,period) WHERE voided_at IS NULL AND charge_type='waste' DO NOTHING;
  IF FOUND THEN count_new:=count_new+1; END IF;
 END LOOP;
 IF count_new>0 THEN INSERT INTO public.rk_audit(owner_id,action,detail) VALUES(p_owner,'generate_waste',jsonb_build_object('period',p_month,'created',count_new)); END IF;
 RETURN count_new;
END $$;
REVOKE ALL ON FUNCTION public.rk_generate_waste_internal(uuid,date,date,boolean) FROM PUBLIC,anon,authenticated;

-- Only the database scheduler/owner invokes this, never a public or authenticated client.
CREATE FUNCTION public.rk_daily_waste_billing() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record; today_eat date:=(now() AT TIME ZONE 'Africa/Nairobi')::date; total integer:=0;
BEGIN
 FOR r IN SELECT owner_id FROM public.rk_landlord_accounts WHERE status='approved' ORDER BY owner_id LOOP
  total:=total+public.rk_generate_waste_internal(r.owner_id,date_trunc('month',today_eat)::date,today_eat,false);
 END LOOP;
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION public.rk_daily_waste_billing() FROM PUBLIC,anon,authenticated;

ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_charge_internal;
REVOKE ALL ON FUNCTION public.rk_mutate_charge_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); result jsonb; target uuid; lease_id_v uuid; bill_id_v uuid; reading_id uuid;
 today_eat date:=(now() AT TIME ZONE 'Africa/Nairobi')::date; this_month date:=date_trunc('month',today_eat)::date;
 period_v date; due_v date; waste_v bigint; rate_v bigint; deposit_v bigint; opening_v bigint;
 previous_v bigint; current_v bigint; expected_v bigint; amount_v bigint; n integer; why text;
 l public.rk_leases%ROWTYPE; prop public.rk_properties%ROWTYPE; reading public.rk_water_readings%ROWTYPE;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 CASE p_action
 WHEN 'property' THEN
  -- Existing clients that omit new fields leave configuration unchanged.
  IF p_payload ? 'monthly_waste_minor' AND (jsonb_typeof(p_payload->'monthly_waste_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'monthly_waste_minor')~'^[0-9]{1,10}$',false)) THEN RAISE EXCEPTION 'Invalid monthly waste fee'; END IF;
  IF p_payload ? 'water_rate_minor' AND (jsonb_typeof(p_payload->'water_rate_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'water_rate_minor')~'^[0-9]{1,10}$',false)) THEN RAISE EXCEPTION 'Invalid water rate'; END IF;
  result:=public.rk_mutate_charge_internal(p_action,p_payload);target:=(result->>'id')::uuid;
  SELECT * INTO prop FROM public.rk_properties WHERE owner_id=actor AND id=target;
  waste_v:=COALESCE((p_payload->>'monthly_waste_minor')::bigint,prop.monthly_waste_minor);
  rate_v:=COALESCE((p_payload->>'water_rate_minor')::bigint,prop.water_rate_minor);
  UPDATE public.rk_properties SET monthly_waste_minor=waste_v,water_rate_minor=rate_v,
   waste_effective_month=CASE WHEN waste_v<>prop.monthly_waste_minor THEN this_month ELSE prop.waste_effective_month END
   WHERE owner_id=actor AND id=target;
  IF waste_v<>prop.monthly_waste_minor OR rate_v<>prop.water_rate_minor THEN
   INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'property_charge_settings',target,
    jsonb_build_object('monthly_waste_minor',waste_v,'water_rate_minor',rate_v));
  END IF;
  RETURN result;
 WHEN 'lease' THEN
  IF p_payload ? 'deposit_minor' AND (jsonb_typeof(p_payload->'deposit_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'deposit_minor')~'^[0-9]{1,10}$',false)) THEN RAISE EXCEPTION 'Invalid deposit amount'; END IF;
  IF p_payload ? 'meter_opening_milli' AND p_payload->'meter_opening_milli'<>'null'::jsonb AND (jsonb_typeof(p_payload->'meter_opening_milli') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'meter_opening_milli')~'^[0-9]{1,12}$',false)) THEN RAISE EXCEPTION 'Invalid opening meter reading'; END IF;
  deposit_v:=COALESCE((p_payload->>'deposit_minor')::bigint,0);
  opening_v:=(p_payload->>'meter_opening_milli')::bigint;
  result:=public.rk_mutate_charge_internal(p_action,p_payload);target:=(result->>'id')::uuid;
  UPDATE public.rk_leases SET deposit_minor=deposit_v,meter_opening_milli=opening_v WHERE owner_id=actor AND id=target RETURNING * INTO l;
  IF deposit_v>0 THEN
   INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type,charge_description)
   VALUES(actor,target,date_trunc('month',l.start_date)::date,l.start_date,deposit_v,'security_deposit','Move-in refundable deposit') RETURNING id INTO bill_id_v;
   INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'lease_deposit',bill_id_v,jsonb_build_object('amount_minor',deposit_v,'lease_id',target));
  END IF;
  PERFORM public.rk_generate_waste_internal(actor,this_month,today_eat,false);
  RETURN result||jsonb_build_object('deposit_bill_id',bill_id_v);
 WHEN 'generate' THEN
  result:=public.rk_mutate_charge_internal(p_action,p_payload);
  period_v:=(p_payload->>'period')::date;
  n:=public.rk_generate_waste_internal(actor,period_v,NULL,false);
  RETURN result||jsonb_build_object('waste_created',n);
 WHEN 'water_reading' THEN
  lease_id_v:=(p_payload->>'lease_id')::uuid;period_v:=(p_payload->>'period')::date;due_v:=(p_payload->>'due_date')::date;
  IF period_v IS NULL OR extract(day FROM period_v)<>1 OR period_v<'2000-01-01' OR period_v>this_month
   OR due_v IS NULL OR due_v<period_v OR due_v>'2100-12-31' THEN RAISE EXCEPTION 'Choose a valid meter month and due date'; END IF;
  IF jsonb_typeof(p_payload->'previous_milli') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'previous_milli')~'^[0-9]{1,12}$',false)
   OR jsonb_typeof(p_payload->'current_milli') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'current_milli')~'^[0-9]{1,12}$',false)
   OR jsonb_typeof(p_payload->'expected_rate_minor') IS DISTINCT FROM 'number' OR NOT COALESCE((p_payload->>'expected_rate_minor')~'^[0-9]{1,10}$',false)
   THEN RAISE EXCEPTION 'Invalid meter reading or water rate'; END IF;
  previous_v:=(p_payload->>'previous_milli')::bigint;current_v:=(p_payload->>'current_milli')::bigint;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=lease_id_v;
  IF NOT FOUND OR l.start_date>(period_v+interval '1 month - 1 day')::date OR COALESCE(l.end_date,'infinity'::date)<period_v THEN RAISE EXCEPTION 'Lease was not occupied during this billing month'; END IF;
  SELECT p.* INTO prop FROM public.rk_properties p JOIN public.rk_units u ON u.owner_id=p.owner_id AND u.property_id=p.id WHERE u.owner_id=actor AND u.id=l.unit_id;
  rate_v:=prop.water_rate_minor;
  IF COALESCE(rate_v,0)=0 THEN RAISE EXCEPTION 'Set the property water rate first'; END IF;
  IF rate_v<>(p_payload->>'expected_rate_minor')::bigint THEN RAISE EXCEPTION 'Water rate changed; refresh before billing'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_water_readings WHERE owner_id=actor AND lease_id=lease_id_v AND period>=period_v AND voided_at IS NULL) THEN RAISE EXCEPTION 'A reading already exists for this or a later month'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=lease_id_v AND period=period_v AND charge_type='water' AND voided_at IS NULL) THEN RAISE EXCEPTION 'Water already billed for this month'; END IF;
  SELECT current_milli INTO expected_v FROM public.rk_water_readings WHERE owner_id=actor AND lease_id=lease_id_v AND period<period_v AND voided_at IS NULL ORDER BY period DESC LIMIT 1;
  expected_v:=COALESCE(expected_v,l.meter_opening_milli);
  IF expected_v IS NOT NULL AND previous_v<>expected_v THEN RAISE EXCEPTION 'Previous reading does not match the last recorded reading'; END IF;
  IF current_v<previous_v THEN RAISE EXCEPTION 'Current reading cannot be below previous reading'; END IF;
  amount_v:=round((current_v-previous_v)::numeric*rate_v/1000);
  IF amount_v>1000000000 THEN RAISE EXCEPTION 'Calculated water charge exceeds permitted maximum'; END IF;
  IF amount_v>0 THEN
   INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor,charge_type,charge_description)
   VALUES(actor,lease_id_v,period_v,due_v,amount_v,'water',format('%s m³ × KES %s/m³',((current_v-previous_v)::numeric/1000)::numeric(15,3),(rate_v::numeric/100)::numeric(12,2))) RETURNING id INTO bill_id_v;
  END IF;
  INSERT INTO public.rk_water_readings(owner_id,lease_id,period,previous_milli,current_milli,rate_minor,amount_minor,bill_id)
   VALUES(actor,lease_id_v,period_v,previous_v,current_v,rate_v,amount_v,bill_id_v) RETURNING id INTO reading_id;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,reading_id,
   jsonb_build_object('lease_id',lease_id_v,'period',period_v,'previous_milli',previous_v,'current_milli',current_v,'rate_minor',rate_v,'amount_minor',amount_v));
  RETURN jsonb_build_object('id',reading_id,'bill_id',bill_id_v,'amount_minor',amount_v);
 WHEN 'void_water_reading' THEN
  target:=(p_payload->>'id')::uuid;why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide a void reason'; END IF;
  SELECT * INTO reading FROM public.rk_water_readings WHERE owner_id=actor AND id=target AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active water reading unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_water_readings WHERE owner_id=actor AND lease_id=reading.lease_id AND period>reading.period AND voided_at IS NULL) THEN RAISE EXCEPTION 'Void the latest reading first'; END IF;
  IF reading.bill_id IS NOT NULL THEN PERFORM public.rk_mutate_charge_internal('void_bill',jsonb_build_object('bill_id',reading.bill_id,'reason',why)); END IF;
  UPDATE public.rk_water_readings SET voided_at=now(),void_reason=why WHERE owner_id=actor AND id=target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('reason',why));
  RETURN jsonb_build_object('id',target);
 WHEN 'void_bill' THEN
  SELECT * INTO reading FROM public.rk_water_readings WHERE owner_id=actor AND bill_id=(p_payload->>'bill_id')::uuid AND voided_at IS NULL;
  IF FOUND THEN RETURN public.rk_mutate('void_water_reading',jsonb_build_object('id',reading.id,'reason',p_payload->>'reason')); END IF;
  RETURN public.rk_mutate_charge_internal(p_action,p_payload);
 WHEN 'end_lease' THEN
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=(p_payload->>'id')::uuid AND voided_at IS NULL AND charge_type IN ('waste','water') AND period>(p_payload->>'end_date')::date)
  THEN RAISE EXCEPTION 'Resolve water or waste bills issued for a later month before ending the lease'; END IF;
  RETURN public.rk_mutate_charge_internal(p_action,p_payload);
 WHEN 'charge' THEN
  IF p_payload->>'charge_type'='security_deposit' AND EXISTS(SELECT 1 FROM public.rk_leases ls JOIN public.rk_bills b ON b.owner_id=ls.owner_id AND b.lease_id=ls.id WHERE ls.owner_id=actor AND ls.id=(p_payload->>'lease_id')::uuid AND ls.deposit_minor>0 AND b.charge_type='security_deposit' AND b.voided_at IS NULL AND b.charge_request_id IS NULL)
  THEN RAISE EXCEPTION 'Move-in deposit has already been billed'; END IF;
  IF p_payload->>'charge_type'='water' AND EXISTS(SELECT 1 FROM public.rk_water_readings WHERE owner_id=actor AND lease_id=(p_payload->>'lease_id')::uuid AND period=date_trunc('month',(p_payload->>'due_date')::date)::date AND voided_at IS NULL)
  THEN RAISE EXCEPTION 'A meter reading already exists for this billing month'; END IF;
  -- Metered water must be billed via readings, not an additional manual charge.
  IF p_payload->>'charge_type'='water' AND EXISTS(SELECT 1 FROM public.rk_leases ls JOIN public.rk_units u ON u.owner_id=ls.owner_id AND u.id=ls.unit_id JOIN public.rk_properties p ON p.owner_id=u.owner_id AND p.id=u.property_id WHERE ls.owner_id=actor AND ls.id=(p_payload->>'lease_id')::uuid AND p.water_rate_minor>0)
  THEN RAISE EXCEPTION 'Use metered water billing for this property'; END IF;
  RETURN public.rk_mutate_charge_internal(p_action,p_payload);
 ELSE
  RETURN public.rk_mutate_charge_internal(p_action,p_payload);
 END CASE;
END $$;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
