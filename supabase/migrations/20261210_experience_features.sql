-- Lamsa 3.6.0 experience features foundation.
-- Additive only: no existing customer, product, order, payment or inventory rows are deleted.
create extension if not exists pgcrypto;

create table if not exists public.customer_chat_threads (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(order_id)
);
create table if not exists public.customer_chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.customer_chat_threads(id) on delete cascade,
  sender_type text not null check (sender_type in ('customer','owner')),
  body text not null check (char_length(body) between 1 and 3000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists customer_chat_messages_thread_idx on public.customer_chat_messages(thread_id,created_at);

create table if not exists public.customer_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_accounts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null unique references public.customers(id) on delete cascade,
  points_balance integer not null default 0 check (points_balance >= 0),
  lifetime_points integer not null default 0 check (lifetime_points >= 0),
  tier text not null default 'أساسي',
  updated_at timestamptz not null default now()
);
create table if not exists public.loyalty_transactions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.loyalty_accounts(id) on delete cascade,
  points integer not null check (points <> 0),
  reason text not null,
  order_id uuid references public.orders(id) on delete set null,
  created_by text not null default 'system',
  created_at timestamptz not null default now()
);
create index if not exists loyalty_transactions_account_idx on public.loyalty_transactions(account_id,created_at desc);

create table if not exists public.homepage_settings (
  setting_key text primary key,
  setting_value jsonb not null default '{}'::jsonb,
  updated_by text not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.product_color_variants (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete cascade,
  color_name text not null,
  color_code text,
  image_url text,
  item_number text,
  status text not null default 'active' check (status in ('active','archived')),
  created_at timestamptz not null default now(),
  unique(product_id,color_name)
);
create index if not exists product_color_variants_product_idx on public.product_color_variants(product_id,status);

create table if not exists public.customer_analytics_events (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  event_name text not null,
  product_id text,
  order_id uuid references public.orders(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists customer_analytics_events_created_idx on public.customer_analytics_events(created_at desc);

create table if not exists public.feature_usage_daily (
  feature_key text not null,
  usage_date date not null default current_date,
  usage_count bigint not null default 0 check (usage_count >= 0),
  usage_units bigint not null default 0 check (usage_units >= 0),
  updated_at timestamptz not null default now(),
  primary key(feature_key,usage_date)
);
create table if not exists public.visual_search_logs (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  query_summary text not null default '',
  result_count integer not null default 0,
  created_at timestamptz not null default now()
);

-- All new records are accessed through authenticated Netlify server functions only.
do $$
declare t text;
begin
  foreach t in array array[
    'customer_chat_threads','customer_chat_messages','customer_push_subscriptions',
    'loyalty_accounts','loyalty_transactions','homepage_settings',
    'product_color_variants','customer_analytics_events','feature_usage_daily','visual_search_logs'
  ] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public, anon, authenticated',t);
    execute format('grant all on table public.%I to service_role',t);
  end loop;
end $$;

create or replace function public.lamsa_record_feature_usage(p_feature_key text,p_units bigint default 1)
returns void language plpgsql security definer set search_path=public as $$
begin
  if p_feature_key is null or length(p_feature_key)>80 or p_units<0 or p_units>1000000 then
    raise exception 'invalid usage';
  end if;
  insert into public.feature_usage_daily(feature_key,usage_date,usage_count,usage_units)
  values(p_feature_key,current_date,1,p_units)
  on conflict(feature_key,usage_date) do update
  set usage_count=feature_usage_daily.usage_count+1,
      usage_units=feature_usage_daily.usage_units+excluded.usage_units,
      updated_at=now();
end $$;
revoke all on function public.lamsa_record_feature_usage(text,bigint) from public,anon,authenticated;
grant execute on function public.lamsa_record_feature_usage(text,bigint) to service_role;

create or replace function public.lamsa_adjust_loyalty_points(p_account_id uuid,p_points integer,p_reason text,p_created_by text)
returns integer language plpgsql security definer set search_path=public as $$
declare v_balance integer;
begin
  if p_points=0 or abs(p_points)>100000 or length(coalesce(p_reason,''))=0 or length(p_reason)>180 then
    raise exception 'invalid loyalty adjustment';
  end if;
  update public.loyalty_accounts
  set points_balance=points_balance+p_points,
      lifetime_points=lifetime_points+greatest(p_points,0),
      updated_at=now()
  where id=p_account_id and points_balance+p_points>=0
  returning points_balance into v_balance;
  if not found then raise exception 'insufficient loyalty balance or missing account'; end if;
  insert into public.loyalty_transactions(account_id,points,reason,created_by)
  values(p_account_id,p_points,p_reason,left(coalesce(p_created_by,'owner'),160));
  return v_balance;
end $$;
revoke all on function public.lamsa_adjust_loyalty_points(uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.lamsa_adjust_loyalty_points(uuid,integer,text,text) to service_role;

create table if not exists public.ai_request_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0
);
alter table public.ai_request_limits enable row level security;
revoke all on table public.ai_request_limits from public,anon,authenticated;
grant all on table public.ai_request_limits to service_role;

create or replace function public.lamsa_allow_ai_request(p_ip_hash text)
returns boolean language plpgsql security definer set search_path=public as $$
declare v_count integer;
begin
  if p_ip_hash is null or length(p_ip_hash)<>64 then return false; end if;
  insert into public.ai_request_limits(ip_hash,window_started_at,request_count)
  values(p_ip_hash,now(),1)
  on conflict(ip_hash) do update
  set request_count=case when ai_request_limits.window_started_at < now()-interval '1 hour' then 1 else ai_request_limits.request_count+1 end,
      window_started_at=case when ai_request_limits.window_started_at < now()-interval '1 hour' then now() else ai_request_limits.window_started_at end
  returning request_count into v_count;
  return v_count<=10;
end $$;
revoke all on function public.lamsa_allow_ai_request(text) from public,anon,authenticated;
grant execute on function public.lamsa_allow_ai_request(text) to service_role;
