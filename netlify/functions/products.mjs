import { randomUUID } from "node:crypto";
import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";

const cleanText = (value, max = 500) => String(value ?? "").trim().slice(0, max);
const safeUrl = (value) => {
  if (!value) return "";
  try { const url = new URL(String(value)); return url.protocol === "https:" ? url.toString() : ""; } catch { return ""; }
};
export function productView(row, admin = false, withCost = false, offer = null, categories = null) {
  const physicalQty = Number(row.stock_qty || 0);
  const reservedQty = Number(row.reserved_qty || 0);
  const sellableQty = Math.max(0, physicalQty - reservedQty);
  const available = row.status === "available" && sellableQty > 0 && !row.deleted_at;
  const view = {
    id: row.id,
    num: row.item_number,
    name: row.name,
    category: row.category || "أخرى",
    categories: Array.isArray(categories)&&categories.length?categories:[row.category||"أخرى"],
    price: Number(row.price),
    color: row.color || "",
    desc: row.description || "",
    mainImage: safeUrl(row.image_main_url || row.image || ""),
    mainImageType: row.image_mime_type || "image/jpeg",
    zoomImage: safeUrl(row.image_secondary_url || ""),
    documentUrl: safeUrl(row.document_url || ""),
    originCountry: row.origin_country || "",
    status: available ? "available" : "unavailable",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    offer: offer ? {
      promotionId: offer.promotion_id,
      promotionName: offer.promotion_name,
      bannerUrl: safeUrl(offer.banner_url || ""),
      oldPrice: Number(offer.original_price),
      newPrice: Number(offer.new_price),
      discountAmount: Number(offer.discount_amount),
      discountPercent: Number(offer.discount_percent),
      endsAt: offer.ends_at,
      showOnStore: offer.show_on_store !== false,
      bannerTargetType: offer.banner_target_type || "none",
      bannerTargetId: offer.banner_target_id || "",
    } : null,
  };
  // Inventory quantities are private owner data. Public clients receive availability only.
  if (admin) {
    view.stockQty = physicalQty;
    view.availableQty = sellableQty;
    view.reservedQty = reservedQty;
    view.lowStockThreshold = Number(row.low_stock_threshold ?? 5);
  }
  if (withCost) view.purchasePrice = Number(row.purchase_price || 0);
  return view;
}

