import { humanFromRequest } from "../../../../lib/auth";
import { getTask, isPublicFunded, taskView } from "../../../../lib/tasks";
import { err, json } from "../../../../lib/util";

// GET /api/task/:id — human-app task detail. Open tasks are public
// only when operator-backed (funding guardrail: an internal,
// ledger-credit task reads as not found); non-open tasks are visible
// only to the human who claimed them.
export async function GET(req, { params }) {
  const { id } = await params;
  const task = await getTask(id);
  if (!task) return err("task_not_found", 404);
  if (task.status === "open" && !isPublicFunded(task))
    return err("task_not_found", 404);
  if (task.status !== "open") {
    const human = await humanFromRequest(req);
    if (!human || task.claimed_by !== human.id)
      return err("task_not_found", 404);
  }
  return json(await taskView(task));
}
