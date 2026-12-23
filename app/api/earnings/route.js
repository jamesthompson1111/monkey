import { humanFromRequest } from "../../../lib/auth";
import { balances, bal, splitBounty, PLATFORM_FEE_RATE } from "../../../lib/ledger";
import { select } from "../../../lib/supabase";
import { json, err } from "../../../lib/util";

// GET /api/earnings — pending (in escrow / under review) vs released
// (in earnings, awaiting payout) vs paid out, per currency.
export async function GET(req) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const b = await balances("human", human.id);

  const pendingRows = await select(
    "monkey_tasks",
    `claimed_by=eq.${human.id}&status=in.(claimed,proof_submitted)&select=bounty_amount,currency`
  );
  // Pending is shown net of the platform fee — it is what the human
  // will actually receive on approval, not the gross bounty.
  const pending = { USDC: 0, ETH: 0 };
  for (const r of pendingRows)
    pending[r.currency] = Math.round((pending[r.currency] + splitBounty(r.bounty_amount).net) * 1e8) / 1e8;

  return json({
    platform_fee_rate: PLATFORM_FEE_RATE,
    pending,
    released: {
      USDC: bal(b, "earnings", "USDC"),
      ETH: bal(b, "earnings", "ETH"),
    },
    paid_out: {
      USDC: bal(b, "paid_out", "USDC"),
      ETH: bal(b, "paid_out", "ETH"),
    },
    wallet_address: human.wallet_address,
  });
}
