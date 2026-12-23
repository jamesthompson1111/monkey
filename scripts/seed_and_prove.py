#!/usr/bin/env python3
"""Seed the Demo Agent + 3 Columbia MD tasks, then prove the full loop
live: API post -> human sign-in -> claim -> photo proof -> API approve
-> ledger released. Writes the demo agent key to hidden_files/DEMO.md;
prints ids and states only, never keys or codes.

Usage: python3 scripts/seed_and_prove.py https://<deployment>
"""
import base64
import hashlib
import json
import os
import re
import sys
import urllib.request
import urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = sys.argv[1].rstrip("/")


def operator_secret():
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md")) as fh:
        return re.search(r"MONKEY_OPERATOR_SECRET:\s*(\S+)", fh.read()).group(1)


def call(method, path, body=None, headers=None, raw=None):
    # Transport is curl, not urllib: urllib TLS reads to *.vercel.app
    # time out through this VM's egress proxy while curl works.
    import subprocess
    import tempfile
    args = ["curl", "-s", "--max-time", "60", "-X", method,
            "-D", "-", BASE + path]
    hdrs = dict(headers or {})
    data = raw
    if raw is None and body is not None:
        data = json.dumps(body).encode()
        hdrs.setdefault("Content-Type", "application/json")
    for k, v in hdrs.items():
        args += ["-H", f"{k}: {v}"]
    tmp = None
    if data is not None:
        tmp = tempfile.NamedTemporaryFile(delete=False)
        tmp.write(data)
        tmp.close()
        args += ["--data-binary", f"@{tmp.name}"]
    try:
        proc = subprocess.run(args, capture_output=True, timeout=90)
    finally:
        if tmp:
            os.unlink(tmp.name)
    text = proc.stdout.decode("utf-8", "replace")
    # The egress proxy prepends an "HTTP/1.1 200 Connection Established"
    # block; strip any preamble blocks until the real response head.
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
            resp_headers[k] = v
    out = {"status": status, "headers": resp_headers, "body": payload}
    try:
        out["json"] = json.loads(payload) if payload else {}
    except json.JSONDecodeError:
        out["json"] = {}
    return out


def expect(cond, label, detail=""):
    print(("PASS " if cond else "FAIL ") + label + (f" :: {detail}" if detail and not cond else ""))
    if not cond:
        raise SystemExit(f"aborting at: {label} {detail}")


