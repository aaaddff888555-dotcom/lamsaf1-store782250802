-- Add indexes for foreign-key columns reported by Supabase Database Linter.
-- Non-destructive: indexes only; no rows or application data are changed.

create index if not exists lamsa_idx_admin_notifications_order_id_fk on public.admin_notifications(order_id);
create index if not exists lamsa_idx_campaign_attribution_events_order_id_fk on public.campaign_attribution_events(order_id);
create index if not exists lamsa_idx_campaign_attribution_events_product_id_fk on public.campaign_attribution_events(product_id);
create index if not exists lamsa_idx_campaign_attribution_events_variant_id_fk on public.campaign_attribution_events(variant_id);
create index if not exists lamsa_idx_categories_parent_id_fk on public.categories(parent_id);
create index if not exists lamsa_idx_customer_analytics_events_customer_id_fk on public.customer_analytics_events(customer_id);
create index if not exists lamsa_idx_customer_analytics_events_order_id_fk on public.customer_analytics_events(order_id);
create index if not exists lamsa_idx_customer_chat_threads_customer_id_fk on public.customer_chat_threads(customer_id);
create index if not exists lamsa_idx_customer_order_notifications_customer_id_fk on public.customer_order_notifications(customer_id);
create index if not exists lamsa_idx_customer_order_push_subscriptions_customer_id_fk on public.customer_order_push_subscriptions(customer_id);
create index if not exists lamsa_idx_customer_push_subscriptions_customer_id_fk on public.customer_push_subscriptions(customer_id);
create index if not exists lamsa_idx_loyalty_transactions_order_id_fk on public.loyalty_transactions(order_id);
create index if not exists lamsa_idx_marketing_campaign_messages_campaign_id_fk on public.marketing_campaign_messages(campaign_id);
create index if not exists lamsa_idx_order_items_promotion_id_fk on public.order_items(promotion_id);
create index if not exists lamsa_idx_payment_receipt_audit_order_id_fk on public.payment_receipt_audit(order_id);
create index if not exists lamsa_idx_product_reviews_order_id_fk on public.product_reviews(order_id);
create index if not exists lamsa_idx_visual_search_logs_customer_id_fk on public.visual_search_logs(customer_id);
