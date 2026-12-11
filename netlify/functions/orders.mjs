import { randomUUID, createHash, createHmac } from "node:crypto";
import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";

const ORDER_STATES = new Set(["طلبات جديدة", "قيد مراجعة الطلب", "تم التأكيد", "قيد التوصيل", "تم التسليم", "ملغي"]);
const WA_NUMBER = "967782250802";
const clean = (v, max = 400) => String(v ?? "").trim().slice(0, max);
const money = (n) => `${Number(n || 0).toLocaleString("en-US")} ريال يمني`;

function normalizeWhatsAppPhone(value) {
  let phone=String(value||"").replace(/[^0-9]/g,"");
  if(phone.startsWith("00")) phone=phone.slice(2);
  if(phone.startsWith("0")) phone="967"+phone.slice(1);
  if(phone.length===9 && phone.startsWith("7")) phone="967"+phone;
  return phone;
}
export function buildOrderMessage(customer, order, trackingUrl = "", storeOrigin = "https://example.invalid") {
  const lines = [
    "متجر لمسة للأقمشة الرجالية",
    "يسعدنا استقبال طلبكم، ونشكركم على ثقتكم بمتجر لمسة.",
    "",
    `رقم الطلب: ${order.order_number}`,
    ...(trackingUrl ? [`رابط متابعة الطلب الخاص: ${trackingUrl}`] : []),
    "بيانات العميل:",
    `اسم العميل: ${customer.full_name}`,
    `رقم الهاتف: ${customer.phone}`,
    `المحافظة: ${customer.governorate}`,
    `المديرية: ${customer.district}`,
    `العنوان: ${customer.detailed_address}`,
    ...(customer.order_note ? [`ملاحظة العميل: ${customer.order_note}`] : []),
    "",
    "تفاصيل المنتجات:",
  ];
  (order.items || []).forEach((item, index) => {
    lines.push(
      `المنتج ${index + 1}:`,
      `اسم المنتج: ${item.name}`,
      `رقم المنتج: ${item.item_number}`,
      `اللون: ${item.color || "غير محدد"}`,
      `رابط المنتج: ${new URL(`/?product=${encodeURIComponent(item.item_number || item.product_id || item.name)}`, storeOrigin).href}`,
      ...(Number(item.original_unit_price || item.unit_price) > Number(item.unit_price) ? [`السعر قبل الخصم: ${money(item.original_unit_price)}`, `السعر بعد الخصم: ${money(item.unit_price)}`, `التوفير في القطعة: ${money(Number(item.original_unit_price) - Number(item.unit_price))}`] : [`سعر القطعة: ${money(item.unit_price)}`]),
      `عدد القطع: ${item.quantity}`,
      `إجمالي السطر: ${money(item.line_total ?? Number(item.unit_price) * Number(item.quantity))}`,
      ""
    );
  });
  lines.push(
    "ملخص الطلب:",
    `إجمالي عدد القطع: ${order.item_count}`,
    `عدد المنتجات المختلفة: ${new Set((order.items || []).map(item => item.item_number).filter(Boolean)).size}`,
    `عدد أسطر المنتجات والألوان: ${new Set((order.items || []).map(item => `${item.item_number || item.product_id || item.name}::${item.color || ""}`)).size}`,
    `إجمالي المنتجات قبل الخصومات: ${money(order.subtotal)}`,
    ...(Number(order.promotion_discount_amount || 0) > 0 ? [`خصومات العروض: ${money(order.promotion_discount_amount)}`] : []),
    ...(Number(order.coupon_discount_amount || 0) > 0 ? [`خصم الكوبون${order.coupon_code ? ` (${order.coupon_code})` : ""}: ${money(order.coupon_discount_amount)}`] : []),
    ...(Number(order.discount_amount || 0) > Number(order.promotion_discount_amount || 0) + Number(order.coupon_discount_amount || 0) ? [`خصم إضافي: ${money(Number(order.discount_amount) - Number(order.promotion_discount_amount || 0) - Number(order.coupon_discount_amount || 0))}`] : []),
    ...(Number(order.discount_amount || 0) > 0 ? [`إجمالي الخصومات: ${money(order.discount_amount)}`] : []),
    `الإجمالي بعد الخصم: ${money(Number(order.subtotal || 0) - Number(order.discount_amount || 0))}`,
    `سعر التوصيل: ${money(order.delivery_fee)}`,
    `الإجمالي الكلي: ${money(order.total)}`,
    "",
    "شكرًا لاختياركم متجر لمسة للأقمشة الرجالية."
  );
  return lines.join("\n");
}

