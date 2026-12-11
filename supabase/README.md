# Supabase integration — Lamsa Store

## Runtime connection

All database access from the store is performed by Netlify Functions through `netlify/functions/_shared/supabase.mjs` using the Supabase REST Data API and RPC endpoint. The service-role key is read only from the Netlify server environment; it must never be placed in `public/`, browser JavaScript, or committed files.

Required Netlify environment variables:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `LAMSA_ADMIN_PIN`
- `LAMSA_ADMIN_EMAIL`
- `LAMSA_SESSION_SECRET` (at least 32 characters)

`SUPABASE_ANON_KEY` is optional for the current server-only database helper. ImageKit and push/WhatsApp variables are configured separately when those integrations are enabled.

## Production database state

The connected production project already has its schema installed. Its migration history currently records:
- `20261211002202_lamsa_store_schema_20261211_v7`
- `20261211002218_lamsa_public_reviews_security_invoker`
- `20261211002949_lamsa_fk_supporting_indexes_20261211`

Do not replay the historical migration files in this folder against that production database. Before using Supabase CLI `db push` or adding migrations to the production project, reconcile the local migration history with the two installed production baseline migrations.

## Schema snapshot

`schema.sql` at the repository root and `supabase/schema.sql` are matching clean-install snapshots. They include the base store schema and the experience-feature objects from `20261210_experience_features.sql`. The production database is already populated with its schema; importing this snapshot into production is not required.

## Security

- All 50 public tables have Row Level Security enabled. Direct `anon`/`authenticated` table grants are intentionally absent; 49 tables have no client RLS policies because the application accesses them only through authenticated Netlify Functions using the server-only service-role key. The public review summary is the sole client-readable view; it uses `security_invoker=true`, and the underlying `product_reviews` policy exposes approved ratings only with column-level grants.
- Customer email columns are not part of the current customer schema.
- The service-role key is server-only and must never be exposed to the storefront.
- Public storefront operations must continue to go through the validated Netlify Functions and their server-side input checks.
- The 17 previously unindexed foreign-key columns now have supporting indexes. Re-run Supabase advisors after meaningful production traffic; do not drop indexes solely because they are currently unused on an empty store.
