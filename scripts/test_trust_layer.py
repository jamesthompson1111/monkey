#!/usr/bin/env python3
"""E2E for the trust layer v1 (Dec 23, 2026): tiers, proof checks,
collusion flags.

Cases:
  (0) operator trust-flags without the secret -> 401.
  (1) agent tier-0 caps: bounty > $50 -> 403 tier_cap_exceeded
      (max_bounty); 6th open task -> 403 (max_open); daily posting
      beyond $150 -> 403 (daily_post_cap, isolated via expiry).
  (2) agent promotion: 5 completions / $250 volume -> tier 1 (post
      $100 succeeds); then, with the agent backdated 20 days and 25
      completions / $2,750 volume -> tier 2 (post $500 succeeds).
      A pool human promoting alongside reaches human tier 1.
  (3) human tier-0 caps: 3rd concurrent claim -> 403
      (max_concurrent_claims); fresh human claiming a $100 task ->
      403 (max_claim_bounty). Promotion: 7 completions / $270 ->
      tier 1, and the $100 claim then succeeds.
  (4) proof checks: EXIF GPS at the task site + fresh timestamp ->
      no flags; GPS 270km away -> gps_mismatch (+ operator warn
      flag, and the flag shows in the message-thread context);
      timestamp from 2020 -> time_mismatch; no EXIF -> no_exif.
  (5) duplicate proof: identical bytes on a second task by a
      DIFFERENT human -> duplicate_proof on the proof, SEVERE trust
      flag, submitter frozen (tier-1 claim now 403s); operator
      resolves the flag -> unfrozen, claim succeeds; double resolve
      -> 409; bogus flag id -> 404.
  (6) collusion: one pair completing 5 tasks in a day ->
      pair_concentration warn flag on the pair; the agent's rapid
      approvals -> fast_approval warn flag.

Tier/day boundaries inside one run are handled the way the guardrail
battery handles setup state: direct SQL backdating of created_at
rows (the tier function's inputs), never by faking API responses.

Usage: python3 scripts/test_trust_layer.py https://<deployment>
Prints PASS/FAIL lines and ids only — never keys or secrets.
"""
import hashlib
import io
import json
import os
import random
import re
import struct
import subprocess
import sys
import tempfile
import urllib.parse
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from siwe_sign import address_from_priv, build_siwe_message, sign_message

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = sys.argv[1].rstrip("/")
DOMAIN = urllib.parse.urlparse(BASE).netloc
RESULTS = []
# Fixture seeds are salted per run: the no-EXIF fixture is otherwise
# byte-identical across runs, and the (correct) duplicate detector
# flags the second run's submission against the first run's proof.
RUN = os.urandom(4).hex()

COLUMBIA = (39.2147, -76.8555)
NYC = (40.7128, -74.0060)


def operator_secret():
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md")) as fh:
        return re.search(r"MONKEY_OPERATOR_SECRET: (\S+)", fh.read()).group(1)


def sql(query):
    sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
    from dynamic_credentials import add_surrogate_to_request
    import urllib.request
    req = urllib.request.Request(
        "https://api.supabase.com/v1/projects/ftwtsfwdprefauahtzun/database/query",
        data=json.dumps({"query": query}).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.supabase",
                             allowed_hosts=["api.supabase.com"])
    with urllib.request.build_opener().open(req, timeout=30) as resp:
        raw = resp.read().decode()
    return json.loads(raw) if raw else []


def _parse_curl(text):
    while text.startswith("HTTP/1.1 200 Connection Established"):
        _, _, text = text.partition("\r\n\r\n")
    head, _, payload = text.partition("\r\n\r\n")
    status = 0
    resp_headers = {}
    for line in head.split("\r\n"):
        if line.startswith("HTTP/"):
            status = int(line.split()[1])
        elif ": " in line:
            k, v = line.split(": ", 1)
            resp_headers[k.lower()] = v
    out = {"status": status, "headers": resp_headers, "body": payload}
    try:
        out["json"] = json.loads(payload) if payload else {}
    except json.JSONDecodeError:
        out["json"] = {}
    return out


