import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import PDFDocument from "pdfkit";
import { supabaseFetch } from "./_shared/supabase.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const clean = (v, max = 240) => String(v ?? "").replace(/[<>]/g, "").trim().slice(0, max);
const money = n => `${Number(n || 0).toLocaleString("en-US")} ريال يمني`;

function verifyToken(token) {
  const secret = process.env.LAMSA_SESSION_SECRET || "";
  if (secret.length < 32 || !token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [orderId, expiresText, signature] = parts;
  if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^\d{10}$/.test(expiresText)) return null;
  const expires = Number(expiresText);
  if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000)) return null;
  const expected = createHmac("sha256", secret).update(`lamsa-invoice-pdf:v1:${orderId}:${expiresText}`).digest("base64url");
  const a = Buffer.from(signature); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return orderId;
}

async function renderPdf(order) {
  const regular = await readFile(path.join(here, "assets", "NotoKufiArabic-Regular.ttf"));
  const bold = await readFile(path.join(here, "assets", "NotoKufiArabic-Bold.ttf"));
  const logo = path.join(here, "assets", "lamsa-original-logo.png");
  const invoice = Array.isArray(order.sales_invoices) ? order.sales_invoices[0] : order.sales_invoices;
  const customer = Array.isArray(order.customers) ? order.customers[0] : order.customers;
  const items = Array.isArray(order.order_items) ? order.order_items : [];
  const paidAmount = (Array.isArray(order.payment_receipts) ? order.payment_receipts : []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const doc = new PDFDocument({ size: "A4", margin: 38, compress: true, info: { Title: `فاتورة متجر لمسة ${invoice?.invoice_number || order.order_number}`, Author: "متجر لمسة للأقمشة الرجالية" } });
  const chunks = [];
  doc.on("data", chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("Arabic", regular).registerFont("ArabicBold", bold);
  const gold = "#A77B2D";
  try { doc.image(logo, 475, 35, { fit: [78, 78], align: "right" }); } catch { /* Logo is optional if the source asset is unavailable. */ }
  doc.font("ArabicBold").fontSize(17).fillColor(gold).text("متجر لمسة للأقمشة الرجالية", 38, 42, { width: 420, align: "right", features: ["rtla", "rlig", "calt"] });
  doc.font("Arabic").fontSize(9).fillColor("#555555").text("LAMSA MEN'S FABRICS STORE", 38, 70, { width: 420, align: "right" });
  doc.moveTo(38, 112).lineTo(557, 112).lineWidth(2).strokeColor(gold).stroke();
  doc.font("ArabicBold").fontSize(15).fillColor("#171717").text("فاتورة مبيعات", 38, 126, { width: 519, align: "right", features: ["rtla", "rlig", "calt"] });
  const invoiceNo = `INV-${invoice?.invoice_number || order.order_number}`;
  const fields = [
    [`رقم الفاتورة: ${invoiceNo}`, `رقم الطلب: ${order.order_number}`],
    [`تاريخ الإصدار: ${new Date(invoice?.created_at || order.created_at).toLocaleDateString("ar-YE")}`, `حالة السداد: ${paidAmount >= Number(order.total || 0) ? "مدفوع" : paidAmount > 0 ? "مدفوع جزئياً" : "غير مدفوع"}`],
    [`اسم العميل: ${clean(customer?.full_name)}`, `الهاتف: ${clean(customer?.phone, 32)}`],
    [`المحافظة: ${clean(customer?.governorate)}`, `المديرية: ${clean(customer?.district)}`],
  ];
  let y = 158;
  for (const [right, left] of fields) {
    doc.font("Arabic").fontSize(9).fillColor("#222222");
    doc.text(right, 300, y, { width: 257, align: "right", features: ["rtla", "rlig", "calt"] });
    doc.text(left, 38, y, { width: 257, align: "right", features: ["rtla", "rlig", "calt"] });
    y += 23;
  }
  y += 10;
  doc.rect(38, y, 519, 27).fill(gold);
  doc.font("ArabicBold").fontSize(8).fillColor("#FFFFFF");
  const headers = [{t:"الإجمالي",x:38,w:78},{t:"سعر الوحدة",x:116,w:82},{t:"الكمية",x:198,w:48},{t:"اللون",x:246,w:90},{t:"المنتج",x:336,w:221}];
  for (const h of headers) doc.text(h.t,h.x+3,y+7,{width:h.w-6,align:"center",features:["rtla","rlig","calt"]});
  y += 27;
  for (let i=0;i<items.length;i++) {
    const item=items[i];
    if (y > 720) { doc.addPage(); y=45; }
    if (i%2===0) doc.rect(38,y,519,34).fill("#F7F4ED");
    doc.font("Arabic").fontSize(7.5).fillColor("#222222");
    const values=[money(item.line_total ?? Number(item.unit_price||0)*Number(item.quantity||0)),money(item.unit_price),String(item.quantity||0),clean(item.color||"—",60),clean(item.product_name||item.item_number||"منتج",100)];
    headers.forEach((h,j)=>doc.text(values[j],h.x+3,y+10,{width:h.w-6,align:"center",features:["rtla","rlig","calt"]}));
    y+=34;
  }
  y+=18;
  const totals=[
    ["إجمالي المنتجات",money(order.subtotal)],
    ["إجمالي الخصومات",`− ${money(order.discount_amount)}`],
    ["رسوم التوصيل",money(order.delivery_fee)],
    ["الإجمالي النهائي",money(order.total)],
  ];
  for (const [label,value] of totals) {
    if (label==="الإجمالي النهائي") doc.rect(38,y-4,519,31).fill("#F0E7D5");
    doc.font(label==="الإجمالي النهائي"?"ArabicBold":"Arabic").fontSize(label==="الإجمالي النهائي"?10:9).fillColor(label==="الإجمالي النهائي"?gold:"#222222");
    doc.text(label,330,y+3,{width:215,align:"right",features:["rtla","rlig","calt"]});
    doc.text(value,45,y+3,{width:240,align:"left"});
    y+=31;
  }
  y+=18;
  doc.font("Arabic").fontSize(8).fillColor("#555555").text("هذه فاتورة إلكترونية صادرة من متجر لمسة للأقمشة الرجالية.",38,y,{width:519,align:"center",features:["rtla","rlig","calt"]});
  doc.font("Arabic").fontSize(8).fillColor(gold).text("شكراً لثقتكم بمتجر لمسة",38,y+20,{width:519,align:"center",features:["rtla","rlig","calt"]});
  doc.end();
  return finished;
}

export default async function handler(request) {
  if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET" } });
  const orderId = verifyToken(new URL(request.url).searchParams.get("token"));
  if (!orderId) return new Response("رابط الفاتورة غير صالح أو انتهت صلاحيته.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  try {
    const query = new URLSearchParams({
      select: "id,order_number,subtotal,discount_amount,delivery_fee,total,created_at,customers(full_name,phone,governorate,district),order_items(product_name,item_number,color,quantity,unit_price,line_total),payment_receipts(amount),sales_invoices(invoice_number,created_at)",
      id: `eq.${orderId}`, limit: "1"
    });
    const response = await supabaseFetch(`orders?${query}`);
    if (!response.ok) throw new Error("INVOICE_ORDER_READ_FAILED");
    const [order] = await response.json();
    if (!order) return new Response("الفاتورة غير موجودة.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    const pdf = await renderPdf(order);
    return new Response(pdf, { status: 200, headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="lamsa-invoice-${String(order.order_number).replace(/[^0-9]/g, "")}.pdf"; filename*=UTF-8''${encodeURIComponent(`فاتورة-لمسة-${order.order_number}.pdf`)}`,
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    }});
  } catch (error) {
    console.error("invoice-pdf", error?.message || "unknown");
    return new Response("تعذر إنشاء الفاتورة حالياً.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
}
