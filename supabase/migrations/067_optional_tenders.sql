-- NULL conserva un conteo omitido sin inventar un faltante ni un cuadre.
BEGIN;
CREATE OR REPLACE FUNCTION public.cl_close_reviewed(p_previous timestamptz,p_device text,p_rows jsonb,p_ack boolean)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE cut timestamptz; snapshot jsonb; r jsonb; amt numeric; details jsonb:='[]'; discrepancy boolean:=false;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('admin','venta') OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sin acceso a caja';
  END IF;
  PERFORM 1 FROM public.app_config WHERE id=1 AND last_close_time IS NOT DISTINCT FROM p_previous FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actualiza el corte antes de cerrar'; END IF;
  snapshot:=public.cl_tenders();
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)<>jsonb_array_length(snapshot) THEN
    RAISE EXCEPTION 'Los cobros cambiaron. Vuelve a abrir el cierre.';
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(snapshot) LOOP
    SELECT (x->>'actual')::numeric INTO STRICT amt FROM jsonb_array_elements(p_rows) x WHERE x-'actual'=r;
    IF amt<0 OR amt>=1e14 OR amt<>round(amt,2) THEN RAISE EXCEPTION 'Importe inválido'; END IF;
    discrepancy:=discrepancy OR (amt IS NOT NULL AND amt<>(r->>'expected')::numeric) OR (r->>'mismatches')::int>0
      OR (r->>'currency'='USD' AND r->>'method'<>'Efectivo $');
    details:=details||jsonb_build_object('method',r->>'method','currency',r->>'currency',
      'accounts',r->'accounts','expected',r->'expected','actual',amt,
      'difference',amt-(r->>'expected')::numeric,'missing',r->'missing','mismatches',r->'mismatches');
  END LOOP;
  IF discrepancy AND p_ack IS NOT TRUE THEN RAISE EXCEPTION 'Revisa las diferencias antes de cerrar'; END IF;
  UPDATE public.app_config SET last_close_time=date_trunc('milliseconds',clock_timestamp()),updated_at=now()
    WHERE id=1 AND last_close_time IS NOT DISTINCT FROM p_previous RETURNING last_close_time INTO cut;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actualiza el corte antes de cerrar'; END IF;
  INSERT INTO public.day_closes(id,closed_at,device_id,location_id,totals)
    VALUES(gen_random_uuid()::text,cut,p_device,public.get_user_location(auth.uid()),
      jsonb_build_object('payments',details,'differences_accepted',discrepancy));
  RETURN cut;
END $$;
COMMIT;
