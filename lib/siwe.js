// Sign-In With Ethereum (EIP-4361) — server side.
// The wallet address is the human identity and the payout destination.
// Verification uses viem: plain ECDSA recovery for EOAs, ERC-1271 /
// ERC-6492 for smart wallets (e.g. Coinbase Smart Wallet passkey
// accounts, whose signatures are contract-validated on Base).
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import {
  generateSiweNonce,
  parseSiweMessage,
  verifySiweMessage,
} from "viem/siwe";
import { recoverMessageAddress } from "viem";
import { insert, select, selectOne, updateWhere } from "./supabase";

export const BASE_CHAIN_ID = 8453;
const NONCE_TTL_MS = 10 * 60e3;

let client = null;
function baseClient() {
  if (!client) {
    client = createPublicClient({
      chain: base,
      transport: http(process.env.BASE_RPC_URL || "https://mainnet.base.org"),
    });
  }
  return client;
}

export function isAddress(value) {
  return /^0x[0-9a-fA-F]{40}$/.test(String(value || ""));
}

// Issue a single-use nonce bound to an address. Light rate limit:
// max 10 live nonces per address per hour.
export async function issueNonce(address) {
  const addr = address.toLowerCase();
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const recent = await select(
    "monkey_siwe_nonces",
    `address=eq.${addr}&created_at=gte.${hourAgo}&select=id`
  );
  if (recent.length >= 10) return null;
  const nonce = generateSiweNonce();
  await insert("monkey_siwe_nonces", {
    nonce,
    address: addr,
    expires_at: new Date(Date.now() + NONCE_TTL_MS).toISOString(),
  });
  return nonce;
}

// Verify a signed SIWE message for `expectedDomain` (the request host).
// On success the nonce is consumed (single-use: replay is rejected) and
// { address, walletKind } is returned; on failure, null.
export async function verifySiwe({ message, signature, expectedDomain }) {
  if (typeof message !== "string" || typeof signature !== "string")
    return null;
  let fields;
  try {
    fields = parseSiweMessage(message);
  } catch {
    return null;
  }
  const address = (fields.address || "").toLowerCase();
  if (!isAddress(address)) return null;
  if (fields.domain !== expectedDomain) return null;
  if (fields.chainId !== BASE_CHAIN_ID) return null;
  if (!fields.nonce) return null;

  // The nonce must be one we issued for this address, unused, unexpired.
  const row = await selectOne(
    "monkey_siwe_nonces",
    `nonce=eq.${encodeURIComponent(fields.nonce)}&select=*`
  );
  if (!row || row.address !== address || row.used_at) return null;
  if (new Date(row.expires_at) < new Date()) return null;

  // Claim the nonce atomically before checking the signature, so the
  // same (message, signature) pair can never be replayed.
  const claimed = await updateWhere(
    "monkey_siwe_nonces",
    `id=eq.${row.id}&used_at=is.null`,
    { used_at: new Date().toISOString() }
  );
  if (!claimed.length) return null;

  let ok = false;
  try {
    ok = await verifySiweMessage(baseClient(), {
      address: fields.address,
      message,
      signature,
      domain: expectedDomain,
      nonce: fields.nonce,
    });
  } catch {
    ok = false;
  }
  if (!ok) return null;

  // Classify: an EOA signature recovers to the address; a smart-wallet
  // signature only validates through the contract (ERC-1271/6492).
  let walletKind = "smart";
  try {
    const recovered = await recoverMessageAddress({ message, signature });
    if (recovered.toLowerCase() === address) walletKind = "eoa";
  } catch {
    /* contract signature — smart wallet */
  }
  return { address, walletKind };
}
