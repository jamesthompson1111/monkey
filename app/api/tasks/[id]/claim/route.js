import { humanFromRequest } from "../../../../../lib/auth";
import { updateWhere } from "../../../../../lib/supabase";
import {
  fireWebhook,
  getTask,
  isPublicFunded,
  PUBLIC_FUNDING_FILTER,
  taskView,
} from "../../../../../lib/tasks";
import { humanClaimCapViolation } from "../../../../../lib/trust";
import { err, json } from "../../../../../lib/util";

// POST /api/tasks/:id/claim — signed-in human claims an open task.
// Conditional update: only one claim can win.
// Funding guardrail: a task funded by unbacked ledger credit is
// internal only and can never be claimed by a human, even with a
// direct link. Checked here AND in the conditional update filter.
export async function POST(req, { params }) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task) return err("task_not_found", 404);
  if (task.status !== "open")
    return err("task_not_open", 409, { status: task.status });
  if (!isPublicFunded(task))
    return err("task_not_publicly_funded", 403, {
      funding_source: task.funding_source || "ledger_credit",
    });

  // Trust caps (lib/trust.js): the human's effective tier bounds the
  // bounty they may claim and how many claims they may hold at once.
  // A frozen human (unresolved severe flag) is capped at tier 0.
  const violation = await humanClaimCapViolation(human, task);
  if (violation) return err("tier_cap_exceeded", 403, violation);

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${id}&status=eq.open&${PUBLIC_FUNDING_FILTER}`,
    {
      status: "claimed",
      claimed_by: human.id,
      claimed_at: new Date().toISOString(),
    }
  );
  if (!rows.length) return err("task_just_claimed", 409);
  const updated = { ...task, status: "claimed", claimed_by: human.id };
  fireWebhook(updated, "task.claimed");
  return json(await taskView(updated));
}
