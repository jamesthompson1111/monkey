import { isAddress, issueNonce } from "../../../../lib/siwe";
import { err, json } from "../../../../lib/util";

// POST /api/auth/nonce {address} — issues the single-use nonce the
// wallet signs into its SIWE message.
export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const address = String(body.address || "").trim();
  if (!isAddress(address)) return err("invalid_address", 422);
  const nonce = await issueNonce(address);
  if (!nonce) return err("too_many_nonces", 429);
  return json({ nonce });
}
