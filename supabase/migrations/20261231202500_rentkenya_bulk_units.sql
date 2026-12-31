BEGIN;
-- One atomic batch, using the same owner lock as individual unit edits.
CREATE FUNCTION public.rk_units_bulk(p_property uuid,p_units jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); item jsonb; n integer;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 IF p_property IS NULL OR NOT EXISTS(SELECT 1 FROM public.rk_properties WHERE owner_id=actor AND id=p_property) THEN
  RAISE EXCEPTION 'Property unavailable';
 END IF;
 IF jsonb_typeof(p_units) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Provide a list of units'; END IF;
 n:=jsonb_array_length(p_units);
 IF n NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Add between 1 and 100 units in one batch'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_units) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR jsonb_typeof(item->'label') IS DISTINCT FROM 'string'
    OR COALESCE(length(trim(item->>'label')),0) NOT BETWEEN 1 AND 60
    OR jsonb_typeof(item->'asking_rent_minor') IS DISTINCT FROM 'number'
    OR NOT COALESCE((item->>'asking_rent_minor') ~ '^[0-9]{1,10}$',false)
    OR COALESCE(item->>'condition','') NOT IN ('available','maintenance') THEN
   RAISE EXCEPTION 'Invalid unit label, rent or condition';
  END IF;
  IF (item->>'asking_rent_minor')::bigint>1000000000 THEN RAISE EXCEPTION 'Rent exceeds the permitted amount'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_units) i GROUP BY lower(trim(i->>'label')) HAVING count(*)>1) THEN
  RAISE EXCEPTION 'Duplicate unit labels in the batch';
 END IF;
 IF EXISTS(SELECT 1 FROM public.rk_units u JOIN jsonb_array_elements(p_units) i ON lower(trim(u.label))=lower(trim(i->>'label'))
    WHERE u.owner_id=actor AND u.property_id=p_property) THEN
  RAISE EXCEPTION 'One or more unit labels already exist at this property; refresh the list and try again';
 END IF;
 INSERT INTO public.rk_units(owner_id,property_id,label,asking_rent_minor,condition)
 SELECT actor,p_property,trim(i->>'label'),(i->>'asking_rent_minor')::bigint,i->>'condition' FROM jsonb_array_elements(p_units) i;
 INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'units_bulk',p_property,jsonb_build_object('created',n));
 RETURN jsonb_build_object('created',n);
END $$;
REVOKE ALL ON FUNCTION public.rk_units_bulk(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_units_bulk(uuid,jsonb) TO authenticated;
COMMIT;
