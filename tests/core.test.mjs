import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import ordersHandler, { buildOrderMessage } from "../netlify/functions/orders.mjs";
import adminAuthHandler from "../netlify/functions/admin-auth.mjs";
import { verifySession } from "../netlify/functions/_shared/auth.mjs";
import productsHandler from "../netlify/functions/products.mjs";
import adminFinanceHandler from "../netlify/functions/admin-finance.mjs";
import adminCustomersHandler from "../netlify/functions/admin-customers.mjs";
import orderTrackingHandler from "../netlify/functions/order-tracking.mjs";
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function restoreEnvironment() {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  globalThis.fetch = originalFetch;
}

test.afterEach(restoreEnvironment);

test("public product catalogue supports bounded pagination without changing the legacy response", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).includes("/rest/v1/products?")) return Response.json([{ id: "color-1", item_number: "LM-RED", name: "قماش", category: "صيفي", price: 1200, color: "أحمر", stock_qty: 4, status: "available" }]);
    if (String(url).includes("/rest/v1/active_product_promotions?")) return Response.json([]);
    if (String(url).includes("/rest/v1/product_color_variants?")) return Response.json([]);
    throw new Error("unexpected request");
  };
  const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products?limit=25&offset=50"));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.match(requested[0], /limit=25&offset=50$/);
  assert.deepEqual(data.pagination, { limit: 25, offset: 50, hasMore: false });
  assert.equal(data.products[0].color, "أحمر");
});

test("product pagination rejects oversized or malformed page requests", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json([]); };
  const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products?limit=101&offset=0"));
  const data = await response.json();
  assert.equal(response.status, 400);
  assert.match(data.error, /الحد الأقصى 100/);
  assert.equal(calls, 0);
});

test("public order endpoint persists through RPC before returning a WhatsApp link", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  let rpcCalls = 0;
  globalThis.fetch = async (url, options) => {
    rpcCalls += 1;
    if (String(url).includes("/rest/v1/order_tracking_access?")) return new Response(null, { status: 201 });
    assert.match(String(url), /\/rest\/v1\/rpc\/create_lamsa_order$/);
    const body = JSON.parse(options.body);
    assert.equal(body.p_items[0].quantity, 2);
    assert.equal("price" in body.p_items[0], false);
    return Response.json({
      id: "00000000-0000-4000-8000-000000000001",
      order_number: 1001,
      status: "طلبات جديدة",
      subtotal: 1998,
      delivery_fee: 1000,
      total: 2748,
      item_count: 2,
      customer: { full_name: "عميل اختبار", phone: "777123456", governorate: "أمانة العاصمة", district: "التحرير", detailed_address: "شارع تجريبي" },
      items: [{ item_number: "LM-1", name: "قماش اختبار", color: "أسود", image_url: "https://ik.imagekit.io/demo/main.jpg", image_secondary_url: "https://ik.imagekit.io/demo/secondary.jpg", quantity: 2, unit_price: 999 }],
    });
  };
  const request = new Request("https://lamsa.invalid/.netlify/functions/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotency_key: "00000000-0000-4000-8000-000000000001",
      customer: { full_name: "عميل اختبار", phone: "777123456", governorate: "أمانة العاصمة", district: "التحرير", detailed_address: "شارع تجريبي" },
      items: [{ product_id: "product-1", quantity: 2 }],
    }),
  });
  const response = await ordersHandler(request);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(rpcCalls, 2);
  assert.equal(data.order.orderNumber, 1001);
  assert.match(data.trackingUrl, /\/track\.html\?token=/);
  const url = new URL(data.whatsappUrl);
  assert.equal(url.hostname, "wa.me");
  const message = url.searchParams.get("text");
  assert.match(message, /رقم الطلب: 1001/);
  assert.match(message, /رابط متابعة الطلب الخاص:/);
  assert.ok(message.includes("رابط المنتج: https://lamsa.invalid/?product=LM-1"));
  assert.equal(/imagekit|رابط الصورة الرئيسية|main\.jpg|secondary\.jpg/.test(message), false);
  assert.match(message, /إجمالي عدد القطع: 2/);
  assert.match(message, /سعر القطعة: 999 ريال يمني/); // the customer message includes the actual unit price.
  assert.doesNotMatch(message, /3\.25|ياردة|المخزون/);
});



