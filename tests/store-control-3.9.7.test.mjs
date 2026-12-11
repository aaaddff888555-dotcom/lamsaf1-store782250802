import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

test('3.9.7 category manager supports metadata, parent tree and publish states', async () => {
  const api = await read('netlify/functions/categories.mjs');
  const ui = await read('public/owner.html');
  const js = await read('public/assets/admin.js');
  for (const token of ['description','image_url','cover_image_url','parent_id','is_active','is_published','is_featured','products_per_page','sort_mode','display_mode']) assert.ok(api.includes(token));
  assert.ok(api.includes('هذا الاختيار ينشئ حلقة'));
  assert.ok(ui.includes('id="categoryForm"') && ui.includes('id="categoryParent"'));
  assert.ok(js.includes('data-edit-category') && js.includes('categoryClear'));
});

test('3.9.7 service dashboard is owner-only and never serializes secret values', async () => {
  const api = await read('netlify/functions/integrations-admin.mjs');
  const ui = await read('public/owner.html');
  assert.ok(api.includes('verifySession') && api.includes('hasPermission(session,"owner")'));
  assert.ok(api.includes('credentials_present') && api.includes('monthly_limit'));
  assert.ok(!api.includes('SUPABASE_SERVICE_ROLE_KEY: process.env'));
  assert.ok(ui.includes('id="servicesTab"'));
});

test('3.9.7 free-tier budget migration is additive and protected', async () => {
  const migration = await read('supabase/migrations/20261210150000_store_control_free_tier.sql');
  assert.ok(migration.includes('create table if not exists public.free_tier_budget_settings'));
  assert.ok(migration.includes('alter table public.categories add column if not exists parent_id'));
  assert.ok(migration.includes('enable row level security'));
  assert.doesNotMatch(migration, /\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i);
});


test("restocking a zero-stock product automatically restores its available state", async () => {
  const source = await readFile(new URL("../netlify/functions/products.mjs", import.meta.url), "utf8");
  assert.match(source, /status: stockQty > 0 \? "available" : "unavailable"/);
});

test("promotion cards disable purchase controls when the product is unavailable", async () => {
  const source = await readFile(new URL("../public/assets/store.js", import.meta.url), "utf8");
  assert.match(source, /const available = publicAvailable\(p\)/);
  assert.match(source, /data-offer-add=\"\$\{esc\(p\.id\)\}\" \$\{available \? \"\" : \"disabled\"\}/);
});

test("owner dashboard exposes a safe catalog refresh action without a public deploy secret", async () => {
  const html = await readFile(new URL("../public/owner.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../public/assets/admin.js", import.meta.url), "utf8");
  assert.match(html, /id=\"publishStoreButton\"[^>]*>تحديث الموقع/);
  assert.match(source, /async function updateStorefront\(\)/);
  assert.match(source, /api\(API\.publish, \{ method: "POST"/);
  assert.match(source, /loadPublishHistory/);
  assert.doesNotMatch(source, /NETLIFY_AUTH_TOKEN|DEPLOY_HOOK_URL/);
});
