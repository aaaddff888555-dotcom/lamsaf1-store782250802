-- Lamsa 3.9.9 additive hardening: guest order notifications, consent-bound push,
-- multi-category products, targeted coupons and scheduled campaign queue.
create extension if not exists pgcrypto;

-- Product/category many-to-many. Keep legacy products.category untouched for compatibility.
create table if not exists public.product_categories (
  product_id text not null references public.products(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(product_id,category_id)
);
insert into public.product_categories(product_id,category_id)
select p.id,c.id from public.products p join public.categories c on lower(trim(c.name))=lower(trim(p.category))
on conflict do nothing;
create index if not exists product_categories_category_idx on public.product_categories(category_id,product_id);

-- Coupon eligibility: empty targets means all products; explicit include/exclude rules are evaluated server-side.
alter table public.discount_coupons add column if not exists max_discount_amount numeric(12,2) check(max_discount_amount is null or max_discount_amount>=0);
alter table public.discount_coupons add column if not exists first_order_only boolean not null default false;
alter table public.discount_coupons add column if not exists allow_with_promotions boolean not null default false;
create table if not exists public.discount_coupon_targets (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.discount_coupons(id) on delete cascade,
  target_type text not null check(target_type in ('product','category')),
  target_id text not null,
  rule text not null default 'include' check(rule in ('include','exclude')),
  created_at timestamptz not null default now(),
  unique(coupon_id,target_type,target_id,rule)
);
create index if not exists coupon_targets_lookup_idx on public.discount_coupon_targets(coupon_id,target_type,target_id);

-- Private, per-order customer notification inbox. Access only through token-verifying server functions.
create table if not exists public.customer_order_notifications (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  notification_type text not null check(char_length(notification_type)<=80),
  title text not null check(char_length(title) between 1 and 140),
  message text not null check(char_length(message) between 1 and 500),
  target_path text not null default '/track.html' check(target_path like '/%'),
  dedupe_key text not null unique,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists customer_order_notifications_owner_idx on public.customer_order_notifications(order_id,created_at desc);
alter table public.customer_push_subscriptions add column if not exists order_id uuid references public.orders(id) on delete cascade;
alter table public.customer_push_subscriptions add column if not exists token_hash text;
alter table public.customer_push_subscriptions add column if not exists order_updates_consent boolean not null default false;
alter table public.customer_push_subscriptions add column if not exists order_consent_at timestamptz;
alter table public.customer_push_subscriptions add column if not exists marketing_consent boolean not null default false;
alter table public.customer_push_subscriptions add column if not exists marketing_consent_at timestamptz;
create index if not exists customer_push_order_idx on public.customer_push_subscriptions(order_id,enabled) where enabled=true;

-- Campaign messages are durable drafts/queued jobs. Delivery is not claimed until a provider succeeds.
create table if not exists public.marketing_campaign_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.marketing_campaigns(id) on delete set null,
  title text not null check(char_length(title) between 1 and 140),
  body text not null check(char_length(body) between 1 and 1200),
  image_url text not null default '',
  target_url text not null default '/',
  channel text not null default 'web_push' check(channel in ('web_push','email','whatsapp','in_app')),
  audience text not null default 'marketing_consent' check(audience in ('marketing_consent','selected_customers','all_subscribers')),
  scheduled_at timestamptz,
  status text not null default 'draft' check(status in ('draft','scheduled','processing','sent','partial','failed','cancelled')),
  idempotency_key text not null unique default encode(gen_random_bytes(18),'hex'),
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check(target_url like '/%' or target_url like 'https://%')
);
create index if not exists marketing_messages_schedule_idx on public.marketing_campaign_messages(status,scheduled_at) where status='scheduled';

-- One status-history event creates one customer inbox notification. It never exposes customer data publicly.
create or replace function public.lamsa_create_customer_status_notification()
returns trigger language plpgsql set search_path=public as $$
declare v_customer uuid; v_title text; v_message text;
begin
  select customer_id into v_customer from public.orders where id=new.order_id;
  if v_customer is null then return new; end if;
  v_title := case new.new_status
    when 'تم التأكيد' then 'تم تأكيد طلبك'
    when 'قيد مراجعة الطلب' then 'طلبك قيد المراجعة'
    when 'قيد التوصيل' then 'طلبك خرج للتوصيل'
    when 'تم التسليم' then 'تم تسليم طلبك'
    when 'ملغي' then 'تم إلغاء الطلب'
    else 'تم تحديث حالة طلبك' end;
  v_message := 'تم تحديث حالة طلبك رقم '||new.order_number::text||' إلى: '||new.new_status||'.';
  insert into public.customer_order_notifications(order_id,customer_id,notification_type,title,message,dedupe_key)
  values(new.order_id,v_customer,'order_status',v_title,v_message,'order-status:'||new.id::text)
  on conflict(dedupe_key) do nothing;
  return new;
end $$;
drop trigger if exists lamsa_customer_status_notification on public.order_status_history;
create trigger lamsa_customer_status_notification after insert on public.order_status_history
for each row execute function public.lamsa_create_customer_status_notification();

-- All new tables remain server-only; RLS is defense in depth.
alter table public.product_categories enable row level security;
alter table public.discount_coupon_targets enable row level security;
alter table public.customer_order_notifications enable row level security;
alter table public.marketing_campaign_messages enable row level security;
revoke all on public.product_categories,public.discount_coupon_targets,public.customer_order_notifications,public.marketing_campaign_messages from public,anon,authenticated;
grant all on public.product_categories,public.discount_coupon_targets,public.customer_order_notifications,public.marketing_campaign_messages to service_role;
revoke all on function public.lamsa_create_customer_status_notification() from public,anon,authenticated;

create or replace function public.lamsa_set_product_categories(p_product_id text,p_category_ids uuid[])
returns integer language plpgsql set search_path=public as $$
declare v_count integer;
begin
  if p_product_id is null or not exists(select 1 from public.products where id=p_product_id and deleted_at is null) then raise exception 'product_not_found'; end if;
  if coalesce(array_length(p_category_ids,1),0)>30 then raise exception 'too_many_categories'; end if;
  if exists(select 1 from unnest(coalesce(p_category_ids,'{}'::uuid[])) x where not exists(select 1 from public.categories c where c.id=x)) then raise exception 'category_not_found'; end if;
  delete from public.product_categories where product_id=p_product_id;
  insert into public.product_categories(product_id,category_id)
  select p_product_id,x from unnest(coalesce(p_category_ids,'{}'::uuid[])) x on conflict do nothing;
  get diagnostics v_count=row_count;
  return v_count;
end $$;
revoke all on function public.lamsa_set_product_categories(text,uuid[]) from public,anon,authenticated;
grant execute on function public.lamsa_set_product_categories(text,uuid[]) to service_role;

-- One browser endpoint may track several different guest orders; keep each consent/order binding separate.
create table if not exists public.customer_order_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  token_hash text not null,
  endpoint text not null,
  subscription jsonb not null,
  order_updates_consent boolean not null default false,
  order_consent_at timestamptz,
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(endpoint,order_id)
);
create index if not exists customer_order_push_order_idx on public.customer_order_push_subscriptions(order_id,enabled) where enabled=true;
create index if not exists customer_order_push_marketing_idx on public.customer_order_push_subscriptions(enabled,marketing_consent) where enabled=true and marketing_consent=true;
alter table public.customer_order_push_subscriptions enable row level security;
revoke all on public.customer_order_push_subscriptions from public,anon,authenticated;
grant all on public.customer_order_push_subscriptions to service_role;
