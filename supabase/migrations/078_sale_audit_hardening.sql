-- Migración 078: refuerza la auditoría no-bloqueante de ventas en el servidor.
--
-- Mantiene el principio de la migración 050: NUNCA rechazar ni bloquear una venta.
-- Si algo inesperado ocurre dentro del trigger, el error se atrapa y solo emite
-- un WARNING para que la venta siempre se guarde.
--
-- Reglas nuevas añadidas a check_sale_price() (sin alterar sale_price_issue()):
--   1. precio_invalido     : precio NULL o negativo en productos que no son 'discount'.
--   2. tasa_bcv_invalida   : tasa BCV NULL o <= 0 cuando la venta tiene monto <> 0.
--   3. tasa_bcv_desfasada  : tasa BCV desviada más de ±15% respecto al último valor
--                            oficial registrado en bcv_rate_history (ventana de 7 días).
--   4. fecha_desfasada     : solo en INSERT, venta con fecha > +24h en el futuro o
--                            > 7 días en el pasado (reloj de caja desfasado).
--
-- Además añade índice parcial sobre alertas pendientes (reviewed_at IS NULL) para
-- acelerar Resumen y Centro de Control (/api/system-status).
BEGIN;

CREATE INDEX IF NOT EXISTS idx_sale_price_alerts_unreviewed
    ON public.sale_price_alerts (location_id, created_at DESC)
    WHERE reviewed_at IS NULL;

CREATE OR REPLACE FUNCTION public.check_sale_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    chk        record;
    v_reason   text := NULL;
    v_expected text := NULL;
    v_sale_date date;
    v_ref_rate numeric;
BEGIN
    BEGIN
        IF NEW.voided_at IS NOT NULL THEN
            DELETE FROM public.sale_price_alerts WHERE sale_uuid = NEW.uuid;
            RETURN NEW;
        END IF;

        -- 1. Precio nulo o negativo en líneas que no son descuentos
        IF NEW.price IS NULL OR (NEW.product_id IS DISTINCT FROM 'discount' AND NEW.price < 0) THEN
            v_reason := 'precio_invalido';
            v_expected := 'precio >= $0';
        ELSE
            -- 2. Reglas de precio existentes (migraciones 050 + 076)
            SELECT * INTO chk
            FROM public.sale_price_issue(NEW.product_id, NEW.name, NEW.price, NEW.bcv_rate, NEW."timestamp");
            v_reason := chk.reason;
            v_expected := chk.expected;
        END IF;

        -- 3. Tasa BCV ausente o <= 0 en una venta con monto distinto de 0
        IF v_reason IS NULL
           AND (NEW.bcv_rate IS NULL OR NEW.bcv_rate <= 0)
           AND coalesce(NEW.price, 0) <> 0 THEN
            v_reason := 'tasa_bcv_invalida';
            v_expected := 'tasa BCV > 0';
        END IF;

        -- 4. Tasa BCV desviada > ±15% frente a la última oficial (últimos 7 días)
        IF v_reason IS NULL AND NEW.bcv_rate > 0 THEN
            v_sale_date := (coalesce(NEW."timestamp", now()) AT TIME ZONE 'America/Caracas')::date;
            SELECT h.bcv_rate INTO v_ref_rate
            FROM public.bcv_rate_history h
            WHERE h.rate_date <= v_sale_date
              AND h.rate_date >= v_sale_date - 7
              AND h.bcv_rate > 0
            ORDER BY h.rate_date DESC
            LIMIT 1;

            IF v_ref_rate IS NOT NULL AND abs(NEW.bcv_rate - v_ref_rate) > v_ref_rate * 0.15 THEN
                v_reason := 'tasa_bcv_desfasada';
                v_expected := 'Bs ' || round(v_ref_rate, 2) || ' (±15%)';
            END IF;
        END IF;

        -- 5. Fecha muy desfasada al insertar (posible reloj de caja mal puesto)
        IF v_reason IS NULL
           AND TG_OP = 'INSERT'
           AND NEW."timestamp" IS NOT NULL
           AND (NEW."timestamp" > now() + interval '24 hours'
                OR NEW."timestamp" < now() - interval '7 days') THEN
            v_reason := 'fecha_desfasada';
            v_expected := 'fecha dentro de ±24h / 7d';
        END IF;

        IF v_reason IS NULL THEN
            DELETE FROM public.sale_price_alerts WHERE sale_uuid = NEW.uuid;
        ELSE
            INSERT INTO public.sale_price_alerts AS a
                (sale_uuid, location_id, sale_timestamp, product_id, name, price, bcv_rate, paid_bs, expected, reason)
            VALUES
                (NEW.uuid, NEW.location_id, NEW."timestamp", NEW.product_id, NEW.name, NEW.price, NEW.bcv_rate,
                 CASE WHEN NEW.bcv_rate > 0 AND NEW.price IS NOT NULL THEN round(NEW.price * NEW.bcv_rate, 2) END,
                 v_expected, v_reason)
            ON CONFLICT (sale_uuid) DO UPDATE SET
                location_id = EXCLUDED.location_id, sale_timestamp = EXCLUDED.sale_timestamp,
                product_id = EXCLUDED.product_id, name = EXCLUDED.name, price = EXCLUDED.price,
                bcv_rate = EXCLUDED.bcv_rate, paid_bs = EXCLUDED.paid_bs, expected = EXCLUDED.expected,
                reason = EXCLUDED.reason, created_at = now(), reviewed_at = NULL, reviewed_by = NULL;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        -- La auditoría es secundaria: la venta tiene que guardarse siempre.
        RAISE WARNING 'check_sale_price falló para %: %', NEW.uuid, SQLERRM;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.check_sale_price() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_check_sale_price ON public.sales;
CREATE TRIGGER trg_check_sale_price
    AFTER INSERT OR UPDATE OF price, product_id, name, bcv_rate, voided_at ON public.sales
    FOR EACH ROW EXECUTE FUNCTION public.check_sale_price();

COMMIT;
