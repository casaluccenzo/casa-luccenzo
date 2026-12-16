-- Libro auxiliar de compras. No descuenta caja ni duplica entradas físicas.
create table public.insumo_purchases (
 id uuid primary key default gen_random_uuid(),
 location_id uuid not null default public.get_user_location(auth.uid()),
 created_at timestamptz not null default now(),
 name text not null check(length(trim(name)) between 1 and 120),
 supplier text not null default '' check(length(supplier)<=120),
 type text not null check(type in ('solid','liquid','unit')),
 qty numeric(14,4) not null check(qty>0),
 price numeric(14,2) not null check(price>0),
 archived_at timestamptz
);
alter table public.insumo_purchases enable row level security;
create policy compras_admin on public.insumo_purchases for all to authenticated
using (public.get_user_role((select auth.uid()))='admin' and location_id=public.get_user_location((select auth.uid())))
with check (public.get_user_role((select auth.uid()))='admin' and location_id=public.get_user_location((select auth.uid())));
revoke all on public.insumo_purchases from public,anon,authenticated;
grant select,insert(name,supplier,type,qty,price,id),update(archived_at) on public.insumo_purchases to authenticated;
create index insumo_purchases_fecha on public.insumo_purchases(location_id,created_at desc) where archived_at is null;
