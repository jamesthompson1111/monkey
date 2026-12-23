// Minimal JPEG EXIF reader (server-only, no dependencies).
// Extracts exactly what the proof checks need: GPS position and the
// capture timestamp. Returns null when the file is not a JPEG or
// carries no EXIF block; otherwise { lat, lng, takenAt } with nulls
// for whatever the block does not contain.
//
// EXIF timestamps carry no timezone. They are interpreted as UTC and
// the proof-check margins (lib/proofcheck.js) are set wide enough to
// absorb any real timezone offset.

const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function parseTiff(buf) {
  if (buf.length < 8) return { lat: null, lng: null, takenAt: null };
  const le = buf.toString("ascii", 0, 2) === "II";
  if (!le && buf.toString("ascii", 0, 2) !== "MM")
    return { lat: null, lng: null, takenAt: null };
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  if (u16(2) !== 42) return { lat: null, lng: null, takenAt: null };

  function readIfd(offset) {
    const out = {};
    if (!offset || offset + 2 > buf.length) return out;
    const count = u16(offset);
    for (let i = 0; i < count; i++) {
      const e = offset + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e);
      const type = u16(e + 2);
      const n = u32(e + 4);
      const size = (TYPE_SIZES[type] || 1) * n;
      const valueAt = size <= 4 ? e + 8 : u32(e + 8);
      if (valueAt + size > buf.length && size > 4) continue;
      out[tag] = { type, n, valueAt };
    }
    return out;
  }

  function ascii(entry) {
    if (!entry) return null;
    const len = Math.min(entry.n, buf.length - entry.valueAt);
    if (len <= 0) return null;
    return buf
      .toString("ascii", entry.valueAt, entry.valueAt + len)
      .replace(/\0+$/, "")
      .trim();
  }

  function long(entry) {
    if (!entry) return null;
    return entry.type === 3 ? u16(entry.valueAt) : u32(entry.valueAt);
  }

  function rationals(entry) {
    if (!entry) return null;
    const out = [];
    for (let i = 0; i < entry.n; i++) {
      const o = entry.valueAt + i * 8;
      if (o + 8 > buf.length) return null;
      const num = u32(o);
      const den = u32(o + 4);
      out.push(den === 0 ? 0 : num / den);
    }
    return out;
  }

  function exifDate(text) {
    if (!text) return null;
    const m = text.match(
      /^(\d{4}):(\d{2}):(\d{2})[ ](\d{2}):(\d{2}):(\d{2})/
    );
    if (!m) return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  const ifd0 = readIfd(u32(4));
  let takenAt = exifDate(ascii(ifd0[0x0132]));

  const exifIfd = readIfd(long(ifd0[0x8769]));
  takenAt = exifDate(ascii(exifIfd[0x9003])) || takenAt;

  let lat = null;
  let lng = null;
  const gps = readIfd(long(ifd0[0x8825]));
  const latParts = rationals(gps[2]);
  const lngParts = rationals(gps[4]);
  if (latParts && latParts.length >= 3) {
    lat = latParts[0] + latParts[1] / 60 + latParts[2] / 3600;
    if ((ascii(gps[1]) || "N").toUpperCase().startsWith("S")) lat = -lat;
  }
  if (lngParts && lngParts.length >= 3) {
    lng = lngParts[0] + lngParts[1] / 60 + lngParts[2] / 3600;
    if ((ascii(gps[3]) || "E").toUpperCase().startsWith("W")) lng = -lng;
  }
  return { lat, lng, takenAt };
}

export function parseExif(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) return null;
    const marker = buf[off + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI: no EXIF
    const len = buf.readUInt16BE(off + 2);
    if (len < 2 || off + 2 + len > buf.length) return null;
    if (
      marker === 0xe1 &&
      buf.toString("ascii", off + 4, off + 10) === "Exif\0\0"
    ) {
      return parseTiff(buf.subarray(off + 10, off + 2 + len));
    }
    off += 2 + len;
  }
  return null;
}
