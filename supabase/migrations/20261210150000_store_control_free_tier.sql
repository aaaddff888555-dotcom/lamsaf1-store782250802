-- 3.9.7: richer category metadata and owner-maintained free-tier budget thresholds.
-- Additive only: existing category/product/order records are preserved.
alter table public.categories add column if not exists description text not null default '';
alter table public.categories add column if not exists image_url text not null default '';
alter table public.categories add column if not exists cover_image_url text not null default '';
alter table public.categories add column if not exists parent_id uuid references public.categories(id) on delete set null;
alter table public.categories add column if not exists is_active boolean not null default true;
alter table public.categories add column if not exists is_published boolean not null default true;
alter table public.categories add column if not exists is_featured boolean not null default false;
alter table public.categories add column if not exists display_mode text not null default 'grid';
alter table public.categories add column if not exists products_per_page integer not null default 24;
alter table public.categories add column if not exists sort_mode text not null default 'manual';
alter table public.categories add column if not exists show_out_of_stock boolean not null default false;
alter table public.categories drop constraint if exists categories_display_mode_check;
alter table public.categories add constraint categories_display_mode_check check (display_mode in ('grid','list','cards'));
alter table public.categories drop constraint if exists categories_products_per_page_check;
alter table public.categories add constraint categories_products_per_page_check check (products_per_page between 6 and 100);
alter table public.categories drop constraint if exists categories_sort_mode_check;
alter table public.categories add constraint categories_sort_mode_check check (sort_mode in ('manual','price_asc','price_desc','newest','best_selling'));
create index if not exists categories_parent_sort_idx on public.categories(parent_id,sort_order);
create index if not exists categories_published_sort_idx on public.categories(is_active,is_published,sort_order);

create table if not exists public.free_tier_budget_settings (
  service_key text primary key check (service_key in ('netlify','supabase','imagekit','github','cloudflare','email','monitoring')),
  monthly_limit numeric(14,2),
  unit_label text not null default '',
  warning_percent integer not null default 80 check (warning_percent between 1 and 100),
  notes text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
insert into public.free_tier_budget_settings(service_key,unit_label,notes) values
 ('netlify','حسب وحدة القياس في الخطة','أدخل الحد من لوحة Netlify؛ لا توجد قراءة موثوقة تلقائية للخطة هنا.'),
 ('supabase','حسب وحدة القياس في الخطة','أدخل الحد من لوحة Supabase؛ الاستخدام الداخلي المسجل لا يساوي الحصة الكاملة.'),
 ('imagekit','GB أو عدد التحويلات','أدخل الحد من لوحة ImageKit؛ لا يتم تخمين الاستهلاك.'),
 ('github','دقائق/مساحة','يُراجع من إعدادات GitHub.'),
 ('cloudflare','حسب المنتج','يُراجع من لوحة Cloudflare.'),
 ('email','رسائل/شهر','لا توجد قناة بريد آلية معتمدة افتراضياً.'),
 ('monitoring','Checks/شهر','أدخل الحد حسب مزود المراقبة.')
on conflict (service_key) do nothing;
alter table public.free_tier_budget_settings enable row level security;
revoke all on table public.free_tier_budget_settings from public, anon, authenticated;
grant all on table public.free_tier_budget_settings to service_role;
