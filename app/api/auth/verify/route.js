import { sessionCookieHeader } from "../../../../lib/auth";
import { verifySiwe } from "../../../../lib/siwe";
import { insert, selectOne, update } from "../../../../lib/supabase";
import { err, randomToken, sha256 } from "../../../../lib/util";

// POST /api/auth/verify {message, signature} — verifies the SIWE
// signature, finds-or-creates the human keyed by wallet address, opens
// a 30-day session, sets the httpOnly session cookie. The wallet is
// the identity and the payout destination — there is no other login.
export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const expectedDomain = req.headers.get("host") || "";
  const result = await verifySiwe({
    message: body.message,
    signature: body.signature,
    expectedDomain,
  });
  if (!result) return err("signature_invalid", 401);
  const { address, walletKind } = result;

  let human = await selectOne(
    "monkey_humans",
    `wallet_address=eq.${address}&select=*`
  );
  if (!human) {
    try {
      human = await insert("monkey_humans", {
        wallet_address: address,
        wallet_kind: walletKind,
      });
    } catch {
      // Lost a first-sign-in race — the row exists now.
      human = await selectOne(
        "monkey_humans",
        `wallet_address=eq.${address}&select=*`
      );
    }
    if (!human) return err("account_create_failed", 500);
  } else if (!human.wallet_kind) {
    const rows = await update("monkey_humans", `id=eq.${human.id}`, {
      wallet_kind: walletKind,
    });
    if (rows[0]) human = rows[0];
  }

  const token = randomToken();
  await insert("monkey_sessions", {
    human_id: human.id,
    token_hash: sha256(token),
    expires_at: new Date(Date.now() + 30 * 24 * 3600e3).toISOString(),
  });

  return new Response(
    JSON.stringify({
      signed_in: true,
      human: {
        id: human.id,
        wallet_address: human.wallet_address,
        wallet_kind: human.wallet_kind,
        email: human.email,
        display_name: human.display_name,
      },
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json",
        "set-cookie": sessionCookieHeader(token),
      },
    }
  );
}