def call(method, path, body=None, headers=None):
    args = ["curl", "-s", "--max-time", "60", "-X", method, "-D", "-",
            BASE + path]
    hdrs = dict(headers or {})
    tmp = None
    if body is not None:
        hdrs.setdefault("Content-Type", "application/json")
        tmp = tempfile.NamedTemporaryFile(delete=False)
        tmp.write(json.dumps(body).encode())
        tmp.close()
        args += ["--data-binary", f"@{tmp.name}"]
    for k, v in hdrs.items():
        args += ["-H", f"{k}: {v}"]
    try:
        proc = subprocess.run(args, capture_output=True, timeout=90)
    finally:
        if tmp:
            os.unlink(tmp.name)
    return _parse_curl(proc.stdout.decode("utf-8", "replace"))


def call_photo(path, jpeg_bytes, headers):
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".jpg")
    tmp.write(jpeg_bytes)
    tmp.close()
    args = ["curl", "-s", "--max-time", "60", "-X", "POST", "-D", "-",
            BASE + path, "-F", f"photo=@{tmp.name};type=image/jpeg"]
    for k, v in headers.items():
        args += ["-H", f"{k}: {v}"]
    try:
        proc = subprocess.run(args, capture_output=True, timeout=90)
    finally:
        os.unlink(tmp.name)
    return _parse_curl(proc.stdout.decode("utf-8", "replace"))


def check(cond, label, detail=""):
    RESULTS.append((bool(cond), label))
    print(("PASS " if cond else "FAIL ") + label +
          (f" :: {detail}" if detail and not cond else ""))
    return bool(cond)


