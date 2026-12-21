-- =====================================================================
-- EL PUÑO GUAYANÉS: base propia (proyecto Supabase "el-puno").
-- OTRO SISTEMA, aparte de Casa Luccenzo. Pegar UNA sola vez en
-- SQL Editor > New query > Run, en el proyecto el-puno (base vacía).
-- Crea: tablas y permisos del sistema, el menú de El Puño (precios fijos
-- en Bs) y el usuario "ventas" para entrar a /el-puno/.
-- =====================================================================
--
-- PostgreSQL database dump
--



SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--



--
-- Name: admin_set_user_pin(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_user_pin(p_target_user_id uuid, p_pin text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  -- 1. Server-side role verification (Do not trust client-side role checks)
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Solo un administrador puede asignar PIN a otro usuario.';
  END IF;

  -- 2. Validate PIN length
  IF p_pin IS NULL OR length(trim(p_pin)) < 4 THEN
    RAISE EXCEPTION 'El PIN debe tener al menos 4 dígitos.';
  END IF;

  -- 3. Perform update for target user ID
  UPDATE public.profiles
  SET pin_hash = crypt(trim(p_pin), gen_salt('bf'))
  WHERE id = p_target_user_id;
END;
$$;


--
-- Name: check_sale_price(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_sale_price() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
    chk        record;
    v_reason   text := NULL;
    v_expected text := NULL;
    v_sale_date date;
    v_ref_rate numeric;
BEGIN
    BEGIN
        IF NEW.voided_at IS NOT NULL THEN
            DELETE FROM public.sale_price_alerts WHERE sale_uuid = NEW.uuid;
            RETURN NEW;
        END IF;

        -- 1. Precio nulo o negativo en líneas que no son descuentos
        IF NEW.price IS NULL OR (NEW.product_id IS DISTINCT FROM 'discount' AND NEW.price < 0) THEN
            v_reason := 'precio_invalido';
            v_expected := 'precio >= $0';
        ELSE
            -- 2. Reglas de precio existentes (migraciones 050 + 076)
            SELECT * INTO chk
            FROM public.sale_price_issue(NEW.product_id, NEW.name, NEW.price, NEW.bcv_rate, NEW."timestamp");
            v_reason := chk.reason;
            v_expected := chk.expected;
        END IF;

        -- 3. Tasa BCV ausente o <= 0 en una venta con monto distinto de 0
        IF v_reason IS NULL
           AND (NEW.bcv_rate IS NULL OR NEW.bcv_rate <= 0)
           AND coalesce(NEW.price, 0) <> 0 THEN
            v_reason := 'tasa_bcv_invalida';
            v_expected := 'tasa BCV > 0';
        END IF;

        -- 4. Tasa BCV desviada > ±15% frente a la última oficial (últimos 7 días)
        IF v_reason IS NULL AND NEW.bcv_rate > 0 THEN
            v_sale_date := (coalesce(NEW."timestamp", now()) AT TIME ZONE 'America/Caracas')::date;
            SELECT h.bcv_rate INTO v_ref_rate
            FROM public.bcv_rate_history h
            WHERE h.rate_date <= v_sale_date
              AND h.rate_date >= v_sale_date - 7
              AND h.bcv_rate > 0
            ORDER BY h.rate_date DESC
            LIMIT 1;

            IF v_ref_rate IS NOT NULL AND abs(NEW.bcv_rate - v_ref_rate) > v_ref_rate * 0.15 THEN
                v_reason := 'tasa_bcv_desfasada';
                v_expected := 'Bs ' || round(v_ref_rate, 2) || ' (±15%)';
            END IF;
        END IF;

        -- 5. Fecha muy desfasada al insertar (posible reloj de caja mal puesto)
        IF v_reason IS NULL
           AND TG_OP = 'INSERT'
           AND NEW."timestamp" IS NOT NULL
           AND (NEW."timestamp" > now() + interval '24 hours'
                OR NEW."timestamp" < now() - interval '7 days') THEN
            v_reason := 'fecha_desfasada';
            v_expected := 'fecha dentro de ±24h / 7d';
        END IF;

        IF v_reason IS NULL THEN
            DELETE FROM public.sale_price_alerts WHERE sale_uuid = NEW.uuid;
        ELSE
            INSERT INTO public.sale_price_alerts AS a
                (sale_uuid, location_id, sale_timestamp, product_id, name, price, bcv_rate, paid_bs, expected, reason)
            VALUES
                (NEW.uuid, NEW.location_id, NEW."timestamp", NEW.product_id, NEW.name, NEW.price, NEW.bcv_rate,
                 CASE WHEN NEW.bcv_rate > 0 AND NEW.price IS NOT NULL THEN round(NEW.price * NEW.bcv_rate, 2) END,
                 v_expected, v_reason)
            ON CONFLICT (sale_uuid) DO UPDATE SET
                location_id = EXCLUDED.location_id, sale_timestamp = EXCLUDED.sale_timestamp,
                product_id = EXCLUDED.product_id, name = EXCLUDED.name, price = EXCLUDED.price,
                bcv_rate = EXCLUDED.bcv_rate, paid_bs = EXCLUDED.paid_bs, expected = EXCLUDED.expected,
                reason = EXCLUDED.reason, created_at = now(), reviewed_at = NULL, reviewed_by = NULL;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        -- La auditoría es secundaria: la venta tiene que guardarse siempre.
        RAISE WARNING 'check_sale_price falló para %: %', NEW.uuid, SQLERRM;
    END;
    RETURN NEW;
END;
$_$;


--
-- Name: cl_add_ingredient(text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_add_ingredient(p_id text, p_amount numeric) RETURNS numeric
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare total numeric;
begin
  if p_amount is null or p_amount<=0 then raise exception 'Cantidad inválida'; end if;
  update public.ingredients set stock=coalesce(stock,0)+p_amount,updated_at=now()
  where id=p_id returning stock into strict total;
  return total;
end $$;


--
-- Name: cl_close(timestamp with time zone, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_close(p_previous timestamp with time zone, p_device text) RETURNS timestamp with time zone
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare cut timestamptz;
begin
  update public.app_config set last_close_time=date_trunc('milliseconds',clock_timestamp()), updated_at=now()
  where id=1 and last_close_time is not distinct from p_previous
  returning last_close_time into cut;
  if not found then raise exception 'Actualiza el corte antes de cerrar'; end if;
  insert into public.day_closes(id,closed_at,device_id) values(gen_random_uuid()::text,cut,p_device);
  return cut;
end $$;


--
-- Name: cl_close_reviewed(timestamp with time zone, text, jsonb, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_close_reviewed(p_previous timestamp with time zone, p_device text, p_rows jsonb, p_ack boolean) RETURNS timestamp with time zone
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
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
END $_$;


--
-- Name: cl_correct(timestamp with time zone, text[], jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_correct(p_stamp timestamp with time zone, p_old text[], p_rows jsonb) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare ids text[];
begin
  if coalesce(jsonb_array_length(p_rows),0)=0 or coalesce(cardinality(p_old),0)=0 then raise exception 'Cuenta vacía'; end if;
  perform pg_advisory_xact_lock(hashtextextended(extract(epoch from p_stamp)::text,0));
  select array_agg(uuid order by uuid) into ids from (
    select uuid from public.sales where timestamp=p_stamp and voided_at is null for update
  ) s;
  if ids is distinct from array(select unnest(p_old) order by 1) then raise exception 'Cuenta modificada'; end if;
  update public.sales set voided_at=now(),void_reason='Corrección de cuenta'
  where uuid=any(ids) and voided_at is null;
  if exists(select 1 from public.sales where uuid=any(ids) and voided_at is null) then raise exception 'Cuenta sin actualizar'; end if;
  insert into public.sales(uuid,product_id,name,price,timestamp,bcv_rate,cost_at_sale)
  select uuid,product_id,name,price,p_stamp,bcv_rate,cost_at_sale from jsonb_to_recordset(p_rows)
  as r(uuid text,product_id text,name text,price numeric,bcv_rate numeric,cost_at_sale numeric);
  return true;
end $$;


--
-- Name: cl_customer_directory(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_customer_directory() RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
    SELECT coalesce(
        jsonb_agg(
            jsonb_build_object(
                'id', c.id,
                'name', c.name,
                'document', c.document,
                'phone', c.phone,
                'email', c.email,
                'address', c.address,
                'visits', GREATEST(1, coalesce(inv.cnt, 0) + coalesce(db.cnt, 0)),
                'last_ts', GREATEST(inv.last_ts, db.last_ts, c.updated_at)
            )
            ORDER BY GREATEST(1, coalesce(inv.cnt, 0) + coalesce(db.cnt, 0)) DESC,
                     GREATEST(inv.last_ts, db.last_ts, c.updated_at) DESC NULLS LAST
        ),
        '[]'::jsonb
    )
    FROM public.customers c
    LEFT JOIN (
        SELECT location_id, customer_id, count(*)::int AS cnt, max(sale_timestamp) AS last_ts
        FROM public.invoices
        WHERE status = 'emitida' AND customer_id IS NOT NULL
        GROUP BY 1, 2
    ) inv ON inv.location_id = c.location_id AND inv.customer_id = c.id
    LEFT JOIN (
        SELECT location_id, customer_id, count(*)::int AS cnt, max(timestamp) AS last_ts
        FROM public.debts
        WHERE customer_id IS NOT NULL
        GROUP BY 1, 2
    ) db ON db.location_id = c.location_id AND db.customer_id = c.id;
$$;


--
-- Name: cl_debt(text, numeric, numeric, text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_debt(p_debt text, p_expected numeric, p_amount numeric, p_id text, p_device text, p_rate numeric) RETURNS timestamp with time zone
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare d public.debts; balance numeric; stamp timestamptz:=date_trunc('milliseconds',clock_timestamp());
begin
  select * into strict d from public.debts where uuid=p_debt and archived_at is null for update;
  select d.amount-coalesce(sum(amount),0) into balance from public.debt_payments where debt_uuid=p_debt;
  if balance is distinct from p_expected then raise exception 'Saldo desactualizado'; end if;
  if p_amount is null and balance=0 then
    update public.debts set archived_at=stamp where uuid=p_debt;
    if not found then raise exception 'No se pudo archivar'; end if;
  else
    if p_amount is null or p_amount<=0 or p_amount>balance or round(p_amount,2)<>p_amount then raise exception 'Abono inválido'; end if;
    insert into public.debt_payments(id,debt_uuid,amount,device_id,created_at) values(p_id,p_debt,p_amount,p_device,stamp);
    insert into public.sales(uuid,product_id,name,price,timestamp,bcv_rate)
    values(p_id,'abono','Abono: '||d.client_name,p_amount,stamp,p_rate);
  end if;
  return stamp;
end $$;


--
-- Name: cl_discounts_summary(timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_discounts_summary(p_from timestamp with time zone, p_to timestamp with time zone) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
    WITH scoped AS (
        SELECT *
        FROM public.sale_discounts
        WHERE voided_at IS NULL
          AND (p_from IS NULL OR sale_timestamp >= p_from)
          AND (p_to IS NULL OR sale_timestamp < p_to)
    ),
    latest AS (
        SELECT id, sale_timestamp, kind, amount_usd, amount_bs, reason, client_name, authorized_by, actor_role
        FROM scoped
        ORDER BY sale_timestamp DESC
        LIMIT 30
    )
    SELECT jsonb_build_object(
        'count', (SELECT count(*)::int FROM scoped),
        'descuentos_count', (SELECT count(*)::int FROM scoped WHERE kind = 'descuento'),
        'cortesias_count', (SELECT count(*)::int FROM scoped WHERE kind = 'cortesia'),
        'total_usd', (SELECT round(coalesce(sum(amount_usd), 0), 2) FROM scoped),
        'total_bs', (SELECT round(coalesce(sum(amount_bs), 0), 2) FROM scoped),
        'recent', coalesce(
            (SELECT jsonb_agg(to_jsonb(latest)) FROM latest),
            '[]'::jsonb
        )
    );
$$;


--
-- Name: cl_dispatch(text, text, text, integer, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_dispatch(p_id text, p_product text, p_name text, p_qty integer, p_unit text, p_grams jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare item record; actual numeric; resultado jsonb:='{}'; faltantes text[]:='{}';
begin
 if p_qty is null or p_qty<=0 or jsonb_typeof(p_grams) is distinct from 'object' then raise exception 'Despacho inválido'; end if;
 insert into public.replenishments(uuid,product_id,name,amount,unit,status,timestamp,recipe_grams)
 values(p_id,p_product,p_name,p_qty,p_unit,'en_camino',now(),p_grams);
 for item in select * from jsonb_each_text(p_grams) order by key loop
   if item.value::numeric<=0 or item.value is null then raise exception 'Consumo inválido'; end if;
   select stock into actual from public.ingredients where id=item.key and unit='kg' for update;
   if not found then
     faltantes:=array_append(faltantes,item.key);
     continue;
   end if;
   actual:=coalesce(actual,0)-item.value::numeric/1000;
   if actual<0 then faltantes:=array_append(faltantes,item.key); end if;
   update public.ingredients set stock=greatest(0,actual),updated_at=now()
   where id=item.key returning stock into strict actual;
   resultado:=resultado||jsonb_build_object(item.key,actual);
 end loop;
 return jsonb_build_object('stock',resultado,'revisar',faltantes);
end $$;


--
-- Name: cl_first_ingredient_count(text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_first_ingredient_count(p_id text, p_weight numeric) RETURNS numeric
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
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


--
-- Name: cl_merma(text, text, integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_merma(p_id text, p_producto text, p_cantidad integer, p_motivo text, p_equipo text) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare disponible int; local_id uuid;
begin
 if p_cantidad is null or p_cantidad<=0 or p_motivo is null or p_motivo not in ('Daño','Vencimiento','Quemado','Sobrante descartado') then raise exception 'Baja inválida'; end if;
 select stock,location_id into strict disponible,local_id from public.products where id=p_producto for update;
 if exists(select 1 from public.stock_movements where id=p_id and product_id=p_producto and delta=-p_cantidad and note='Merma: '||p_motivo) then return disponible; end if;
 if coalesce(disponible,0)<p_cantidad then raise exception 'Revisa el stock'; end if;
 insert into public.stock_movements(id,product_id,delta,type,note,device_id,location_id)
 values(p_id,p_producto,-p_cantidad,'count_down','Merma: '||p_motivo,p_equipo,local_id);
 if (select stock from public.products where id=p_producto) is distinct from disponible-p_cantidad then raise exception 'Revisar recálculo'; end if;
 return disponible-p_cantidad;
end $$;


--
-- Name: cl_normalize_document(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_normalize_document(p_raw text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
    SELECT CASE
        WHEN v ~ '^[VEJPGC][0-9]{5,12}$' AND v !~ '^[VEJPGC]0+$' THEN v
        ELSE NULL
    END
    FROM (
        SELECT upper(regexp_replace(coalesce(p_raw, ''), '[ .-]', '', 'g')) AS v
    ) t;
$_$;


--
-- Name: cl_open_credit(text, text, numeric, text, timestamp with time zone, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_open_credit(p_id text, p_name text, p_amount numeric, p_note text, p_stamp timestamp with time zone, p_document text, p_phone text) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
 loc uuid:=public.get_user_location(auth.uid());
 cust public.customers;
 doc text:=nullif(upper(regexp_replace(p_document,'[ .-]','','g')),'');
 tel text:=nullif(regexp_replace(p_phone,'[ ()-]','','g'),'');
 label text:=trim(regexp_replace(p_name,'[[:space:]]+',' ','g'));
BEGIN
 IF p_amount IS NULL OR p_amount<=0 OR p_amount>=1e12 OR p_amount<>round(p_amount,2)
   OR p_stamp IS NULL OR label IS NULL OR label='' THEN RAISE EXCEPTION 'Datos del crédito inválidos'; END IF;
 IF doc IS NOT NULL THEN
   SELECT * INTO cust FROM public.customers WHERE location_id=loc AND document=doc;
 END IF;
 IF cust.id IS NULL THEN
   INSERT INTO public.customers(location_id,name,document,phone) VALUES(loc,label,doc,tel) RETURNING * INTO cust;
 ELSIF lower(cust.name)<>lower(label) OR (tel IS NOT NULL AND cust.phone IS DISTINCT FROM tel) THEN
   RAISE EXCEPTION 'El documento ya tiene otros datos. Revisa la ficha antes de continuar.';
 END IF;
 INSERT INTO public.debts(uuid,client_name,amount,description,timestamp,location_id,customer_id)
 VALUES(p_id,cust.name,p_amount,p_note,p_stamp,loc,cust.id);
 RETURN cust.id;
END $$;


--
-- Name: cl_orders_summary(timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_orders_summary(p_from timestamp with time zone, p_to timestamp with time zone) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
    WITH filtered AS (
        SELECT *
        FROM public.orders
        WHERE (p_from IS NULL OR sale_timestamp >= p_from)
          AND (p_to IS NULL OR sale_timestamp < p_to)
    ),
    active AS (
        SELECT * FROM filtered WHERE status <> 'voided'
    ),
    by_pm AS (
        SELECT
            coalesce(nullif(btrim(payment_method), ''), CASE WHEN status = 'paid' THEN 'Sin método' ELSE 'Sin cobrar' END) AS method,
            count(*)::int AS orders_count,
            round(coalesce(sum(total_usd), 0), 2) AS total_usd,
            round(coalesce(sum(total_bs), 0), 2) AS total_bs
        FROM active
        GROUP BY 1
    )
    SELECT jsonb_build_object(
        'orders_count', (SELECT count(*)::int FROM filtered),
        'paid_count', (SELECT count(*)::int FROM filtered WHERE status = 'paid'),
        'open_count', (SELECT count(*)::int FROM filtered WHERE status = 'open'),
        'voided_count', (SELECT count(*)::int FROM filtered WHERE status = 'voided'),
        'total_usd', (SELECT round(coalesce(sum(total_usd), 0), 2) FROM active),
        'total_bs', (SELECT round(coalesce(sum(total_bs), 0), 2) FROM active),
        'avg_ticket_usd', (SELECT CASE WHEN count(*) > 0 THEN round(sum(total_usd) / count(*), 2) ELSE 0 END FROM active),
        'avg_ticket_bs', (SELECT CASE WHEN count(*) > 0 THEN round(sum(total_bs) / count(*), 2) ELSE 0 END FROM active),
        'by_payment_method', coalesce(
            (SELECT jsonb_agg(jsonb_build_object('method', method, 'orders_count', orders_count, 'total_usd', total_usd, 'total_bs', total_bs) ORDER BY total_usd DESC) FROM by_pm),
            '[]'::jsonb
        )
    );
$$;


--
-- Name: cl_record_mobile(timestamp with time zone, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_record_mobile(p_stamp timestamp with time zone, p_ref text, p_bs numeric) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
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


--
-- Name: cl_tenders(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cl_tenders() RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
WITH grouped AS (
  SELECT s.timestamp AS ts, s.location_id,
    CASE WHEN s.product_id = 'abono' THEN 'Abono sin método'
      ELSE coalesce(
        nullif(btrim(s.payment_method), ''),
        nullif(substring(s.name FROM '\(Pagado - ([^)]+)\)$'), ''),
        'Sin método'
      ) END AS method,
    round(sum(s.price), 2) usd,
    round(sum(s.price * s.bcv_rate), 2) bs,
    bool_and(coalesce(s.bcv_rate, 0) > 0) rated
  FROM public.sales s
  WHERE s.voided_at IS NULL
    AND s.timestamp > coalesce((SELECT last_close_time FROM public.app_config WHERE id = 1), '-infinity')
    AND (s.payment_method IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$' OR s.product_id = 'abono')
    AND s.location_id = public.get_user_location(auth.uid())
  GROUP BY 1, 2, 3
), items AS (
  SELECT g.*, m.amount_bs,
    method IN ('Punto de Venta', 'Pago Móvil', 'Transferencia', 'Biopago', 'Efectivo Bs.') AND rated AS use_bs
  FROM grouped g LEFT JOIN public.mobile_receipts m ON m.location_id = g.location_id AND m.sale_timestamp = g.ts
), summary AS (
  SELECT method, CASE WHEN use_bs THEN 'Bs' ELSE 'USD' END currency,
    count(*) accounts, sum(CASE WHEN use_bs THEN bs ELSE usd END) expected,
    coalesce(jsonb_agg(ts ORDER BY ts) FILTER (WHERE method = 'Pago Móvil' AND
      amount_bs IS NULL), '[]') missing,
    count(*) FILTER (WHERE method = 'Pago Móvil' AND amount_bs IS NOT NULL AND (NOT rated OR amount_bs <> bs)) mismatches
  FROM items GROUP BY 1, 2
), all_methods AS (
  SELECT * FROM summary UNION ALL
  SELECT label, unit, 0, 0, '[]'::jsonb, 0 FROM (VALUES
    ('Punto de Venta', 'Bs'), ('Pago Móvil', 'Bs'), ('Transferencia', 'Bs'),
    ('Biopago', 'Bs'), ('Efectivo $', 'USD'), ('Efectivo Bs.', 'Bs')) methods(label, unit)
    WHERE NOT EXISTS (SELECT FROM summary WHERE method = label AND currency = unit)
)
SELECT jsonb_agg(all_methods ORDER BY method, currency) FROM all_methods
$_$;


--
-- Name: delivery_note_item_desc(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delivery_note_item_desc(p_name text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
    SELECT trim(regexp_replace(
               regexp_replace(coalesce(p_name, ''), '\s*\[[^\]]*\]', '', 'g'),
               '\s*\((Pagado|Punto|Pago|Efectivo|Biopago)[^)]*\)', '', 'gi'));
$$;


--
-- Name: ensure_sale_order(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ensure_sale_order() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL AND NEW.timestamp IS NOT NULL THEN
            INSERT INTO public.orders (location_id, sale_timestamp, cashier_id, bcv_rate)
            VALUES (NEW.location_id, NEW.timestamp, auth.uid(), NEW.bcv_rate)
            ON CONFLICT (location_id, sale_timestamp) DO UPDATE SET
                updated_at = now()
            RETURNING id INTO NEW.order_id;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;


--
-- Name: fill_missing_sale_bcv_rate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fill_missing_sale_bcv_rate() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NEW.bcv_rate IS NULL THEN
        SELECT bcv_rate INTO NEW.bcv_rate FROM public.app_config WHERE id = 1;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: fill_missing_sale_cost(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fill_missing_sale_cost() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NEW.cost_at_sale IS NULL THEN
        SELECT cost INTO NEW.cost_at_sale FROM public.products WHERE id = NEW.product_id;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: get_invoice_for_sale(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_invoice_for_sale(p_sale_timestamp timestamp with time zone) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT invoice_public_json(i)
      FROM public.invoices i
     WHERE get_user_role(auth.uid()) IN ('venta', 'admin')
       AND i.location_id = coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001')
       AND i.sale_timestamp = p_sale_timestamp
       AND i.status = 'emitida';
$$;


--
-- Name: get_invoice_next_number(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_invoice_next_number() RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT c.next_number
      FROM public.invoice_counters c
     WHERE get_user_role(auth.uid()) IN ('venta', 'admin')
       AND c.location_id = coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
$$;


--
-- Name: get_user_location(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_user_location(user_id uuid DEFAULT auth.uid()) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT location_id FROM public.profiles WHERE id = user_id AND active = true;
$$;


--
-- Name: get_user_role(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_user_role(user_id uuid DEFAULT auth.uid()) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    u_role TEXT;
BEGIN
    SELECT role INTO u_role FROM public.profiles WHERE id = user_id AND active = true;
    RETURN COALESCE(u_role, 'anon');
END;
$$;


--
-- Name: guard_app_config_bcv_rate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_app_config_bcv_rate() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NEW.bcv_rate IS NULL OR NEW.bcv_rate <= 0 THEN
        NEW.bcv_rate := OLD.bcv_rate;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: guardar_reparto_socios(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guardar_reparto_socios(p_lista jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
    IF public.get_user_role((select auth.uid())) IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Solo el admin puede cambiar el reparto';
    END IF;
    DELETE FROM public.reparto_socios WHERE true;
    INSERT INTO public.reparto_socios (nombre, pct, pct_otros, orden)
    SELECT left(coalesce(x->>'nombre', ''), 60),
           least(100, greatest(0, coalesce((x->>'pct')::numeric, 0))),
           least(100, greatest(0, coalesce((x->>'pctOtros')::numeric, (x->>'pct')::numeric, 0))),
           (ord - 1)::int
    FROM jsonb_array_elements(coalesce(p_lista, '[]'::jsonb)) WITH ORDINALITY AS t(x, ord);
END;
$$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    INSERT INTO public.profiles (id, username, name, role, active)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'username', split_part(NEW.email, '@', 1)),
        COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1)),
        'venta',
        true
    )
    ON CONFLICT (id) DO UPDATE SET
        username = EXCLUDED.username,
        name = EXCLUDED.name,
        updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    number integer NOT NULL,
    control_number text NOT NULL,
    verify_code text NOT NULL,
    sale_timestamp timestamp with time zone NOT NULL,
    client_name text NOT NULL,
    client_rif text NOT NULL,
    client_rif_key text NOT NULL,
    client_address text,
    client_phone text,
    client_email text,
    payment_method text,
    payment_condition text DEFAULT 'Contado'::text NOT NULL,
    bcv_rate numeric(14,4) NOT NULL,
    items jsonb NOT NULL,
    total_usd numeric(14,2) NOT NULL,
    base_usd numeric(14,2) NOT NULL,
    iva_usd numeric(14,2) NOT NULL,
    total_bs numeric(16,2) NOT NULL,
    base_bs numeric(16,2) NOT NULL,
    iva_bs numeric(16,2) NOT NULL,
    status text DEFAULT 'emitida'::text NOT NULL,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    issued_by uuid DEFAULT auth.uid(),
    void_reason text,
    voided_at timestamp with time zone,
    voided_by uuid,
    customer_id uuid,
    order_id uuid,
    CONSTRAINT invoices_bcv_rate_check CHECK ((bcv_rate > (0)::numeric)),
    CONSTRAINT invoices_status_check CHECK ((status = ANY (ARRAY['emitida'::text, 'anulada'::text])))
);


--
-- Name: invoice_difference(public.invoices, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invoice_difference(i public.invoices, legacy boolean DEFAULT false) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: invoice_public_json(public.invoices); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invoice_public_json(inv public.invoices) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_build_object(
        'number', inv.number,
        'control_number', inv.control_number,
        'verify_code', inv.verify_code,
        'sale_timestamp', inv.sale_timestamp,
        'issued_at', inv.issued_at,
        'client_name', inv.client_name,
        'client_rif', inv.client_rif,
        'client_address', inv.client_address,
        'client_phone', inv.client_phone,
        'client_email', inv.client_email,
        'payment_method', inv.payment_method,
        'payment_condition', inv.payment_condition,
        'bcv_rate', inv.bcv_rate,
        'items', inv.items,
        'total_usd', inv.total_usd,
        'base_usd', inv.base_usd,
        'iva_usd', inv.iva_usd,
        'total_bs', inv.total_bs,
        'base_bs', inv.base_bs,
        'iva_bs', inv.iva_bs,
        'status', inv.status
    );
$$;


--
-- Name: invoice_rif_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invoice_rif_key(p_rif text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
    SELECT regexp_replace(coalesce(p_rif, ''), '[^0-9]', '', 'g');
$$;


--
-- Name: issue_delivery_note(text, timestamp with time zone, uuid, text, text, text, boolean, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.issue_delivery_note(p_source text, p_sale_timestamp timestamp with time zone, p_pedido_id uuid, p_client_name text, p_client_rif text, p_client_phone text, p_show_prices boolean, p_notes text, p_bcv_rate numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
    v_role     text := public.get_user_role(auth.uid());
    v_location uuid := coalesce(public.get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_existing public.delivery_notes;
    v_new      public.delivery_notes;
    v_items    jsonb;
    v_total    numeric;
    v_tag      text;
    v_name     text := nullif(trim(coalesce(p_client_name, '')), '');
    v_rif      text := nullif(upper(trim(coalesce(p_client_rif, ''))), '');
    v_phone    text := nullif(trim(coalesce(p_client_phone, '')), '');
    v_address  text;
    v_ref      text;
    v_rate     numeric := CASE WHEN p_bcv_rate > 0 THEN p_bcv_rate END;
    v_pedido   public.pedidos_online;
    v_number   integer;
BEGIN
    IF v_role IS NULL OR v_role NOT IN ('venta', 'admin') THEN
        RAISE EXCEPTION 'Solo caja o administración pueden emitir notas de entrega' USING ERRCODE = '42501';
    END IF;
    IF p_source NOT IN ('venta', 'pedido') THEN
        RAISE EXCEPTION 'Origen inválido' USING ERRCODE = '22023';
    END IF;
    IF length(coalesce(p_notes, '')) > 300 THEN
        RAISE EXCEPTION 'Las observaciones son muy largas (máx. 300)' USING ERRCODE = '22023';
    END IF;

    -- Bloquea el contador antes de buscar: dos toques seguidos quedan en fila
    -- y el segundo encuentra la nota del primero.
    PERFORM 1 FROM public.delivery_note_counters WHERE location_id = v_location FOR UPDATE;

    IF p_source = 'venta' THEN
        IF p_sale_timestamp IS NULL THEN
            RAISE EXCEPTION 'Falta la cuenta' USING ERRCODE = '22023';
        END IF;
        SELECT * INTO v_existing FROM public.delivery_notes
         WHERE location_id = v_location AND sale_timestamp = p_sale_timestamp;
        IF FOUND THEN
            RETURN to_jsonb(v_existing) || jsonb_build_object('reissued', true);
        END IF;

        IF EXISTS (SELECT 1 FROM public.sales s
                    WHERE s.location_id = v_location AND s.timestamp = p_sale_timestamp
                      AND s.voided_at IS NULL AND s.name LIKE '%[Ajuste Inventario]%') THEN
            RAISE EXCEPTION 'Un ajuste de inventario no lleva nota de entrega' USING ERRCODE = '22023';
        END IF;

        SELECT coalesce(jsonb_agg(jsonb_build_object('desc', d, 'qty', q, 'price', round(t / q, 2), 'total', round(t, 2))
                                  ORDER BY d), '[]'::jsonb),
               coalesce(round(sum(t), 2), 0)
          INTO v_items, v_total
          FROM (SELECT public.delivery_note_item_desc(s.name) AS d,
                       count(*)::integer AS q,
                       sum(coalesce(s.price, 0)) AS t
                  FROM public.sales s
                 WHERE s.location_id = v_location
                   AND s.timestamp = p_sale_timestamp
                   AND s.voided_at IS NULL
                   AND s.product_id IS DISTINCT FROM 'abono'
                 GROUP BY 1) g;

        IF jsonb_array_length(v_items) = 0 THEN
            RAISE EXCEPTION 'No se encontró la venta' USING ERRCODE = 'P0002';
        END IF;

        -- Nombre y cédula de la etiqueta "[Nombre - V-123]" si la caja no los manda.
        SELECT substring(s.name from '\[([^\]]*)\]') INTO v_tag
          FROM public.sales s
         WHERE s.location_id = v_location AND s.timestamp = p_sale_timestamp AND s.voided_at IS NULL
         LIMIT 1;
        IF v_name IS NULL THEN
            v_name := nullif(trim(split_part(coalesce(v_tag, ''), ' - ', 1)), '');
        END IF;
        IF v_rif IS NULL AND coalesce(v_tag, '') ~ ' - [VJEGPvjegp]' THEN
            v_rif := nullif(upper(trim(substring(v_tag from ' - (.*)$'))), '');
        END IF;
        IF v_rate IS NULL THEN
            SELECT max(s.bcv_rate) INTO v_rate FROM public.sales s
             WHERE s.location_id = v_location AND s.timestamp = p_sale_timestamp AND s.bcv_rate > 0;
        END IF;
    ELSE
        IF p_pedido_id IS NULL THEN
            RAISE EXCEPTION 'Falta el pedido' USING ERRCODE = '22023';
        END IF;
        SELECT * INTO v_existing FROM public.delivery_notes
         WHERE location_id = v_location AND pedido_id = p_pedido_id;
        IF FOUND THEN
            RETURN to_jsonb(v_existing) || jsonb_build_object('reissued', true);
        END IF;

        SELECT * INTO v_pedido FROM public.pedidos_online p
         WHERE p.id = p_pedido_id AND p.location_id = v_location;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'No se encontró el pedido' USING ERRCODE = 'P0002';
        END IF;
        IF v_pedido.status <> 'confirmado' THEN
            RAISE EXCEPTION 'Solo los pedidos confirmados llevan nota de entrega' USING ERRCODE = '22023';
        END IF;

        SELECT coalesce(jsonb_agg(jsonb_build_object('desc', d, 'qty', q, 'price', p, 'total', round(q * p, 2))
                                  ORDER BY ord), '[]'::jsonb),
               coalesce(round(sum(q * p), 2), 0)
          INTO v_items, v_total
          FROM (SELECT left(trim(coalesce(x->>'name', x->>'desc', '')), 200) AS d,
                       greatest(1, coalesce((x->>'qty')::integer, 1)) AS q,
                       round(greatest(0, coalesce((x->>'price')::numeric, 0)), 2) AS p,
                       ord
                  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_pedido.items) = 'array'
                                                 THEN v_pedido.items ELSE '[]'::jsonb END)
                       WITH ORDINALITY AS t(x, ord)) g
         WHERE d <> '';

        IF jsonb_array_length(v_items) = 0 THEN
            RAISE EXCEPTION 'El pedido no tiene productos' USING ERRCODE = '22023';
        END IF;

        v_name    := coalesce(v_name, nullif(trim(v_pedido.customer_name), ''));
        v_phone   := coalesce(v_phone, nullif(trim(v_pedido.customer_phone), ''));
        IF v_pedido.delivery_method = 'delivery' THEN
            v_address := nullif(trim(coalesce(v_pedido.delivery_address, '')), '');
            v_ref     := nullif(trim(coalesce(v_pedido.delivery_reference, '')), '');
        END IF;
    END IF;

    v_name := left(coalesce(v_name, 'Cliente'), 200);
    v_rif := left(v_rif, 30);
    v_phone := left(v_phone, 40);

    UPDATE public.delivery_note_counters
       SET next_number = next_number + 1
     WHERE location_id = v_location
    RETURNING next_number - 1 INTO v_number;
    IF v_number IS NULL THEN
        INSERT INTO public.delivery_note_counters (location_id, next_number) VALUES (v_location, 2);
        v_number := 1;
    END IF;

    INSERT INTO public.delivery_notes (
        location_id, number, source, sale_timestamp, pedido_id,
        client_name, client_rif, client_phone, delivery_address, delivery_reference,
        items, total_usd, bcv_rate, total_bs, show_prices, notes
    ) VALUES (
        v_location, v_number, p_source,
        CASE WHEN p_source = 'venta' THEN p_sale_timestamp END,
        CASE WHEN p_source = 'pedido' THEN p_pedido_id END,
        v_name, v_rif, v_phone, v_address, v_ref,
        v_items, v_total, v_rate,
        CASE WHEN v_rate > 0 THEN round(v_total * v_rate, 2) END,
        coalesce(p_show_prices, true),
        nullif(trim(coalesce(p_notes, '')), '')
    )
    RETURNING * INTO v_new;

    RETURN to_jsonb(v_new) || jsonb_build_object('reissued', false);
END;
$_$;


--
-- Name: issue_invoice(timestamp with time zone, text, text, text, text, text, text, numeric, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.issue_invoice(p_sale_timestamp timestamp with time zone, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_payment_method text, p_bcv_rate numeric, p_items jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_role      text := public.get_user_role(auth.uid());
    v_location  uuid := coalesce(public.get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_existing  public.invoices;
    v_new       public.invoices;
    v_items     jsonb := '[]'::jsonb;
    v_item      jsonb;
    v_qty       integer;
    v_price     numeric;
    v_desc      text;
    v_sum_usd   numeric := 0;
    v_total_usd numeric;
    v_base_usd  numeric;
    v_total_bs  numeric;
    v_base_bs   numeric;
    v_number    integer;
BEGIN
    IF v_role NOT IN ('venta', 'admin') THEN
        RAISE EXCEPTION 'Solo caja o administración pueden emitir facturas' USING ERRCODE = '42501';
    END IF;

    -- Bloquea el contador del local antes de mirar si ya hay factura: dos
    -- toques seguidos en "Emitir" para la misma cuenta quedan en fila y el
    -- segundo encuentra la factura del primero en vez de chocar.
    PERFORM 1 FROM public.invoice_counters WHERE location_id = v_location FOR UPDATE;

    SELECT * INTO v_existing FROM public.invoices
     WHERE location_id = v_location AND sale_timestamp = p_sale_timestamp
       AND status = 'emitida';
    IF FOUND THEN
        RETURN public.invoice_public_json(v_existing) || jsonb_build_object('reissued', true);
    END IF;

    IF p_sale_timestamp IS NULL THEN
        RAISE EXCEPTION 'Falta la cuenta a facturar' USING ERRCODE = '22023';
    END IF;
    IF length(trim(coalesce(p_client_name, ''))) = 0 OR length(p_client_name) > 200 THEN
        RAISE EXCEPTION 'Nombre o razón social inválido' USING ERRCODE = '22023';
    END IF;
    IF length(public.invoice_rif_key(p_client_rif)) < 5 OR length(p_client_rif) > 30 THEN
        RAISE EXCEPTION 'Cédula o RIF inválido' USING ERRCODE = '22023';
    END IF;
    IF p_bcv_rate IS NULL OR p_bcv_rate <= 0 THEN
        RAISE EXCEPTION 'Tasa BCV inválida' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 100 THEN
        RAISE EXCEPTION 'La factura necesita al menos un producto' USING ERRCODE = '22023';
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_desc  := trim(coalesce(v_item->>'desc', ''));
        v_qty   := (v_item->>'qty')::integer;
        v_price := round((v_item->>'price')::numeric, 10);
        IF v_desc = '' OR length(v_desc) > 200 OR v_qty IS NULL OR v_qty <= 0 OR v_qty > 9999
           OR v_price IS NULL OR v_price < 0 THEN
            RAISE EXCEPTION 'Producto inválido en la factura' USING ERRCODE = '22023';
        END IF;
        v_items := v_items || jsonb_build_object(
            'desc', v_desc, 'qty', v_qty, 'price', v_price, 'total', round(v_qty * v_price, 10));
        v_sum_usd := v_sum_usd + v_qty * v_price;
    END LOOP;

    -- Bs sale de la suma sin redondear: así un pastelito de Bs 2.200 fijo
    -- queda en Bs 2.200,00 y no en 2,43 x tasa.
    v_total_usd := round(v_sum_usd, 2);
    v_base_usd  := round(v_total_usd / 1.16, 2);
    v_total_bs  := round(v_sum_usd * p_bcv_rate, 2);
    v_base_bs   := round(v_total_bs / 1.16, 2);

    UPDATE public.invoice_counters
       SET next_number = next_number + 1
     WHERE location_id = v_location
    RETURNING next_number - 1 INTO v_number;
    IF v_number IS NULL THEN
        INSERT INTO public.invoice_counters (location_id, next_number) VALUES (v_location, 2);
        v_number := 1;
    END IF;

    INSERT INTO public.invoices (
        location_id, number, control_number, verify_code, sale_timestamp,
        client_name, client_rif, client_rif_key, client_address, client_phone, client_email,
        payment_method, bcv_rate, items,
        total_usd, base_usd, iva_usd, total_bs, base_bs, iva_bs
    ) VALUES (
        v_location, v_number, '00-' || lpad(v_number::text, 8, '0'),
        upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
        p_sale_timestamp,
        trim(p_client_name), upper(trim(p_client_rif)), public.invoice_rif_key(p_client_rif),
        nullif(trim(coalesce(p_client_address, '')), ''),
        nullif(trim(coalesce(p_client_phone, '')), ''),
        nullif(trim(coalesce(p_client_email, '')), ''),
        nullif(trim(coalesce(p_payment_method, '')), ''),
        p_bcv_rate, v_items,
        v_total_usd, v_base_usd, v_total_usd - v_base_usd,
        v_total_bs, v_base_bs, v_total_bs - v_base_bs
    )
    RETURNING * INTO v_new;

    RETURN public.invoice_public_json(v_new) || jsonb_build_object('reissued', false);
END;
$$;


--
-- Name: last_close_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.last_close_at() RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT COALESCE(MAX(closed_at), '-infinity'::timestamptz) FROM public.day_closes;
$$;


--
-- Name: link_invoice_order(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_invoice_order() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL AND NEW.sale_timestamp IS NOT NULL THEN
            SELECT o.id INTO NEW.order_id
            FROM public.orders o
            WHERE o.location_id = NEW.location_id
              AND o.sale_timestamp = NEW.sale_timestamp;
        END IF;
        IF NEW.order_id IS NOT NULL AND NEW.customer_id IS NOT NULL THEN
            UPDATE public.orders
            SET customer_id = coalesce(customer_id, NEW.customer_id),
                updated_at = now()
            WHERE id = NEW.order_id AND customer_id IS NULL;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;


--
-- Name: link_invoice_sales(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_invoice_sales() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: link_sale_discount_order(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_sale_discount_order() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NULL THEN
            SELECT o.id INTO NEW.order_id
            FROM public.orders o
            WHERE o.location_id = NEW.location_id
              AND o.sale_timestamp = NEW.sale_timestamp
            LIMIT 1;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;


--
-- Name: mark_delivery_note_delivered(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_delivery_note_delivered(p_id uuid, p_received_by_name text, p_received_by_rif text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_role     text := public.get_user_role(auth.uid());
    v_location uuid := coalesce(public.get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_note     public.delivery_notes;
    v_name     text := nullif(trim(coalesce(p_received_by_name, '')), '');
BEGIN
    IF v_role IS NULL OR v_role NOT IN ('venta', 'admin') THEN
        RAISE EXCEPTION 'Solo caja o administración pueden marcar entregas' USING ERRCODE = '42501';
    END IF;
    IF v_name IS NULL OR length(v_name) > 200 THEN
        RAISE EXCEPTION 'Falta el nombre de quien recibió' USING ERRCODE = '22023';
    END IF;
    IF length(coalesce(p_received_by_rif, '')) > 30 THEN
        RAISE EXCEPTION 'La cédula es muy larga' USING ERRCODE = '22023';
    END IF;

    UPDATE public.delivery_notes
       SET status = 'entregada',
           received_by_name = v_name,
           received_by_rif = nullif(upper(trim(coalesce(p_received_by_rif, ''))), ''),
           delivered_at = now()
     WHERE id = p_id AND location_id = v_location AND status = 'emitida'
    RETURNING * INTO v_note;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La nota no existe, ya fue entregada o está anulada' USING ERRCODE = 'P0002';
    END IF;
    RETURN to_jsonb(v_note);
END;
$$;


--
-- Name: products_keep_manual_price(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.products_keep_manual_price() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
    IF NEW.price IS DISTINCT FROM OLD.price AND NEW.price <> round(NEW.price, 2) THEN
        NEW.price := OLD.price;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: recompute_order_totals(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recompute_order_totals(p_order_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
    v_items int := 0;
    v_subtotal numeric(14,4) := 0;
    v_total_bs numeric(16,2) := 0;
    v_rate numeric(14,4);
    v_method text;
    v_customer uuid;
    v_client_label text;
    v_is_paid boolean := false;
    v_max_voided timestamptz;
    v_discount numeric(14,4) := 0;
BEGIN
    IF p_order_id IS NULL THEN
        RETURN;
    END IF;

        SELECT
        count(*) FILTER (WHERE s.voided_at IS NULL AND s.product_id <> 'descuento')::int,
        coalesce(round(sum(s.price) FILTER (WHERE s.voided_at IS NULL AND s.product_id <> 'descuento'), 4), 0),
        coalesce(round(sum(s.price * coalesce(s.bcv_rate, 0)) FILTER (WHERE s.voided_at IS NULL), 2), 0),
        (array_agg(s.bcv_rate) FILTER (WHERE s.voided_at IS NULL AND coalesce(s.bcv_rate, 0) > 0))[1],
        (array_agg(nullif(btrim(s.payment_method), '')) FILTER (WHERE s.voided_at IS NULL AND nullif(btrim(s.payment_method), '') IS NOT NULL))[1],
        (array_agg(s.customer_id) FILTER (WHERE s.voided_at IS NULL AND s.customer_id IS NOT NULL))[1],
        (array_agg(nullif(btrim((regexp_match(s.name, '\[([^\]]+)\]'))[1]), '')) FILTER (WHERE s.voided_at IS NULL AND s.name ~ '\[[^\]]+\]'))[1],
        coalesce(bool_or(s.voided_at IS NULL AND (nullif(btrim(s.payment_method), '') IS NOT NULL OR s.name ~ '\(Pagado( - [^)]+)?\)$')), false),
        max(s.voided_at),
        coalesce(round(sum(abs(s.price)) FILTER (WHERE s.voided_at IS NULL AND s.product_id = 'descuento'), 4), 0)
    INTO v_items, v_subtotal, v_total_bs, v_rate, v_method, v_customer, v_client_label, v_is_paid, v_max_voided, v_discount
    FROM public.sales s
    WHERE s.order_id = p_order_id;

    UPDATE public.orders
    SET items_count = v_items,
        subtotal_usd = v_subtotal,
        discount_usd = v_discount,
        total_usd = GREATEST(0, v_subtotal - v_discount),
        total_bs = CASE
            WHEN v_discount > 0 AND v_rate IS NOT NULL THEN GREATEST(0, round((v_subtotal - v_discount) * v_rate, 2))
            ELSE GREATEST(0, v_total_bs)
        END,
        bcv_rate = coalesce(v_rate, public.orders.bcv_rate),
        payment_method = v_method,
        customer_id = coalesce(v_customer, public.orders.customer_id),
        client_label = coalesce(left(v_client_label, 150), public.orders.client_label),
        status = CASE
            WHEN v_items = 0 THEN 'voided'
            WHEN v_is_paid THEN 'paid'
            ELSE 'open'
        END,
        paid_at = CASE
            WHEN v_items > 0 AND v_is_paid THEN coalesce(public.orders.paid_at, now())
            ELSE NULL
        END,
        voided_at = CASE
            WHEN v_items = 0 THEN coalesce(public.orders.voided_at, v_max_voided, now())
            ELSE NULL
        END,
        updated_at = now()
    WHERE id = p_order_id;
END;
$_$;


--
-- Name: recompute_product_stock(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recompute_product_stock(p_product_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_t0         timestamptz := public.last_close_at();
    v_stock      integer;
    v_initial    integer;
    v_max_cfg    integer;
BEGIN
    SELECT max INTO v_max_cfg
      FROM public.products WHERE id = p_product_id;
    IF NOT FOUND THEN RETURN; END IF;

    SELECT COALESCE(SUM(delta),0) INTO v_stock
      FROM public.stock_movements
     WHERE product_id = p_product_id;
    SELECT
      COALESCE((SELECT SUM(delta) FROM public.stock_movements
                 WHERE product_id = p_product_id AND created_at <= v_t0), 0)
      + COALESCE((SELECT SUM(delta) FROM public.stock_movements
                   WHERE product_id = p_product_id AND created_at > v_t0 AND type = 'load'), 0)
      INTO v_initial;

    UPDATE public.products
       SET stock_computed         = v_stock,
           initial_stock_computed = v_initial,
           max_computed           = GREATEST(v_initial, COALESCE(v_max_cfg, 0)),
           stock                  = v_stock,
           initial_stock          = v_initial,
           max                    = GREATEST(v_initial, COALESCE(v_max_cfg, 0))
     WHERE id = p_product_id;
END;
$$;


--
-- Name: record_bcv_rate_history(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_bcv_rate_history() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NEW.bcv_rate IS NOT NULL THEN
        INSERT INTO public.bcv_rate_history (rate_date, bcv_rate, updated_at)
        VALUES (CURRENT_DATE, NEW.bcv_rate, now())
        ON CONFLICT (rate_date) DO UPDATE
            SET bcv_rate = EXCLUDED.bcv_rate, updated_at = EXCLUDED.updated_at;
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: renumber_invoice(integer, integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renumber_invoice(p_number integer, p_new_number integer, p_new_control text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
    v_location uuid := coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_inv      public.invoices;
    v_control  text := upper(trim(coalesce(p_new_control, '')));
BEGIN
    IF get_user_role(auth.uid()) IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Solo el administrador puede corregir facturas' USING ERRCODE = '42501';
    END IF;
    IF p_new_number IS NULL OR p_new_number < 1 OR p_new_number > 99999999 THEN
        RAISE EXCEPTION 'Número de factura inválido' USING ERRCODE = '22023';
    END IF;
    IF v_control = '' THEN
        v_control := '00-' || lpad(p_new_number::text, 8, '0');
    END IF;
    IF v_control !~ '^[0-9][0-9-]{0,18}[0-9]$' THEN
        RAISE EXCEPTION 'Número de control inválido (solo números y guiones, ej. 00-00000119)' USING ERRCODE = '22023';
    END IF;
    IF length(trim(coalesce(p_reason, ''))) < 3 OR length(p_reason) > 300 THEN
        RAISE EXCEPTION 'Escriba el motivo de la corrección' USING ERRCODE = '22023';
    END IF;

    PERFORM 1 FROM public.invoice_counters WHERE location_id = v_location FOR UPDATE;

    SELECT * INTO v_inv FROM public.invoices WHERE location_id = v_location AND number = p_number FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La factura N° % no existe', p_number USING ERRCODE = '22023';
    END IF;
    IF p_new_number = v_inv.number AND v_control = v_inv.control_number THEN
        RAISE EXCEPTION 'No hay nada que cambiar' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices WHERE location_id = v_location AND number = p_new_number AND id <> v_inv.id) THEN
        RAISE EXCEPTION 'Ya existe otra factura con el N° %', lpad(p_new_number::text, 5, '0') USING ERRCODE = '23505';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices WHERE location_id = v_location AND control_number = v_control AND id <> v_inv.id) THEN
        RAISE EXCEPTION 'Ya existe otra factura con el control %', v_control USING ERRCODE = '23505';
    END IF;

    UPDATE public.invoices SET number = p_new_number, control_number = v_control WHERE id = v_inv.id;

    -- Que la próxima factura no caiga en el número que se acaba de ocupar.
    UPDATE public.invoice_counters SET next_number = p_new_number + 1
     WHERE location_id = v_location AND next_number <= p_new_number;

    INSERT INTO public.invoice_number_changes
        (location_id, kind, invoice_id, old_number, new_number, old_control_number, new_control_number, reason)
    VALUES (v_location, 'factura', v_inv.id, v_inv.number, p_new_number, v_inv.control_number, v_control, trim(p_reason));

    SELECT * INTO v_inv FROM public.invoices WHERE id = v_inv.id;
    RETURN invoice_public_json(v_inv);
END;
$_$;


--
-- Name: sale_price_issue(text, text, numeric, numeric, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sale_price_issue(p_product_id text, p_name text, p_price numeric, p_bcv_rate numeric, p_timestamp timestamp with time zone, OUT reason text, OUT expected text) RETURNS record
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $_$
DECLARE
    prod     record;
    paid_bs  numeric := CASE WHEN p_bcv_rate > 0 THEN p_price * p_bcv_rate END;
    promo    boolean := extract(isodow FROM coalesce(p_timestamp, now()) AT TIME ZONE 'America/Caracas') IN (2, 3);
    cand     numeric;
BEGIN
    reason := NULL;
    expected := NULL;

    IF p_product_id = 'descuento' THEN
        IF NOT (p_price < 0 AND p_price >= -500) THEN
            reason := 'descuento_fuera_de_rango'; expected := '-$500 a -$0.01';
        END IF;
        RETURN;
    END IF;

    IF p_product_id = 'delivery' THEN
        IF NOT (p_price >= 0 AND p_price <= 50) THEN
            reason := 'delivery_fuera_de_rango'; expected := '$0 a $50';
        END IF;
        RETURN;
    END IF;

    IF p_product_id = 'extra' THEN
        IF NOT (p_price > 0 AND p_price <= 50.01) THEN
            reason := 'extra_fuera_de_rango'; expected := 'más de $0 y hasta $50';
        END IF;
        RETURN;
    END IF;

    SELECT p.category, p.price, p.price_bs, p.cost INTO prod
    FROM public.products p WHERE p.id = p_product_id;
    IF NOT FOUND THEN
        reason := 'producto_desconocido'; expected := 'producto existente';
        RETURN;
    END IF;

    IF p_name LIKE '% · Consumo personal%' THEN
        IF NOT (prod.category = 'pastelitos' AND prod.cost > 0 AND paid_bs IS NOT NULL
                AND abs(paid_bs - prod.cost) <= greatest(prod.cost * 0.01, 1)) THEN
            reason := 'consumo_personal_precio';
            expected := CASE WHEN prod.cost > 0 THEN 'Bs ' || round(prod.cost, 2) ELSE 'solo pastelitos con costo' END;
        END IF;
        RETURN;
    END IF;

    IF p_name LIKE '% · Combo %' THEN
        IF paid_bs IS NOT NULL THEN
            FOREACH cand IN ARRAY ARRAY[
                prod.price_bs,
                CASE WHEN prod.category = 'pastelitos' AND promo THEN 2000 END,
                CASE WHEN p_product_id = 'pastelito_mini' THEN 750 END,
                800, 500, 600, 900
            ] LOOP
                IF cand > 0 AND abs(paid_bs - cand) <= greatest(cand * 0.01, 1) THEN
                    RETURN;
                END IF;
            END LOOP;
        END IF;
        reason := 'combo_precio';
        expected := CASE WHEN prod.price_bs > 0 THEN 'Bs ' || round(prod.price_bs, 2) || ' o precio de combo' ELSE 'precio de combo' END;
        RETURN;
    END IF;

    IF prod.price_bs > 0 AND paid_bs IS NOT NULL
       AND abs(paid_bs - prod.price_bs) <= greatest(prod.price_bs * 0.01, 1) THEN
        RETURN;
    END IF;
    IF abs(p_price - prod.price) <= 0.005 THEN
        RETURN;
    END IF;

    reason := 'precio_distinto';
    expected := CASE WHEN prod.price_bs > 0 THEN 'Bs ' || round(prod.price_bs, 2) ELSE '$' || round(prod.price, 2) END;
END;
$_$;


--
-- Name: set_invoice_next_number(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_invoice_next_number(p_next integer) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_location uuid := coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_old      integer;
    v_max      integer;
BEGIN
    IF get_user_role(auth.uid()) IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Solo el administrador puede cambiar el correlativo' USING ERRCODE = '42501';
    END IF;
    IF p_next IS NULL OR p_next < 1 OR p_next > 99999999 THEN
        RAISE EXCEPTION 'Número de factura inválido' USING ERRCODE = '22023';
    END IF;

    -- Mismo candado que issue_invoice: nadie emite mientras se cambia.
    SELECT next_number INTO v_old FROM public.invoice_counters WHERE location_id = v_location FOR UPDATE;
    IF NOT FOUND THEN
        INSERT INTO public.invoice_counters (location_id, next_number) VALUES (v_location, 1);
        v_old := 1;
    END IF;

    SELECT max(number) INTO v_max FROM public.invoices WHERE location_id = v_location;
    IF v_max IS NOT NULL AND p_next <= v_max THEN
        RAISE EXCEPTION 'La próxima factura tiene que ser mayor que la N° % (ya emitida)', lpad(v_max::text, 5, '0')
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.invoice_counters SET next_number = p_next WHERE location_id = v_location;
    INSERT INTO public.invoice_number_changes (location_id, kind, old_number, new_number, reason)
    VALUES (v_location, 'contador', v_old, p_next, 'Cambio de la próxima factura');
    RETURN p_next;
END;
$$;


--
-- Name: set_quick_pin(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_quick_pin(p_pin text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  IF p_pin IS NULL OR length(trim(p_pin)) < 4 THEN
    RAISE EXCEPTION 'El PIN debe tener al menos 4 dígitos.';
  END IF;

  UPDATE public.profiles
  SET pin_hash = crypt(trim(p_pin), gen_salt('bf'))
  WHERE id = auth.uid();
END;
$$;


--
-- Name: sync_bcv_rate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_bcv_rate() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
DECLARE
    v_vzla    numeric := NULL;
    v_api     numeric := NULL;
    v_chosen  numeric := NULL;
    v_current numeric;
    v_note    text := '';
    v_applied boolean := false;
BEGIN
    PERFORM http_set_curlopt('CURLOPT_TIMEOUT_MS', '8000');

    -- Proveedor 1: DolarVZLA (tasa oficial, valor del próximo día hábil)
    BEGIN
        SELECT (content::jsonb -> 'current' ->> 'usd')::numeric
          INTO v_vzla
          FROM http_get('https://rates.dolarvzla.com/bcv/current.json');
    EXCEPTION WHEN OTHERS THEN
        v_note := v_note || 'dolarvzla:' || SQLERRM || '; ';
        v_vzla := NULL;
    END;

    -- Proveedor 2: DolarAPI Venezuela
    BEGIN
        SELECT COALESCE(
                   content::jsonb ->> 'promedio',
                   content::jsonb ->> 'monto',
                   content::jsonb ->> 'precio'
               )::numeric
          INTO v_api
          FROM http_get('https://ve.dolarapi.com/v1/dolares/oficial');
    EXCEPTION WHEN OTHERS THEN
        v_note := v_note || 'dolarapi:' || SQLERRM || '; ';
        v_api := NULL;
    END;

    -- Mayor válido de los dos (misma regla que el cliente)
    v_chosen := GREATEST(COALESCE(v_vzla, 0), COALESCE(v_api, 0));
    IF v_chosen <= 0 THEN
        v_chosen := NULL;
    END IF;

    -- Banda de sanidad: descarta parseos raros / respuestas corruptas
    IF v_chosen IS NOT NULL AND (v_chosen < 100 OR v_chosen > 20000) THEN
        v_note := v_note || 'fuera-de-banda:' || v_chosen || '; ';
        v_chosen := NULL;
    END IF;

    SELECT bcv_rate INTO v_current FROM public.app_config WHERE id = 1;

    IF v_chosen IS NOT NULL AND v_chosen IS DISTINCT FROM v_current THEN
        UPDATE public.app_config
           SET bcv_rate     = v_chosen,
               use_auto_bcv = true,
               updated_at   = now()
         WHERE id = 1;
        v_applied := true;
        v_note := v_note || 'aplicado ' || COALESCE(v_current::text, 'null') || ' -> ' || v_chosen;
    ELSIF v_chosen IS NOT NULL THEN
        v_note := v_note || 'sin cambios (' || v_chosen || ')';
    ELSE
        v_note := COALESCE(NULLIF(v_note, ''), 'ambos proveedores fallaron');
    END IF;

    INSERT INTO public.bcv_sync_log (dolarvzla, dolarapi, chosen_rate, applied, note)
    VALUES (v_vzla, v_api, v_chosen, v_applied, left(v_note, 500));
END;
$$;


--
-- Name: sync_invoice_customer(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_invoice_customer() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
    v_doc text;
    v_label text;
    v_tel text;
    v_email text;
    v_addr text;
BEGIN
    BEGIN
        v_doc := public.cl_normalize_document(NEW.client_rif);
        v_label := left(btrim(regexp_replace(coalesce(NEW.client_name, ''), '[[:space:]]+', ' ', 'g')), 150);
        IF v_doc IS NULL OR v_label = ''
           OR lower(v_label) IN ('consumidor final', 'cliente')
           OR lower(v_label) ~ '^cliente\s*#?\s*\d*$' THEN
            RETURN NEW;
        END IF;

        v_tel := regexp_replace(coalesce(NEW.client_phone, ''), '[ ()-]', '', 'g');
        IF v_tel !~ '^\+?[0-9]{7,15}$' THEN
            v_tel := NULL;
        END IF;
        v_email := nullif(btrim(coalesce(NEW.client_email, '')), '');
        v_addr := nullif(btrim(coalesce(NEW.client_address, '')), '');

        INSERT INTO public.customers (location_id, name, document, phone, email, address)
        VALUES (NEW.location_id, v_label, v_doc, v_tel, v_email, v_addr)
        ON CONFLICT (location_id, document) DO UPDATE SET
            phone = coalesce(EXCLUDED.phone, public.customers.phone),
            email = coalesce(EXCLUDED.email, public.customers.email),
            address = coalesce(EXCLUDED.address, public.customers.address),
            updated_at = now()
        RETURNING id INTO NEW.customer_id;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$_$;


--
-- Name: sync_sale_payment_method(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_sale_payment_method() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
BEGIN
    BEGIN
        IF NEW.payment_method IS NULL OR btrim(NEW.payment_method) = '' THEN
            NEW.payment_method := nullif(btrim(substring(coalesce(NEW.name, '') FROM '\(Pagado - ([^)]+)\)$')), '');
        ELSE
            NEW.payment_method := nullif(btrim(NEW.payment_method), '');
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$_$;


--
-- Name: tg_day_close_recompute(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tg_day_close_recompute() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE r record;
BEGIN
    FOR r IN SELECT id FROM public.products LOOP
        PERFORM public.recompute_product_stock(r.id);
    END LOOP;
    RETURN NULL;
END; $$;


--
-- Name: tg_stock_movements_recompute(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tg_stock_movements_recompute() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    PERFORM public.recompute_product_stock(NEW.product_id);
    RETURN NEW;
END; $$;


--
-- Name: trg_fn_sales_deduct_recipe(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trg_fn_sales_deduct_recipe() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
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


--
-- Name: trg_fn_sales_sync_order(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trg_fn_sales_sync_order() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    BEGIN
        IF NEW.order_id IS NOT NULL THEN
            PERFORM public.recompute_order_totals(NEW.order_id);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RETURN NEW;
    END;
    RETURN NEW;
END;
$$;


--
-- Name: update_invoice_client(integer, text, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_invoice_client(p_number integer, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_location uuid := coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_inv      public.invoices;
    v_name     text := trim(coalesce(p_client_name, ''));
    v_rif      text := upper(trim(coalesce(p_client_rif, '')));
    v_address  text := nullif(trim(coalesce(p_client_address, '')), '');
    v_phone    text := nullif(trim(coalesce(p_client_phone, '')), '');
    v_email    text := nullif(trim(coalesce(p_client_email, '')), '');
BEGIN
    IF get_user_role(auth.uid()) NOT IN ('venta', 'admin') THEN
        RAISE EXCEPTION 'Solo caja o administración pueden cambiar facturas' USING ERRCODE = '42501';
    END IF;

    -- Sin cédula: consumidor final, igual que al emitir sola.
    IF invoice_rif_key(v_rif) = '' THEN
        v_rif := 'V-00000000';
    END IF;
    IF v_name = '' THEN
        v_name := 'CONSUMIDOR FINAL';
    END IF;
    IF length(v_name) > 200 THEN
        RAISE EXCEPTION 'Nombre o razón social inválido' USING ERRCODE = '22023';
    END IF;
    IF length(invoice_rif_key(v_rif)) < 5 OR length(v_rif) > 30 THEN
        RAISE EXCEPTION 'Cédula o RIF inválido' USING ERRCODE = '22023';
    END IF;
    IF length(coalesce(v_address, '')) > 300 OR length(coalesce(v_phone, '')) > 30 OR length(coalesce(v_email, '')) > 120 THEN
        RAISE EXCEPTION 'Algún dato es demasiado largo' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_inv FROM public.invoices
     WHERE location_id = v_location AND number = p_number
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La factura N° % no existe', p_number USING ERRCODE = '22023';
    END IF;
    IF v_inv.status <> 'emitida' THEN
        RAISE EXCEPTION 'La factura N° % está anulada: no se le cambian los datos', p_number USING ERRCODE = '22023';
    END IF;
    IF v_inv.client_name = v_name AND v_inv.client_rif = v_rif
       AND v_inv.client_address IS NOT DISTINCT FROM v_address
       AND v_inv.client_phone IS NOT DISTINCT FROM v_phone
       AND v_inv.client_email IS NOT DISTINCT FROM v_email THEN
        RAISE EXCEPTION 'No hay nada que cambiar' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.invoice_client_changes (
        location_id, invoice_id, invoice_number,
        old_client_name, old_client_rif, old_client_address, old_client_phone, old_client_email,
        new_client_name, new_client_rif, new_client_address, new_client_phone, new_client_email,
        reason
    ) VALUES (
        v_location, v_inv.id, v_inv.number,
        v_inv.client_name, v_inv.client_rif, v_inv.client_address, v_inv.client_phone, v_inv.client_email,
        v_name, v_rif, v_address, v_phone, v_email,
        nullif(trim(coalesce(p_reason, '')), '')
    );

    UPDATE public.invoices
       SET client_name = v_name,
           client_rif = v_rif,
           client_rif_key = invoice_rif_key(v_rif),
           client_address = v_address,
           client_phone = v_phone,
           client_email = v_email
     WHERE id = v_inv.id
    RETURNING * INTO v_inv;

    RETURN invoice_public_json(v_inv);
END;
$$;


--
-- Name: verify_invoice(integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.verify_invoice(p_number integer, p_rif text DEFAULT NULL::text, p_code text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_inv public.invoices;
    v_key text := invoice_rif_key(p_rif);
BEGIN
    IF p_number IS NULL OR (length(v_key) < 5 AND length(coalesce(p_code, '')) < 6) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'datos_incompletos');
    END IF;

    -- El código del QR (8 caracteres al azar) no se puede adivinar probando,
    -- así que entra siempre, aunque ese N° esté frenado por intentos fallidos.
    IF length(coalesce(p_code, '')) >= 6 THEN
        SELECT * INTO v_inv FROM public.invoices
         WHERE number = p_number AND verify_code = upper(trim(p_code));
        IF FOUND THEN
            RETURN jsonb_build_object('ok', true, 'invoice', invoice_public_json(v_inv));
        END IF;
    END IF;

    IF (SELECT count(*) FROM public.invoice_verify_attempts
         WHERE number = p_number AND tried_at > now() - interval '1 hour') >= 10 THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'demasiados_intentos');
    END IF;

    IF length(v_key) >= 5 THEN
        SELECT * INTO v_inv FROM public.invoices
         WHERE number = p_number AND client_rif_key = v_key;
    END IF;

    IF NOT FOUND THEN
        INSERT INTO public.invoice_verify_attempts (number) VALUES (p_number);
        DELETE FROM public.invoice_verify_attempts WHERE tried_at < now() - interval '1 day';
        RETURN jsonb_build_object('ok', false, 'reason', 'no_encontrada');
    END IF;

    RETURN jsonb_build_object('ok', true, 'invoice', invoice_public_json(v_inv));
END;
$$;


--
-- Name: verify_quick_pin(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.verify_quick_pin(p_user_id uuid, p_pin text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
DECLARE
  stored_hash text;
  attempts int;
  locked_until timestamptz;
  is_valid boolean;
BEGIN
  IF p_pin IS NULL OR p_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT pin_hash, pin_failed_attempts, pin_locked_until
    INTO stored_hash, attempts, locked_until
    FROM public.profiles WHERE id = p_user_id;

  IF stored_hash IS NULL THEN
    RETURN false;
  END IF;

  -- Si está bloqueado y el bloqueo no ha expirado, rechazar sin siquiera comparar el PIN
  IF locked_until IS NOT NULL AND locked_until > now() THEN
    RETURN false;
  END IF;

  is_valid := (stored_hash = crypt(trim(p_pin), stored_hash));

  IF is_valid THEN
    UPDATE public.profiles
    SET pin_failed_attempts = 0, pin_locked_until = NULL
    WHERE id = p_user_id;
    RETURN true;
  ELSE
    UPDATE public.profiles
    SET pin_failed_attempts = COALESCE(pin_failed_attempts, 0) + 1,
        pin_locked_until = CASE
          WHEN COALESCE(pin_failed_attempts, 0) + 1 >= 3 THEN now() + interval '60 seconds'
          ELSE pin_locked_until
        END
    WHERE id = p_user_id;
    RETURN false;
  END IF;
END;
$$;


--
-- Name: void_delivery_note(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.void_delivery_note(p_id uuid, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_location uuid := coalesce(public.get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_note     public.delivery_notes;
    v_reason   text := nullif(trim(coalesce(p_reason, '')), '');
BEGIN
    IF public.get_user_role(auth.uid()) IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Solo el admin puede anular notas de entrega' USING ERRCODE = '42501';
    END IF;
    IF v_reason IS NULL OR length(v_reason) > 300 THEN
        RAISE EXCEPTION 'Escriba el motivo de la anulación' USING ERRCODE = '22023';
    END IF;

    UPDATE public.delivery_notes
       SET status = 'anulada', void_reason = v_reason, voided_at = now(), voided_by = auth.uid()
     WHERE id = p_id AND location_id = v_location AND status <> 'anulada'
    RETURNING * INTO v_note;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La nota no existe o ya está anulada' USING ERRCODE = 'P0002';
    END IF;
    RETURN to_jsonb(v_note);
END;
$$;


--
-- Name: void_invoice(integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.void_invoice(p_number integer, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_location uuid := coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_inv      public.invoices;
BEGIN
    IF get_user_role(auth.uid()) IS DISTINCT FROM 'admin' THEN
        RAISE EXCEPTION 'Solo el administrador puede anular facturas' USING ERRCODE = '42501';
    END IF;
    IF length(trim(coalesce(p_reason, ''))) < 3 OR length(p_reason) > 300 THEN
        RAISE EXCEPTION 'Escriba el motivo de la anulación' USING ERRCODE = '22023';
    END IF;

    UPDATE public.invoices
       SET status = 'anulada', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
     WHERE location_id = v_location AND number = p_number AND status = 'emitida'
    RETURNING * INTO v_inv;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La factura N° % no existe o ya estaba anulada', p_number USING ERRCODE = '22023';
    END IF;

    RETURN invoice_public_json(v_inv);
END;
$$;


--
-- Name: void_invoice_for_correction(timestamp with time zone, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.void_invoice_for_correction(p_sale_timestamp timestamp with time zone, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role     text := get_user_role(auth.uid());
    v_location uuid := coalesce(get_user_location(auth.uid()), '00000000-0000-0000-0000-000000000001');
    v_inv      public.invoices;
BEGIN
    IF v_role NOT IN ('venta', 'admin') THEN
        RAISE EXCEPTION 'Solo caja o administración pueden anular facturas' USING ERRCODE = '42501';
    END IF;
    IF length(trim(coalesce(p_reason, ''))) < 3 OR length(p_reason) > 300 THEN
        RAISE EXCEPTION 'Falta el motivo de la anulación' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_inv FROM public.invoices
     WHERE location_id = v_location AND sale_timestamp = p_sale_timestamp AND status = 'emitida'
     FOR UPDATE;
    IF NOT FOUND THEN
        -- Nada que anular (no tenía factura o ya estaba anulada): se puede seguir.
        RETURN NULL;
    END IF;

    IF v_role = 'venta'
       AND (v_inv.issued_at AT TIME ZONE 'America/Caracas')::date <> (now() AT TIME ZONE 'America/Caracas')::date THEN
        RAISE EXCEPTION 'La Factura N° % es de otro día: solo el administrador puede anularla', lpad(v_inv.number::text, 5, '0')
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.invoices
       SET status = 'anulada', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
     WHERE id = v_inv.id
    RETURNING * INTO v_inv;

    RETURN invoice_public_json(v_inv);
END;
$$;


--
-- Name: wifi_clave(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wifi_clave() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_build_object('red', c.red, 'clave', c.clave)
      FROM public.wifi_config c
     WHERE c.location_id = '00000000-0000-0000-0000-000000000001';
$$;


--
-- Name: wifi_registrar(text, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
    v_location uuid := '00000000-0000-0000-0000-000000000001';
    v_nombre   text := btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
    v_tel      text := nullif(regexp_replace(coalesce(p_telefono, ''), '[^0-9+]', '', 'g'), '');
    v_cfg      public.wifi_config;
BEGIN
    IF p_acepta IS NOT TRUE THEN
        RAISE EXCEPTION 'falta_consentimiento' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_nombre) NOT BETWEEN 2 AND 80 THEN
        RAISE EXCEPTION 'nombre_invalido' USING ERRCODE = '22023';
    END IF;
    IF v_tel IS NOT NULL AND v_tel !~ '^\+?[0-9]{7,15}$' THEN
        RAISE EXCEPTION 'telefono_invalido' USING ERRCODE = '22023';
    END IF;
    IF p_red_social IS NULL OR p_red_social NOT IN ('instagram', 'tiktok') THEN
        RAISE EXCEPTION 'red_invalida' USING ERRCODE = '22023';
    END IF;
    -- Freno contra scripts que llenen la tabla: un local no recibe más de
    -- 60 registros reales en 10 minutos.
    IF (SELECT count(*) FROM public.wifi_registros
         WHERE location_id = v_location AND created_at > now() - interval '10 minutes') >= 60 THEN
        RAISE EXCEPTION 'demasiados_intentos' USING ERRCODE = '54000';
    END IF;

    INSERT INTO public.wifi_registros (location_id, nombre, telefono, red_social, acepta_datos)
    VALUES (v_location, v_nombre, v_tel, p_red_social, true);

    SELECT * INTO v_cfg FROM public.wifi_config WHERE location_id = v_location;
    RETURN jsonb_build_object('red', v_cfg.red, 'clave', v_cfg.clave);
END;
$_$;


--
-- Name: active_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.active_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    device_id text NOT NULL,
    device_name text NOT NULL,
    role text NOT NULL,
    last_active_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    is_blocked boolean DEFAULT false NOT NULL,
    is_trusted boolean DEFAULT false NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL
);


--
-- Name: activity_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_logs (
    id bigint NOT NULL,
    role text NOT NULL,
    action text NOT NULL,
    details text,
    "timestamp" timestamp with time zone DEFAULT now(),
    actor_name text,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL
);


--
-- Name: activity_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.activity_logs ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.activity_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: app_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_config (
    id integer DEFAULT 1 NOT NULL,
    bcv_rate numeric DEFAULT 732.48 NOT NULL,
    use_auto_bcv boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now(),
    last_close_time timestamp with time zone,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    CONSTRAINT app_config_id_check CHECK ((id = 1))
);


--
-- Name: bcv_rate_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bcv_rate_history (
    rate_date date NOT NULL,
    bcv_rate numeric NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: bcv_sync_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bcv_sync_log (
    id bigint NOT NULL,
    ran_at timestamp with time zone DEFAULT now() NOT NULL,
    dolarvzla numeric,
    dolarapi numeric,
    chosen_rate numeric,
    applied boolean DEFAULT false NOT NULL,
    note text
);


--
-- Name: bcv_sync_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.bcv_sync_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.bcv_sync_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid NOT NULL,
    name text NOT NULL,
    document text,
    phone text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    email text,
    address text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT customers_document_check CHECK ((document ~ '^[VEJPGC][0-9]{5,12}$'::text)),
    CONSTRAINT customers_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 150))),
    CONSTRAINT customers_phone_check CHECK ((phone ~ '^\+?[0-9]{7,15}$'::text))
);


--
-- Name: day_closes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.day_closes (
    id text NOT NULL,
    closed_at timestamp with time zone DEFAULT now() NOT NULL,
    device_id text,
    totals jsonb,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: day_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.day_reports (
    report_date date NOT NULL,
    storage_path text NOT NULL,
    generated_at timestamp with time zone DEFAULT now() NOT NULL,
    trigger text DEFAULT 'cierre'::text NOT NULL,
    accounts integer DEFAULT 0 NOT NULL,
    total_bs numeric(16,2) DEFAULT 0 NOT NULL,
    iva_bs numeric(16,2) DEFAULT 0 NOT NULL,
    expenses_bs numeric(16,2) DEFAULT 0 NOT NULL,
    bcv_rate numeric(14,4),
    size_bytes integer,
    CONSTRAINT day_reports_trigger_check CHECK ((trigger = ANY (ARRAY['cierre'::text, 'cron'::text, 'manual'::text])))
);


--
-- Name: debt_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.debt_payments (
    id text NOT NULL,
    debt_uuid text NOT NULL,
    amount numeric NOT NULL,
    method text,
    device_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    CONSTRAINT debt_payments_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: debts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.debts (
    uuid text NOT NULL,
    client_name text NOT NULL,
    amount numeric NOT NULL,
    description text,
    "timestamp" timestamp with time zone DEFAULT now(),
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    archived_at timestamp with time zone,
    customer_id uuid
);


--
-- Name: delivery_note_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_note_counters (
    location_id uuid NOT NULL,
    next_number integer NOT NULL,
    CONSTRAINT delivery_note_counters_next_number_check CHECK ((next_number > 0))
);


--
-- Name: delivery_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    number integer NOT NULL,
    source text NOT NULL,
    sale_timestamp timestamp with time zone,
    pedido_id uuid,
    client_name text NOT NULL,
    client_rif text,
    client_phone text,
    delivery_address text,
    delivery_reference text,
    items jsonb NOT NULL,
    total_usd numeric(14,2) NOT NULL,
    bcv_rate numeric(14,4),
    total_bs numeric(16,2),
    show_prices boolean DEFAULT true NOT NULL,
    notes text,
    status text DEFAULT 'emitida'::text NOT NULL,
    received_by_name text,
    received_by_rif text,
    delivered_at timestamp with time zone,
    void_reason text,
    voided_at timestamp with time zone,
    voided_by uuid,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    issued_by uuid DEFAULT auth.uid(),
    CONSTRAINT delivery_notes_bcv_rate_check CHECK (((bcv_rate IS NULL) OR (bcv_rate > (0)::numeric))),
    CONSTRAINT delivery_notes_check CHECK ((((source = 'venta'::text) AND (sale_timestamp IS NOT NULL) AND (pedido_id IS NULL)) OR ((source = 'pedido'::text) AND (pedido_id IS NOT NULL) AND (sale_timestamp IS NULL)))),
    CONSTRAINT delivery_notes_client_name_check CHECK (((char_length(client_name) >= 1) AND (char_length(client_name) <= 200))),
    CONSTRAINT delivery_notes_client_phone_check CHECK (((client_phone IS NULL) OR (char_length(client_phone) <= 40))),
    CONSTRAINT delivery_notes_client_rif_check CHECK (((client_rif IS NULL) OR (char_length(client_rif) <= 30))),
    CONSTRAINT delivery_notes_delivery_address_check CHECK (((delivery_address IS NULL) OR (char_length(delivery_address) <= 300))),
    CONSTRAINT delivery_notes_delivery_reference_check CHECK (((delivery_reference IS NULL) OR (char_length(delivery_reference) <= 300))),
    CONSTRAINT delivery_notes_notes_check CHECK (((notes IS NULL) OR (char_length(notes) <= 300))),
    CONSTRAINT delivery_notes_received_by_name_check CHECK (((received_by_name IS NULL) OR (char_length(received_by_name) <= 200))),
    CONSTRAINT delivery_notes_received_by_rif_check CHECK (((received_by_rif IS NULL) OR (char_length(received_by_rif) <= 30))),
    CONSTRAINT delivery_notes_source_check CHECK ((source = ANY (ARRAY['venta'::text, 'pedido'::text]))),
    CONSTRAINT delivery_notes_status_check CHECK ((status = ANY (ARRAY['emitida'::text, 'entregada'::text, 'anulada'::text])))
);


--
-- Name: expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.expenses (
    uuid text NOT NULL,
    description text NOT NULL,
    amount numeric NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now(),
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    category text,
    currency text DEFAULT 'USD'::text NOT NULL,
    bcv_rate numeric
);


--
-- Name: fixed_expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fixed_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    nombre text NOT NULL,
    monto numeric(16,2) DEFAULT 0 NOT NULL,
    moneda text DEFAULT 'usd'::text NOT NULL,
    orden integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fixed_expenses_moneda_check CHECK ((moneda = ANY (ARRAY['usd'::text, 'bs'::text]))),
    CONSTRAINT fixed_expenses_monto_check CHECK ((monto >= (0)::numeric)),
    CONSTRAINT fixed_expenses_nombre_check CHECK (((length(btrim(nombre)) >= 1) AND (length(btrim(nombre)) <= 60)))
);


--
-- Name: ingredients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ingredients (
    id text NOT NULL,
    name text NOT NULL,
    stock numeric NOT NULL,
    unit text DEFAULT 'kg'::text,
    updated_at timestamp with time zone DEFAULT now(),
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    count_pending boolean DEFAULT false NOT NULL,
    CONSTRAINT ingredient_pending_zero CHECK (((NOT count_pending) OR (stock = (0)::numeric)))
);


--
-- Name: insumo_purchases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.insumo_purchases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT public.get_user_location(auth.uid()) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    name text NOT NULL,
    supplier text DEFAULT ''::text NOT NULL,
    type text NOT NULL,
    qty numeric(14,4) NOT NULL,
    price numeric(14,2) NOT NULL,
    archived_at timestamp with time zone,
    CONSTRAINT insumo_purchases_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT insumo_purchases_price_check CHECK ((price > (0)::numeric)),
    CONSTRAINT insumo_purchases_qty_check CHECK ((qty > (0)::numeric)),
    CONSTRAINT insumo_purchases_supplier_check CHECK ((length(supplier) <= 120)),
    CONSTRAINT insumo_purchases_type_check CHECK ((type = ANY (ARRAY['solid'::text, 'liquid'::text, 'unit'::text])))
);


--
-- Name: invoice_client_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_client_changes (
    id bigint NOT NULL,
    location_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    invoice_number integer NOT NULL,
    old_client_name text,
    old_client_rif text,
    old_client_address text,
    old_client_phone text,
    old_client_email text,
    new_client_name text,
    new_client_rif text,
    new_client_address text,
    new_client_phone text,
    new_client_email text,
    reason text,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    changed_by uuid DEFAULT auth.uid()
);


--
-- Name: invoice_client_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.invoice_client_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.invoice_client_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: invoice_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_counters (
    location_id uuid NOT NULL,
    next_number integer NOT NULL,
    CONSTRAINT invoice_counters_next_number_check CHECK ((next_number > 0))
);


--
-- Name: invoice_number_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_number_changes (
    id bigint NOT NULL,
    location_id uuid NOT NULL,
    kind text NOT NULL,
    invoice_id uuid,
    old_number integer,
    new_number integer,
    old_control_number text,
    new_control_number text,
    reason text,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    changed_by uuid DEFAULT auth.uid(),
    CONSTRAINT invoice_number_changes_kind_check CHECK ((kind = ANY (ARRAY['contador'::text, 'factura'::text])))
);


--
-- Name: invoice_number_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.invoice_number_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.invoice_number_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: invoice_sales; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_sales (
    invoice_id uuid NOT NULL,
    sale_uuid text NOT NULL
);


--
-- Name: invoice_verify_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_verify_attempts (
    id bigint NOT NULL,
    number integer NOT NULL,
    tried_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: invoice_verify_attempts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.invoice_verify_attempts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.invoice_verify_attempts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mobile_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mobile_receipts (
    location_id uuid DEFAULT public.get_user_location(auth.uid()) NOT NULL,
    sale_timestamp timestamp with time zone NOT NULL,
    reference text NOT NULL,
    amount_bs numeric NOT NULL,
    checked_by uuid DEFAULT auth.uid() NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mobile_receipts_amount_bs_check CHECK (((amount_bs > (0)::numeric) AND (amount_bs = round(amount_bs, 2)) AND (amount_bs < '100000000000000'::numeric))),
    CONSTRAINT mobile_receipts_reference_check CHECK (((reference ~ '^[0-9]{6,24}$'::text) AND (reference !~ '^0+$'::text)))
);


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid NOT NULL,
    sale_timestamp timestamp with time zone NOT NULL,
    customer_id uuid,
    cashier_id uuid,
    status text DEFAULT 'open'::text NOT NULL,
    payment_method text,
    client_label text,
    items_count integer DEFAULT 0 NOT NULL,
    subtotal_usd numeric(14,4) DEFAULT 0 NOT NULL,
    discount_usd numeric(14,4) DEFAULT 0 NOT NULL,
    total_usd numeric(14,4) DEFAULT 0 NOT NULL,
    total_bs numeric(16,2) DEFAULT 0 NOT NULL,
    bcv_rate numeric(14,4),
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    paid_at timestamp with time zone,
    voided_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT orders_discount_usd_check CHECK ((discount_usd >= (0)::numeric)),
    CONSTRAINT orders_status_check CHECK ((status = ANY (ARRAY['open'::text, 'paid'::text, 'voided'::text])))
);


--
-- Name: pedidos_online; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pedidos_online (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_name text NOT NULL,
    customer_phone text NOT NULL,
    items jsonb NOT NULL,
    total numeric(10,2) NOT NULL,
    payment_method text NOT NULL,
    status text DEFAULT 'pendiente'::text NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    delivery_method text,
    delivery_address text,
    delivery_reference text,
    CONSTRAINT pedidos_online_delivery_address_check CHECK (((delivery_address IS NULL) OR (char_length(delivery_address) <= 300))),
    CONSTRAINT pedidos_online_delivery_address_required CHECK (((delivery_method IS DISTINCT FROM 'delivery'::text) OR (char_length(TRIM(BOTH FROM COALESCE(delivery_address, ''::text))) > 0))),
    CONSTRAINT pedidos_online_delivery_method_check CHECK (((delivery_method IS NULL) OR (delivery_method = ANY (ARRAY['delivery'::text, 'retiro'::text])))),
    CONSTRAINT pedidos_online_delivery_reference_check CHECK (((delivery_reference IS NULL) OR (char_length(delivery_reference) <= 300))),
    CONSTRAINT pedidos_online_payment_method_check CHECK ((payment_method = ANY (ARRAY['Pago Móvil'::text, 'Transferencia'::text]))),
    CONSTRAINT pedidos_online_status_check CHECK ((status = ANY (ARRAY['pendiente'::text, 'confirmado'::text, 'rechazado'::text]))),
    CONSTRAINT pedidos_online_total_check CHECK ((total >= (0)::numeric))
);


--
-- Name: product_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_categories (
    location_id uuid DEFAULT public.get_user_location() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    icon text DEFAULT '📦'::text NOT NULL,
    sort_order integer DEFAULT 50 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: product_recipes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_recipes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    product_id text NOT NULL,
    ingredient_id text NOT NULL,
    grams_per_unit numeric NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT product_recipes_grams_per_unit_check CHECK (((grams_per_unit > (0)::numeric) AND (grams_per_unit <= (100000)::numeric)))
);


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id text NOT NULL,
    name text NOT NULL,
    stock integer NOT NULL,
    min integer NOT NULL,
    max integer NOT NULL,
    unit text DEFAULT 'unid.'::text,
    price numeric NOT NULL,
    category text DEFAULT 'pastelitos'::text,
    updated_at timestamp with time zone DEFAULT now(),
    initial_stock integer DEFAULT 0 NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    cost numeric DEFAULT 0 NOT NULL,
    stock_computed integer,
    initial_stock_computed integer,
    max_computed integer,
    price_bs numeric,
    cost_usd numeric,
    hidden boolean DEFAULT false NOT NULL,
    sku text,
    image_url text,
    tax_exempt boolean DEFAULT false NOT NULL,
    deduct_recipe_on_sale boolean DEFAULT false NOT NULL,
    CONSTRAINT products_cost_usd_check CHECK (((cost_usd IS NULL) OR (cost_usd >= (0)::numeric))),
    CONSTRAINT products_price_bs_check CHECK (((price_bs IS NULL) OR (price_bs > (0)::numeric)))
);


--
-- Name: COLUMN products.price_bs; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.price_bs IS 'Precio fijo en bolívares (IVA incluido). NULL = se cobra products.price en dólares.';


--
-- Name: COLUMN products.cost_usd; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.cost_usd IS 'Costo por unidad en dólares (opcional). Si tiene valor, el costo en Bs de cada venta = cost_usd × tasa de la venta.';


--
-- Name: COLUMN products.hidden; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.hidden IS 'true = ya no se vende: no sale en la caja ni en el menú web. No borra el producto ni sus ventas.';


--
-- Name: COLUMN products.sku; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.sku IS 'SKU o código de barras opcional, único por sede (case-insensitive, sin espacios extremos).';


--
-- Name: COLUMN products.image_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.image_url IS 'URL pública de la foto del producto (Supabase Storage product-images, https:// o /img/).';


--
-- Name: COLUMN products.tax_exempt; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.products.tax_exempt IS 'true = producto exento de IVA (0%); false = alícuota general 16% incluido.';


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    username text NOT NULL,
    name text NOT NULL,
    role text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    pin_hash text,
    pin_failed_attempts integer DEFAULT 0,
    pin_locked_until timestamp with time zone,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    CONSTRAINT profiles_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'venta'::text, 'cocina'::text])))
);


--
-- Name: reparto_socios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reparto_socios (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    nombre text NOT NULL,
    pct numeric(6,2) DEFAULT 0 NOT NULL,
    pct_otros numeric(6,2) DEFAULT 0 NOT NULL,
    orden integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reparto_socios_nombre_check CHECK ((length(nombre) <= 60)),
    CONSTRAINT reparto_socios_pct_check CHECK (((pct >= (0)::numeric) AND (pct <= (100)::numeric))),
    CONSTRAINT reparto_socios_pct_otros_check CHECK (((pct_otros >= (0)::numeric) AND (pct_otros <= (100)::numeric)))
);


--
-- Name: replenishments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.replenishments (
    uuid text NOT NULL,
    product_id text NOT NULL,
    name text NOT NULL,
    amount integer NOT NULL,
    unit text DEFAULT 'unid.'::text,
    status text DEFAULT 'en_camino'::text,
    "timestamp" timestamp with time zone DEFAULT now(),
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    recipe_grams jsonb
);


--
-- Name: sale_discounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_discounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT public.get_user_location() NOT NULL,
    order_id uuid,
    sale_timestamp timestamp with time zone NOT NULL,
    kind text DEFAULT 'descuento'::text NOT NULL,
    amount_usd numeric(12,2) NOT NULL,
    amount_bs numeric(14,2) DEFAULT 0 NOT NULL,
    bcv_rate numeric(12,4),
    reason text NOT NULL,
    client_name text,
    authorized_by text NOT NULL,
    actor_role text DEFAULT 'venta'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    voided_at timestamp with time zone,
    CONSTRAINT sale_discounts_amount_usd_check CHECK ((amount_usd > (0)::numeric)),
    CONSTRAINT sale_discounts_kind_check CHECK ((kind = ANY (ARRAY['descuento'::text, 'cortesia'::text])))
);


--
-- Name: sale_price_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_price_alerts (
    sale_uuid text NOT NULL,
    location_id uuid NOT NULL,
    sale_timestamp timestamp with time zone,
    product_id text,
    name text,
    price numeric,
    bcv_rate numeric,
    paid_bs numeric,
    expected text,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp with time zone,
    reviewed_by text
);


--
-- Name: TABLE sale_price_alerts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.sale_price_alerts IS 'Ventas cuyo precio no cuadra con el producto (migración 050). Solo informa: la venta se guarda igual.';


--
-- Name: sale_recipe_deductions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_recipe_deductions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid NOT NULL,
    sale_uuid text NOT NULL,
    product_id text NOT NULL,
    ingredient_id text NOT NULL,
    kg_deducted numeric NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reversed_at timestamp with time zone,
    CONSTRAINT sale_recipe_deductions_kg_deducted_check CHECK ((kg_deducted > (0)::numeric))
);


--
-- Name: sales; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sales (
    uuid text NOT NULL,
    product_id text NOT NULL,
    name text NOT NULL,
    price numeric NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now(),
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    bcv_rate numeric,
    cost_at_sale numeric,
    voided_at timestamp with time zone,
    void_reason text,
    payment_method text,
    customer_id uuid,
    order_id uuid
);


--
-- Name: COLUMN sales.payment_method; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sales.payment_method IS 'Método de pago estructurado de la venta (ej. Punto de Venta, Pago Móvil, Efectivo $, Efectivo Bs., Transferencia, Biopago). Se sincroniza automáticamente desde name si llega NULL.';


--
-- Name: stock_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_movements (
    id text NOT NULL,
    product_id text NOT NULL,
    delta integer NOT NULL,
    type text NOT NULL,
    source_uuid text,
    device_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    note text,
    CONSTRAINT stock_movements_type_check CHECK ((type = ANY (ARRAY['load'::text, 'sale'::text, 'sale_return'::text, 'count_down'::text, 'open_carry'::text])))
);


--
-- Name: v_stock_alerts; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_stock_alerts WITH (security_invoker='true') AS
 SELECT id AS product_id,
    name,
    stock_computed,
    (- stock_computed) AS faltante
   FROM public.products
  WHERE ((stock_computed IS NOT NULL) AND (stock_computed < 0));


--
-- Name: whatsapp_conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    CONSTRAINT whatsapp_conversations_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))
);


--
-- Name: wifi_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wifi_config (
    location_id uuid NOT NULL,
    red text DEFAULT 'Casa Lucenzo Invitados'::text NOT NULL,
    clave text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wifi_config_clave_check CHECK (((clave IS NULL) OR ((char_length(clave) >= 8) AND (char_length(clave) <= 63)))),
    CONSTRAINT wifi_config_red_check CHECK (((char_length(red) >= 1) AND (char_length(red) <= 32)))
);


--
-- Name: wifi_registros; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wifi_registros (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid DEFAULT '00000000-0000-0000-0000-000000000001'::uuid NOT NULL,
    nombre text NOT NULL,
    telefono text,
    red_social text NOT NULL,
    acepta_datos boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT wifi_registros_acepta_datos_check CHECK (acepta_datos),
    CONSTRAINT wifi_registros_nombre_check CHECK (((char_length(nombre) >= 2) AND (char_length(nombre) <= 80))),
    CONSTRAINT wifi_registros_red_social_check CHECK ((red_social = ANY (ARRAY['instagram'::text, 'tiktok'::text]))),
    CONSTRAINT wifi_registros_telefono_check CHECK (((telefono IS NULL) OR (telefono ~ '^\+?[0-9]{7,15}$'::text)))
);


--
-- Name: active_sessions active_sessions_device_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_sessions
    ADD CONSTRAINT active_sessions_device_id_key UNIQUE (device_id);


--
-- Name: active_sessions active_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_sessions
    ADD CONSTRAINT active_sessions_pkey PRIMARY KEY (id);


--
-- Name: activity_logs activity_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_logs
    ADD CONSTRAINT activity_logs_pkey PRIMARY KEY (id);


--
-- Name: app_config app_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_config
    ADD CONSTRAINT app_config_pkey PRIMARY KEY (id);


--
-- Name: bcv_rate_history bcv_rate_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bcv_rate_history
    ADD CONSTRAINT bcv_rate_history_pkey PRIMARY KEY (rate_date);


--
-- Name: bcv_sync_log bcv_sync_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bcv_sync_log
    ADD CONSTRAINT bcv_sync_log_pkey PRIMARY KEY (id);


--
-- Name: customers customers_location_id_document_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_location_id_document_key UNIQUE (location_id, document);


--
-- Name: customers customers_location_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_location_id_id_key UNIQUE (location_id, id);


--
-- Name: customers customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);


--
-- Name: day_closes day_closes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.day_closes
    ADD CONSTRAINT day_closes_pkey PRIMARY KEY (id);


--
-- Name: day_reports day_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.day_reports
    ADD CONSTRAINT day_reports_pkey PRIMARY KEY (report_date);


--
-- Name: debt_payments debt_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.debt_payments
    ADD CONSTRAINT debt_payments_pkey PRIMARY KEY (id);


--
-- Name: debts debts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_pkey PRIMARY KEY (uuid);


--
-- Name: delivery_note_counters delivery_note_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_note_counters
    ADD CONSTRAINT delivery_note_counters_pkey PRIMARY KEY (location_id);


--
-- Name: delivery_notes delivery_notes_location_id_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_location_id_number_key UNIQUE (location_id, number);


--
-- Name: delivery_notes delivery_notes_location_id_pedido_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_location_id_pedido_id_key UNIQUE (location_id, pedido_id);


--
-- Name: delivery_notes delivery_notes_location_id_sale_timestamp_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_location_id_sale_timestamp_key UNIQUE (location_id, sale_timestamp);


--
-- Name: delivery_notes delivery_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_pkey PRIMARY KEY (id);


--
-- Name: expenses expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (uuid);


--
-- Name: fixed_expenses fixed_expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fixed_expenses
    ADD CONSTRAINT fixed_expenses_pkey PRIMARY KEY (id);


--
-- Name: ingredients ingredients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ingredients
    ADD CONSTRAINT ingredients_pkey PRIMARY KEY (id);


--
-- Name: insumo_purchases insumo_purchases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.insumo_purchases
    ADD CONSTRAINT insumo_purchases_pkey PRIMARY KEY (id);


--
-- Name: invoice_client_changes invoice_client_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_client_changes
    ADD CONSTRAINT invoice_client_changes_pkey PRIMARY KEY (id);


--
-- Name: invoice_counters invoice_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_counters
    ADD CONSTRAINT invoice_counters_pkey PRIMARY KEY (location_id);


--
-- Name: invoice_number_changes invoice_number_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_number_changes
    ADD CONSTRAINT invoice_number_changes_pkey PRIMARY KEY (id);


--
-- Name: invoice_sales invoice_sales_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_sales
    ADD CONSTRAINT invoice_sales_pkey PRIMARY KEY (invoice_id, sale_uuid);


--
-- Name: invoice_verify_attempts invoice_verify_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_verify_attempts
    ADD CONSTRAINT invoice_verify_attempts_pkey PRIMARY KEY (id);


--
-- Name: invoices invoices_location_id_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_location_id_number_key UNIQUE (location_id, number);


--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);


--
-- Name: locations locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);


--
-- Name: mobile_receipts mobile_receipts_location_id_reference_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mobile_receipts
    ADD CONSTRAINT mobile_receipts_location_id_reference_key UNIQUE (location_id, reference);


--
-- Name: mobile_receipts mobile_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mobile_receipts
    ADD CONSTRAINT mobile_receipts_pkey PRIMARY KEY (location_id, sale_timestamp);


--
-- Name: orders orders_location_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_location_id_id_key UNIQUE (location_id, id);


--
-- Name: orders orders_location_id_sale_timestamp_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_location_id_sale_timestamp_key UNIQUE (location_id, sale_timestamp);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: pedidos_online pedidos_online_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pedidos_online
    ADD CONSTRAINT pedidos_online_pkey PRIMARY KEY (id);


--
-- Name: product_categories product_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_categories
    ADD CONSTRAINT product_categories_pkey PRIMARY KEY (location_id, slug);


--
-- Name: product_recipes product_recipes_location_id_product_id_ingredient_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_recipes
    ADD CONSTRAINT product_recipes_location_id_product_id_ingredient_id_key UNIQUE (location_id, product_id, ingredient_id);


--
-- Name: product_recipes product_recipes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_recipes
    ADD CONSTRAINT product_recipes_pkey PRIMARY KEY (id);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_username_key UNIQUE (username);


--
-- Name: reparto_socios reparto_socios_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reparto_socios
    ADD CONSTRAINT reparto_socios_pkey PRIMARY KEY (id);


--
-- Name: replenishments replenishments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.replenishments
    ADD CONSTRAINT replenishments_pkey PRIMARY KEY (uuid);


--
-- Name: sale_discounts sale_discounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_discounts
    ADD CONSTRAINT sale_discounts_pkey PRIMARY KEY (id);


--
-- Name: sale_price_alerts sale_price_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_price_alerts
    ADD CONSTRAINT sale_price_alerts_pkey PRIMARY KEY (sale_uuid);


--
-- Name: sale_recipe_deductions sale_recipe_deductions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_recipe_deductions
    ADD CONSTRAINT sale_recipe_deductions_pkey PRIMARY KEY (id);


--
-- Name: sale_recipe_deductions sale_recipe_deductions_sale_uuid_ingredient_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_recipe_deductions
    ADD CONSTRAINT sale_recipe_deductions_sale_uuid_ingredient_id_key UNIQUE (sale_uuid, ingredient_id);


--
-- Name: sales sales_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_pkey PRIMARY KEY (uuid);


--
-- Name: stock_movements stock_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_conversations whatsapp_conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_conversations
    ADD CONSTRAINT whatsapp_conversations_pkey PRIMARY KEY (id);


--
-- Name: wifi_config wifi_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wifi_config
    ADD CONSTRAINT wifi_config_pkey PRIMARY KEY (location_id);


--
-- Name: wifi_registros wifi_registros_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wifi_registros
    ADD CONSTRAINT wifi_registros_pkey PRIMARY KEY (id);


--
-- Name: debts_one_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX debts_one_open ON public.debts USING btree (location_id, customer_id) WHERE ((archived_at IS NULL) AND (customer_id IS NOT NULL));


--
-- Name: idx_active_sessions_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_active_sessions_location_id ON public.active_sessions USING btree (location_id);


--
-- Name: idx_activity_logs_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_activity_logs_location_id ON public.activity_logs USING btree (location_id);


--
-- Name: idx_activity_logs_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_activity_logs_timestamp ON public.activity_logs USING btree ("timestamp" DESC);


--
-- Name: idx_app_config_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_app_config_location_id ON public.app_config USING btree (location_id);


--
-- Name: idx_day_closes_closed_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_day_closes_closed_at ON public.day_closes USING btree (closed_at DESC);


--
-- Name: idx_debt_payments_debt; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_debt_payments_debt ON public.debt_payments USING btree (debt_uuid, created_at);


--
-- Name: idx_debts_location_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_debts_location_customer ON public.debts USING btree (location_id, customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: idx_debts_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_debts_location_id ON public.debts USING btree (location_id);


--
-- Name: idx_delivery_notes_issued_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delivery_notes_issued_at ON public.delivery_notes USING btree (location_id, issued_at DESC);


--
-- Name: idx_delivery_notes_pedido_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delivery_notes_pedido_id ON public.delivery_notes USING btree (pedido_id);


--
-- Name: idx_expenses_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_expenses_location_id ON public.expenses USING btree (location_id);


--
-- Name: idx_ingredients_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ingredients_location_id ON public.ingredients USING btree (location_id);


--
-- Name: idx_invoice_client_changes_invoice; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_client_changes_invoice ON public.invoice_client_changes USING btree (invoice_id, changed_at DESC);


--
-- Name: idx_invoice_client_changes_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_client_changes_location_id ON public.invoice_client_changes USING btree (location_id);


--
-- Name: idx_invoice_number_changes_invoice_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_number_changes_invoice_id ON public.invoice_number_changes USING btree (invoice_id);


--
-- Name: idx_invoice_number_changes_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_number_changes_location_id ON public.invoice_number_changes USING btree (location_id);


--
-- Name: idx_invoice_verify_attempts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_verify_attempts ON public.invoice_verify_attempts USING btree (number, tried_at DESC);


--
-- Name: idx_invoices_issued_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoices_issued_at ON public.invoices USING btree (issued_at DESC);


--
-- Name: idx_invoices_location_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoices_location_customer ON public.invoices USING btree (location_id, customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: idx_invoices_location_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoices_location_order ON public.invoices USING btree (location_id, order_id) WHERE (order_id IS NOT NULL);


--
-- Name: idx_orders_location_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_location_customer ON public.orders USING btree (location_id, customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: idx_orders_location_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_location_open ON public.orders USING btree (location_id, sale_timestamp DESC) WHERE (status = 'open'::text);


--
-- Name: idx_orders_location_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_location_ts ON public.orders USING btree (location_id, sale_timestamp DESC);


--
-- Name: idx_pedidos_online_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pedidos_online_location_id ON public.pedidos_online USING btree (location_id);


--
-- Name: idx_pedidos_online_status_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pedidos_online_status_created ON public.pedidos_online USING btree (status, created_at);


--
-- Name: idx_product_categories_loc_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_product_categories_loc_sort ON public.product_categories USING btree (location_id, sort_order, name);


--
-- Name: idx_product_recipes_loc_prod; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_product_recipes_loc_prod ON public.product_recipes USING btree (location_id, product_id);


--
-- Name: idx_products_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_products_location_id ON public.products USING btree (location_id);


--
-- Name: idx_products_location_sku_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_products_location_sku_unique ON public.products USING btree (location_id, lower(btrim(sku))) WHERE ((sku IS NOT NULL) AND (btrim(sku) <> ''::text));


--
-- Name: idx_profiles_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_location_id ON public.profiles USING btree (location_id);


--
-- Name: idx_profiles_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_username ON public.profiles USING btree (username);


--
-- Name: idx_replenishments_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_replenishments_location_id ON public.replenishments USING btree (location_id);


--
-- Name: idx_sale_discounts_location_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sale_discounts_location_ts ON public.sale_discounts USING btree (location_id, sale_timestamp DESC);


--
-- Name: idx_sale_discounts_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sale_discounts_order ON public.sale_discounts USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: idx_sale_price_alerts_unreviewed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sale_price_alerts_unreviewed ON public.sale_price_alerts USING btree (location_id, created_at DESC) WHERE (reviewed_at IS NULL);


--
-- Name: idx_sale_recipe_deductions_loc_sale; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sale_recipe_deductions_loc_sale ON public.sale_recipe_deductions USING btree (location_id, sale_uuid);


--
-- Name: idx_sales_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sales_active ON public.sales USING btree ("timestamp") WHERE (voided_at IS NULL);


--
-- Name: idx_sales_location_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sales_location_customer ON public.sales USING btree (location_id, customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: idx_sales_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sales_location_id ON public.sales USING btree (location_id);


--
-- Name: idx_sales_location_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sales_location_order ON public.sales USING btree (location_id, order_id) WHERE (order_id IS NOT NULL);


--
-- Name: idx_sales_location_payment_method; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sales_location_payment_method ON public.sales USING btree (location_id, "timestamp" DESC) WHERE ((voided_at IS NULL) AND (payment_method IS NOT NULL));


--
-- Name: idx_stock_movements_product_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_stock_movements_product_created ON public.stock_movements USING btree (product_id, created_at);


--
-- Name: idx_stock_movements_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_stock_movements_source ON public.stock_movements USING btree (source_uuid) WHERE (source_uuid IS NOT NULL);


--
-- Name: idx_whatsapp_conversations_location_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_whatsapp_conversations_location_id ON public.whatsapp_conversations USING btree (location_id);


--
-- Name: idx_whatsapp_conversations_phone_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_whatsapp_conversations_phone_created ON public.whatsapp_conversations USING btree (phone, created_at);


--
-- Name: idx_wifi_registros_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wifi_registros_created ON public.wifi_registros USING btree (location_id, created_at DESC);


--
-- Name: insumo_purchases_fecha; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX insumo_purchases_fecha ON public.insumo_purchases USING btree (location_id, created_at DESC) WHERE (archived_at IS NULL);


--
-- Name: invoice_sales_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_sales_sale_idx ON public.invoice_sales USING btree (sale_uuid);


--
-- Name: invoices_one_emitida_per_sale; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invoices_one_emitida_per_sale ON public.invoices USING btree (location_id, sale_timestamp) WHERE (status = 'emitida'::text);


--
-- Name: sale_price_alerts_location_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_price_alerts_location_created_idx ON public.sale_price_alerts USING btree (location_id, created_at DESC);


--
-- Name: invoices link_invoice_sales; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER link_invoice_sales AFTER INSERT ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.link_invoice_sales();


--
-- Name: products products_keep_manual_price; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER products_keep_manual_price BEFORE UPDATE OF price ON public.products FOR EACH ROW EXECUTE FUNCTION public.products_keep_manual_price();


--
-- Name: sales trg_check_sale_price; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_check_sale_price AFTER INSERT OR UPDATE OF price, product_id, name, bcv_rate, voided_at ON public.sales FOR EACH ROW EXECUTE FUNCTION public.check_sale_price();


--
-- Name: day_closes trg_day_close_recompute; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_day_close_recompute AFTER INSERT ON public.day_closes FOR EACH STATEMENT EXECUTE FUNCTION public.tg_day_close_recompute();


--
-- Name: sales trg_fill_missing_sale_bcv_rate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_fill_missing_sale_bcv_rate BEFORE INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.fill_missing_sale_bcv_rate();


--
-- Name: sales trg_fill_missing_sale_cost; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_fill_missing_sale_cost BEFORE INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.fill_missing_sale_cost();


--
-- Name: app_config trg_guard_app_config_bcv_rate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_guard_app_config_bcv_rate BEFORE UPDATE OF bcv_rate ON public.app_config FOR EACH ROW EXECUTE FUNCTION public.guard_app_config_bcv_rate();


--
-- Name: invoices trg_invoices_link_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_invoices_link_order BEFORE INSERT ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.link_invoice_order();


--
-- Name: invoices trg_invoices_sync_customer; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_invoices_sync_customer BEFORE INSERT OR UPDATE OF client_name, client_rif, client_phone, client_email, client_address ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.sync_invoice_customer();


--
-- Name: app_config trg_record_bcv_rate_history; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_record_bcv_rate_history AFTER INSERT OR UPDATE OF bcv_rate ON public.app_config FOR EACH ROW EXECUTE FUNCTION public.record_bcv_rate_history();


--
-- Name: sale_discounts trg_sale_discounts_link_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sale_discounts_link_order BEFORE INSERT ON public.sale_discounts FOR EACH ROW EXECUTE FUNCTION public.link_sale_discount_order();


--
-- Name: sales trg_sales_deduct_recipe; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sales_deduct_recipe AFTER INSERT OR UPDATE OF voided_at ON public.sales FOR EACH ROW EXECUTE FUNCTION public.trg_fn_sales_deduct_recipe();


--
-- Name: sales trg_sales_ensure_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sales_ensure_order BEFORE INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.ensure_sale_order();


--
-- Name: sales trg_sales_sync_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sales_sync_order AFTER INSERT OR UPDATE OF name, price, payment_method, customer_id, bcv_rate, voided_at ON public.sales FOR EACH ROW EXECUTE FUNCTION public.trg_fn_sales_sync_order();


--
-- Name: sales trg_sales_sync_payment_method; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sales_sync_payment_method BEFORE INSERT OR UPDATE OF name, payment_method ON public.sales FOR EACH ROW EXECUTE FUNCTION public.sync_sale_payment_method();


--
-- Name: stock_movements trg_stock_movements_recompute; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_stock_movements_recompute AFTER INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.tg_stock_movements_recompute();


--
-- Name: active_sessions active_sessions_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_sessions
    ADD CONSTRAINT active_sessions_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: activity_logs activity_logs_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_logs
    ADD CONSTRAINT activity_logs_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: app_config app_config_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_config
    ADD CONSTRAINT app_config_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: customers customers_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: debt_payments debt_payments_debt_uuid_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.debt_payments
    ADD CONSTRAINT debt_payments_debt_uuid_fkey FOREIGN KEY (debt_uuid) REFERENCES public.debts(uuid) ON DELETE CASCADE;


--
-- Name: debts debts_customer_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_customer_local FOREIGN KEY (location_id, customer_id) REFERENCES public.customers(location_id, id);


--
-- Name: debts debts_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: delivery_note_counters delivery_note_counters_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_note_counters
    ADD CONSTRAINT delivery_note_counters_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: delivery_notes delivery_notes_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: delivery_notes delivery_notes_pedido_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_notes
    ADD CONSTRAINT delivery_notes_pedido_id_fkey FOREIGN KEY (pedido_id) REFERENCES public.pedidos_online(id);


--
-- Name: expenses expenses_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: ingredients ingredients_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ingredients
    ADD CONSTRAINT ingredients_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: invoice_client_changes invoice_client_changes_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_client_changes
    ADD CONSTRAINT invoice_client_changes_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id);


--
-- Name: invoice_client_changes invoice_client_changes_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_client_changes
    ADD CONSTRAINT invoice_client_changes_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: invoice_counters invoice_counters_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_counters
    ADD CONSTRAINT invoice_counters_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: invoice_number_changes invoice_number_changes_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_number_changes
    ADD CONSTRAINT invoice_number_changes_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id);


--
-- Name: invoice_number_changes invoice_number_changes_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_number_changes
    ADD CONSTRAINT invoice_number_changes_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: invoice_sales invoice_sales_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_sales
    ADD CONSTRAINT invoice_sales_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id);


--
-- Name: invoice_sales invoice_sales_sale_uuid_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_sales
    ADD CONSTRAINT invoice_sales_sale_uuid_fkey FOREIGN KEY (sale_uuid) REFERENCES public.sales(uuid);


--
-- Name: invoices invoices_customer_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_customer_local FOREIGN KEY (location_id, customer_id) REFERENCES public.customers(location_id, id);


--
-- Name: invoices invoices_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: invoices invoices_order_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_order_local FOREIGN KEY (location_id, order_id) REFERENCES public.orders(location_id, id);


--
-- Name: orders orders_customer_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_customer_local FOREIGN KEY (location_id, customer_id) REFERENCES public.customers(location_id, id);


--
-- Name: orders orders_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: pedidos_online pedidos_online_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pedidos_online
    ADD CONSTRAINT pedidos_online_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: product_recipes product_recipes_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_recipes
    ADD CONSTRAINT product_recipes_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: products products_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: replenishments replenishments_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.replenishments
    ADD CONSTRAINT replenishments_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: sale_discounts sale_discounts_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_discounts
    ADD CONSTRAINT sale_discounts_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;


--
-- Name: sale_recipe_deductions sale_recipe_deductions_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_recipe_deductions
    ADD CONSTRAINT sale_recipe_deductions_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: sales sales_customer_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_customer_local FOREIGN KEY (location_id, customer_id) REFERENCES public.customers(location_id, id);


--
-- Name: sales sales_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: sales sales_order_local; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_order_local FOREIGN KEY (location_id, order_id) REFERENCES public.orders(location_id, id);


--
-- Name: stock_movements stock_movements_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_movements
    ADD CONSTRAINT stock_movements_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: whatsapp_conversations whatsapp_conversations_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_conversations
    ADD CONSTRAINT whatsapp_conversations_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: wifi_config wifi_config_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wifi_config
    ADD CONSTRAINT wifi_config_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: wifi_registros wifi_registros_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wifi_registros
    ADD CONSTRAINT wifi_registros_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id);


--
-- Name: app_config Actualizar app_config admin/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Actualizar app_config admin/venta" ON public.app_config FOR UPDATE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text]))) WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: ingredients Actualizar ingredientes admin/cocina; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Actualizar ingredientes admin/cocina" ON public.ingredients FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: profiles Actualizar perfiles admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Actualizar perfiles admin" ON public.profiles FOR UPDATE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text)) WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: replenishments Actualizar reposiciones admin/cocina/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Actualizar reposiciones admin/cocina/venta" ON public.replenishments FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: wifi_registros Admin borra registros del wifi; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin borra registros del wifi" ON public.wifi_registros FOR DELETE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: wifi_config Admin cambia la clave del wifi; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin cambia la clave del wifi" ON public.wifi_config FOR UPDATE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text)) WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: sale_price_alerts Admin marca alertas revisadas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin marca alertas revisadas" ON public.sale_price_alerts FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: sale_price_alerts Admin ve alertas de precio; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin ve alertas de precio" ON public.sale_price_alerts FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: invoice_number_changes Admin ve cambios de correlativo; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin ve cambios de correlativo" ON public.invoice_number_changes FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: invoice_client_changes Admin ve cambios de datos de factura; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin ve cambios de datos de factura" ON public.invoice_client_changes FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: products Admin y Cocina/Venta pueden actualizar stock de productos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin y Cocina/Venta pueden actualizar stock de productos" ON public.products FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: pedidos_online Admin y venta pueden actualizar pedidos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin y venta pueden actualizar pedidos" ON public.pedidos_online FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: pedidos_online Admin y venta pueden ver y gestionar pedidos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin y venta pueden ver y gestionar pedidos" ON public.pedidos_online FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: wifi_config Admin y venta ven la clave del wifi; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin y venta ven la clave del wifi" ON public.wifi_config FOR SELECT TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: wifi_registros Admin y venta ven los registros del wifi; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admin y venta ven los registros del wifi" ON public.wifi_registros FOR SELECT TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: activity_logs Alerta de seguridad sin sesion; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Alerta de seguridad sin sesion" ON public.activity_logs FOR INSERT TO anon WITH CHECK ((action = 'Seguridad Alerta'::text));


--
-- Name: app_config Borrar app_config admin/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Borrar app_config admin/venta" ON public.app_config FOR DELETE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: ingredients Borrar ingredientes admin/cocina; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Borrar ingredientes admin/cocina" ON public.ingredients FOR DELETE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: profiles Borrar perfiles admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Borrar perfiles admin" ON public.profiles FOR DELETE TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: products Borrar productos admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Borrar productos admin" ON public.products FOR DELETE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: replenishments Borrar reposiciones admin/cocina/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Borrar reposiciones admin/cocina/venta" ON public.replenishments FOR DELETE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: pedidos_online Cualquiera puede crear un pedido pendiente; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Cualquiera puede crear un pedido pendiente" ON public.pedidos_online FOR INSERT TO anon, authenticated WITH CHECK ((status = 'pendiente'::text));


--
-- Name: active_sessions Gestión de sesiones solo autenticados; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Gestión de sesiones solo autenticados" ON public.active_sessions TO authenticated USING (true) WITH CHECK (true);


--
-- Name: activity_logs Inserción de logs solo autenticados; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Inserción de logs solo autenticados" ON public.activity_logs FOR INSERT TO authenticated WITH CHECK (true);


--
-- Name: app_config Insertar app_config admin/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Insertar app_config admin/venta" ON public.app_config FOR INSERT TO authenticated WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: ingredients Insertar ingredientes admin/cocina; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Insertar ingredientes admin/cocina" ON public.ingredients FOR INSERT TO authenticated WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: profiles Insertar perfiles admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Insertar perfiles admin" ON public.profiles FOR INSERT TO authenticated WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: products Insertar productos admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Insertar productos admin" ON public.products FOR INSERT TO authenticated WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: replenishments Insertar reposiciones admin/cocina/venta; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Insertar reposiciones admin/cocina/venta" ON public.replenishments FOR INSERT TO authenticated WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'cocina'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: app_config Lectura de app_config; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de app_config" ON public.app_config FOR SELECT TO anon, authenticated USING (true);


--
-- Name: bcv_rate_history Lectura de bcv_rate_history; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de bcv_rate_history" ON public.bcv_rate_history FOR SELECT TO anon, authenticated USING (true);


--
-- Name: bcv_sync_log Lectura de bcv_sync_log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de bcv_sync_log" ON public.bcv_sync_log FOR SELECT TO authenticated USING (true);


--
-- Name: day_closes Lectura de day_closes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de day_closes" ON public.day_closes FOR SELECT TO authenticated USING (true);


--
-- Name: debt_payments Lectura de debt_payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de debt_payments" ON public.debt_payments FOR SELECT TO authenticated USING (true);


--
-- Name: ingredients Lectura de ingredientes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de ingredientes" ON public.ingredients FOR SELECT TO authenticated USING (true);


--
-- Name: activity_logs Lectura de logs solo autenticados; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de logs solo autenticados" ON public.activity_logs FOR SELECT TO authenticated USING (true);


--
-- Name: stock_movements Lectura de stock_movements; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura de stock_movements" ON public.stock_movements FOR SELECT TO authenticated USING (true);


--
-- Name: locations Lectura pública de locations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Lectura pública de locations" ON public.locations FOR SELECT TO anon, authenticated USING (true);


--
-- Name: profiles Permitir lectura de perfiles propios y por rol; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Permitir lectura de perfiles propios y por rol" ON public.profiles FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = id) OR (public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) OR (active = true)));


--
-- Name: products Todos los usuarios autenticados pueden ver productos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Todos los usuarios autenticados pueden ver productos" ON public.products FOR SELECT TO anon, authenticated USING (true);


--
-- Name: sales Venta y Admin pueden actualizar ventas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden actualizar ventas" ON public.sales FOR UPDATE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: expenses Venta y Admin pueden borrar gastos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden borrar gastos" ON public.expenses FOR DELETE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: sales Venta y Admin pueden eliminar ventas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden eliminar ventas" ON public.sales FOR DELETE TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: debts Venta y Admin pueden gestionar deudas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden gestionar deudas" ON public.debts TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: expenses Venta y Admin pueden registrar gastos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden registrar gastos" ON public.expenses FOR INSERT TO authenticated WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: sales Venta y Admin pueden registrar ventas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y Admin pueden registrar ventas" ON public.sales FOR INSERT TO authenticated WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: day_closes Venta y admin cierran jornada; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y admin cierran jornada" ON public.day_closes FOR INSERT TO authenticated WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['venta'::text, 'admin'::text])));


--
-- Name: debt_payments Venta y admin registran abonos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y admin registran abonos" ON public.debt_payments FOR INSERT TO authenticated WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['venta'::text, 'admin'::text])));


--
-- Name: invoices Venta y admin ven facturas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y admin ven facturas" ON public.invoices FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: delivery_notes Venta y admin ven notas de entrega; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y admin ven notas de entrega" ON public.delivery_notes FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: stock_movements Venta y cocina y admin insertan movimientos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Venta y cocina y admin insertan movimientos" ON public.stock_movements FOR INSERT TO authenticated WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['venta'::text, 'cocina'::text, 'admin'::text])));


--
-- Name: expenses Ver gastos por rol; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Ver gastos por rol" ON public.expenses FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: replenishments Ver reposiciones por rol; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Ver reposiciones por rol" ON public.replenishments FOR SELECT TO authenticated USING (true);


--
-- Name: sales Ver ventas por rol; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Ver ventas por rol" ON public.sales FOR SELECT TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text, 'cocina'::text])) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: active_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.active_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: activity_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: app_config; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;

--
-- Name: bcv_rate_history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bcv_rate_history ENABLE ROW LEVEL SECURITY;

--
-- Name: bcv_sync_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bcv_sync_log ENABLE ROW LEVEL SECURITY;

--
-- Name: insumo_purchases compras_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY compras_admin ON public.insumo_purchases TO authenticated USING (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid))))) WITH CHECK (((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text) AND (location_id = public.get_user_location(( SELECT auth.uid() AS uid)))));


--
-- Name: customers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;

--
-- Name: customers customers_local; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customers_local ON public.customers TO authenticated USING (((location_id = public.get_user_location(auth.uid())) AND (public.get_user_role(auth.uid()) = ANY (ARRAY['admin'::text, 'venta'::text])))) WITH CHECK (((location_id = public.get_user_location(auth.uid())) AND (public.get_user_role(auth.uid()) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: day_closes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.day_closes ENABLE ROW LEVEL SECURITY;

--
-- Name: day_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.day_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: day_reports day_reports_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY day_reports_read ON public.day_reports FOR SELECT TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])));


--
-- Name: debt_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.debt_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: debts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;

--
-- Name: delivery_note_counters; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.delivery_note_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: delivery_notes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.delivery_notes ENABLE ROW LEVEL SECURITY;

--
-- Name: expenses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

--
-- Name: fixed_expenses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.fixed_expenses ENABLE ROW LEVEL SECURITY;

--
-- Name: fixed_expenses fixed_expenses_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY fixed_expenses_admin ON public.fixed_expenses TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text)) WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: ingredients; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ingredients ENABLE ROW LEVEL SECURITY;

--
-- Name: insumo_purchases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.insumo_purchases ENABLE ROW LEVEL SECURITY;

--
-- Name: invoice_client_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoice_client_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: invoice_counters; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoice_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: invoice_number_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoice_number_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: invoice_sales; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoice_sales ENABLE ROW LEVEL SECURITY;

--
-- Name: invoice_sales invoice_sales_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invoice_sales_read ON public.invoice_sales FOR SELECT TO authenticated USING (((EXISTS ( SELECT
   FROM public.invoices i
  WHERE (i.id = invoice_sales.invoice_id))) AND (EXISTS ( SELECT
   FROM public.sales s
  WHERE (s.uuid = invoice_sales.sale_uuid)))));


--
-- Name: invoice_verify_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoice_verify_attempts ENABLE ROW LEVEL SECURITY;

--
-- Name: invoices; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;

--
-- Name: locations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;

--
-- Name: mobile_receipts mobile_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mobile_read ON public.mobile_receipts FOR SELECT TO authenticated USING (((location_id = public.get_user_location(auth.uid())) AND (public.get_user_role(auth.uid()) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: mobile_receipts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mobile_receipts ENABLE ROW LEVEL SECURITY;

--
-- Name: mobile_receipts mobile_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mobile_write ON public.mobile_receipts FOR INSERT TO authenticated WITH CHECK (((location_id = public.get_user_location(auth.uid())) AND (checked_by = auth.uid()) AND (public.get_user_role(auth.uid()) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

--
-- Name: orders orders_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY orders_insert ON public.orders FOR INSERT TO authenticated WITH CHECK (((location_id = public.get_user_location(( SELECT auth.uid() AS uid))) AND (public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: orders orders_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY orders_read ON public.orders FOR SELECT TO authenticated USING (((location_id = public.get_user_location(( SELECT auth.uid() AS uid))) AND (public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: orders orders_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY orders_update ON public.orders FOR UPDATE TO authenticated USING (((location_id = public.get_user_location(( SELECT auth.uid() AS uid))) AND (public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text])))) WITH CHECK (((location_id = public.get_user_location(( SELECT auth.uid() AS uid))) AND (public.get_user_role(( SELECT auth.uid() AS uid)) = ANY (ARRAY['admin'::text, 'venta'::text]))));


--
-- Name: pedidos_online; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.pedidos_online ENABLE ROW LEVEL SECURITY;

--
-- Name: product_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: product_categories product_categories_admin_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_categories_admin_delete ON public.product_categories FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location())));


--
-- Name: product_categories product_categories_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_categories_admin_insert ON public.product_categories FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location())));


--
-- Name: product_categories product_categories_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_categories_admin_update ON public.product_categories FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location()))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location())));


--
-- Name: product_categories product_categories_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_categories_public_read ON public.product_categories FOR SELECT USING (true);


--
-- Name: product_recipes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;

--
-- Name: product_recipes product_recipes_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_recipes_delete ON public.product_recipes FOR DELETE TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'admin'::text) AND (location_id = ( SELECT public.get_user_location() AS get_user_location))));


--
-- Name: product_recipes product_recipes_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_recipes_insert ON public.product_recipes FOR INSERT TO authenticated WITH CHECK (((( SELECT public.get_user_role() AS get_user_role) = 'admin'::text) AND (location_id = ( SELECT public.get_user_location() AS get_user_location))));


--
-- Name: product_recipes product_recipes_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_recipes_select ON public.product_recipes FOR SELECT TO authenticated USING ((location_id = ( SELECT public.get_user_location() AS get_user_location)));


--
-- Name: product_recipes product_recipes_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY product_recipes_update ON public.product_recipes FOR UPDATE TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'admin'::text) AND (location_id = ( SELECT public.get_user_location() AS get_user_location)))) WITH CHECK (((( SELECT public.get_user_role() AS get_user_role) = 'admin'::text) AND (location_id = ( SELECT public.get_user_location() AS get_user_location))));


--
-- Name: products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: reparto_socios; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reparto_socios ENABLE ROW LEVEL SECURITY;

--
-- Name: reparto_socios reparto_socios_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY reparto_socios_admin ON public.reparto_socios TO authenticated USING ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text)) WITH CHECK ((public.get_user_role(( SELECT auth.uid() AS uid)) = 'admin'::text));


--
-- Name: replenishments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.replenishments ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_discounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_discounts ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_discounts sale_discounts_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_discounts_admin_update ON public.sale_discounts FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location()))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = 'admin'::text) AND (location_id = public.get_user_location())));


--
-- Name: sale_discounts sale_discounts_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_discounts_insert ON public.sale_discounts FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location())));


--
-- Name: sale_discounts sale_discounts_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_discounts_read ON public.sale_discounts FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (public.get_user_role() = ANY (ARRAY['admin'::text, 'venta'::text])) AND (location_id = public.get_user_location())));


--
-- Name: sale_price_alerts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_price_alerts ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_recipe_deductions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_recipe_deductions ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_recipe_deductions sale_recipe_deductions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_recipe_deductions_select ON public.sale_recipe_deductions FOR SELECT TO authenticated USING ((location_id = ( SELECT public.get_user_location() AS get_user_location)));


--
-- Name: sales; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;

--
-- Name: stock_movements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: wifi_config; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.wifi_config ENABLE ROW LEVEL SECURITY;

--
-- Name: wifi_registros; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.wifi_registros ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--



--
-- Name: FUNCTION admin_set_user_pin(p_target_user_id uuid, p_pin text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_user_pin(p_target_user_id uuid, p_pin text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_user_pin(p_target_user_id uuid, p_pin text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_set_user_pin(p_target_user_id uuid, p_pin text) TO service_role;


--
-- Name: FUNCTION check_sale_price(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.check_sale_price() FROM PUBLIC;
GRANT ALL ON FUNCTION public.check_sale_price() TO service_role;


--
-- Name: FUNCTION cl_add_ingredient(p_id text, p_amount numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_add_ingredient(p_id text, p_amount numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_add_ingredient(p_id text, p_amount numeric) TO authenticated;
GRANT ALL ON FUNCTION public.cl_add_ingredient(p_id text, p_amount numeric) TO service_role;


--
-- Name: FUNCTION cl_close(p_previous timestamp with time zone, p_device text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_close(p_previous timestamp with time zone, p_device text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_close(p_previous timestamp with time zone, p_device text) TO authenticated;
GRANT ALL ON FUNCTION public.cl_close(p_previous timestamp with time zone, p_device text) TO service_role;


--
-- Name: FUNCTION cl_close_reviewed(p_previous timestamp with time zone, p_device text, p_rows jsonb, p_ack boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_close_reviewed(p_previous timestamp with time zone, p_device text, p_rows jsonb, p_ack boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_close_reviewed(p_previous timestamp with time zone, p_device text, p_rows jsonb, p_ack boolean) TO authenticated;
GRANT ALL ON FUNCTION public.cl_close_reviewed(p_previous timestamp with time zone, p_device text, p_rows jsonb, p_ack boolean) TO service_role;


--
-- Name: FUNCTION cl_correct(p_stamp timestamp with time zone, p_old text[], p_rows jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_correct(p_stamp timestamp with time zone, p_old text[], p_rows jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_correct(p_stamp timestamp with time zone, p_old text[], p_rows jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.cl_correct(p_stamp timestamp with time zone, p_old text[], p_rows jsonb) TO service_role;


--
-- Name: FUNCTION cl_customer_directory(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_customer_directory() FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_customer_directory() TO authenticated;
GRANT ALL ON FUNCTION public.cl_customer_directory() TO service_role;


--
-- Name: FUNCTION cl_debt(p_debt text, p_expected numeric, p_amount numeric, p_id text, p_device text, p_rate numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_debt(p_debt text, p_expected numeric, p_amount numeric, p_id text, p_device text, p_rate numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_debt(p_debt text, p_expected numeric, p_amount numeric, p_id text, p_device text, p_rate numeric) TO authenticated;
GRANT ALL ON FUNCTION public.cl_debt(p_debt text, p_expected numeric, p_amount numeric, p_id text, p_device text, p_rate numeric) TO service_role;


--
-- Name: FUNCTION cl_discounts_summary(p_from timestamp with time zone, p_to timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_discounts_summary(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_discounts_summary(p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.cl_discounts_summary(p_from timestamp with time zone, p_to timestamp with time zone) TO service_role;


--
-- Name: FUNCTION cl_dispatch(p_id text, p_product text, p_name text, p_qty integer, p_unit text, p_grams jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_dispatch(p_id text, p_product text, p_name text, p_qty integer, p_unit text, p_grams jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_dispatch(p_id text, p_product text, p_name text, p_qty integer, p_unit text, p_grams jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.cl_dispatch(p_id text, p_product text, p_name text, p_qty integer, p_unit text, p_grams jsonb) TO service_role;


--
-- Name: FUNCTION cl_first_ingredient_count(p_id text, p_weight numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_first_ingredient_count(p_id text, p_weight numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_first_ingredient_count(p_id text, p_weight numeric) TO authenticated;
GRANT ALL ON FUNCTION public.cl_first_ingredient_count(p_id text, p_weight numeric) TO service_role;


--
-- Name: FUNCTION cl_merma(p_id text, p_producto text, p_cantidad integer, p_motivo text, p_equipo text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_merma(p_id text, p_producto text, p_cantidad integer, p_motivo text, p_equipo text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_merma(p_id text, p_producto text, p_cantidad integer, p_motivo text, p_equipo text) TO authenticated;
GRANT ALL ON FUNCTION public.cl_merma(p_id text, p_producto text, p_cantidad integer, p_motivo text, p_equipo text) TO service_role;


--
-- Name: FUNCTION cl_normalize_document(p_raw text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_normalize_document(p_raw text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_normalize_document(p_raw text) TO authenticated;
GRANT ALL ON FUNCTION public.cl_normalize_document(p_raw text) TO service_role;


--
-- Name: FUNCTION cl_open_credit(p_id text, p_name text, p_amount numeric, p_note text, p_stamp timestamp with time zone, p_document text, p_phone text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_open_credit(p_id text, p_name text, p_amount numeric, p_note text, p_stamp timestamp with time zone, p_document text, p_phone text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_open_credit(p_id text, p_name text, p_amount numeric, p_note text, p_stamp timestamp with time zone, p_document text, p_phone text) TO authenticated;
GRANT ALL ON FUNCTION public.cl_open_credit(p_id text, p_name text, p_amount numeric, p_note text, p_stamp timestamp with time zone, p_document text, p_phone text) TO service_role;


--
-- Name: FUNCTION cl_orders_summary(p_from timestamp with time zone, p_to timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_orders_summary(p_from timestamp with time zone, p_to timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_orders_summary(p_from timestamp with time zone, p_to timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.cl_orders_summary(p_from timestamp with time zone, p_to timestamp with time zone) TO service_role;


--
-- Name: FUNCTION cl_record_mobile(p_stamp timestamp with time zone, p_ref text, p_bs numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_record_mobile(p_stamp timestamp with time zone, p_ref text, p_bs numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_record_mobile(p_stamp timestamp with time zone, p_ref text, p_bs numeric) TO authenticated;
GRANT ALL ON FUNCTION public.cl_record_mobile(p_stamp timestamp with time zone, p_ref text, p_bs numeric) TO service_role;


--
-- Name: FUNCTION cl_tenders(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cl_tenders() FROM PUBLIC;
GRANT ALL ON FUNCTION public.cl_tenders() TO authenticated;
GRANT ALL ON FUNCTION public.cl_tenders() TO service_role;


--
-- Name: FUNCTION delivery_note_item_desc(p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.delivery_note_item_desc(p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delivery_note_item_desc(p_name text) TO service_role;


--
-- Name: FUNCTION ensure_sale_order(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_sale_order() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_sale_order() TO service_role;


--
-- Name: FUNCTION fill_missing_sale_bcv_rate(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fill_missing_sale_bcv_rate() FROM PUBLIC;
GRANT ALL ON FUNCTION public.fill_missing_sale_bcv_rate() TO service_role;


--
-- Name: FUNCTION fill_missing_sale_cost(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fill_missing_sale_cost() TO anon;
GRANT ALL ON FUNCTION public.fill_missing_sale_cost() TO authenticated;
GRANT ALL ON FUNCTION public.fill_missing_sale_cost() TO service_role;


--
-- Name: FUNCTION get_invoice_for_sale(p_sale_timestamp timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_invoice_for_sale(p_sale_timestamp timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_invoice_for_sale(p_sale_timestamp timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.get_invoice_for_sale(p_sale_timestamp timestamp with time zone) TO service_role;


--
-- Name: FUNCTION get_invoice_next_number(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_invoice_next_number() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_invoice_next_number() TO authenticated;
GRANT ALL ON FUNCTION public.get_invoice_next_number() TO service_role;


--
-- Name: FUNCTION get_user_location(user_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_user_location(user_id uuid) TO anon;
GRANT ALL ON FUNCTION public.get_user_location(user_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_user_location(user_id uuid) TO service_role;


--
-- Name: FUNCTION get_user_role(user_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_user_role(user_id uuid) TO anon;
GRANT ALL ON FUNCTION public.get_user_role(user_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_user_role(user_id uuid) TO service_role;


--
-- Name: FUNCTION guard_app_config_bcv_rate(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.guard_app_config_bcv_rate() FROM PUBLIC;
GRANT ALL ON FUNCTION public.guard_app_config_bcv_rate() TO service_role;


--
-- Name: FUNCTION guardar_reparto_socios(p_lista jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.guardar_reparto_socios(p_lista jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.guardar_reparto_socios(p_lista jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.guardar_reparto_socios(p_lista jsonb) TO service_role;


--
-- Name: FUNCTION handle_new_user(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;
GRANT ALL ON FUNCTION public.handle_new_user() TO service_role;


--
-- Name: TABLE invoices; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoices TO anon;
GRANT ALL ON TABLE public.invoices TO authenticated;
GRANT ALL ON TABLE public.invoices TO service_role;


--
-- Name: FUNCTION invoice_difference(i public.invoices, legacy boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.invoice_difference(i public.invoices, legacy boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.invoice_difference(i public.invoices, legacy boolean) TO service_role;


--
-- Name: FUNCTION invoice_public_json(inv public.invoices); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.invoice_public_json(inv public.invoices) FROM PUBLIC;
GRANT ALL ON FUNCTION public.invoice_public_json(inv public.invoices) TO service_role;


--
-- Name: FUNCTION invoice_rif_key(p_rif text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.invoice_rif_key(p_rif text) TO anon;
GRANT ALL ON FUNCTION public.invoice_rif_key(p_rif text) TO authenticated;
GRANT ALL ON FUNCTION public.invoice_rif_key(p_rif text) TO service_role;


--
-- Name: FUNCTION issue_delivery_note(p_source text, p_sale_timestamp timestamp with time zone, p_pedido_id uuid, p_client_name text, p_client_rif text, p_client_phone text, p_show_prices boolean, p_notes text, p_bcv_rate numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.issue_delivery_note(p_source text, p_sale_timestamp timestamp with time zone, p_pedido_id uuid, p_client_name text, p_client_rif text, p_client_phone text, p_show_prices boolean, p_notes text, p_bcv_rate numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.issue_delivery_note(p_source text, p_sale_timestamp timestamp with time zone, p_pedido_id uuid, p_client_name text, p_client_rif text, p_client_phone text, p_show_prices boolean, p_notes text, p_bcv_rate numeric) TO authenticated;
GRANT ALL ON FUNCTION public.issue_delivery_note(p_source text, p_sale_timestamp timestamp with time zone, p_pedido_id uuid, p_client_name text, p_client_rif text, p_client_phone text, p_show_prices boolean, p_notes text, p_bcv_rate numeric) TO service_role;


--
-- Name: FUNCTION issue_invoice(p_sale_timestamp timestamp with time zone, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_payment_method text, p_bcv_rate numeric, p_items jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.issue_invoice(p_sale_timestamp timestamp with time zone, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_payment_method text, p_bcv_rate numeric, p_items jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.issue_invoice(p_sale_timestamp timestamp with time zone, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_payment_method text, p_bcv_rate numeric, p_items jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.issue_invoice(p_sale_timestamp timestamp with time zone, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_payment_method text, p_bcv_rate numeric, p_items jsonb) TO service_role;


--
-- Name: FUNCTION last_close_at(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.last_close_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.last_close_at() TO authenticated;
GRANT ALL ON FUNCTION public.last_close_at() TO service_role;


--
-- Name: FUNCTION link_invoice_order(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.link_invoice_order() FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_invoice_order() TO service_role;


--
-- Name: FUNCTION link_invoice_sales(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.link_invoice_sales() FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_invoice_sales() TO service_role;


--
-- Name: FUNCTION link_sale_discount_order(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.link_sale_discount_order() FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_sale_discount_order() TO service_role;


--
-- Name: FUNCTION mark_delivery_note_delivered(p_id uuid, p_received_by_name text, p_received_by_rif text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mark_delivery_note_delivered(p_id uuid, p_received_by_name text, p_received_by_rif text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_delivery_note_delivered(p_id uuid, p_received_by_name text, p_received_by_rif text) TO authenticated;
GRANT ALL ON FUNCTION public.mark_delivery_note_delivered(p_id uuid, p_received_by_name text, p_received_by_rif text) TO service_role;


--
-- Name: FUNCTION products_keep_manual_price(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.products_keep_manual_price() TO anon;
GRANT ALL ON FUNCTION public.products_keep_manual_price() TO authenticated;
GRANT ALL ON FUNCTION public.products_keep_manual_price() TO service_role;


--
-- Name: FUNCTION recompute_order_totals(p_order_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.recompute_order_totals(p_order_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.recompute_order_totals(p_order_id uuid) TO service_role;


--
-- Name: FUNCTION recompute_product_stock(p_product_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.recompute_product_stock(p_product_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.recompute_product_stock(p_product_id text) TO service_role;


--
-- Name: FUNCTION record_bcv_rate_history(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.record_bcv_rate_history() FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_bcv_rate_history() TO service_role;


--
-- Name: FUNCTION renumber_invoice(p_number integer, p_new_number integer, p_new_control text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.renumber_invoice(p_number integer, p_new_number integer, p_new_control text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.renumber_invoice(p_number integer, p_new_number integer, p_new_control text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.renumber_invoice(p_number integer, p_new_number integer, p_new_control text, p_reason text) TO service_role;


--
-- Name: FUNCTION sale_price_issue(p_product_id text, p_name text, p_price numeric, p_bcv_rate numeric, p_timestamp timestamp with time zone, OUT reason text, OUT expected text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sale_price_issue(p_product_id text, p_name text, p_price numeric, p_bcv_rate numeric, p_timestamp timestamp with time zone, OUT reason text, OUT expected text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sale_price_issue(p_product_id text, p_name text, p_price numeric, p_bcv_rate numeric, p_timestamp timestamp with time zone, OUT reason text, OUT expected text) TO authenticated;
GRANT ALL ON FUNCTION public.sale_price_issue(p_product_id text, p_name text, p_price numeric, p_bcv_rate numeric, p_timestamp timestamp with time zone, OUT reason text, OUT expected text) TO service_role;


--
-- Name: FUNCTION set_invoice_next_number(p_next integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_invoice_next_number(p_next integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_invoice_next_number(p_next integer) TO authenticated;
GRANT ALL ON FUNCTION public.set_invoice_next_number(p_next integer) TO service_role;


--
-- Name: FUNCTION set_quick_pin(p_pin text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_quick_pin(p_pin text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_quick_pin(p_pin text) TO authenticated;
GRANT ALL ON FUNCTION public.set_quick_pin(p_pin text) TO service_role;


--
-- Name: FUNCTION sync_bcv_rate(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sync_bcv_rate() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_bcv_rate() TO service_role;


--
-- Name: FUNCTION sync_invoice_customer(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sync_invoice_customer() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_invoice_customer() TO service_role;


--
-- Name: FUNCTION sync_sale_payment_method(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.sync_sale_payment_method() TO anon;
GRANT ALL ON FUNCTION public.sync_sale_payment_method() TO authenticated;
GRANT ALL ON FUNCTION public.sync_sale_payment_method() TO service_role;


--
-- Name: FUNCTION tg_day_close_recompute(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.tg_day_close_recompute() FROM PUBLIC;
GRANT ALL ON FUNCTION public.tg_day_close_recompute() TO service_role;


--
-- Name: FUNCTION tg_stock_movements_recompute(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.tg_stock_movements_recompute() FROM PUBLIC;
GRANT ALL ON FUNCTION public.tg_stock_movements_recompute() TO service_role;


--
-- Name: FUNCTION trg_fn_sales_deduct_recipe(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trg_fn_sales_deduct_recipe() FROM PUBLIC;
GRANT ALL ON FUNCTION public.trg_fn_sales_deduct_recipe() TO authenticated;
GRANT ALL ON FUNCTION public.trg_fn_sales_deduct_recipe() TO service_role;


--
-- Name: FUNCTION trg_fn_sales_sync_order(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trg_fn_sales_sync_order() FROM PUBLIC;
GRANT ALL ON FUNCTION public.trg_fn_sales_sync_order() TO service_role;


--
-- Name: FUNCTION update_invoice_client(p_number integer, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.update_invoice_client(p_number integer, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_invoice_client(p_number integer, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.update_invoice_client(p_number integer, p_client_name text, p_client_rif text, p_client_address text, p_client_phone text, p_client_email text, p_reason text) TO service_role;


--
-- Name: FUNCTION verify_invoice(p_number integer, p_rif text, p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.verify_invoice(p_number integer, p_rif text, p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.verify_invoice(p_number integer, p_rif text, p_code text) TO anon;
GRANT ALL ON FUNCTION public.verify_invoice(p_number integer, p_rif text, p_code text) TO authenticated;
GRANT ALL ON FUNCTION public.verify_invoice(p_number integer, p_rif text, p_code text) TO service_role;


--
-- Name: FUNCTION verify_quick_pin(p_user_id uuid, p_pin text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.verify_quick_pin(p_user_id uuid, p_pin text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.verify_quick_pin(p_user_id uuid, p_pin text) TO anon;
GRANT ALL ON FUNCTION public.verify_quick_pin(p_user_id uuid, p_pin text) TO authenticated;
GRANT ALL ON FUNCTION public.verify_quick_pin(p_user_id uuid, p_pin text) TO service_role;


--
-- Name: FUNCTION void_delivery_note(p_id uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.void_delivery_note(p_id uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.void_delivery_note(p_id uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.void_delivery_note(p_id uuid, p_reason text) TO service_role;


--
-- Name: FUNCTION void_invoice(p_number integer, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.void_invoice(p_number integer, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.void_invoice(p_number integer, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.void_invoice(p_number integer, p_reason text) TO service_role;


--
-- Name: FUNCTION void_invoice_for_correction(p_sale_timestamp timestamp with time zone, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.void_invoice_for_correction(p_sale_timestamp timestamp with time zone, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.void_invoice_for_correction(p_sale_timestamp timestamp with time zone, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.void_invoice_for_correction(p_sale_timestamp timestamp with time zone, p_reason text) TO service_role;


--
-- Name: FUNCTION wifi_clave(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.wifi_clave() FROM PUBLIC;
GRANT ALL ON FUNCTION public.wifi_clave() TO anon;
GRANT ALL ON FUNCTION public.wifi_clave() TO authenticated;
GRANT ALL ON FUNCTION public.wifi_clave() TO service_role;


--
-- Name: FUNCTION wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean) TO anon;
GRANT ALL ON FUNCTION public.wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean) TO authenticated;
GRANT ALL ON FUNCTION public.wifi_registrar(p_nombre text, p_telefono text, p_red_social text, p_acepta boolean) TO service_role;


--
-- Name: TABLE active_sessions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.active_sessions TO anon;
GRANT ALL ON TABLE public.active_sessions TO authenticated;
GRANT ALL ON TABLE public.active_sessions TO service_role;


--
-- Name: TABLE activity_logs; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.activity_logs TO anon;
GRANT ALL ON TABLE public.activity_logs TO authenticated;
GRANT ALL ON TABLE public.activity_logs TO service_role;


--
-- Name: SEQUENCE activity_logs_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.activity_logs_id_seq TO anon;
GRANT ALL ON SEQUENCE public.activity_logs_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.activity_logs_id_seq TO service_role;


--
-- Name: TABLE app_config; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.app_config TO anon;
GRANT ALL ON TABLE public.app_config TO authenticated;
GRANT ALL ON TABLE public.app_config TO service_role;


--
-- Name: TABLE bcv_rate_history; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.bcv_rate_history TO anon;
GRANT ALL ON TABLE public.bcv_rate_history TO authenticated;
GRANT ALL ON TABLE public.bcv_rate_history TO service_role;


--
-- Name: TABLE bcv_sync_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.bcv_sync_log TO anon;
GRANT ALL ON TABLE public.bcv_sync_log TO authenticated;
GRANT ALL ON TABLE public.bcv_sync_log TO service_role;


--
-- Name: SEQUENCE bcv_sync_log_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.bcv_sync_log_id_seq TO anon;
GRANT ALL ON SEQUENCE public.bcv_sync_log_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.bcv_sync_log_id_seq TO service_role;


--
-- Name: TABLE customers; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.customers TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.customers TO authenticated;


--
-- Name: TABLE day_closes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.day_closes TO anon;
GRANT ALL ON TABLE public.day_closes TO authenticated;
GRANT ALL ON TABLE public.day_closes TO service_role;


--
-- Name: TABLE day_reports; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE ON TABLE public.day_reports TO authenticated;
GRANT ALL ON TABLE public.day_reports TO service_role;


--
-- Name: TABLE debt_payments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.debt_payments TO anon;
GRANT ALL ON TABLE public.debt_payments TO authenticated;
GRANT ALL ON TABLE public.debt_payments TO service_role;


--
-- Name: TABLE debts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.debts TO anon;
GRANT ALL ON TABLE public.debts TO authenticated;
GRANT ALL ON TABLE public.debts TO service_role;


--
-- Name: TABLE delivery_note_counters; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.delivery_note_counters TO anon;
GRANT ALL ON TABLE public.delivery_note_counters TO authenticated;
GRANT ALL ON TABLE public.delivery_note_counters TO service_role;


--
-- Name: TABLE delivery_notes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.delivery_notes TO anon;
GRANT ALL ON TABLE public.delivery_notes TO authenticated;
GRANT ALL ON TABLE public.delivery_notes TO service_role;


--
-- Name: TABLE expenses; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.expenses TO anon;
GRANT ALL ON TABLE public.expenses TO authenticated;
GRANT ALL ON TABLE public.expenses TO service_role;


--
-- Name: TABLE fixed_expenses; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.fixed_expenses TO anon;
GRANT ALL ON TABLE public.fixed_expenses TO authenticated;
GRANT ALL ON TABLE public.fixed_expenses TO service_role;


--
-- Name: TABLE ingredients; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.ingredients TO anon;
GRANT ALL ON TABLE public.ingredients TO authenticated;
GRANT ALL ON TABLE public.ingredients TO service_role;


--
-- Name: TABLE insumo_purchases; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.insumo_purchases TO service_role;
GRANT SELECT ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.id; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(id) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.name; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(name) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.supplier; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(supplier) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.type; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(type) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.qty; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(qty) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.price; Type: ACL; Schema: public; Owner: -
--

GRANT INSERT(price) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: COLUMN insumo_purchases.archived_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(archived_at) ON TABLE public.insumo_purchases TO authenticated;


--
-- Name: TABLE invoice_client_changes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoice_client_changes TO anon;
GRANT ALL ON TABLE public.invoice_client_changes TO authenticated;
GRANT ALL ON TABLE public.invoice_client_changes TO service_role;


--
-- Name: SEQUENCE invoice_client_changes_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.invoice_client_changes_id_seq TO anon;
GRANT ALL ON SEQUENCE public.invoice_client_changes_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.invoice_client_changes_id_seq TO service_role;


--
-- Name: TABLE invoice_counters; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoice_counters TO anon;
GRANT ALL ON TABLE public.invoice_counters TO authenticated;
GRANT ALL ON TABLE public.invoice_counters TO service_role;


--
-- Name: TABLE invoice_number_changes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoice_number_changes TO anon;
GRANT ALL ON TABLE public.invoice_number_changes TO authenticated;
GRANT ALL ON TABLE public.invoice_number_changes TO service_role;


--
-- Name: SEQUENCE invoice_number_changes_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.invoice_number_changes_id_seq TO anon;
GRANT ALL ON SEQUENCE public.invoice_number_changes_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.invoice_number_changes_id_seq TO service_role;


--
-- Name: TABLE invoice_sales; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoice_sales TO service_role;
GRANT SELECT ON TABLE public.invoice_sales TO authenticated;


--
-- Name: TABLE invoice_verify_attempts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.invoice_verify_attempts TO anon;
GRANT ALL ON TABLE public.invoice_verify_attempts TO authenticated;
GRANT ALL ON TABLE public.invoice_verify_attempts TO service_role;


--
-- Name: SEQUENCE invoice_verify_attempts_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.invoice_verify_attempts_id_seq TO anon;
GRANT ALL ON SEQUENCE public.invoice_verify_attempts_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.invoice_verify_attempts_id_seq TO service_role;


--
-- Name: TABLE locations; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.locations TO anon;
GRANT ALL ON TABLE public.locations TO authenticated;
GRANT ALL ON TABLE public.locations TO service_role;


--
-- Name: TABLE mobile_receipts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.mobile_receipts TO service_role;
GRANT SELECT,INSERT ON TABLE public.mobile_receipts TO authenticated;


--
-- Name: TABLE orders; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.orders TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.orders TO authenticated;


--
-- Name: TABLE pedidos_online; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.pedidos_online TO anon;
GRANT ALL ON TABLE public.pedidos_online TO authenticated;
GRANT ALL ON TABLE public.pedidos_online TO service_role;


--
-- Name: TABLE product_categories; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_categories TO authenticated;
GRANT ALL ON TABLE public.product_categories TO service_role;
GRANT SELECT ON TABLE public.product_categories TO anon;


--
-- Name: TABLE product_recipes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_recipes TO authenticated;
GRANT ALL ON TABLE public.product_recipes TO service_role;


--
-- Name: TABLE products; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.products TO authenticated;
GRANT ALL ON TABLE public.products TO service_role;
GRANT SELECT ON TABLE public.products TO anon;


--
-- Name: TABLE profiles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;


--
-- Name: TABLE reparto_socios; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.reparto_socios TO anon;
GRANT ALL ON TABLE public.reparto_socios TO authenticated;
GRANT ALL ON TABLE public.reparto_socios TO service_role;


--
-- Name: TABLE replenishments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.replenishments TO anon;
GRANT ALL ON TABLE public.replenishments TO authenticated;
GRANT ALL ON TABLE public.replenishments TO service_role;


--
-- Name: TABLE sale_discounts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.sale_discounts TO anon;
GRANT ALL ON TABLE public.sale_discounts TO authenticated;
GRANT ALL ON TABLE public.sale_discounts TO service_role;


--
-- Name: TABLE sale_price_alerts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.sale_price_alerts TO service_role;
GRANT SELECT ON TABLE public.sale_price_alerts TO authenticated;


--
-- Name: COLUMN sale_price_alerts.reviewed_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(reviewed_at) ON TABLE public.sale_price_alerts TO authenticated;


--
-- Name: COLUMN sale_price_alerts.reviewed_by; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(reviewed_by) ON TABLE public.sale_price_alerts TO authenticated;


--
-- Name: TABLE sale_recipe_deductions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.sale_recipe_deductions TO authenticated;
GRANT ALL ON TABLE public.sale_recipe_deductions TO service_role;


--
-- Name: TABLE sales; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.sales TO anon;
GRANT ALL ON TABLE public.sales TO authenticated;
GRANT ALL ON TABLE public.sales TO service_role;


--
-- Name: TABLE stock_movements; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.stock_movements TO anon;
GRANT ALL ON TABLE public.stock_movements TO authenticated;
GRANT ALL ON TABLE public.stock_movements TO service_role;


--
-- Name: TABLE v_stock_alerts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.v_stock_alerts TO anon;
GRANT ALL ON TABLE public.v_stock_alerts TO authenticated;
GRANT ALL ON TABLE public.v_stock_alerts TO service_role;


--
-- Name: TABLE whatsapp_conversations; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.whatsapp_conversations TO anon;
GRANT ALL ON TABLE public.whatsapp_conversations TO authenticated;
GRANT ALL ON TABLE public.whatsapp_conversations TO service_role;


--
-- Name: TABLE wifi_config; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wifi_config TO authenticated;
GRANT ALL ON TABLE public.wifi_config TO service_role;


--
-- Name: TABLE wifi_registros; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wifi_registros TO authenticated;
GRANT ALL ON TABLE public.wifi_registros TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- PostgreSQL database dump complete
--



-- ===== Datos iniciales de El Puño =====
SET search_path = public, extensions;
INSERT INTO public.locations (id, slug, name) VALUES ('00000000-0000-0000-0000-000000000001', 'el-puno', 'El Puño Guayanés');
INSERT INTO public.app_config (id, bcv_rate, use_auto_bcv, location_id) VALUES (1, 0, true, '00000000-0000-0000-0000-000000000001');
INSERT INTO public.invoice_counters (location_id, next_number) VALUES ('00000000-0000-0000-0000-000000000001', 1);
INSERT INTO public.delivery_note_counters (location_id, next_number) VALUES ('00000000-0000-0000-0000-000000000001', 1);
INSERT INTO public.product_categories (location_id, slug, name, icon, sort_order, active) VALUES
  ('00000000-0000-0000-0000-000000000001', 'pastelitos', 'Pastelitos', '🥐', 10, true),
  ('00000000-0000-0000-0000-000000000001', 'bebidas', 'Bebidas', '🥤', 40, true);

-- Menú: precios fijos en bolívares (price_bs). Pepsi: precio provisional.
INSERT INTO public.products (id, name, stock, min, max, unit, price, category, initial_stock, price_bs) VALUES
  ('pastelito', 'Pastelito', 60, 0, 60, 'unid.', 1, 'pastelitos', 60, 2000),
  ('malta', 'Malta Retornable', 24, 0, 24, 'botellas', 1, 'bebidas', 24, 1000),
  ('malta_desechable', 'Malta Desechable', 24, 0, 24, 'unid.', 1, 'bebidas', 24, 1100),
  ('papelon_con_limon', 'Papelón con limón', 24, 0, 24, 'vasos', 1, 'bebidas', 24, 1000),
  ('pepsi', 'Pepsi', 24, 0, 24, 'unid.', 1, 'bebidas', 24, 1000);

-- Perfil automático al crear un usuario (rol "venta").
CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Usuario de la caja: ventas. En el repo (público) la clave es un marcador:
-- la copia que se le pasó al dueño ya trae la clave cifrada.
WITH u AS (
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change)
  VALUES ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
    'ventas@casalucenzo.com', extensions.crypt('CAMBIAR_ESTA_CLAVE', extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', '{"username":"ventas","name":"Ventas"}', now(), now(),
    '', '', '', '')
  RETURNING id, email
)
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
SELECT id::text, id, jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), 'email', now(), now(), now() FROM u;

-- Cambios en vivo (que varios teléfonos vean las mismas ventas al instante).
ALTER PUBLICATION supabase_realtime ADD TABLE public.products, public.sales, public.expenses,
  public.debts, public.debt_payments, public.app_config, public.ingredients, public.replenishments,
  public.activity_logs, public.active_sessions, public.pedidos_online;

-- Listo. Para cambiar un precio: Table Editor > products > price_bs.

-- ===== Ajuste El Puño (21/12/2026): referencia = últimos 4 números =====
ALTER TABLE public.mobile_receipts DROP CONSTRAINT IF EXISTS mobile_receipts_location_id_reference_key;
ALTER TABLE public.mobile_receipts DROP CONSTRAINT IF EXISTS mobile_receipts_reference_check;
ALTER TABLE public.mobile_receipts ADD CONSTRAINT mobile_receipts_reference_check CHECK (reference ~ '^[0-9]{4,24}$');
