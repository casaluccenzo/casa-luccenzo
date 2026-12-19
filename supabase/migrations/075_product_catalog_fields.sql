-- Migración 075: ficha de producto (SKU / código de barras, foto y exento de IVA)
-- y bucket público `product-images` en Supabase Storage (solo admin sube/edita/borra).
--
-- Retrocompatible: las cajas con versiones anteriores omiten estas columnas al
-- hacer upsert y no las borran. NO se otorgan permisos de escritura a `anon`
-- (conserva el endurecimiento de 071_security_hardening.sql).
BEGIN;

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS sku text,
    ADD COLUMN IF NOT EXISTS image_url text,
    ADD COLUMN IF NOT EXISTS tax_exempt boolean NOT NULL DEFAULT false;

-- Mantener alineado el papelón con limón (ya estaba marcado fuera de IVA en js/combos.js).
UPDATE public.products
SET tax_exempt = true
WHERE id = 'papelon_con_limon'
  AND tax_exempt = false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_location_sku_unique
    ON public.products (location_id, lower(btrim(sku)))
    WHERE sku IS NOT NULL AND btrim(sku) <> '';

COMMENT ON COLUMN public.products.sku IS
    'SKU o código de barras opcional, único por sede (case-insensitive, sin espacios extremos).';
COMMENT ON COLUMN public.products.image_url IS
    'URL pública de la foto del producto (Supabase Storage product-images, https:// o /img/).';
COMMENT ON COLUMN public.products.tax_exempt IS
    'true = producto exento de IVA (0%); false = alícuota general 16% incluido.';

-- Bucket público de imágenes de producto (máx. 2 MB; JPEG, PNG, WebP).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('product-images', 'product-images', true, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- Políticas RLS en storage.objects para product-images.
DROP POLICY IF EXISTS product_images_public_read ON storage.objects;
CREATE POLICY product_images_public_read ON storage.objects
    FOR SELECT
    USING (bucket_id = 'product-images');

DROP POLICY IF EXISTS product_images_admin_insert ON storage.objects;
CREATE POLICY product_images_admin_insert ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'product-images'
        AND (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
    );

DROP POLICY IF EXISTS product_images_admin_update ON storage.objects;
CREATE POLICY product_images_admin_update ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'product-images'
        AND (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
    )
    WITH CHECK (
        bucket_id = 'product-images'
        AND (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
    );

DROP POLICY IF EXISTS product_images_admin_delete ON storage.objects;
CREATE POLICY product_images_admin_delete ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'product-images'
        AND (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
    );

COMMIT;

NOTIFY pgrst, 'reload schema';