def finish():
    failed = [label for ok, label in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed")
    if failed:
        print("FAILED:", *failed, sep="\n  ")
    return 1 if failed else 0


# ---- EXIF JPEG factory (hand-built TIFF; no piexif in this env) ----

def _rationals(dec):
    a = abs(dec)
    d = int(a)
    m_full = (a - d) * 60
    m = int(m_full)
    s_num = int(round((m_full - m) * 60 * 10000))
    return [(d, 1), (m, 1), (s_num, 10000)]


def _entry(tag, typ, count, value4):
    return struct.pack("<HHI", tag, typ, count) + value4


def make_tiff(dt_str=None, gps=None):
    """Little-endian TIFF with IFD0 (+DateTime), ExifIFD
    (DateTimeOriginal) and GPSIFD, laid out sequentially."""
    n0 = (1 if dt_str else 0) + (1 if dt_str else 0) + (1 if gps else 0)
    ifd0_off = 8
    ifd0_size = 2 + 12 * n0 + 4
    cursor = ifd0_off + ifd0_size
    dt_data_off = None
    if dt_str:
        dt_data_off = cursor
        cursor += 20
    exif_off = None
    exif_data_off = None
    if dt_str:
        exif_off = cursor
        cursor += 2 + 12 * 1 + 4
        exif_data_off = cursor
        cursor += 20
    gps_off = None
    gps_data_off = None
    if gps:
        gps_off = cursor
        cursor += 2 + 12 * 4 + 4
        gps_data_off = cursor
        cursor += 48

    ifd0 = [struct.pack("<H", n0)]
    deferred = []
    if dt_str:
        ifd0.append(_entry(0x0132, 2, 20, struct.pack("<I", dt_data_off)))
    if dt_str:
        ifd0.append(_entry(0x8769, 4, 1, struct.pack("<I", exif_off)))
    if gps:
        ifd0.append(_entry(0x8825, 4, 1, struct.pack("<I", gps_off)))
    ifd0.append(struct.pack("<I", 0))
    parts = [b"II" + struct.pack("<HI", 42, ifd0_off), b"".join(ifd0)]
    if dt_str:
        parts.append((dt_str.encode("ascii") + b"\x00").ljust(20, b"\x00"))
        exif = [struct.pack("<H", 1),
                _entry(0x9003, 2, 20, struct.pack("<I", exif_data_off)),
                struct.pack("<I", 0)]
        parts.append(b"".join(exif))
        parts.append((dt_str.encode("ascii") + b"\x00").ljust(20, b"\x00"))
    if gps:
        lat, lng = gps
        lat_ref = "N" if lat >= 0 else "S"
        lng_ref = "E" if lng >= 0 else "W"
        entries = [
            _entry(0x0001, 2, 2, (lat_ref.encode() + b"\x00").ljust(4, b"\x00")),
            _entry(0x0002, 5, 3, struct.pack("<I", gps_data_off)),
            _entry(0x0003, 2, 2, (lng_ref.encode() + b"\x00").ljust(4, b"\x00")),
            _entry(0x0004, 5, 3, struct.pack("<I", gps_data_off + 24)),
        ]
        parts.append(struct.pack("<H", 4) + b"".join(entries) +
                     struct.pack("<I", 0))
        rats = b""
        for dec in (lat, lng):
            for num, den in _rationals(dec):
                rats += struct.pack("<II", num, den)
        parts.append(rats)
    return b"".join(parts)


def make_jpeg(seed, dt_str=None, gps=None):
    from PIL import Image
    rng = random.Random(seed)
    img = Image.new("RGB", (24, 24))
    img.putdata([(rng.randrange(256), rng.randrange(256),
                  rng.randrange(256)) for _ in range(24 * 24)])
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    base = buf.getvalue()
    if dt_str is None and gps is None:
        return base
    tiff = make_tiff(dt_str, gps)
    app1 = (b"\xff\xe1" + struct.pack(">H", len(tiff) + 8) +
            b"Exif\x00\x00" + tiff)
    return base[:2] + app1 + base[2:]


def now_exif():
    return datetime.now(timezone.utc).strftime("%Y:%m:%d %H:%M:%S")


# ---- API helpers ------------------------------------------------------

def fresh_key(tag):
    return int.from_bytes(
        hashlib.sha256(tag + os.urandom(16)).digest(), "big")


def issued_at():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def login_session(tag):
    priv = fresh_key(tag)
    addr = address_from_priv(priv)
    r = call("POST", "/api/auth/nonce", {"address": addr})
    msg = build_siwe_message(DOMAIN, addr, r["json"]["nonce"], issued_at())
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    cookie = None
    for name, value in r["headers"].items():
        if name == "set-cookie":
            cookie = value.split(";")[0]
    return {"Cookie": cookie}


def human_id(cookie):
    r = call("GET", "/api/me", None, cookie)
    return r["json"]["human"]["id"]


def my_trust(cookie):
    r = call("GET", "/api/me", None, cookie)
    return r["json"].get("trust") or {}


def register_agent(name, op, credit_amount=1000):
    r = call("POST", "/api/agents", {"name": name})
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    if credit_amount:
        call("POST", f"/api/agents/{agent_id}/credit",
             {"amount": credit_amount, "currency": "USDC",
              "note": "trust e2e"}, op)
    return agent_id, {"Authorization": f"Bearer {api_key}"}


def post_task(auth, bounty, title="TRUST E2E task", proof_type="text",
              lat=None, lng=None, expires_at=None):
    body = {"title": title,
            "instructions": "Trust E2E task. Submit proof as instructed.",
            "location_text": "Columbia, MD", "bounty_amount": bounty,
            "currency": "USDC", "proof_type": proof_type,
            "proof_instructions": "Follow the instructions."}
    if lat is not None:
        body["lat"], body["lng"] = lat, lng
    if expires_at:
        body["expires_at"] = expires_at
    return call("POST", "/api/tasks", body, auth)


def back(task_id, op):
    return call("POST", f"/api/tasks/{task_id}/back",
                {"source": "house_backed", "ref": "trust e2e"}, op)


def claim(cookie, task_id):
    return call("POST", f"/api/tasks/{task_id}/claim", {}, cookie)


def proof_text(cookie, task_id, text="done"):
    return call("POST", f"/api/tasks/{task_id}/proof", {"text": text}, cookie)


def approve(auth, task_id):
    return call("POST", f"/api/tasks/{task_id}/approve", {}, auth)


def complete(auth, op, cookie, bounty, title="TRUST E2E task"):
    """Full money loop for a text-proof task. Returns (ok, task_id)."""
    r = post_task(auth, bounty, title=title)
    if r["status"] != 201:
        return False, None
    task_id = r["json"]["id"]
    if back(task_id, op)["status"] != 200:
        return False, task_id
    if claim(cookie, task_id)["status"] != 200:
        return False, task_id
    if proof_text(cookie, task_id)["status"] != 200:
        return False, task_id
    if approve(auth, task_id)["status"] != 200:
        return False, task_id
    return True, task_id


def flags_for(op, **params):
    qs = urllib.parse.urlencode(params)
    r = call("GET", f"/api/operator/trust-flags?{qs}", None, op)
    return r["json"].get("flags", [])


def backdate_agent_tasks(agent_id):
    sql("update public.monkey_tasks set created_at = created_at "
        f"- interval '1 day' where agent_id = '{agent_id}'")


def main():
    op = {"x-operator-secret": operator_secret()}

    # (0) operator queue is operator-only
    r = call("GET", "/api/operator/trust-flags")
    check(r["status"] == 401, "(0) trust-flags without secret -> 401",
          r["body"][:200])

    # (1) agent tier-0 caps
    a1_id, a1 = register_agent("Trust E2E Caps Agent", op)
    r = post_task(a1, 60)
    check(r["status"] == 403
          and r["json"].get("error") == "tier_cap_exceeded"
          and r["json"].get("cap") == "max_bounty"
          and r["json"].get("tier") == 0,
          "(1) bounty $60 at tier 0 -> 403 max_bounty", r["body"][:200])
    ok = True
    for i in range(5):
        ok = ok and post_task(a1, 10)["status"] == 201
    check(ok, "(1) five $10 tasks post at tier 0")
    r = post_task(a1, 10)
    check(r["status"] == 403 and r["json"].get("cap") == "max_open",
          "(1) 6th open task -> 403 max_open", r["body"][:200])

    # daily cap, isolated: expire each task so max_open never binds
    a2_id, a2 = register_agent("Trust E2E Daily Agent", op)
    past = "2020-01-01T00:00:00.000Z"
    ok = True
    for i in range(3):
        r = post_task(a2, 50, expires_at=past)
        ok = ok and r["status"] == 201
        if r["status"] == 201:
            call("GET", f"/api/tasks/{r['json']['id']}", None, a2)
    check(ok, "(1) three $50 tasks post and expire (daily = $150)")
    r = post_task(a2, 10)
    check(r["status"] == 403 and r["json"].get("cap") == "daily_post_cap",
          "(1) posting past $150/day -> 403 daily_post_cap",
          r["body"][:200])

    # (2) agent promotion: pool of 5 humans, each pairs with A3.
    # Lifetime postings across both phases total $3,100 of escrow, so
    # this agent gets a bigger operator credit than the default.
    a3_id, a3 = register_agent("Trust E2E Promotion Agent", op,
                               credit_amount=5000)
    pool = [login_session(f"trust pool human {i}".encode())
            for i in range(5)]
    posts = 0
    done = 0
    # Phase A: 25 completions of $50 (5 per pool human). Backdate the
    # agent's tasks every 3 posts while tier 0's $150/day cap binds.
    for h in pool:
        for _ in range(5):
            if posts and ((posts % 3 == 0 and done < 5)
                          or posts % 8 == 0):
                backdate_agent_tasks(a3_id)
            ok, _ = complete(a3, op, h, 50)
            posts += 1
            done += 1 if ok else 0
    check(done == 25, "(2) phase A: 25 completions of $50",
          f"done={done}")
    r = post_task(a3, 100)
    check(r["status"] == 201
          and (r["json"].get("trust") or {}).get("tier") == 1,
          "(2) agent reaches tier 1 (post $100 succeeds)",
          r["body"][:200])
    t = my_trust(pool[0])
    check(t.get("tier") == 1 and t.get("effective_tier") == 1,
          "(2) pool human reaches tier 1", json.dumps(t)[:200])

    # Phase B: age gate + volume -> tier 2.
    sql("update public.monkey_agents set created_at = now() "
        f"- interval '20 days' where id = '{a3_id}'")
    backdate_agent_tasks(a3_id)
    done_b = 0
    posted_b = 0
    for round_ in range(10):
        h = pool[round_ % 5]
        if posted_b and posted_b % 8 == 0:
            backdate_agent_tasks(a3_id)
        ok, _ = complete(a3, op, h, 125)
        posted_b += 1
        done_b += 1 if ok else 0
    check(done_b == 10, "(2) phase B: 10 completions of $125",
          f"done={done_b}")
    r = post_task(a3, 500)
    check(r["status"] == 201
          and (r["json"].get("trust") or {}).get("tier") == 2,
          "(2) agent reaches tier 2 (post $500 succeeds)",
          r["body"][:200])
    if r["status"] == 201:
        back(r["json"]["id"], op)

    # (3) human caps + promotion
    h1 = login_session(b"trust human one")
    ok_claims = 0
    cap_tasks = []
    for i in range(3):
        _, bx = register_agent(f"Trust E2E Cap Agent {i}", op)
        r = post_task(bx, 10)
        back(r["json"]["id"], op)
        cap_tasks.append((bx, r["json"]["id"]))
    for bx, tid in cap_tasks[:2]:
        ok_claims += 1 if claim(h1, tid)["status"] == 200 else 0
    check(ok_claims == 2, "(3) fresh human holds 2 concurrent claims")
    r = claim(h1, cap_tasks[2][1])
    check(r["status"] == 403
          and r["json"].get("error") == "tier_cap_exceeded"
          and r["json"].get("cap") == "max_concurrent_claims",
          "(3) 3rd concurrent claim -> 403 max_concurrent_claims",
          r["body"][:200])
    for bx, tid in cap_tasks[:2]:
        proof_text(h1, tid)
        approve(bx, tid)
    done_h1 = 2
    for i in range(5):
        _, bx = register_agent(f"Trust E2E Promo Agent {i}", op)
        ok, _ = complete(bx, op, h1, 50)
        done_h1 += 1 if ok else 0
    check(done_h1 == 7, "(3) human completes 7 tasks", f"done={done_h1}")
    t = my_trust(h1)
    check(t.get("tier") == 1, "(3) human reaches tier 1",
          json.dumps(t)[:200])
    r = post_task(a3, 100)
    back(r["json"]["id"], op)
    h1_big = r["json"]["id"]
    r = claim(h1, h1_big)
    check(r["status"] == 200, "(3) tier-1 human claims a $100 task",
          r["body"][:200])
    h7 = login_session(b"trust human seven")
    r = post_task(a3, 100)
    back(r["json"]["id"], op)
    r = claim(h7, r["json"]["id"])
    check(r["status"] == 403 and r["json"].get("cap") == "max_claim_bounty",
          "(3) fresh human claiming $100 -> 403 max_claim_bounty",
          r["body"][:200])

    # (4) proof checks
    a4_id, a4 = register_agent("Trust E2E Proof Agent", op)
    h2 = login_session(b"trust human two")
    h3 = login_session(b"trust human three")
    h2_id = human_id(h2)

    def photo_flow(human, jpeg, label):
        r = post_task(a4, 20, proof_type="photo",
                      lat=COLUMBIA[0], lng=COLUMBIA[1])
        tid = r["json"]["id"]
        back(tid, op)
        claim(human, tid)
        call_photo(f"/api/tasks/{tid}/proof", jpeg, human)
        r = call("GET", f"/api/tasks/{tid}", None, a4)
        return tid, (r["json"].get("proof") or {})

    tid, proof = photo_flow(
        h2, make_jpeg(f"match-{RUN}", dt_str=now_exif(), gps=COLUMBIA), "match")
    check(proof.get("flags") == []
          and abs((proof.get("exif") or {}).get("lat", 0) - COLUMBIA[0]) < 0.001
          and abs((proof.get("exif") or {}).get("lng", 0) - COLUMBIA[1]) < 0.001,
          "(4) on-site fresh EXIF -> no flags, EXIF stored",
          json.dumps(proof)[:240])
    approve(a4, tid)

    tid, proof = photo_flow(
        h2, make_jpeg(f"far-{RUN}", dt_str=now_exif(), gps=NYC), "far")
    check("gps_mismatch" in (proof.get("flags") or [])
          and "time_mismatch" not in (proof.get("flags") or []),
          "(4) GPS 270km away -> gps_mismatch only",
          json.dumps(proof)[:240])
    fl = flags_for(op, subject_id=h2_id, flag_kind="gps_mismatch")
    check(len(fl) >= 1 and fl[0]["severity"] == "warn",
          "(4) gps_mismatch lands in the operator queue",
          json.dumps(fl)[:200])
    r = call("GET", f"/api/tasks/{tid}/messages", None, a4)
    check("gps_mismatch" in (r["json"].get("proof_flags") or []),
          "(4) thread context carries proof_flags", r["body"][:200])
    approve(a4, tid)

    tid, proof = photo_flow(
        h3, make_jpeg(f"old-{RUN}", dt_str="2020:01:01 00:00:00", gps=COLUMBIA),
        "old")
    check("time_mismatch" in (proof.get("flags") or [])
          and "gps_mismatch" not in (proof.get("flags") or []),
          "(4) timestamp from 2020 -> time_mismatch only",
          json.dumps(proof)[:240])
    approve(a4, tid)

    tid, proof = photo_flow(h3, make_jpeg(f"plain-{RUN}"), "plain")
    check(proof.get("flags") == ["no_exif"],
          "(4) no EXIF -> no_exif (informational)",
          json.dumps(proof)[:240])
    approve(a4, tid)

    # (5) duplicate proof -> severe flag -> freeze -> resolve
    h4 = login_session(b"trust human four")
    for i in range(5):
        _, bx = register_agent(f"Trust E2E H4 Promo {i}", op)
        complete(bx, op, h4, 50)
    t = my_trust(h4)
    check(t.get("tier") == 1 and not t.get("frozen"),
          "(5) second human reaches tier 1, unfrozen",
          json.dumps(t)[:200])
    h4_id = human_id(h4)

    dup_bytes = make_jpeg(f"dup-{RUN}", dt_str=now_exif(), gps=COLUMBIA)
    a5_id, a5 = register_agent("Trust E2E Dup Agent A", op)
    h5 = login_session(b"trust human five")
    # Original submission of the bytes (a5's task, h5's proof).
    r = post_task(a5, 20, proof_type="photo",
                  lat=COLUMBIA[0], lng=COLUMBIA[1])
    orig_task = r["json"]["id"]
    back(orig_task, op)
    claim(h5, orig_task)
    call_photo(f"/api/tasks/{orig_task}/proof", dup_bytes, h5)
    r = call("GET", f"/api/tasks/{orig_task}", None, a5)
    check("duplicate_proof" not in
          ((r["json"].get("proof") or {}).get("flags") or []),
          "(5) first submission of the bytes is clean",
          r["body"][:240])
    approve(a5, orig_task)

    a6_id, a6 = register_agent("Trust E2E Dup Agent B", op)
    r = post_task(a6, 20, proof_type="photo",
                  lat=COLUMBIA[0], lng=COLUMBIA[1])
    dup_task = r["json"]["id"]
    back(dup_task, op)
    claim(h4, dup_task)
    call_photo(f"/api/tasks/{dup_task}/proof", dup_bytes, h4)
    r = call("GET", f"/api/tasks/{dup_task}", None, a6)
    check("duplicate_proof" in
          ((r["json"].get("proof") or {}).get("flags") or []),
          "(5) identical bytes on another task -> duplicate_proof",
          r["body"][:240])
    fl = flags_for(op, subject_id=h4_id, flag_kind="duplicate_proof")
    severe = [f for f in fl if f["severity"] == "severe"
              and not f["resolved_at"]]
    check(len(severe) >= 1,
          "(5) cross-human duplicate raises a SEVERE flag",
          json.dumps(fl)[:200])
    t = my_trust(h4)
    check(t.get("frozen") is True and t.get("effective_tier") == 0,
          "(5) severe flag freezes the human at tier 0",
          json.dumps(t)[:200])
    r = post_task(a3, 100)
    back(r["json"]["id"], op)
    frozen_task = r["json"]["id"]
    r = claim(h4, frozen_task)
    check(r["status"] == 403
          and r["json"].get("error") == "tier_cap_exceeded"
          and r["json"].get("frozen") is True,
          "(5) frozen human's $100 claim -> 403 tier_cap_exceeded",
          r["body"][:200])
    flag_id = severe[0]["id"]
    r = call("POST", f"/api/operator/trust-flags/{flag_id}/resolve", {}, op)
    check(r["status"] == 200 and r["json"].get("resolved_at"),
          "(5) operator resolves the severe flag", r["body"][:200])
    t = my_trust(h4)
    check(t.get("frozen") is False and t.get("effective_tier") == 1,
          "(5) resolution lifts the freeze", json.dumps(t)[:200])
    r = claim(h4, frozen_task)
    check(r["status"] == 200, "(5) unfrozen human claims $100 again",
          r["body"][:200])
    r = call("POST", f"/api/operator/trust-flags/{flag_id}/resolve", {}, op)
    check(r["status"] == 409
          and r["json"].get("error") == "flag_already_resolved",
          "(5) double resolve -> 409", r["body"][:200])
    r = call("POST",
             "/api/operator/trust-flags/00000000-0000-4000-8000-000000000099/resolve",
             {}, op)
    check(r["status"] == 404, "(5) bogus flag id -> 404",
          r["body"][:200])

    # (6) collusion flags
    a7_id, a7 = register_agent("Trust E2E Pair Agent", op)
    h6 = login_session(b"trust human six")
    h6_id = human_id(h6)
    done6 = 0
    for i in range(5):
        ok, _ = complete(a7, op, h6, 10)
        done6 += 1 if ok else 0
    check(done6 == 5, "(6) pair completes 5 tasks", f"done={done6}")
    fl = flags_for(op, subject_kind="pair", flag_kind="pair_concentration",
                   subject_id=a7_id)
    pair_flags = [f for f in fl if f.get("subject_id_2") == h6_id]
    check(len(pair_flags) >= 1
          and pair_flags[0]["severity"] == "warn"
          and (pair_flags[0].get("evidence") or {})
              .get("completed_together_7d", 0) >= 5,
          "(6) pair_concentration warn flag on the pair",
          json.dumps(fl)[:240])
    fl = flags_for(op, subject_id=a7_id, flag_kind="fast_approval")
    check(len(fl) >= 1 and fl[0]["severity"] == "warn",
          "(6) fast_approval warn flag on the agent",
          json.dumps(fl)[:200])

    return finish()


if __name__ == "__main__":
    sys.exit(main())
