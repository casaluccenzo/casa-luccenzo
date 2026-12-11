-- Migration 059: cerrar dos lecturas sin sesión (revisión del 11/12/2026).
--
-- 1. day_reports: la política day_reports_read (migración 044) dejaba leer a
--    `anon` el índice de reportes de cierre, con accounts, total_bs, iva_bs y
--    expenses_bs de cada día. La anon key viene dentro de la página, así que
--    cualquiera podía consultar los totales del negocio. El POS solo lee esta
--    tabla en el historial de reportes (js/app/cierre.js), que exige sesión
--    iniciada; la escribe únicamente api/cierre-pdf.js con service_role.
--    -> Lectura solo para `authenticated`; anon sin acceso; nadie salvo
--       service_role puede escribir.
--
-- 2. app_config.totp_secret / totp_enabled: columnas muertas que la política
--    "Lectura de app_config" (anon, USING true) expone. La migración 015 las
--    iba a borrar pero nunca se aplicó en producción. Verificado el
--    11/12/2026: totp_secret vacío en producción y ningún código las lee ni
--    las escribe. Se borran (no se revoca por columna porque fetchAppConfig()
--    hace select('*') también antes de iniciar sesión).
--
-- Reversión: ver 059_close_day_reports_and_totp_ROLLBACK.sql (las columnas
-- TOTP vuelven vacías; no tenían datos).

BEGIN;

-- 1. day_reports
DROP POLICY IF EXISTS day_reports_read ON public.day_reports;
CREATE POLICY day_reports_read ON public.day_reports
    FOR SELECT TO authenticated USING (true);

REVOKE ALL ON public.day_reports FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.day_reports FROM authenticated;
GRANT SELECT ON public.day_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.day_reports TO service_role;

-- 2. app_config (lo mismo que 015, idempotente)
ALTER TABLE public.app_config DROP COLUMN IF EXISTS totp_secret;
ALTER TABLE public.app_config DROP COLUMN IF EXISTS totp_enabled;

COMMIT;
