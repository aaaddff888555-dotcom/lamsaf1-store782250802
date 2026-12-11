-- Lamsa Yemen store schema and non-destructive migration.
-- Run this file in Supabase SQL Editor after creating the project.
-- Existing products rows are preserved. No demo products or customer records are inserted.

create extension if not exists pgcrypto;

-- Disable the legacy whole-catalog replacement RPC (it deletes every product row).
-- Product records are not deleted by this statement; new product writes use upsert_lamsa_product.
drop function if exists public.replace_lamsa_products(jsonb);

-- Keep compatibility with the earlier products table while adding normalized columns.
create table if not exists public.products (
  id text primary key,
  item_number text not null,
  name text not null,
  category text,
  price numeric(12,2) not null default 0 check (price >= 0),
  color text,
  description text,
  image text,
  data jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.products add column if not exists image_main_url text;
alter table public.products add column if not exists image_secondary_url text;
alter table public.products add column if not exists image_mime_type text not null default 'image/jpeg';
alter table public.products add column if not exists document_url text not null default '';
alter table public.products add column if not exists origin_country text;
alter table public.products add column if not exists stock_qty integer not null default 0;
alter table public.products add column if not exists reserved_qty integer not null default 0;
alter table public.products add column if not exists status text not null default 'available';
alter table public.products add column if not exists updated_at timestamptz not null default now();
alter table public.products add column if not exists deleted_at timestamptz;

-- Preserve existing product details in the former JSON payload and map them into columns.
update public.products
set item_number = coalesce(nullif(item_number, ''), nullif(data->>'num', ''), 'LEGACY-' || id),
    name = coalesce(nullif(name, ''), nullif(data->>'name', ''), 'منتج قديم'),
    category = coalesce(nullif(category, ''), nullif(data->>'category', ''), 'أخرى'),
    price = coalesce(price, nullif(data->>'price', '')::numeric, 0),
    color = coalesce(nullif(color, ''), nullif(data->>'color', '')),
    description = coalesce(nullif(description, ''), nullif(data->>'desc', '')),
    image_main_url = coalesce(nullif(image_main_url, ''), nullif(data->>'mainImage', ''), nullif(image, '')),
    image_secondary_url = coalesce(nullif(image_secondary_url, ''), nullif(data->>'zoomImage', '')),
    image_mime_type = coalesce(nullif(image_mime_type, ''), nullif(data->>'mainImageType', ''), 'image/jpeg'),
    status = case when data->>'status' = 'unavailable' then 'unavailable' else status end,
    stock_qty = case when coalesce(data->>'stockQty', '') ~ '^[0-9]+$' then (data->>'stockQty')::integer else stock_qty end,
    updated_at = coalesce(updated_at, created_at, now());

alter table public.products drop constraint if exists products_status_check;
alter table public.products add constraint products_status_check check (status in ('available','unavailable'));
alter table public.products drop constraint if exists products_stock_qty_check;
alter table public.products add constraint products_stock_qty_check check (stock_qty >= 0);
alter table public.products drop constraint if exists products_reserved_qty_check;
alter table public.products add constraint products_reserved_qty_check check (reserved_qty >= 0 and reserved_qty <= stock_qty);
create index if not exists products_status_idx on public.products(status);
create index if not exists products_category_idx on public.products(category);
create index if not exists products_sort_order_idx on public.products(sort_order);
create index if not exists products_created_at_idx on public.products(created_at desc);
create index if not exists products_item_number_lower_idx on public.products(lower(item_number));

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  description text not null default '',
  image_url text not null default '',
  cover_image_url text not null default '',
  parent_id uuid references public.categories(id) on delete set null,
  is_active boolean not null default true,
  is_published boolean not null default true,
  is_featured boolean not null default false,
  display_mode text not null default 'grid' check (display_mode in ('grid','list','cards')),
  products_per_page integer not null default 24 check (products_per_page between 6 and 100),
  sort_mode text not null default 'manual' check (sort_mode in ('manual','price_asc','price_desc','newest','best_selling')),
  show_out_of_stock boolean not null default false
);
insert into public.categories(name, slug, sort_order) values
  ('صيفي','summer',1),
  ('شتوي','winter',2),
  ('مقلم','striped',3),
  ('خلية النحل','honeycomb',4),
  ('فاخر','luxury',5),
  ('أخرى','other',6)
on conflict (name) do nothing;
-- Keep any non-standard legacy product categories visible after migration.
insert into public.categories(name, slug, sort_order)
select distinct trim(p.category), 'legacy-' || md5(trim(p.category)), 99
from public.products p
where nullif(trim(p.category), '') is not null
on conflict (name) do nothing;

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  phone text not null,
  governorate text not null,
  district text not null,
  detailed_address text not null,
  created_at timestamptz not null default now()
);
create index if not exists customers_phone_idx on public.customers(phone);

create sequence if not exists public.lamsa_order_number_seq start with 1001 increment by 1 minvalue 1001;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number bigint not null unique default nextval('public.lamsa_order_number_seq'),
  idempotency_key uuid unique,
  customer_id uuid not null references public.customers(id) on delete restrict,
  status text not null default 'طلبات جديدة',
  subtotal numeric(12,2) not null check (subtotal >= 0),
  delivery_fee numeric(12,2) not null check (delivery_fee >= 0),
  total numeric(12,2) not null check (total >= 0),
  item_count integer not null check (item_count > 0),
  stock_deducted_at timestamptz,
  stock_reserved_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  internal_notes text not null default '',
  constraint orders_status_check check (status in ('طلبات جديدة','قيد مراجعة الطلب','تم التأكيد','قيد التوصيل','تم التسليم','ملغي'))
);
create index if not exists orders_status_created_idx on public.orders(status, created_at desc);
create index if not exists orders_created_at_idx on public.orders(created_at desc);
create index if not exists orders_customer_id_idx on public.orders(customer_id);
alter table public.orders add column if not exists stock_reserved_at timestamptz;

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  item_number text not null,
  product_name text not null,
  color text not null default '',
  image_url text not null default '',
  unit_price numeric(12,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  line_total numeric(12,2) not null check (line_total >= 0),
  created_at timestamptz not null default now()
);
create index if not exists order_items_order_id_idx on public.order_items(order_id);
create index if not exists order_items_product_id_idx on public.order_items(product_id);

create table if not exists public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  order_number bigint not null,
  previous_status text,
  new_status text not null,
  changed_at timestamptz not null default now(),
  actor_email text not null,
  details text not null default ''
);
create index if not exists order_status_history_order_idx on public.order_status_history(order_id, changed_at desc);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete restrict,
  order_id uuid references public.orders(id) on delete restrict,
  order_number bigint,
  quantity_change integer not null check (quantity_change <> 0),
  movement_type text not null check (movement_type in ('delivery_deduction','owner_adjustment')),
  note text not null default '',
  created_at timestamptz not null default now(),
  actor_email text not null
);
create unique index if not exists inventory_delivery_deduction_once_idx
  on public.inventory_movements(order_id, product_id, movement_type)
  where movement_type = 'delivery_deduction';
create index if not exists inventory_movements_product_idx on public.inventory_movements(product_id, created_at desc);

create table if not exists public.thank_you_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  status text not null default 'prepared' check (status in ('prepared','owner_confirmed_sent')),
  prepared_at timestamptz not null default now(),
  opened_at timestamptz,
  owner_confirmed_sent_at timestamptz,
  confirmed_by text,
  message_text text not null
);

