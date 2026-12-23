import { agentFromRequest } from "../../../../../lib/auth";
import { refundEscrow } from "../../../../../lib/ledger";
import { updateWhere } from "../../../../../lib/supabase";
import { fireWebhook, getTask, taskView } from "../../../../../lib/tasks";
import { err, json } from "../../../../../lib/util";

// POST /api/tasks/:id/reject {reason}
// Rule (v1): the first reject sends the task to `dispute` and back to
// the human as `claimed` with ONE resubmission allowed (the human sees
// the reason and submits fresh proof). A reject after that resubmission
// is final: the task is cancelled and the escrow hold refunds to the
// agent. Escrow never moves on the first reject.
export async function POST(req, { params }) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const reason = String(body.reason || "").trim() || "Proof did not meet the requirements.";
  const task = await getTask(id);
  if (!task || task.agent_id !== agent.id) return err("task_not_found", 404);
  if (task.status !== "proof_submitted")
    return err("task_not_awaiting_review", 409, { status: task.status });

  if (task.resubmissions < 1) {
    const rows = await updateWhere(
      "monkey_tasks",
      `id=eq.${id}&status=eq.proof_submitted`,
      {
        status: "claimed",
        resubmissions: task.resubmissions + 1,
        reject_reason: reason,
        proof_text: null,
        proof_file_path: null,
        proof_submitted_at: null,
      }
    );
    if (!rows.length) return err("state_changed_retry", 409);
    const updated = { ...task, status: "claimed", reject_reason: reason };
    fireWebhook(updated, "task.proof_rejected_resubmit");
    return json({
      ...(await taskView(updated, { forAgent: true })),
      outcome: "resubmission_allowed",
    });
  }

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${id}&status=eq.proof_submitted`,
    { status: "cancelled", reject_reason: reason }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  await refundEscrow(agent.id, id, task.bounty_amount, task.currency);
  const updated = { ...task, status: "cancelled", reject_reason: reason };
  fireWebhook(updated, "task.proof_rejected_final");
  return json({
    ...(await taskView(updated, { forAgent: true })),
    outcome: "final_escrow_refunded",
  });
}
