-- ZTE 3.3.1 non-destructive operational hardening.
-- Run only after a backup, against a staging database first. This migration preserves all existing rows.
alter table public.products add column if not exists reserved_qty integer not null default 0;
alter table public.products drop constraint if exists products_reserved_qty_check;
alter table public.products add constraint products_reserved_qty_check check (reserved_qty >= 0 and reserved_qty <= stock_qty);
alter table public.orders add column if not exists stock_reserved_at timestamptz;
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check check (status in ('طلبات جديدة','قيد مراجعة الطلب','تم التأكيد','قيد التوصيل','تم التسليم','ملغي'));

-- New order creation checks free stock (physical stock minus reservations) but does not reserve it.
create or replace function public.create_lamsa_order(
  p_idempotency_key uuid,p_customer jsonb,p_items jsonb,p_coupon_code text default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_existing public.orders%rowtype; v_customer_id uuid; v_order_id uuid; v_order_number bigint;
  v_governorate text; v_delivery_fee numeric(12,2); v_subtotal numeric(12,2):=0; v_item_count integer:=0;
  v_item jsonb; v_product public.products%rowtype; v_qty integer; v_items_json jsonb; v_customer public.customers%rowtype;
  v_coupon_id uuid; v_coupon_type text; v_coupon_value numeric(12,2); v_coupon_min numeric(12,2);
  v_coupon_max integer; v_coupon_used integer; v_coupon_start timestamptz; v_coupon_expiry timestamptz; v_discount numeric(12,2):=0;
begin
 if auth.role()<>'service_role' then raise exception 'not_allowed'; end if;
 if p_idempotency_key is null then raise exception 'missing_idempotency_key'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
 if coalesce(jsonb_typeof(p_customer),'null')<>'object' or coalesce(jsonb_typeof(p_items),'null')<>'array' then raise exception 'invalid_order'; end if;
 if jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>30 then raise exception 'invalid_items'; end if;
 if exists(select 1 from jsonb_array_elements(p_items) x(value) group by x.value->>'product_id' having count(*)>1) then raise exception 'duplicate_product'; end if;
 select * into v_existing from public.orders where idempotency_key=p_idempotency_key;
 if found then
  select * into v_customer from public.customers where id=v_existing.customer_id;
  select jsonb_agg(jsonb_build_object('product_id',oi.product_id,'item_number',oi.item_number,'name',oi.product_name,'color',oi.color,'image_url',oi.image_url,'quantity',oi.quantity,'unit_price',oi.unit_price) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id=v_existing.id;
  return jsonb_build_object('id',v_existing.id,'order_number',v_existing.order_number,'status',v_existing.status,'subtotal',v_existing.subtotal,'discount_amount',v_existing.discount_amount,'delivery_fee',v_existing.delivery_fee,'total',v_existing.total,'item_count',v_existing.item_count,'customer',jsonb_build_object('full_name',v_customer.full_name,'phone',v_customer.phone,'governorate',v_customer.governorate,'district',v_customer.district,'detailed_address',v_customer.detailed_address),'items',coalesce(v_items_json,'[]'::jsonb));
 end if;
 v_governorate:=nullif(trim(p_customer->>'governorate'),'');
 if coalesce(length(trim(p_customer->>'full_name')),0)<2 or length(regexp_replace(coalesce(trim(p_customer->>'phone'),''),'[^0-9]','','g'))<7 or coalesce(length(trim(p_customer->>'district')),0)<2 or coalesce(length(trim(p_customer->>'detailed_address')),0)<4 or v_governorate is null then raise exception 'invalid_customer'; end if;
 if v_governorate not in ('أمانة العاصمة','محافظة صنعاء','ذمار','عدن','إب','الحديدة','مأرب','حضرموت','أخرى') then raise exception 'invalid_governorate'; end if;
 v_delivery_fee:=public.lamsa_delivery_fee(v_governorate,trim(p_customer->>'district'));
 for v_item in select value from jsonb_array_elements(p_items) loop
  begin v_qty:=(v_item->>'quantity')::integer; exception when others then raise exception 'invalid_quantity'; end;
  if v_qty is null or v_qty<1 or v_qty>100 then raise exception 'invalid_quantity'; end if;
  select * into v_product from public.products where id=v_item->>'product_id' and deleted_at is null for update;
  if not found then raise exception 'product_not_found:%',v_item->>'product_id'; end if;
  if v_product.status<>'available' or v_product.stock_qty-coalesce(v_product.reserved_qty,0)<v_qty then raise exception 'product_unavailable:%',v_product.item_number; end if;
  v_subtotal:=v_subtotal+(v_product.price*v_qty); v_item_count:=v_item_count+v_qty;
 end loop;
 if nullif(trim(p_coupon_code),'') is not null then
  select id,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at into v_coupon_id,v_coupon_type,v_coupon_value,v_coupon_min,v_coupon_max,v_coupon_used,v_coupon_start,v_coupon_expiry from public.discount_coupons where upper(code)=upper(trim(p_coupon_code)) and active=true for update;
  if not found then raise exception 'invalid_coupon'; end if;
  if (v_coupon_start is not null and v_coupon_start>now()) or (v_coupon_expiry is not null and v_coupon_expiry<now()) then raise exception 'coupon_expired'; end if;
  if v_coupon_max is not null and v_coupon_used>=v_coupon_max then raise exception 'coupon_limit_reached'; end if;
  if v_subtotal<v_coupon_min then raise exception 'coupon_minimum_not_met'; end if;
  v_discount:=case when v_coupon_type='percentage' then round(v_subtotal*v_coupon_value/100,2) else least(v_subtotal,v_coupon_value) end;
 end if;
 perform pg_advisory_xact_lock(hashtextextended(regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g'),1));
 select id into v_customer_id from public.customers where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(trim(p_customer->>'phone'),'[^0-9]','','g') order by created_at asc limit 1 for update;
 if v_customer_id is null then
  insert into public.customers(full_name,phone,governorate,district,detailed_address,email,alternate_phone) values(trim(p_customer->>'full_name'),trim(p_customer->>'phone'),v_governorate,trim(p_customer->>'district'),trim(p_customer->>'detailed_address'),coalesce(trim(p_customer->>'email'),''),coalesce(trim(p_customer->>'alternate_phone'),'')) returning id into v_customer_id;
 else
  update public.customers set full_name=trim(p_customer->>'full_name'),phone=trim(p_customer->>'phone'),governorate=v_governorate,district=trim(p_customer->>'district'),detailed_address=trim(p_customer->>'detailed_address'),email=coalesce(nullif(trim(p_customer->>'email'),''),email),alternate_phone=coalesce(nullif(trim(p_customer->>'alternate_phone'),''),alternate_phone),updated_at=now() where id=v_customer_id;
 end if;
 v_order_number:=nextval('public.lamsa_order_number_seq');
 insert into public.orders(order_number,idempotency_key,customer_id,status,subtotal,discount_amount,coupon_id,delivery_fee,total,item_count) values(v_order_number,p_idempotency_key,v_customer_id,'طلبات جديدة',v_subtotal,v_discount,v_coupon_id,v_delivery_fee,v_subtotal-v_discount+v_delivery_fee,v_item_count) returning id into v_order_id;
 if v_coupon_id is not null then update public.discount_coupons set used_count=used_count+1 where id=v_coupon_id; end if;
 for v_item in select value from jsonb_array_elements(p_items) loop
  v_qty:=(v_item->>'quantity')::integer; select * into v_product from public.products where id=v_item->>'product_id' and deleted_at is null;
  insert into public.order_items(order_id,product_id,item_number,product_name,color,image_url,unit_price,purchase_price,quantity,line_total) values(v_order_id,v_product.id,v_product.item_number,v_product.name,coalesce(v_product.color,''),coalesce(v_product.image_main_url,v_product.image,''),v_product.price,v_product.purchase_price,v_qty,v_product.price*v_qty);
 end loop;
 insert into public.order_status_history(order_id,order_number,previous_status,new_status,actor_email,details) values(v_order_id,v_order_number,null,'طلبات جديدة','customer','تم إنشاء الطلب؛ لا يتم حجز المخزون إلا بعد تأكيد الإدارة');
 select jsonb_agg(jsonb_build_object('product_id',oi.product_id,'item_number',oi.item_number,'name',oi.product_name,'color',oi.color,'image_url',oi.image_url,'quantity',oi.quantity,'unit_price',oi.unit_price) order by oi.created_at) into v_items_json from public.order_items oi where oi.order_id=v_order_id;
 return jsonb_build_object('id',v_order_id,'order_number',v_order_number,'status','طلبات جديدة','subtotal',v_subtotal,'discount_amount',v_discount,'delivery_fee',v_delivery_fee,'total',v_subtotal-v_discount+v_delivery_fee,'item_count',v_item_count,'customer',p_customer,'items',coalesce(v_items_json,'[]'::jsonb));
end; $$;
revoke all on function public.create_lamsa_order(uuid,jsonb,jsonb,text) from public,anon,authenticated;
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
revoke all on function public.set_lamsa_order_status(uuid,text,text) from public,anon,authenticated;
grant execute on function public.set_lamsa_order_status(uuid,text,text) to service_role;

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

-- No legacy rows are rewritten, deleted, or backfilled: reservations start only on future admin confirmations.

-- Keep headline delivered revenue aligned with the period report: product revenue excludes delivery fees.
create or replace function public.lamsa_admin_finance()
returns jsonb language sql security definer set search_path=public as $$
  select case when auth.role()='service_role' then jsonb_build_object(
    'delivered_revenue',coalesce((select sum(greatest(subtotal-coalesce(discount_amount,0),0)) from public.orders where status='تم التسليم'),0),
    'delivered_delivery_fees',coalesce((select sum(delivery_fee) from public.orders where status='تم التسليم'),0),
    'delivered_discounts',coalesce((select sum(discount_amount) from public.orders where status='تم التسليم'),0),
    'delivered_cost',coalesce((select sum(oi.purchase_price * oi.quantity) from public.order_items oi join public.orders o on o.id=oi.order_id where o.status='تم التسليم'),0),
    'gross_profit',coalesce((select sum(oi.line_total - oi.purchase_price * oi.quantity) from public.order_items oi join public.orders o on o.id=oi.order_id where o.status='تم التسليم'),0) - coalesce((select sum(discount_amount) from public.orders where status='تم التسليم'),0),
    'receipt_total',coalesce((select sum(amount) from public.payment_receipts),0),
    'outstanding_total',coalesce((select sum(greatest(o.total-coalesce(p.paid,0),0)) from public.orders o left join (select order_id,sum(amount) as paid from public.payment_receipts group by order_id) p on p.order_id=o.id),0),
    'low_stock',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'item_number',item_number,'stock_qty',stock_qty,'threshold',low_stock_threshold)) from public.products where deleted_at is null and stock_qty <= low_stock_threshold),'[]'::jsonb)
  ) else '{}'::jsonb end;
$$;
revoke all on function public.lamsa_admin_finance() from public,anon,authenticated;
grant execute on function public.lamsa_admin_finance() to service_role;
