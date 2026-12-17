-- Solo en desarrollo con una sesión de caja, dentro de una transacción reversible.
BEGIN;
DO $check$
DECLARE first_id uuid; second_id uuid; third_id uuid;
BEGIN
  first_id:=public.cl_open_credit('demo-a','Cliente Prueba',10,'A',now(),'v-100001','0412-0000000');
  second_id:=public.cl_open_credit('demo-b','Cliente Prueba',5,'B',now(),'V100002',null);
  IF first_id=second_id THEN RAISE EXCEPTION 'Se mezclaron fichas'; END IF;
  BEGIN
    PERFORM public.cl_open_credit('demo-c','Cliente Prueba',7,'C',now(),'V100001',null);
    RAISE EXCEPTION 'Duplicó crédito activo';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.cl_open_credit('demo-d','Otra Persona',7,'D',now(),'V100001',null);
    RAISE EXCEPTION 'Aceptó otro nombre';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'El documento%' THEN RAISE; END IF; END;
  UPDATE public.debts SET archived_at=now() WHERE uuid='demo-a';
  third_id:=public.cl_open_credit('demo-e','Cliente Prueba',1,'E',now(),'V100001',null);
  IF first_id<>third_id THEN RAISE EXCEPTION 'No reutilizó ficha'; END IF;
  PERFORM public.cl_open_credit('demo-f','Sin documento',3,'F',now(),null,null);
  IF (SELECT amount FROM public.debts WHERE uuid='demo-b')<>5 THEN RAISE EXCEPTION 'Alteró saldo'; END IF;
END $check$;
ROLLBACK;
