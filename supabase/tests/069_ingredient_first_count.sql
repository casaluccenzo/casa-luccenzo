-- Datos ficticios en desarrollo, con reversión completa.
BEGIN;
INSERT INTO public.ingredients(id,name,stock,unit,count_pending)
VALUES ('molida','Carne molida guisada',0,'kg',true),
       ('ricota','Ricota',0,'kg',true),
       ('tocineta','Tocineta picada',0,'kg',true)
ON CONFLICT (id) DO NOTHING;
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.ingredients WHERE id IN ('molida','ricota','tocineta') AND count_pending AND stock=0 AND unit='kg')<>3 THEN RAISE EXCEPTION 'Faltan fichas'; END IF;
  PERFORM public.cl_dispatch('prueba-pendiente-69','ricota','Prueba',1,'unidad','{"ricota":20,"tocineta":10}');
  IF NOT EXISTS(SELECT FROM public.ingredients WHERE id='ricota' AND count_pending AND stock=0) THEN RAISE EXCEPTION 'Conteo alterado'; END IF;
  PERFORM public.cl_first_ingredient_count('ricota',1.25);
  PERFORM public.cl_first_ingredient_count('molida',0);
  BEGIN
    PERFORM public.cl_first_ingredient_count('ricota',5);
    RAISE EXCEPTION 'Doble conteo';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  BEGIN
    PERFORM public.cl_first_ingredient_count('tocineta',-1);
    RAISE EXCEPTION 'Aceptó negativo';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Peso inválido' THEN RAISE; END IF; END;
  PERFORM public.cl_dispatch('prueba-contada-69','ricota','Prueba',1,'unidad','{"ricota":20,"tocineta":10}');
  IF NOT EXISTS(SELECT FROM public.ingredients WHERE id='ricota' AND NOT count_pending AND stock=1.23) OR
    NOT EXISTS(SELECT FROM public.ingredients WHERE id='molida' AND NOT count_pending AND stock=0)
    THEN RAISE EXCEPTION 'Peso incorrecto'; END IF;
END $test$;
ROLLBACK;
