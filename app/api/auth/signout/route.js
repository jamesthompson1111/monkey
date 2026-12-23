import {
  clearSessionCookieHeader,
  sessionTokenFromRequest,
} from "../../../../lib/auth";
import { remove } from "../../../../lib/supabase";
import { json, sha256 } from "../../../../lib/util";

// POST /api/auth/signout — kills the session server-side and clears the cookie.
export async function POST(req) {
  const token = sessionTokenFromRequest(req);
  if (token) {
    await remove("monkey_sessions", `token_hash=eq.${sha256(token)}`).catch(
      () => {}
    );
  }
  return new Response(JSON.stringify({ signed_out: true }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "set-cookie": clearSessionCookieHeader(),
    },
  });
}
