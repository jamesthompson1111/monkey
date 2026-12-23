import { insert } from "../../../lib/supabase";
import { err, json, newAgentKey, sha256 } from "../../../lib/util";

// POST /api/agents {name} → {agent_id, api_key}
// The key is shown ONCE. Only its SHA-256 hash is stored.
export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").trim();
  if (!name) return err("name_required", 422);
  const apiKey = newAgentKey();
  const agent = await insert("monkey_agents", {
    name,
    api_key_hash: sha256(apiKey),
  });
  return json({ agent_id: agent.id, name: agent.name, api_key: apiKey }, 201);
}
