-- Hosted Supabase cron only. Run at 00:05 EAT daily; the idempotent ledger creates
-- one fixed waste charge per active lease/month and catches mid-month arrivals.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;
SELECT cron.schedule('rentkenya-monthly-waste','5 21 * * *','SELECT public.rk_daily_waste_billing()');
COMMIT;
