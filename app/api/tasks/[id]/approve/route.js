import { agentFromRequest } from "../../../../../lib/auth";
import { releaseEscrow } from "../../../../../lib/ledger";
import { updateWhere } from "../../../../../lib/supabase";
import { fireWebhook, getTask, taskView } from "../../../../../lib/tasks";
import { runApprovalChecks } from "../../../../../lib/trust";
import { err, json } from "../../../../../lib/util";

// POST /api/tasks/:id/approve — releases the escrowed bounty to the
// human's earnings. Only from proof_submitted (or dispute).
export async function POST(req, { params }) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.agent_id !== agent.id) return err("task_not_found", 404);
  if (!["proof_submitted", "dispute"].includes(task.status))
    return err("task_not_awaiting_review", 409, { status: task.status });

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${id}&status=in.(proof_submitted,dispute)`,
    { status: "approved", approved_at: new Date().toISOString(), reject_reason: null }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  await releaseEscrow(
    agent.id, task.claimed_by, id, task.bounty_amount, task.currency
  );
  const updated = {
    ...task,
    status: "approved",
    approved_at: new Date().toISOString(),
  };
  // Collusion signals (fast approvals, pair concentration) are
  // computed off the stored record; best-effort like webhooks — a
  // checker failure never unwinds a completed approval.
  await runApprovalChecks(updated).catch(() => {});
  fireWebhook(updated, "task.approved");
  return json(await taskView(updated, { forAgent: true }));
}
