import { humanFromRequest } from "../../../../../lib/auth";
import {
  addMessage,
  threadView,
  validateMessagePost,
} from "../../../../../lib/messages";
import { fireWebhook, getTask } from "../../../../../lib/tasks";
import { err, json } from "../../../../../lib/util";

// GET /api/task/:id/messages — the task's message thread for the human
// who claimed it. Anyone else reads it as not found, exactly like the
// task detail. After the task closes the thread stays readable here
// as dispute evidence.
export async function GET(req, { params }) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.claimed_by !== human.id)
    return err("task_not_found", 404);
  return json(await threadView(task));
}

// POST /api/task/:id/messages {body} — post to the thread as the
// claiming human. Only while the task is in flight. Bodies are
// screened for off-platform contact exchange (message_rejected, 422,
// with blocked_categories).
export async function POST(req, { params }) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.claimed_by !== human.id)
    return err("task_not_found", 404);
  const body = await req.json().catch(() => ({}));
  const check = validateMessagePost(task, body.body);
  if (check.error) return err(check.error, check.status, check.extra);
  const message = await addMessage(task, "human", human.id, check.body);
  fireWebhook(task, "task.message");
  return json(message, 201);
}
