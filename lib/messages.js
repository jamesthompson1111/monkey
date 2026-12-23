import { insert, select } from "./supabase";
import { screenMessage } from "./screening";
import { latestProof, proofCheckView } from "./proofcheck";

// Per-task message threads (Dec 23, 2026). The thread is part of the
// task record: it opens when a human claims the task and closes when
// the task reaches a terminal state. After close, no new posts — the
// thread stays readable to both participants as dispute evidence.
// Only the task's own agent and its claiming human are participants;
// routes enforce that before calling into here.

export const TERMINAL_STATUSES = [
  "approved",
  "paid_out",
  "cancelled",
  "expired",
];
export const POSTABLE_STATUSES = ["claimed", "proof_submitted", "dispute"];
export const MAX_MESSAGE_CHARS = 2000;

export function threadState(task) {
  if (!task || !task.claimed_by) return { open: false, closed: false };
  return { open: true, closed: TERMINAL_STATUSES.includes(task.status) };
}

export function messageView(row) {
  if (!row) return null;
  return {
    id: row.id,
    task_id: row.task_id,
    author: row.author_kind,
    body: row.body,
    created_at: row.created_at,
  };
}

export async function listMessages(taskId) {
  const rows = await select(
    "monkey_task_messages",
    `task_id=eq.${encodeURIComponent(taskId)}&select=*&order=created_at.asc&limit=500`
  );
  return rows.map(messageView);
}

export async function threadView(task) {
  const state = threadState(task);
  const view = {
    task_id: task.id,
    open: state.open,
    closed: state.closed,
    messages: state.open ? await listMessages(task.id) : [],
  };
  // Thread context includes the current proof's automated check
  // flags (lib/proofcheck.js) once a file proof exists, so both
  // participants argue from the same evidence.
  if (task.proof_file_path) {
    const check = proofCheckView(await latestProof(task.id));
    if (check) view.proof_flags = check.flags;
  }
  return view;
}

// Validates a would-be post against the task state and the message
// screen. Returns { error, status, extra } to reject, or { body } with
// the cleaned body to store.
export function validateMessagePost(task, rawBody) {
  const state = threadState(task);
  if (!state.open)
    return { error: "thread_not_open", status: 409, extra: { status: task.status } };
  if (state.closed)
    return { error: "thread_closed", status: 409, extra: { status: task.status } };
  const body = String(rawBody ?? "").trim();
  if (!body) return { error: "message_required", status: 422, extra: {} };
  if (body.length > MAX_MESSAGE_CHARS)
    return { error: "message_too_long", status: 422, extra: { max: MAX_MESSAGE_CHARS } };
  const blocked = screenMessage(body);
  if (blocked.length)
    return {
      error: "message_rejected",
      status: 422,
      extra: { blocked_categories: blocked },
    };
  return { body };
}

export async function addMessage(task, authorKind, authorId, body) {
  const row = await insert("monkey_task_messages", {
    task_id: task.id,
    author_kind: authorKind,
    author_id: authorId,
    body,
  });
  return messageView(row);
}