export default async (request) => {
  try {
    if (request.method === "POST") {
      const body = await request.json();
      const adminCreate = body?.action === "admin_create";
      const session = adminCreate ? await verifySession(request) : null;
      if (adminCreate && !session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة لإنشاء فاتورة يدوية." }, 401);
      if (adminCreate && !hasPermission(session, "invoices.create")) return json({ error: "ليس لديك صلاحية إنشاء فواتير يدوية." }, 403);
      const customer = {
        full_name: clean(body?.customer?.full_name, 120),
        phone: clean(body?.customer?.phone, 32),
        governorate: clean(body?.customer?.governorate, 80),
        district: clean(body?.customer?.district, 100),
        detailed_address: clean(body?.customer?.detailed_address, 500),
        order_note: clean(body?.customer_note || body?.customer?.order_note, 500),
      };
      if (!customer.full_name || !/^[0-9+()\s-]{7,32}$/.test(customer.phone) || !customer.governorate || customer.district.length < 2 || customer.detailed_address.length < 4) {
        return json({ error: "تأكد من إدخال الاسم ورقم الهاتف والمحافظة والمديرية والعنوان بصورة صحيحة." }, 400);
      }
      const items = Array.isArray(body?.items) ? body.items.map((item) => ({
        product_id: clean(item?.product_id, 80), quantity: Number(item?.quantity),
      })) : [];
      if (!items.length || items.length > 30 || items.some((item) => !item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100)) {
        return json({ error: "أضف منتجًا واحدًا على الأقل وتحقق من الكميات." }, 400);
      }
      const idempotencyKey = adminCreate ? randomUUID() : clean(body?.idempotency_key, 80);
      if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) return json({ error: "معرّف الطلب غير صالح. أعد المحاولة." }, 400);

      const result = await supabaseRpc("create_lamsa_order", {
        p_idempotency_key: idempotencyKey,
        p_customer: customer,
        p_items: items,
        p_coupon_code: clean(body?.coupon_code, 40).toUpperCase(),
      });
      const data = await result.json().catch(() => ({}));
      if (!result.ok) {
        const message = String(data?.message || data?.hint || "");
        if (message.includes("product_unavailable") || message.includes("product_not_found")) {
          return json({ error: "أحد المنتجات لم يعد متوفرًا بالكمية المطلوبة. حدّث قائمة المنتجات ثم حاول مجددًا." }, 409);
        }
        if (message.includes("invalid_customer") || message.includes("invalid_governorate") || message.includes("invalid_quantity")) {
          return json({ error: "بيانات العميل أو الكميات غير صحيحة." }, 400);
        }
        if (message.includes("invalid_coupon") || message.includes("coupon_expired") || message.includes("coupon_limit_reached") || message.includes("coupon_minimum_not_met") || message.includes("coupon_first_order_only")) return json({ error: message.includes("coupon_first_order_only") ? "هذا الكوبون مخصص لأول طلب فقط." : "كود الخصم غير صالح أو منتهي أو لم تتحقق شروط استخدامه." }, 400);
        if (message.includes("duplicate_product")) return json({ error: "توجد منتجات مكررة في القائمة. احذف التكرار وحاول مجددًا." }, 400);
        throw new Error("ORDER_CREATE_FAILED");
      }
      if (!adminCreate && customer.order_note && data.id) {
        const noteSaved = await supabaseFetch(`orders?id=eq.${encodeURIComponent(data.id)}`, { method: "PATCH", body: JSON.stringify({ customer_note: customer.order_note }), headers: { Prefer: "return=minimal" } });
        if (!noteSaved.ok) console.error("orders-note-save", `HTTP_${noteSaved.status}`);
      }
      if (adminCreate) {
        await writeAuditLog(session, "create", "manual_invoice", data.id, { order_number: data.order_number, total: data.total, customer_phone: customer.phone });
        return json({ ok: true, order: { id: data.id, orderNumber: data.order_number, status: data.status, subtotal: data.subtotal, discountAmount: data.discount_amount || 0, deliveryFee: data.delivery_fee, total: data.total, customer: data.customer } });
      }
      let trackingUrl = "";
      const sessionSecret = process.env.LAMSA_SESSION_SECRET || "";
      if (sessionSecret.length >= 32 && data.id) {
        // Stable across a retry using the same idempotency key; only the hash is stored.
        const trackingToken = createHmac("sha256", sessionSecret)
          .update(`lamsa-order-tracking:v1:${idempotencyKey}:${data.id}`)
          .digest("base64url");
        const tokenHash = createHash("sha256").update(trackingToken).digest("hex");
        const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
        try {
          const savedTracking = await supabaseFetch("order_tracking_access?on_conflict=order_id", {
            method: "POST",
            body: JSON.stringify({ order_id: data.id, token_hash: tokenHash, expires_at: expiresAt, revoked_at: null }),
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          });
          if (savedTracking.ok) trackingUrl = `${new URL(request.url).origin}/track.html?token=${encodeURIComponent(trackingToken)}`;
          else console.error("orders-tracking-save", `HTTP_${savedTracking.status}`);
        } catch (trackingError) {
          console.error("orders-tracking-save", trackingError?.message || "unknown error");
        }
      }
      const whatsappText = buildOrderMessage(data.customer || customer, data, trackingUrl, new URL(request.url).origin);
      const whatsappUrl = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(whatsappText)}`;
      // لا ترسل أي إشعار تلقائي عند إنشاء الطلب؛ يراجع المالك الطلبات من لوحة الإدارة.
      return json({ ok: true, order: { id: data.id, orderNumber: data.order_number, status: data.status, total: data.total, discountAmount: data.discount_amount || 0, deliveryFee: data.delivery_fee }, whatsappText, whatsappUrl, whatsappAutoSent:false, trackingUrl: trackingUrl || null });
    }

    if (request.method === "GET") {
      const session = await verifySession(request);
      if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة لعرض الطلبات." }, 401);
      if (!hasPermission(session, "orders.view")) return json({ error: "ليس لديك صلاحية عرض الطلبات." }, 403);
      const url = new URL(request.url);
      const itemSelect = hasPermission(session, "finance.view")
        ? "order_items(id,product_id,item_number,product_name,color,image_url,unit_price,original_unit_price,promotion_discount,promotion_id,purchase_price,quantity,line_total)"
        : "order_items(id,product_id,item_number,product_name,color,image_url,unit_price,original_unit_price,promotion_discount,promotion_id,quantity,line_total)";
      const params = new URLSearchParams({
        select: `id,order_number,status,subtotal,discount_amount,promotion_discount_amount,coupon_discount_amount,coupon_code_used,customer_note,delivery_fee,total,item_count,stock_deducted_at,stock_reserved_at,delivered_at,created_at,updated_at,internal_notes,customers(id,full_name,phone,governorate,district,detailed_address),${itemSelect},payment_receipts(id,receipt_number,amount,payment_method,reference_note,received_at,received_by),sales_invoices(invoice_number,created_at)`,
        order: url.searchParams.get("sort") === "oldest" ? "created_at.asc" : "created_at.desc",
        limit: "1000",
      });
      const response = await supabaseFetch(`orders?${params.toString()}`);
      if (!response.ok) throw new Error("ORDER_READ_FAILED");
      return json({ orders: await response.json() });
    }

    if (request.method === "PATCH") {
      const session = await verifySession(request);
      if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة لتغيير حالة الطلب." }, 401);
      if (!hasPermission(session, "orders.manage")) return json({ error: "ليس لديك صلاحية تغيير حالات الطلبات." }, 403);
      const body = await request.json();
      const orderId = clean(body?.order_id, 80);
      const nextStatus = clean(body?.status, 80);
      if (!orderId || !ORDER_STATES.has(nextStatus)) return json({ error: "رقم الطلب أو الحالة غير صحيح." }, 400);
      let assignedDriver = null;
      if (nextStatus === "قيد التوصيل") {
        const driverId = clean(body?.delivery_driver_id, 80);
        if (!driverId) return json({ error: "اختر المندوب قبل تحويل الطلب إلى قيد التوصيل." }, 400);
        const driverResp = await supabaseFetch(`delivery_drivers?select=id,full_name,phone,active&id=eq.${encodeURIComponent(driverId)}&active=eq.true&limit=1`);
        if (!driverResp.ok) throw new Error("DRIVER_LOOKUP_FAILED");
        [assignedDriver] = await driverResp.json();
        if (!assignedDriver) return json({ error: "المندوب غير موجود أو غير نشط." }, 409);
        const assignResp = await supabaseFetch(`orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: "PATCH", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ delivery_driver_id: assignedDriver.id, delivery_driver_name: assignedDriver.full_name, delivery_driver_phone: assignedDriver.phone })
        });
        if (!assignResp.ok) throw new Error("DRIVER_ASSIGN_FAILED");
      }
      const result = await supabaseRpc("set_lamsa_order_status", {
        p_order_id: orderId,
        p_new_status: nextStatus,
        p_actor_email: session.email,
      });
      const data = await result.json().catch(() => ({}));
      if (!result.ok) {
        const message = String(data?.message || "");
        if (message.includes("insufficient_stock_for_delivery")) return json({ error: "تعذر التسليم: المخزون الحالي لا يكفي. لم يتم تغيير حالة الطلب ولم يُخصم أي مخزون." }, 409);
        if (message.includes("delivered_order_locked")) return json({ error: "لا يمكن إعادة فتح طلب تم تسليمه بعد خصم المخزون." }, 409);
        if (message.includes("order_not_found")) return json({ error: "لم يتم العثور على الطلب." }, 404);
        throw new Error("ORDER_STATUS_FAILED");
      }
      await writeAuditLog(session, "update_status", "order", orderId, { status: nextStatus });
      let manualMessage = null;
      const orderResponse=await supabaseFetch(`orders?select=id,order_number,total,delivery_driver_name,delivery_driver_phone,customers(full_name,phone),sales_invoices(id,invoice_number,created_at)&id=eq.${encodeURIComponent(orderId)}&limit=1`);
      if(orderResponse.ok) {
        const [savedOrder]=await orderResponse.json();
        const customerRow=Array.isArray(savedOrder?.customers)?savedOrder.customers[0]:savedOrder?.customers;
        if(savedOrder?.id===orderId && customerRow?.phone) {
          let message = "";
          let invoiceUrl = "";
          if(nextStatus === "تم التأكيد") {
            const invoice=Array.isArray(savedOrder.sales_invoices)?savedOrder.sales_invoices[0]:savedOrder.sales_invoices;
            if(invoice?.id && invoice?.invoice_number && (process.env.LAMSA_SESSION_SECRET||"").length>=32) {
              const expiresText=String(Math.floor(Date.now()/1000)+14*24*60*60);
              const signature=createHmac("sha256",process.env.LAMSA_SESSION_SECRET).update(`lamsa-invoice-pdf:v1:${orderId}:${expiresText}`).digest("base64url");
              const token=`${orderId}.${expiresText}.${signature}`;
              invoiceUrl=new URL(`/.netlify/functions/invoice-pdf?token=${encodeURIComponent(token)}`,new URL(request.url).origin).href;
            }
            message=[
              "مرحباً بك في متجر لمسة للأقمشة الرجالية 🌟",
              "نشكرك على طلبك، تم تأكيد طلبك بنجاح.",
              `رقم الطلب: ${savedOrder.order_number}`,
              `الإجمالي: ${money(savedOrder.total)}`,
              ...(invoiceUrl?["فاتورتك الخاصة بصيغة PDF:",invoiceUrl]:["سيتم تزويدك برابط الفاتورة بعد تجهيزها."]),
              "نسعد بخدمتك، وشكراً لثقتك بمتجر لمسة."
            ].join("\\n");
          } else if(nextStatus === "قيد التوصيل") {
            message=[
              "مرحباً بك من متجر لمسة للأقمشة الرجالية 🚚",
              `طلبك رقم ${savedOrder.order_number} أصبح قيد التوصيل.`,
              `اسم المندوب: ${savedOrder.delivery_driver_name||assignedDriver?.full_name||"غير محدد"}`,
              `رقم المندوب: ${savedOrder.delivery_driver_phone||assignedDriver?.phone||"غير محدد"}`,
              "شكراً لثقتك بنا."
            ].join("\\n");
          } else if(nextStatus === "تم التسليم") {
            message=[
              "عميلنا العزيز،",
              `تم تسليم طلبك رقم ${savedOrder.order_number} بنجاح.`,
              "شكراً لاختيارك متجر لمسة للأقمشة الرجالية، نقدر ثقتك ونتطلع لخدمتك دائماً. 🌹"
            ].join("\\n");
          }
          if(message) {
            const phone=normalizeWhatsAppPhone(customerRow.phone);
            manualMessage={status:nextStatus,orderNumber:savedOrder.order_number,customerName:customerRow.full_name||"",phone,message,whatsappUrl:`https://wa.me/${phone}?text=${encodeURIComponent(message)}`,invoiceUrl:invoiceUrl||null,requiresOwnerApproval:true,automaticSend:false};
          }
        }
      }
      return json({ ok: true, result: data, manualMessage, assignedDriver: assignedDriver ? { full_name: assignedDriver.full_name, phone: assignedDriver.phone } : null });
    }
    return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET, POST, PATCH" });
  } catch (error) {
    console.error("orders", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
