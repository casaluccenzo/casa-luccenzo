BEGIN;
-- Un cero provisional no es un conteo físico confirmado.
ALTER TABLE public.ingredients ADD COLUMN count_pending boolean NOT NULL DEFAULT false;
ALTER TABLE public.ingredients ADD CONSTRAINT ingredient_pending_zero CHECK (NOT count_pending OR stock=0);

CREATE FUNCTION public.cl_first_ingredient_count(p_id text, p_weight numeric)
RETURNS numeric LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE result numeric;
BEGIN
  IF p_weight IS NULL OR p_weight<0 OR p_weight>=1000000 OR p_weight<>round(p_weight,4) THEN
    RAISE EXCEPTION 'Peso inválido';
  END IF;
  UPDATE public.ingredients SET stock=p_weight, count_pending=false, updated_at=now()
    WHERE id=p_id AND count_pending AND stock=0 AND unit='kg'
    RETURNING stock INTO STRICT result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.cl_first_ingredient_count(text,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.cl_first_ingredient_count(text,numeric) TO authenticated;
COMMIT;
