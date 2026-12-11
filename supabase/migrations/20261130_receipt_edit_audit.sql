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
