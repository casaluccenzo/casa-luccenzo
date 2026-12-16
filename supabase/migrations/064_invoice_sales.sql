BEGIN;
-- 064. El UUID de la factura une todas las líneas, incluidas las cobradas aparte.
-- La hora solo sirve para localizar la cuenta al emitir. No se modifican ventas.
CREATE TABLE public.invoice_sales (
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  sale_uuid text NOT NULL REFERENCES public.sales(uuid),
  PRIMARY KEY (invoice_id,sale_uuid)
);
CREATE INDEX invoice_sales_sale_idx ON public.invoice_sales(sale_uuid);
ALTER TABLE public.invoice_sales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invoice_sales FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.invoice_sales TO authenticated;
CREATE POLICY invoice_sales_read ON public.invoice_sales FOR SELECT TO authenticated
  USING (EXISTS (SELECT FROM public.invoices i WHERE i.id=invoice_id)
    AND EXISTS (SELECT FROM public.sales s WHERE s.uuid=sale_uuid));

-- La caja agrupa por descripción y promedia el precio. Admite la precisión
-- de seis decimales de ventas. El redondeo antiguo solo se usa al migrar.
CREATE FUNCTION public.invoice_difference(i public.invoices, legacy boolean DEFAULT false)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $fn$
  WITH lines AS (
    SELECT trim(regexp_replace(regexp_replace(s.name, '\s*\[[^]]*\]', '', 'g'),
               '\s*\((Pagado|Punto|Pago|Efectivo|Biopago)[^)]*\)', '', 'gi')) label,
           s.price, s.bcv_rate
    FROM public.sales s
    WHERE s.location_id=i.location_id AND s.timestamp=i.sale_timestamp AND s.voided_at IS NULL
      AND s.product_id NOT IN ('delivery','abono')
      AND NOT (s.product_id='papelon_con_limon' AND s.timestamp >= '2026-11-20 04:00Z')
  ), sold AS (
    SELECT label,count(*) qty,sum(price) amount FROM lines GROUP BY label
  ), billed AS (
    SELECT trim(j->>'desc') label,sum((j->>'qty')::numeric) qty,
           sum((j->>'qty')::numeric*(j->>'price')::numeric) amount
    FROM jsonb_array_elements(i.items) j GROUP BY 1
  ), cmp AS (
    SELECT s.qty units,b.qty billed_units,s.amount sold_usd,b.amount billed_usd
    FROM sold s FULL JOIN billed b USING(label)
  )
  SELECT CASE
    WHEN NOT EXISTS (SELECT FROM lines) THEN 'No hay ventas facturables sincronizadas'
    WHEN EXISTS (SELECT FROM cmp WHERE units IS DISTINCT FROM billed_units)
      THEN 'Los productos o cantidades no coinciden con la venta'
    WHEN EXISTS (SELECT FROM lines WHERE bcv_rate IS NULL OR bcv_rate<=0 OR round(bcv_rate,4)<>i.bcv_rate)
      THEN 'La tasa no coincide con la venta'
    WHEN EXISTS (SELECT FROM cmp WHERE sold_usd IS NULL OR billed_usd IS NULL
         OR abs(sold_usd-billed_usd)>units*0.00000051
         AND NOT (legacy AND round(sold_usd/units,2)*units=billed_usd))
      THEN 'Los precios no coinciden con la venta'
    WHEN legacy AND round((SELECT sum(amount) FROM billed),2)=i.total_usd
      AND round((SELECT sum(amount) FROM billed)*i.bcv_rate,2)=i.total_bs THEN NULL
    WHEN abs((SELECT sum(price) FROM lines)-i.total_usd)>0.0051
      OR abs((SELECT sum(price) FROM lines)*i.bcv_rate-i.total_bs)>
         0.0051+(SELECT count(*) FROM lines)*i.bcv_rate*0.00000051
      THEN 'El total en dólares o bolívares no coincide con la venta'
  END
$fn$;
REVOKE ALL ON FUNCTION public.invoice_difference(public.invoices,boolean) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.link_invoice_sales() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE reason text;
BEGIN
  -- Se ejecuta dentro de issue_invoice. Cualquier diferencia revierte también
  -- el incremento del contador. No hay triggers nuevos sobre las ventas.
  PERFORM 1 FROM public.sales s WHERE s.location_id=NEW.location_id
    AND s.timestamp=NEW.sale_timestamp AND s.voided_at IS NULL ORDER BY s.uuid FOR SHARE;
  reason := public.invoice_difference(NEW);
  IF reason IS NOT NULL THEN
    RAISE EXCEPTION '% (factura pendiente). Sincronice y revise la cuenta.', reason USING ERRCODE='22023';
  END IF;
  INSERT INTO public.invoice_sales(invoice_id,sale_uuid)
    SELECT NEW.id,s.uuid FROM public.sales s WHERE s.location_id=NEW.location_id
      AND s.timestamp=NEW.sale_timestamp AND s.voided_at IS NULL;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.link_invoice_sales() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER link_invoice_sales AFTER INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.link_invoice_sales();

-- Solo cuentas vigentes comprobables. Conservar el documento original intacto.
WITH verified AS MATERIALIZED (
  SELECT i.id,i.location_id,i.sale_timestamp FROM public.invoices i
  WHERE i.status='emitida' AND public.invoice_difference(i,true) IS NULL
)
INSERT INTO public.invoice_sales(invoice_id,sale_uuid)
SELECT i.id,s.uuid FROM verified i JOIN public.sales s
  ON s.location_id=i.location_id AND s.timestamp=i.sale_timestamp AND s.voided_at IS NULL;
COMMIT;
