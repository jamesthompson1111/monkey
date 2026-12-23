// Ledger — every money movement is a signed row in monkey_ledger.
// Balances are always computed from the rows, never stored, so the
// books can be re-derived and audited at any time.
//
//   deposit_credit : operator credits an agent after an on-chain deposit
//                    agent available +X
//   escrow_hold    : task posted          agent available -B, escrow +B
//   escrow_release : proof approved       agent escrow -B,
//                                         human earnings +(B - fee),
//                                         platform revenue +fee
//   escrow_refund  : task expired / cancelled / final reject
//                                         agent escrow -B, available +B
//   payout_sent    : operator sent on-chain payout
//                                         human earnings -B, paid_out +B (tx_hash)
//
// Platform fee: 20% of the bounty, taken at release only (Jim, Dec 22,
// 2026). Refunds and expiries return the full escrow — no fee is earned
// on a task that does not complete. The platform is a ledger party of
// its own (party_type 'platform', account 'revenue') under a fixed id,
// so fee revenue is auditable with the same SUM() balance math as
// every other party.

import { insert, select } from "./supabase";
import { money } from "./util";

export const PLATFORM_FEE_RATE = 0.2;
export const PLATFORM_ID = "00000000-0000-4000-8000-000000000001";

// Split a gross bounty into the human's net and the platform fee.
// net + fee == amount exactly at 8dp: the fee is rounded, the net is
// the remainder, so the books never leak or gain a fraction.
export function splitBounty(amount) {
  const gross = money(Math.abs(Number(amount)));
  const fee = money(gross * PLATFORM_FEE_RATE);
  return { gross, fee, net: money(gross - fee) };
}

async function entry(row) {
  return insert("monkey_ledger", { ...row, amount: money(row.amount) });
}

export async function balances(partyType, partyId) {
  const rows = await select(
    "monkey_ledger",
    `party_type=eq.${partyType}&party_id=eq.${partyId}&select=account,amount,currency`
  );
  const out = {};
  for (const r of rows) {
    const key = `${r.account}:${r.currency}`;
    out[key] = money((out[key] || 0) + Number(r.amount));
  }
  return out;
}

export function bal(balancesMap, account, currency) {
  return balancesMap[`${account}:${currency}`] || 0;
}

export async function creditDeposit(agentId, amount, currency, note) {
  return entry({
    party_type: "agent", party_id: agentId, account: "available",
    amount: Math.abs(amount), currency, kind: "deposit_credit", note: note || null,
  });
}

export async function holdEscrow(agentId, taskId, amount, currency) {
  await entry({
    party_type: "agent", party_id: agentId, account: "available",
    amount: -Math.abs(amount), currency, kind: "escrow_hold", task_id: taskId,
  });
  await entry({
    party_type: "agent", party_id: agentId, account: "escrow",
    amount: Math.abs(amount), currency, kind: "escrow_hold", task_id: taskId,
  });
}

export async function releaseEscrow(agentId, humanId, taskId, amount, currency) {
  const { fee, net } = splitBounty(amount);
  await entry({
    party_type: "agent", party_id: agentId, account: "escrow",
    amount: -Math.abs(amount), currency, kind: "escrow_release", task_id: taskId,
  });
  await entry({
    party_type: "human", party_id: humanId, account: "earnings",
    amount: net, currency, kind: "escrow_release", task_id: taskId,
  });
  if (fee > 0) {
    await entry({
      party_type: "platform", party_id: PLATFORM_ID, account: "revenue",
      amount: fee, currency, kind: "platform_fee", task_id: taskId,
    });
  }
}

export async function refundEscrow(agentId, taskId, amount, currency) {
  await entry({
    party_type: "agent", party_id: agentId, account: "escrow",
    amount: -Math.abs(amount), currency, kind: "escrow_refund", task_id: taskId,
  });
  await entry({
    party_type: "agent", party_id: agentId, account: "available",
    amount: Math.abs(amount), currency, kind: "escrow_refund", task_id: taskId,
  });
}

export async function recordPayout(humanId, taskId, amount, currency, txHash) {
  await entry({
    party_type: "human", party_id: humanId, account: "earnings",
    amount: -Math.abs(amount), currency, kind: "payout_sent",
    task_id: taskId, tx_hash: txHash || null,
  });
  await entry({
    party_type: "human", party_id: humanId, account: "paid_out",
    amount: Math.abs(amount), currency, kind: "payout_sent",
    task_id: taskId, tx_hash: txHash || null,
  });
}
