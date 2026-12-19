-- Migración 077: categorías de productos editables desde Admin.
BEGIN;

CREATE TABLE IF NOT EXISTS public.product_categories (
    location_id uuid NOT NULL DEFAULT public.get_user_location(),
    slug text NOT NULL,
    name text NOT NULL,
    icon text NOT NULL DEFAULT '📦',
    sort_order integer NOT NULL DEFAULT 50,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (location_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_product_categories_loc_sort
    ON public.product_categories (location_id, sort_order, name);

WITH locs AS (
    SELECT DISTINCT location_id FROM public.products
    UNION
    SELECT '00000000-0000-0000-0000-000000000001'::uuid
),
defaults(slug, name, icon, sort_order) AS (
    VALUES
        ('pastelitos', 'Pastelitos', '🥐', 10),
        ('empanadas', 'Empanadas', '🥟', 20),
        ('minis', 'Minis', '🥐', 30),
        ('bebidas', 'Bebidas', '🥤', 40),
        ('dulces', 'Dulces', '🍬', 50)
)
INSERT INTO public.product_categories (location_id, slug, name, icon, sort_order)
SELECT l.location_id, d.slug, d.name, d.icon, d.sort_order
FROM locs l
CROSS JOIN defaults d
ON CONFLICT (location_id, slug) DO NOTHING;

INSERT INTO public.product_categories (location_id, slug, name, icon, sort_order)
SELECT DISTINCT p.location_id, lower(btrim(p.category)), initcap(btrim(p.category)), '📦', 60
FROM public.products p
WHERE p.category IS NOT NULL AND btrim(p.category) <> ''
ON CONFLICT (location_id, slug) DO NOTHING;

ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_categories_public_read ON public.product_categories;
CREATE POLICY product_categories_public_read ON public.product_categories
    FOR SELECT
    USING (true);

DROP POLICY IF EXISTS product_categories_admin_insert ON public.product_categories;
CREATE POLICY product_categories_admin_insert ON public.product_categories
    FOR INSERT TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
        AND location_id = public.get_user_location()
    );

DROP POLICY IF EXISTS product_categories_admin_update ON public.product_categories;
CREATE POLICY product_categories_admin_update ON public.product_categories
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

DROP POLICY IF EXISTS product_categories_admin_delete ON public.product_categories;
CREATE POLICY product_categories_admin_delete ON public.product_categories
    FOR DELETE TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND public.get_user_role() = 'admin'
        AND location_id = public.get_user_location()
    );

REVOKE ALL ON public.product_categories FROM anon;
GRANT SELECT ON public.product_categories TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_categories TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
