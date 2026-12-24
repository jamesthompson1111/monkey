// x402 — pay-per-call payment rail for the agent API (protocol v2).
//
// WHAT THIS IS
//   A way for agents to pay USDC on Base for individual API calls using
//   the x402 protocol (HTTP 402 + an on-chain payment, verified/settled
//   by a facilitator). Routes opt in one at a time with `paid()` below;
//   nothing about the existing API changes unless a route opts in AND
//   the feature flag is on.
//
// HOW IT RELATES TO THE LEDGER (lib/ledger.js) — read before touching
//   x402 is a rail for API ACCESS, not a replacement for ledger credit
//   or for the task funding guardrail:
//   - An x402 payment settles on-chain, straight to the platform
//     wallet. It does NOT create a monkey_ledger row and does NOT give
//     the paying agent any ledger balance.
//   - Task escrow still works exactly as before: an agent's tasks are
//     backed only through the existing deposit -> operator-credit flow
//     (POST /api/agents/:id/credit) and the operator-only /back route.
//     Paying an x402 toll never marks a task escrow_deposit or
//     house_backed, and never makes an unbacked task public.
//   - Think of settled x402 receipts like deposits that arrived at the
//     platform wallet: if the operator later chooses to credit an agent
//     for one, that goes through the same operator credit route as any
//     other deposit.
//
// CONFIGURATION (all env, nothing secret in code)
//   X402_ENABLED          "true"/"1" turns the paywall on. Default OFF:
//                         `paid()` returns handlers untouched and paid
//                         routes answer 404, so production behavior is
//                         unchanged until this is deliberately set.
//   X402_PAY_TO           Recipient address. Defaults to the platform
//                         wallet (the public deposit address).
//   X402_NETWORK          CAIP-2 network id. Default eip155:8453
//                         (Base mainnet). eip155:84532 = Base Sepolia.
//   X402_FACILITATOR_URL  Facilitator base URL override. Defaults:
//                         CDP facilitator when CDP keys are set,
//                         otherwise the public x402.org facilitator.
//   CDP_API_KEY_ID        CDP API key id (Coinbase Developer Platform).
//   CDP_API_KEY_SECRET    CDP API key secret. When both CDP vars are
//                         set, facilitator calls go to Coinbase's CDP
//                         facilitator with JWT auth (the only
//                         facilitator that settles Base mainnet). The
//                         keys are read from env only — never commit
//                         them. They do not exist yet: they are gated on
//                         the Monkey LLC -> Coinbase Business -> CDP
//                         route (notes/llc-coinbase-business-checklist.md).
//                         Until then, run with X402_NETWORK=eip155:84532
//                         against the public test facilitator.
//
// Packages: @x402/next + @x402/core + @x402/evm (protocol v2, exact
// scheme), @coinbase/cdp-sdk for the CDP facilitator client. See
// notes/x402-integration.md for the full write-up, including the
// Next 15 / @x402/next peer-range note (.npmrc legacy-peer-deps).

import { withX402, x402ResourceServer } from "@x402/next";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { createCdpFacilitatorClient } from "@coinbase/cdp-sdk/x402";

// The platform wallet on Base — also the task deposit address. Public
// address, safe in code; X402_PAY_TO overrides it.
export const PLATFORM_WALLET = "0x38Cf58025774D6304deE1EEf9121C134CfAc6d9B";

export const PUBLIC_TEST_FACILITATOR_URL = "https://x402.org/facilitator";

export function x402Enabled() {
  const v = String(process.env.X402_ENABLED || "").trim().toLowerCase();
  return v === "true" || v === "1";
}

export function x402Config() {
  return {
    payTo: process.env.X402_PAY_TO || PLATFORM_WALLET,
    network: process.env.X402_NETWORK || "eip155:8453",
    facilitatorUrl: process.env.X402_FACILITATOR_URL || "",
    cdpApiKeyId: process.env.CDP_API_KEY_ID || "",
    cdpApiKeySecret: process.env.CDP_API_KEY_SECRET || "",
  };
}

function facilitatorClient(cfg) {
  if (cfg.cdpApiKeyId && cfg.cdpApiKeySecret) {
    // CDP facilitator (Base mainnet). The SDK builds per-endpoint JWT
    // auth headers from the key pair; baseUrl only when overridden.
    return createCdpFacilitatorClient({
      apiKeyId: cfg.cdpApiKeyId,
      apiKeySecret: cfg.cdpApiKeySecret,
      ...(cfg.facilitatorUrl ? { baseUrl: cfg.facilitatorUrl } : {}),
    });
  }
  // Unauthenticated facilitator — the public x402.org one serves
  // testnets only (Base Sepolia). Mainnet without CDP keys will fail
  // facilitator sync, by design: there is no free mainnet facilitator.
  return new HTTPFacilitatorClient({
    url: cfg.facilitatorUrl || PUBLIC_TEST_FACILITATOR_URL,
  });
}

let cachedServer = null;

// One resource server per process: it caches the facilitator's
// supported-kinds sync and is shared by every paid route.
export function x402Server() {
  if (!cachedServer) {
    const cfg = x402Config();
    cachedServer = new x402ResourceServer(facilitatorClient(cfg)).register(
      cfg.network,
      new ExactEvmScheme()
    );
  }
  return cachedServer;
}

// Opt-in paywall for a single route handler:
//
//   export const GET = paid(handler, { price: "$0.01", description: "..." });
//
// With X402_ENABLED off this returns `handler` untouched. With it on,
// unpaid requests get an HTTP 402 carrying the payment requirements
// (exact scheme, USDC on the configured network, payTo = platform
// wallet); paid requests run the handler and settle only after a
// successful (< 400) response. Note: withX402 invokes the handler with
// the request only (no route { params } context), so paid() is for
// static routes — keep dynamic [id] routes on API-key auth.
export function paid(handler, { price, description }) {
  if (!x402Enabled()) return handler;
  const cfg = x402Config();
  return withX402(
    handler,
    {
      accepts: [
        {
          scheme: "exact",
          price,
          network: cfg.network,
          payTo: cfg.payTo,
        },
      ],
      description,
    },
    x402Server()
  );
}
