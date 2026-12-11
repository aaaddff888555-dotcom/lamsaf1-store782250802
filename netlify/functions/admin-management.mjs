import { verifySession } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";

export default async (request) => {
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (session.role !== "owner") return json({ error: "إدارة المستخدمين وسجل التدقيق متاحة للمالك فقط." }, 403);
    if (request.method === "GET") {
      const logs = await supabaseFetch("admin_audit_logs?select=id,actor_email,action,entity_type,entity_id,details,created_at&order=created_at.desc&limit=300");
      if (!logs.ok) throw new Error("ADMIN_AUDIT_READ_FAILED");
      return json({ users: [], logs: await logs.json(), roleLabels: { owner: "المالك" } });
    }
    if (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE") {
      return json({ error: "إدارة لمسة مخصصة للمالك فقط ولا تدعم إنشاء حسابات موظفين." }, 403);
    }
    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, POST, PATCH" });
  } catch (error) {
    console.error("admin-management", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
