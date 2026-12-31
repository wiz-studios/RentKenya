-- Independent, additive landlord finance ledger. No legacy records are migrated or deleted.
-- All writes are serialized per authenticated owner through rk_mutate.
BEGIN;
CREATE TABLE public.rk_properties (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120), location text NOT NULL DEFAULT '' CHECK(length(location)<=120),
 property_type text NOT NULL DEFAULT 'apartment' CHECK(property_type IN ('apartment','house','room','commercial','mixed')),
 address text NOT NULL DEFAULT '' CHECK(length(address)<=240), description text NOT NULL DEFAULT '' CHECK(length(description)<=1000),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(owner_id,id), UNIQUE(owner_id,name)
);
CREATE TABLE public.rk_units (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, property_id uuid NOT NULL,
 label text NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 60),
 asking_rent_minor bigint NOT NULL DEFAULT 0 CHECK(asking_rent_minor BETWEEN 0 AND 1000000000),
 condition text NOT NULL DEFAULT 'available' CHECK(condition IN ('available','maintenance')), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id), UNIQUE(owner_id,property_id,label),
 FOREIGN KEY(owner_id,property_id) REFERENCES public.rk_properties(owner_id,id)
);
CREATE TABLE public.rk_tenants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120), phone text NOT NULL DEFAULT '' CHECK(length(phone)<=40),
 email text NOT NULL DEFAULT '' CHECK(length(email)<=254), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id)
);
CREATE TABLE public.rk_leases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, unit_id uuid NOT NULL, tenant_id uuid NOT NULL,
 start_date date NOT NULL, end_date date, rent_minor bigint NOT NULL CHECK(rent_minor BETWEEN 1 AND 1000000000),
 due_day smallint NOT NULL CHECK(due_day BETWEEN 1 AND 28), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id), CHECK(end_date IS NULL OR end_date>=start_date),
 FOREIGN KEY(owner_id,unit_id) REFERENCES public.rk_units(owner_id,id),
 FOREIGN KEY(owner_id,tenant_id) REFERENCES public.rk_tenants(owner_id,id)
);
CREATE INDEX rk_leases_ownership ON public.rk_leases(owner_id,unit_id,start_date,end_date);
CREATE TABLE public.rk_bills (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, lease_id uuid NOT NULL,
 period date NOT NULL CHECK(extract(day FROM period)=1), due_date date NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 1000000000),
 reference text NOT NULL DEFAULT ('RK-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16))), created_at timestamptz NOT NULL DEFAULT now(),
 voided_at timestamptz, void_reason text,
 CHECK((voided_at IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND length(trim(void_reason)) BETWEEN 3 AND 240)),
 UNIQUE(owner_id,id), UNIQUE(owner_id,reference),
 FOREIGN KEY(owner_id,lease_id) REFERENCES public.rk_leases(owner_id,id)
);
CREATE UNIQUE INDEX rk_bills_active_period ON public.rk_bills(owner_id,lease_id,period) WHERE voided_at IS NULL;
CREATE TABLE public.rk_sources (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id), UNIQUE(owner_id,name)
);
CREATE TABLE public.rk_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, source_id uuid NOT NULL,
 external_id text NOT NULL CHECK(length(trim(external_id)) BETWEEN 1 AND 100),
 booked_date date NOT NULL, reference text NOT NULL CHECK(length(reference)<=120),
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 1000000000),
 reversed_at timestamptz, reversal_reason text, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((reversed_at IS NULL AND reversal_reason IS NULL) OR (reversed_at IS NOT NULL AND length(trim(reversal_reason)) BETWEEN 3 AND 240)),
 UNIQUE(owner_id,id), UNIQUE(owner_id,source_id,external_id),
 FOREIGN KEY(owner_id,source_id) REFERENCES public.rk_sources(owner_id,id)
);
CREATE TABLE public.rk_allocations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, receipt_id uuid NOT NULL, bill_id uuid NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 1000000000), created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(owner_id,receipt_id) REFERENCES public.rk_receipts(owner_id,id),
 FOREIGN KEY(owner_id,bill_id) REFERENCES public.rk_bills(owner_id,id)
);
CREATE INDEX rk_allocations_bill ON public.rk_allocations(owner_id,bill_id);
CREATE INDEX rk_allocations_receipt ON public.rk_allocations(owner_id,receipt_id);
CREATE TABLE public.rk_maintenance (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, unit_id uuid NOT NULL,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120), details text NOT NULL DEFAULT '' CHECK(length(details)<=1000),
 priority text NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','urgent')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved')),
 created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz,
 CHECK((status='resolved')=(resolved_at IS NOT NULL)),
 FOREIGN KEY(owner_id,unit_id) REFERENCES public.rk_units(owner_id,id)
);
CREATE INDEX rk_maintenance_owner_status ON public.rk_maintenance(owner_id,status);
CREATE TABLE public.rk_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL, target_id uuid, detail jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rk_audit_owner_time ON public.rk_audit(owner_id,created_at DESC);

