import { isOperator } from "../../../../../lib/auth";
import { updateWhere } from "../../../../../lib/supabase";
import { getTask, taskView } from "../../../../../lib/tasks";
import { err, json } from "../../../../../lib/util";

const SOURCES = ["ledger_credit", "escrow_deposit", "house_backed"];

// POST /api/tasks/:id/back {source, ref?}
// OPERATOR ONLY (x-operator-secret). Sets how a task's escrow is
// funded — the ONLY way a task becomes public-eligible. Posting
// agents cannot call this (no operator secret) and task creation
// ignores funding fields entirely, so an agent can never mark its
// own task backed.
//
//   source: 'escrow_deposit' — backed by a recorded on-chain deposit
//           'house_backed'   — house money committed (e.g. Powder)
//           'ledger_credit' — revoke backing; back to internal only
//   ref:    tx hash / note evidencing the backing (stored on the task)
//
// Only open tasks can be (re)backed: once a human has claimed a task
// its funding is locked.
export async function POST(req, { params }) {
  if (!isOperator(req)) return err("operator_auth_required", 401);
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const source = body.source;
  if (!SOURCES.includes(source)) return err("invalid_funding_source", 422);
  const task = await getTask(id);
  if (!task) return err("task_not_found", 404);
  if (task.status !== "open")
    return err("task_not_open", 409, { status: task.status });

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${id}&status=eq.open`,
    {
      funding_source: source,
      funding_ref: body.ref ? String(body.ref).slice(0, 200) : null,
      funding_set_at: new Date().toISOString(),
    }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  return json(await taskView(rows[0], { forAgent: true }));
}
