-- Send the generated PDF invoice to the exact order customer once on confirmation.
alter table public.sales_invoices
  add column if not exists whatsapp_delivery_status text not null default 'pending'
    check (whatsapp_delivery_status in ('pending','sending','sent','failed')),
  add column if not exists whatsapp_delivery_attempted_at timestamptz,
  add column if not exists whatsapp_delivered_at timestamptz,
  add column if not exists whatsapp_delivery_message_id text;
create index if not exists sales_invoices_whatsapp_status_idx
  on public.sales_invoices(whatsapp_delivery_status, created_at desc);