-- Only SELECT is available to logged-in owners. All mutation paths are RPC-only.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['rk_properties','rk_units','rk_tenants','rk_leases','rk_bills','rk_sources','rk_receipts','rk_allocations','rk_maintenance','rk_audit'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated',t);
  EXECUTE format('GRANT SELECT ON public.%I TO authenticated',t);
  EXECUTE format('CREATE POLICY owner_read ON public.%I FOR SELECT TO authenticated USING (owner_id=(SELECT auth.uid()))',t);
 END LOOP;
END $$;

CREATE FUNCTION public.rk_snapshot() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object(
  'properties',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY name) FROM public.rk_properties p WHERE owner_id=auth.uid()),'[]'),
  'units',COALESCE((SELECT jsonb_agg(to_jsonb(u) ORDER BY label) FROM public.rk_units u WHERE owner_id=auth.uid()),'[]'),
  'tenants',COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY name) FROM public.rk_tenants t WHERE owner_id=auth.uid()),'[]'),
  'leases',COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY start_date DESC) FROM public.rk_leases l WHERE owner_id=auth.uid()),'[]'),
  'bills',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY period DESC,reference) FROM public.rk_bills b WHERE owner_id=auth.uid()),'[]'),
  'sources',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY name) FROM public.rk_sources s WHERE owner_id=auth.uid()),'[]'),
  'receipts',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY booked_date DESC,created_at DESC) FROM public.rk_receipts r WHERE owner_id=auth.uid()),'[]'),
  'allocations',COALESCE((SELECT jsonb_agg(to_jsonb(a)) FROM public.rk_allocations a WHERE owner_id=auth.uid()),'[]'),
  'maintenance',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY created_at DESC) FROM public.rk_maintenance m WHERE owner_id=auth.uid()),'[]'),
  'audit',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY created_at DESC,id) FROM (
    SELECT * FROM public.rk_audit WHERE owner_id=auth.uid() ORDER BY created_at DESC,id LIMIT 200
  ) a),'[]')
 )
$$;

