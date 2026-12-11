import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";

const clean = (value, max = 300) => String(value ?? "").trim().slice(0, max);
const validPhone = value => /^[0-9+()\s-]{7,32}$/.test(value);

export default async (request) => {
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (request.method === "GET") {
      if (!hasPermission(session, "customers.view")) return json({ error: "ليس لديك صلاحية عرض ملفات العملاء." }, 403);
      const response = await supabaseFetch("customers?select=id,full_name,phone,alternate_phone,governorate,district,detailed_address,notes,created_at,updated_at,orders(id,order_number,status,subtotal,discount_amount,delivery_fee,total,created_at,payment_receipts(amount))&order=created_at.desc&limit=1500");
      if (!response.ok) throw new Error("CUSTOMERS_READ_FAILED");
      return json({ customers: await response.json() });
    }
    if (request.method === "PATCH") {
      if (!hasPermission(session, "customers.manage")) return json({ error: "ليس لديك صلاحية تعديل ملفات العملاء." }, 403);
      const body = await request.json();
      const id = clean(body.id, 50), c = body.customer || {};
      const fullName = clean(c.full_name, 120), phone = clean(c.phone, 32);
      const governorate = clean(c.governorate, 80), district = clean(c.district, 100);
      const address = clean(c.detailed_address, 500);
      if (!id || fullName.length < 2 || !validPhone(phone) || !governorate || district.length < 2 || address.length < 4) {
        return json({ error: "تحقق من اسم العميل والهاتف والمحافظة والمديرية والعنوان." }, 400);
      }
      const payload = {
        full_name: fullName, phone, alternate_phone: clean(c.alternate_phone, 32),
        governorate, district, detailed_address: address, notes: clean(c.notes, 1200), updated_at: new Date().toISOString(),
      };
      const response = await supabaseFetch(`customers?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH", body: JSON.stringify(payload), headers: { Prefer: "return=representation" },
      });
      if (!response.ok) throw new Error("CUSTOMER_UPDATE_FAILED");
      const rows = await response.json();
      if (!rows.length) return json({ error: "ملف العميل غير موجود." }, 404);
      await writeAuditLog(session, "update", "customer", id, { full_name: fullName, phone });
      return json({ ok: true, customer: rows[0] });
    }
    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, PATCH" });
  } catch (error) {
    console.error("admin-customers", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
