BEGIN;
-- Role and account state are database-owned, never read from user-editable JWT metadata.
CREATE TABLE public.rk_landlord_accounts (
 owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','suspended')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.rk_platform_admins (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.rk_platform_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 target_id uuid NOT NULL REFERENCES auth.users(id),
 old_status text NOT NULL, new_status text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 240),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rk_landlord_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rk_platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rk_platform_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rk_landlord_accounts,public.rk_platform_admins,public.rk_platform_audit FROM PUBLIC,anon,authenticated;
-- Preserve existing portfolios. Existing owners with real records are already approved.
INSERT INTO public.rk_landlord_accounts(owner_id,status)
SELECT DISTINCT owner_id,'approved' FROM public.rk_properties ON CONFLICT DO NOTHING;

CREATE FUNCTION public.rk_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.rk_platform_admins a JOIN auth.users u ON u.id=a.user_id WHERE a.user_id=auth.uid() AND u.email_confirmed_at IS NOT NULL)
$$;
CREATE FUNCTION public.rk_owner_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT NOT public.rk_is_admin() AND EXISTS(SELECT 1 FROM public.rk_landlord_accounts a JOIN auth.users u ON u.id=a.owner_id WHERE a.owner_id=auth.uid() AND a.status='approved' AND u.email_confirmed_at IS NOT NULL)
$$;
CREATE FUNCTION public.rk_account() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); state text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=actor AND email_confirmed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Verified account required' USING ERRCODE='42501';
 END IF;
 IF public.rk_is_admin() THEN RETURN jsonb_build_object('role','admin','status','approved'); END IF;
 INSERT INTO public.rk_landlord_accounts(owner_id) VALUES(actor) ON CONFLICT DO NOTHING;
 SELECT status INTO state FROM public.rk_landlord_accounts WHERE owner_id=actor;
 RETURN jsonb_build_object('role','landlord','status',state);
END $$;

-- Platform view includes account identities + operational counts only; no resident identifiers, bills, receipts or payment destinations.
CREATE FUNCTION public.rk_admin_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.rk_is_admin() THEN RAISE EXCEPTION 'Platform administrator required' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object(
  'counts',jsonb_build_object(
   'landlords',(SELECT count(*) FROM public.rk_landlord_accounts a WHERE NOT EXISTS(SELECT 1 FROM public.rk_platform_admins p WHERE p.user_id=a.owner_id)),
   'approved',(SELECT count(*) FROM public.rk_landlord_accounts a WHERE a.status='approved' AND NOT EXISTS(SELECT 1 FROM public.rk_platform_admins p WHERE p.user_id=a.owner_id)),
   'pending',(SELECT count(*) FROM public.rk_landlord_accounts a WHERE a.status='pending' AND NOT EXISTS(SELECT 1 FROM public.rk_platform_admins p WHERE p.user_id=a.owner_id)),
   'suspended',(SELECT count(*) FROM public.rk_landlord_accounts a WHERE a.status='suspended' AND NOT EXISTS(SELECT 1 FROM public.rk_platform_admins p WHERE p.user_id=a.owner_id)),
   'properties',(SELECT count(*) FROM public.rk_properties),
   'units',(SELECT count(*) FROM public.rk_units),
   'active_leases',(SELECT count(*) FROM public.rk_leases WHERE start_date<=current_date AND COALESCE(end_date,'infinity'::date)>=current_date)
  ),
  'landlords',COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.created_at DESC) FROM (
   SELECT a.owner_id,u.email,a.status,a.created_at,a.updated_at,
    (SELECT count(*) FROM public.rk_properties p WHERE p.owner_id=a.owner_id) AS properties,
    (SELECT count(*) FROM public.rk_units x WHERE x.owner_id=a.owner_id) AS units
   FROM public.rk_landlord_accounts a JOIN auth.users u ON u.id=a.owner_id
   WHERE NOT EXISTS(SELECT 1 FROM public.rk_platform_admins p WHERE p.user_id=a.owner_id)
   ORDER BY a.created_at DESC LIMIT 1000
  ) l),'[]'::jsonb),
  'audit',COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC) FROM (
   SELECT a.id, a.created_at, a.old_status, a.new_status, a.reason, u.email AS landlord_email
   FROM public.rk_platform_audit a JOIN auth.users u ON u.id=a.target_id ORDER BY a.created_at DESC LIMIT 100
  ) h),'[]'::jsonb)
 );
END $$;
CREATE FUNCTION public.rk_admin_status(p_owner uuid,p_status text,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); old text; why text:=trim(p_reason);
BEGIN
 IF NOT public.rk_is_admin() THEN RAISE EXCEPTION 'Platform administrator required' USING ERRCODE='42501'; END IF;
 IF p_owner IS NULL OR actor=p_owner OR EXISTS(SELECT 1 FROM public.rk_platform_admins WHERE user_id=p_owner) THEN
  RAISE EXCEPTION 'Cannot change administrator access' USING ERRCODE='42501';
 END IF;
 IF p_status IS NULL OR p_status NOT IN ('approved','suspended') OR COALESCE(length(why),0) NOT BETWEEN 3 AND 240 THEN RAISE EXCEPTION 'Choose an account status and provide a reason'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
 SELECT status INTO old FROM public.rk_landlord_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Landlord account unavailable'; END IF;
 IF old=p_status THEN RETURN jsonb_build_object('status',old,'changed',false); END IF;
 UPDATE public.rk_landlord_accounts SET status=p_status,updated_at=now() WHERE owner_id=p_owner;
 INSERT INTO public.rk_platform_audit(actor_id,target_id,old_status,new_status,reason) VALUES(actor,p_owner,old,p_status,why);
 RETURN jsonb_build_object('status',p_status,'changed',true);
