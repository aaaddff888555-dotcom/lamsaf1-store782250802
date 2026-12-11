import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";

export default async (request) => {
  if (request.method !== "GET") return json({ error: "الطريقة غير مدعومة." }, 405, { allow: "GET" });
  try {
    const response = await supabaseFetch("delivery_zones?select=governorate,district,fee&active=is.true&order=governorate.asc,district.asc");
    if (!response.ok) throw new Error("DELIVERY_ZONES_READ_FAILED");
    return json({ zones: await response.json() }, 200, { "cache-control": "public, max-age=60, stale-while-revalidate=300" });
  } catch (error) {
    console.error("delivery-zones", error?.message || "unknown error");
    return json({ error: safeError(error), zones: [] }, 503);
  }
};
