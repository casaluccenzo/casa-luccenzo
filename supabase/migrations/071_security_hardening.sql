-- Migration 071: endurecimiento de RLS y privilegios mínimos (auditoría dic 2026).
--
-- 1. day_reports: restringir lectura únicamente a roles 'admin' y 'venta'
--    (cocina no necesita ver totales financieros ni facturas del cierre).
-- 2. products: revocar INSERT/UPDATE/DELETE a `anon` (principio de mínimo
--    privilegio; anon solo necesita SELECT para el menú público).
-- 3. customers: habilitar GRANT UPDATE a `authenticated` (la política RLS
--    customers_local ya limita a admin/venta dentro de su propia location_id),
--    permitiendo corregir nombre, documento o teléfono de un cliente.
-- 4. debts: índice de cobertura sobre (location_id, customer_id) incluyendo
--    deudas archivadas para la FK debts_customer_local.

BEGIN;

-- 1. day_reports: solo admin y venta
DROP POLICY IF EXISTS day_reports_read ON public.day_reports;
CREATE POLICY day_reports_read ON public.day_reports
    FOR SELECT TO authenticated
    USING (public.get_user_role((SELECT auth.uid())) IN ('admin', 'venta'));

REVOKE ALL ON public.day_reports FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.day_reports FROM authenticated;
GRANT SELECT ON public.day_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.day_reports TO service_role;

-- 2. products: quitar todos los privilegios innecesarios a anon (solo SELECT)
REVOKE ALL ON public.products FROM anon;
GRANT SELECT ON public.products TO anon;

-- 3. customers: permitir UPDATE a authenticated (protegido por RLS customers_local)
GRANT UPDATE ON public.customers TO authenticated;

-- 4. debts: índice para FK debts_customer_local cubriendo también archivadas
CREATE INDEX IF NOT EXISTS idx_debts_location_customer
    ON public.debts (location_id, customer_id)
    WHERE customer_id IS NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