END $$;

-- The owner check applies both to direct SELECT and the RPCs. Pending or suspended
-- accounts cannot read or mutate portfolio records, even using an old JWT.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['rk_properties','rk_units','rk_tenants','rk_leases','rk_bills','rk_sources','rk_receipts','rk_allocations','rk_maintenance','rk_audit'] LOOP
  EXECUTE format('DROP POLICY owner_read ON public.%I',t);
  EXECUTE format('CREATE POLICY owner_read ON public.%I FOR SELECT TO authenticated USING (owner_id=(SELECT auth.uid()) AND (SELECT public.rk_owner_active()))',t);
 END LOOP;
END $$;

ALTER TABLE public.rk_sources
 ADD COLUMN kind text NOT NULL DEFAULT 'other' CHECK(kind IN ('bank','mpesa_paybill','mpesa_till','mobile_money','cash','other')),
 ADD COLUMN provider text NOT NULL DEFAULT '' CHECK(length(provider)<=100),
 ADD COLUMN destination text NOT NULL DEFAULT '' CHECK(length(destination)<=150),
 ADD COLUMN instructions text NOT NULL DEFAULT '' CHECK(length(instructions)<=500),
 ADD COLUMN active boolean NOT NULL DEFAULT true;

ALTER FUNCTION public.rk_snapshot() RENAME TO rk_snapshot_internal;
ALTER FUNCTION public.rk_mutate(text,jsonb) RENAME TO rk_mutate_internal;
REVOKE ALL ON FUNCTION public.rk_snapshot_internal(),public.rk_mutate_internal(text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rk_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 RETURN public.rk_snapshot_internal();
END $$;
CREATE FUNCTION public.rk_mutate(p_action text,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); target uuid; channel_kind text; channel_name text; channel_provider text; channel_destination text; channel_instructions text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' THEN RAISE EXCEPTION 'Invalid payload'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
 IF NOT public.rk_owner_active() THEN RAISE EXCEPTION 'Approved landlord account required' USING ERRCODE='42501'; END IF;
 IF p_action='source' THEN
  target:=NULLIF(p_payload->>'id','')::uuid;
  channel_kind:=COALESCE(p_payload->>'kind','other');
  channel_name:=trim(p_payload->>'name');
  channel_provider:=trim(COALESCE(p_payload->>'provider',''));
  channel_destination:=trim(COALESCE(p_payload->>'destination',''));
  channel_instructions:=trim(COALESCE(p_payload->>'instructions',''));
  IF channel_kind NOT IN ('bank','mpesa_paybill','mpesa_till','mobile_money','cash','other') THEN RAISE EXCEPTION 'Choose a payment method'; END IF;
  IF target IS NULL THEN
   INSERT INTO public.rk_sources(owner_id,name,kind,provider,destination,instructions) VALUES(actor,channel_name,channel_kind,channel_provider,channel_destination,channel_instructions) RETURNING id INTO target;
  ELSE
   -- A different receiving destination must be represented by a new source. This preserves identity and historical deduplication.
   UPDATE public.rk_sources SET name=channel_name,instructions=channel_instructions
    WHERE owner_id=actor AND id=target AND kind=channel_kind AND provider=channel_provider AND destination=channel_destination;
   IF NOT FOUND THEN RAISE EXCEPTION 'Source unavailable or receiving method changed; create a new source'; END IF;
  END IF;
  INSERT INTO public.rk_audit(owner_id,action,target_id) VALUES(actor,'source',target);
  RETURN jsonb_build_object('id',target);
 ELSIF p_action='source_active' THEN
  target:=(p_payload->>'id')::uuid;
  UPDATE public.rk_sources SET active=(p_payload->>'active')::boolean WHERE owner_id=actor AND id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment method unavailable'; END IF;
  INSERT INTO public.rk_audit(owner_id,action,target_id,detail) VALUES(actor,'source_active',target,jsonb_build_object('active',(p_payload->>'active')::boolean));
  RETURN jsonb_build_object('id',target);
 ELSIF p_action='import' THEN
  IF NOT EXISTS(SELECT 1 FROM public.rk_sources WHERE owner_id=actor AND id=(p_payload->>'source_id')::uuid AND active) THEN RAISE EXCEPTION 'Active payment method required'; END IF;
 END IF;
 RETURN public.rk_mutate_internal(p_action,p_payload);
END $$;

REVOKE ALL ON FUNCTION public.rk_is_admin(),public.rk_owner_active(),public.rk_account(),public.rk_admin_snapshot(),public.rk_admin_status(uuid,text,text),public.rk_snapshot(),public.rk_mutate(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rk_is_admin(),public.rk_owner_active(),public.rk_account(),public.rk_admin_snapshot(),public.rk_admin_status(uuid,text,text),public.rk_snapshot(),public.rk_mutate(text,jsonb) TO authenticated;
COMMIT;
