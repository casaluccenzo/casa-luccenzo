-- Migración 079: Deducción opcional de recetas por venta directa en caja.
-- Opt-in por producto (`products.deduct_recipe_on_sale = false` por defecto) para no
-- duplicar el descuento de los pastelitos (que ya descuentan al despachar tanda desde
-- Cocina con `062_despacho_receta.sql`).
--
-- Regla de oro: ningún trigger sobre `sales` puede bloquear una venta. Cualquier error
-- queda en RAISE WARNING y el INSERT/UPDATE continúa normalmente.

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS deduct_recipe_on_sale boolean NOT NULL DEFAULT false;

-- Recetas configurables por producto (gramos o ml por unidad vendida).
CREATE TABLE IF NOT EXISTS public.product_recipes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001'::uuid REFERENCES public.locations(id),
    product_id text NOT NULL,
    ingredient_id text NOT NULL,
    grams_per_unit numeric NOT NULL CHECK (grams_per_unit > 0 AND grams_per_unit <= 100000),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (location_id, product_id, ingredient_id)
);

CREATE INDEX IF NOT EXISTS idx_product_recipes_loc_prod
    ON public.product_recipes (location_id, product_id);

ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_recipes_select ON public.product_recipes;
CREATE POLICY product_recipes_select
    ON public.product_recipes FOR SELECT TO authenticated
    USING (location_id = (SELECT public.get_user_location()));

DROP POLICY IF EXISTS product_recipes_insert ON public.product_recipes;
CREATE POLICY product_recipes_insert
    ON public.product_recipes FOR INSERT TO authenticated
    WITH CHECK (
        (SELECT public.get_user_role()) = 'admin'
        AND location_id = (SELECT public.get_user_location())
    );

DROP POLICY IF EXISTS product_recipes_update ON public.product_recipes;
CREATE POLICY product_recipes_update
    ON public.product_recipes FOR UPDATE TO authenticated
    USING (
        (SELECT public.get_user_role()) = 'admin'
        AND location_id = (SELECT public.get_user_location())
    )
    WITH CHECK (
        (SELECT public.get_user_role()) = 'admin'
        AND location_id = (SELECT public.get_user_location())
    );

DROP POLICY IF EXISTS product_recipes_delete ON public.product_recipes;
CREATE POLICY product_recipes_delete
    ON public.product_recipes FOR DELETE TO authenticated
    USING (
        (SELECT public.get_user_role()) = 'admin'
        AND location_id = (SELECT public.get_user_location())
    );

REVOKE ALL ON public.product_recipes FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_recipes TO authenticated;

-- Registro auditable e idempotente de deducciones aplicadas por cada venta.
CREATE TABLE IF NOT EXISTS public.sale_recipe_deductions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id uuid NOT NULL REFERENCES public.locations(id),
    sale_uuid text NOT NULL,
    product_id text NOT NULL,
    ingredient_id text NOT NULL,
    kg_deducted numeric NOT NULL CHECK (kg_deducted > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    reversed_at timestamptz,
    UNIQUE (sale_uuid, ingredient_id)
);

CREATE INDEX IF NOT EXISTS idx_sale_recipe_deductions_loc_sale
    ON public.sale_recipe_deductions (location_id, sale_uuid);

ALTER TABLE public.sale_recipe_deductions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sale_recipe_deductions_select ON public.sale_recipe_deductions;
CREATE POLICY sale_recipe_deductions_select
    ON public.sale_recipe_deductions FOR SELECT TO authenticated
    USING (location_id = (SELECT public.get_user_location()));

REVOKE ALL ON public.sale_recipe_deductions FROM anon;
GRANT SELECT ON public.sale_recipe_deductions TO authenticated;

-- Trigger a prueba de fallos en public.sales:
-- - En INSERT (no anulada): si el producto tiene deduct_recipe_on_sale = true, descuenta
--   los ingredientes en kg según public.product_recipes y anota en sale_recipe_deductions.
-- - En UPDATE (al pasar voided_at de NULL a NOT NULL): revierte los descuentos pendientes.
CREATE OR REPLACE FUNCTION public.trg_fn_sales_deduct_recipe()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_opt_in boolean := false;
    v_stock numeric;
    v_kg numeric;
    v_ded_id uuid;
    r record;
    d record;
BEGIN
    IF TG_OP = 'INSERT' AND NEW.voided_at IS NULL THEN
        SELECT deduct_recipe_on_sale
          INTO v_opt_in
          FROM public.products
         WHERE id = NEW.product_id
           AND location_id = NEW.location_id;

        IF NOT COALESCE(v_opt_in, false) THEN
            RETURN NEW;
        END IF;

        FOR r IN
            SELECT ingredient_id, grams_per_unit
              FROM public.product_recipes
             WHERE location_id = NEW.location_id
               AND product_id = NEW.product_id
             ORDER BY ingredient_id
        LOOP
            v_kg := ROUND(r.grams_per_unit / 1000.0, 6);
            IF v_kg IS NULL OR v_kg <= 0 THEN
                CONTINUE;
            END IF;

            SELECT stock
              INTO v_stock
              FROM public.ingredients
             WHERE id = r.ingredient_id
               AND location_id = NEW.location_id
               AND unit = 'kg'
               FOR UPDATE;

            IF NOT FOUND THEN
                CONTINUE;
            END IF;

            INSERT INTO public.sale_recipe_deductions (
                location_id, sale_uuid, product_id, ingredient_id, kg_deducted
            )
            VALUES (
                NEW.location_id, NEW.uuid, NEW.product_id, r.ingredient_id, v_kg
            )
            ON CONFLICT (sale_uuid, ingredient_id) DO NOTHING
            RETURNING id INTO v_ded_id;

            IF v_ded_id IS NOT NULL THEN
                UPDATE public.ingredients
                   SET stock = GREATEST(0, COALESCE(stock, 0) - v_kg),
                       updated_at = now()
                 WHERE id = r.ingredient_id
                   AND location_id = NEW.location_id
                   AND unit = 'kg';
            END IF;
        END LOOP;

    ELSIF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
        FOR d IN
            SELECT id, location_id, ingredient_id, kg_deducted
              FROM public.sale_recipe_deductions
             WHERE sale_uuid = NEW.uuid
               AND reversed_at IS NULL
             ORDER BY ingredient_id
               FOR UPDATE
        LOOP
            UPDATE public.ingredients
               SET stock = COALESCE(stock, 0) + d.kg_deducted,
                   count_pending = false,
                   updated_at = now()
             WHERE id = d.ingredient_id
               AND location_id = d.location_id
               AND unit = 'kg';

            UPDATE public.sale_recipe_deductions
               SET reversed_at = now()
             WHERE id = d.id;
        END LOOP;
    END IF;

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RAISE WARNING 'trg_fn_sales_deduct_recipe fallo en %: %', NEW.uuid, SQLERRM;
        RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_sales_deduct_recipe() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_sales_deduct_recipe ON public.sales;
CREATE TRIGGER trg_sales_deduct_recipe
    AFTER INSERT OR UPDATE OF voided_at ON public.sales
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_fn_sales_deduct_recipe();
