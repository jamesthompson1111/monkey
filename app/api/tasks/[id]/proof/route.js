import { humanFromRequest } from "../../../../../lib/auth";
import { updateWhere, uploadProof } from "../../../../../lib/supabase";
import { fireWebhook, getTask, taskView } from "../../../../../lib/tasks";
import { checkProof } from "../../../../../lib/proofcheck";
import { err, json } from "../../../../../lib/util";

// POST /api/tasks/:id/proof — the claiming human submits proof.
// photo/receipt: multipart form with a `photo` file (plus optional text).
// text/codeword: JSON {text} (multipart with a `text` field also works).
export async function POST(req, { params }) {
  const human = await humanFromRequest(req);
  if (!human) return err("sign_in_required", 401);
  const { id } = await params;
  const task = await getTask(id);
  if (!task) return err("task_not_found", 404);
  if (task.claimed_by !== human.id) return err("not_your_task", 403);
  if (task.status !== "claimed")
    return err("task_not_in_progress", 409, { status: task.status });

  let text = null;
  let filePath = null;
  let fileBytes = null;
  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    text = (form.get("text") || "").toString().trim() || null;
    const file = form.get("photo");
    if (file && typeof file === "object" && file.size > 0) {
      if (file.size > 10 * 1024 * 1024) return err("photo_too_large", 413);
      const ext = (file.name || "proof.jpg").split(".").pop().toLowerCase();
      const safeExt = ["jpg", "jpeg", "png", "webp", "heic"].includes(ext)
        ? ext
        : "jpg";
      const bytes = Buffer.from(await file.arrayBuffer());
      fileBytes = bytes;
      filePath = await uploadProof(
        `${id}/${Date.now()}.${safeExt}`,
        bytes,
        file.type || "image/jpeg"
      );
    }
  } else {
    const body = await req.json().catch(() => ({}));
    text = String(body.text || "").trim() || null;
  }

  if ((task.proof_type === "photo" || task.proof_type === "receipt") && !filePath)
    return err("photo_required", 422);
  if ((task.proof_type === "text" || task.proof_type === "codeword") && !text)
    return err("text_required", 422);

  const rows = await updateWhere(
    "monkey_tasks",
    `id=eq.${id}&status=eq.claimed&claimed_by=eq.${human.id}`,
    {
      status: "proof_submitted",
      proof_text: text,
      proof_file_path: filePath,
      proof_submitted_at: new Date().toISOString(),
    }
  );
  if (!rows.length) return err("state_changed_retry", 409);
  // Automated proof checks (hash, EXIF, duplicate) on file proofs.
  // Best-effort by design: the submission already landed, and a
  // checker failure must not strand it — flags advise, never block.
  if (fileBytes) {
    await checkProof({ task, human, bytes: fileBytes }).catch(() => {});
  }
  const updated = { ...task, status: "proof_submitted" };
  fireWebhook(updated, "task.proof_submitted");
  return json(await taskView(updated));
}
