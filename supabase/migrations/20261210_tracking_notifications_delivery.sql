-- LAMSA: secure guest order tracking, private owner notifications, and corrected default delivery rates.
-- Additive migration: existing orders, products, customers, and receipts are preserved.

-- Upgrade the known legacy base defaults (1,000 / 1,750) to the currently approved rates.
-- District-specific rows and other custom amounts are preserved. A manually chosen amount equal to the legacy default cannot be distinguished from a seeded default; review these rows before applying.
update public.delivery_zones
set fee = case when governorate = 'أمانة العاصمة' then 750 else 1500 end,
    updated_at = now()
where district = ''
  and governorate in ('أمانة العاصمة','محافظة صنعاء','ذمار','عدن','إب','الحديدة','مأرب','حضرموت','أخرى')
  and ((governorate = 'أمانة العاصمة' and fee = 1000)
    or (governorate <> 'أمانة العاصمة' and fee = 1750));

insert into public.delivery_zones(governorate,district,fee)
select g.governorate, '', case when g.governorate='أمانة العاصمة' then 750 else 1500 end
from (values ('أمانة العاصمة'),('محافظة صنعاء'),('ذمار'),('عدن'),('إب'),('الحديدة'),('مأرب'),('حضرموت'),('أخرى')) as g(governorate)
where not exists (
  select 1 from public.delivery_zones z
  where z.governorate=g.governorate and z.district=''
);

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

create table if not exists public.order_tracking_access (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists order_tracking_access_expiry_idx
  on public.order_tracking_access(expires_at) where revoked_at is null;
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
create unique index if not exists admin_notifications_order_once_idx
  on public.admin_notifications(notification_type,order_id)
  where order_id is not null and notification_type='new_order';
create index if not exists admin_notifications_unread_idx
  on public.admin_notifications(created_at desc) where read_at is null;
alter table public.admin_notifications enable row level security;
revoke all on table public.admin_notifications from public,anon,authenticated;
grant all on table public.admin_notifications to service_role;

create or replace function public.lamsa_notify_owner_new_order()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_customer_name text;
begin
  select full_name into v_customer_name from public.customers where id=new.customer_id;
  insert into public.admin_notifications(notification_type,title,message,order_id,order_number,customer_name,total)
  values('new_order','طلب جديد وصل إلى متجر لمسة',
    'وصل طلب جديد رقم '||new.order_number||' ويحتاج إلى مراجعة.',
    new.id,new.order_number,coalesce(v_customer_name,''),new.total)
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.lamsa_notify_owner_new_order() from public,anon,authenticated;
drop trigger if exists lamsa_owner_new_order_notification on public.orders;
create trigger lamsa_owner_new_order_notification
  after insert on public.orders
  for each row execute function public.lamsa_notify_owner_new_order();

-- Keep the database-only base schema and upgrade migration aligned for new deployments.
