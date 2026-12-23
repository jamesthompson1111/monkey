import crypto from "node:crypto";

export function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function newAgentKey() {
  return `mk_live_${crypto.randomBytes(24).toString("base64url")}`;
}

// Money is stored as numeric(20,8); JS numbers are fine at MVP scale.
// Round to 8dp to keep ledger sums clean.
export function money(n) {
  return Math.round(Number(n) * 1e8) / 1e8;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  if ([lat1, lng1, lat2, lng2].some((v) => v == null || Number.isNaN(v)))
    return null;
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function json(data, status = 200) {
  return Response.json(data, { status });
}

export function err(error, status = 400, extra = {}) {
  return Response.json({ error, ...extra }, { status });
}
