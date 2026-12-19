-- Migración 076: registro formal de descuentos y cortesías.
BEGIN;

CREATE TABLE IF NOT EXISTS public.sale_discounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id uuid NOT NULL DEFAULT public.get_user_location(),
    order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
    sale_timestamp timestamptz NOT NULL,
    kind text NOT NULL DEFAULT 'descuento' CHECK (kind IN ('descuento', 'cortesia')),
    amount_usd numeric(12,2) NOT NULL CHECK (amount_usd > 0),
    amount_bs numeric(14,2) NOT NULL DEFAULT 0,
    bcv_rate numeric(12,4),
    reason text NOT NULL,
    client_name text,
    authorized_by text NOT NULL,
    actor_role text NOT NULL DEFAULT 'venta',
    created_at timestamptz NOT NULL DEFAULT now(),
    voided_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_sale_discounts_location_ts
    ON public.sale_discounts (location_id, sale_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_sale_discounts_order
    ON public.sale_discounts (order_id)
    WHERE order_id IS NOT NULL;

ALTER TABLE public.sale_discounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sale_discounts_read ON public.sale_discounts;
CREATE POLICY sale_discounts_read ON public.sale_discounts
    FOR SELECT TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() IN ('admin', 'venta')
        AND location_id = public.get_user_location()
    );

DROP POLICY IF EXISTS sale_discounts_insert ON public.sale_discounts;
CREATE POLICY sale_discounts_insert ON public.sale_discounts
    FOR INSERT TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() IN ('admin', 'venta')
        AND location_id = public.get_user_location()
    );

DROP POLICY IF EXISTS sale_discounts_admin_update ON public.sale_discounts;
CREATE POLICY sale_discounts_admin_update ON public.sale_discounts
    FOR UPDATE TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
        AND location_id = public.get_user_location()
    )
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
        AND location_id = public.get_user_location()
    );

GRANT SELECT, INSERT, UPDATE ON public.sale_discounts TO authenticated;

CREATE OR REPLACE FUNCTION public.link_sale_discount_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL THEN
            SELECT o.id INTO NEW.order_id
            FROM public.orders o
            WHERE o.location_id = NEW.location_id
              AND o.sale_timestamp = NEW.sale_timestamp
            LIMIT 1;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_sale_discount_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sale_discounts_link_order ON public.sale_discounts;
CREATE TRIGGER trg_sale_discounts_link_order
    BEFORE INSERT ON public.sale_discounts
    FOR EACH ROW
    EXECUTE FUNCTION public.link_sale_discount_order();

