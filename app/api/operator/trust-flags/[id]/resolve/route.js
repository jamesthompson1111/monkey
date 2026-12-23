import { isOperator } from "../../../../../../lib/auth";
import { selectOne, updateWhere } from "../../../../../../lib/supabase";
import { flagView } from "../../../../../../lib/trust";
import { err, json } from "../../../../../../lib/util";

// POST /api/operator/trust-flags/:id/resolve — OPERATOR ONLY.
// Marks a flag reviewed and clears it. Resolving a severe flag lifts
// the subject's freeze (effective tier returns to the earned tier) on
// the next trust computation. Resolution is a review outcome, not a
// deletion: the row stays as the audit record.
export async function POST(req, { params }) {
  if (!isOperator(req)) return err("operator_auth_required", 401);
  const { id } = await params;
  const flag = await selectOne(
    "monkey_trust_flags",
    `id=eq.${encodeURIComponent(id)}&select=*`
  );
  if (!flag) return err("flag_not_found", 404);
  if (flag.resolved_at)
    return err("flag_already_resolved", 409, { resolved_at: flag.resolved_at });
  const rows = await updateWhere(
    "monkey_trust_flags",
    `id=eq.${id}&resolved_at=is.null`,
    { resolved_at: new Date().toISOString(), resolved_by: "operator" }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  return json(flagView(rows[0]));
}
