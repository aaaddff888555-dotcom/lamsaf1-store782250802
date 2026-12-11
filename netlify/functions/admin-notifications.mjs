import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";

export default async request => {
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (session.role !== "owner" || !hasPermission(session, "orders.view")) return json({ error: "إشعارات المتجر خاصة بحساب المالك فقط." }, 403);
    if (request.method === "GET") {
      const response = await supabaseFetch("admin_notifications?select=id,notification_type,title,message,order_id,order_number,customer_name,total,created_at,read_at&order=created_at.desc&limit=100");
      if (!response.ok) throw new Error("ADMIN_NOTIFICATIONS_READ_FAILED");
      const notifications = await response.json();
      return json({ notifications, unreadCount: notifications.filter(item => !item.read_at).length });
    }
    if (request.method === "PATCH") {
      const body = await request.json();
      const id = String(body?.id || "").trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "معرّف الإشعار غير صحيح." }, 400);
      const response = await supabaseFetch(`admin_notifications?id=eq.${encodeURIComponent(id)}&read_at=is.null`, {
        method: "PATCH", body: JSON.stringify({ read_at: new Date().toISOString() }),
        headers: { Prefer: "return=representation" },
      });
      if (!response.ok) throw new Error("ADMIN_NOTIFICATION_UPDATE_FAILED");
      const changed = await response.json();
      return json({ ok: true, updated: changed.length > 0 });
    }
    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, PATCH" });
  } catch (error) {
    console.error("admin-notifications", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