test("product upsert rejects a sellable product that lacks two separate HTTPS images", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub:"lamsa-owner",email:"owner@example.com",exp:Date.now()+60_000,jti:"product-image-session" })).toString("base64url");
  const signature = createHmac("sha256",process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let upsertCalls=0;
  globalThis.fetch = async url => {
    if (String(url).includes("/admin_sessions?")) return Response.json([{jti:"product-image-session",owner_email:"owner@example.com",expires_at:new Date(Date.now()+60_000).toISOString(),revoked_at:null}]);
    if (String(url).includes("/owner_permissions?")) return Response.json([{owner_email:"owner@example.com"}]);
    if (String(url).includes("/rpc/upsert_lamsa_product")) { upsertCalls++; return Response.json({}); }
    throw new Error("unexpected request");
  };
  const invalidProducts = [
    { name:"قماش اختبار",price:1000,stockQty:2,mainImage:"https://ik.imagekit.io/demo/main.jpg",zoomImage:"" },
    { name:"قماش اختبار",price:1000,stockQty:2,mainImage:"https://ik.imagekit.io/demo/main.jpg",zoomImage:"https://ik.imagekit.io/demo/main.jpg" },
  ];
  for (const product of invalidProducts) {
    const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products", {
      method:"POST", headers:{authorization:`Bearer ${payload}.${signature}`,"content-type":"application/json"},
      body:JSON.stringify({action:"upsert",product})
    }));
    const data=await response.json();
    assert.equal(response.status,400);
    assert.match(data.error,/صورتين/);
  }
  assert.equal(upsertCalls,0);
});

test("WhatsApp order message includes product links and never includes product image URLs", () => {
  const message = buildOrderMessage({ full_name: "اختبار", phone: "777123456", governorate: "صنعاء", district: "معين", detailed_address: "شارع الاختبار" }, {
    order_number: 88, item_count: 2, delivery_fee: 1000, total: 1750,
    items: [
      { name: "صنف بصورة رئيسية", item_number: "A-1", image_url: "https://images.example.com/main.jpg", image_secondary_url: "https://images.example.com/secondary.jpg", quantity: 1 },
      { name: "صنف برابط غير آمن", item_number: "A-2", image_url: "http://images.example.com/old.jpg", quantity: 1 },
    ],
  });
  assert.ok(message.includes("رابط المنتج: https://example.invalid/?product=A-1"));
  assert.ok(message.includes("رابط المنتج: https://example.invalid/?product=A-2"));
  assert.equal(/imagekit|رابط الصورة الرئيسية|main\.jpg|secondary\.jpg/.test(message), false);
});

test("public order endpoint does not return a WhatsApp link when database persistence fails", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  globalThis.fetch = async () => Response.json({ message: "product_unavailable" }, { status: 400 });
  const request = new Request("https://lamsa.invalid/.netlify/functions/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotency_key: "00000000-0000-4000-8000-000000000002",
      customer: { full_name: "عميل اختبار", phone: "777123456", governorate: "أمانة العاصمة", district: "التحرير", detailed_address: "شارع تجريبي" },
      items: [{ product_id: "product-1", quantity: 2 }],
    }),
  });
  const response = await ordersHandler(request);
  const data = await response.json();
  assert.equal(response.status, 409);
  assert.equal(data.whatsappUrl, undefined);
});

