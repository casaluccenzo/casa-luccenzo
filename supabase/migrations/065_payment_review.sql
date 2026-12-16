BEGIN;
-- Cuadre de cobros brutos. La referencia documenta un cotejo manual.
CREATE TABLE public.mobile_receipts (
  location_id uuid NOT NULL DEFAULT public.get_user_location(auth.uid()),
  sale_timestamp timestamptz NOT NULL,
  reference text NOT NULL CHECK (reference ~ '^[0-9]{6,24}$' AND reference !~ '^0+$'),
  amount_bs numeric NOT NULL CHECK (amount_bs>0 AND amount_bs=round(amount_bs,2) AND amount_bs<1e14),
  checked_by uuid NOT NULL DEFAULT auth.uid(),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(location_id,sale_timestamp),
  UNIQUE(location_id,reference)
);
ALTER TABLE public.mobile_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.mobile_receipts TO authenticated;
CREATE POLICY mobile_read ON public.mobile_receipts FOR SELECT TO authenticated
 USING(location_id=public.get_user_location(auth.uid()) AND public.get_user_role(auth.uid()) IN ('admin','venta'));
CREATE POLICY mobile_write ON public.mobile_receipts FOR INSERT TO authenticated
 WITH CHECK(location_id=public.get_user_location(auth.uid()) AND checked_by=auth.uid()
 AND public.get_user_role(auth.uid()) IN ('admin','venta'));

CREATE FUNCTION public.cl_record_mobile(p_stamp timestamptz,p_ref text,p_bs numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE expected numeric;
BEGIN
  SELECT CASE WHEN bool_and(coalesce(bcv_rate,0)>0) THEN round(sum(price*bcv_rate),2) END
    INTO expected FROM public.sales WHERE timestamp=p_stamp AND voided_at IS NULL
    AND location_id=public.get_user_location(auth.uid());
  IF expected IS NULL OR expected<>p_bs THEN
    RAISE EXCEPTION 'Importe diferente o cuenta sin sincronizar. Revisa la tasa y el abono.';
  END IF;
  INSERT INTO public.mobile_receipts(sale_timestamp,reference,amount_bs)
    VALUES(p_stamp,p_ref,p_bs) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.mobile_receipts WHERE sale_timestamp=p_stamp
    AND reference=p_ref AND amount_bs=p_bs) THEN
    RAISE EXCEPTION 'Referencia repetida o cuenta con otro abono. Revisa el banco antes de continuar.';
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION public.cl_tenders() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
WITH grouped AS (
  SELECT s.timestamp AS ts,s.location_id,
    CASE WHEN s.product_id='abono' THEN 'Abono sin método'
      ELSE coalesce(nullif(substring(s.name from '\(Pagado - ([^)]+)\)$'),''),'Sin método') END AS method,
    round(sum(s.price),2) usd,round(sum(s.price*s.bcv_rate),2) bs,
    bool_and(coalesce(s.bcv_rate,0)>0) rated
  FROM public.sales s
  WHERE s.voided_at IS NULL AND s.timestamp>coalesce((SELECT last_close_time FROM public.app_config WHERE id=1),'-infinity')
    AND (s.name ~ '\(Pagado( - [^)]+)?\)$' OR s.product_id='abono')
    AND s.location_id=public.get_user_location(auth.uid())
  GROUP BY 1,2,3
), items AS (
  SELECT g.*,m.amount_bs,
    method IN ('Punto de Venta','Pago Móvil','Transferencia','Biopago','Efectivo Bs.') AND rated AS use_bs
  FROM grouped g LEFT JOIN public.mobile_receipts m ON m.location_id=g.location_id AND m.sale_timestamp=g.ts
), summary AS (
  SELECT method,CASE WHEN use_bs THEN 'Bs' ELSE 'USD' END currency,
    count(*) accounts,sum(CASE WHEN use_bs THEN bs ELSE usd END) expected,
    coalesce(jsonb_agg(ts ORDER BY ts) FILTER(WHERE method='Pago Móvil' AND
      (amount_bs IS NULL OR NOT rated OR amount_bs<>bs)),'[]') missing
  FROM items GROUP BY 1,2
), all_methods AS (
  SELECT * FROM summary UNION ALL
  SELECT label,unit,0,0,'[]'::jsonb FROM (VALUES
    ('Punto de Venta','Bs'),('Pago Móvil','Bs'),('Transferencia','Bs'),
    ('Biopago','Bs'),('Efectivo $','USD'),('Efectivo Bs.','Bs')) methods(label,unit)
    WHERE NOT EXISTS(SELECT FROM summary WHERE method=label AND currency=unit)
)
SELECT jsonb_agg(all_methods ORDER BY method,currency) FROM all_methods
$$;

-- El corte y su cuadre se guardan juntos. Mantener cl_close para cajas antiguas.
CREATE FUNCTION public.cl_close_reviewed(p_previous timestamptz,p_device text,p_rows jsonb,p_ack boolean)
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
    IF amt IS NULL OR amt<0 OR amt>=1e14 OR amt<>round(amt,2) THEN RAISE EXCEPTION 'Importe inválido'; END IF;
    discrepancy:=discrepancy OR amt<>(r->>'expected')::numeric OR r->'missing'<>'[]'::jsonb
      OR (r->>'currency'='USD' AND r->>'method'<>'Efectivo $');
    details:=details||jsonb_build_object('method',r->>'method','currency',r->>'currency',
      'accounts',r->'accounts','expected',r->'expected','actual',amt,
      'difference',amt-(r->>'expected')::numeric,'missing',r->'missing');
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
REVOKE ALL ON FUNCTION public.cl_record_mobile(timestamptz,text,numeric),public.cl_tenders(),public.cl_close_reviewed(timestamptz,text,jsonb,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.cl_record_mobile(timestamptz,text,numeric),public.cl_tenders(),public.cl_close_reviewed(timestamptz,text,jsonb,boolean) TO authenticated;
COMMIT;
