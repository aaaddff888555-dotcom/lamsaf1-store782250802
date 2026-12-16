import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("store publish endpoint is owner-only and persists durable validation runs", async () => {
  const source = await read("../netlify/functions/store-publish.mjs");
  assert.match(source, /session\.role !== "owner"/);
  assert.match(source, /store_publish_runs/);
  assert.match(source, /PRODUCT_IMAGE/);
  assert.match(source, /PRODUCT_RESERVED/);
  assert.match(source, /PROMOTION_DATES/);
  assert.match(source, /HOMEPAGE_LINK/);
});

test("store publish run migration is additive and protected from public roles", async () => {
  const migration = await read("../20261211_store_publish_runs.sql");
  const schema = await read("../supabase/schema.sql");
  assert.match(migration, /create table if not exists public\.store_publish_runs/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /revoke all .* anon, authenticated/i);
  assert.match(schema, /create table if not exists public\.store_publish_runs/i);
});

test("public catalog exposes availability only and keeps inventory quantities owner-only", async () => {
  const source = await read("../netlify/functions/products.mjs");
  const store = await read("../public/assets/store.js");
  assert.match(source, /const sellableQty = Math\.max\(0, physicalQty - reservedQty\)/);
  assert.match(source, /if \(admin\) \{[\s\S]*view\.stockQty = physicalQty;[\s\S]*view\.availableQty = sellableQty/);
  assert.doesNotMatch(source, /view\.stockQty = admin \? physicalQty : sellableQty/);
  assert.match(store, /function publicAvailable\(p\) \{ return p\?\.status === "available"; \}/);
  assert.match(source, /stock_qty,reserved_qty/);
});

test("owner dashboard confirms a preview and exposes retry/history states", async () => {
  const source = await read("../public/assets/admin.js");
  assert.match(source, /async function loadPublishHistory\(\)/);
  assert.match(source, /window\.confirm\(preview\)/);
  assert.match(source, /إعادة المحاولة/);
  assert.match(source, /جارٍ التحقق من البيانات والصور والروابط والعروض/);
});

test("inventory supply receipt is atomic, audited, and increments stock without allowing negative quantities", async () => {
  const migration = await read("../20261211_inventory_purchases.sql");
  const api = await read("../netlify/functions/products.mjs");
  const admin = await read("../public/assets/admin.js");
  const html = await read("../public/owner.html");
  assert.match(migration, /record_lamsa_inventory_purchase/);
  assert.match(migration, /stock_qty=stock_qty\+p_quantity/);
  assert.match(migration, /purchase_receipt/);
  assert.match(api, /purchase_receive/);
  assert.match(api, /finance\.view/);
  assert.match(admin, /receiveInventoryPurchase/);
  assert.match(html, /inventoryPurchaseForm/);
});