test("owner session requires a valid signature, an active DB session and an enabled owner", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const secret = process.env.LAMSA_SESSION_SECRET;
  const payload = Buffer.from(JSON.stringify({
    sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "test-session-id",
  })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  const request = new Request("https://lamsa.invalid", { headers: { authorization: `Bearer ${payload}.${signature}` } });
  globalThis.fetch = async (url) => {
    if (String(url).includes("/admin_sessions?")) return Response.json([{ jti: "test-session-id", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (String(url).includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com" }]);
    throw new Error("unexpected request");
  };
  const session = await verifySession(request);
  assert.equal(session.email, "owner@example.com");
});

test("guest order tracking validates an unguessable token and returns no customer private fields", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  const token = "A".repeat(43);
  const hash = createHash("sha256").update(token).digest("hex");
  let reads = 0;
  globalThis.fetch = async url => {
    reads += 1;
    if (String(url).includes("/order_tracking_access?")) {
      assert.ok(String(url).includes(hash));
      return Response.json([{ order_id: "00000000-0000-4000-8000-000000000010", expires_at: new Date(Date.now()+60_000).toISOString() }]);
    }
    if (String(url).includes("/orders?")) return Response.json([{
      id: "00000000-0000-4000-8000-000000000010", order_number: 1001, status: "طلبات جديدة", total: 2250,
      order_items: [{ product_name: "ريتشِي أسود", color: "أسود", quantity: 1, line_total: 1500 }],
      order_status_history: [{ new_status: "طلبات جديدة", changed_at: new Date().toISOString() }]
    }]);
    throw new Error("unexpected request");
  };
  // Track endpoint hashes with SHA-256; the stub checks the request has a token digest.
  const request = new Request(`https://lamsa.invalid/.netlify/functions/order-tracking?token=${token}`);
  const response = await orderTrackingHandler(request);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.order.order_number, 1001);
  assert.equal(data.order.order_items[0].color, "أسود");
  assert.equal("customers" in data.order, false);
  assert.equal("phone" in data.order, false);
  assert.equal(reads, 2);
});

test("guest order tracking rejects malformed tokens before contacting the database", async () => {
  let reads = 0;
  globalThis.fetch = async () => { reads += 1; throw new Error("should not fetch"); };
  const response = await orderTrackingHandler(new Request("https://lamsa.invalid/.netlify/functions/order-tracking?token=123"));
  assert.equal(response.status, 400);
  assert.equal(reads, 0);
});

test("disabled owner permission invalidates an otherwise signed session", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "test-session-id" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  const request = new Request("https://lamsa.invalid", { headers: { authorization: `Bearer ${payload}.${signature}` } });
  globalThis.fetch = async (url) => String(url).includes("/admin_sessions?")
    ? Response.json([{ jti: "test-session-id", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }])
    : Response.json([]);
  assert.equal(await verifySession(request), null);
});


test("owner login verifies the configured PIN server-side and checks the owner permission", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_ADMIN_EMAIL = "owner@example.com";
  process.env.LAMSA_ADMIN_PIN = "779702132777";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  delete process.env.LAMSA_ADMIN_PASSWORD_HASH;
  delete process.env.LAMSA_ADMIN_CODE_HASH;
  let authCalls = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/token?grant_type=password")) {
      authCalls += 1;
      assert.equal(JSON.parse(options.body).email, "owner@example.com");
      return Response.json({ user: { email: "owner@example.com" } });
    }
    if (target.includes("/rest/v1/rpc/lamsa_allow_admin_attempt")) return Response.json(true);
    if (target.includes("/rest/v1/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com", enabled: true, role: "owner" }]);
    if (target.includes("/rest/v1/admin_sessions")) return new Response(null, { status: 201 });
    if (target.endsWith("/admin_audit_logs")) return new Response(null, { status: 201 });
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await adminAuthHandler(new Request("https://lamsa.invalid/.netlify/functions/admin-auth", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin: "779702132777" }),
  }));
  const data = await response.json();
  assert.equal(authCalls, 0);
  assert.equal(response.status, 200);
  assert.equal(typeof data.sessionToken, "string");
});


