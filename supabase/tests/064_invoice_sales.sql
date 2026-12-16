BEGIN;
DO $test$
DECLARE
 t timestamptz := '2037-03-15 15:32:21Z';
 k text := gen_random_uuid()::text;
 inv uuid;
 j integer;
BEGIN
 INSERT INTO public.sales(uuid,product_id,name,price,timestamp,bcv_rate) VALUES
 (k,'pollo','Pollo [Prueba] (Pagado - Punto)',2.123456,t,900),
 (k||'p','papelon_con_limon','Papelón',1,t,900),
 (k||'d','delivery','Delivery',1,t,900);
 FOR j IN 1..8 LOOP
  BEGIN
   INSERT INTO public.invoices(number,control_number,verify_code,sale_timestamp,
    client_name,client_rif,client_rif_key,bcv_rate,items,total_usd,base_usd,iva_usd,total_bs,base_bs,iva_bs)
   VALUES (987654,'00-00987654','ABC23456',case when j=1 then t+interval '1 day' else t end,
    'Prueba','V12345678','V12345678',case when j=2 then 910 else 900 end,
    jsonb_build_array(jsonb_build_object('desc',case when j=3 then 'Otro' else 'Pollo' end,
    'qty',case when j=4 then 2 else 1 end,'price',case when j=5 then 2.12 else 2.123456 end)),
    case when j=6 then 3 else 2.12 end,1.83,0.29,case when j=7 then 1900 else 1911.11 end,1647.51,263.60)
   RETURNING id INTO inv;
   IF j<>8 THEN RAISE EXCEPTION 'Se aceptó una diferencia %',j; END IF;
  EXCEPTION WHEN SQLSTATE '22023' THEN
   IF j=8 OR SQLERRM NOT LIKE '%factura pendiente%' THEN RAISE; END IF;
  END;
 END LOOP;
 IF (SELECT count(*) FROM public.invoice_sales WHERE invoice_id=inv)<>3 THEN RAISE EXCEPTION 'Faltan vínculos'; END IF;
END
$test$;
SELECT 'OK' AS verificacion;
ROLLBACK;