CREATE OR REPLACE FUNCTION public.cl_discounts_summary(p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH scoped AS (
        SELECT *
        FROM public.sale_discounts
        WHERE voided_at IS NULL
          AND (p_from IS NULL OR sale_timestamp >= p_from)
          AND (p_to IS NULL OR sale_timestamp < p_to)
    ),
    latest AS (
        SELECT id, sale_timestamp, kind, amount_usd, amount_bs, reason, client_name, authorized_by, actor_role
        FROM scoped
        ORDER BY sale_timestamp DESC
        LIMIT 30
    )
    SELECT jsonb_build_object(
        'count', (SELECT count(*)::int FROM scoped),
        'descuentos_count', (SELECT count(*)::int FROM scoped WHERE kind = 'descuento'),
        'cortesias_count', (SELECT count(*)::int FROM scoped WHERE kind = 'cortesia'),
        'total_usd', (SELECT round(coalesce(sum(amount_usd), 0), 2) FROM scoped),
        'total_bs', (SELECT round(coalesce(sum(amount_bs), 0), 2) FROM scoped),
        'recent', coalesce(
            (SELECT jsonb_agg(to_jsonb(latest)) FROM latest),
            '[]'::jsonb
        )
    );
$$;

REVOKE ALL ON FUNCTION public.cl_discounts_summary(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cl_discounts_summary(timestamptz, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.sale_price_issue(
    p_product_id text,
    p_name       text,
    p_price      numeric,
    p_bcv_rate   numeric,
    p_timestamp  timestamptz,
    OUT reason   text,
    OUT expected text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    prod     record;
    paid_bs  numeric := CASE WHEN p_bcv_rate > 0 THEN p_price * p_bcv_rate END;
    promo    boolean := extract(isodow FROM coalesce(p_timestamp, now()) AT TIME ZONE 'America/Caracas') IN (2, 3);
    cand     numeric;
BEGIN
    reason := NULL;
    expected := NULL;

    IF p_product_id = 'descuento' THEN
        IF NOT (p_price < 0 AND p_price >= -500) THEN
            reason := 'descuento_fuera_de_rango'; expected := '-$500 a -$0.01';
        END IF;
        RETURN;
    END IF;

    IF p_product_id = 'delivery' THEN
        IF NOT (p_price >= 0 AND p_price <= 50) THEN
            reason := 'delivery_fuera_de_rango'; expected := '$0 a $50';
        END IF;
        RETURN;
    END IF;

    IF p_product_id = 'extra' THEN
        IF NOT (p_price > 0 AND p_price <= 50.01) THEN
            reason := 'extra_fuera_de_rango'; expected := 'más de $0 y hasta $50';
        END IF;
        RETURN;
    END IF;

    SELECT p.category, p.price, p.price_bs, p.cost INTO prod
    FROM public.products p WHERE p.id = p_product_id;
    IF NOT FOUND THEN
        reason := 'producto_desconocido'; expected := 'producto existente';
        RETURN;
    END IF;

    IF p_name LIKE '% · Consumo personal%' THEN
        IF NOT (prod.category = 'pastelitos' AND prod.cost > 0 AND paid_bs IS NOT NULL
                AND abs(paid_bs - prod.cost) <= greatest(prod.cost * 0.01, 1)) THEN
            reason := 'consumo_personal_precio';
            expected := CASE WHEN prod.cost > 0 THEN 'Bs ' || round(prod.cost, 2) ELSE 'solo pastelitos con costo' END;
        END IF;
        RETURN;
    END IF;

    IF p_name LIKE '% · Combo %' THEN
        IF paid_bs IS NOT NULL THEN
            FOREACH cand IN ARRAY ARRAY[
                prod.price_bs,
                CASE WHEN prod.category = 'pastelitos' AND promo THEN 2000 END,
                CASE WHEN p_product_id = 'pastelito_mini' THEN 750 END,
                800, 500, 600, 900
            ] LOOP
                IF cand > 0 AND abs(paid_bs - cand) <= greatest(cand * 0.01, 1) THEN
                    RETURN;
                END IF;
            END LOOP;
        END IF;
        reason := 'combo_precio';
        expected := CASE WHEN prod.price_bs > 0 THEN 'Bs ' || round(prod.price_bs, 2) || ' o precio de combo' ELSE 'precio de combo' END;
        RETURN;
    END IF;

    IF prod.price_bs > 0 AND paid_bs IS NOT NULL
       AND abs(paid_bs - prod.price_bs) <= greatest(prod.price_bs * 0.01, 1) THEN
        RETURN;
    END IF;
    IF abs(p_price - prod.price) <= 0.005 THEN
        RETURN;
    END IF;

    reason := 'precio_distinto';
    expected := CASE WHEN prod.price_bs > 0 THEN 'Bs ' || round(prod.price_bs, 2) ELSE '$' || round(prod.price, 2) END;
END;
$$;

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

        SELECT
        count(*) FILTER (WHERE s.voided_at IS NULL AND s.product_id <> 'descuento')::int,
        coalesce(round(sum(s.price) FILTER (WHERE s.voided_at IS NULL AND s.product_id <> 'descuento'), 4), 0),
        coalesce(round(sum(s.price * coalesce(s.bcv_rate, 0)) FILTER (WHERE s.voided_at IS NULL), 2), 0),
        (array_agg(s.bcv_rate) FILTER (WHERE s.voided_at IS NULL AND coalesce(s.bcv_rate, 0) > 0))[1],
        (array_agg(nullif(btrim(s.payment_method), '')) FILTER (WHERE s.voided_at IS NULL AND nullif(btrim(s.payment_method), '') IS NOT NULL))[1],
        (array_agg(s.customer_id) FILTER (WHERE s.voided_at IS NULL AND s.customer_id IS NOT NULL))[1],
        (array_agg(nullif(btrim((regexp_match(s.name, '\[([^\]]+)\]'))[1]), '')) FILTER (WHERE s.voided_at IS NULL AND s.name ~ '\[[^\]]+\]'))[1],
        coalesce(bool_or(s.voided_at IS NULL AND (nullif(btrim(s.payment_method), '') IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$')), false),
        max(s.voided_at),
        coalesce(round(sum(abs(s.price)) FILTER (WHERE s.voided_at IS NULL AND s.product_id = 'descuento'), 4), 0)
    INTO v_items, v_subtotal, v_total_bs, v_rate, v_method, v_customer, v_client_label, v_is_paid, v_max_voided, v_discount
    FROM public.sales s
    WHERE s.order_id = p_order_id;

    UPDATE public.orders
    SET items_count = v_items,
        subtotal_usd = v_subtotal,
        discount_usd = v_discount,
        total_usd = GREATEST(0, v_subtotal - v_discount),
        total_bs = CASE
            WHEN v_discount > 0 AND v_rate IS NOT NULL THEN GREATEST(0, round((v_subtotal - v_discount) * v_rate, 2))
            ELSE GREATEST(0, v_total_bs)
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

COMMIT;

NOTIFY pgrst, 'reload schema';
