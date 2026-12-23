import { selectOne, signedProofUrl, updateWhere } from "./supabase";
import { refundEscrow, splitBounty, PLATFORM_FEE_RATE } from "./ledger";
import { latestProof, proofCheckView } from "./proofcheck";

// Funding guardrail (Jim, Dec 23, 2026): unbacked credit can never
// fund a public task. A task's funding_source is 'ledger_credit'
// (operator-granted credit with no deposit behind it) unless the
// OPERATOR marks it 'escrow_deposit' (recorded on-chain deposit) or
// 'house_backed' (house money committed). Only the two backed sources
// are public-eligible: they may appear in the human feed and be
// claimed. The posting agent can never set this — task creation
// ignores funding fields, and the only writer is the operator-only
// POST /api/tasks/:id/back route.
export const PUBLIC_FUNDING_SOURCES = ["escrow_deposit", "house_backed"];

export function isPublicFunded(task) {
  return Boolean(task) && PUBLIC_FUNDING_SOURCES.includes(task.funding_source);
}

// PostgREST filter fragment matching public-eligible funding.
export const PUBLIC_FUNDING_FILTER = `funding_source=in.(${PUBLIC_FUNDING_SOURCES.join(",")})`;

// Lazy expiry: an open task past its expires_at is expired on first
// touch and its escrow hold is refunded to the agent. Called before any
// read or state change on a task.
export async function expireIfNeeded(task) {
  if (!task || task.status !== "open" || !task.expires_at) return task;
  if (new Date(task.expires_at) > new Date()) return task;
  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${task.id}&status=eq.open`,
    { status: "expired" }
  );
  if (rows.length) {
    await refundEscrow(task.agent_id, task.id, task.bounty_amount, task.currency);
    fireWebhook(task, "task.expired");
    return { ...task, status: "expired" };
  }
  return selectOne("monkey_tasks", `id=eq.${task.id}&select=*`);
}

export async function getTask(id) {
  const task = await selectOne(
    "monkey_tasks",
    `id=eq.${encodeURIComponent(id)}&select=*`
  );
  return expireIfNeeded(task);
}

// Public/agent-facing shape. Internal columns (key hashes etc.) never
// exist on tasks, but proof file paths are exchanged for signed URLs.
// `trust` (the caller's own trust summary, lib/trust.js) is attached
// only when a route computed it for this request.
export async function taskView(task, { forAgent = false, trust = null } = {}) {
  if (!task) return null;
  const view = {
    id: task.id,
    agent_id: task.agent_id,
    title: task.title,
    instructions: task.instructions,
    location_text: task.location_text,
    lat: task.lat,
    lng: task.lng,
    bounty_amount: Number(task.bounty_amount),
    platform_fee: splitBounty(task.bounty_amount).fee,
    platform_fee_rate: PLATFORM_FEE_RATE,
    you_receive: splitBounty(task.bounty_amount).net,
    currency: task.currency,
    funding_source: task.funding_source || "ledger_credit",
    publicly_funded: isPublicFunded(task),
    proof_type: task.proof_type,
    proof_instructions: task.proof_instructions,
    status: task.status,
    claimed_by: task.claimed_by,
    claimed_at: task.claimed_at,
    resubmissions: task.resubmissions,
    reject_reason: task.reject_reason,
    expires_at: task.expires_at,
    created_at: task.created_at,
  };
  if (task.status !== "open" || forAgent) {
    view.proof = null;
    if (task.proof_text || task.proof_file_path) {
      view.proof = {
        type: task.proof_type,
        text: task.proof_text || null,
        photo_url: task.proof_file_path
          ? await signedProofUrl(task.proof_file_path)
          : null,
        submitted_at: task.proof_submitted_at,
      };
      // Automated proof checks (lib/proofcheck.js): flags advise, the
      // agent still decides. Present for file proofs only.
      if (task.proof_file_path) {
        const check = proofCheckView(await latestProof(task.id));
        if (check) {
          view.proof.flags = check.flags;
          view.proof.exif = check.exif;
          view.proof.sha256 = check.sha256;
        }
      }
    }
  }
  if (trust) view.trust = trust;
  return view;
}

// Best-effort webhook: POST {event, task_id, status} to the task's
// callback_url. Failures are swallowed by design — poll GET /api/tasks.
export function fireWebhook(task, event) {
  if (!task?.callback_url) return;
  fetch(task.callback_url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event,
      task_id: task.id,
      status: task.status,
      at: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}
