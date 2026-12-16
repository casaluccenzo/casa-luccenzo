-- Cada función respeta las políticas y permisos de la sesión.
alter table public.debts add column if not exists archived_at timestamptz;

create or replace function public.cl_close(p_previous timestamptz,p_device text)
returns timestamptz language plpgsql security invoker set search_path='' as $$
declare cut timestamptz;
begin
  update public.app_config set last_close_time=date_trunc('milliseconds',clock_timestamp()), updated_at=now()
  where id=1 and last_close_time is not distinct from p_previous
  returning last_close_time into cut;
  if not found then raise exception 'Actualiza el corte antes de cerrar'; end if;
  insert into public.day_closes(id,closed_at,device_id) values(gen_random_uuid()::text,cut,p_device);
  return cut;
end $$;

create or replace function public.cl_debt(p_debt text,p_expected numeric,p_amount numeric,p_id text,p_device text,p_rate numeric)
returns timestamptz language plpgsql security invoker set search_path='' as $$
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

create or replace function public.cl_correct(p_stamp timestamptz,p_old text[],p_rows jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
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

create or replace function public.cl_add_ingredient(p_id text,p_amount numeric)
returns numeric language plpgsql security invoker set search_path='' as $$
declare total numeric;
begin
  if p_amount is null or p_amount<=0 then raise exception 'Cantidad inválida'; end if;
  update public.ingredients set stock=coalesce(stock,0)+p_amount,updated_at=now()
  where id=p_id returning stock into strict total;
  return total;
end $$;
revoke execute on function public.cl_close(timestamptz,text) from public,anon;
grant execute on function public.cl_close(timestamptz,text) to authenticated;
revoke execute on function public.cl_debt(text,numeric,numeric,text,text,numeric) from public,anon;
grant execute on function public.cl_debt(text,numeric,numeric,text,text,numeric) to authenticated;
revoke execute on function public.cl_correct(timestamptz,text[],jsonb) from public,anon;
grant execute on function public.cl_correct(timestamptz,text[],jsonb) to authenticated;
revoke execute on function public.cl_add_ingredient(text,numeric) from public,anon;
grant execute on function public.cl_add_ingredient(text,numeric) to authenticated;
