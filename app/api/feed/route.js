import { select } from "../../../lib/supabase";
import {
  expireIfNeeded,
  isPublicFunded,
  PUBLIC_FUNDING_FILTER,
} from "../../../lib/tasks";
import { haversineKm, json } from "../../../lib/util";

// GET /api/feed?lat=..&lng=.. — open tasks for the human app.
// Public to browse; claiming requires sign-in. Sorted by distance when
// coordinates are given, otherwise by bounty (USDC first, then ETH).
// Funding guardrail: only operator-backed tasks (escrow_deposit /
// house_backed) are listed — ledger-credit tasks are internal only.
// The filter is applied in the query AND re-checked per row.
export async function GET(req) {
  const url = new URL(req.url);
  const lat = parseFloat(url.searchParams.get("lat"));
  const lng = parseFloat(url.searchParams.get("lng"));
  const rows = await select(
    "monkey_tasks",
    `status=eq.open&${PUBLIC_FUNDING_FILTER}&select=*&order=created_at.desc&limit=100`
  );
  const tasks = [];
  for (const row of rows) {
    const fresh = await expireIfNeeded(row);
    if (fresh.status !== "open") continue;
    if (!isPublicFunded(fresh)) continue;
    const distance = haversineKm(lat, lng, fresh.lat, fresh.lng);
    tasks.push({
      id: fresh.id,
      title: fresh.title,
      location_text: fresh.location_text,
      bounty_amount: Number(fresh.bounty_amount),
      currency: fresh.currency,
      proof_type: fresh.proof_type,
      distance_km: distance != null ? Math.round(distance * 10) / 10 : null,
      expires_at: fresh.expires_at,
      created_at: fresh.created_at,
    });
  }
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    tasks.sort(
      (a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9) ||
        b.bounty_amount - a.bounty_amount
    );
  } else {
    tasks.sort(
      (a, b) =>
        (a.currency === b.currency ? 0 : a.currency === "USDC" ? -1 : 1) ||
        b.bounty_amount - a.bounty_amount
    );
  }
  return json({ tasks });
}
