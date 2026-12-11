-- Lamsa 3.10.0: enforce advanced coupon eligibility in the atomic order RPC.
-- Additive replacement only; no existing customer/order/product rows are rewritten.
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
