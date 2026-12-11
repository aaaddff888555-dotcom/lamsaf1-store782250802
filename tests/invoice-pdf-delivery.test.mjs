import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const get = file => readFile(path.join(root, file), "utf8");

test("order status prepares an owner-approved Arabic WhatsApp message and never sends automatically", async () => {
  const orders = await get("netlify/functions/orders.mjs");
  const admin = await get("public/assets/admin.js");
  assert.match(orders, /manualMessage/);
  assert.match(orders, /requiresOwnerApproval:true/);
  assert.match(orders, /automaticSend:false/);
  assert.match(orders, /فاتورتك الخاصة بصيغة PDF/);
  assert.match(orders, /اسم المندوب:/);
  assert.match(orders, /شكراً لاختيارك متجر لمسة/);
  assert.doesNotMatch(orders, /deliverInvoiceForOrder\(/);
  assert.match(admin, /هل توافق على فتح محادثة واتساب مع العميل؟ لن تُرسل الرسالة تلقائياً/);
  assert.match(admin, /window\.location\.href = m\.whatsappUrl/);
  assert.doesNotMatch(orders, /sendWhatsAppTemplate\(\(data\.customer/);
});

test("PDF link is signed for the exact order and served as a private PDF", async () => {
  const orders = await get("netlify/functions/orders.mjs");
  const pdf = await get("netlify/functions/invoice-pdf.mjs");
  assert.match(orders, /lamsa-invoice-pdf:v1:/);
  assert.match(pdf, /verifyToken/);
  assert.match(pdf, /application\/pdf/);
  assert.match(pdf, /NotoKufiArabic-Regular\.ttf/);
  assert.match(pdf, /order_items\(product_name,item_number,color,quantity,unit_price,line_total\)/);
});

test("delivery drivers have an admin list and must be selected before dispatch", async () => {
  const admin = await get("public/assets/admin.js");
  const owner = await get("public/owner.html");
  const orders = await get("netlify/functions/orders.mjs");
  assert.match(owner, /data-tab="driversTab"/);
  assert.match(owner, /id="deliveryDriversList"/);
  assert.match(admin, /loadDeliveryDrivers/);
  assert.match(orders, /اختر المندوب قبل تحويل الطلب/);
  assert.match(orders, /delivery_driver_name/);
});
