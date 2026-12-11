-- Lamsa 3.11.0: delivery drivers and explicit driver assignment.
create table if not exists public.delivery_drivers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (char_length(trim(full_name)) between 2 and 120),
  phone text not null check (char_length(regexp_replace(phone,'[^0-9]','','g')) between 7 and 15),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists delivery_drivers_phone_active_uidx
  on public.delivery_drivers(regexp_replace(phone,'[^0-9]','','g')) where active=true;
alter table public.orders add column if not exists delivery_driver_id uuid references public.delivery_drivers(id) on delete set null;
alter table public.orders add column if not exists delivery_driver_name text not null default '';
alter table public.orders add column if not exists delivery_driver_phone text not null default '';
create index if not exists orders_delivery_driver_idx on public.orders(delivery_driver_id) where delivery_driver_id is not null;
alter table public.delivery_drivers enable row level security;
revoke all on public.delivery_drivers from public,anon,authenticated;
grant all on public.delivery_drivers to service_role;
