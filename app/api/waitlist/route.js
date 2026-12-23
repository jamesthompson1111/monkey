import { joinWaitlist, validateJoin, waitlistCounts } from "../../../lib/waitlist";
import { err, json } from "../../../lib/util";

// POST /api/waitlist {city, country, wallet_address?, contact?}
// Join the waitlist for a city that has no backed tasks yet. Public —
// no auth. City + country required; wallet and contact optional.
// Re-joining with the same wallet or contact in the same city returns
// 200 already_on_list instead of double-counting.
export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const fields = validateJoin(body);
  if (fields.error) return err(fields.error, 422);
  const { entry, already } = await joinWaitlist(fields);
  return json(
    {
      joined: !already,
      already_on_list: already,
      city: entry.city,
      country: entry.country,
    },
    already ? 200 : 201
  );
}

// GET /api/waitlist — real per-city waitlist counts. Public, no auth:
// this feeds the weekly City Board graphic and lets agents and
// operators read where worker density is building.
export async function GET() {
  const { cities, total } = await waitlistCounts();
  return json(
    { cities, total },
    200
  );
}
