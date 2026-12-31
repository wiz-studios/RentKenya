-- Hosted Supabase cron only. Existing waste schedule is retained.
BEGIN;
SELECT cron.schedule('rentkenya-monthly-rent','6 21 * * *','SELECT public.rk_daily_rent_billing()');
COMMIT;
