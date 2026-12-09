-- Migration 057: ocultar productos desde la caja ("Editar producto").
-- Gustavo quiere ir limpiando la lista de la caja (cosas que ya no se venden
-- o no hay) sin pedir un cambio de código cada vez. Hasta ahora solo se podía
-- ocultar una categoría entera por código (js/combos.js, Combos.HIDDEN).
--
-- hidden = true: el producto no sale en la caja, la vitrina, la cocina ni el
-- menú web. NO borra nada: el producto, su precio y sus ventas viejas siguen
-- en la base, así que cierres, PDF, IVA y Rentabilidad suman igual.
--
-- Columna nueva en una tabla existente: hereda los GRANT de la tabla (el
-- cambio de Supabase del 30/10 solo afecta tablas nuevas). Igual se repiten
-- abajo por seguridad; no hacen daño. Las cajas con la versión anterior no
-- mandan esta columna en sus upserts, así que no la borran.
BEGIN;

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.products.hidden IS
    'true = ya no se vende: no sale en la caja ni en el menú web. No borra el producto ni sus ventas.';

GRANT SELECT, INSERT, UPDATE, DELETE ON public.products TO anon, authenticated, service_role;

COMMIT;

-- Que la API vea la columna nueva sin esperar.
NOTIFY pgrst, 'reload schema';
