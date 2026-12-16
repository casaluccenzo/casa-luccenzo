-- Un despacho y su consumo teórico se confirman juntos.
alter table public.replenishments add column if not exists recipe_grams jsonb;
create or replace function public.cl_dispatch(p_id text,p_product text,p_name text,p_qty int,p_unit text,p_grams jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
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
revoke execute on function public.cl_dispatch(text,text,text,int,text,jsonb) from public,anon;
grant execute on function public.cl_dispatch(text,text,text,int,text,jsonb) to authenticated;
