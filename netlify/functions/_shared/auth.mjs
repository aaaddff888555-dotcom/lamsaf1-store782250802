import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { supabaseFetch, supabaseConfig, parseBearer } from "./supabase.mjs";

const b64 = (value) => Buffer.from(value).toString("base64url");
const sessionSecret = () => process.env.LAMSA_SESSION_SECRET || "";

export function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

export async function createOwnerSession(ownerEmail) {
  const secret = sessionSecret();
  if (secret.length < 32) throw new Error("SESSION_SECRET_NOT_CONFIGURED");
  const jti = randomBytes(24).toString("hex");
  const issuedAt = Date.now();
  const expiresAt = new Date(issuedAt + 8 * 60 * 60 * 1000).toISOString();
  const payload = b64(JSON.stringify({ sub: "lamsa-owner", email: ownerEmail, iat: issuedAt, exp: Date.parse(expiresAt), jti }));
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  const result = await supabaseFetch("admin_sessions", {
    method: "POST",
    body: JSON.stringify({ jti, owner_email: ownerEmail, expires_at: expiresAt }),
    headers: { Prefer: "return=minimal" },
  });
  if (!result.ok) throw new Error("SESSION_PERSIST_FAILED");
  return { token: `${payload}.${signature}`, expiresAt };
}

export async function verifySession(request) {
  const secret = sessionSecret();
  const token = parseBearer(request);
  if (secret.length < 32 || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = createHmac("sha256", secret).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], "base64url"); } catch { return null; }
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { return null; }
  if (payload.sub !== "lamsa-owner" || !payload.email || !payload.jti || Number(payload.exp) <= Date.now()) return null;
  const response = await supabaseFetch(`admin_sessions?select=jti,owner_email,expires_at,revoked_at&jti=eq.${encodeURIComponent(payload.jti)}&limit=1`);
  if (!response.ok) return null;
  const rows = await response.json();
  const session = rows?.[0];
  if (!session || session.revoked_at || session.owner_email !== payload.email || Date.parse(session.expires_at) <= Date.now()) return null;
  // Lamsa administration is owner-only. Historical employee rows are not authentication principals.
  const ownerResponse = await supabaseFetch(`owner_permissions?select=owner_email&owner_email=eq.${encodeURIComponent(session.owner_email)}&role=eq.owner&enabled=is.true&limit=1`);
  if (!ownerResponse.ok) return null;
  const owners = await ownerResponse.json();
  if (!owners?.length) return null;
  return { email: session.owner_email, name: "المالك", role: "owner", permissions: ["*"], jti: session.jti, expiresAt: session.expires_at };
}

export async function revokeSession(session) {
  if (!session?.jti) return false;
  const response = await supabaseFetch(`admin_sessions?jti=eq.${encodeURIComponent(session.jti)}`, {
    method: "PATCH",
    body: JSON.stringify({ revoked_at: new Date().toISOString() }),
    headers: { Prefer: "return=minimal" },
  });
  return response.ok;
}

export async function allowLoginAttempt(request) {
  const { url } = supabaseConfig();
  const secret = sessionSecret();
  if (!url || secret.length < 32) return false;
  const ip = request.headers.get("x-nf-client-connection-ip") || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown-client";
  const keyHash = createHmac("sha256", secret).update(ip).digest("hex");
  const response = await supabaseFetch("rpc/lamsa_allow_admin_attempt", {
    method: "POST",
    body: JSON.stringify({ p_key_hash: keyHash }),
  });
  if (!response.ok) throw new Error("LOGIN_THROTTLE_FAILED");
  return (await response.json()) === true;
}

export function hasPermission(session, permission) {
  if (!session) return false;
  if (session.role === "owner" || session.permissions?.includes("*")) return true;
  return Array.isArray(session.permissions) && session.permissions.includes(permission);
}
