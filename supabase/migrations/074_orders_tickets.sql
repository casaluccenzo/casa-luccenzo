-- Migration 074: tabla cabecera de tickets `public.orders` + enlace automático
-- a `sales` e `invoices` + RPC de analítica `cl_orders_summary` (auditoría dic 2026).
--
-- Objetivo:
--   1. Crear `public.orders` como cabecera real de cada ticket (cajero, cliente,
--      estado open/paid/voided, método de pago, subtotal, descuento, total $ y Bs,
--      tasa BCV, marcas de tiempo).
--   2. Enlazar `public.sales.order_id` y `public.invoices.order_id` con FKs
--      compuestas multi-sede e índices parciales.
--   3. Backfill histórico idempotente de todas las cuentas existentes (antes de
--      instalar triggers para que corra en ~1s).
--   4. Triggers a prueba de fallos (EXCEPTION WHEN OTHERS) para mantener
--      `orders` sincronizada automáticamente sin rechazar jamás una venta ni
--      una factura (regla #2 de AGENTS.md).
--   5. RPC `cl_orders_summary(p_from, p_to)` para analítica rápida de tickets
--      (ticket promedio, tasa de pago, desglose por método de pago).

BEGIN;

-- 1. Tabla cabecera public.orders
CREATE TABLE IF NOT EXISTS public.orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id uuid NOT NULL REFERENCES public.locations(id),
    sale_timestamp timestamptz NOT NULL,
    customer_id uuid,
    cashier_id uuid,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'voided')),
    payment_method text,
    client_label text,
    items_count integer NOT NULL DEFAULT 0,
    subtotal_usd numeric(14,4) NOT NULL DEFAULT 0,
    discount_usd numeric(14,4) NOT NULL DEFAULT 0 CHECK (discount_usd >= 0),
    total_usd numeric(14,4) NOT NULL DEFAULT 0,
    total_bs numeric(16,2) NOT NULL DEFAULT 0,
    bcv_rate numeric(14,4),
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    paid_at timestamptz,
    voided_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (location_id, sale_timestamp),
    UNIQUE (location_id, id),
    CONSTRAINT orders_customer_local FOREIGN KEY (location_id, customer_id)
        REFERENCES public.customers(location_id, id)
);

-- RLS y privilegios mínimos (admin y venta dentro de su sede)
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.orders TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.orders TO service_role;

DROP POLICY IF EXISTS orders_read ON public.orders;
CREATE POLICY orders_read ON public.orders
    FOR SELECT TO authenticated
    USING (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) IN ('admin', 'venta')
    );

DROP POLICY IF EXISTS orders_insert ON public.orders;
CREATE POLICY orders_insert ON public.orders
    FOR INSERT TO authenticated
    WITH CHECK (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) IN ('admin', 'venta')
    );

DROP POLICY IF EXISTS orders_update ON public.orders;
CREATE POLICY orders_update ON public.orders
    FOR UPDATE TO authenticated
    USING (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) IN ('admin', 'venta')
    )
    WITH CHECK (
        location_id = public.get_user_location((SELECT auth.uid()))
        AND public.get_user_role((SELECT auth.uid())) IN ('admin', 'venta')
    );

