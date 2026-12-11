
-- Lamsa 3.9.0: automatic invoice identity and receipt numbering; customer order note.
alter table public.orders add column if not exists customer_note text not null default '';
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
