import { randomUUID } from "node:crypto";
export function supabaseConfig() {
  return {
    url: (process.env.SUPABASE_URL || "").replace(/\/$/, ""),
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
    anonKey: process.env.SUPABASE_ANON_KEY || "",
  };
}

export async function supabaseFetch(path, options = {}) {
  const { url, serviceKey } = supabaseConfig();
  if (!url || !serviceKey) throw new Error("SUPABASE_NOT_CONFIGURED");
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  return response;
}

export async function supabaseRpc(name, payload) {
  return supabaseFetch(`rpc/${encodeURIComponent(name)}`, {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { Prefer: "return=representation" },
  });
}

export function json(data, status = 200, extraHeaders = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, max-age=0",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    ...extraHeaders,
  };
  let payload=data;
  if(status>=500){
    const reference=randomUUID();
    headers["x-error-reference"]=reference;
    if(data&&typeof data==="object"&&!Array.isArray(data))payload={...data,error_reference:reference};
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

export function parseBearer(request) {
  return (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

export function safeError(error) {
  const message = String(error?.message || "");
  if (message === "SUPABASE_NOT_CONFIGURED") return "لم يتم إعداد اتصال قاعدة البيانات في Netlify.";
  return "تعذر إكمال العملية. تحقق من الإعدادات ثم أعد المحاولة.";
}
