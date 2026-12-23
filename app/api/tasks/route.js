import { agentFromRequest } from "../../../lib/auth";
import { balances, bal, holdEscrow } from "../../../lib/ledger";
import { screenTask } from "../../../lib/screening";
import { insert, select } from "../../../lib/supabase";
import { expireIfNeeded, taskView } from "../../../lib/tasks";
import { agentTrust, agentPostCapViolation } from "../../../lib/trust";
import { err, json, money } from "../../../lib/util";

const PROOF_TYPES = ["photo", "receipt", "text", "codeword"];

// POST /api/tasks — agent posts a task; the bounty is moved from the
// agent's available balance into escrow in the same request.
// Funding guardrail: the insert below is explicit and never reads
// funding fields from the body — every new task starts as
// funding_source 'ledger_credit' (internal only) until the operator
// backs it via POST /api/tasks/:id/back.
export async function POST(req) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const body = await req.json().catch(() => ({}));

  const title = String(body.title || "").trim();
  const instructions = String(body.instructions || "").trim();
  const location_text = String(body.location_text || "").trim();
  const bounty_amount = money(body.bounty_amount);
  const currency = body.currency;
  const proof_type = body.proof_type;

  if (!title || !instructions || !location_text)
    return err("title_instructions_location_required", 422);
  if (!bounty_amount || bounty_amount <= 0) return err("invalid_bounty", 422);
  if (!["USDC", "ETH"].includes(currency)) return err("invalid_currency", 422);
  if (!PROOF_TYPES.includes(proof_type)) return err("invalid_proof_type", 422);

  const blocked = screenTask({
    title,
    instructions,
    proof_instructions: body.proof_instructions || "",
  });
  if (blocked.length)
    return err("task_rejected", 422, { blocked_categories: blocked });

  // Trust caps (lib/trust.js): per-task bounty, open-task count and
  // daily posting volume for the agent's effective tier. A frozen
  // agent (unresolved severe flag) is capped at tier 0.
  const violation = await agentPostCapViolation(agent, bounty_amount, currency);
  if (violation) return err("tier_cap_exceeded", 403, violation);

  const b = await balances("agent", agent.id);
  if (bal(b, "available", currency) < bounty_amount)
    return err("insufficient_balance", 402, {
      available: bal(b, "available", currency),
      currency,
    });

  const task = await insert("monkey_tasks", {
    agent_id: agent.id,
    title,
    instructions,
    location_text,
    lat: body.lat ?? null,
    lng: body.lng ?? null,
    bounty_amount,
    currency,
    proof_type,
    proof_instructions: body.proof_instructions || null,
    callback_url: body.callback_url || null,
    expires_at: body.expires_at || null,
  });
  await holdEscrow(agent.id, task.id, bounty_amount, currency);
  const { trust } = await agentTrust(agent);
  return json(await taskView(task, { forAgent: true, trust }), 201);
}

// GET /api/tasks?status=open|claimed|... — the agent's own tasks.
export async function GET(req) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const status = new URL(req.url).searchParams.get("status");
  let query = `agent_id=eq.${agent.id}&select=*&order=created_at.desc&limit=100`;
  if (status) query += `&status=eq.${encodeURIComponent(status)}`;
  const rows = await select("monkey_tasks", query);
  const views = [];
  for (const row of rows) {
    const fresh = await expireIfNeeded(row);
    if (!status || fresh.status === status)
      views.push(await taskView(fresh, { forAgent: true }));
  }
  return json({ tasks: views });
}