test("owner can create a manual invoice through the same server-side order and coupon validation RPC", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "manual-invoice-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let orderRpcCalls = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{ jti: "manual-invoice-session", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com", enabled: true, role: "owner" }]);
    if (target.endsWith("/admin_audit_logs")) return new Response(null, { status: 201 });
    if (target.endsWith("/rpc/create_lamsa_order")) {
      orderRpcCalls += 1;
      const body = JSON.parse(options.body);
      assert.equal(body.p_coupon_code, "VALID10");
      assert.equal(body.p_customer.full_name, "عميل يدوي");
      assert.deepEqual(body.p_items, [{ product_id: "product-1", quantity: 2 }]);
      return Response.json({ id: "manual-order-id", order_number: 1002, status: "طلبات جديدة", subtotal: 2000, discount_amount: 200, delivery_fee: 1000, total: 2550, customer: body.p_customer });
    }
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await ordersHandler(new Request("https://lamsa.invalid/.netlify/functions/orders", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${payload}.${signature}` },
    body: JSON.stringify({ action: "admin_create", customer: { full_name: "عميل يدوي", phone: "777123456", governorate: "أمانة العاصمة", district: "التحرير", detailed_address: "شارع الاختبار" }, items: [{ product_id: "product-1", quantity: 2 }], coupon_code: "VALID10" }),
  }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(orderRpcCalls, 1);
  assert.equal(data.order.orderNumber, 1002);
  assert.equal(data.whatsappUrl, undefined);
});

test("manual invoice creation requires an authenticated owner", async () => {
  const response = await ordersHandler(new Request("https://lamsa.invalid/.netlify/functions/orders", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "admin_create", customer: {}, items: [] }),
  }));
  assert.equal(response.status, 401);
});

test("owner coupon checker validates current coupon settings and returns the exact discount", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "coupon-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{ jti: "coupon-session", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com", enabled: true, role: "owner" }]);
    if (target.includes("/discount_coupons?")) return Response.json([{ id: "coupon-id", code: "VALID10", discount_type: "percentage", discount_value: 10, min_order_amount: 1000, max_uses: 5, used_count: 2, starts_at: null, expires_at: new Date(Date.now() + 86_400_000).toISOString(), active: true }]);
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await (await import("../netlify/functions/admin-finance.mjs")).default(new Request("https://lamsa.invalid/.netlify/functions/admin-finance?action=validate_coupon&code=VALID10&subtotal=2000", { headers: { authorization: `Bearer ${payload}.${signature}` } }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.valid, true);
  assert.equal(data.discount_amount, 200);
  assert.equal(data.total_after_discount, 1800);
});


test("archived product list is restricted to an authenticated owner", async () => {
  let databaseCalls = 0;
  globalThis.fetch = async () => { databaseCalls += 1; return Response.json([]); };
  const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products?archived=true"));
  assert.equal(response.status, 401);
  assert.equal(databaseCalls, 0);
});

test("permanent product deletion is blocked when historical orders reference the product", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const jti = "archive-delete-session";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let deleteCalls = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{ jti, owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com", role: "owner", enabled: true }]);
    if (target.includes("/rest/v1/products?") && !options.method) return Response.json([{ id: "archived-product", deleted_at: "2026-11-01T00:00:00Z" }]);
    if (target.includes("/rest/v1/order_items?")) return Response.json([{ id: "historical-order-item" }]);
    if (target.includes("/rest/v1/inventory_movements?")) return Response.json([]);
    if (options.method === "DELETE") deleteCalls += 1;
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products?id=archived-product&permanent=true", {
    method: "DELETE", headers: { authorization: `Bearer ${payload}.${signature}` },
  }));
  const data = await response.json();
  assert.equal(response.status, 409);
  assert.match(data.error, /مرتبط بطلبات/);
  assert.equal(deleteCalls, 0);
});


test("owner receipt correction uses the audited database RPC and records the acting owner", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({
    sub: "lamsa-owner", email: "owner@example.com",
    exp: Date.now() + 60_000, jti: "receipt-edit-session",
  })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let rpcBody;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{
      jti: "receipt-edit-session", owner_email: "owner@example.com",
      expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null,
    }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com", enabled: true }]);
    if (target.includes("/rpc/update_lamsa_payment_receipt")) {
      rpcBody = JSON.parse(options.body);
      return Response.json({ id: "receipt-1", amount: 1250 }, { status: 200 });
    }
    if (target.endsWith("/admin_audit_logs")) return new Response(null, { status: 201 });
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await adminFinanceHandler(new Request("https://lamsa.invalid/.netlify/functions/admin-finance", {
    method: "POST",
    headers: { authorization: `Bearer ${payload}.${signature}`, "content-type": "application/json" },
    body: JSON.stringify({
      action: "receipt_update", receipt_id: "receipt-1", amount: 1250,
      payment_method: "تحويل", reference_note: "تصحيح رقم الحوالة",
    }),
  }));
  assert.equal(response.status, 200);
  assert.equal(rpcBody.p_receipt_id, "receipt-1");
  assert.equal(rpcBody.p_amount, 1250);
  assert.equal(rpcBody.p_actor_email, "owner@example.com");
});

test("historical employee sessions are rejected because only the owner may administer the store", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "warehouse@example.com", exp: Date.now() + 60_000, jti: "staff-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  globalThis.fetch = async url => {
    if (String(url).includes("/admin_sessions?")) return Response.json([{ jti: "staff-session", owner_email: "warehouse@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (String(url).includes("/owner_permissions?")) return Response.json([]);
    throw new Error(`unexpected request: ${url}`);
  };
  const session = await verifySession(new Request("https://lamsa.invalid", { headers: { authorization: `Bearer ${payload}.${signature}` } }));
  assert.equal(session, null);
});

test("legacy employee cannot update inventory or enter the owner API", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "warehouse@example.com", exp: Date.now() + 60_000, jti: "warehouse-stock-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  globalThis.fetch = async url => {
    if (String(url).includes("/admin_sessions?")) return Response.json([{ jti: "warehouse-stock-session", owner_email: "warehouse@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (String(url).includes("/owner_permissions?")) return Response.json([]);
    throw new Error(`unexpected request: ${url}`);
  };
  const response = await productsHandler(new Request("https://lamsa.invalid/.netlify/functions/products", {
    method: "POST", headers: { authorization: `Bearer ${payload}.${signature}`, "content-type": "application/json" },
    body: JSON.stringify({ action: "stock_update", id: "product-stock-1", stock_qty: 12 }),
  }));
  assert.equal(response.status, 401);
});

test("legacy employee cannot read customer orders after the owner-only access change", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "sales@example.com", exp: Date.now() + 60_000, jti: "sales-orders-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  globalThis.fetch = async url => {
    if (String(url).includes("/admin_sessions?")) return Response.json([{ jti: "sales-orders-session", owner_email: "sales@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (String(url).includes("/owner_permissions?")) return Response.json([]);
    throw new Error(`unexpected request: ${url}`);
  };
  const response = await ordersHandler(new Request("https://lamsa.invalid/.netlify/functions/orders", { headers: { authorization: `Bearer ${payload}.${signature}` } }));
  assert.equal(response.status, 401);
});

test("receipt deletion uses the audited database procedure and logs the administrator", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "receipt-delete-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let rpcPayload;
  let auditPayload;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{ jti: "receipt-delete-session", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com" }]);
    if (target.endsWith("/rpc/delete_lamsa_payment_receipt")) { rpcPayload = JSON.parse(options.body); return Response.json({ ok: true, receipt_id: "receipt-2", order_id: "order-2" }); }
    if (target.endsWith("/admin_audit_logs")) { auditPayload = JSON.parse(options.body); return new Response(null, { status: 201 }); }
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await adminFinanceHandler(new Request("https://lamsa.invalid/.netlify/functions/admin-finance", {
    method: "POST", headers: { authorization: `Bearer ${payload}.${signature}`, "content-type": "application/json" },
    body: JSON.stringify({ action: "receipt_delete", receipt_id: "receipt-2" }),
  }));
  assert.equal(response.status, 200);
  assert.equal(rpcPayload.p_receipt_id, "receipt-2");
  assert.equal(rpcPayload.p_actor_email, "owner@example.com");
  assert.equal(auditPayload.entity_type, "payment_receipt");
  assert.equal(auditPayload.actor_email, "owner@example.com");
});

test("owner can update a customer file and the update is audited", async () => {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.LAMSA_SESSION_SECRET = "test-session-secret-at-least-32-characters";
  const payload = Buffer.from(JSON.stringify({ sub: "lamsa-owner", email: "owner@example.com", exp: Date.now() + 60_000, jti: "customer-update-session" })).toString("base64url");
  const signature = createHmac("sha256", process.env.LAMSA_SESSION_SECRET).update(payload).digest("base64url");
  let customerPayload;
  let auditPayload;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/admin_sessions?")) return Response.json([{ jti: "customer-update-session", owner_email: "owner@example.com", expires_at: new Date(Date.now() + 60_000).toISOString(), revoked_at: null }]);
    if (target.includes("/owner_permissions?")) return Response.json([{ owner_email: "owner@example.com" }]);
    if (target.includes("/rest/v1/customers?id=eq.")) { customerPayload = JSON.parse(options.body); return Response.json([{ id: "customer-1", ...customerPayload }]); }
    if (target.endsWith("/admin_audit_logs")) { auditPayload = JSON.parse(options.body); return new Response(null, { status: 201 }); }
    throw new Error(`unexpected request: ${target}`);
  };
  const response = await adminCustomersHandler(new Request("https://lamsa.invalid/.netlify/functions/admin-customers", {
    method: "PATCH", headers: { authorization: `Bearer ${payload}.${signature}`, "content-type": "application/json" },
    body: JSON.stringify({ id: "customer-1", customer: { full_name: "عميل تم تحديثه", phone: "777123456", alternate_phone: "777654321", email: "client@example.com", governorate: "أمانة العاصمة", district: "التحرير", detailed_address: "شارع تجريبي", notes: "ملاحظة" } }),
  }));
  assert.equal(response.status, 200);
  assert.equal(customerPayload.full_name, "عميل تم تحديثه");
  assert.equal(Object.hasOwn(customerPayload, "email"), false);
  assert.equal(auditPayload.entity_type, "customer");
  assert.equal(auditPayload.actor_email, "owner@example.com");
});


test("ZTE 3.3.1 uses administrator-confirmed stock reservations and atomic discount RPC", async () => {
  const fs = await import("node:fs/promises");
  const schema = await fs.readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  const migration = await fs.readFile(new URL("../supabase/migrations/20261203_zte_331_inventory_finance_hardening.sql", import.meta.url), "utf8");
  const endpoint = await fs.readFile(new URL("../netlify/functions/admin-finance.mjs", import.meta.url), "utf8");
  assert.match(schema, /if p_new_status = 'تم التأكيد'.*?reserved_qty=reserved_qty\+v_item\.qty/s);
  assert.match(schema, /if p_new_status = 'ملغي'.*?reserved_qty=reserved_qty-v_item\.qty/s);
  assert.match(schema, /update_lamsa_order_discount/);
  assert.match(migration, /add column if not exists reserved_qty/);
  assert.match(migration, /update_lamsa_order_discount/);
  assert.match(endpoint, /supabaseRpc\("update_lamsa_order_discount"/);
  assert.doesNotMatch(endpoint, /orders\?id=eq\.\$\{encodeURIComponent\(orderId\)\}.*PATCH/s);
});


test("WhatsApp order summary preserves typed governorate and item-level promotion/coupon amounts", () => {
  const message = buildOrderMessage({ full_name: "عميل", phone: "777123456", governorate: "إب", district: "الظهار", detailed_address: "شارع تجريبي" }, {
    order_number: 1003, item_count: 3, subtotal: 13500, promotion_discount_amount: 2000, coupon_discount_amount: 500, discount_amount: 2500, delivery_fee: 1750, total: 12750,
    items: [{ name: "قماش تجريبي", item_number: "LAM-1", color: "أبيض", image_url: "https://ik.imagekit.io/demo/white.jpg", quantity: 3, original_unit_price: 4500, unit_price: 3833, line_total: 11499 }],
  });
  assert.match(message, /المحافظة: إب/);
  assert.match(message, /المديرية: الظهار/);
  assert.match(message, /السعر قبل الخصم: 4,500/);
  assert.match(message, /السعر بعد الخصم: 3,833/);
  assert.match(message, /خصومات العروض: 2,000/);
  assert.match(message, /خصم الكوبون: 500/);
  assert.match(message, /عدد المنتجات المختلفة: 1/);
  assert.match(message, /عدد أسطر المنتجات والألوان: 1/);
});


import experienceAdminHandler from "../netlify/functions/experience-admin.mjs";
import customerHubHandler from "../netlify/functions/customer-hub.mjs";
import aiAssistantHandler from "../netlify/functions/ai-assistant.mjs";

test("experience administration rejects unauthenticated access", async () => {
  const response = await experienceAdminHandler(new Request("https://lamsa.invalid/.netlify/functions/experience-admin?action=overview"));
  assert.equal(response.status, 401);
});

test("guest customer hub rejects malformed tracking tokens before database access", async () => {
  const response=await customerHubHandler(new Request("https://lamsa.invalid/.netlify/functions/customer-hub?token=short"));
  assert.equal(response.status,404);
  assert.match(await response.text(),/رابط المتابعة/);
});

test("AI assistant endpoint is disabled by store owner requirements", async () => {
  const response=await aiAssistantHandler(new Request("https://lamsa.invalid/.netlify/functions/ai-assistant",{method:"POST"}));
  assert.equal(response.status,410);
});

test("3.6 experience migration is additive and protects all new feature tables", async () => {
  const migration = await (await import("node:fs/promises")).readFile(new URL("../supabase/migrations/20261210_experience_features.sql", import.meta.url), "utf8");
  for (const table of ["customer_chat_threads","customer_chat_messages","customer_push_subscriptions","loyalty_accounts","loyalty_transactions","homepage_settings","product_color_variants","customer_analytics_events","feature_usage_daily","visual_search_logs"]) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}`));
    assert.match(migration, new RegExp(`'${table}'`));
  }
  assert.match(migration, /lamsa_adjust_loyalty_points/);
  assert.doesNotMatch(migration, /drop table\s+public\./i);
});


