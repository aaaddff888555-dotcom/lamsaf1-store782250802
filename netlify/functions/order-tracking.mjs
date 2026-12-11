import { createHash } from "node:crypto";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";

const sha256 = value => createHash("sha256").update(value).digest("hex");

export default async request => {
  if (request.method !== "GET") return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET" });
  try {
    const token = new URL(request.url).searchParams.get("token") || "";
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return json({ error: "رابط المتابعة غير صالح أو غير مكتمل." }, 400);
    const now = new Date().toISOString();
    const accessResponse = await supabaseFetch(
      `order_tracking_access?select=order_id,expires_at&token_hash=eq.${sha256(token)}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(now)}&limit=1`
    );
    if (!accessResponse.ok) throw new Error("ORDER_TRACKING_ACCESS_READ_FAILED");
    const access = (await accessResponse.json())?.[0];
    if (!access) return json({ error: "انتهت صلاحية رابط المتابعة أو أنه غير صحيح. تواصل مع خدمة العملاء للمساعدة." }, 404);

    const orderResponse = await supabaseFetch(
      `orders?select=id,order_number,status,subtotal,discount_amount,delivery_fee,total,item_count,created_at,updated_at,order_items(item_number,product_name,color,quantity,unit_price,line_total),order_status_history(new_status,changed_at)&id=eq.${encodeURIComponent(access.order_id)}&limit=1`
    );
    if (!orderResponse.ok) throw new Error("ORDER_TRACKING_ORDER_READ_FAILED");
    const order = (await orderResponse.json())?.[0];
    if (!order) return json({ error: "لم يتم العثور على الطلب." }, 404);
    order.order_status_history = (order.order_status_history || []).sort((a,b) => new Date(a.changed_at)-new Date(b.changed_at));
    return json({ ok: true, order }, 200, { "cache-control": "no-store, max-age=0" });
  } catch (error) {
    console.error("order-tracking", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
