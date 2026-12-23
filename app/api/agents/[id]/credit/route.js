import { isOperator } from "../../../../../lib/auth";
import { creditDeposit, balances, bal } from "../../../../../lib/ledger";
import { selectOne } from "../../../../../lib/supabase";
import { err, json, money } from "../../../../../lib/util";

// POST /api/agents/:id/credit {amount, currency, note?}
// OPERATOR ONLY (x-operator-secret). Records an agent deposit in the
// ledger after the operator confirms the on-chain USDC/ETH deposit
// arrived at the platform deposit address. MVP crediting is manual by
// design — see README "Turning on real money".
export async function POST(req, { params }) {
  if (!isOperator(req)) return err("operator_auth_required", 401);
  const { id } = await params;
  const agent = await selectOne("monkey_agents", `id=eq.${id}&select=id,name`);
  if (!agent) return err("agent_not_found", 404);
  const body = await req.json().catch(() => ({}));
  const amount = money(body.amount);
  const currency = body.currency;
  if (!amount || amount <= 0) return err("invalid_amount", 422);
  if (!["USDC", "ETH"].includes(currency)) return err("invalid_currency", 422);
  await creditDeposit(id, amount, currency, body.note || "operator credit");
  const b = await balances("agent", id);
  return json({
    agent_id: id,
    credited: { amount, currency },
    available: {
      USDC: bal(b, "available", "USDC"),
      ETH: bal(b, "available", "ETH"),
    },
  });
}
