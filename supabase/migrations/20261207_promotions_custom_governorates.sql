-- Lamsa product-specific promotions and manually-entered governorates (additive, non-destructive).
alter table public.products add column if not exists document_url text not null default '';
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
    case when trim(coalesce(p_governorate,''))='أمانة العاصمة' then 1000 else 1750 end
  );
$$;
revoke all on function public.lamsa_delivery_fee(text,text) from public,anon,authenticated;
grant execute on function public.lamsa_delivery_fee(text,text) to service_role;

-- New standard fallback fees; preserve explicitly configured district fees.
insert into public.delivery_zones(governorate,district,fee) values
 ('أمانة العاصمة','',1000),('محافظة صنعاء','',1750),('ذمار','',1750),('عدن','',1750),
 ('إب','',1750),('الحديدة','',1750),('مأرب','',1750),('حضرموت','',1750),('أخرى','',1750)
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
    select id,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at
      into v_coupon_id,v_coupon_type,v_coupon_value,v_coupon_min,v_coupon_max,v_coupon_used,v_coupon_start,v_coupon_expiry
      from public.discount_coupons where upper(code)=upper(trim(p_coupon_code)) and active=true for update;
    if not found then raise exception 'invalid_coupon'; end if;
    if (v_coupon_start is not null and v_coupon_start > now()) or (v_coupon_expiry is not null and v_coupon_expiry < now()) then raise exception 'coupon_expired'; end if;
    if v_coupon_max is not null and v_coupon_used >= v_coupon_max then raise exception 'coupon_limit_reached'; end if;
    if (v_subtotal - v_promo_discount) < v_coupon_min then raise exception 'coupon_minimum_not_met'; end if;
    v_coupon_discount := case when v_coupon_type='percentage' then round((v_subtotal - v_promo_discount)*v_coupon_value/100,2) else least((v_subtotal - v_promo_discount),v_coupon_value) end;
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


-- Preserve the uploaded main asset MIME type (including PDF) in the product record.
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


-- Correct promotion profit treatment: promoted line totals already include the product discount.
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