test("3.9.2 promotion pricing is controlled independently from storefront visibility", async () => {
  const sql = await (await import("node:fs/promises")).readFile(new URL("../supabase/migrations/20261210_promotion_controls_homepage_sections.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists apply_discount boolean not null default true/);
  assert.match(sql, /p\.apply_discount=true/);
  assert.match(sql, /p\.show_on_store, p\.apply_discount/);
  assert.match(sql, /and other_p\.apply_discount=true/);
});

test("promotion controls support separate activate, pause, hide and show operations", async () => {
  const api = await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/promotions.mjs", import.meta.url), "utf8");
  for (const state of ["activate", "pause", "hide", "show", "allow_hidden_discount", "deny_hidden_discount"]) assert.ok(api.includes(`"${state}"`));
  assert.match(api, /supabaseRpc\("set_lamsa_promotion_state"/);
  const sql = await (await import("node:fs/promises")).readFile(new URL("../supabase/migrations/20261210_promotion_controls_homepage_sections.sql", import.meta.url), "utf8");
  assert.match(sql, /create or replace function public\.set_lamsa_promotion_state/);
  assert.match(sql, /promotion_overlap/);
});

test("homepage section manager persists ordering, scheduling, visibility, banner links and selected products", async () => {
  const admin = await (await import("node:fs/promises")).readFile(new URL("../public/assets/admin.js", import.meta.url), "utf8");
  const renderer = await (await import("node:fs/promises")).readFile(new URL("../public/assets/store-extras.js", import.meta.url), "utf8");
  for (const token of ["saveHomepageSections", "data-section-enabled", "data-section-start", "data-section-end", "data-section-file", "data-section-products", "data-section-delete"]) assert.ok(admin.includes(token));
  for (const token of ["isInSchedule", "target_type", "product_ids", "custom-home-section"]) assert.ok(renderer.includes(token));
});

test("fresh schema snapshots include the latest promotion controls migration", async () => {
  const fs = await import("node:fs/promises");
  const root = await fs.readFile(new URL("../schema.sql", import.meta.url), "utf8");
  const supabase = await fs.readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  assert.equal(root, supabase);
  assert.match(root, /Lamsa 3\.9\.2: explicit promotion pricing\/display controls/);
});

test("3.9.4 adds color-specific moderated verified reviews and privacy-safe campaign attribution", async () => {
  const fs = await import("node:fs/promises");
  const migration = await fs.readFile(new URL("../supabase/migrations/20261210_reviews_seo_campaign_attribution.sql", import.meta.url), "utf8");
  assert.match(migration, /order_item_id uuid not null references public\.order_items\(id\)/);
  assert.match(migration, /variant_id uuid references public\.product_color_variants\(id\)/);
  assert.match(migration, /moderation_status text not null default 'pending'/);
  assert.match(migration, /unique\(order_item_id\)/);
  assert.match(migration, /public_product_review_summary/);
  assert.match(migration, /campaign_attribution_events/);
  assert.match(migration, /revoke all on table public\.product_reviews from public, anon, authenticated/);
});

test("3.9.4 keeps guest checkout public while admin and API responses remain private", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const owner = await fs.readFile(new URL("../public/owner.html", import.meta.url), "utf8");
  const netlify = await fs.readFile(new URL("../netlify.toml", import.meta.url), "utf8");
  const sw = await fs.readFile(new URL("../public/service-worker.js", import.meta.url), "utf8");
  assert.match(html, /checkoutForm/);
  assert.match(owner, /noindex,nofollow,noarchive/);
  assert.match(html, /rel="canonical"/);
  assert.match(netlify, /Cache-Control = "no-store, private"/);
  assert.match(sw, /url\.pathname\.startsWith\("\/.netlify\/functions\/"\)/);
  assert.match(sw, /owner\.html/);
});


test("3.9.9 notification and campaign migration is additive, private and idempotent", async () => {
  const sql=await (await import("node:fs/promises")).readFile(new URL("../supabase/migrations/20261210_399_notifications_catalog_coupons_campaigns.sql",import.meta.url),"utf8");
  for(const table of ["product_categories","discount_coupon_targets","customer_order_notifications","marketing_campaign_messages","customer_order_push_subscriptions"]) assert.match(sql,new RegExp(`create table if not exists public\.${table}`));
  assert.match(sql,/alter table public\.customer_push_subscriptions add column if not exists order_id/);
  assert.match(sql,/order_updates_consent boolean not null default false/);
  assert.match(sql,/marketing_consent boolean not null default false/);
  assert.match(sql,/on conflict\(dedupe_key\) do nothing/);
  assert.match(sql,/revoke all on public\.product_categories,public\.discount_coupon_targets,public\.customer_order_notifications,public\.marketing_campaign_messages from public,anon,authenticated/);
  assert.doesNotMatch(sql,/drop table\s+public\./i);
});

test("guest customer hub binds push subscriptions to a verified order tracking token", async () => {
  const source=await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/customer-hub.mjs",import.meta.url),"utf8");
  assert.match(source,/order_tracking_access/);
  assert.match(source,/token_hash=eq/);
  assert.match(source,/order_updates_consent!==true/);
  assert.match(source,/order_id:order\.id/);
  assert.match(source,/customer_id:order\.customer_id/);
  assert.doesNotMatch(source,/customer_push_subscriptions\?on_conflict=endpoint[\s\S]{0,250}body:JSON\.stringify\(\{endpoint:subscription\.endpoint,subscription,enabled:true/);
});

test("marketing push campaign worker only targets explicitly opted-in devices", async () => {
  const source=await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/dispatch-order-push.mjs",import.meta.url),"utf8");
  assert.match(source,/marketing_campaign_messages/);
  assert.match(source,/marketing_consent=is\.true/);
  assert.match(source,/status=eq\.scheduled/);
  assert.match(source,/notification_delivery_log/);
  assert.match(source,/schedule:"\*\/2 \* \* \* \*"/);
});

test("public customer push subscriptions cannot be registered without order ownership proof", async () => {
  const source=await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/push-subscriptions.mjs",import.meta.url),"utf8");
  assert.match(source,/return json\(\{error:"لأمان العميل، لا يمكن الاشتراك العام/);
});


test("3.9.9 product multi-category selection is persisted through a server-only RPC and displayed to the storefront", async () => {
  const source=await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/products.mjs",import.meta.url),"utf8");
  const store=await (await import("node:fs/promises")).readFile(new URL("../public/assets/store.js",import.meta.url),"utf8");
  assert.match(source,/product_categories\?select=product_id,categories\(name\)/);
  assert.match(source,/lamsa_set_product_categories/);
  assert.match(source,/Array\.isArray\(p\.categoryIds\)/);
  assert.match(store,/Array\.isArray\(p\.categories\)\?p\.categories:\[p\.category\]/);
});

test("3.9.9 order tracking consent can be independently updated and remains unselected by default", async () => {
  const html=await (await import("node:fs/promises")).readFile(new URL("../public/track.html",import.meta.url),"utf8");
  const api=await (await import("node:fs/promises")).readFile(new URL("../netlify/functions/customer-hub.mjs",import.meta.url),"utf8");
  assert.match(html,/id="orderPushConsent"/);
  assert.match(html,/id="marketingPushConsent"/);
  assert.doesNotMatch(html,/id="orderPushConsent"[^>]*checked/);
  assert.match(api,/body\.action==="push-preferences"/);
  assert.match(api,/marketing_consent:marketingConsent/);
});