CREATE INDEX IF NOT EXISTS idx_orders_location_ts
    ON public.orders (location_id, sale_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_orders_location_customer
    ON public.orders (location_id, customer_id)
    WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_location_open
    ON public.orders (location_id, sale_timestamp DESC)
    WHERE status = 'open';

-- 2. Enlazar public.sales y public.invoices a public.orders
ALTER TABLE public.sales
    ADD COLUMN IF NOT EXISTS order_id uuid;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.sales'::regclass
          AND conname = 'sales_order_local'
    ) THEN
        ALTER TABLE public.sales
            ADD CONSTRAINT sales_order_local
            FOREIGN KEY (location_id, order_id)
            REFERENCES public.orders(location_id, id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_location_order
    ON public.sales (location_id, order_id)
    WHERE order_id IS NOT NULL;

ALTER TABLE public.invoices
    ADD COLUMN IF NOT EXISTS order_id uuid;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.invoices'::regclass
          AND conname = 'invoices_order_local'
    ) THEN
        ALTER TABLE public.invoices
            ADD CONSTRAINT invoices_order_local
            FOREIGN KEY (location_id, order_id)
            REFERENCES public.orders(location_id, id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_invoices_location_order
    ON public.invoices (location_id, order_id)
    WHERE order_id IS NOT NULL;

-- 3. Backfill histórico idempotente (antes de instalar los triggers)
WITH agg AS (
    SELECT
        s.location_id,
        s.timestamp AS sale_timestamp,
        (array_agg(s.customer_id) FILTER (WHERE s.voided_at IS NULL AND s.customer_id IS NOT NULL))[1] AS customer_id,
        (array_agg(nullif(btrim(s.payment_method), '')) FILTER (WHERE s.voided_at IS NULL AND nullif(btrim(s.payment_method), '') IS NOT NULL))[1] AS payment_method,
        (array_agg(nullif(btrim((regexp_match(s.name, '\[([^\]]+)\]'))[1]), '')) FILTER (WHERE s.voided_at IS NULL AND s.name ~ '\[[^\]]+\]'))[1] AS client_label,
        count(*) FILTER (WHERE s.voided_at IS NULL)::int AS items_count,
        coalesce(round(sum(s.price) FILTER (WHERE s.voided_at IS NULL), 4), 0) AS subtotal_usd,
        coalesce(round(sum(s.price * coalesce(s.bcv_rate, 0)) FILTER (WHERE s.voided_at IS NULL), 2), 0) AS total_bs,
        (array_agg(s.bcv_rate) FILTER (WHERE s.voided_at IS NULL AND coalesce(s.bcv_rate, 0) > 0))[1] AS bcv_rate,
        bool_or(s.voided_at IS NULL AND (nullif(btrim(s.payment_method), '') IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$')) AS is_paid,
        max(s.voided_at) AS max_voided_at,
        min(s.timestamp) AS created_at
    FROM public.sales s
    WHERE s.timestamp IS NOT NULL
    GROUP BY s.location_id, s.timestamp
)
INSERT INTO public.orders (
    location_id, sale_timestamp, customer_id, status, payment_method,
    client_label, items_count, subtotal_usd, discount_usd, total_usd,
    total_bs, bcv_rate, created_at, paid_at, voided_at
)
SELECT
    a.location_id,
    a.sale_timestamp,
    a.customer_id,
    CASE
        WHEN a.items_count = 0 THEN 'voided'
        WHEN a.is_paid THEN 'paid'
        ELSE 'open'
    END AS status,
    a.payment_method,
    left(a.client_label, 150),
    a.items_count,
    a.subtotal_usd,
    0,
    a.subtotal_usd,
    a.total_bs,
    a.bcv_rate,
    a.created_at,
    CASE WHEN a.items_count > 0 AND a.is_paid THEN a.sale_timestamp ELSE NULL END,
    CASE WHEN a.items_count = 0 THEN coalesce(a.max_voided_at, now()) ELSE NULL END
FROM agg a
ON CONFLICT (location_id, sale_timestamp) DO NOTHING;

-- Enlazar sales.order_id e invoices.order_id
UPDATE public.sales s
SET order_id = o.id
FROM public.orders o
WHERE s.order_id IS NULL
  AND s.timestamp IS NOT NULL
  AND o.location_id = s.location_id
  AND o.sale_timestamp = s.timestamp;

UPDATE public.invoices i
SET order_id = o.id
FROM public.orders o
WHERE i.order_id IS NULL
  AND o.location_id = i.location_id
  AND o.sale_timestamp = i.sale_timestamp;

-- Completar orders.customer_id desde facturas enlazadas si faltaba
UPDATE public.orders o
SET customer_id = i.customer_id,
    updated_at = now()
FROM public.invoices i
WHERE o.customer_id IS NULL
  AND i.order_id = o.id
  AND i.customer_id IS NOT NULL
  AND i.location_id = o.location_id;

-- 4. Funciones y triggers automáticos a prueba de fallos
CREATE OR REPLACE FUNCTION public.recompute_order_totals(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_items int := 0;
    v_subtotal numeric(14,4) := 0;
    v_total_bs numeric(16,2) := 0;
    v_rate numeric(14,4);
    v_method text;
    v_customer uuid;
    v_client_label text;
    v_is_paid boolean := false;
    v_max_voided timestamptz;
    v_discount numeric(14,4) := 0;
BEGIN
    IF p_order_id IS NULL THEN
        RETURN;
    END IF;

    SELECT coalesce(discount_usd, 0) INTO v_discount
    FROM public.orders
    WHERE id = p_order_id;

    SELECT
        count(*) FILTER (WHERE s.voided_at IS NULL)::int,
        coalesce(round(sum(s.price) FILTER (WHERE s.voided_at IS NULL), 4), 0),
        coalesce(round(sum(s.price * coalesce(s.bcv_rate, 0)) FILTER (WHERE s.voided_at IS NULL), 2), 0),
        (array_agg(s.bcv_rate) FILTER (WHERE s.voided_at IS NULL AND coalesce(s.bcv_rate, 0) > 0))[1],
        (array_agg(nullif(btrim(s.payment_method), '')) FILTER (WHERE s.voided_at IS NULL AND nullif(btrim(s.payment_method), '') IS NOT NULL))[1],
        (array_agg(s.customer_id) FILTER (WHERE s.voided_at IS NULL AND s.customer_id IS NOT NULL))[1],
        (array_agg(nullif(btrim((regexp_match(s.name, '\[([^\]]+)\]'))[1]), '')) FILTER (WHERE s.voided_at IS NULL AND s.name ~ '\[[^\]]+\]'))[1],
        coalesce(bool_or(s.voided_at IS NULL AND (nullif(btrim(s.payment_method), '') IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$')), false),
        max(s.voided_at)
    INTO v_items, v_subtotal, v_total_bs, v_rate, v_method, v_customer, v_client_label, v_is_paid, v_max_voided
    FROM public.sales s
    WHERE s.order_id = p_order_id;

    UPDATE public.orders
    SET items_count = v_items,
        subtotal_usd = v_subtotal,
        total_usd = GREATEST(0, v_subtotal - v_discount),
        total_bs = CASE
            WHEN v_discount > 0 AND v_rate IS NOT NULL THEN GREATEST(0, round((v_subtotal - v_discount) * v_rate, 2))
            ELSE v_total_bs
        END,
        bcv_rate = coalesce(v_rate, public.orders.bcv_rate),
        payment_method = v_method,
        customer_id = coalesce(v_customer, public.orders.customer_id),
        client_label = coalesce(left(v_client_label, 150), public.orders.client_label),
        status = CASE
            WHEN v_items = 0 THEN 'voided'
            WHEN v_is_paid THEN 'paid'
            ELSE 'open'
        END,
        paid_at = CASE
            WHEN v_items > 0 AND v_is_paid THEN coalesce(public.orders.paid_at, now())
            ELSE NULL
        END,
        voided_at = CASE
            WHEN v_items = 0 THEN coalesce(public.orders.voided_at, v_max_voided, now())
            ELSE NULL
        END,
        updated_at = now()
    WHERE id = p_order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_order_totals(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ensure_sale_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL AND NEW.timestamp IS NOT NULL THEN
            INSERT INTO public.orders (location_id, sale_timestamp, cashier_id, bcv_rate)
            VALUES (NEW.location_id, NEW.timestamp, auth.uid(), NEW.bcv_rate)
            ON CONFLICT (location_id, sale_timestamp) DO UPDATE SET
                updated_at = now()
            RETURNING id INTO NEW.order_id;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_sale_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sales_ensure_order ON public.sales;
CREATE TRIGGER trg_sales_ensure_order
    BEFORE INSERT ON public.sales
    FOR EACH ROW
    EXECUTE FUNCTION public.ensure_sale_order();

CREATE OR REPLACE FUNCTION public.trg_fn_sales_sync_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NOT NULL THEN
            PERFORM public.recompute_order_totals(NEW.order_id);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_sales_sync_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sales_sync_order ON public.sales;
CREATE TRIGGER trg_sales_sync_order
    AFTER INSERT OR UPDATE OF name, price, payment_method, customer_id, bcv_rate, voided_at
    ON public.sales
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_fn_sales_sync_order();

CREATE OR REPLACE FUNCTION public.link_invoice_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL AND NEW.sale_timestamp IS NOT NULL THEN
            SELECT o.id INTO NEW.order_id
            FROM public.orders o
            WHERE o.location_id = NEW.location_id
              AND o.sale_timestamp = NEW.sale_timestamp;
        END IF;
        IF NEW.order_id IS NOT NULL AND NEW.customer_id IS NOT NULL THEN
            UPDATE public.orders
            SET customer_id = coalesce(customer_id, NEW.customer_id),
                updated_at = now()
            WHERE id = NEW.order_id AND customer_id IS NULL;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_invoice_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_invoices_link_order ON public.invoices;
CREATE TRIGGER trg_invoices_link_order
    BEFORE INSERT ON public.invoices
    FOR EACH ROW
    EXECUTE FUNCTION public.link_invoice_order();

-- 5. RPC de analítica rápida de tickets (respeta RLS de public.orders)
CREATE OR REPLACE FUNCTION public.cl_orders_summary(p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH filtered AS (
        SELECT *
        FROM public.orders
        WHERE (p_from IS NULL OR sale_timestamp >= p_from)
          AND (p_to IS NULL OR sale_timestamp < p_to)
    ),
    active AS (
        SELECT * FROM filtered WHERE status <> 'voided'
    ),
    by_pm AS (
        SELECT
            coalesce(nullif(btrim(payment_method), ''), CASE WHEN status = 'paid' THEN 'Sin método' ELSE 'Sin cobrar' END) AS method,
            count(*)::int AS orders_count,
            round(coalesce(sum(total_usd), 0), 2) AS total_usd,
            round(coalesce(sum(total_bs), 0), 2) AS total_bs
        FROM active
        GROUP BY 1
    )
    SELECT jsonb_build_object(
        'orders_count', (SELECT count(*)::int FROM filtered),
        'paid_count', (SELECT count(*)::int FROM filtered WHERE status = 'paid'),
        'open_count', (SELECT count(*)::int FROM filtered WHERE status = 'open'),
        'voided_count', (SELECT count(*)::int FROM filtered WHERE status = 'voided'),
        'total_usd', (SELECT round(coalesce(sum(total_usd), 0), 2) FROM active),
        'total_bs', (SELECT round(coalesce(sum(total_bs), 0), 2) FROM active),
        'avg_ticket_usd', (SELECT CASE WHEN count(*) > 0 THEN round(sum(total_usd) / count(*), 2) ELSE 0 END FROM active),
        'avg_ticket_bs', (SELECT CASE WHEN count(*) > 0 THEN round(sum(total_bs) / count(*), 2) ELSE 0 END FROM active),
        'by_payment_method', coalesce(
            (SELECT jsonb_agg(jsonb_build_object('method', method, 'orders_count', orders_count, 'total_usd', total_usd, 'total_bs', total_bs) ORDER BY total_usd DESC) FROM by_pm),
            '[]'::jsonb
        )
    );
$$;

REVOKE ALL ON FUNCTION public.cl_orders_summary(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cl_orders_summary(timestamptz, timestamptz) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
