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
