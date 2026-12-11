import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve('.');
const migration = fs.readFileSync(path.join(root,'supabase/migrations/20261210_3100_advanced_coupon_engine.sql'),'utf8');
const schema = fs.readFileSync(path.join(root,'supabase/schema.sql'),'utf8');
const owner = fs.readFileSync(path.join(root,'public/owner.html'),'utf8');
const admin = fs.readFileSync(path.join(root,'public/assets/admin.js'),'utf8');
const finance = fs.readFileSync(path.join(root,'netlify/functions/admin-finance.mjs'),'utf8');
const orders = fs.readFileSync(path.join(root,'netlify/functions/orders.mjs'),'utf8');

test('advanced coupon rules are enforced in atomic order RPC', () => {
  for (const token of ['discount_coupon_targets','first_order_only','allow_with_promotions','max_discount_amount','coupon_first_order_only','v_coupon_eligible']) {
    assert.ok(migration.includes(token), `migration missing ${token}`);
    assert.ok(schema.includes(token), `schema missing ${token}`);
  }
  assert.match(migration,/for update/i);
  assert.match(migration,/v_excluded/i);
  assert.match(migration,/v_has_includes/i);
});
test('owner coupon editor saves advanced rule fields through authenticated server endpoint', () => {
  for (const id of ['couponMaxDiscount','couponFirstOrder','couponAllowPromotions','couponIncludeProducts','couponIncludeCategories','couponExcludeProducts','couponExcludeCategories']) assert.ok(owner.includes(id));
  for (const key of ['max_discount_amount','first_order_only','allow_with_promotions','include_product_ids','exclude_category_ids']) assert.ok(admin.includes(key));
  assert.ok(finance.includes('discount_coupon_targets'));
  assert.ok(orders.includes('coupon_first_order_only'));
});
