import { humanFromRequest } from "../../../lib/auth";
import { select } from "../../../lib/supabase";
import { expireIfNeeded, taskView } from "../../../lib/tasks";
import { humanTrust } from "../../../lib/trust";
import { err, json } from "../../../lib/util";
import { update } from "../../../lib/supabase";

// GET /api/me — profile + my tasks (claimed, in review, done) + the
// caller's trust summary (tier, caps, freeze state).
export async function GET(req) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const rows = await select(
    "monkey_tasks",
    `claimed_by=eq.${human.id}&select=*&order=created_at.desc&limit=100`
  );
  const tasks = [];
  for (const row of rows) {
    const fresh = await expireIfNeeded(row);
    tasks.push(await taskView(fresh));
  }
  const { trust } = await humanTrust(human);
  return json({ human, tasks, trust });
}

// PATCH /api/me {display_name?, email?} — profile only. The wallet
// address is the identity and payout destination; it is set by the
// sign-in signature and cannot be edited here. Email is an optional
// notification field, never an identity.
export async function PATCH(req) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const body = await req.json().catch(() => ({}));
  const patch = {};
  if (body.display_name !== undefined)
    patch.display_name = String(body.display_name).trim() || null;
  if (body.email !== undefined) {
    const email = String(body.email || "").trim().toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
      return err("invalid_email", 422);
    patch.email = email || null;
  }
  if (!Object.keys(patch).length) return err("nothing_to_update", 422);
  const rows = await update("monkey_humans", `id=eq.${human.id}`, patch);
  return json({ human: rows[0] });
}
