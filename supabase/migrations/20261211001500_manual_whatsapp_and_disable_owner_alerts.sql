-- Lamsa 3.11.2: owner-approved WhatsApp only; disable private owner new-order alerts.
-- No customer/order/notification history is deleted.
drop trigger if exists lamsa_owner_new_order_notification on public.orders;
