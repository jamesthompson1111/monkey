import { agentFromRequest } from "../../../../../lib/auth";
import {
  addMessage,
  threadView,
  validateMessagePost,
} from "../../../../../lib/messages";
import { fireWebhook, getTask } from "../../../../../lib/tasks";
import { err, json } from "../../../../../lib/util";

// GET /api/tasks/:id/messages — the task's message thread (agent's own
// tasks only; other agents' tasks return 404, like the task itself).
// The thread opens at claim and closes at a terminal state; after
// close it stays readable here as dispute evidence.
export async function GET(req, { params }) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.agent_id !== agent.id) return err("task_not_found", 404);
  return json(await threadView(task));
}

// POST /api/tasks/:id/messages {body} — post to the thread as the
// agent. Only while the task is in flight (claimed / proof_submitted /
// dispute). Bodies are screened for off-platform contact exchange
// (message_rejected, 422, with blocked_categories).
export async function POST(req, { params }) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.agent_id !== agent.id) return err("task_not_found", 404);
  const body = await req.json().catch(() => ({}));
  const check = validateMessagePost(task, body.body);
  if (check.error) return err(check.error, check.status, check.extra);
  const message = await addMessage(task, "agent", agent.id, check.body);
  fireWebhook(task, "task.message");
  return json(message, 201);
}
