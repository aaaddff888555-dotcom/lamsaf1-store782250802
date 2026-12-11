import { createOwnerSession, verifySession, revokeSession, allowLoginAttempt, constantTimeEqual } from "./_shared/auth.mjs";
import { supabaseConfig, supabaseFetch, json } from "./_shared/supabase.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";

export default async (request) => {
  if (request.method !== "POST") return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "POST" });
  try {
    const body = await request.json();
    if (body?.action === "logout") {
      const session = await verifySession(request);
      if (!session) return json({ error: "الجلسة غير صالحة أو منتهية." }, 401);
      const revoked = await revokeSession(session);
      if (revoked) { try { await writeAuditLog(session, "logout", "admin_session", session.jti); } catch (error) { console.warn("admin-auth audit log", error?.message || "failed"); } }
      return json({ ok: revoked });
    }

    const pin = String(body?.pin || "");
    const configuredPin = String(process.env.LAMSA_ADMIN_PIN || "");
    const configuredEmail = String(process.env.LAMSA_ADMIN_EMAIL || "").trim().toLowerCase();
    const { url } = supabaseConfig();
    if (!configuredPin || !configuredEmail || !url || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.LAMSA_SESSION_SECRET) {
      return json({ error: "إعداد دخول المالك غير مكتمل في متغيرات Netlify." }, 503);
    }
    if (pin.length < 8 || pin.length > 128 || !constantTimeEqual(pin, configuredPin)) {
      const allowed = await allowLoginAttempt(request);
      return json({ error: "رمز الدخول غير صحيح." }, allowed ? 401 : 429);
    }
    const allowed = await allowLoginAttempt(request);
    if (!allowed) return json({ error: "تم تجاوز عدد المحاولات المسموح بها. حاول بعد 15 دقيقة." }, 429);
    const ownerResponse = await supabaseFetch(`owner_permissions?select=owner_email,enabled,role&owner_email=eq.${encodeURIComponent(configuredEmail)}&limit=1`);
    if (!ownerResponse.ok) return json({ error: "تعذر التحقق من صلاحيات المالك في قاعدة البيانات." }, 503);
    const owners = await ownerResponse.json();
    if (!owners?.[0]?.enabled || owners[0].role !== "owner") return json({ error: "لا توجد صلاحية مالك مفعلة لهذا الحساب." }, 403);
    const role = "owner";
    const permissions = ["*"];
    const session = await createOwnerSession(configuredEmail);
    try { await writeAuditLog({ email: configuredEmail }, "login", "admin_session", role, { role }); } catch (error) { console.warn("admin-auth audit log", error?.message || "failed"); }
    return json({ ok: true, sessionToken: session.token, expiresAt: session.expiresAt, role, permissions, fullName: "المالك" });
  } catch (error) {
    console.error("admin-auth", error?.message || "unknown error");
    return json({ error: "تعذر إكمال تسجيل الدخول. راجع إعدادات المصادقة وقاعدة البيانات." }, 503);
  }
};
