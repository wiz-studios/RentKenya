BEGIN;
-- One submission for multiple occupied tenancies; any invalid row rolls the entire submission back.
ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_movein_internal;
REVOKE ALL ON FUNCTION public.rk_mutate_movein_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid();item jsonb;result jsonb; p_period date; ids uuid[]:=ARRAY[]::uuid[]; lease_id_v uuid; n integer:=0; billed integer:=0; amount bigint:=0;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 IF p_action<>'water_readings_batch' THEN RETURN public.rk_mutate_movein_internal(p_action,p_payload); END IF;
 p_period:=(p_payload->>'period')::date;
 IF p_period IS NULL OR extract(day FROM p_period)<>1 OR p_period>date_trunc('month',now() AT TIME ZONE 'Africa/Nairobi')::date OR p_period<'2000-01-01' THEN RAISE EXCEPTION 'Choose a valid current or past billing month'; END IF;
 IF jsonb_typeof(p_payload->'readings') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Supply an array of water readings'; END IF;
 IF jsonb_array_length(p_payload->'readings') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Supply 1–200 readings'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'readings') LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR (item->>'period')::date IS DISTINCT FROM p_period THEN RAISE EXCEPTION 'Every reading must use the selected billing month'; END IF;
  lease_id_v:=(item->>'lease_id')::uuid;
  IF lease_id_v IS NULL OR lease_id_v=ANY(ids) THEN RAISE EXCEPTION 'Duplicate or missing tenancy in batch'; END IF;
  ids:=array_append(ids,lease_id_v);
  result:=public.rk_mutate_movein_internal('water_reading',item);
  n:=n+1;amount:=amount+(result->>'amount_minor')::bigint;
  IF (result->>'bill_id') IS NOT NULL THEN billed:=billed+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('recorded',n,'bills_created',billed,'amount_minor',amount);
END $$;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
