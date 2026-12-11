-- Durable audit trail for owner-triggered storefront validation/refresh.
create table if not exists public.store_publish_runs (
  id uuid primary key default gen_random_uuid(),
  status text not null check (status in ('success','failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now(),
  product_count integer not null default 0 check (product_count >= 0),
  category_count integer not null default 0 check (category_count >= 0),
  promotion_count integer not null default 0 check (promotion_count >= 0),
  error_count integer not null default 0 check (error_count >= 0),
  summary jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists store_publish_runs_created_idx on public.store_publish_runs(created_at desc);
alter table public.store_publish_runs enable row level security;
revoke all on public.store_publish_runs from public, anon, authenticated;
grant all on public.store_publish_runs to service_role;