create table if not exists public.owner_permissions (
  owner_email text primary key,
  role text not null default 'owner' check (role = 'owner'),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_sessions (
  jti text primary key,
  owner_email text not null references public.owner_permissions(owner_email) on update cascade on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists admin_sessions_expiry_idx on public.admin_sessions(expires_at);
create unique index if not exists owner_permissions_single_active_idx on public.owner_permissions(role) where enabled=true;

-- Persistent login throttling. Store only an HMAC of the client address, never the raw IP.
create table if not exists public.admin_login_attempts (
  key_hash text primary key,
  window_started_at timestamptz not null default now(),
  attempts integer not null default 0
);

-- Remove direct client access. Netlify server functions use the service role key.
do $$
declare t text;
begin
  foreach t in array array['products','categories','customers','orders','order_items','order_status_history','inventory_movements','thank_you_messages','owner_permissions','admin_sessions','admin_login_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
  execute 'revoke all on all sequences in schema public from anon, authenticated';
  execute 'grant usage, select, update on all sequences in schema public to service_role';
end $$;

create or replace function public.lamsa_allow_admin_attempt(p_key_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare current_attempts integer;
begin
  if auth.role() <> 'service_role' or p_key_hash is null or length(p_key_hash) <> 64 then
    return false;
  end if;
  insert into public.admin_login_attempts(key_hash, window_started_at, attempts)
  values (p_key_hash, now(), 1)
  on conflict (key_hash) do update
  set attempts = case
        when public.admin_login_attempts.window_started_at < now() - interval '15 minutes' then 1
        else public.admin_login_attempts.attempts + 1
      end,
      window_started_at = case
        when public.admin_login_attempts.window_started_at < now() - interval '15 minutes' then now()
        else public.admin_login_attempts.window_started_at
      end
  returning attempts into current_attempts;
  return current_attempts <= 10;
end;
$$;
revoke all on function public.lamsa_allow_admin_attempt(text) from public, anon, authenticated;
grant execute on function public.lamsa_allow_admin_attempt(text) to service_role;

drop function if exists public.create_lamsa_order(uuid,jsonb,jsonb);
create or replace function public.create_lamsa_order(
  p_idempotency_key uuid,
  p_customer jsonb,
  p_items jsonb,
  p_coupon_code text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.orders%rowtype;
  v_customer_id uuid;
  v_order_id uuid;
  v_order_number bigint;
  v_governorate text;
  v_delivery_fee numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_item_count integer := 0;
  v_item jsonb;
  v_product public.products%rowtype;
  v_qty integer;
  v_items_json jsonb;
  v_customer public.customers%rowtype;
  v_coupon_id uuid; v_coupon_type text; v_coupon_value numeric(12,2); v_coupon_min numeric(12,2);
  v_coupon_max integer; v_coupon_used integer; v_coupon_start timestamptz; v_coupon_expiry timestamptz;
  v_discount numeric(12,2) := 0;
begin
  if auth.role() <> 'service_role' then raise exception 'not_allowed'; end if;
  if p_idempotency_key is null then raise exception 'missing_idempotency_key'; end if;
  -- Serialize retries with the same browser-generated key so a network retry reuses one order.
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));
  if coalesce(jsonb_typeof(p_customer),'null') <> 'object' then raise exception 'invalid_customer'; end if;
  if coalesce(jsonb_typeof(p_items),'null') <> 'array' then raise exception 'invalid_items'; end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 30 then
    raise exception 'invalid_items';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) as item(value)
    group by item.value->>'product_id' having count(*) > 1
  ) then raise exception 'duplicate_product'; end if;

  select * into v_existing from public.orders where idempotency_key = p_idempotency_key;
  if found then
    select * into v_customer from public.customers where id=v_existing.customer_id;
    select jsonb_agg(jsonb_build_object(
      'product_id', oi.product_id, 'item_number', oi.item_number, 'name', oi.product_name,
      'color', oi.color, 'image_url', oi.image_url, 'quantity', oi.quantity, 'unit_price', oi.unit_price
    ) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id = v_existing.id;
    return jsonb_build_object('id',v_existing.id,'order_number',v_existing.order_number,'status',v_existing.status,
      'subtotal',v_existing.subtotal,'discount_amount',v_existing.discount_amount,'promotion_discount_amount',coalesce(v_existing.promotion_discount_amount,0),'coupon_discount_amount',coalesce(v_existing.coupon_discount_amount,0),'coupon_code',coalesce(v_existing.coupon_code_used,''),'delivery_fee',v_existing.delivery_fee,'total',v_existing.total,
      'item_count',v_existing.item_count,'customer',jsonb_build_object('full_name',v_customer.full_name,'phone',v_customer.phone,
      'governorate',v_customer.governorate,'district',v_customer.district,'detailed_address',v_customer.detailed_address),
      'items',coalesce(v_items_json,'[]'::jsonb));
  end if;

  v_governorate := nullif(trim(p_customer->>'governorate'),'');
  if coalesce(length(trim(p_customer->>'full_name')),0) < 2
     or length(regexp_replace(coalesce(trim(p_customer->>'phone'),''),'[^0-9]','','g')) < 7
     or coalesce(length(trim(p_customer->>'district')),0) < 2
     or coalesce(length(trim(p_customer->>'detailed_address')),0) < 4
     or v_governorate is null then
    raise exception 'invalid_customer';
  end if;
  if v_governorate not in ('أمانة العاصمة','محافظة صنعاء','ذمار','عدن','إب','الحديدة','مأرب','حضرموت','أخرى') then
    raise exception 'invalid_governorate';
  end if;
  v_delivery_fee := public.lamsa_delivery_fee(v_governorate, trim(p_customer->>'district'));

  for v_item in select value from jsonb_array_elements(p_items) loop
    begin v_qty := (v_item->>'quantity')::integer; exception when others then raise exception 'invalid_quantity'; end;
    if v_qty is null or v_qty < 1 or v_qty > 100 then raise exception 'invalid_quantity'; end if;
    select * into v_product from public.products
      where id = v_item->>'product_id' and deleted_at is null
      for update;
    if not found then raise exception 'product_not_found:%', v_item->>'product_id'; end if;
    if v_product.status <> 'available' or (v_product.stock_qty - coalesce(v_product.reserved_qty,0)) < v_qty then
      raise exception 'product_unavailable:%', v_product.item_number;
    end if;
    v_subtotal := v_subtotal + (v_product.price * v_qty);
    v_item_count := v_item_count + v_qty;
  end loop;

  if nullif(trim(p_coupon_code),'') is not null then
    select id,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at
      into v_coupon_id,v_coupon_type,v_coupon_value,v_coupon_min,v_coupon_max,v_coupon_used,v_coupon_start,v_coupon_expiry
      from public.discount_coupons where upper(code)=upper(trim(p_coupon_code)) and active=true for update;
    if not found then raise exception 'invalid_coupon'; end if;
    if (v_coupon_start is not null and v_coupon_start > now()) or (v_coupon_expiry is not null and v_coupon_expiry < now()) then raise exception 'coupon_expired'; end if;
    if v_coupon_max is not null and v_coupon_used >= v_coupon_max then raise exception 'coupon_limit_reached'; end if;
    if v_subtotal < v_coupon_min then raise exception 'coupon_minimum_not_met'; end if;
    v_discount := case when v_coupon_type='percentage' then round(v_subtotal*v_coupon_value/100,2) else least(v_subtotal,v_coupon_value) end;
  end if;

  -- Reuse and serialize the customer file when the same phone number places another order.
  perform pg_advisory_xact_lock(hashtextextended(regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g'), 1));
  select id into v_customer_id from public.customers
    where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g')
    order by created_at asc limit 1 for update;
  if v_customer_id is null then
    insert into public.customers(full_name,phone,governorate,district,detailed_address,email,alternate_phone)
    values (trim(p_customer->>'full_name'),trim(p_customer->>'phone'),v_governorate,
      trim(p_customer->>'district'),trim(p_customer->>'detailed_address'),coalesce(trim(p_customer->>'email'),''),coalesce(trim(p_customer->>'alternate_phone'),''))
    returning id into v_customer_id;
  else
    update public.customers set full_name=trim(p_customer->>'full_name'),phone=trim(p_customer->>'phone'),
      governorate=v_governorate,district=trim(p_customer->>'district'),detailed_address=trim(p_customer->>'detailed_address'),
      email=coalesce(nullif(trim(p_customer->>'email'),''),email),alternate_phone=coalesce(nullif(trim(p_customer->>'alternate_phone'),''),alternate_phone),updated_at=now()
    where id=v_customer_id;
  end if;

  v_order_number := nextval('public.lamsa_order_number_seq');
  insert into public.orders(order_number,idempotency_key,customer_id,status,subtotal,discount_amount,coupon_id,delivery_fee,total,item_count,customer_note)
  values(v_order_number,p_idempotency_key,v_customer_id,'طلبات جديدة',v_subtotal,v_discount,v_coupon_id,v_delivery_fee,v_subtotal-v_discount+v_delivery_fee,v_item_count,coalesce(trim(p_customer->>'order_note'),''))
  returning id into v_order_id;

  if v_coupon_id is not null then update public.discount_coupons set used_count=used_count+1 where id=v_coupon_id; end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'quantity')::integer;
    select * into v_product from public.products where id = v_item->>'product_id' and deleted_at is null;
    insert into public.order_items(order_id,product_id,item_number,product_name,color,image_url,unit_price,purchase_price,quantity,line_total)
    values(v_order_id,v_product.id,v_product.item_number,v_product.name,coalesce(v_product.color,''),
           coalesce(v_product.image_main_url,v_product.image,''),v_product.price,v_product.purchase_price,v_qty,v_product.price*v_qty);
  end loop;

  insert into public.order_status_history(order_id,order_number,previous_status,new_status,actor_email,details)
  values(v_order_id,v_order_number,null,'طلبات جديدة','customer','تم إنشاء الطلب من واجهة المتجر');

  select jsonb_agg(jsonb_build_object(
    'product_id',oi.product_id,'item_number',oi.item_number,'name',oi.product_name,
    'color',oi.color,'image_url',oi.image_url,'quantity',oi.quantity,'unit_price',oi.unit_price
  ) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id=v_order_id;
  return jsonb_build_object('id',v_order_id,'order_number',v_order_number,'status','طلبات جديدة',
    'subtotal',v_subtotal,'discount_amount',v_discount,'delivery_fee',v_delivery_fee,'total',v_subtotal-v_discount+v_delivery_fee,
    'item_count',v_item_count,'customer',p_customer,'items',coalesce(v_items_json,'[]'::jsonb));
end;
$$;
revoke all on function public.create_lamsa_order(uuid,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function public.create_lamsa_order(uuid,jsonb,jsonb,text) to service_role;

create or replace function public.set_lamsa_order_status(
  p_order_id uuid,
  p_new_status text,
  p_actor_email text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_item record;
  v_previous text;
  v_remaining integer;
begin
  if auth.role() <> 'service_role' then raise exception 'not_allowed'; end if;
  if p_new_status not in ('طلبات جديدة','قيد مراجعة الطلب','تم التأكيد','قيد التوصيل','تم التسليم','ملغي') then raise exception 'invalid_status'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  v_previous := v_order.status;
  if v_previous = 'تم التسليم' and p_new_status <> 'تم التسليم' then raise exception 'delivered_order_locked'; end if;
  if v_previous = 'ملغي' and p_new_status not in ('ملغي','تم التأكيد') then raise exception 'cancelled_order_locked'; end if;
  if v_previous = p_new_status then
    return jsonb_build_object('ok',true,'order_id',v_order.id,'order_number',v_order.order_number,'status',v_order.status,
      'stock_reserved',v_order.stock_reserved_at is not null,'stock_deducted',v_order.stock_deducted_at is not null,'unchanged',true);
  end if;

  -- Reserve only when an administrator confirms the order. Lock each product row to serialize competing confirmations.
  if p_new_status = 'تم التأكيد' and v_order.stock_reserved_at is null and v_order.stock_deducted_at is null then
    for v_item in select product_id,sum(quantity)::integer qty from public.order_items where order_id=v_order.id group by product_id order by product_id loop
      update public.products set reserved_qty=reserved_qty+v_item.qty,updated_at=now()
       where id=v_item.product_id and status='available' and stock_qty-reserved_qty>=v_item.qty
       returning stock_qty-reserved_qty into v_remaining;
      if not found then raise exception 'insufficient_stock_for_confirmation:%',v_item.product_id; end if;
    end loop;
    update public.orders set stock_reserved_at=now() where id=v_order.id;
  end if;

  -- Delivery consumes the reservation and physical stock in one transaction.
  if p_new_status = 'تم التسليم' and v_order.stock_deducted_at is null then
    for v_item in select product_id,sum(quantity)::integer qty from public.order_items where order_id=v_order.id group by product_id order by product_id loop
      if v_order.stock_reserved_at is not null then
        update public.products set reserved_qty=reserved_qty-v_item.qty,stock_qty=stock_qty-v_item.qty,updated_at=now()
         where id=v_item.product_id and reserved_qty>=v_item.qty and stock_qty>=v_item.qty returning stock_qty into v_remaining;
      else
        -- Legacy orders created before reservation support retain the former delivery-time stock check.
        update public.products set stock_qty=stock_qty-v_item.qty,updated_at=now()
         where id=v_item.product_id and stock_qty-reserved_qty>=v_item.qty returning stock_qty into v_remaining;
      end if;
      if not found then raise exception 'insufficient_stock_for_delivery:%',v_item.product_id; end if;
      insert into public.inventory_movements(product_id,order_id,order_number,quantity_change,movement_type,note,actor_email)
      values(v_item.product_id,v_order.id,v_order.order_number,-v_item.qty,'delivery_deduction','خصم المخزون عند تسليم الطلب',coalesce(nullif(p_actor_email,''),'owner'));
    end loop;
    update public.orders set stock_deducted_at=now(),delivered_at=now(),stock_reserved_at=null where id=v_order.id;
  end if;

  -- Cancelling a confirmed, not-yet-delivered order releases its reservation without deleting history.
  if p_new_status = 'ملغي' and v_order.stock_reserved_at is not null and v_order.stock_deducted_at is null then
    for v_item in select product_id,sum(quantity)::integer qty from public.order_items where order_id=v_order.id group by product_id order by product_id loop
      update public.products set reserved_qty=reserved_qty-v_item.qty,updated_at=now() where id=v_item.product_id and reserved_qty>=v_item.qty;
      if not found then raise exception 'reservation_integrity_error:%',v_item.product_id; end if;
    end loop;
    update public.orders set stock_reserved_at=null where id=v_order.id;
  end if;

  update public.orders set status=p_new_status,updated_at=now() where id=v_order.id;
  insert into public.order_status_history(order_id,order_number,previous_status,new_status,actor_email,details)
  values(v_order.id,v_order.order_number,v_previous,p_new_status,coalesce(nullif(p_actor_email,''),'owner'),
    case when p_new_status='تم التأكيد' then 'تم حجز المخزون بعد تأكيد الإدارة' when p_new_status='ملغي' then 'إلغاء الطلب وتحرير الكمية المحجوزة إن وجدت' when p_new_status='تم التسليم' then 'تم التسليم وخصم المخزون ذريًا' else 'تحديث حالة الطلب من لوحة الإدارة' end);
  return jsonb_build_object('ok',true,'order_id',v_order.id,'order_number',v_order.order_number,'previous_status',v_previous,'status',p_new_status,
    'stock_reserved',exists(select 1 from public.orders where id=v_order.id and stock_reserved_at is not null),
    'stock_deducted',exists(select 1 from public.orders where id=v_order.id and stock_deducted_at is not null));
end; $$;
revoke all on function public.set_lamsa_order_status(uuid,text,text) from public, anon, authenticated;
grant execute on function public.set_lamsa_order_status(uuid,text,text) to service_role;

create or replace function public.rename_lamsa_category(p_old_name text,p_new_name text)
returns void language plpgsql security definer set search_path=public as $$
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if length(trim(p_new_name))<2 then raise exception 'invalid_category_name'; end if;
  update public.products set category=trim(p_new_name),updated_at=now() where category=p_old_name;
  update public.categories set name=trim(p_new_name),updated_at=now() where name=p_old_name;
  if not found then raise exception 'category_not_found'; end if;
end; $$;
revoke all on function public.rename_lamsa_category(text,text) from public,anon,authenticated;
grant execute on function public.rename_lamsa_category(text,text) to service_role;

create or replace function public.delete_lamsa_category(p_name text)
returns void language plpgsql security definer set search_path=public as $$
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if exists(select 1 from public.products where category=p_name and deleted_at is null) then raise exception 'category_has_products'; end if;
  delete from public.categories where name=p_name;
end; $$;
revoke all on function public.delete_lamsa_category(text) from public,anon,authenticated;
grant execute on function public.delete_lamsa_category(text) to service_role;

create or replace function public.lamsa_admin_dashboard()
returns jsonb language sql security definer set search_path=public as $$
  select jsonb_build_object(
    'orders',jsonb_build_object(
      'new', (select count(*) from public.orders where status='طلبات جديدة'),
      'review', (select count(*) from public.orders where status='قيد مراجعة الطلب'),
      'confirmed', (select count(*) from public.orders where status='تم التأكيد'),
      'delivery', (select count(*) from public.orders where status='قيد التوصيل'),
      'delivered', (select count(*) from public.orders where status='تم التسليم')
    ),
    'products',jsonb_build_object(
      'total',(select count(*) from public.products where deleted_at is null),
      'unavailable',(select count(*) from public.products where deleted_at is null and (status='unavailable' or stock_qty=0))
    )
  ) where auth.role()='service_role';
$$;
revoke all on function public.lamsa_admin_dashboard() from public,anon,authenticated;
grant execute on function public.lamsa_admin_dashboard() to service_role;

-- Cleanup expired sessions and old throttling keys can be scheduled manually later.

create or replace function public.upsert_lamsa_product(p_product jsonb,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_id text;
  v_old_qty integer := 0;
  v_new_qty integer;
  v_row public.products%rowtype;
  v_exists boolean := false;
  v_delta integer;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if length(trim(coalesce(p_product->>'item_number',''))) < 1 then raise exception 'invalid_item_number'; end if;
  perform pg_advisory_xact_lock(hashtextextended(lower(trim(p_product->>'item_number')), 1));
  v_id := coalesce(nullif(p_product->>'id',''),gen_random_uuid()::text);
  v_new_qty := (p_product->>'stock_qty')::integer;
  if v_new_qty is null or v_new_qty<0 then raise exception 'invalid_stock_qty'; end if;
  if exists(select 1 from public.products where lower(item_number)=lower(p_product->>'item_number') and id<>v_id and deleted_at is null) then
    raise exception 'duplicate_item_number';
  end if;
  select stock_qty into v_old_qty from public.products where id=v_id for update;
  v_exists := found;
  if not v_exists then v_old_qty := 0; end if;
  insert into public.products(id,item_number,name,category,price,color,description,image,image_main_url,image_secondary_url,image_mime_type,origin_country,stock_qty,status,data,updated_at,deleted_at)
  values(v_id,p_product->>'item_number',p_product->>'name',p_product->>'category',(p_product->>'price')::numeric,
    nullif(p_product->>'color',''),nullif(p_product->>'description',''),p_product->>'image_main_url',p_product->>'image_main_url',
    nullif(p_product->>'image_secondary_url',''),'image/jpeg',nullif(p_product->>'origin_country',''),v_new_qty,
    case when v_new_qty=0 then 'unavailable' else coalesce(nullif(p_product->>'status',''),'available') end,
    '{}'::jsonb,now(),null)
  on conflict(id) do update set item_number=excluded.item_number,name=excluded.name,category=excluded.category,price=excluded.price,
    color=excluded.color,description=excluded.description,image=excluded.image,image_main_url=excluded.image_main_url,
    image_secondary_url=excluded.image_secondary_url,image_mime_type=excluded.image_mime_type,origin_country=excluded.origin_country,
    stock_qty=excluded.stock_qty,status=excluded.status,updated_at=now(),deleted_at=null
  returning * into v_row;
  v_delta := v_new_qty-v_old_qty;
  if v_delta<>0 then
    insert into public.inventory_movements(product_id,quantity_change,movement_type,note,actor_email)
    values(v_id,v_delta,'owner_adjustment',case when v_exists then 'تعديل كمية المخزون من لوحة المالك' else 'إدخال الرصيد الافتتاحي من لوحة المالك' end,coalesce(nullif(p_actor_email,''),'owner'));
  end if;
  return jsonb_build_object('id',v_row.id,'item_number',v_row.item_number,'name',v_row.name,'category',v_row.category,
    'price',v_row.price,'color',v_row.color,'description',v_row.description,'image_main_url',v_row.image_main_url,
    'image_secondary_url',v_row.image_secondary_url,'origin_country',v_row.origin_country,'stock_qty',v_row.stock_qty,
    'status',v_row.status,'created_at',v_row.created_at,'updated_at',v_row.updated_at);
end; $$;
revoke all on function public.upsert_lamsa_product(jsonb,text) from public,anon,authenticated;
grant execute on function public.upsert_lamsa_product(jsonb,text) to service_role;

-- Protect item numbers against concurrent duplicate creation when legacy data is clean.
do $$ begin
  if not exists (select 1 from public.products where deleted_at is null group by lower(item_number) having count(*) > 1) then
    execute 'create unique index if not exists products_item_number_unique_idx on public.products(lower(item_number)) where deleted_at is null';
  end if;
end $$;

-- Lamsa private finance, coupons, stock thresholds and payment receipts (safe additive migration).
alter table public.products add column if not exists purchase_price numeric(12,2) not null default 0 check (purchase_price >= 0);
alter table public.order_items add column if not exists purchase_price numeric(12,2) not null default 0 check (purchase_price >= 0);
alter table public.orders add column if not exists discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0);
alter table public.orders add column if not exists coupon_id uuid;
alter table public.products add column if not exists low_stock_threshold integer not null default 5 check (low_stock_threshold >= 0);

create table if not exists public.discount_coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  discount_type text not null check (discount_type in ('percentage','fixed')),
  discount_value numeric(12,2) not null check (discount_value > 0),
  min_order_amount numeric(12,2) not null default 0 check (min_order_amount >= 0),
  max_uses integer check (max_uses is null or max_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  starts_at timestamptz,
  expires_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint coupon_percentage_check check (discount_type <> 'percentage' or discount_value <= 100)
);
create table if not exists public.payment_receipts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  payment_method text not null default 'نقدًا',
  reference_note text not null default '',
  received_at timestamptz not null default now(),
  received_by text not null
);
create index if not exists payment_receipts_order_idx on public.payment_receipts(order_id,received_at desc);
create index if not exists discount_coupons_active_idx on public.discount_coupons(active,expires_at);

alter table public.discount_coupons enable row level security;
alter table public.payment_receipts enable row level security;
revoke all on table public.discount_coupons, public.payment_receipts from anon, authenticated;
grant all on table public.discount_coupons, public.payment_receipts to service_role;

-- Snapshot purchase cost at order creation, so later product cost edits do not rewrite historical profit.
create or replace function public.update_lamsa_order_discount(p_order_id uuid,p_discount numeric,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_order public.orders%rowtype; v_paid numeric(12,2); v_total numeric(12,2);
begin
 if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
 if p_discount is null or p_discount<0 then raise exception 'invalid_discount'; end if;
 select * into v_order from public.orders where id=p_order_id for update;
 if not found then raise exception 'order_not_found'; end if;
 if v_order.status='تم التسليم' then raise exception 'delivered_order_locked'; end if;
 if p_discount>v_order.subtotal then raise exception 'discount_exceeds_subtotal'; end if;
 select coalesce(sum(amount),0) into v_paid from public.payment_receipts where order_id=p_order_id;
 v_total:=v_order.subtotal-p_discount+v_order.delivery_fee;
 if v_total<v_paid then raise exception 'discount_below_paid_amount'; end if;
 update public.orders set discount_amount=p_discount,total=v_total,updated_at=now() where id=p_order_id returning * into v_order;
 insert into public.admin_audit_logs(actor_email,action,entity_type,entity_id,details)
 values(coalesce(nullif(p_actor_email,''),'owner'),'update_discount','order',p_order_id::text,jsonb_build_object('discount_amount',p_discount,'total',v_total));
 return jsonb_build_object('id',v_order.id,'order_number',v_order.order_number,'subtotal',v_order.subtotal,'discount_amount',v_order.discount_amount,'delivery_fee',v_order.delivery_fee,'total',v_order.total,'status',v_order.status);
end; $$;
revoke all on function public.update_lamsa_order_discount(uuid,numeric,text) from public,anon,authenticated;
grant execute on function public.update_lamsa_order_discount(uuid,numeric,text) to service_role;

create or replace function public.lamsa_admin_finance()
returns jsonb language sql security definer set search_path=public as $$
  select case when auth.role()='service_role' then jsonb_build_object(
    'delivered_revenue',coalesce((select sum(greatest(subtotal-coalesce(discount_amount,0),0)) from public.orders where status='تم التسليم'),0),
    'delivered_delivery_fees',coalesce((select sum(delivery_fee) from public.orders where status='تم التسليم'),0),
    'delivered_discounts',coalesce((select sum(discount_amount) from public.orders where status='تم التسليم'),0),
    'delivered_cost',coalesce((select sum(oi.purchase_price * oi.quantity) from public.order_items oi join public.orders o on o.id=oi.order_id where o.status='تم التسليم'),0),
    'gross_profit',coalesce((select sum(oi.line_total - oi.purchase_price * oi.quantity) from public.order_items oi join public.orders o on o.id=oi.order_id where o.status='تم التسليم'),0) - coalesce((select sum(greatest(coalesce(discount_amount,0)-coalesce(promotion_discount_amount,0),0)) from public.orders where status='تم التسليم'),0),
    'receipt_total',coalesce((select sum(amount) from public.payment_receipts),0),
    'outstanding_total',coalesce((select sum(greatest(o.total-coalesce(p.paid,0),0)) from public.orders o left join (select order_id,sum(amount) as paid from public.payment_receipts group by order_id) p on p.order_id=o.id),0),
    'low_stock',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'item_number',item_number,'stock_qty',stock_qty,'threshold',low_stock_threshold)) from public.products where deleted_at is null and stock_qty <= low_stock_threshold),'[]'::jsonb)
  ) else '{}'::jsonb end;
$$;
revoke all on function public.lamsa_admin_finance() from public,anon,authenticated;
grant execute on function public.lamsa_admin_finance() to service_role;

-- Extend product upsert with a private purchase cost and threshold.
create or replace function public.upsert_lamsa_product(p_product jsonb,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_id text; v_old_qty integer := 0; v_new_qty integer; v_row public.products%rowtype; v_exists boolean := false; v_delta integer;
  v_purchase numeric(12,2); v_threshold integer;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if length(trim(coalesce(p_product->>'item_number',''))) < 1 then raise exception 'invalid_item_number'; end if;
  perform pg_advisory_xact_lock(hashtextextended(lower(trim(p_product->>'item_number')), 1));
  v_id := coalesce(nullif(p_product->>'id',''),gen_random_uuid()::text);
  v_new_qty := (p_product->>'stock_qty')::integer;
  v_purchase := coalesce(nullif(p_product->>'purchase_price','')::numeric,0);
  v_threshold := coalesce(nullif(p_product->>'low_stock_threshold','')::integer,5);
  if v_new_qty is null or v_new_qty<0 or v_purchase<0 or v_threshold<0 then raise exception 'invalid_stock_qty'; end if;
  if exists(select 1 from public.products where lower(item_number)=lower(p_product->>'item_number') and id<>v_id and deleted_at is null) then raise exception 'duplicate_item_number'; end if;
  select stock_qty into v_old_qty from public.products where id=v_id for update; v_exists := found;
  if not v_exists then v_old_qty := 0; end if;
  insert into public.products(id,item_number,name,category,price,purchase_price,low_stock_threshold,color,description,image,image_main_url,image_secondary_url,image_mime_type,document_url,origin_country,stock_qty,status,data,updated_at,deleted_at)
  values(v_id,p_product->>'item_number',p_product->>'name',p_product->>'category',(p_product->>'price')::numeric,v_purchase,v_threshold,
    nullif(p_product->>'color',''),nullif(p_product->>'description',''),p_product->>'image_main_url',p_product->>'image_main_url',nullif(p_product->>'image_secondary_url',''),coalesce(nullif(p_product->>'image_mime_type',''),'image/jpeg'),coalesce(nullif(p_product->>'document_url',''),''),nullif(p_product->>'origin_country',''),v_new_qty,
    case when v_new_qty=0 then 'unavailable' else coalesce(nullif(p_product->>'status',''),'available') end,'{}'::jsonb,now(),null)
  on conflict(id) do update set item_number=excluded.item_number,name=excluded.name,category=excluded.category,price=excluded.price,purchase_price=excluded.purchase_price,low_stock_threshold=excluded.low_stock_threshold,
    color=excluded.color,description=excluded.description,image=excluded.image,image_main_url=excluded.image_main_url,image_secondary_url=excluded.image_secondary_url,image_mime_type=excluded.image_mime_type,document_url=excluded.document_url,
    origin_country=excluded.origin_country,stock_qty=excluded.stock_qty,status=excluded.status,updated_at=now(),deleted_at=null returning * into v_row;
  v_delta := v_new_qty-v_old_qty;
  if v_delta<>0 then insert into public.inventory_movements(product_id,quantity_change,movement_type,note,actor_email)
    values(v_id,v_delta,'owner_adjustment',case when v_exists then 'تعديل كمية المخزون من لوحة المالك' else 'إدخال الرصيد الافتتاحي من لوحة المالك' end,coalesce(nullif(p_actor_email,''),'owner')); end if;
  return jsonb_build_object('id',v_row.id,'item_number',v_row.item_number,'name',v_row.name,'category',v_row.category,'price',v_row.price,'purchase_price',v_row.purchase_price,'low_stock_threshold',v_row.low_stock_threshold,
    'color',v_row.color,'description',v_row.description,'image_main_url',v_row.image_main_url,'image_secondary_url',v_row.image_secondary_url,'image_mime_type',v_row.image_mime_type,'document_url',v_row.document_url,'origin_country',v_row.origin_country,'stock_qty',v_row.stock_qty,'status',v_row.status,'created_at',v_row.created_at,'updated_at',v_row.updated_at);
end; $$;
revoke all on function public.upsert_lamsa_product(jsonb,text) from public,anon,authenticated;
grant execute on function public.upsert_lamsa_product(jsonb,text) to service_role;

-- Receipts are accepted while an order is new, pending delivery, or delivered.
-- The order row lock serializes partial payments and prevents over-collection.
create or replace function public.record_lamsa_payment_receipt(
  p_order_id uuid, p_amount numeric, p_payment_method text, p_reference_note text, p_received_by text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_order public.orders%rowtype; v_paid numeric(12,2); v_receipt public.payment_receipts%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if p_amount is null or p_amount<=0 then raise exception 'invalid_receipt_amount'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select coalesce(sum(amount),0) into v_paid from public.payment_receipts where order_id=p_order_id;
  if p_amount > v_order.total-v_paid then raise exception 'receipt_exceeds_balance'; end if;
  insert into public.payment_receipts(order_id,amount,payment_method,reference_note,received_by)
  values(p_order_id,p_amount,coalesce(nullif(trim(p_payment_method),''),'نقدًا'),coalesce(p_reference_note,''),coalesce(nullif(p_received_by,''),'owner'))
  returning * into v_receipt;
  insert into public.payment_receipt_audit(receipt_id,order_id,action,old_values,new_values,actor_email)
  values(v_receipt.id,v_receipt.order_id,'created',null,jsonb_build_object('amount',v_receipt.amount,'payment_method',v_receipt.payment_method,'reference_note',v_receipt.reference_note,'received_at',v_receipt.received_at,'received_by',v_receipt.received_by),coalesce(nullif(p_received_by,''),'owner'));
  return jsonb_build_object('id',v_receipt.id,'order_id',v_receipt.order_id,'amount',v_receipt.amount,'payment_method',v_receipt.payment_method,
    'reference_note',v_receipt.reference_note,'received_at',v_receipt.received_at,'received_by',v_receipt.received_by);
end; $$;
revoke all on function public.record_lamsa_payment_receipt(uuid,numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.record_lamsa_payment_receipt(uuid,numeric,text,text,text) to service_role;


-- Controlled receipt corrections: preserve the original values in an audit trail.
alter table public.payment_receipts
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists updated_by text;

create table if not exists public.payment_receipt_audit (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.payment_receipts(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  action text not null check (action in ('created','updated')),
  old_values jsonb,
  new_values jsonb not null,
  actor_email text not null,
  changed_at timestamptz not null default now()
);
create index if not exists payment_receipt_audit_receipt_idx
  on public.payment_receipt_audit(receipt_id, changed_at desc);
alter table public.payment_receipt_audit enable row level security;
revoke all on table public.payment_receipt_audit from anon, authenticated;
grant all on table public.payment_receipt_audit to service_role;

create or replace function public.update_lamsa_payment_receipt(
  p_receipt_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_reference_note text,
  p_actor_email text
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  v_receipt public.payment_receipts%rowtype;
  v_order public.orders%rowtype;
  v_paid_others numeric(12,2);
  v_old jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'not_allowed'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'invalid_receipt_amount'; end if;

  select * into v_receipt from public.payment_receipts
    where id = p_receipt_id for update;
  if not found then raise exception 'receipt_not_found'; end if;

  select * into v_order from public.orders
    where id = v_receipt.order_id for update;
  if not found then raise exception 'order_not_found'; end if;

  select coalesce(sum(amount), 0) into v_paid_others
    from public.payment_receipts
    where order_id = v_receipt.order_id and id <> p_receipt_id;

  if p_amount > v_order.total - v_paid_others then
    raise exception 'receipt_exceeds_balance';
  end if;

  v_old := jsonb_build_object(
    'amount', v_receipt.amount,
    'payment_method', v_receipt.payment_method,
    'reference_note', v_receipt.reference_note,
    'received_at', v_receipt.received_at,
    'received_by', v_receipt.received_by
  );

  update public.payment_receipts set
    amount = p_amount,
    payment_method = coalesce(nullif(trim(p_payment_method), ''), 'نقدًا'),
    reference_note = coalesce(p_reference_note, ''),
    updated_at = now(),
    updated_by = coalesce(nullif(p_actor_email, ''), 'owner')
  where id = p_receipt_id
  returning * into v_receipt;

  insert into public.payment_receipt_audit(
    receipt_id, order_id, action, old_values, new_values, actor_email
  ) values (
    v_receipt.id, v_receipt.order_id, 'updated', v_old,
    jsonb_build_object(
      'amount', v_receipt.amount,
      'payment_method', v_receipt.payment_method,
      'reference_note', v_receipt.reference_note,
      'received_at', v_receipt.received_at,
      'received_by', v_receipt.received_by
    ),
    coalesce(nullif(p_actor_email, ''), 'owner')
  );

  return jsonb_build_object(
    'id', v_receipt.id, 'order_id', v_receipt.order_id,
    'amount', v_receipt.amount, 'payment_method', v_receipt.payment_method,
    'reference_note', v_receipt.reference_note,
    'received_at', v_receipt.received_at, 'received_by', v_receipt.received_by,
    'updated_at', v_receipt.updated_at, 'updated_by', v_receipt.updated_by
  );
end;
$$;
revoke all on function public.update_lamsa_payment_receipt(uuid,numeric,text,text,text)
  from public, anon, authenticated;
grant execute on function public.update_lamsa_payment_receipt(uuid,numeric,text,text,text)
  to service_role;


-- ZTE 3.3.0: customer profiles, expenses, delivery zones, staff permissions and audit history.
alter table public.customers add column if not exists email text not null default '';
alter table public.customers add column if not exists alternate_phone text not null default '';
alter table public.customers add column if not exists notes text not null default '';
alter table public.customers add column if not exists updated_at timestamptz not null default now();
create index if not exists customers_full_name_idx on public.customers(lower(full_name));

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  expense_date date not null default current_date,
  category text not null,
  amount numeric(12,2) not null check (amount > 0),
  description text not null default '',
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);
create index if not exists expenses_date_idx on public.expenses(expense_date desc);

create table if not exists public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  governorate text not null,
  district text not null default '',
  fee numeric(12,2) not null check (fee >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(governorate,district)
);
create index if not exists delivery_zones_lookup_idx on public.delivery_zones(governorate,district,active);
insert into public.delivery_zones(governorate,district,fee) values
 ('أمانة العاصمة','',750),('محافظة صنعاء','',1500),('ذمار','',1500),('عدن','',1500),
 ('إب','',1500),('الحديدة','',1500),('مأرب','',1500),('حضرموت','',1500),('أخرى','',1500)
on conflict(governorate,district) do nothing;

create or replace function public.lamsa_delivery_fee(p_governorate text,p_district text)
returns numeric language sql stable security definer set search_path=public as $$
  select coalesce(
    (select fee from public.delivery_zones where active=true and governorate=trim(coalesce(p_governorate,'')) and district=trim(coalesce(p_district,'')) order by updated_at desc limit 1),
    (select fee from public.delivery_zones where active=true and governorate=trim(coalesce(p_governorate,'')) and district='' order by updated_at desc limit 1),
    case when trim(coalesce(p_governorate,''))='أمانة العاصمة' then 750 else 1500 end
  );
$$;
revoke all on function public.lamsa_delivery_fee(text,text) from public,anon,authenticated;
grant execute on function public.lamsa_delivery_fee(text,text) to service_role;

-- A receipt can be deleted only through the audited RPC; keep the audit row after the receipt is removed.
alter table public.payment_receipt_audit drop constraint if exists payment_receipt_audit_action_check;
alter table public.payment_receipt_audit add constraint payment_receipt_audit_action_check check (action in ('created','updated','deleted'));
alter table public.payment_receipt_audit drop constraint if exists payment_receipt_audit_receipt_id_fkey;
create or replace function public.delete_lamsa_payment_receipt(p_receipt_id uuid,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_receipt public.payment_receipts%rowtype; v_old jsonb;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  select * into v_receipt from public.payment_receipts where id=p_receipt_id for update;
  if not found then raise exception 'receipt_not_found'; end if;
  perform 1 from public.orders where id=v_receipt.order_id for update;
  v_old:=jsonb_build_object('amount',v_receipt.amount,'payment_method',v_receipt.payment_method,'reference_note',v_receipt.reference_note,'received_at',v_receipt.received_at,'received_by',v_receipt.received_by);
  insert into public.payment_receipt_audit(receipt_id,order_id,action,old_values,new_values,actor_email)
  values(v_receipt.id,v_receipt.order_id,'deleted',v_old,jsonb_build_object('deleted',true),coalesce(nullif(p_actor_email,''),'owner'));
  delete from public.payment_receipts where id=v_receipt.id;
  return jsonb_build_object('ok',true,'receipt_id',v_receipt.id,'order_id',v_receipt.order_id);
end; $$;
revoke all on function public.delete_lamsa_payment_receipt(uuid,text) from public,anon,authenticated;
grant execute on function public.delete_lamsa_payment_receipt(uuid,text) to service_role;

create table if not exists public.admin_users (
  email text primary key,
  full_name text not null,
  role text not null check (role in ('manager','accountant','sales','warehouse')),
  permissions text[] not null default '{}',
  enabled boolean not null default true,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Staff sessions must not require a row in owner_permissions; that table intentionally holds only the owner.
alter table public.admin_sessions drop constraint if exists admin_sessions_owner_email_fkey;
create index if not exists admin_users_enabled_idx on public.admin_users(enabled,role);

create table if not exists public.admin_audit_logs (
  id bigint generated always as identity primary key,
  actor_email text not null,
  action text not null,
  entity_type text not null,
  entity_id text not null default '',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_logs_created_idx on public.admin_audit_logs(created_at desc);
create index if not exists admin_audit_logs_actor_idx on public.admin_audit_logs(actor_email,created_at desc);

alter table public.expenses enable row level security;
alter table public.delivery_zones enable row level security;
alter table public.admin_users enable row level security;
alter table public.admin_audit_logs enable row level security;
revoke all on table public.expenses,public.delivery_zones,public.admin_users,public.admin_audit_logs from anon,authenticated;
grant all on table public.expenses,public.delivery_zones,public.admin_users,public.admin_audit_logs to service_role;

create or replace function public.lamsa_finance_report(p_start_date date,p_end_date date)
returns jsonb language sql security definer set search_path=public as $$
with bounds as (
  select coalesce(p_start_date,(now() at time zone 'Asia/Aden')::date-29)::date as d1, coalesce(p_end_date,(now() at time zone 'Asia/Aden')::date)::date as d2
), delivered as (
  select (coalesce(o.delivered_at,o.created_at) at time zone 'Asia/Aden')::date as day,
    greatest(0,o.subtotal-coalesce(o.discount_amount,0)) as revenue,
    coalesce((select sum(oi.purchase_price*oi.quantity) from public.order_items oi where oi.order_id=o.id),0) as cost
  from public.orders o cross join bounds b
  where o.status='تم التسليم' and (coalesce(o.delivered_at,o.created_at) at time zone 'Asia/Aden')::date between b.d1 and b.d2
), payments as (
  select (r.received_at at time zone 'Asia/Aden')::date as day,sum(r.amount) as amount
  from public.payment_receipts r cross join bounds b
  where (r.received_at at time zone 'Asia/Aden')::date between b.d1 and b.d2
  group by (r.received_at at time zone 'Asia/Aden')::date
), costs as (
  select e.expense_date as day,sum(e.amount) as amount
  from public.expenses e cross join bounds b where e.expense_date between b.d1 and b.d2 group by e.expense_date
), activity as (
  select day,sum(revenue) as revenue,sum(cost) as cost,0::numeric as expenses,0::numeric as collected from delivered group by day
  union all select day,0,0,0,amount from payments
  union all select day,0,0,amount,0 from costs
), by_day as (
  select day,sum(revenue) as revenue,sum(cost) as cost,sum(expenses) as expenses,sum(collected) as collected from activity group by day
), daily as (
  select g.d::date as day,coalesce(a.revenue,0) as revenue,coalesce(a.cost,0) as cost,
    coalesce(a.revenue,0)-coalesce(a.cost,0) as gross_profit,coalesce(a.expenses,0) as expenses,
    coalesce(a.revenue,0)-coalesce(a.cost,0)-coalesce(a.expenses,0) as net_profit,coalesce(a.collected,0) as collected
  from bounds b cross join lateral generate_series(b.d1,b.d2,interval '1 day') g(d)
  left join by_day a on a.day=g.d::date order by day desc
), totals as (
  select coalesce((select sum(revenue) from delivered),0) as revenue,
    coalesce((select sum(cost) from delivered),0) as cost,
    coalesce((select sum(amount) from costs),0) as expenses,
    coalesce((select sum(amount) from payments),0) as collected,
    coalesce((select sum(o.total-coalesce(p.paid,0)) from public.orders o cross join bounds b
      left join lateral (select sum(r.amount) as paid from public.payment_receipts r where r.order_id=o.id) p on true
      where o.created_at::date between b.d1 and b.d2),0) as outstanding
)
select case when auth.role()='service_role' then jsonb_build_object(
  'start_date',(select d1 from bounds),'end_date',(select d2 from bounds),
  'revenue',t.revenue,'cost',t.cost,'gross_profit',t.revenue-t.cost,
  'expenses',t.expenses,'net_profit',t.revenue-t.cost-t.expenses,
  'collected',t.collected,'outstanding',t.outstanding,
  'daily',coalesce((select jsonb_agg(jsonb_build_object('period',day,'revenue',revenue,'cost',cost,'gross_profit',gross_profit,'expenses',expenses,'net_profit',net_profit,'collected',collected) order by day desc) from daily),'[]'::jsonb),
  'monthly',coalesce((select jsonb_agg(jsonb_build_object('period',period,'revenue',revenue,'cost',cost,'gross_profit',gross_profit,'expenses',expenses,'net_profit',net_profit,'collected',collected) order by period desc) from (
    select to_char(day,'YYYY-MM') period,sum(revenue) revenue,sum(cost) cost,sum(gross_profit) gross_profit,sum(expenses) expenses,sum(net_profit) net_profit,sum(collected) collected from daily group by to_char(day,'YYYY-MM')
  ) m),'[]'::jsonb),
  'yearly',coalesce((select jsonb_agg(jsonb_build_object('period',period,'revenue',revenue,'cost',cost,'gross_profit',gross_profit,'expenses',expenses,'net_profit',net_profit,'collected',collected) order by period desc) from (
    select to_char(day,'YYYY') period,sum(revenue) revenue,sum(cost) cost,sum(gross_profit) gross_profit,sum(expenses) expenses,sum(net_profit) net_profit,sum(collected) collected from daily group by to_char(day,'YYYY')
  ) y),'[]'::jsonb)
) else '{}'::jsonb end from totals t;
$$;
revoke all on function public.lamsa_finance_report(date,date) from public,anon,authenticated;
grant execute on function public.lamsa_finance_report(date,date) to service_role;

-- Lamsa product-specific promotions and manually-entered governorates (additive, non-destructive).
alter table public.orders add column if not exists promotion_discount_amount numeric(12,2) not null default 0 check (promotion_discount_amount >= 0);
alter table public.orders add column if not exists coupon_discount_amount numeric(12,2) not null default 0 check (coupon_discount_amount >= 0);
alter table public.orders add column if not exists coupon_code_used text not null default '';
alter table public.order_items add column if not exists original_unit_price numeric(12,2) not null default 0 check (original_unit_price >= 0);
alter table public.order_items add column if not exists promotion_discount numeric(12,2) not null default 0 check (promotion_discount >= 0);

create table if not exists public.promotions (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 160),
  description text not null default '',
  banner_url text not null default '',
  status text not null default 'draft' check (status in ('draft','active','paused','archived')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  show_on_store boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by text not null default '',
  check (ends_at > starts_at)
);
create index if not exists promotions_status_dates_idx on public.promotions(status, starts_at, ends_at);

create table if not exists public.promotion_items (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  original_price numeric(12,2) not null check (original_price >= 0),
  new_price numeric(12,2) not null check (new_price >= 0 and new_price < original_price),
  discount_amount numeric(12,2) not null check (discount_amount > 0),
  discount_percent numeric(9,4) not null check (discount_percent > 0 and discount_percent <= 100),
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'active' check (status in ('active','paused')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(promotion_id, product_id),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);
alter table public.promotion_items alter column discount_percent type numeric(9,4) using discount_percent::numeric(9,4);
create index if not exists promotion_items_product_idx on public.promotion_items(product_id, status);
create index if not exists promotion_items_parent_idx on public.promotion_items(promotion_id);

alter table public.order_items add column if not exists promotion_id uuid references public.promotions(id) on delete restrict;

alter table public.promotions enable row level security;
alter table public.promotion_items enable row level security;
revoke all on table public.promotions, public.promotion_items from anon, authenticated;
grant all on table public.promotions, public.promotion_items to service_role;

create or replace view public.active_product_promotions as
select pi.product_id, p.id as promotion_id, p.name as promotion_name,
       pi.original_price, pi.new_price, pi.discount_amount, pi.discount_percent, p.banner_url, p.show_on_store,
       coalesce(pi.ends_at,p.ends_at) as ends_at
from public.promotion_items pi
join public.promotions p on p.id=pi.promotion_id
join public.products current_product on current_product.id=pi.product_id and current_product.price=pi.original_price and current_product.deleted_at is null
where p.status='active' and pi.status='active'
  and now() >= coalesce(pi.starts_at,p.starts_at)
  and now() < coalesce(pi.ends_at,p.ends_at);
revoke all on public.active_product_promotions from public, anon, authenticated;
grant select on public.active_product_promotions to service_role;

create or replace function public.save_lamsa_promotion(p_promotion jsonb,p_items jsonb,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_id uuid;
  v_name text;
  v_status text;
  v_parent_start timestamptz;
  v_parent_end timestamptz;
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id text;
  v_new_price numeric(12,2);
  v_item_start timestamptz;
  v_item_end timestamptz;
  v_item_status text;
  v_count integer:=0;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_promotion)<>'object' or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>500 then raise exception 'invalid_promotion'; end if;
  v_id:=coalesce(nullif(p_promotion->>'id','')::uuid,gen_random_uuid());
  v_name:=nullif(trim(p_promotion->>'name'),'');
  v_status:=coalesce(nullif(p_promotion->>'status',''),'draft');
  v_parent_start:=(p_promotion->>'starts_at')::timestamptz;
  v_parent_end:=(p_promotion->>'ends_at')::timestamptz;
  if v_name is null or length(v_name)>160 or v_status not in ('draft','active','paused') or v_parent_start is null or v_parent_end is null or v_parent_end<=v_parent_start then raise exception 'invalid_promotion'; end if;
  insert into public.promotions(id,name,description,banner_url,status,starts_at,ends_at,show_on_store,sort_order,updated_at,created_by)
  values(v_id,v_name,left(coalesce(p_promotion->>'description',''),2000),left(coalesce(p_promotion->>'banner_url',''),1000),v_status,
    v_parent_start,v_parent_end,coalesce((p_promotion->>'show_on_store')::boolean,true),coalesce((p_promotion->>'sort_order')::integer,0),now(),coalesce(p_actor_email,''))
  on conflict(id) do update set name=excluded.name,description=excluded.description,banner_url=excluded.banner_url,status=excluded.status,
    starts_at=excluded.starts_at,ends_at=excluded.ends_at,show_on_store=excluded.show_on_store,sort_order=excluded.sort_order,updated_at=now();
  delete from public.promotion_items where promotion_id=v_id;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id:=nullif(trim(v_item->>'product_id'),'');
    if v_product_id is null then raise exception 'invalid_promotion_product'; end if;
    select * into v_product from public.products where id=v_product_id and deleted_at is null;
    if not found then raise exception 'promotion_product_not_found'; end if;
    begin v_new_price:=(v_item->>'new_price')::numeric(12,2); exception when others then raise exception 'invalid_promotion_price'; end;
    if v_new_price is null or v_new_price<>trunc(v_new_price) or v_new_price<0 or v_new_price>=v_product.price then raise exception 'invalid_promotion_price'; end if;
    v_item_start:=coalesce(nullif(v_item->>'starts_at','')::timestamptz,v_parent_start);
    v_item_end:=coalesce(nullif(v_item->>'ends_at','')::timestamptz,v_parent_end);
    v_item_status:=coalesce(nullif(v_item->>'status',''),'active');
    if v_item_end<=v_item_start or v_item_status not in ('active','paused') then raise exception 'invalid_promotion_dates'; end if;
    if v_status='active' and v_item_status='active' and exists (
      select 1 from public.promotion_items other_i join public.promotions other_p on other_p.id=other_i.promotion_id
      where other_i.product_id=v_product_id and other_i.status='active' and other_p.status='active'
        and other_p.id<>v_id
        and tstzrange(coalesce(other_i.starts_at,other_p.starts_at),coalesce(other_i.ends_at,other_p.ends_at),'[)')
            && tstzrange(v_item_start,v_item_end,'[)')
    ) then raise exception 'promotion_overlap'; end if;
    insert into public.promotion_items(promotion_id,product_id,original_price,new_price,discount_amount,discount_percent,starts_at,ends_at,status)
    values(v_id,v_product_id,v_product.price,v_new_price,v_product.price-v_new_price,
      case when v_product.price=0 then 0 else round((v_product.price-v_new_price)*100/v_product.price,4) end,
      nullif(v_item->>'starts_at','')::timestamptz,nullif(v_item->>'ends_at','')::timestamptz,v_item_status);
    v_count:=v_count+1;
  end loop;
  return jsonb_build_object('ok',true,'id',v_id,'items_count',v_count);
end; $$;
revoke all on function public.save_lamsa_promotion(jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.save_lamsa_promotion(jsonb,jsonb,text) to service_role;

create or replace function public.delete_lamsa_promotion(p_promotion_id uuid,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if not exists(select 1 from public.promotions where id=p_promotion_id) then raise exception 'promotion_not_found'; end if;
  if exists(select 1 from public.order_items where promotion_id=p_promotion_id) then
    update public.promotions set status='archived',show_on_store=false,updated_at=now() where id=p_promotion_id;
    update public.promotion_items set status='paused',updated_at=now() where promotion_id=p_promotion_id;
    return jsonb_build_object('ok',true,'archived',true);
  end if;
  delete from public.promotions where id=p_promotion_id;
  return jsonb_build_object('ok',true,'deleted',true);
end; $$;
revoke all on function public.delete_lamsa_promotion(uuid,text) from public,anon,authenticated;
grant execute on function public.delete_lamsa_promotion(uuid,text) to service_role;

-- User-selected "other" is only a form option; persist the actual typed governorate name.
create or replace function public.lamsa_delivery_fee(p_governorate text,p_district text)
returns numeric language sql stable security definer set search_path=public as $$
  select coalesce(
    (select fee from public.delivery_zones where active=true and governorate=trim(coalesce(p_governorate,'')) and district=trim(coalesce(p_district,'')) order by updated_at desc limit 1),
    (select fee from public.delivery_zones where active=true and governorate=trim(coalesce(p_governorate,'')) and district='' order by updated_at desc limit 1),
    case when trim(coalesce(p_governorate,''))='أمانة العاصمة' then 750 else 1500 end
  );
$$;
revoke all on function public.lamsa_delivery_fee(text,text) from public,anon,authenticated;
grant execute on function public.lamsa_delivery_fee(text,text) to service_role;

-- New standard fallback fees; preserve explicitly configured district fees.
insert into public.delivery_zones(governorate,district,fee) values
 ('أمانة العاصمة','',750),('محافظة صنعاء','',1500),('ذمار','',1500),('عدن','',1500),
 ('إب','',1500),('الحديدة','',1500),('مأرب','',1500),('حضرموت','',1500),('أخرى','',1500)
on conflict(governorate,district) do update set fee=excluded.fee,active=true,updated_at=now()
where public.delivery_zones.updated_at=public.delivery_zones.created_at and public.delivery_zones.fee in (750,1500);

create or replace function public.create_lamsa_order(
  p_idempotency_key uuid,
  p_customer jsonb,
  p_items jsonb,
  p_coupon_code text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.orders%rowtype;
  v_customer_id uuid;
  v_order_id uuid;
  v_order_number bigint;
  v_governorate text;
  v_delivery_fee numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_item_count integer := 0;
  v_item jsonb;
  v_product public.products%rowtype;
  v_qty integer;
  v_items_json jsonb;
  v_customer public.customers%rowtype;
  v_coupon_id uuid; v_coupon_type text; v_coupon_value numeric(12,2); v_coupon_min numeric(12,2);
  v_coupon_max integer; v_coupon_used integer; v_coupon_start timestamptz; v_coupon_expiry timestamptz;
  v_coupon_max_discount numeric(12,2); v_first_order_only boolean := false; v_allow_with_promotions boolean := false;
  v_coupon_eligible numeric(12,2) := 0; v_targeted boolean; v_excluded boolean; v_has_includes boolean;
  v_phone_order_count integer := 0;
  v_discount numeric(12,2) := 0;
  v_promo_discount numeric(12,2) := 0;
  v_coupon_discount numeric(12,2) := 0;
  v_effective_price numeric(12,2) := 0;
  v_offer record;
  v_offer_promotion_id uuid;
  v_coupon_code_used text := upper(trim(coalesce(p_coupon_code,'')));
begin
  if auth.role() <> 'service_role' then raise exception 'not_allowed'; end if;
  if p_idempotency_key is null then raise exception 'missing_idempotency_key'; end if;
  -- Serialize retries with the same browser-generated key so a network retry reuses one order.
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));
  if coalesce(jsonb_typeof(p_customer),'null') <> 'object' then raise exception 'invalid_customer'; end if;
  if coalesce(jsonb_typeof(p_items),'null') <> 'array' then raise exception 'invalid_items'; end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 30 then
    raise exception 'invalid_items';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) as item(value)
    group by item.value->>'product_id' having count(*) > 1
  ) then raise exception 'duplicate_product'; end if;

  select * into v_existing from public.orders where idempotency_key = p_idempotency_key;
  if found then
    select * into v_customer from public.customers where id=v_existing.customer_id;
    select jsonb_agg(jsonb_build_object(
      'product_id', oi.product_id, 'item_number', oi.item_number, 'name', oi.product_name,
      'color', oi.color, 'image_url', oi.image_url, 'quantity', oi.quantity, 'unit_price', oi.unit_price,
      'original_unit_price', coalesce(oi.original_unit_price,oi.unit_price), 'promotion_discount', coalesce(oi.promotion_discount,0), 'line_total', oi.line_total
    ) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id = v_existing.id;
    return jsonb_build_object('id',v_existing.id,'order_number',v_existing.order_number,'status',v_existing.status,
      'subtotal',v_existing.subtotal,'discount_amount',v_existing.discount_amount,'promotion_discount_amount',coalesce(v_existing.promotion_discount_amount,0),'coupon_discount_amount',coalesce(v_existing.coupon_discount_amount,0),'delivery_fee',v_existing.delivery_fee,'total',v_existing.total,
      'item_count',v_existing.item_count,'customer',jsonb_build_object('full_name',v_customer.full_name,'phone',v_customer.phone,
      'governorate',v_customer.governorate,'district',v_customer.district,'detailed_address',v_customer.detailed_address),
      'items',coalesce(v_items_json,'[]'::jsonb));
  end if;

  v_governorate := nullif(trim(p_customer->>'governorate'),'');
  if coalesce(length(trim(p_customer->>'full_name')),0) < 2
     or length(regexp_replace(coalesce(trim(p_customer->>'phone'),''),'[^0-9]','','g')) < 7
     or coalesce(length(trim(p_customer->>'district')),0) < 2
     or coalesce(length(trim(p_customer->>'detailed_address')),0) < 4
     or v_governorate is null then
    raise exception 'invalid_customer';
  end if;
  if v_governorate = 'أخرى' or length(v_governorate) > 100 then
    raise exception 'invalid_governorate';
  end if;
  v_delivery_fee := public.lamsa_delivery_fee(v_governorate, trim(p_customer->>'district'));

  for v_item in select value from jsonb_array_elements(p_items) loop
    begin v_qty := (v_item->>'quantity')::integer; exception when others then raise exception 'invalid_quantity'; end;
    if v_qty is null or v_qty < 1 or v_qty > 100 then raise exception 'invalid_quantity'; end if;
    select * into v_product from public.products
      where id = v_item->>'product_id' and deleted_at is null
      for update;
    if not found then raise exception 'product_not_found:%', v_item->>'product_id'; end if;
    if v_product.status <> 'available' or (v_product.stock_qty - coalesce(v_product.reserved_qty,0)) < v_qty then
      raise exception 'product_unavailable:%', v_product.item_number;
    end if;
    select * into v_offer from public.active_product_promotions where product_id = v_product.id limit 1;
    if found then v_effective_price := v_offer.new_price; v_offer_promotion_id := v_offer.promotion_id;
    else v_effective_price := v_product.price; v_offer_promotion_id := null; end if;
    if v_effective_price < 0 or v_effective_price > v_product.price then raise exception 'invalid_promotion_price'; end if;
    v_subtotal := v_subtotal + (v_product.price * v_qty);
    v_promo_discount := v_promo_discount + ((v_product.price - v_effective_price) * v_qty);
    v_item_count := v_item_count + v_qty;
  end loop;

  if nullif(trim(p_coupon_code),'') is not null then
    select id,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at,
           max_discount_amount,first_order_only,allow_with_promotions
      into v_coupon_id,v_coupon_type,v_coupon_value,v_coupon_min,v_coupon_max,v_coupon_used,v_coupon_start,v_coupon_expiry,
           v_coupon_max_discount,v_first_order_only,v_allow_with_promotions
      from public.discount_coupons where upper(code)=upper(trim(p_coupon_code)) and active=true for update;
    if not found then raise exception 'invalid_coupon'; end if;
    if (v_coupon_start is not null and v_coupon_start > now()) or (v_coupon_expiry is not null and v_coupon_expiry < now()) then raise exception 'coupon_expired'; end if;
    if v_coupon_max is not null and v_coupon_used >= v_coupon_max then raise exception 'coupon_limit_reached'; end if;
    select exists(select 1 from public.discount_coupon_targets t where t.coupon_id=v_coupon_id and t.rule='include')
      into v_has_includes;
    -- Calculate eligible line totals on the server. Exclusions always win; if include
    -- rules exist, a line must match at least one product/category include rule.
    for v_item in select value from jsonb_array_elements(p_items) loop
      select * into v_product from public.products where id=v_item->>'product_id' and deleted_at is null;
      v_qty := (v_item->>'quantity')::integer;
      select * into v_offer from public.active_product_promotions where product_id=v_product.id limit 1;
      if found then v_effective_price := v_offer.new_price; else v_effective_price := v_product.price; end if;
      v_targeted := exists(
        select 1 from public.discount_coupon_targets t
        where t.coupon_id=v_coupon_id and t.rule='include'
          and ((t.target_type='product' and t.target_id=v_product.id::text)
            or (t.target_type='category' and (
              exists(select 1 from public.product_categories pc where pc.product_id=v_product.id and pc.category_id::text=t.target_id)
              or exists(select 1 from public.categories c where c.id::text=t.target_id and lower(trim(c.name))=lower(trim(v_product.category))
            )))
      );
      v_excluded := exists(
        select 1 from public.discount_coupon_targets t
        where t.coupon_id=v_coupon_id and t.rule='exclude'
          and ((t.target_type='product' and t.target_id=v_product.id::text)
            or (t.target_type='category' and (
              exists(select 1 from public.product_categories pc where pc.product_id=v_product.id and pc.category_id::text=t.target_id)
              or exists(select 1 from public.categories c where c.id::text=t.target_id and lower(trim(c.name))=lower(trim(v_product.category))
            )))
      );
      if not v_excluded and (not v_has_includes or v_targeted)
         and (v_allow_with_promotions or v_effective_price>=v_product.price) then
        v_coupon_eligible := v_coupon_eligible + v_effective_price*v_qty;
      end if;
    end loop;
    if v_first_order_only then
      select count(*) into v_phone_order_count
      from public.orders o join public.customers c on c.id=o.customer_id
      where regexp_replace(c.phone,'[^0-9]','','g')=regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g');
      if v_phone_order_count>0 then raise exception 'coupon_first_order_only'; end if;
    end if;
    if v_coupon_eligible < v_coupon_min then raise exception 'coupon_minimum_not_met'; end if;
    v_coupon_discount := case when v_coupon_type='percentage' then round(v_coupon_eligible*v_coupon_value/100,2) else least(v_coupon_eligible,v_coupon_value) end;
    if v_coupon_max_discount is not null then v_coupon_discount := least(v_coupon_discount,v_coupon_max_discount); end if;
    v_discount := v_promo_discount + v_coupon_discount;
  end if;
  v_discount := v_promo_discount + v_coupon_discount;

  -- Reuse and serialize the customer file when the same phone number places another order.
  perform pg_advisory_xact_lock(hashtextextended(regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g'), 1));
  select id into v_customer_id from public.customers
    where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g')
    order by created_at asc limit 1 for update;
  if v_customer_id is null then
    insert into public.customers(full_name,phone,governorate,district,detailed_address,email,alternate_phone)
    values (trim(p_customer->>'full_name'),trim(p_customer->>'phone'),v_governorate,
      trim(p_customer->>'district'),trim(p_customer->>'detailed_address'),coalesce(trim(p_customer->>'email'),''),coalesce(trim(p_customer->>'alternate_phone'),''))
    returning id into v_customer_id;
  else
    update public.customers set full_name=trim(p_customer->>'full_name'),phone=trim(p_customer->>'phone'),
      governorate=v_governorate,district=trim(p_customer->>'district'),detailed_address=trim(p_customer->>'detailed_address'),
      email=coalesce(nullif(trim(p_customer->>'email'),''),email),alternate_phone=coalesce(nullif(trim(p_customer->>'alternate_phone'),''),alternate_phone),updated_at=now()
    where id=v_customer_id;
  end if;

  v_order_number := nextval('public.lamsa_order_number_seq');
  insert into public.orders(order_number,idempotency_key,customer_id,status,subtotal,discount_amount,promotion_discount_amount,coupon_discount_amount,coupon_code_used,coupon_id,delivery_fee,total,item_count)
  values(v_order_number,p_idempotency_key,v_customer_id,'طلبات جديدة',v_subtotal,v_discount,v_promo_discount,v_coupon_discount,case when v_coupon_id is null then '' else v_coupon_code_used end,v_coupon_id,v_delivery_fee,v_subtotal-v_discount+v_delivery_fee,v_item_count)
  returning id into v_order_id;

  if v_coupon_id is not null then update public.discount_coupons set used_count=used_count+1 where id=v_coupon_id; end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'quantity')::integer;
    select * into v_product from public.products where id = v_item->>'product_id' and deleted_at is null;
    select * into v_offer from public.active_product_promotions where product_id = v_product.id limit 1;
    if found then v_effective_price := v_offer.new_price; v_offer_promotion_id := v_offer.promotion_id;
    else v_effective_price := v_product.price; v_offer_promotion_id := null; end if;
    insert into public.order_items(order_id,product_id,item_number,product_name,color,image_url,unit_price,original_unit_price,promotion_discount,promotion_id,purchase_price,quantity,line_total)
    values(v_order_id,v_product.id,v_product.item_number,v_product.name,coalesce(v_product.color,''),
           coalesce(v_product.image_main_url,v_product.image,''),v_effective_price,v_product.price,
           v_product.price-v_effective_price,v_offer_promotion_id,
           v_product.purchase_price,v_qty,v_effective_price*v_qty);
  end loop;

  insert into public.order_status_history(order_id,order_number,previous_status,new_status,actor_email,details)
  values(v_order_id,v_order_number,null,'طلبات جديدة','customer','تم إنشاء الطلب من واجهة المتجر');

  select jsonb_agg(jsonb_build_object(
    'product_id',oi.product_id,'item_number',oi.item_number,'name',oi.product_name,
    'color',oi.color,'image_url',oi.image_url,'quantity',oi.quantity,'unit_price',oi.unit_price,
    'original_unit_price',coalesce(oi.original_unit_price,oi.unit_price),'promotion_discount',coalesce(oi.promotion_discount,0),'line_total',oi.line_total
  ) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id=v_order_id;
  return jsonb_build_object('id',v_order_id,'order_number',v_order_number,'status','طلبات جديدة',
    'subtotal',v_subtotal,'discount_amount',v_discount,'promotion_discount_amount',v_promo_discount,'coupon_discount_amount',v_coupon_discount,'coupon_code',case when v_coupon_id is null then '' else v_coupon_code_used end,'delivery_fee',v_delivery_fee,'total',v_subtotal-v_discount+v_delivery_fee,
    'item_count',v_item_count,'customer',p_customer,'items',coalesce(v_items_json,'[]'::jsonb));
end;
$$;
revoke all on function public.create_lamsa_order(uuid,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function public.create_lamsa_order(uuid,jsonb,jsonb,text) to service_role;

-- 2026-12-10 additive release: safe guest tracking and private owner alerts.
create table if not exists public.order_tracking_access (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists order_tracking_access_expiry_idx on public.order_tracking_access(expires_at) where revoked_at is null;
alter table public.order_tracking_access enable row level security;
revoke all on table public.order_tracking_access from public,anon,authenticated;
grant all on table public.order_tracking_access to service_role;

create table if not exists public.admin_notifications (
  id uuid primary key default gen_random_uuid(),
  notification_type text not null default 'new_order',
  title text not null,
  message text not null default '',
  order_id uuid references public.orders(id) on delete set null,
  order_number bigint,
  customer_name text not null default '',
  total numeric(12,2) not null default 0 check (total >= 0),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create unique index if not exists admin_notifications_order_once_idx on public.admin_notifications(notification_type,order_id) where order_id is not null and notification_type='new_order';
create index if not exists admin_notifications_unread_idx on public.admin_notifications(created_at desc) where read_at is null;
alter table public.admin_notifications enable row level security;
revoke all on table public.admin_notifications from public,anon,authenticated;
grant all on table public.admin_notifications to service_role;

create or replace function public.lamsa_notify_owner_new_order()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_customer_name text;
begin
  select full_name into v_customer_name from public.customers where id=new.customer_id;
  insert into public.admin_notifications(notification_type,title,message,order_id,order_number,customer_name,total)
  values('new_order','طلب جديد وصل إلى متجر لمسة','وصل طلب جديد رقم '||new.order_number||' ويحتاج إلى مراجعة.',new.id,new.order_number,coalesce(v_customer_name,''),new.total)
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.lamsa_notify_owner_new_order() from public,anon,authenticated;
drop trigger if exists lamsa_owner_new_order_notification on public.orders;


-- Lamsa 3.9.0: automatic invoice identity and receipt numbering; customer order note.
alter table public.orders add column if not exists customer_note text not null default '';
create sequence if not exists public.lamsa_invoice_number_seq start 10001;
create sequence if not exists public.lamsa_receipt_number_seq start 50001;
alter table public.payment_receipts add column if not exists receipt_number bigint;
update public.payment_receipts set receipt_number=nextval('public.lamsa_receipt_number_seq') where receipt_number is null;
alter table public.payment_receipts alter column receipt_number set default nextval('public.lamsa_receipt_number_seq');
alter table public.payment_receipts alter column receipt_number set not null;
create unique index if not exists payment_receipts_receipt_number_uidx on public.payment_receipts(receipt_number);
create table if not exists public.sales_invoices (
 id uuid primary key default gen_random_uuid(),
 invoice_number bigint not null unique default nextval('public.lamsa_invoice_number_seq'),
 order_id uuid not null unique references public.orders(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists sales_invoices_created_idx on public.sales_invoices(created_at desc);
alter table public.sales_invoices enable row level security;
revoke all on public.sales_invoices from anon, authenticated;
grant all on public.sales_invoices to service_role;
create or replace function public.create_lamsa_invoice_for_order() returns trigger language plpgsql security definer set search_path=public as $$
begin
 insert into public.sales_invoices(order_id) values(new.id) on conflict(order_id) do nothing;
 return new;
end; $$;
drop trigger if exists trg_lamsa_auto_invoice on public.orders;
create trigger trg_lamsa_auto_invoice after insert on public.orders for each row execute function public.create_lamsa_invoice_for_order();
insert into public.sales_invoices(order_id) select o.id from public.orders o on conflict(order_id) do nothing;

-- Lamsa 3.9.2: explicit promotion pricing/display controls and editable homepage sections.
-- Additive migration. Existing active promotions retain their previous discount behavior.
alter table public.promotions
  add column if not exists apply_discount boolean not null default true,
  add column if not exists banner_target_type text not null default 'none'
    check (banner_target_type in ('none','product','promotion','url')),
  add column if not exists banner_target_id text not null default '';

-- A promotion affects server-calculated prices only when explicitly permitted.
-- Hidden promotions can still affect price only when apply_discount=true is deliberately set.
create or replace view public.active_product_promotions as
select pi.product_id, p.id as promotion_id, p.name as promotion_name,
       pi.original_price, pi.new_price, pi.discount_amount, pi.discount_percent,
       p.banner_url, p.show_on_store, p.apply_discount,
       p.banner_target_type, p.banner_target_id,
       coalesce(pi.ends_at,p.ends_at) as ends_at
from public.promotion_items pi
join public.promotions p on p.id=pi.promotion_id
join public.products current_product
  on current_product.id=pi.product_id
 and current_product.price=pi.original_price
 and current_product.deleted_at is null
where p.status='active'
  and p.apply_discount=true
  and pi.status='active'
  and now() >= coalesce(pi.starts_at,p.starts_at)
  and now() < coalesce(pi.ends_at,p.ends_at);
revoke all on public.active_product_promotions from public, anon, authenticated;
grant select on public.active_product_promotions to service_role;

create or replace function public.save_lamsa_promotion(p_promotion jsonb,p_items jsonb,p_actor_email text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_id uuid; v_name text; v_status text; v_parent_start timestamptz; v_parent_end timestamptz;
  v_item jsonb; v_product public.products%rowtype; v_product_id text; v_new_price numeric(12,2);
  v_item_start timestamptz; v_item_end timestamptz; v_item_status text; v_count integer:=0;
  v_target_type text; v_target_id text;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_promotion)<>'object' or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>500 then raise exception 'invalid_promotion'; end if;
  v_id:=coalesce(nullif(p_promotion->>'id','')::uuid,gen_random_uuid());
  v_name:=nullif(trim(p_promotion->>'name'),'');
  v_status:=coalesce(nullif(p_promotion->>'status',''),'draft');
  v_parent_start:=(p_promotion->>'starts_at')::timestamptz;
  v_parent_end:=(p_promotion->>'ends_at')::timestamptz;
  v_target_type:=coalesce(nullif(p_promotion->>'banner_target_type',''),'none');
  v_target_id:=left(coalesce(p_promotion->>'banner_target_id',''),500);
  if v_name is null or length(v_name)>160 or v_status not in ('draft','active','paused')
     or v_parent_start is null or v_parent_end is null or v_parent_end<=v_parent_start
     or v_target_type not in ('none','product','promotion','url') then raise exception 'invalid_promotion'; end if;
  if v_target_type='url' and v_target_id !~ '^https://[^[:space:]]+$' then raise exception 'invalid_promotion_target'; end if;
  insert into public.promotions(id,name,description,banner_url,status,starts_at,ends_at,show_on_store,apply_discount,
    banner_target_type,banner_target_id,sort_order,updated_at,created_by)
  values(v_id,v_name,left(coalesce(p_promotion->>'description',''),2000),left(coalesce(p_promotion->>'banner_url',''),1000),v_status,
    v_parent_start,v_parent_end,coalesce((p_promotion->>'show_on_store')::boolean,true),
    coalesce((p_promotion->>'apply_discount')::boolean,true),v_target_type,v_target_id,
    coalesce((p_promotion->>'sort_order')::integer,0),now(),coalesce(p_actor_email,''))
  on conflict(id) do update set name=excluded.name,description=excluded.description,banner_url=excluded.banner_url,
    status=excluded.status,starts_at=excluded.starts_at,ends_at=excluded.ends_at,show_on_store=excluded.show_on_store,
    apply_discount=excluded.apply_discount,banner_target_type=excluded.banner_target_type,
    banner_target_id=excluded.banner_target_id,sort_order=excluded.sort_order,updated_at=now();
  delete from public.promotion_items where promotion_id=v_id;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id:=nullif(trim(v_item->>'product_id'),'');
    if v_product_id is null then raise exception 'invalid_promotion_product'; end if;
    select * into v_product from public.products where id=v_product_id and deleted_at is null;
    if not found then raise exception 'promotion_product_not_found'; end if;
    begin v_new_price:=(v_item->>'new_price')::numeric(12,2); exception when others then raise exception 'invalid_promotion_price'; end;
    if v_new_price is null or v_new_price<>trunc(v_new_price) or v_new_price<0 or v_new_price>=v_product.price then raise exception 'invalid_promotion_price'; end if;
    v_item_start:=coalesce(nullif(v_item->>'starts_at','')::timestamptz,v_parent_start);
    v_item_end:=coalesce(nullif(v_item->>'ends_at','')::timestamptz,v_parent_end);
    v_item_status:=coalesce(nullif(v_item->>'status',''),'active');
    if v_item_end<=v_item_start or v_item_status not in ('active','paused') then raise exception 'invalid_promotion_dates'; end if;
    if v_status='active' and coalesce((p_promotion->>'apply_discount')::boolean,true) and v_item_status='active' and exists (
      select 1 from public.promotion_items other_i join public.promotions other_p on other_p.id=other_i.promotion_id
      where other_i.product_id=v_product_id and other_i.status='active' and other_p.status='active'
        and other_p.apply_discount=true and other_p.id<>v_id
        and tstzrange(coalesce(other_i.starts_at,other_p.starts_at),coalesce(other_i.ends_at,other_p.ends_at),'[)')
            && tstzrange(v_item_start,v_item_end,'[)')
    ) then raise exception 'promotion_overlap'; end if;
    insert into public.promotion_items(promotion_id,product_id,original_price,new_price,discount_amount,discount_percent,starts_at,ends_at,status)
    values(v_id,v_product_id,v_product.price,v_new_price,v_product.price-v_new_price,
      case when v_product.price=0 then 0 else round((v_product.price-v_new_price)*100/v_product.price,4) end,
      nullif(v_item->>'starts_at','')::timestamptz,nullif(v_item->>'ends_at','')::timestamptz,v_item_status);
    v_count:=v_count+1;
  end loop;
  return jsonb_build_object('ok',true,'id',v_id,'items_count',v_count);
end; $$;
revoke all on function public.save_lamsa_promotion(jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.save_lamsa_promotion(jsonb,jsonb,text) to service_role;


-- State transitions are validated server-side so quick actions cannot create overlapping live discounts.
create or replace function public.set_lamsa_promotion_state(p_promotion_id uuid,p_state text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_promotion public.promotions%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if p_state not in ('activate','pause','hide','show','allow_hidden_discount','deny_hidden_discount') then raise exception 'invalid_promotion_state'; end if;
  select * into v_promotion from public.promotions where id=p_promotion_id for update;
  if not found then raise exception 'promotion_not_found'; end if;
  if p_state='allow_hidden_discount' or (p_state='activate' and v_promotion.apply_discount) then
    if exists (
      select 1 from public.promotion_items this_i
      join public.promotion_items other_i on other_i.product_id=this_i.product_id and other_i.promotion_id<>this_i.promotion_id
      join public.promotions other_p on other_p.id=other_i.promotion_id
      where this_i.promotion_id=p_promotion_id and this_i.status='active'
        and other_i.status='active' and other_p.status='active' and other_p.apply_discount=true
        and tstzrange(coalesce(this_i.starts_at,v_promotion.starts_at),coalesce(this_i.ends_at,v_promotion.ends_at),'[)')
            && tstzrange(coalesce(other_i.starts_at,other_p.starts_at),coalesce(other_i.ends_at,other_p.ends_at),'[)')
    ) then raise exception 'promotion_overlap'; end if;
  end if;
  if p_state='activate' then update public.promotions set status='active',updated_at=now() where id=p_promotion_id;
  elsif p_state='pause' then update public.promotions set status='paused',updated_at=now() where id=p_promotion_id;
  elsif p_state='hide' then update public.promotions set show_on_store=false,apply_discount=false,updated_at=now() where id=p_promotion_id;
  elsif p_state='show' then update public.promotions set show_on_store=true,updated_at=now() where id=p_promotion_id;
  elsif p_state='allow_hidden_discount' then update public.promotions set show_on_store=false,apply_discount=true,updated_at=now() where id=p_promotion_id;
  elsif p_state='deny_hidden_discount' then update public.promotions set apply_discount=false,updated_at=now() where id=p_promotion_id;
  end if;
  return jsonb_build_object('ok',true,'id',p_promotion_id,'state',p_state);
end; $$;
revoke all on function public.set_lamsa_promotion_state(uuid,text) from public,anon,authenticated;
grant execute on function public.set_lamsa_promotion_state(uuid,text) to service_role;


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



create table if not exists public.free_tier_budget_settings (
  service_key text primary key check (service_key in ('netlify','supabase','imagekit','github','cloudflare','email','monitoring')),
  monthly_limit numeric(14,2), unit_label text not null default '', warning_percent integer not null default 80 check (warning_percent between 1 and 100),
  notes text not null default '', updated_at timestamptz not null default now(), updated_by text not null default ''
);
insert into public.free_tier_budget_settings(service_key,unit_label,notes) values
 ('netlify','حسب وحدة القياس في الخطة','أدخل الحد من لوحة Netlify؛ لا توجد قراءة موثوقة تلقائية للخطة هنا.'),
 ('supabase','حسب وحدة القياس في الخطة','أدخل الحد من لوحة Supabase؛ الاستخدام الداخلي المسجل لا يساوي الحصة الكاملة.'),
 ('imagekit','GB أو عدد التحويلات','أدخل الحد من لوحة ImageKit؛ لا يتم تخمين الاستهلاك.'),
 ('github','دقائق/مساحة','يُراجع من إعدادات GitHub.'),('cloudflare','حسب المنتج','يُراجع من لوحة Cloudflare.'),
 ('email','رسائل/شهر','لا توجد قناة بريد آلية معتمدة افتراضياً.'),('monitoring','Checks/شهر','أدخل الحد حسب مزود المراقبة.') on conflict (service_key) do nothing;
alter table public.free_tier_budget_settings enable row level security;
revoke all on table public.free_tier_budget_settings from public, anon, authenticated;
grant all on table public.free_tier_budget_settings to service_role;




-- Fresh-install snapshot includes additive 3.9.9 migration.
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


-- WhatsApp PDF invoice delivery state (3.11.1)
alter table public.sales_invoices
  add column if not exists whatsapp_delivery_status text not null default 'pending' check (whatsapp_delivery_status in ('pending','sending','sent','failed')),
  add column if not exists whatsapp_delivery_attempted_at timestamptz,
  add column if not exists whatsapp_delivered_at timestamptz,
  add column if not exists whatsapp_delivery_message_id text;
create index if not exists sales_invoices_whatsapp_status_idx on public.sales_invoices(whatsapp_delivery_status, created_at desc);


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


-- Explicit supply/purchase ledger and atomic stock receipt.
create table if not exists public.inventory_purchases (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  unit_cost numeric(12,2) not null check (unit_cost >= 0),
  total_cost numeric(14,2) generated always as (quantity * unit_cost) stored,
  supplier text not null default '',
  reference_number text not null default '',
  note text not null default '',
  received_at timestamptz not null default now(),
  actor_email text not null default ''
);
create index if not exists inventory_purchases_product_idx on public.inventory_purchases(product_id, received_at desc);
create index if not exists inventory_purchases_received_idx on public.inventory_purchases(received_at desc);
alter table public.inventory_purchases enable row level security;
revoke all on public.inventory_purchases from public, anon, authenticated;
grant all on public.inventory_purchases to service_role;

alter table public.inventory_movements drop constraint if exists inventory_movements_movement_type_check;
alter table public.inventory_movements add constraint inventory_movements_movement_type_check
  check (movement_type in ('delivery_deduction','owner_adjustment','purchase_receipt'));

create or replace function public.record_lamsa_inventory_purchase(
  p_product_id text, p_quantity integer, p_unit_cost numeric, p_supplier text, p_reference_number text, p_note text,
  p_update_cost boolean, p_actor_email text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_product public.products%rowtype; v_purchase public.inventory_purchases%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
  if p_product_id is null or length(trim(p_product_id))=0 or p_quantity is null or p_quantity<1 or p_quantity>1000000 or p_unit_cost is null or p_unit_cost<0 then
    raise exception 'invalid_purchase';
  end if;
  select * into v_product from public.products where id=p_product_id and deleted_at is null for update;
  if not found then raise exception 'product_not_found'; end if;
  if v_product.stock_qty::bigint + p_quantity::bigint > 1000000 then raise exception 'stock_limit_exceeded'; end if;
  update public.products set stock_qty=stock_qty+p_quantity,
    status='available',
    purchase_price=case when coalesce(p_update_cost,false) then p_unit_cost else purchase_price end,
    updated_at=now()
    where id=p_product_id returning * into v_product;
  insert into public.inventory_purchases(product_id,quantity,unit_cost,supplier,reference_number,note,actor_email)
    values(p_product_id,p_quantity,p_unit_cost,left(coalesce(p_supplier,''),160),left(coalesce(p_reference_number,''),100),left(coalesce(p_note,''),500),coalesce(nullif(p_actor_email,''),'owner'))
    returning * into v_purchase;
  insert into public.inventory_movements(product_id,quantity_change,movement_type,note,actor_email)
    values(p_product_id,p_quantity,'purchase_receipt','توريد مخزون · سجل '+v_purchase.id::text,coalesce(nullif(p_actor_email,''),'owner'));
  return jsonb_build_object('purchase',to_jsonb(v_purchase),'stock_qty',v_product.stock_qty,'reserved_qty',v_product.reserved_qty,'status',v_product.status,'updated_at',v_product.updated_at);
end; $$;
revoke all on function public.record_lamsa_inventory_purchase(text,integer,numeric,text,text,text,boolean,text) from public, anon, authenticated;
grant execute on function public.record_lamsa_inventory_purchase(text,integer,numeric,text,text,text,boolean,text) to service_role;


-- Consolidated 3.6.0 experience feature objects for clean installs.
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


-- Performance indexes for foreign-key columns (2026-12-11).
-- Add indexes for foreign-key columns reported by Supabase Database Linter.
-- Non-destructive: indexes only; no rows or application data are changed.

create index if not exists lamsa_idx_admin_notifications_order_id_fk on public.admin_notifications(order_id);
create index if not exists lamsa_idx_campaign_attribution_events_order_id_fk on public.campaign_attribution_events(order_id);
create index if not exists lamsa_idx_campaign_attribution_events_product_id_fk on public.campaign_attribution_events(product_id);
create index if not exists lamsa_idx_campaign_attribution_events_variant_id_fk on public.campaign_attribution_events(variant_id);
create index if not exists lamsa_idx_categories_parent_id_fk on public.categories(parent_id);
create index if not exists lamsa_idx_customer_analytics_events_customer_id_fk on public.customer_analytics_events(customer_id);
create index if not exists lamsa_idx_customer_analytics_events_order_id_fk on public.customer_analytics_events(order_id);
create index if not exists lamsa_idx_customer_chat_threads_customer_id_fk on public.customer_chat_threads(customer_id);
create index if not exists lamsa_idx_customer_order_notifications_customer_id_fk on public.customer_order_notifications(customer_id);
create index if not exists lamsa_idx_customer_order_push_subscriptions_customer_id_fk on public.customer_order_push_subscriptions(customer_id);
create index if not exists lamsa_idx_customer_push_subscriptions_customer_id_fk on public.customer_push_subscriptions(customer_id);
create index if not exists lamsa_idx_loyalty_transactions_order_id_fk on public.loyalty_transactions(order_id);
create index if not exists lamsa_idx_marketing_campaign_messages_campaign_id_fk on public.marketing_campaign_messages(campaign_id);
create index if not exists lamsa_idx_order_items_promotion_id_fk on public.order_items(promotion_id);
create index if not exists lamsa_idx_payment_receipt_audit_order_id_fk on public.payment_receipt_audit(order_id);
create index if not exists lamsa_idx_product_reviews_order_id_fk on public.product_reviews(order_id);
create index if not exists lamsa_idx_visual_search_logs_customer_id_fk on public.visual_search_logs(customer_id);
