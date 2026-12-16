begin;
do $$
declare r jsonb;
begin
 insert into public.ingredients(id,name,stock,unit) values ('qa062','Prueba',1,'kg');
 r:=public.cl_dispatch('qa062','pollo','Prueba',1,'unid.','{"qa062":50,"qa-no-existe":30}');
 if (r->'stock'->>'qa062')::numeric is distinct from 0.95 or not (r->'revisar' ? 'qa-no-existe') then raise exception 'Consumo inesperado'; end if;
 begin
 perform public.cl_dispatch('qa062','pollo','Prueba',1,'unid.','{"qa062":50}');
 raise exception 'Aceptó duplicado';
 exception when unique_violation then null; end;
 if (select stock from public.ingredients where id='qa062')<>0.95 then raise exception 'Doble descuento'; end if;
 r:=public.cl_dispatch('qa062b','pollo','Prueba',20,'unid.','{"qa062":1000}');
 if not (r->'revisar' ? 'qa062') or (r->'stock'->>'qa062')::numeric<>0 then raise exception 'Faltante'; end if;
end $$;
rollback;
