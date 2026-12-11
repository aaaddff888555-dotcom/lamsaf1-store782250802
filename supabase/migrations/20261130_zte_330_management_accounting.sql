-- ZTE 3.3.0 incremental upgrade from the ZTE 3.2.0 database schema.
-- Safe to re-run; preserves existing business records. Take a database backup first.

-- Receipt audit prerequisites (self-contained; does not require the 3.2.0 receipt migration).
alter table public.payment_receipts
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists updated_by text;

create table if not exists public.payment_receipt_audit (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null,
  order_id uuid not null references public.orders(id) on delete restrict,
  action text not null check (action in ('created','updated','deleted')),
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
      'subtotal',v_existing.subtotal,'discount_amount',v_existing.discount_amount,'delivery_fee',v_existing.delivery_fee,'total',v_existing.total,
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
    if v_product.status <> 'available' or v_product.stock_qty < v_qty then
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
  insert into public.orders(order_number,idempotency_key,customer_id,status,subtotal,discount_amount,coupon_id,delivery_fee,total,item_count)
  values(v_order_number,p_idempotency_key,v_customer_id,'طلبات جديدة',v_subtotal,v_discount,v_coupon_id,v_delivery_fee,v_subtotal-v_discount+v_delivery_fee,v_item_count)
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
revoke all on function public.create_lamsa_order(uuid,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.create_lamsa_order(uuid,jsonb,jsonb,text) to service_role;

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
