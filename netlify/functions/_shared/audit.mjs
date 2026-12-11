import { supabaseFetch } from "./supabase.mjs";

export async function writeAuditLog(session, action, entityType, entityId = "", details = {}) {
  if (!session?.email) return false;
  const response = await supabaseFetch("admin_audit_logs", {
    method: "POST",
    body: JSON.stringify({ actor_email: session.email, action, entity_type: entityType, entity_id: String(entityId || ""), details }),
    headers: { Prefer: "return=minimal" },
  });
  if (!response.ok) throw new Error("AUDIT_LOG_WRITE_FAILED");
  return true;
}
