import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const root = process.cwd();
const store = fs.readFileSync(path.join(root,"public/assets/store.js"),"utf8");
const html = fs.readFileSync(path.join(root,"public/index.html"),"utf8");
const sw = fs.readFileSync(path.join(root,"public/service-worker.js"),"utf8");

test("checkout idempotency key survives refresh and is cleared only on edits or success",()=>{
  assert.match(store,/CHECKOUT_IDEMPOTENCY_KEY\s*=\s*"lamsa_checkout_idempotency_v1"/);
  assert.match(store,/sessionStorage\.setItem\(CHECKOUT_IDEMPOTENCY_KEY,\s*state\.checkoutKey\)/);
  assert.match(store,/sessionStorage\.getItem\(CHECKOUT_IDEMPOTENCY_KEY\)/);
  assert.match(store,/sessionStorage\.removeItem\(CHECKOUT_IDEMPOTENCY_KEY\)/);
  assert.match(store,/idempotency_key:\s*idempotencyKey/);
});
test("checkout remains server-confirmed and does not clear the cart on network failure",()=>{
  const start=store.indexOf("async function submitOrder");
  const end=store.indexOf("function setCheckoutMessage",start);
  const body=store.slice(start,end);
  assert.match(body,/if \(!response\.ok \|\| !result\.ok/);
  assert.ok(body.indexOf("state.cart = []") > body.indexOf("if (!response.ok || !result.ok"));
  assert.match(body,/catch \(error\)/);
});
test("store extras script is deferred and service worker cache version is advanced",()=>{
  assert.match(html,/<script src="\/assets\/store-extras\.js" type="module" defer>/);
  assert.match(sw,/lamsa-shell-v18/);
});
