begin;
do $$
declare sample uuid;
begin
 insert into public.insumo_purchases(location_id,name,supplier,type,qty,price)
 values ('00000000-0000-0000-0000-000000000001','Prueba','Proveedor prueba','solid',2,5) returning id into sample;
 if (select price/qty from public.insumo_purchases where id=sample)<>2.5 then raise exception 'Precio por unidad incorrecto'; end if;
 begin
 insert into public.insumo_purchases(location_id,name,type,qty,price) values ('00000000-0000-0000-0000-000000000001','Prueba','solid',0,5);
 raise exception 'Aceptó cantidad cero';
 exception when check_violation then null; end;
 update public.insumo_purchases set archived_at=now() where id=sample;
 if exists(select 1 from public.insumo_purchases where id=sample and archived_at is null) then raise exception 'Compra sin archivar'; end if;
end $$;
rollback;
