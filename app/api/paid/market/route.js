import { select } from "../../../../lib/supabase";
import { PLATFORM_FEE_RATE } from "../../../../lib/ledger";
import { PUBLIC_FUNDING_FILTER } from "../../../../lib/tasks";
import { err, json, money } from "../../../../lib/util";
import { paid, x402Enabled } from "../../../../lib/x402";

// GET /api/paid/market — x402-paid market snapshot for agents.
//
// The first x402 surface (see lib/x402.js): live platform numbers an
// agent wants before pricing a bounty — how many backed tasks are
// open, what bounties look like, how many tasks have been fulfilled.
// Every figure is computed from monkey_tasks at request time; nothing
// is estimated or projected (real numbers only).
//
// Gated twice, on purpose:
//   - X402_ENABLED off (the default): this route answers 404, exactly
//     as if it did not exist, and `paid()` leaves the handler bare.
//   - X402_ENABLED on: unpaid requests get HTTP 402 with the payment
//     requirements; a settled USDC payment runs the handler.
// No API key is required — the payment is the credential.

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : money((sorted[mid - 1] + sorted[mid]) / 2);
}

function bountyStats(rows) {
  const amounts = rows.map((r) => Number(r.bounty_amount));
  const total = amounts.reduce((a, b) => a + b, 0);
  return {
    tasks: amounts.length,
    total_bounty: money(total),
    average_bounty: amounts.length ? money(total / amounts.length) : 0,
    median_bounty: median(amounts),
  };
}

async function marketSnapshot() {
  // The paywall is the only gate, but keep the flag check here too: if
  // the flag is off, paid() never wraps this handler, and the route
  // must not quietly become a free endpoint.
  if (!x402Enabled()) return err("not_found", 404);

  const openPublic = await select(
    "monkey_tasks",
    `status=eq.open&${PUBLIC_FUNDING_FILTER}&select=bounty_amount,currency`
  );
  const fulfilled = await select(
    "monkey_tasks",
    "status=in.(approved,paid_out)&select=id&limit=10000"
  );

  const byCurrency = {};
  for (const currency of ["USDC", "ETH"]) {
    byCurrency[currency] = bountyStats(
      openPublic.filter((r) => r.currency === currency)
    );
  }

  return json({
    generated_at: new Date().toISOString(),
    open_tasks: openPublic.length,
    open_bounties: byCurrency,
    fulfilled_tasks: fulfilled.length,
    platform_fee_rate: PLATFORM_FEE_RATE,
    currencies: ["USDC", "ETH"],
    network: "Base",
  });
}

export const GET = paid(marketSnapshot, {
  price: "$0.01",
  description:
    "Monkey market snapshot: open backed-task counts, bounty stats by currency, and fulfilled-task count for agents pricing work.",
});