-- A single mutation function ensures the same owner-wide serializable lock is taken for each write.
-- CHECKs and composite foreign keys are a second independent boundary.
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 actor uuid := auth.uid(); target uuid; source uuid; unit uuid; tenant uuid; lease uuid; bill uuid; receipt uuid;
 start_on date; end_on date; month_start date; month_end date; first_day date; last_day date; booking date;
 rent bigint; amount bigint; balance bigint; available bigint; allocated bigint; n integer:=0; d integer;
 ref text; ext text; why text; outcome text; result jsonb:='[]'::jsonb; item jsonb; oldrow public.rk_receipts%ROWTYPE;
 b public.rk_bills%ROWTYPE; l public.rk_leases%ROWTYPE; bound_tenant uuid; requested_tenant uuid;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 CASE p_action
 WHEN 'property' THEN
  target:=NULLIF(p_payload->>'id','')::uuid;
  IF target IS NULL THEN
   INSERT INTO public.rk_properties(owner_id,name,location,property_type,address,description) VALUES(actor,trim(p_payload->>'name'),COALESCE(trim(p_payload->>'location'),''),COALESCE(p_payload->>'property_type','apartment'),COALESCE(trim(p_payload->>'address'),''),COALESCE(trim(p_payload->>'description'),'')) RETURNING id INTO target;
  ELSE
   UPDATE public.rk_properties SET name=trim(p_payload->>'name'),location=COALESCE(trim(p_payload->>'location'),''),property_type=COALESCE(p_payload->>'property_type',property_type),address=COALESCE(trim(p_payload->>'address'),address),description=COALESCE(trim(p_payload->>'description'),description) WHERE owner_id=actor AND id=target;
   IF NOT FOUND THEN RAISE EXCEPTION 'Property unavailable'; END IF;
  END IF;
 WHEN 'unit' THEN
  target:=NULLIF(p_payload->>'id','')::uuid;
  IF target IS NULL THEN
   INSERT INTO public.rk_units(owner_id,property_id,label,asking_rent_minor,condition) VALUES(actor,(p_payload->>'property_id')::uuid,trim(p_payload->>'label'),COALESCE((p_payload->>'asking_rent_minor')::bigint,0),COALESCE(p_payload->>'condition','available')) RETURNING id INTO target;
  ELSE
   UPDATE public.rk_units SET label=trim(p_payload->>'label'),asking_rent_minor=COALESCE((p_payload->>'asking_rent_minor')::bigint,asking_rent_minor),condition=COALESCE(p_payload->>'condition',condition) WHERE owner_id=actor AND id=target;
   IF NOT FOUND THEN RAISE EXCEPTION 'Unit unavailable'; END IF;
  END IF;
 WHEN 'tenant' THEN
  target:=NULLIF(p_payload->>'id','')::uuid;
  IF target IS NULL THEN
   INSERT INTO public.rk_tenants(owner_id,name,phone,email) VALUES(actor,trim(p_payload->>'name'),COALESCE(trim(p_payload->>'phone'),''),COALESCE(trim(p_payload->>'email'),'')) RETURNING id INTO target;
  ELSE
   UPDATE public.rk_tenants SET name=trim(p_payload->>'name'),phone=COALESCE(trim(p_payload->>'phone'),''),email=COALESCE(trim(p_payload->>'email'),'') WHERE owner_id=actor AND id=target;
   IF NOT FOUND THEN RAISE EXCEPTION 'Tenant unavailable'; END IF;
  END IF;
 WHEN 'maintenance' THEN
  INSERT INTO public.rk_maintenance(owner_id,unit_id,title,details,priority) VALUES(actor,(p_payload->>'unit_id')::uuid,trim(p_payload->>'title'),COALESCE(trim(p_payload->>'details'),''),COALESCE(p_payload->>'priority','normal')) RETURNING id INTO target;
 WHEN 'maintenance_status' THEN
  target:=(p_payload->>'id')::uuid;
  UPDATE public.rk_maintenance SET status=p_payload->>'status',resolved_at=CASE WHEN p_payload->>'status'='resolved' THEN now() ELSE NULL END WHERE owner_id=actor AND id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance record unavailable'; END IF;
 WHEN 'source' THEN
  INSERT INTO public.rk_sources(owner_id,name) VALUES(actor,trim(p_payload->>'name')) RETURNING id INTO target;
 WHEN 'lease' THEN
  unit:=(p_payload->>'unit_id')::uuid; tenant:=(p_payload->>'tenant_id')::uuid;
  start_on:=(p_payload->>'start_date')::date; end_on:=NULLIF(p_payload->>'end_date','')::date;
  rent:=(p_payload->>'rent_minor')::bigint; d:=(p_payload->>'due_day')::integer;
  IF NOT EXISTS(SELECT 1 FROM public.rk_units WHERE owner_id=actor AND id=unit AND condition='available') THEN RAISE EXCEPTION 'Choose a unit available for leasing'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_leases WHERE owner_id=actor AND unit_id=unit
    AND start_date<=COALESCE(end_on,'infinity'::date) AND COALESCE(end_date,'infinity'::date)>=start_on)
  THEN RAISE EXCEPTION 'Unit already has an overlapping lease'; END IF;
  INSERT INTO public.rk_leases(owner_id,unit_id,tenant_id,start_date,end_date,rent_minor,due_day)
  VALUES(actor,unit,tenant,start_on,end_on,rent,d) RETURNING id INTO target;
 WHEN 'end_lease' THEN
  target:=(p_payload->>'id')::uuid; end_on:=(p_payload->>'end_date')::date;
  SELECT * INTO l FROM public.rk_leases WHERE owner_id=actor AND id=target;
  IF NOT FOUND OR end_on IS NULL OR end_on<l.start_date OR (l.end_date IS NOT NULL AND end_on>l.end_date) THEN RAISE EXCEPTION 'Invalid end date'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_bills WHERE owner_id=actor AND lease_id=target
    AND voided_at IS NULL AND (period+interval '1 month - 1 day')::date>end_on AND (l.end_date IS NULL OR l.end_date>end_on))
  THEN RAISE EXCEPTION 'Existing issued bills extend past that date; resolve the bills before ending the lease'; END IF;
  UPDATE public.rk_leases SET end_date=end_on WHERE owner_id=actor AND id=target;
 WHEN 'generate' THEN
  month_start:=(p_payload->>'period')::date;
  IF month_start IS NULL OR extract(day FROM month_start)<>1 OR month_start>'2100-01-01'::date OR month_start<'2000-01-01'::date THEN RAISE EXCEPTION 'Choose a valid billing month'; END IF;
  month_end:=(month_start+interval '1 month - 1 day')::date;
  FOR l IN SELECT * FROM public.rk_leases WHERE owner_id=actor AND start_date<=month_end AND COALESCE(end_date,'infinity'::date)>=month_start LOOP
   first_day:=greatest(l.start_date,month_start); last_day:=least(COALESCE(l.end_date,month_end),month_end);
   amount:=round(l.rent_minor::numeric*(last_day-first_day+1)/(month_end-month_start+1));
   IF amount>0 THEN
    INSERT INTO public.rk_bills(owner_id,lease_id,period,due_date,amount_minor)
    VALUES(actor,l.id,month_start,greatest(first_day,month_start+(l.due_day-1)),amount) ON CONFLICT(owner_id,lease_id,period) WHERE voided_at IS NULL DO NOTHING;
    IF FOUND THEN n:=n+1; END IF;
   END IF;
  END LOOP;
  INSERT INTO public.rk_audit(owner_id,action,detail) VALUES(actor,p_action,jsonb_build_object('period',month_start,'created',n));
  RETURN jsonb_build_object('created',n);
 WHEN 'void_bill' THEN
  target:=(p_payload->>'bill_id')::uuid; why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide a void reason'; END IF;
  IF EXISTS(SELECT 1 FROM public.rk_allocations a JOIN public.rk_receipts r ON r.owner_id=a.owner_id AND r.id=a.receipt_id WHERE a.owner_id=actor AND a.bill_id=target AND r.reversed_at IS NULL) THEN RAISE EXCEPTION 'Cannot void a bill with active allocations'; END IF;
  UPDATE public.rk_bills SET voided_at=now(),void_reason=why WHERE owner_id=actor AND id=target AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active bill unavailable'; END IF;
 WHEN 'import' THEN
  source:=(p_payload->>'source_id')::uuid;
  IF NOT EXISTS(SELECT 1 FROM public.rk_sources WHERE owner_id=actor AND id=source) THEN RAISE EXCEPTION 'Bank source unavailable'; END IF;
  IF jsonb_typeof(p_payload->'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'rows') NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Import requires 1 to 500 rows'; END IF;
  -- Validate the entire batch before writing any credits. No partial import of malformed inputs.
  FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'rows') LOOP
   IF jsonb_typeof(item)<>'object' OR COALESCE(length(trim(item->>'external_id')),0) NOT BETWEEN 1 AND 100
     OR COALESCE(length(trim(item->>'reference')),0)>120 OR NOT COALESCE((item->>'amount_minor') ~ '^[0-9]+$',false)
     OR NOT COALESCE((item->>'date') ~ '^\d{4}-\d{2}-\d{2}$',false) THEN RAISE EXCEPTION 'Invalid import row'; END IF;
   amount:=(item->>'amount_minor')::bigint; booking:=(item->>'date')::date;
   IF amount NOT BETWEEN 1 AND 1000000000 OR booking>(now() AT TIME ZONE 'Africa/Nairobi')::date THEN RAISE EXCEPTION 'Invalid credit amount or future booking date'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'rows') LOOP
   ext:=trim(item->>'external_id'); ref:=upper(trim(COALESCE(item->>'reference',''))); booking:=(item->>'date')::date; amount:=(item->>'amount_minor')::bigint;
   allocated:=0; bill:=NULL; receipt:=NULL;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'rows') x
    WHERE trim(x->>'external_id')=ext AND ((x->>'date')::date<>booking OR upper(trim(COALESCE(x->>'reference','')))<>ref OR (x->>'amount_minor')::bigint<>amount)) THEN
    outcome:='conflict';
   ELSE
    SELECT * INTO oldrow FROM public.rk_receipts WHERE owner_id=actor AND source_id=source AND external_id=ext;
    IF FOUND THEN
     outcome:=CASE WHEN oldrow.booked_date=booking AND oldrow.reference=ref AND oldrow.amount_minor=amount THEN 'duplicate' ELSE 'conflict' END;
    ELSE
     INSERT INTO public.rk_receipts(owner_id,source_id,external_id,booked_date,reference,amount_minor)
     VALUES(actor,source,ext,booking,ref,amount) RETURNING id INTO receipt;
     SELECT * INTO b FROM public.rk_bills WHERE owner_id=actor AND reference=ref AND voided_at IS NULL;
     IF FOUND THEN
      bill:=b.id;
      SELECT b.amount_minor-COALESCE(sum(a.amount_minor),0) INTO balance FROM public.rk_allocations a JOIN public.rk_receipts r ON r.id=a.receipt_id AND r.owner_id=a.owner_id WHERE a.owner_id=actor AND a.bill_id=b.id AND r.reversed_at IS NULL;
      allocated:=least(amount,greatest(0,balance));
      IF allocated>0 THEN INSERT INTO public.rk_allocations(owner_id,receipt_id,bill_id,amount_minor) VALUES(actor,receipt,bill,allocated); END IF;
     END IF;
     outcome:=CASE WHEN allocated=0 THEN 'unallocated' WHEN allocated=amount AND allocated=balance THEN 'matched' ELSE 'partial' END;
     n:=n+1;
     INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'receipt_import',receipt,jsonb_build_object('source_id',source,'amount_minor',amount,'allocated_minor',allocated,'bill_id',bill));
    END IF;
   END IF;
   result:=result||jsonb_build_array(jsonb_build_object('external_id',ext,'status',outcome,'allocated_minor',allocated,'receipt_id',receipt,'bill_id',bill));
  END LOOP;
  RETURN jsonb_build_object('created',n,'rows',result);
 WHEN 'allocate' THEN
  receipt:=(p_payload->>'receipt_id')::uuid; bill:=(p_payload->>'bill_id')::uuid; amount:=(p_payload->>'amount_minor')::bigint;
  SELECT * INTO oldrow FROM public.rk_receipts WHERE owner_id=actor AND id=receipt AND reversed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active receipt unavailable'; END IF;
  SELECT * INTO b FROM public.rk_bills WHERE owner_id=actor AND id=bill AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bill unavailable'; END IF;
  SELECT tenant_id INTO requested_tenant FROM public.rk_leases WHERE owner_id=actor AND id=b.lease_id;
  SELECT l2.tenant_id INTO bound_tenant FROM public.rk_allocations a JOIN public.rk_bills b2 ON b2.id=a.bill_id AND b2.owner_id=a.owner_id JOIN public.rk_leases l2 ON l2.id=b2.lease_id AND l2.owner_id=b2.owner_id WHERE a.owner_id=actor AND a.receipt_id=receipt LIMIT 1;
  IF bound_tenant IS NULL THEN
   SELECT l2.tenant_id INTO bound_tenant FROM public.rk_bills b2 JOIN public.rk_leases l2 ON l2.id=b2.lease_id AND l2.owner_id=b2.owner_id WHERE b2.owner_id=actor AND b2.reference=oldrow.reference;
  END IF;
  IF bound_tenant IS NOT NULL AND bound_tenant<>requested_tenant THEN RAISE EXCEPTION 'Credit is linked to a different tenant'; END IF;
  SELECT oldrow.amount_minor-COALESCE(sum(amount_minor),0) INTO available FROM public.rk_allocations WHERE owner_id=actor AND receipt_id=receipt;
  SELECT b.amount_minor-COALESCE(sum(a.amount_minor),0) INTO balance FROM public.rk_allocations a JOIN public.rk_receipts r ON r.id=a.receipt_id AND r.owner_id=a.owner_id WHERE a.owner_id=actor AND a.bill_id=bill AND r.reversed_at IS NULL;
  IF amount IS NULL OR amount<=0 OR amount>available OR amount>balance THEN RAISE EXCEPTION 'Allocation exceeds receipt or bill balance'; END IF;
  INSERT INTO public.rk_allocations(owner_id,receipt_id,bill_id,amount_minor) VALUES(actor,receipt,bill,amount) RETURNING id INTO target;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,p_action,target,jsonb_build_object('receipt_id',receipt,'bill_id',bill,'amount_minor',amount));
  RETURN jsonb_build_object('id',target);
 WHEN 'reverse' THEN
  target:=(p_payload->>'receipt_id')::uuid; why:=trim(p_payload->>'reason');
  IF COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Provide a reversal reason'; END IF;
  UPDATE public.rk_receipts SET reversed_at=now(),reversal_reason=why WHERE owner_id=actor AND id=target AND reversed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active receipt unavailable'; END IF;
 ELSE
  RAISE EXCEPTION 'Unknown action';
 END CASE;
 INSERT INTO public.rk_audit(owner_id,action,target_id) VALUES(actor,p_action,target);
 RETURN jsonb_build_object('id',target);
END $$;

REVOKE ALL ON FUNCTION public.rk_snapshot() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_snapshot() TO authenticated;
GRANT EXECUTE ON FUNCTION public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
