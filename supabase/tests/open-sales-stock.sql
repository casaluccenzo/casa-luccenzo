-- Solo desarrollo: prueba la reserva y la devolución sin conservar ninguna fila.
-- La subtransacción se revierte incluso si todas las comprobaciones pasan.
do $$
declare
    producto text := 'test_ventas_simultaneas_' || gen_random_uuid()::text;
    cuenta_a text := gen_random_uuid()::text;
    cuenta_b text := gen_random_uuid()::text;
    reserva_a text := gen_random_uuid()::text;
    local_id uuid;
    disponible integer;
begin
    select id into strict local_id from public.locations limit 1;
    begin
        insert into public.products(id, name, stock, min, max, unit, price, category, location_id)
        values (producto, 'Prueba aislada ventas simultáneas', 0, 0, 3, 'unid.', 1, 'pastelitos', local_id);
        insert into public.stock_movements(id, product_id, delta, type, location_id)
        values (gen_random_uuid()::text, producto, 3, 'load', local_id);
        select stock into disponible from public.products where id = producto;
        if disponible <> 3 then raise exception 'Carga inicial: %', disponible; end if;

        insert into public.stock_movements(id, product_id, delta, type, source_uuid, location_id)
        values (reserva_a, producto, -1, 'sale', cuenta_a, local_id);
        -- Reintento con el mismo id: no debe descontar otra unidad.
        insert into public.stock_movements(id, product_id, delta, type, source_uuid, location_id)
        values (reserva_a, producto, -1, 'sale', cuenta_a, local_id)
        on conflict (id) do nothing;
        select stock into disponible from public.products where id = producto;
        if disponible <> 2 then raise exception 'Reserva idempotente: %', disponible; end if;

        insert into public.stock_movements(id, product_id, delta, type, source_uuid, location_id)
        values (gen_random_uuid()::text, producto, -1, 'sale', cuenta_b, local_id);
        select stock into disponible from public.products where id = producto;
        if disponible <> 1 then raise exception 'Segunda cuenta: %', disponible; end if;
        insert into public.stock_movements(id, product_id, delta, type, source_uuid, location_id)
        values (gen_random_uuid()::text, producto, 1, 'sale_return', cuenta_b, local_id);
        select stock into disponible from public.products where id = producto;
        if disponible <> 2 then raise exception 'Cancelar solamente la segunda: %', disponible; end if;
        raise exception using errcode = 'P8299', message = 'Prueba correcta: revertir datos ficticios';
    exception when sqlstate 'P8299' then
        null;
    end;
    if exists(select 1 from public.products where id = producto) then raise exception 'La prueba no se revirtió'; end if;
end $$;
select 'OK: reserva, reintento idempotente y devolución aislada; sin filas de prueba persistentes' as resultado;
