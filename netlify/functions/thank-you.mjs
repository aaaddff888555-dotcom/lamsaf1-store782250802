import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
const WA = "https://wa.me/";
const THANKS = "عميلنا العزيز، نشكرك على اختيار متجر لمسة للأقمشة الرجالية. سعدنا بخدمتكم وثقتكم بنا، ونتمنى أن تنال منتجاتنا رضاكم. نرحب بكم دائمًا في متجر لمسة. شكرًا لثقتكم بنا.";

export default async (request) => {
  if (request.method !== "POST") return json({ error: "الطريقة غير مدعومة." }, 405);
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (!hasPermission(session, "orders.manage")) return json({ error: "ليس لديك صلاحية إدارة رسائل الطلبات." }, 403);
    const body = await request.json();
    const orderId = String(body?.order_id || "").trim();
    const action = body?.action;
    if (!orderId) return json({ error: "رقم الطلب غير موجود." }, 400);

    const orderResponse = await supabaseFetch(`orders?select=id,order_number,status,customers(full_name,phone)&id=eq.${encodeURIComponent(orderId)}&limit=1`);
    if (!orderResponse.ok) throw new Error("THANK_YOU_ORDER_READ_FAILED");
    const order = (await orderResponse.json())?.[0];
    if (!order) return json({ error: "لم يتم العثور على الطلب." }, 404);
    if (order.status !== "تم التسليم") return json({ error: "لا يمكن تجهيز رسالة الشكر قبل تسجيل الطلب بحالة تم التسليم." }, 409);

    const existingResponse = await supabaseFetch(`thank_you_messages?select=id,status&order_id=eq.${encodeURIComponent(orderId)}&limit=1`);
    if (!existingResponse.ok) throw new Error("THANK_YOU_LOG_READ_FAILED");
    const existing = (await existingResponse.json())?.[0];

    if (action === "confirm_sent") {
      if (!existing) return json({ error: "جهّز الرسالة وافتح واتساب أولًا." }, 409);
      if (existing.status === "owner_confirmed_sent") return json({ error: "تم تسجيل تأكيد إرسال رسالة الشكر لهذا الطلب سابقًا." }, 409);
      const update = await supabaseFetch(`thank_you_messages?order_id=eq.${encodeURIComponent(orderId)}&status=eq.prepared`, {
        method: "PATCH",
        body: JSON.stringify({ status: "owner_confirmed_sent", owner_confirmed_sent_at: new Date().toISOString(), confirmed_by: session.email }),
        headers: { Prefer: "return=representation" },
      });
      if (!update.ok) throw new Error("THANK_YOU_CONFIRM_FAILED");
      const changed = await update.json();
      if (!changed?.length) return json({ error: "سبق تأكيد إرسال هذه الرسالة أو لم تعد بحالة التجهيز." }, 409);
      await writeAuditLog(session, "confirm_sent", "thank_you_message", orderId, { order_number: order.order_number });
      return json({ ok: true, status: "owner_confirmed_sent", note: "تم تسجيل تأكيد المالك فقط؛ لا يوجد تأكيد آلي من واتساب." });
    }

    if (existing?.status === "owner_confirmed_sent") return json({ error: "رسالة الشكر مسجلة كمرسلة من قبل المالك." }, 409);
    let phoneDigits = String(order.customers?.phone || "").replace(/\D/g, "").replace(/^00/, "");
    if (phoneDigits.startsWith("0")) phoneDigits = `967${phoneDigits.slice(1)}`;
    else if (phoneDigits.length === 9 && phoneDigits.startsWith("7")) phoneDigits = `967${phoneDigits}`;
    if (phoneDigits.length < 10 || phoneDigits.length > 15) return json({ error: "رقم هاتف العميل غير صالح لفتح واتساب." }, 400);
    const payload = {
      order_id: orderId,
      prepared_at: new Date().toISOString(),
      message_text: THANKS,
    };
    const saved = await supabaseFetch("thank_you_messages?on_conflict=order_id", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    });
    if (!saved.ok) throw new Error("THANK_YOU_PREPARE_FAILED");
    await writeAuditLog(session, "prepare", "thank_you_message", orderId, { order_number: order.order_number });
    const whatsappUrl = `${WA}${phoneDigits}?text=${encodeURIComponent(THANKS)}`;
    return json({ ok: true, status: "prepared", whatsappUrl, message: THANKS });
  } catch (error) {
    console.error("thank-you", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
