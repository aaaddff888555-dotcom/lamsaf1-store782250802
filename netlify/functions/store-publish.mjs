import { verifySession } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";

async function readRows(path) {
  const response = await supabaseFetch(path);
  if (!response.ok) throw new Error("STORE_PUBLISH_READ_FAILED");
  return response.json();
}

export default async function handler(request) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "الطريقة غير مدعومة." }, 405);
  const session = await verifySession(request);
  if (!session || session.role !== "owner") return json({ error: "هذه العملية متاحة للمالك فقط." }, 403);
  try {
    if (request.method === "GET") {
      const runs = await readRows("store_publish_runs?select=id,status,created_at,finished_at,product_count,category_count,promotion_count,error_count,summary,errors&order=created_at.desc&limit=10");
      return json({ runs });
    }

    const startedAt = new Date().toISOString();
    const [products, categories, promotions, homepage] = await Promise.all([
      readRows("products?select=id,item_number,name,price,stock_qty,reserved_qty,status,deleted_at,image_main_url,image_secondary_url&deleted_at=is.null&limit=5000"),
      readRows("categories?select=id,name,is_active,is_published&limit=1000"),
      readRows("promotions?select=id,name,status,starts_at,ends_at,show_on_store,banner_url&order=created_at.desc&limit=1000"),
      readRows("homepage_settings?select=setting_key,setting_value&limit=100"),
    ]);

    const errors = [];
    const add = (code, message, entityId = "") => errors.push({ code, message, entity_id: String(entityId || "").slice(0, 100) });
    const activeProducts = products.filter(p => !p.deleted_at);
    for (const p of activeProducts) {
      if (!String(p.name || "").trim()) add("PRODUCT_NAME", `المنتج ${p.item_number || p.id}: الاسم فارغ.`, p.id);
      if (!Number.isFinite(Number(p.price)) || Number(p.price) < 0) add("PRODUCT_PRICE", `المنتج ${p.item_number || p.id}: السعر غير صالح.`, p.id);
      if (!Number.isInteger(Number(p.stock_qty)) || Number(p.stock_qty) < 0) add("PRODUCT_STOCK", `المنتج ${p.item_number || p.id}: كمية المخزون غير صالحة.`, p.id);
      if (Number(p.reserved_qty || 0) > Number(p.stock_qty || 0)) add("PRODUCT_RESERVED", `المنتج ${p.item_number || p.id}: الكمية المحجوزة تتجاوز المخزون.`, p.id);
      if (Number(p.stock_qty || 0) > 0 && p.status === "available") {
        for (const [field, value] of [["الصورة الرئيسية", p.image_main_url], ["الصورة الإضافية", p.image_secondary_url]]) {
          try { const u = new URL(String(value || "")); if (u.protocol !== "https:") throw new Error(); }
          catch { add("PRODUCT_IMAGE", `المنتج ${p.item_number || p.id}: ${field} مفقودة أو رابطها غير صالح.`, p.id); }
        }
      }
      if (Number(p.stock_qty || 0) === 0 && p.status !== "unavailable") add("PRODUCT_STOCK_STATE", `المنتج ${p.item_number || p.id}: حالته لا تطابق نفاد المخزون.`, p.id);
    }
    for (const c of categories) if (!String(c.name || "").trim()) add("CATEGORY_NAME", "يوجد تصنيف بلا اسم.", c.id);
    const now = Date.now();
    for (const promo of promotions.filter(x => x.status === "active" && x.show_on_store !== false)) {
      const start = Date.parse(promo.starts_at), end = Date.parse(promo.ends_at);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) add("PROMOTION_DATES", `العرض «${promo.name}»: تواريخ العرض غير صالحة.`, promo.id);
      if (promo.banner_url) { try { if (new URL(promo.banner_url).protocol !== "https:") throw new Error(); } catch { add("PROMOTION_BANNER", `العرض «${promo.name}»: رابط البانر غير صالح.`, promo.id); } }
      if (start <= now && end > now && !promo.name?.trim()) add("PROMOTION_NAME", "يوجد عرض فعال بلا اسم.", promo.id);
    }
    for (const setting of homepage) {
      const value = setting.setting_value;
      if (setting.setting_key === "sections") {
        const items = Array.isArray(value) ? value : (Array.isArray(value?.items) ? value.items : []);
        for (const item of items) {
          if (item.enabled === false) continue;
          if (item.image_url) { try { if (new URL(item.image_url).protocol !== "https:") throw new Error(); } catch { add("HOMEPAGE_IMAGE", `قسم الصفحة «${item.title || item.id}»: رابط الصورة غير صالح.`, item.id); } }
          if (item.target_type === "url") { try { if (new URL(item.target_id).protocol !== "https:") throw new Error(); } catch { add("HOMEPAGE_LINK", `قسم الصفحة «${item.title || item.id}»: الرابط غير صالح.`, item.id); } }
        }
      }
    }

    const summary = {
      checked_at: startedAt,
      active_products: activeProducts.length,
      categories: categories.length,
      active_promotions: promotions.filter(x => x.status === "active" && x.show_on_store !== false && Date.parse(x.ends_at) > Date.now()).length,
      homepage_settings: homepage.length,
      note: "بيانات المتجر ديناميكية وتُقرأ مباشرة من Supabase؛ لم يُطلب نشر Netlify كامل لهذه التغييرات.",
    };
    const status = errors.length ? "failed" : "success";
    const inserted = await supabaseFetch("store_publish_runs", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ status, started_at: startedAt, finished_at: new Date().toISOString(), product_count: activeProducts.length, category_count: categories.length, promotion_count: summary.active_promotions, error_count: errors.length, summary, errors }),
    });
    if (!inserted.ok) throw new Error("STORE_PUBLISH_LOG_FAILED");
    const run = (await inserted.json())[0];
    try { await writeAuditLog(session, status === "success" ? "store_refresh_success" : "store_refresh_failed", "store", run?.id || "", { ...summary, error_count: errors.length }); } catch { /* Publish run remains the authoritative record. */ }
    return json({ ok: !errors.length, status, run, summary, errors }, errors.length ? 422 : 200);
  } catch (error) {
    console.error("store-publish", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
}
