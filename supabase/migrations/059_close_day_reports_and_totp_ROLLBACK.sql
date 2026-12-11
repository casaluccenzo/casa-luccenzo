-- Reversión de la migración 059. Solo si algo falla tras aplicarla.
BEGIN;

DROP POLICY IF EXISTS day_reports_read ON public.day_reports;
CREATE POLICY day_reports_read ON public.day_reports
    FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.day_reports TO anon, authenticated, service_role;

ALTER TABLE public.app_config ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE public.app_config ADD COLUMN IF NOT EXISTS totp_enabled boolean DEFAULT false;

COMMIT;
