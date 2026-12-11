import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";

const clean = (value, max = 200) => String(value ?? "").trim().slice(0, max);
const parseDate = value => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
};

export default async (request) => {
  try {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    const session = request.headers.get("authorization") ? await verifySession(request) : null;

    if (request.method === "GET") {
      if (!session || !hasPermission(session, "discounts.manage")) {
        return json({ promotions: [] }, 200);
      }
      const [parentsResponse, itemsResponse] = await Promise.all([
        supabaseFetch("promotions?select=id,name,description,banner_url,status,starts_at,ends_at,show_on_store,apply_discount,banner_target_type,banner_target_id,sort_order,created_at,updated_at&order=sort_order.asc,created_at.desc"),
        supabaseFetch("promotion_items?select=id,promotion_id,product_id,original_price,new_price,discount_amount,discount_percent,starts_at,ends_at,status&order=created_at.asc"),
      ]);
      if (!parentsResponse.ok || !itemsResponse.ok) throw new Error("PROMOTION_READ_FAILED");
      const parents = await parentsResponse.json();
      const items = await itemsResponse.json();
      const byParent = new Map();
      for (const item of items) {
        const list = byParent.get(item.promotion_id) || [];
        list.push(item);
        byParent.set(item.promotion_id, list);
      }
      return json({ promotions: parents.map(p => ({ ...p, items: byParent.get(p.id) || [] })) });
    }

    if (request.method === "POST") {
      if (!session) return json({ error: "يلزم تسجيل الدخول لإدارة العروض." }, 401);
      if (!hasPermission(session, "discounts.manage")) return json({ error: "ليس لديك صلاحية إدارة العروض." }, 403);
      const body = await request.json().catch(() => ({}));
      if (body.action === "state") {
        const id = clean(body.id, 64);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "معرّف العرض غير صحيح." }, 400);
        const allowed = new Set(["activate", "pause", "hide", "show", "allow_hidden_discount", "deny_hidden_discount"]);
        if (!allowed.has(body.state)) return json({ error: "حالة التحكم غير مدعومة." }, 400);
        const response = await supabaseRpc("set_lamsa_promotion_state", { p_promotion_id: id, p_state: body.state });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          if (String(result.message || "").includes("promotion_overlap")) return json({ error: "لا يمكن تفعيل الخصم؛ أحد المنتجات لديه خصم نشط متداخل زمنياً." }, 409);
          if (String(result.message || "").includes("promotion_not_found")) return json({ error: "العرض غير موجود." }, 404);
          return json({ error: "تعذر تغيير حالة العرض." }, 409);
        }
        await writeAuditLog(session, "state_change", "promotion", id, { state: body.state });
        return json({ ok: true, promotion: rows[0] });
      }
      if (body.action === "delete") {
        const id = clean(body.id, 64);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "معرّف العرض غير صحيح." }, 400);
        const response = await supabaseRpc("delete_lamsa_promotion", { p_promotion_id: id, p_actor_email: session.email });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) return json({ error: String(result.message || "تعذر حذف العرض.").includes("promotion_not_found") ? "العرض غير موجود." : "تعذر حذف العرض." }, 409);
        await writeAuditLog(session, result.archived ? "archive" : "delete", "promotion", id, { archived: Boolean(result.archived) });
        return json({ ok: true, archived: Boolean(result.archived) });
      }
      if (body.action !== "save") return json({ error: "نوع العملية غير مدعوم." }, 400);
      const input = body.promotion || {};
      const name = clean(input.name, 160);
      const startsAt = parseDate(input.starts_at);
      const endsAt = parseDate(input.ends_at);
      if (name.length < 2 || !startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) {
        return json({ error: "أدخل اسم العرض وبداية ونهاية صحيحتين، ويجب أن تكون النهاية بعد البداية." }, 400);
      }
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length > 500) return json({ error: "لا يمكن إضافة أكثر من 500 منتج في العرض الواحد." }, 400);
      const normalizedItems = items.map(item => ({
        product_id: clean(item.product_id, 80),
        new_price: Number(item.new_price),
        starts_at: item.starts_at ? parseDate(item.starts_at) : null,
        ends_at: item.ends_at ? parseDate(item.ends_at) : null,
        invalid_date: Boolean((item.starts_at && !parseDate(item.starts_at)) || (item.ends_at && !parseDate(item.ends_at))),
        status: item.status === "paused" ? "paused" : "active",
      }));
      if (normalizedItems.some(item => !item.product_id || !Number.isInteger(item.new_price) || item.new_price < 0 || item.invalid_date)) {
        return json({ error: "تحقق من المنتجات والأسعار وتواريخ الخصومات المحددة لكل منتج." }, 400);
      }
      if (new Set(normalizedItems.map(x => x.product_id)).size !== normalizedItems.length) return json({ error: "لا يمكن تكرار المنتج نفسه داخل العرض." }, 400);
      const promotion = {
        id: clean(input.id, 64) || undefined,
        name,
        description: clean(input.description, 2000),
        banner_url: clean(input.banner_url, 1000),
        status: ["draft", "active", "paused"].includes(input.status) ? input.status : "draft",
        starts_at: startsAt,
        ends_at: endsAt,
        show_on_store: input.show_on_store !== false,
        apply_discount: input.apply_discount !== false,
        banner_target_type: ["none", "product", "promotion", "url"].includes(input.banner_target_type) ? input.banner_target_type : "none",
        banner_target_id: clean(input.banner_target_id, 500),
        sort_order: Number.isInteger(Number(input.sort_order)) ? Number(input.sort_order) : 0,
      };
      const rpcItems = normalizedItems.map(({ invalid_date, ...item }) => item);
      const response = await supabaseRpc("save_lamsa_promotion", {
        p_promotion: promotion,
        p_items: rpcItems,
        p_actor_email: session.email,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = String(result.message || "");
        if (message.includes("promotion_overlap")) return json({ error: "أحد المنتجات لديه خصم نشط متداخل زمنياً مع عرض آخر. غيّر مدة الخصم أو أوقف الخصم الآخر." }, 409);
        if (message.includes("promotion_product_not_found")) return json({ error: "أحد المنتجات المختارة لم يعد موجوداً أو تم أرشفته. حدّث القائمة." }, 409);
        if (message.includes("invalid_promotion_price")) return json({ error: "السعر الجديد يجب أن يكون أقل من السعر الأصلي الحالي وغير سالب." }, 400);
        if (message.includes("invalid_promotion_dates")) return json({ error: "تحقق من مدة الخصم لكل منتج." }, 400);
        return json({ error: "تعذر حفظ العرض. تحقق من الأسعار والتواريخ ثم أعد المحاولة." }, 409);
      }
      await writeAuditLog(session, promotion.id ? "update" : "create", "promotion", result.id, { name, items_count: result.items_count, status: promotion.status });
      return json({ ok: true, promotion: result });
    }

    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, POST" });
  } catch (error) {
    console.error("promotions", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
