-- 070_fix_rls_initplan.sql
-- Corrige los 3 avisos auth_rls_initplan (lint 0003) del Performance Advisor
-- en public.mobile_receipts y public.customers.
-- Envolver auth.uid() en (select auth.uid()) evita que Postgres re-evalúe la
-- función de sesión por cada fila escaneada. No cambia ninguna regla de acceso.

BEGIN;

DROP POLICY IF EXISTS mobile_read ON public.mobile_receipts;
CREATE POLICY mobile_read ON public.mobile_receipts
    FOR SELECT TO authenticated
    USING (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) = ANY (ARRAY['admin'::text, 'venta'::text])
    );

DROP POLICY IF EXISTS mobile_write ON public.mobile_receipts;
CREATE POLICY mobile_write ON public.mobile_receipts
    FOR INSERT TO authenticated
    WITH CHECK (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND checked_by = (SELECT auth.uid())
        AND public.get_user_role((SELECT auth.uid())) = ANY (ARRAY['admin'::text, 'venta'::text])
    );

DROP POLICY IF EXISTS customers_local ON public.customers;
CREATE POLICY customers_local ON public.customers
    FOR ALL TO authenticated
    USING (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) = ANY (ARRAY['admin'::text, 'venta'::text])
    )
    WITH CHECK (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) = ANY (ARRAY['admin'::text, 'venta'::text])
    );

COMMIT;
