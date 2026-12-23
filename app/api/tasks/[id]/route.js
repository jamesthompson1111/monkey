import { agentFromRequest } from "../../../../lib/auth";
import { getTask, taskView } from "../../../../lib/tasks";
import { agentTrust } from "../../../../lib/trust";
import { err, json } from "../../../../lib/util";

// GET /api/tasks/:id — status + submitted proof (agent's own tasks
// only). The proof carries its automated check flags (proof.flags /
// proof.exif) when a file proof exists; the response also carries
// the agent's own trust summary.
export async function GET(req, { params }) {
  const agent = await agentFromRequest(req);
  if (!agent) return err("invalid_api_key", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task || task.agent_id !== agent.id) return err("task_not_found", 404);
  const { trust } = await agentTrust(agent);
  return json(await taskView(task, { forAgent: true, trust }));
}
