import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const store = await readFile(new URL("../public/assets/store.js", import.meta.url), "utf8");
const worker = await readFile(new URL("../public/service-worker.js", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

test("storefront restores a recent public catalogue before trying the network", () => {
  assert.match(store, /CATALOG_CACHE_KEY\s*=\s*"lamsa_public_catalog_v1"/);
  assert.match(store, /function readCachedCatalog\(/);
  assert.match(store, /const cachedCatalog = readCachedCatalog\(\)/);
  assert.match(store, /applyCatalog\(productData, categoryData, zoneData\)/);
});

test("slow store requests have bounded timeouts and do not submit orders offline", () => {
  assert.match(store, /async function fetchWithTimeout\(/);
  assert.match(store, /if \(!navigator\.onLine\) return setCheckoutMessage/);
  assert.match(store, /fetchWithTimeout\(API\.orders,[\s\S]*?15000\)/);
  assert.match(store, /lamsa_checkout_draft_session/);
});

test("service worker caches the district list and installs shell assets independently", () => {
  assert.match(worker, /lamsa-shell-v18/);
  assert.match(worker, /"\/data\/districts\.json"/);
  assert.match(worker, /Promise\.allSettled\(APP_SHELL\.map\(path => cache\.add\(path\)\)\)/);
  assert.match(worker, /caches\.match\(cacheKey\)\) \|\| caches\.match\("\/offline\.html"\)/);
});

test("offline notice is present in the storefront document", () => {
  assert.match(html, /id="connectionNotice"/);
});
