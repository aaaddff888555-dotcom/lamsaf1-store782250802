import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const num = (v) => Number(v);
function adenDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Aden", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const part = type => parts.find(x => x.type === type)?.value || "00";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function isDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export default async (request) => {
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (request.method === "GET") {
      const url = new URL(request.url);
      if (url.searchParams.get("action") === "active_coupons") {
        if (!hasPermission(session, "discounts.manage") && !hasPermission(session, "invoices.create")) return json({ error: "ليس لديك صلاحية عرض الخصومات المعتمدة." }, 403);
        const response = await supabaseFetch("discount_coupons?select=id,code,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at,active,max_discount_amount,first_order_only,allow_with_promotions&active=is.true&order=created_at.desc");
        if (!response.ok) throw new Error("ACTIVE_COUPON_READ_FAILED");
        return json({ coupons: await response.json() });
      }
      if (url.searchParams.get("action") === "validate_coupon") {
        if (!hasPermission(session, "discounts.manage") && !hasPermission(session, "invoices.create")) return json({ error: "ليس لديك صلاحية التحقق من الكوبونات." }, 403);
        const code = clean(url.searchParams.get("code"), 40).toUpperCase().replace(/\s+/g, "");
        const subtotal = num(url.searchParams.get("subtotal"));
        if (!code || !Number.isFinite(subtotal) || subtotal < 0) return json({ valid: false, error: "أدخل رمز الخصم وقيمة المنتجات أولًا." }, 400);
        const lookup = await supabaseFetch(`discount_coupons?select=id,code,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at,active&code=eq.${encodeURIComponent(code)}&limit=1`);
        if (!lookup.ok) throw new Error("COUPON_VALIDATE_READ_FAILED");
        const coupon = (await lookup.json())[0];
        if (!coupon || !coupon.active) return json({ valid: false, error: "رمز الخصم غير موجود أو غير مفعّل." }, 404);
        const now = Date.now();
        if ((coupon.starts_at && new Date(coupon.starts_at).getTime() > now) || (coupon.expires_at && new Date(coupon.expires_at).getTime() < now)) return json({ valid: false, error: "هذا الخصم خارج فترة الصلاحية." }, 400);
        if (coupon.max_uses != null && Number(coupon.used_count || 0) >= Number(coupon.max_uses)) return json({ valid: false, error: "وصل الخصم إلى الحد الأقصى للاستخدام." }, 400);
        if (subtotal < Number(coupon.min_order_amount || 0)) return json({ valid: false, error: `الحد الأدنى للاستفادة من الخصم هو ${Number(coupon.min_order_amount).toLocaleString("en-US")} ريال.` }, 400);
        const discount = coupon.discount_type === "percentage" ? Math.round(subtotal * Number(coupon.discount_value) / 100 * 100) / 100 : Math.min(subtotal, Number(coupon.discount_value));
        return json({ valid: true, code: coupon.code, discount_type: coupon.discount_type, discount_value: Number(coupon.discount_value), discount_amount: discount, total_after_discount: subtotal - discount });
      }
      if (!hasPermission(session, "finance.view")) return json({ error: "ليس لديك صلاحية عرض التقارير المالية." }, 403);
      const requestedEnd = url.searchParams.get("end");
      const end = isDateOnly(requestedEnd) ? requestedEnd : adenDate();
      const defaultStartDate = new Date(`${end}T12:00:00+03:00`); defaultStartDate.setUTCDate(defaultStartDate.getUTCDate() - 29);
      const requestedStart = url.searchParams.get("start");
      const start = isDateOnly(requestedStart) ? requestedStart : adenDate(defaultStartDate);
      if (start > end) return json({ error: "تاريخ البداية يجب أن يسبق تاريخ النهاية." }, 400);
      const [finance, coupons, receipts, expenses, deliveryZones, report] = await Promise.all([
        supabaseRpc("lamsa_admin_finance", {}),
        supabaseFetch("discount_coupons?select=id,code,discount_type,discount_value,min_order_amount,max_uses,used_count,starts_at,expires_at,active&order=created_at.desc"),
        supabaseFetch("payment_receipts?select=id,receipt_number,order_id,amount,payment_method,reference_note,received_at,received_by,updated_at,updated_by&order=received_at.desc&limit=1000"),
        supabaseFetch("expenses?select=id,expense_date,category,amount,description,created_by,created_at,updated_at,updated_by&order=expense_date.desc,created_at.desc&limit=1000"),
        supabaseFetch("delivery_zones?select=id,governorate,district,fee,active,updated_at&order=governorate.asc,district.asc"),
        supabaseRpc("lamsa_finance_report", { p_start_date: start, p_end_date: end }),
      ]);
      if (![finance,coupons,receipts,expenses,deliveryZones,report].every(r => r.ok)) throw new Error("FINANCE_READ_FAILED");
      return json({ finance: await finance.json(), coupons: await coupons.json(), receipts: await receipts.json(), expenses: await expenses.json(), deliveryZones: await deliveryZones.json(), report: await report.json() });
    }
    if (request.method !== "POST") return json({ error: "الطريقة غير مدعومة." }, 405);
    const body = await request.json();
    const need = (permission, messageText) => hasPermission(session, permission) ? null : json({ error: messageText }, 403);
    if (body.action === "coupon_save") {
      const denied = need("discounts.manage", "ليس لديك صلاحية إدارة الخصومات والكوبونات."); if (denied) return denied;
      const c = body.coupon || {};
      const code = clean(c.code, 40).toUpperCase().replace(/\s+/g, "");
      const type = c.discount_type === "fixed" ? "fixed" : "percentage";
      const value = num(c.discount_value), min = num(c.min_order_amount || 0), maxUses = c.max_uses ? num(c.max_uses) : null;
      if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !Number.isFinite(value) || value <= 0 || (type === "percentage" && value > 100) || !Number.isFinite(min) || min < 0 || (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1))) return json({ error: "تحقق من رمز الكوبون ونوع الخصم وقيمته وحدود الاستخدام." }, 400);
      const maxDiscount = c.max_discount_amount === null || c.max_discount_amount === "" || c.max_discount_amount === undefined ? null : num(c.max_discount_amount);
      if (maxDiscount !== null && (!Number.isFinite(maxDiscount) || maxDiscount < 0)) return json({ error: "الحد الأقصى للخصم غير صحيح." }, 400);
      const payload = { code, discount_type: type, discount_value: value, min_order_amount: min, max_uses: maxUses, starts_at: c.starts_at || null, expires_at: c.expires_at || null, active: c.active !== false, max_discount_amount:maxDiscount, first_order_only:c.first_order_only===true, allow_with_promotions:c.allow_with_promotions===true };
      const id = clean(c.id, 50);
      const response = await supabaseFetch(id ? `discount_coupons?id=eq.${encodeURIComponent(id)}` : "discount_coupons", { method: id ? "PATCH" : "POST", body: JSON.stringify(payload), headers: { Prefer: "return=representation" } });
      if (!response.ok) throw new Error("COUPON_SAVE_FAILED");
      const savedCoupon = (await response.json())[0];
      if (!savedCoupon?.id) throw new Error("COUPON_SAVE_FAILED");
      const targets = [];
      for (const [field,target_type,rule] of [
        ["include_product_ids","product","include"],["include_category_ids","category","include"],
        ["exclude_product_ids","product","exclude"],["exclude_category_ids","category","exclude"]
      ]) {
        const ids = Array.isArray(c[field]) ? c[field] : String(c[field]||"").split(",");
        for (const raw of ids.map(x=>String(x).trim()).filter(Boolean).slice(0,100)) targets.push({coupon_id:savedCoupon.id,target_type,target_id:raw,rule});
      }
      if (targets.length) {
        const cleared = await supabaseFetch(`discount_coupon_targets?coupon_id=eq.${encodeURIComponent(savedCoupon.id)}`,{method:"DELETE",headers:{Prefer:"return=minimal"}});
        if (!cleared.ok) throw new Error("COUPON_TARGETS_CLEAR_FAILED");
        const inserted = await supabaseFetch("discount_coupon_targets",{method:"POST",body:JSON.stringify(targets),headers:{Prefer:"return=minimal"}});
        if (!inserted.ok) throw new Error("COUPON_TARGETS_SAVE_FAILED");
      }
      await writeAuditLog(session, id ? "update" : "create", "discount_coupon", savedCoupon?.id || id, { code });
      return json({ ok: true, coupon: savedCoupon });
    }
    if (body.action === "coupon_delete") {
      const denied = need("discounts.manage", "ليس لديك صلاحية إدارة الخصومات والكوبونات."); if (denied) return denied;
      const id = clean(body.id, 50); if (!id) return json({ error: "الكوبون غير محدد." }, 400);
      const response = await supabaseFetch(`discount_coupons?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      if (!response.ok) throw new Error("COUPON_DELETE_FAILED");
      await writeAuditLog(session, "delete", "discount_coupon", id);
      return json({ ok: true });
    }
    if (body.action === "order_discount") {
      if (!hasPermission(session, "discounts.manage") && !hasPermission(session, "orders.discount")) return json({ error: "ليس لديك صلاحية تعديل خصومات الطلبات." }, 403);
      const orderId = clean(body.order_id, 50), discount = num(body.discount_amount);
      if (!orderId || !Number.isFinite(discount) || discount < 0) return json({ error: "قيمة الخصم غير صحيحة." }, 400);
      const updated = await supabaseRpc("update_lamsa_order_discount", {
        p_order_id: orderId, p_discount: discount, p_actor_email: session.email,
      });
      const result = await updated.json().catch(() => ({}));
      if (!updated.ok) {
        const error = String(result?.message || "");
        if (error.includes("order_not_found")) return json({ error: "لم يتم العثور على الطلب." }, 404);
        if (error.includes("delivered_order_locked")) return json({ error: "لا يمكن تعديل خصم طلب تم تسليمه." }, 409);
        if (error.includes("discount_exceeds_subtotal") || error.includes("invalid_discount")) return json({ error: "لا يمكن أن يتجاوز الخصم قيمة المنتجات." }, 400);
        if (error.includes("discount_below_paid_amount")) return json({ error: "لا يمكن تخفيض الإجمالي إلى أقل من المبلغ المستلم على الطلب." }, 409);
        throw new Error("ORDER_DISCOUNT_SAVE_FAILED");
      }
      return json({ ok: true, order: result });
    }
    if (body.action === "receipt_update") {
      const denied = need("receipts.manage", "ليس لديك صلاحية تعديل سندات القبض."); if (denied) return denied;
      const receiptId = clean(body.receipt_id, 50);
      const amount = num(body.amount);
      const method = clean(body.payment_method || "نقدًا", 40);
      if (!receiptId || !Number.isFinite(amount) || amount <= 0) {
        return json({ error: "بيانات تعديل السند غير صحيحة." }, 400);
      }
      const saved = await supabaseRpc("update_lamsa_payment_receipt", {
        p_receipt_id: receiptId,
        p_amount: amount,
        p_payment_method: method,
        p_reference_note: clean(body.reference_note, 300),
        p_actor_email: session.email,
      });
      const receipt = await saved.json().catch(() => ({}));
      if (!saved.ok) {
        const error = String(receipt?.message || "");
        if (error.includes("receipt_exceeds_balance")) return json({ error: "التعديل يجعل مجموع المقبوضات أكبر من إجمالي الطلب." }, 409);
        if (error.includes("receipt_not_found")) return json({ error: "سند القبض غير موجود." }, 404);
        throw new Error("RECEIPT_UPDATE_FAILED");
      }
      // The dedicated receipt audit is atomic; this secondary log must not misreport a committed update as failed.
      try { await writeAuditLog(session, "update", "payment_receipt", receiptId, { amount, payment_method: method }); } catch { /* dedicated audit is authoritative */ }
      return json({ ok: true, receipt });
    }
    if (body.action === "receipt_delete") {
      const denied = need("receipts.manage", "ليس لديك صلاحية حذف سندات القبض."); if (denied) return denied;
      const receiptId = clean(body.receipt_id, 50);
      if (!receiptId) return json({ error: "سند القبض غير محدد." }, 400);
      const deleted = await supabaseRpc("delete_lamsa_payment_receipt", { p_receipt_id: receiptId, p_actor_email: session.email });
      const payload = await deleted.json().catch(() => ({}));
      if (!deleted.ok) {
        if (String(payload?.message || "").includes("receipt_not_found")) return json({ error: "سند القبض غير موجود." }, 404);
        throw new Error("RECEIPT_DELETE_FAILED");
      }
      // The dedicated receipt audit is atomic; keep the generic log best-effort only.
      try { await writeAuditLog(session, "delete", "payment_receipt", receiptId, { order_id: payload.order_id }); } catch { /* dedicated audit is authoritative */ }
      return json({ ok: true });
    }
    if (body.action === "receipt_create") {
      const denied = need("receipts.manage", "ليس لديك صلاحية إنشاء سندات القبض."); if (denied) return denied;
      const orderId = clean(body.order_id, 50), amount = num(body.amount), method = clean(body.payment_method || "نقدًا", 40);
      if (!orderId || !Number.isFinite(amount) || amount <= 0) return json({ error: "أدخل رقم الطلب ومبلغًا صحيحًا." }, 400);
      const saved = await supabaseRpc("record_lamsa_payment_receipt", {
        p_order_id: orderId, p_amount: amount, p_payment_method: method,
        p_reference_note: clean(body.reference_note, 300), p_received_by: session.email,
      });
      const receipt = await saved.json().catch(() => ({}));
      if (!saved.ok) {
        const error = String(receipt?.message || "");
        if (error.includes("receipt_exceeds_balance")) return json({ error: "المبلغ يتجاوز الرصيد المتبقي على الطلب." }, 400);
        if (error.includes("order_not_found")) return json({ error: "لم يتم العثور على الطلب." }, 404);
        throw new Error("RECEIPT_SAVE_FAILED");
      }
      // The dedicated receipt audit is atomic; keep the generic log best-effort only.
      try { await writeAuditLog(session, "create", "payment_receipt", receipt?.id || "", { order_id: orderId, amount, payment_method: method }); } catch { /* dedicated audit is authoritative */ }
      return json({ ok: true, receipt });
    }
    if (body.action === "expense_save") {
      const denied = need("expenses.manage", "ليس لديك صلاحية تسجيل المصروفات."); if (denied) return denied;
      const e = body.expense || {}, id = clean(e.id, 50), category = clean(e.category, 80), description = clean(e.description, 500);
      const amount = num(e.amount), expenseDate = clean(e.expense_date, 10);
      if (!category || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) return json({ error: "أدخل تاريخ المصروف وتصنيفه ومبلغًا صحيحًا أكبر من صفر." }, 400);
      const payload = { expense_date: expenseDate, category, amount, description, updated_at: new Date().toISOString(), updated_by: session.email };
      if (!id) payload.created_by = session.email;
      const response = await supabaseFetch(id ? `expenses?id=eq.${encodeURIComponent(id)}` : "expenses", { method: id ? "PATCH" : "POST", body: JSON.stringify(payload), headers: { Prefer: "return=representation" } });
      if (!response.ok) throw new Error("EXPENSE_SAVE_FAILED");
      const expense = (await response.json())[0];
      await writeAuditLog(session, id ? "update" : "create", "expense", expense?.id || id, { expense_date: expenseDate, category, amount });
      return json({ ok: true, expense });
    }
    if (body.action === "expense_delete") {
      const denied = need("expenses.manage", "ليس لديك صلاحية حذف المصروفات."); if (denied) return denied;
      const id = clean(body.id, 50); if (!id) return json({ error: "المصروف غير محدد." }, 400);
      const found = await supabaseFetch(`expenses?select=id,expense_date,category,amount,description&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (!found.ok) throw new Error("EXPENSE_READ_FAILED");
      const expense = (await found.json())[0]; if (!expense) return json({ error: "المصروف غير موجود." }, 404);
      const response = await supabaseFetch(`expenses?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      if (!response.ok) throw new Error("EXPENSE_DELETE_FAILED");
      await writeAuditLog(session, "delete", "expense", id, expense);
      return json({ ok: true });
    }
    if (body.action === "delivery_zone_save") {
      const denied = need("delivery.manage", "ليس لديك صلاحية إدارة رسوم التوصيل."); if (denied) return denied;
      const z = body.zone || {}, id = clean(z.id, 50), governorate = clean(z.governorate, 80), district = clean(z.district, 100), fee = num(z.fee);
      if (!governorate || !Number.isFinite(fee) || fee < 0) return json({ error: "أدخل المحافظة ورسوم توصيل صحيحة." }, 400);
      const payload = { governorate, district, fee, active: z.active !== false, updated_at: new Date().toISOString() };
      const response = await supabaseFetch(id ? `delivery_zones?id=eq.${encodeURIComponent(id)}` : "delivery_zones?on_conflict=governorate,district", { method: id ? "PATCH" : "POST", body: JSON.stringify(payload), headers: { Prefer: id ? "return=representation" : "resolution=merge-duplicates,return=representation" } });
      if (!response.ok) throw new Error("DELIVERY_ZONE_SAVE_FAILED");
      const zone = (await response.json())[0];
      await writeAuditLog(session, id ? "update" : "create", "delivery_zone", zone?.id || id, payload);
      return json({ ok: true, zone });
    }
    if (body.action === "delivery_zone_delete") {
      const denied = need("delivery.manage", "ليس لديك صلاحية إدارة رسوم التوصيل."); if (denied) return denied;
      const id = clean(body.id, 50); if (!id) return json({ error: "قاعدة التوصيل غير محددة." }, 400);
      const found = await supabaseFetch(`delivery_zones?select=id,governorate,district&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (!found.ok) throw new Error("DELIVERY_ZONE_READ_FAILED");
      const zone = (await found.json())[0]; if (!zone) return json({ error: "قاعدة التوصيل غير موجودة." }, 404);
      if (!zone.district) return json({ error: "لا يمكن حذف التعرفة الأساسية للمحافظة. عطّلها أو أضف سعرًا بديلًا بدلًا من ذلك." }, 409);
      const response = await supabaseFetch(`delivery_zones?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      if (!response.ok) throw new Error("DELIVERY_ZONE_DELETE_FAILED");
      await writeAuditLog(session, "delete", "delivery_zone", id, zone);
      return json({ ok: true });
    }
    return json({ error: "العملية غير معروفة." }, 400);
  } catch (error) { console.error("admin-finance", error?.message || "unknown error"); return json({ error: safeError(error) }, 503); }
};
