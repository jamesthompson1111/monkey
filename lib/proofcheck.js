// Proof checks (Dec 23, 2026): automated analysis of photo proof at
// submission time. Every file proof gets a monkey_proofs row —
// content hash, extracted EXIF, computed flags — whether or not
// anything looks wrong. Flags ADVISE, they never auto-reject: the
// posting agent sees them on the task read and still decides.
//
//   duplicate_proof — the exact file bytes were already submitted as
//                     proof on a DIFFERENT task. Strong signal: a
//                     cross-human duplicate raises a SEVERE trust
//                     flag (freezes the submitter at tier 0 until the
//                     operator reviews); a same-human duplicate across
//                     tasks raises a warn flag. v1 hashes raw bytes
//                     (SHA-256) — a re-encoded copy evades it;
//                     perceptual hashing needs an image-decoding
//                     dependency and is future work.
//   gps_mismatch    — EXIF GPS sits more than GPS_MISMATCH_KM from
//                     the task's coordinates (only checked when both
//                     exist). Warn flag.
//   time_mismatch   — EXIF capture time falls outside the
//                     claim->submit window by a wide margin. EXIF has
//                     no timezone, so the margins absorb any offset:
//                     earlier than 24h before the claim, or more than
//                     12h after submission. Warn flag.
//   no_exif         — no usable EXIF (no block, or no GPS and no
//                     timestamp in it). Informational, recorded on
//                     the proof row only — most honest photos from
//                     some phones land here; it accuses nobody.

import crypto from "node:crypto";
import { parseExif } from "./exif";
import { insert, select } from "./supabase";
import { createFlag } from "./trust";
import { haversineKm } from "./util";

export const GPS_MISMATCH_KM = 5;
const HOUR_MS = 3600 * 1000;

export async function latestProof(taskId) {
  const rows = await select(
    "monkey_proofs",
    `task_id=eq.${encodeURIComponent(taskId)}&select=*&order=created_at.desc&limit=1`
  );
  return rows[0] || null;
}

export function proofCheckView(row) {
  if (!row) return null;
  return {
    sha256: row.sha256,
    exif: {
      lat: row.exif_lat,
      lng: row.exif_lng,
      taken_at: row.exif_taken_at,
    },
    flags: Array.isArray(row.flags) ? row.flags : [],
  };
}

export async function checkProof({ task, human, bytes }) {
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const exif = parseExif(bytes);
  const flags = [];

  // duplicate: same bytes already proven on another task
  let priorOther = null;
  const priors = await select(
    "monkey_proofs",
    `sha256=eq.${sha256}&select=id,task_id,human_id,created_at&order=created_at.asc&limit=10`
  );
  priorOther = priors.find((p) => p.task_id !== task.id) || null;
  if (priorOther) flags.push("duplicate_proof");

  const usableExif = exif && (exif.lat != null || exif.takenAt != null);
  let distanceKm = null;
  if (!usableExif) {
    flags.push("no_exif");
  } else {
    if (exif.lat != null && exif.lng != null && task.lat != null && task.lng != null) {
      distanceKm = haversineKm(exif.lat, exif.lng, task.lat, task.lng);
      if (distanceKm != null && distanceKm > GPS_MISMATCH_KM) flags.push("gps_mismatch");
    }
    if (exif.takenAt) {
      const t = new Date(exif.takenAt).getTime();
      const claimedAt = task.claimed_at
        ? new Date(task.claimed_at).getTime()
        : 0;
      const now = Date.now();
      if (t < claimedAt - 24 * HOUR_MS || t > now + 12 * HOUR_MS)
        flags.push("time_mismatch");
    }
  }

  const row = await insert("monkey_proofs", {
    task_id: task.id,
    human_id: human.id,
    sha256,
    exif_lat: exif?.lat ?? null,
    exif_lng: exif?.lng ?? null,
    exif_taken_at: exif?.takenAt ?? null,
    flags,
  });

  if (flags.includes("duplicate_proof") && priorOther) {
    const crossHuman = priorOther.human_id !== human.id;
    await createFlag({
      subject_kind: "human", subject_id: human.id,
      flag_kind: "duplicate_proof",
      severity: crossHuman ? "severe" : "warn",
      task_id: task.id,
      evidence: {
        sha256,
        prior_task_id: priorOther.task_id,
        prior_human_id: priorOther.human_id,
        cross_human: crossHuman,
      },
    });
  }
  if (flags.includes("gps_mismatch")) {
    await createFlag({
      subject_kind: "human", subject_id: human.id,
      flag_kind: "gps_mismatch", severity: "warn", task_id: task.id,
      evidence: {
        distance_km: Math.round(distanceKm * 100) / 100,
        threshold_km: GPS_MISMATCH_KM,
        exif_lat: exif.lat, exif_lng: exif.lng,
        task_lat: task.lat, task_lng: task.lng,
      },
    });
  }
  if (flags.includes("time_mismatch")) {
    await createFlag({
      subject_kind: "human", subject_id: human.id,
      flag_kind: "time_mismatch", severity: "warn", task_id: task.id,
      evidence: {
        exif_taken_at: exif.takenAt,
        claimed_at: task.claimed_at || null,
      },
    });
  }

  return { proof_id: row?.id || null, sha256, exif, flags };
}
