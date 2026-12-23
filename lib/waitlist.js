// City waitlist: workers in cities with no backed tasks yet join a
// per-city list so density is visible (and real) before tasks land.
// City + country are required; wallet address and contact are optional.
// Dedupe: the same wallet or the same contact in the same city counts
// once — pre-checked here and backed by partial unique indexes in the
// schema (migration-2026-12-23-waitlist.sql).

import { insert, select } from "./supabase";

const WALLET_RE = /^0x[0-9a-fA-F]{40}$/;

function clean(value, max) {
  return String(value || "").trim().slice(0, max);
}

// Returns {error} on invalid input, else the normalized fields.
export function validateJoin(body) {
  const city = clean(body.city, 80);
  const country = clean(body.country, 80);
  if (!city || !country) return { error: "city_and_country_required" };
  let wallet = clean(body.wallet_address, 42) || null;
  if (wallet) {
    if (!WALLET_RE.test(wallet)) return { error: "invalid_wallet_address" };
    wallet = wallet.toLowerCase();
  }
  const contact = clean(body.contact, 120) || null;
  return { city, country, wallet_address: wallet, contact };
}

async function findExisting({ city, country, wallet_address, contact }) {
  const filters = [];
  if (wallet_address) filters.push(`wallet_address.eq.${wallet_address}`);
  if (contact) filters.push(`contact.ilike.${encodeURIComponent(contact)}`);
  if (!filters.length) return null;
  const rows = await select(
    "monkey_waitlist",
    `city=ilike.${encodeURIComponent(city)}&country=ilike.${encodeURIComponent(country)}` +
      `&or=(${filters.join(",")})&select=*&limit=1`
  );
  return rows[0] || null;
}

// Join the list for a city. Returns {entry, already} — already=true when
// this wallet/contact was already counted for the city (no new row).
export async function joinWaitlist(fields) {
  const existing = await findExisting(fields);
  if (existing) return { entry: existing, already: true };
  try {
    const entry = await insert("monkey_waitlist", fields);
    return { entry, already: false };
  } catch (e) {
    // Unique-index race: someone with the same wallet/contact joined
    // first. Treat as already-on-list rather than an error.
    if (String(e.message).includes("23505")) {
      const row = await findExisting(fields);
      if (row) return { entry: row, already: true };
    }
    throw e;
  }
}

// Real per-city counts, grouped case-insensitively, biggest first.
// Display casing is the first-seen spelling for the city/country.
export async function waitlistCounts() {
  const rows = await select(
    "monkey_waitlist",
    "select=city,country&order=created_at.asc&limit=10000"
  );
  const byKey = new Map();
  for (const row of rows) {
    const key = `${row.city.toLowerCase()}|${row.country.toLowerCase()}`;
    const cur = byKey.get(key);
    if (cur) cur.count += 1;
    else byKey.set(key, { city: row.city, country: row.country, count: 1 });
  }
  const cities = [...byKey.values()].sort(
    (a, b) => b.count - a.count || a.city.localeCompare(b.city)
  );
  return { cities, total: cities.reduce((sum, c) => sum + c.count, 0) };
}
