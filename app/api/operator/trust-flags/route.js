import { isOperator } from "../../../../lib/auth";
import { select } from "../../../../lib/supabase";
import { flagView } from "../../../../lib/trust";
import { err, json } from "../../../../lib/util";

// GET /api/operator/trust-flags — OPERATOR ONLY (x-operator-secret).
// The trust review queue: automated flags raised by proof checks and
// collusion signals (lib/trust.js, lib/proofcheck.js). Flags never
// auto-punish in v1 beyond the severe-flag freeze; this is where the
// operator reads and clears them.
// Filters: subject_kind, subject_id, flag_kind, severity,
// resolved=true|false (default: all), limit (default 100).
export async function GET(req) {
  if (!isOperator(req)) return err("operator_auth_required", 401);
  const q = new URL(req.url).searchParams;
  const parts = ["select=*", "order=created_at.desc"];
  const limit = Math.min(500, Math.max(1, Number(q.get("limit")) || 100));
  parts.push(`limit=${limit}`);
  if (q.get("subject_kind"))
    parts.push(`subject_kind=eq.${encodeURIComponent(q.get("subject_kind"))}`);
  if (q.get("subject_id"))
    parts.push(`subject_id=eq.${encodeURIComponent(q.get("subject_id"))}`);
  if (q.get("flag_kind"))
    parts.push(`flag_kind=eq.${encodeURIComponent(q.get("flag_kind"))}`);
  if (q.get("severity"))
    parts.push(`severity=eq.${encodeURIComponent(q.get("severity"))}`);
  if (q.get("resolved") === "false") parts.push("resolved_at=is.null");
  if (q.get("resolved") === "true") parts.push("resolved_at=not.is.null");
  const rows = await select("monkey_trust_flags", parts.join("&"));
  return json({ flags: rows.map(flagView) });
}
