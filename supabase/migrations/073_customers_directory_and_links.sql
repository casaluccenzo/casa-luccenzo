-- Migration 073: directorio unificado de clientes (`customers`) enlazado a
-- `invoices` y `sales` + RPC rápida `cl_customer_directory()` (auditoría dic 2026).
--
-- Objetivo:
--   1. Enriquecer `public.customers` con email, address y updated_at.
--   2. Agregar `customer_id` (+ FK compuesta multi-sede e índice parcial) en
--      `public.invoices` y `public.sales`.
--   3. Backfill idempotente desde facturas emitidas y ventas con cédula/RIF.
--   4. Trigger `trg_invoices_sync_customer` en `public.invoices` a prueba de
--      fallos (EXCEPTION WHEN OTHERS => RETURN NEW) para mantener el directorio
--      siempre al día sin bloquear jamás una factura.
--   5. RPC `cl_customer_directory()` para reemplazar el scan lento de 5 ILIKE
--      sobre toda la tabla `sales` en cada cobro.

BEGIN;

-- 1. Enriquecer public.customers
ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS email text,
    ADD COLUMN IF NOT EXISTS address text,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 2. Enlazar invoices y sales a customers (multi-sede)
ALTER TABLE public.invoices
    ADD COLUMN IF NOT EXISTS customer_id uuid;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.invoices'::regclass
          AND conname = 'invoices_customer_local'
    ) THEN
        ALTER TABLE public.invoices
            ADD CONSTRAINT invoices_customer_local
            FOREIGN KEY (location_id, customer_id)
            REFERENCES public.customers(location_id, id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_invoices_location_customer
    ON public.invoices (location_id, customer_id)
    WHERE customer_id IS NOT NULL;

ALTER TABLE public.sales
    ADD COLUMN IF NOT EXISTS customer_id uuid;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.sales'::regclass
          AND conname = 'sales_customer_local'
    ) THEN
        ALTER TABLE public.sales
            ADD CONSTRAINT sales_customer_local
            FOREIGN KEY (location_id, customer_id)
            REFERENCES public.customers(location_id, id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_location_customer
    ON public.sales (location_id, customer_id)
    WHERE customer_id IS NOT NULL;

-- 3. Normalizador de cédula / RIF (inmutable, seguro con search_path vacío)
CREATE OR REPLACE FUNCTION public.cl_normalize_document(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE
        WHEN v ~ '^[VEJPGC][0-9]{5,12}$' AND v !~ '^[VEJPGC]0+$' THEN v
        ELSE NULL
    END
    FROM (
        SELECT upper(regexp_replace(coalesce(p_raw, ''), '[ .-]', '', 'g')) AS v
    ) t;
$$;

REVOKE ALL ON FUNCTION public.cl_normalize_document(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cl_normalize_document(text) TO authenticated;

-- 4. Backfill idempotente desde invoices
WITH inv_clients AS (
    SELECT DISTINCT ON (i.location_id, doc)
        i.location_id,
        public.cl_normalize_document(i.client_rif) AS doc,
        left(btrim(regexp_replace(coalesce(i.client_name, ''), '[[:space:]]+', ' ', 'g')), 150) AS label,
        CASE
            WHEN regexp_replace(coalesce(i.client_phone, ''), '[ ()-]', '', 'g') ~ '^\+?[0-9]{7,15}$'
                THEN regexp_replace(coalesce(i.client_phone, ''), '[ ()-]', '', 'g')
            ELSE NULL
        END AS phone,
        nullif(btrim(coalesce(i.client_email, '')), '') AS email,
        nullif(btrim(coalesce(i.client_address, '')), '') AS address
    FROM public.invoices i
    WHERE public.cl_normalize_document(i.client_rif) IS NOT NULL
      AND lower(btrim(regexp_replace(coalesce(i.client_name, ''), '[[:space:]]+', ' ', 'g'))) NOT IN ('', 'consumidor final', 'cliente')
      AND lower(btrim(regexp_replace(coalesce(i.client_name, ''), '[[:space:]]+', ' ', 'g'))) !~ '^cliente\s*#?\s*\d*$'
    ORDER BY i.location_id, public.cl_normalize_document(i.client_rif), i.issued_at DESC
)
INSERT INTO public.customers (location_id, name, document, phone, email, address)
SELECT location_id, label, doc, phone, email, address
FROM inv_clients
ON CONFLICT (location_id, document) DO UPDATE SET
    phone = coalesce(public.customers.phone, EXCLUDED.phone),
    email = coalesce(public.customers.email, EXCLUDED.email),
    address = coalesce(public.customers.address, EXCLUDED.address),
    updated_at = now();

-- Backfill adicional desde sales ([Nombre - V-12345678]) sin factura
WITH parsed_sales AS (
    SELECT
        s.location_id,
        s.timestamp,
        (regexp_match(s.name, '\[([^\]]+?)\s+-\s+([VJEGP]\s*-\s*[\d.\-\s]+?)\s*\]', 'i')) AS m
    FROM public.sales s
    WHERE s.voided_at IS NULL
      AND s.name ~* '\[[^\]]+?\s+-\s+[VJEGP]\s*-\s*[\d.\-\s]+?\s*\]'
),
sale_clients AS (
    SELECT DISTINCT ON (location_id, doc)
        location_id,
        public.cl_normalize_document(m[2]) AS doc,
        left(btrim(regexp_replace(coalesce(m[1], ''), '[[:space:]]+', ' ', 'g')), 150) AS label
    FROM parsed_sales
    WHERE m IS NOT NULL
      AND public.cl_normalize_document(m[2]) IS NOT NULL
      AND lower(btrim(regexp_replace(coalesce(m[1], ''), '[[:space:]]+', ' ', 'g'))) NOT IN ('', 'consumidor final', 'cliente')
      AND lower(btrim(regexp_replace(coalesce(m[1], ''), '[[:space:]]+', ' ', 'g'))) !~ '^cliente\s*#?\s*\d*$'
    ORDER BY location_id, public.cl_normalize_document(m[2]), timestamp DESC
)
INSERT INTO public.customers (location_id, name, document)
SELECT location_id, label, doc
FROM sale_clients
ON CONFLICT (location_id, document) DO NOTHING;

-- Enlazar invoices.customer_id
UPDATE public.invoices i
SET customer_id = c.id
FROM public.customers c
WHERE i.customer_id IS NULL
  AND c.location_id = i.location_id
  AND c.document = public.cl_normalize_document(i.client_rif);

-- Enlazar sales.customer_id vía invoice_sales (más preciso)
UPDATE public.sales s
SET customer_id = i.customer_id
FROM public.invoice_sales ivs
JOIN public.invoices i ON i.id = ivs.invoice_id
WHERE s.customer_id IS NULL
  AND s.uuid = ivs.sale_uuid
  AND i.customer_id IS NOT NULL
  AND i.location_id = s.location_id;

-- Enlazar sales.customer_id restante vía documento en sales.name
UPDATE public.sales s
SET customer_id = c.id
FROM public.customers c
WHERE s.customer_id IS NULL
  AND s.name ~* '\[[^\]]+?\s+-\s+[VJEGP]\s*-\s*[\d.\-\s]+?\s*\]'
  AND c.location_id = s.location_id
  AND c.document = public.cl_normalize_document(
      (regexp_match(s.name, '\[[^\]]+?\s+-\s+([VJEGP]\s*-\s*[\d.\-\s]+?)\s*\]', 'i'))[1]
  );

-- 5. Trigger a prueba de fallos en public.invoices
CREATE OR REPLACE FUNCTION public.sync_invoice_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_doc text;
    v_label text;
    v_tel text;
    v_email text;
    v_addr text;
BEGIN
    BEGIN
        v_doc := public.cl_normalize_document(NEW.client_rif);
        v_label := left(btrim(regexp_replace(coalesce(NEW.client_name, ''), '[[:space:]]+', ' ', 'g')), 150);
        IF v_doc IS NULL OR v_label = ''
           OR lower(v_label) IN ('consumidor final', 'cliente')
           OR lower(v_label) ~ '^cliente\s*#?\s*\d*$' THEN
            RETURN NEW;
        END IF;

        v_tel := regexp_replace(coalesce(NEW.client_phone, ''), '[ ()-]', '', 'g');
        IF v_tel !~ '^\+?[0-9]{7,15}$' THEN
            v_tel := NULL;
        END IF;
        v_email := nullif(btrim(coalesce(NEW.client_email, '')), '');
        v_addr := nullif(btrim(coalesce(NEW.client_address, '')), '');

        INSERT INTO public.customers (location_id, name, document, phone, email, address)
        VALUES (NEW.location_id, v_label, v_doc, v_tel, v_email, v_addr)
        ON CONFLICT (location_id, document) DO UPDATE SET
            phone = coalesce(EXCLUDED.phone, public.customers.phone),
            email = coalesce(EXCLUDED.email, public.customers.email),
            address = coalesce(EXCLUDED.address, public.customers.address),
            updated_at = now()
        RETURNING id INTO NEW.customer_id;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_invoice_customer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_invoices_sync_customer ON public.invoices;
CREATE TRIGGER trg_invoices_sync_customer
    BEFORE INSERT OR UPDATE OF client_name, client_rif, client_phone, client_email, client_address
    ON public.invoices
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_invoice_customer();

-- 6. RPC rápida para el directorio de clientes en caja (respeta RLS de customers_local)
CREATE OR REPLACE FUNCTION public.cl_customer_directory()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT coalesce(
        jsonb_agg(
            jsonb_build_object(
                'id', c.id,
                'name', c.name,
                'document', c.document,
                'phone', c.phone,
                'email', c.email,
                'address', c.address,
                'visits', GREATEST(1, coalesce(inv.cnt, 0) + coalesce(db.cnt, 0)),
                'last_ts', GREATEST(inv.last_ts, db.last_ts, c.updated_at)
            )
            ORDER BY GREATEST(1, coalesce(inv.cnt, 0) + coalesce(db.cnt, 0)) DESC,
                     GREATEST(inv.last_ts, db.last_ts, c.updated_at) DESC NULLS LAST
        ),
        '[]'::jsonb
    )
    FROM public.customers c
    LEFT JOIN (
        SELECT location_id, customer_id, count(*)::int AS cnt, max(sale_timestamp) AS last_ts
        FROM public.invoices
        WHERE status = 'emitida' AND customer_id IS NOT NULL
        GROUP BY 1, 2
    ) inv ON inv.location_id = c.location_id AND inv.customer_id = c.id
    LEFT JOIN (
        SELECT location_id, customer_id, count(*)::int AS cnt, max(timestamp) AS last_ts
        FROM public.debts
        WHERE customer_id IS NOT NULL
        GROUP BY 1, 2
    ) db ON db.location_id = c.location_id AND db.customer_id = c.id;
$$;

REVOKE ALL ON FUNCTION public.cl_customer_directory() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cl_customer_directory() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
