-- Lamsa 3.9.4: verified product/color reviews, SEO fields and privacy-conscious campaign attribution.
-- Additive migration: preserves existing catalog, customers, orders and inventory.

alter table public.products add column if not exists slug text;
alter table public.products add column if not exists seo_title text;
alter table public.products add column if not exists seo_description text;
alter table public.products add column if not exists seo_image_url text;
create unique index if not exists products_slug_unique_idx on public.products(slug) where slug is not null and slug <> '';

create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references public.order_items(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  variant_id uuid references public.product_color_variants(id) on delete restrict,
  color_name text not null default '',
  product_rating smallint not null check (product_rating between 1 and 5),
  quality_rating smallint not null check (quality_rating between 1 and 5),
  delivery_rating smallint not null check (delivery_rating between 1 and 5),
  experience_rating smallint not null check (experience_rating between 1 and 5),
  review_text text not null default '' check (char_length(review_text) <= 1200),
  moderation_status text not null default 'pending' check (moderation_status in ('pending','approved','rejected')),
  verified_purchase boolean not null default true check (verified_purchase = true),
  created_at timestamptz not null default now(),
  moderated_at timestamptz,
  moderated_by text,
  unique(order_item_id)
);
create index if not exists product_reviews_product_idx on public.product_reviews(product_id, moderation_status, created_at desc);
create index if not exists product_reviews_variant_idx on public.product_reviews(variant_id, moderation_status, created_at desc);

-- Public aggregate contains only approved ratings and no customer/order identifiers.
create or replace view public.public_product_review_summary as
select product_id, variant_id, count(*)::bigint as review_count,
       round(avg(product_rating)::numeric,2) as average_product_rating,
       round(avg(quality_rating)::numeric,2) as average_quality_rating,
       round(avg(delivery_rating)::numeric,2) as average_delivery_rating,
       round(avg(experience_rating)::numeric,2) as average_experience_rating
from public.product_reviews
where moderation_status='approved'
group by product_id, variant_id;

create table if not exists public.campaign_attribution_events (
  id uuid primary key default gen_random_uuid(),
  campaign_code text not null check (char_length(campaign_code) between 1 and 80),
  event_name text not null check (event_name in ('landing_view','product_view','add_to_cart','checkout_start','order_completed')),
  product_id text references public.products(id) on delete set null,
  variant_id uuid references public.product_color_variants(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  source text not null default '' check (char_length(source) <= 100),
  medium text not null default '' check (char_length(medium) <= 100),
  created_at timestamptz not null default now()
);
create index if not exists campaign_attribution_campaign_idx on public.campaign_attribution_events(campaign_code, created_at desc);

alter table public.product_reviews enable row level security;
alter table public.campaign_attribution_events enable row level security;
revoke all on table public.product_reviews from public, anon, authenticated;
revoke all on table public.campaign_attribution_events from public, anon, authenticated;
grant all on table public.product_reviews to service_role;
grant all on table public.campaign_attribution_events to service_role;
revoke all on table public.public_product_review_summary from public, anon, authenticated;
grant select on public.public_product_review_summary to anon, authenticated;

-- Reviews may be inserted only by trusted server functions after checking a delivered order item.
-- Moderation and campaign event writes are service-role only.
