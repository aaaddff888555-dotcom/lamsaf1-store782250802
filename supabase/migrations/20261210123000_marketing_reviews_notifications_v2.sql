-- Lamsa 3.9.6: additive marketing, consent, review moderation and notification audit foundations.
-- Does not delete or rewrite existing customer, order, product, inventory or review records.

alter table public.customer_analytics_events add column if not exists variant_id uuid references public.product_color_variants(id) on delete set null;
create index if not exists customer_analytics_variant_event_idx on public.customer_analytics_events(variant_id,event_name,created_at desc);
create index if not exists customer_analytics_product_event_idx on public.customer_analytics_events(product_id,event_name,created_at desc);

create table if not exists public.marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  campaign_code text not null unique check (char_length(campaign_code) between 3 and 80),
  name text not null check (char_length(name) between 2 and 140),
  description text not null default '' check (char_length(description)<=1200),
  landing_path text not null default '/' check (landing_path like '/%'),
  utm_source text not null default '' check (char_length(utm_source)<=100),
  utm_medium text not null default '' check (char_length(utm_medium)<=100),
  utm_campaign text not null default '' check (char_length(utm_campaign)<=100),
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'draft' check (status in ('draft','scheduled','active','paused','ended')),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_at is null or ends_at is null or ends_at>starts_at)
);
create index if not exists marketing_campaigns_status_idx on public.marketing_campaigns(status,starts_at,ends_at);

create table if not exists public.customer_marketing_preferences (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null unique references public.customers(id) on delete cascade,
  marketing_consent boolean not null default false,
  consent_at timestamptz,
  consent_source text not null default 'checkout' check (char_length(consent_source)<=80),
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_templates (
  id uuid primary key default gen_random_uuid(),
  template_key text not null unique check (template_key in ('order_received','order_status','low_stock','promotion_ending','marketing_email')),
  channel text not null check (channel in ('in_app','email','whatsapp','web_push')),
  title_template text not null default '' check (char_length(title_template)<=160),
  body_template text not null check (char_length(body_template) between 1 and 3000),
  enabled boolean not null default false,
  updated_by text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_delivery_log (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique check (char_length(dedupe_key) between 8 and 180),
  notification_type text not null check (char_length(notification_type)<=80),
  channel text not null check (channel in ('in_app','email','whatsapp','web_push')),
  recipient_hash text not null default '',
  status text not null default 'queued' check (status in ('queued','sent','failed','skipped')),
  provider_reference text not null default '',
  safe_error_code text not null default '',
  attempt_count integer not null default 0 check (attempt_count between 0 and 10),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists notification_delivery_status_idx on public.notification_delivery_log(status,created_at desc);

create table if not exists public.product_review_reports (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.product_reviews(id) on delete cascade,
  reason text not null check (char_length(reason) between 3 and 500),
  reporter_hash text not null,
  status text not null default 'pending' check (status in ('pending','resolved','dismissed')),
  created_at timestamptz not null default now(),
  unique(review_id,reporter_hash)
);

alter table public.marketing_campaigns enable row level security;
alter table public.customer_marketing_preferences enable row level security;
alter table public.notification_templates enable row level security;
alter table public.notification_delivery_log enable row level security;
alter table public.product_review_reports enable row level security;
revoke all on table public.marketing_campaigns,public.customer_marketing_preferences,public.notification_templates,public.notification_delivery_log,public.product_review_reports from public,anon,authenticated;
grant all on table public.marketing_campaigns,public.customer_marketing_preferences,public.notification_templates,public.notification_delivery_log,public.product_review_reports to service_role;