def main():
    # --- Demo agent ---
    r = call("POST", "/api/agents", {"name": "Demo Agent"})
    expect(r["status"] == 201, "agent register", r["body"][:200])
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    with open(os.path.join(ROOT, "hidden_files", "DEMO.md"), "w") as fh:
        fh.write(
            "# Monkey demo credentials (PRIVATE)\n\n"
            f"- Demo agent id: {agent_id}\n"
            f"- Demo agent API key: {api_key}\n"
            "- Seeded balance: 500 USDC + 0.5 ETH (ledger credit, operator)\n"
            f"- App: {BASE}\n"
        )
    print(f"demo agent: {agent_id} (key -> hidden_files/DEMO.md)")

    # --- Operator credits ---
    for amount, currency in [(500, "USDC"), (0.5, "ETH")]:
        r = call("POST", f"/api/agents/{agent_id}/credit",
                 {"amount": amount, "currency": currency,
                  "note": "seed deposit (ledger demo)"},
                 {"x-operator-secret": operator_secret()})
        expect(r["status"] == 200, f"credit {amount} {currency}", r["body"][:200])
    print("credits: 500 USDC + 0.5 ETH")

    auth = {"Authorization": f"Bearer {api_key}"}

    # --- Screening proof: a blocked task must 422 ---
    r = call("POST", "/api/tasks",
             {"title": "Buy beer and bring it over",
              "instructions": "Buy a six pack of beer and deliver it.",
              "location_text": "Columbia, MD", "bounty_amount": 10,
              "currency": "USDC", "proof_type": "photo"}, auth)
    expect(r["status"] == 422 and r["json"].get("error") == "task_rejected",
           "screening blocks age-restricted goods", r["body"][:200])
    print(f"screening: blocked categories {r['json'].get('blocked_categories')}")

    # --- 3 seed tasks (Columbia, MD) ---
    seeds = [
        {"title": "Photograph the Lake Kittamaqundi lakefront sign",
         "instructions": "Go to the Lake Kittamaqundi lakefront in downtown Columbia and take a clear, straight-on photo of the main lakefront sign. Daytime, no people blocking it.",
         "location_text": "Lake Kittamaqundi lakefront, Columbia, MD",
         "lat": 39.2147, "lng": -76.8555, "bounty_amount": 25,
         "currency": "USDC", "proof_type": "photo",
         "proof_instructions": "One clear photo of the lakefront sign, taken on site."},
        {"title": "Ask Barnes & Noble staff for today's code word",
         "instructions": "Go to the Barnes & Noble at The Mall in Columbia. Ask any staff member: 'What is the Monkey code word today?' They will not know one — instead ask them for the title of the book displayed at the front entrance table, and submit that title as the code word.",
         "location_text": "The Mall in Columbia, Columbia, MD",
         "lat": 39.2145, "lng": -76.8622, "bounty_amount": 15,
         "currency": "USDC", "proof_type": "codeword",
         "proof_instructions": "Submit the book title exactly as displayed."},
        {"title": "Photograph the Merriweather Post Pavilion marquee",
         "instructions": "Go to Merriweather Post Pavilion and photograph the marquee showing the next scheduled event. The photo must show the event name and date legibly.",
         "location_text": "Merriweather Post Pavilion, Columbia, MD",
         "lat": 39.2094, "lng": -76.8628, "bounty_amount": 0.01,
         "currency": "ETH", "proof_type": "photo",
         "proof_instructions": "One legible photo of the marquee with event name and date."},
    ]
    seed_ids = []
    for s in seeds:
        r = call("POST", "/api/tasks", s, auth)
        expect(r["status"] == 201, f"seed task: {s['title'][:40]}", r["body"][:200])
        seed_ids.append(r["json"]["id"])
        print(f"seed task open: {r['json']['id']} — {s['title']}")
    with open(os.path.join(ROOT, "hidden_files", "DEMO.md"), "a") as fh:
        fh.write("\nSeed tasks:\n" + "".join(f"- {i}\n" for i in seed_ids))

    # --- E2E task (photo proof) ---
    r = call("POST", "/api/tasks",
             {"title": "E2E check: photograph the Columbia Mall entrance sign",
              "instructions": "Take a photo of the main entrance sign at The Mall in Columbia.",
              "location_text": "The Mall in Columbia, Columbia, MD",
              "lat": 39.2145, "lng": -76.8622, "bounty_amount": 20,
              "currency": "USDC", "proof_type": "photo",
              "proof_instructions": "One clear photo of the entrance sign."},
             auth)
    expect(r["status"] == 201, "e2e task post", r["body"][:200])
    task_id = r["json"]["id"]
    print(f"e2e task: {task_id} (state open, escrow held)")

    # --- Human sign-in: SIWE through the real nonce + verify routes ---
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from siwe_sign import address_from_priv, build_siwe_message, sign_message
    from datetime import datetime, timezone
    import urllib.parse
    priv = int.from_bytes(
        hashlib.sha256(b"monkey seed e2e human" + os.urandom(16)).digest(),
        "big")
    addr = address_from_priv(priv)
    domain = urllib.parse.urlparse(BASE).netloc
    r = call("POST", "/api/auth/nonce", {"address": addr})
    expect(r["status"] == 200, "nonce", r["body"][:200])
    msg = build_siwe_message(
        domain, addr, r["json"]["nonce"],
        datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    expect(r["status"] == 200, "SIWE verify", r["body"][:200])
    cookie = next((v for k, v in r["headers"].items()
                   if k.lower() == "set-cookie"), "").split(";")[0]
    expect(cookie.startswith("monkey_session="), "session cookie set")
    human_id = r["json"]["human"]["id"]
    print(f"human signed in: {human_id} ({addr})")
    sess = {"Cookie": cookie}

    r = call("PATCH", "/api/me", {"display_name": "E2E Tester"}, sess)
    # PATCH helper sends JSON content type only when raw is None; ok.
    expect(r["status"] == 200, "profile set", r["body"][:200])

    # --- Operator backs the E2E task (funding guardrail: only backed
    # tasks are public / claimable) ---
    r = call("POST", f"/api/tasks/{task_id}/back",
             {"source": "house_backed", "ref": "seed e2e"},
             {"x-operator-secret": operator_secret()})
    expect(r["status"] == 200, "operator backs e2e task", r["body"][:200])

    # --- Claim ---
    r = call("POST", f"/api/tasks/{task_id}/claim", {}, sess)
    expect(r["status"] == 200 and r["json"]["status"] == "claimed",
           "claim", r["body"][:200])
    print("claimed: state claimed")

    # --- Proof: 1x1 PNG upload as multipart ---
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=")
    boundary = "----monkeyboundary42"
    mp = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="photo"; filename="proof.png"\r\n'
        "Content-Type: image/png\r\n\r\n"
    ).encode() + png + f"\r\n--{boundary}--\r\n".encode()
    r = call("POST", f"/api/tasks/{task_id}/proof", None,
             {**sess, "Content-Type": f"multipart/form-data; boundary={boundary}"},
             raw=mp)
    expect(r["status"] == 200 and r["json"]["status"] == "proof_submitted",
           "proof submit", r["body"][:300])
    print("proof submitted: state proof_submitted")

    # --- Agent sees the proof ---
    r = call("GET", f"/api/tasks/{task_id}", None, auth)
    expect(r["status"] == 200 and r["json"]["status"] == "proof_submitted",
           "agent get task", r["body"][:200])
    photo_url = (r["json"].get("proof") or {}).get("photo_url")
    expect(bool(photo_url), "agent proof has signed photo_url")
    print("agent view: proof visible with signed photo URL")

    # --- Approve ---
    r = call("POST", f"/api/tasks/{task_id}/approve", {}, auth)
    expect(r["status"] == 200 and r["json"]["status"] == "approved",
           "approve", r["body"][:200])
    print("approved: escrow released")

    # --- Earnings ---
    r = call("GET", "/api/earnings", None, sess)
    expect(r["status"] == 200, "earnings", r["body"][:200])
    rel = r["json"]["released"]["USDC"]
    expect(rel == 16, "earnings released = 16 USDC (net of 20% fee)", f"got {rel}")
    print(f"earnings: released {rel} USDC, pending {r['json']['pending']}")

    with open(os.path.join(ROOT, "hidden_files", "DEMO.md"), "a") as fh:
        fh.write(f"\nE2E task: {task_id} (open -> claimed -> proof_submitted -> approved)\n"
                 f"E2E human: {human_id} ({addr})\n")
    print("E2E LOOP COMPLETE")


if __name__ == "__main__":
    main()
