import { createHmac, randomUUID } from "node:crypto";
import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { json } from "./_shared/supabase.mjs";

export default async (request) => {
  if (request.method !== "POST") return json({ error: "الطريقة غير مدعومة." }, 405);
  const session = await verifySession(request);
  if (!session) return json({ error: "يلزم تسجيل الدخول لرفع الصور." }, 401);
  if (!hasPermission(session, "products.manage")) return json({ error: "ليس لديك صلاحية رفع صور المنتجات." }, 403);
  const publicKey = process.env.IMAGEKIT_PUBLIC_KEY || "";
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY || "";
  const urlEndpoint = process.env.IMAGEKIT_URL_ENDPOINT || "";
  if (!publicKey || !privateKey || !urlEndpoint) return json({ error: "إعدادات ImageKit غير مكتملة في Netlify." }, 503);
  const body = await request.json().catch(() => ({}));
  const mime = String(body.mimeType || "").toLowerCase();
  const size = Number(body.fileSize);
  const target = String(body.target || "");
  const allowedImages = ["image/jpeg", "image/png", "image/webp"];
  const allowed = target === "document" ? ["application/pdf"] : target === "image" || target === "main" || target === "second" || target === "banner" ? allowedImages : [];
  const maxSize = target === "document" ? 15 * 1024 * 1024 : 10 * 1024 * 1024;
  if (!allowed.includes(mime) || !Number.isFinite(size) || size <= 0 || size > maxSize) {
    return json({ error: target === "document" ? "اختر ملف PDF بحجم لا يتجاوز 15MB." : "اختر صورة JPG أو PNG أو WebP بحجم لا يتجاوز 10MB." }, 400);
  }
  const token = randomUUID();
  const expire = Math.floor(Date.now() / 1000) + 5 * 60;
  const signature = createHmac("sha1", privateKey).update(token + expire).digest("hex");
  return json({ ok: true, token, expire, signature, publicKey, urlEndpoint });
};
