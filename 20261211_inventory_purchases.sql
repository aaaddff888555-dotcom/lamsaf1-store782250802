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
