// Thin Supabase PostgREST + Storage client (server-only).
// Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// All monkey_* tables have RLS enabled with default-deny, so every call
// uses the service-role key from server routes. The key never reaches a
// browser — the human app talks only to this app's own API routes.

const URL_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export function supabaseConfigured() {
  return Boolean(URL_BASE && SERVICE_KEY);
}

async function rest(path, options = {}) {
  const res = await fetch(`${URL_BASE}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export async function insert(table, row) {
  const rows = await rest(table, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(row),
  });
  return rows?.[0] || null;
}

export async function update(table, filter, patch) {
  const rows = await rest(`${table}?${filter}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(patch),
  });
  return rows || [];
}

// Conditional update: PATCH only rows still matching `filter` (which
// carries the expected status). Returns the updated rows; empty means
// the state moved first (lost race) — callers treat that as a conflict.
export async function updateWhere(table, filter, patch) {
  return update(table, filter, patch);
}

export async function select(table, query) {
  return (await rest(`${table}?${query}`)) || [];
}

export async function selectOne(table, query) {
  const rows = await select(table, query);
  return rows[0] || null;
}

export async function remove(table, filter) {
  return rest(`${table}?${filter}`, { method: "DELETE" });
}

// ---- Storage (proof photos, private bucket "monkey-proofs") ----

export async function uploadProof(path, bytes, contentType) {
  const res = await fetch(
    `${URL_BASE}/storage/v1/object/monkey-proofs/${path}`,
    {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "content-type": contentType || "application/octet-stream",
        "x-upsert": "true",
      },
      body: bytes,
      cache: "no-store",
    }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Storage HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return path;
}

export async function signedProofUrl(path, expiresInSec = 3600) {
  const res = await fetch(
    `${URL_BASE}/storage/v1/object/sign/monkey-proofs/${path}`,
    {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ expiresIn: expiresInSec }),
      cache: "no-store",
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  return data?.signedURL ? `${URL_BASE}/storage/v1${data.signedURL}` : null;
}
