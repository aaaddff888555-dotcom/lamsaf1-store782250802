import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
export default async (request) => {
  if (request.method !== "GET") return json({ error: "الطريقة غير مدعومة." }, 405);
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (!hasPermission(session, "orders.view")) return json({ error: "ليس لديك صلاحية عرض سجل الطلبات." }, 403);
    const orderId = new URL(request.url).searchParams.get("order_id") || "";
    if (!orderId) return json({ error: "رقم الطلب غير موجود." }, 400);
    const response = await supabaseFetch(`order_status_history?select=id,order_number,previous_status,new_status,changed_at,actor_email,details&order_id=eq.${encodeURIComponent(orderId)}&order=changed_at.asc`);
    if (!response.ok) throw new Error("ORDER_HISTORY_READ_FAILED");
    return json({ history: await response.json() });
  } catch (error) {
    console.error("order-history", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
