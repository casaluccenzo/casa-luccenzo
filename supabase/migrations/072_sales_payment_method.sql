-- Migration 072: columna dedicada `sales.payment_method` con backfill y
-- trigger retrocompatible a prueba de fallos (auditoría dic 2026).
--
-- Objetivo: dejar de depender exclusivamente de parsear "(Pagado - ...)" desde
-- `sales.name`, manteniendo 100% de compatibilidad con cajas antiguas y sin
-- riesgo de rechazar ventas (EXCEPTION WHEN OTHERS => RETURN NEW).

BEGIN;

ALTER TABLE public.sales
    ADD COLUMN IF NOT EXISTS payment_method text;

-- Quitar cualquier CHECK heredado (p. ej. el de dev) para que un método de
-- pago nuevo o con formato distinto jamás rechace una venta (regla #2).
ALTER TABLE public.sales
    DROP CONSTRAINT IF EXISTS sales_payment_method_check;

COMMENT ON COLUMN public.sales.payment_method IS
    'Método de pago estructurado de la venta (ej. Punto de Venta, Pago Móvil, Efectivo $, Efectivo Bs., Transferencia, Biopago). Se sincroniza automáticamente desde name si llega NULL.';

-- Backfill idempotente de ventas históricas ya pagadas.
UPDATE public.sales
SET payment_method = nullif(btrim(substring(name FROM '\(Pagado - ([^)]+)\)$')), '')
WHERE payment_method IS NULL
  AND name ~ '\(Pagado - ([^)]+)\)$';

-- Trigger retrocompatible: nunca rechaza ventas (regla #2 de AGENTS.md).
CREATE OR REPLACE FUNCTION public.sync_sale_payment_method()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.payment_method IS NULL OR btrim(NEW.payment_method) = '' THEN
            NEW.payment_method := nullif(btrim(substring(coalesce(NEW.name, '') FROM '\(Pagado - ([^)]+)\)$')), '');
        ELSE
            NEW.payment_method := nullif(btrim(NEW.payment_method), '');
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sales_sync_payment_method ON public.sales;
CREATE TRIGGER trg_sales_sync_payment_method
    BEFORE INSERT OR UPDATE OF name, payment_method ON public.sales
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_sale_payment_method();

-- Actualizar cl_tenders() para priorizar payment_method y caer a name si es NULL.
CREATE OR REPLACE FUNCTION public.cl_tenders() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
WITH grouped AS (
  SELECT s.timestamp AS ts, s.location_id,
    CASE WHEN s.product_id = 'abono' THEN 'Abono sin método'
      ELSE coalesce(
        nullif(btrim(s.payment_method), ''),
        nullif(substring(s.name FROM '\(Pagado - ([^)]+)\)$'), ''),
        'Sin método'
      ) END AS method,
    round(sum(s.price), 2) usd,
    round(sum(s.price * s.bcv_rate), 2) bs,
    bool_and(coalesce(s.bcv_rate, 0) > 0) rated
  FROM public.sales s
  WHERE s.voided_at IS NULL
    AND s.timestamp > coalesce((SELECT last_close_time FROM public.app_config WHERE id = 1), '-infinity')
    AND (s.payment_method IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$' OR s.product_id = 'abono')
    AND s.location_id = public.get_user_location(auth.uid())
  GROUP BY 1, 2, 3
), items AS (
  SELECT g.*, m.amount_bs,
    method IN ('Punto de Venta', 'Pago Móvil', 'Transferencia', 'Biopago', 'Efectivo Bs.') AND rated AS use_bs
  FROM grouped g LEFT JOIN public.mobile_receipts m ON m.location_id = g.location_id AND m.sale_timestamp = g.ts
), summary AS (
  SELECT method, CASE WHEN use_bs THEN 'Bs' ELSE 'USD' END currency,
    count(*) accounts, sum(CASE WHEN use_bs THEN bs ELSE usd END) expected,
    coalesce(jsonb_agg(ts ORDER BY ts) FILTER (WHERE method = 'Pago Móvil' AND
      amount_bs IS NULL), '[]') missing,
    count(*) FILTER (WHERE method = 'Pago Móvil' AND amount_bs IS NOT NULL AND (NOT rated OR amount_bs <> bs)) mismatches
  FROM items GROUP BY 1, 2
), all_methods AS (
  SELECT * FROM summary UNION ALL
  SELECT label, unit, 0, 0, '[]'::jsonb, 0 FROM (VALUES
    ('Punto de Venta', 'Bs'), ('Pago Móvil', 'Bs'), ('Transferencia', 'Bs'),
    ('Biopago', 'Bs'), ('Efectivo $', 'USD'), ('Efectivo Bs.', 'Bs')) methods(label, unit)
    WHERE NOT EXISTS (SELECT FROM summary WHERE method = label AND currency = unit)
)
SELECT jsonb_agg(all_methods ORDER BY method, currency) FROM all_methods
$$;

-- Índice parcial para reportes por método de pago.
CREATE INDEX IF NOT EXISTS idx_sales_location_payment_method
    ON public.sales (location_id, timestamp DESC)
    WHERE voided_at IS NULL AND payment_method IS NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
