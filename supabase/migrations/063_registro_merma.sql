-- Registrar una baja de vitrina una sola vez, bajo el mismo bloqueo del producto.
create or replace function public.cl_merma(p_id text,p_producto text,p_cantidad int,p_motivo text,p_equipo text)
returns int language plpgsql security invoker set search_path='' as $$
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
revoke execute on function public.cl_merma(text,text,int,text,text) from public,anon;
grant execute on function public.cl_merma(text,text,int,text,text) to authenticated;