export default async (request) => {
  try {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method === "GET") {
      const url = new URL(request.url);
      const archived = url.searchParams.get("archived") === "true";
      const session = request.headers.get("authorization") ? await verifySession(request) : null;
      if (url.searchParams.get("purchases") === "true") {
        if (!session || !hasPermission(session, "finance.view")) return json({ error: "يلزم تسجيل دخول المالك لعرض سجل التوريدات." }, 403);
        const purchases = await supabaseFetch("inventory_purchases?select=id,product_id,quantity,unit_cost,total_cost,supplier,reference_number,note,received_at,actor_email,products(name,item_number,color)&order=received_at.desc&limit=500");
        if (!purchases.ok) throw new Error("INVENTORY_PURCHASES_READ_FAILED");
        return json({ purchases: await purchases.json() });
      }
      if (archived && !session) return json({ error: "يلزم تسجيل الدخول لعرض أرشيف المنتجات." }, 401);
      if (archived && !hasPermission(session, "products.view")) return json({ error: "ليس لديك صلاحية عرض أرشيف المنتجات." }, 403);
      const archiveFilter = archived ? "deleted_at=not.is.null" : "deleted_at=is.null";
      // Preserve the legacy full-catalogue response unless pagination is explicitly requested.
      // The public UI can adopt page-based loading without breaking older clients.
      const paginationRequested = url.searchParams.has("limit") || url.searchParams.has("offset");
      const requestedLimit = Number(url.searchParams.get("limit") || 100);
      const requestedOffset = Number(url.searchParams.get("offset") || 0);
      if (paginationRequested && (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 || !Number.isInteger(requestedOffset) || requestedOffset < 0 || requestedOffset > 100000)) {
        return json({ error: "قيم تقسيم النتائج غير صحيحة. الحد الأقصى 100 نتيجة في الصفحة." }, 400);
      }
      const limit = paginationRequested ? requestedLimit : 2000;
      const offset = paginationRequested ? requestedOffset : 0;
      const response = await supabaseFetch(`products?select=id,item_number,name,category,price,color,description,image,image_main_url,image_secondary_url,image_mime_type,document_url,origin_country,stock_qty,reserved_qty,purchase_price,low_stock_threshold,status,created_at,updated_at,deleted_at&${archiveFilter}&order=updated_at.desc&limit=${limit}&offset=${offset}`);
      if (!response.ok) throw new Error("PRODUCT_READ_FAILED");
      const rows = await response.json();
      let offerRows = [];
      try {
        const offersResponse = await supabaseFetch("active_product_promotions?select=product_id,promotion_id,promotion_name,original_price,new_price,discount_amount,discount_percent,ends_at,banner_url,show_on_store,banner_target_type,banner_target_id");
        if (offersResponse.ok) offerRows = await offersResponse.json();
      } catch { /* Offers are additive; a missing migration must not take the catalogue offline. */ }
      const offersByProduct = new Map(offerRows.map(offer => [offer.product_id, offer]));
      const categoryNamesByProduct = new Map();
      try {
        const ids=rows.map(row=>row.id);
        if(ids.length){const rel=await supabaseFetch(`product_categories?select=product_id,categories(name)&product_id=in.(${ids.map(id=>`"${String(id).replace(/"/g,"\\\"")}"`).join(",")})`);if(rel.ok)for(const item of await rel.json()){const list=categoryNamesByProduct.get(item.product_id)||[];if(item.categories?.name)list.push(item.categories.name);categoryNamesByProduct.set(item.product_id,list);}}
      } catch { /* many-to-many migration is additive; legacy category remains available */ }
      let variantsByProduct = new Map();
      if (!archived) {
        try {
          const vr = await supabaseFetch("product_color_variants?select=id,product_id,color_name,color_code,image_url,item_number&status=eq.active&order=color_name");
          if (vr.ok) for (const v of await vr.json()) {
            const list = variantsByProduct.get(v.product_id) || [];
            list.push({id:v.id,color:v.color_name,colorCode:v.color_code||"",imageUrl:safeUrl(v.image_url||""),itemNumber:v.item_number||""});
            variantsByProduct.set(v.product_id,list);
          }
        } catch { /* Color variants are optional until the experience migration is applied. */ }
      }
      return json({ products: rows.map((row) => ({...productView(row, Boolean(session && hasPermission(session, "products.view")), Boolean(session && hasPermission(session, "finance.view")), offersByProduct.get(row.id) || null, categoryNamesByProduct.get(row.id)), variants:variantsByProduct.get(row.id)||[]})), updatedAt: new Date().toISOString(), ...(paginationRequested ? { pagination: { limit, offset, hasMore: rows.length === limit } } : {}) });
    }

    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول لإدارة المنتجات." }, 401);
    const canManageProducts = hasPermission(session, "products.manage");
    const canManageStock = hasPermission(session, "stock.manage");
    if (!canManageProducts && !canManageStock) return json({ error: "ليس لديك صلاحية إدارة المنتجات أو المخزون." }, 403);

    if (request.method === "POST") {
      const body = await request.json();
      if (body?.action === "purchase_receive") {
        if (!canManageStock || !hasPermission(session, "finance.view")) return json({ error: "تسجيل التوريدات متاح للمالك المخوّل بإدارة المخزون والتكاليف فقط." }, 403);
        const productId = cleanText(body.product_id, 80), quantity = Number(body.quantity), unitCost = Number(body.unit_cost);
        if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000 || !Number.isFinite(unitCost) || unitCost < 0) return json({ error: "حدد المنتج والكمية وتكلفة شراء صحيحة." }, 400);
        const saved = await supabaseRpc("record_lamsa_inventory_purchase", {
          p_product_id: productId, p_quantity: quantity, p_unit_cost: unitCost,
          p_supplier: cleanText(body.supplier, 160), p_reference_number: cleanText(body.reference_number, 100),
          p_note: cleanText(body.note, 500), p_update_cost: body.update_purchase_price === true, p_actor_email: session.email,
        });
        const result = await saved.json().catch(() => ({}));
        if (!saved.ok) {
          const reason = String(result?.message || "");
          if (reason.includes("product_not_found")) return json({ error: "المنتج غير موجود أو مؤرشف." }, 404);
          if (reason.includes("stock_limit_exceeded")) return json({ error: "ستتجاوز الكمية الحد الأعلى للمخزون." }, 409);
          if (reason.includes("invalid_purchase")) return json({ error: "بيانات التوريد غير صحيحة." }, 400);
          throw new Error("INVENTORY_PURCHASE_SAVE_FAILED");
        }
        try { await writeAuditLog(session, "inventory_purchase", "product", productId, { quantity, unit_cost: unitCost, total_cost: quantity * unitCost, purchase_id: result.purchase?.id }); } catch { /* Purchase ledger is authoritative. */ }
        return json({ ok: true, ...result });
      }
      if (body?.action === "stock_update") {
        if (!canManageStock) return json({ error: "ليس لديك صلاحية تعديل المخزون." }, 403);
        const id = cleanText(body.id, 80);
        const stockQty = Number(body.stock_qty);
        const lowStockThreshold = body.low_stock_threshold == null ? null : Number(body.low_stock_threshold);
        if (!id || !Number.isInteger(stockQty) || stockQty < 0 || stockQty > 1000000 || (lowStockThreshold !== null && (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0))) {
          return json({ error: "أدخل رقم منتج وكمية مخزون صحيحة." }, 400);
        }
        const current = await supabaseFetch(`products?select=id,item_number,name,category,price,purchase_price,low_stock_threshold,color,description,image_main_url,image_secondary_url,image_mime_type,document_url,origin_country,status,stock_qty,reserved_qty,deleted_at&id=eq.${encodeURIComponent(id)}&deleted_at=is.null&limit=1`);
        if (!current.ok) throw new Error("STOCK_PRODUCT_READ_FAILED");
        const productRow = (await current.json())[0];
        if (!productRow) return json({ error: "المنتج غير موجود في القائمة الحالية." }, 404);
        const saved = await supabaseRpc("upsert_lamsa_product", {
          p_product: {
            id: productRow.id, item_number: productRow.item_number, name: productRow.name, category: productRow.category || "أخرى",
            price: productRow.price, purchase_price: productRow.purchase_price, low_stock_threshold: lowStockThreshold ?? productRow.low_stock_threshold,
            color: productRow.color || "", description: productRow.description || "", image_main_url: productRow.image_main_url || "", image_mime_type: productRow.image_mime_type || "image/jpeg",
            image_secondary_url: productRow.image_secondary_url || "", document_url: productRow.document_url || "", origin_country: productRow.origin_country || "", stock_qty: stockQty,
            status: stockQty > 0 ? "available" : "unavailable",
          }, p_actor_email: session.email,
        });
        const savedRow = await saved.json().catch(() => ({}));
        if (!saved.ok) throw new Error("STOCK_UPDATE_FAILED");
        await writeAuditLog(session, "stock_adjustment", "product", id, { previous_qty: productRow.stock_qty, stock_qty: stockQty });
        return json({ ok: true, product: productView({ ...productRow, stock_qty: savedRow.stock_qty, status: savedRow.status, updated_at: savedRow.updated_at }, true, false) });
      }
      if (!canManageProducts) return json({ error: "يُسمح لهذا الدور بتعديل كميات المخزون فقط." }, 403);
      if (body?.action === "restore") {
        const id = cleanText(body.id, 80);
        if (!id) return json({ error: "رقم المنتج غير موجود." }, 400);
        const existing = await supabaseFetch(`products?select=id,stock_qty&id=eq.${encodeURIComponent(id)}&deleted_at=not.is.null&limit=1`);
        if (!existing.ok) throw new Error("PRODUCT_RESTORE_READ_FAILED");
        const rows = await existing.json();
        if (!rows.length) return json({ error: "لم يتم العثور على المنتج في الأرشيف." }, 404);
        const stockQty = Number(rows[0].stock_qty || 0);
        const restored = await supabaseFetch(`products?id=eq.${encodeURIComponent(id)}&deleted_at=not.is.null`, {
          method: "PATCH",
          body: JSON.stringify({ deleted_at: null, status: stockQty > 0 ? "available" : "unavailable", updated_at: new Date().toISOString() }),
          headers: { Prefer: "return=representation" },
        });
        if (!restored.ok) throw new Error("PRODUCT_RESTORE_FAILED");
        const restoredRows = await restored.json();
        if (!restoredRows.length) return json({ error: "تعذرت استعادة المنتج. حدّث القائمة وحاول مجددًا." }, 409);
        await writeAuditLog(session, "restore", "product", id, { name: restoredRows[0].name });
        return json({ ok: true, restored: true, product: productView(restoredRows[0], true, hasPermission(session, "finance.view")) });
      }
      if (body?.action !== "upsert" || !body.product || typeof body.product !== "object") {
        return json({ error: "صيغة حفظ المنتج غير صحيحة." }, 400);
      }
      const p = body.product;
      const name = cleanText(p.name, 160);
      const itemNumber = cleanText(p.num, 60) || `LAM-${Date.now()}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const category = cleanText(p.category, 80) || "أخرى";
      const price = Number(p.price ?? 0);
      let purchasePrice = Number(p.purchasePrice ?? 0);
      if (!hasPermission(session, "finance.view")) {
        if (p.id) {
          const existingCost = await supabaseFetch(`products?select=purchase_price&id=eq.${encodeURIComponent(cleanText(p.id, 80))}&limit=1`);
          if (!existingCost.ok) throw new Error("PRODUCT_COST_READ_FAILED");
          const existingRows = await existingCost.json();
          if (!existingRows.length) return json({ error: "المنتج غير موجود أو لا يمكن تعديله." }, 404);
          purchasePrice = Number(existingRows[0].purchase_price || 0);
        } else purchasePrice = 0;
      }
      const lowStockThreshold = Number(p.lowStockThreshold === "" || p.lowStockThreshold == null ? 5 : p.lowStockThreshold), stockQty = Number(p.stockQty ?? 0);
      const status = p.status === "unavailable" ? "unavailable" : "available";
      if (!name || !Number.isFinite(price) || price < 0 || !Number.isFinite(purchasePrice) || purchasePrice < 0 || !Number.isInteger(lowStockThreshold) || lowStockThreshold < 0 ||
          !Number.isInteger(stockQty) || stockQty < 0 || stockQty > 1000000) {
        return json({ error: "اسم المنتج مطلوب، وتأكد من صحة الأرقام المدخلة إن وُجدت." }, 400);
      }
      if (p.category) {
        const categoryCheck = await supabaseFetch(`categories?select=name&name=eq.${encodeURIComponent(category)}&limit=1`);
        if (!categoryCheck.ok || !(await categoryCheck.json()).length) return json({ error: "القسم المختار غير موجود. حدّث الأقسام وحاول مجددًا." }, 400);
      }
      const mainImage = safeUrl(p.mainImage);
      const secondImage = safeUrl(p.zoomImage);
      const mainImageType = String(p.mainImageType || "image/jpeg").toLowerCase();
      if (!mainImage || !secondImage || mainImage === secondImage || !["image/jpeg", "image/png", "image/webp"].includes(mainImageType)) {
        return json({ error: "يلزم ربط صورتين HTTPS مختلفتين بالمنتج: صورة رئيسية وصورة إضافية بصيغة JPG أو PNG أو WebP. لا يمكن استخدام الرابط نفسه مرتين، وتحفظ ملفات PDF في خانة المرفق المنفصلة." }, 400);
      }
      const id = cleanText(p.id, 80) || randomUUID();
      const saved = await supabaseRpc("upsert_lamsa_product", {
        p_product: {
          id, item_number: itemNumber, name, category, price, purchase_price: purchasePrice, low_stock_threshold: lowStockThreshold,
          color: cleanText(p.color, 100), description: cleanText(p.desc, 2000),
          image_main_url: mainImage, image_mime_type: mainImageType, image_secondary_url: secondImage, document_url: safeUrl(p.documentUrl),
          origin_country: cleanText(p.originCountry, 100), stock_qty: stockQty,
          status: stockQty === 0 ? "unavailable" : status,
        },
        p_actor_email: session.email,
      });
      const row = await saved.json().catch(() => ({}));
      if (!saved.ok) {
        const message = String(row?.message || "");
        if (message.includes("duplicate_item_number")) return json({ error: "رقم المنتج مستخدم بالفعل." }, 409);
        if (message.includes("invalid_stock_qty")) return json({ error: "كمية المخزون غير صحيحة." }, 400);
        throw new Error("PRODUCT_SAVE_FAILED");
      }
      if (Array.isArray(p.categoryIds)) {
        const requested=[...new Set(p.categoryIds.map(x=>cleanText(x,80)).filter(Boolean))].slice(0,30);
        const allCategories=await supabaseFetch("categories?select=id,name&is_active=is.true&limit=500");
        if(!allCategories.ok)throw new Error("PRODUCT_CATEGORIES_READ_FAILED");
        const available=await allCategories.json();
        const wantedNames=new Set([category,...requested]);
        const categoryIds=available.filter(x=>wantedNames.has(x.name)).map(x=>x.id);
        if(categoryIds.length!==wantedNames.size) return json({error:"بعض الأقسام المختارة لم تعد متاحة. حدّث الصفحة ثم أعد الحفظ."},409);
        const relation=await supabaseRpc("lamsa_set_product_categories",{p_product_id:id,p_category_ids:categoryIds});
        if(!relation.ok)throw new Error("PRODUCT_CATEGORIES_SAVE_FAILED");
      }
      await writeAuditLog(session, "upsert", "product", id, { item_number: itemNumber, name, stock_qty: stockQty, price });
      return json({ ok: true, product: productView(row, true, hasPermission(session, "finance.view")) });
    }

    if (request.method === "DELETE") {
      if (!canManageProducts) return json({ error: "لا تملك صلاحية أرشفة أو حذف المنتجات." }, 403);
      const url = new URL(request.url);
      const id = cleanText(url.searchParams.get("id"), 80);
      const permanent = url.searchParams.get("permanent") === "true";
      if (!id) return json({ error: "رقم المنتج غير موجود." }, 400);
      const existing = await supabaseFetch(`products?select=id,deleted_at&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (!existing.ok) throw new Error("PRODUCT_REFERENCE_CHECK_FAILED");
      const existingRows = await existing.json();
      if (!existingRows.length) return json({ error: "لم يتم العثور على المنتج." }, 404);
      if (permanent) {
        if (!existingRows[0].deleted_at) return json({ error: "أرشف المنتج أولًا قبل طلب الحذف النهائي." }, 409);
        const [orderRefs, movements] = await Promise.all([
          supabaseFetch(`order_items?select=id&product_id=eq.${encodeURIComponent(id)}&limit=1`),
          supabaseFetch(`inventory_movements?select=id&product_id=eq.${encodeURIComponent(id)}&limit=1`),
        ]);
        if (!orderRefs.ok || !movements.ok) throw new Error("PRODUCT_DELETE_REFERENCE_CHECK_FAILED");
        if ((await orderRefs.json()).length || (await movements.json()).length) {
          return json({ error: "لا يمكن الحذف النهائي لأن المنتج مرتبط بطلبات أو حركات مخزون سابقة. اتركه في الأرشيف للحفاظ على السجلات." }, 409);
        }
        const removed = await supabaseFetch(`products?id=eq.${encodeURIComponent(id)}&deleted_at=not.is.null`, { method: "DELETE", headers: { Prefer: "return=representation" } });
        if (!removed.ok) throw new Error("PRODUCT_PERMANENT_DELETE_FAILED");
        if (!(await removed.json()).length) return json({ error: "تعذر الحذف النهائي. حدّث القائمة وحاول مجددًا." }, 409);
        await writeAuditLog(session, "permanent_delete", "product", id);
        return json({ ok: true, deleted: true });
      }
      // Archive first: historical orders and stock movements keep their foreign-key references.
      const archived = await supabaseFetch(`products?id=eq.${encodeURIComponent(id)}&deleted_at=is.null`, {
        method: "PATCH",
        body: JSON.stringify({ deleted_at: new Date().toISOString(), status: "unavailable", updated_at: new Date().toISOString() }),
        headers: { Prefer: "return=representation" },
      });
      if (!archived.ok) throw new Error("PRODUCT_ARCHIVE_FAILED");
      const rows = await archived.json();
      if (!rows.length) return json({ error: "المنتج محذوف أو مؤرشف مسبقًا." }, 404);
      await writeAuditLog(session, "archive", "product", id);
      return json({ ok: true, archived: true });
    }
    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, POST, DELETE" });
  } catch (error) {
    console.error("products", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
