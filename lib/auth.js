import { selectOne } from "./supabase";
import { sha256 } from "./util";

// ---- Agent API keys: "Authorization: Bearer mk_live_..." ----
export async function agentFromRequest(req) {
  const header = req.headers.get("authorization") || "";
  const key = header.replace(/^Bearer\s+/i, "").trim();
  if (!key.startsWith("mk_")) return null;
  return selectOne(
    "monkey_agents",
    `api_key_hash=eq.${sha256(key)}&select=id,name,created_at`
  );
}

// ---- Operator endpoints: "x-operator-secret" header ----
export function isOperator(req) {
  const secret = process.env.MONKEY_OPERATOR_SECRET || "";
  if (!secret) return false;
  return (req.headers.get("x-operator-secret") || "") === secret;
}

// ---- Human sessions: httpOnly cookie holding a random token; only its
// hash is stored. Sign-in is Sign-In With Ethereum (see lib/siwe.js and
// the auth routes): the wallet address is the human's identity.
export const SESSION_COOKIE = "monkey_session";

export function sessionTokenFromRequest(req) {
  const cookie = req.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return null;
}

export async function humanFromRequest(req) {
  const token = sessionTokenFromRequest(req);
  if (!token) return null;
  const session = await selectOne(
    "monkey_sessions",
    `token_hash=eq.${sha256(token)}&select=human_id,expires_at`
  );
  if (!session) return null;
  if (new Date(session.expires_at) < new Date()) return null;
  return selectOne(
    "monkey_humans",
    `id=eq.${session.human_id}&select=id,wallet_address,wallet_kind,email,display_name,created_at`
  );
}

export function sessionCookieHeader(token, maxAgeSec = 60 * 60 * 24 * 30) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
