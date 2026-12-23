import { isOperator } from "../../../../lib/auth";
import { balances, bal, recordPayout, splitBounty } from "../../../../lib/ledger";
import { selectOne, updateWhere } from "../../../../lib/supabase";
import { err, json } from "../../../../lib/util";

// POST /api/operator/payout {task_id, tx_hash}
// OPERATOR ONLY. Records that the platform wallet has sent the released
// amount for an approved task to the human's wallet on Base. The amount
// paid out is the NET of the bounty (gross minus the 20% platform fee):
// escrow release credits the human's earnings with the net only, so the
// balance check and the payout record both use splitBounty().net —
// comparing against the gross bounty wrongly 409'd any human whose
// earnings were exactly the net of this one task. v1 does NOT sign or
// broadcast: the operator sends from the platform wallet
// (PLATFORM_WALLET, unset in v1) with their own tooling and records the
// tx hash here, which moves the ledger earnings → paid_out and marks
// the task paid_out. See README "Turning on real money".
export async function POST(req) {
  if (!isOperator(req)) return err("operator_auth_required", 401);
  const body = await req.json().catch(() => ({}));
  const task = await selectOne(
    "monkey_tasks",
    `id=eq.${encodeURIComponent(body.task_id || "")}&select=*`
  );
  if (!task) return err("task_not_found", 404);
  if (task.status !== "approved")
    return err("task_not_approved", 409, { status: task.status });
  const txHash = String(body.tx_hash || "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return err("invalid_tx_hash", 422);

  const amount = splitBounty(task.bounty_amount).net;
  const b = await balances("human", task.claimed_by);
  if (bal(b, "earnings", task.currency) < amount)
    return err("earnings_shortfall", 409);

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${task.id}&status=eq.approved`,
    {
      status: "paid_out",
      paid_out_at: new Date().toISOString(),
      payout_tx_hash: txHash,
    }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  await recordPayout(task.claimed_by, task.id, amount, task.currency, txHash);
  return json({ task_id: task.id, status: "paid_out", amount, currency: task.currency, tx_hash: txHash });
}
