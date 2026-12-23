#!/usr/bin/env python3
"""E2E for the operator payout net-of-fee fix (Dec 23, 2026).

Bug: POST /api/operator/payout compared the human's earnings balance
against the task's GROSS bounty, but escrow release credits earnings
with the NET (80% after the 20% platform fee). A human whose only
earnings were the net of one approved task always got a wrongful
409 earnings_shortfall.

Case: fresh human (zero earnings) -> backed 20 USDC task -> claim ->
proof -> approve -> earnings released = exactly 16 USDC (the net) ->
operator payout must succeed with amount 16, earnings -> 0 and
paid_out -> 16. Guards stay intact: no operator secret -> 401, bad
tx hash -> 422, second payout on the paid task -> 409.

Usage: python3 scripts/test_operator_payout.py https://<deployment>
Prints PASS/FAIL lines and ids only — never keys or secrets.
"""
import hashlib
import json
import os
import re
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


def operator_secret():
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md")) as fh:
        return re.search(r"MONKEY_OPERATOR_SECRET: (\S+)", fh.read()).group(1)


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
    text = proc.stdout.decode("utf-8", "replace")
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


def check(cond, label, detail=""):
    RESULTS.append((bool(cond), label))
    print(("PASS " if cond else "FAIL ") + label +
          (f" :: {detail}" if detail and not cond else ""))
    return bool(cond)


def fresh_key(tag):
    return int.from_bytes(
        hashlib.sha256(tag + os.urandom(16)).digest(), "big")


def issued_at():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def login(priv, addr):
    r = call("POST", "/api/auth/nonce", {"address": addr})
    if r["status"] != 200:
        return r, None
    msg = build_siwe_message(DOMAIN, addr, r["json"]["nonce"], issued_at())
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    return r, msg


def main():
    op = {"x-operator-secret": operator_secret()}

    # fresh human: brand-new wallet, zero earnings anywhere
    priv = fresh_key(b"monkey payout-fix human")
    addr = address_from_priv(priv)
    r, _ = login(priv, addr)
    if not check(r["status"] == 200, "human SIWE sign-in", r["body"][:200]):
        return finish()
    cookie = re.search(r"monkey_session=[^;]+", r["headers"].get("set-cookie", ""))
    sess = {"Cookie": cookie.group(0) if cookie else ""}
    r = call("GET", "/api/earnings", None, sess)
    check(r["json"].get("released", {}).get("USDC") == 0,
          "fresh human starts with zero earnings", r["body"][:200])

    # agent + backed 20 USDC task
    r = call("POST", "/api/agents", {"name": "Payout Fix E2E Agent"})
    if not check(r["status"] == 201, "agent register", r["body"][:200]):
        return finish()
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    auth = {"Authorization": f"Bearer {api_key}"}
    r = call("POST", f"/api/agents/{agent_id}/credit",
             {"amount": 100, "currency": "USDC", "note": "payout fix e2e"}, op)
    if not check(r["status"] == 200, "operator credit", r["body"][:200]):
        return finish()
    r = call("POST", "/api/tasks",
             {"title": "PAYOUT FIX: single-task payout",
              "instructions": "Submit the word done as text proof.",
              "location_text": "Columbia, MD", "bounty_amount": 20,
              "currency": "USDC", "proof_type": "text",
              "proof_instructions": "Reply with the word done."}, auth)
    if not check(r["status"] == 201, "post task", r["body"][:200]):
        return finish()
    task_id = r["json"]["id"]
    r = call("POST", f"/api/tasks/{task_id}/back",
             {"source": "house_backed", "ref": "payout fix e2e"}, op)
    check(r["status"] == 200, "operator backs task", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/claim", {}, sess)
    check(r["status"] == 200 and r["json"].get("status") == "claimed",
          "human claims task", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/proof", {"text": "done"}, sess)
    check(r["status"] == 200
          and r["json"].get("status") == "proof_submitted",
          "proof submitted", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/approve", {}, auth)
    check(r["status"] == 200 and r["json"].get("status") == "approved",
          "approve", r["body"][:200])

    # the regression condition: earnings hold ONLY the net (16 of 20)
    r = call("GET", "/api/earnings", None, sess)
    check(r["json"].get("released", {}).get("USDC") == 16,
          "earnings = 16 USDC net only (the pre-fix 409 condition)",
          r["body"][:200])

    tx_hash = "0x" + "ab" * 32
    # guards first (task still approved): no secret -> 401, bad hash -> 422
    r = call("POST", "/api/operator/payout",
             {"task_id": task_id, "tx_hash": tx_hash})
    check(r["status"] == 401, "payout without operator secret -> 401",
          r["body"][:200])
    r = call("POST", "/api/operator/payout",
             {"task_id": task_id, "tx_hash": "0x1234"}, op)
    check(r["status"] == 422, "payout with bad tx hash -> 422",
          r["body"][:200])

    # the fix: payout of a net-only balance succeeds, at the net amount
    r = call("POST", "/api/operator/payout",
             {"task_id": task_id, "tx_hash": tx_hash}, op)
    check(r["status"] == 200 and r["json"].get("status") == "paid_out",
          "payout succeeds on net-only earnings (was 409 earnings_shortfall)",
          r["body"][:200])
    check(r["json"].get("amount") == 16,
          "payout amount = 16 USDC net, not the 20 gross", r["body"][:200])

    r = call("GET", "/api/earnings", None, sess)
    check(r["json"].get("released", {}).get("USDC") == 0,
          "earnings drained to 0 after payout", r["body"][:200])
    check(r["json"].get("paid_out", {}).get("USDC") == 16,
          "paid_out = 16 USDC", r["body"][:200])

    # state guard: a second payout on the same task is refused
    r = call("POST", "/api/operator/payout",
             {"task_id": task_id, "tx_hash": tx_hash}, op)
    check(r["status"] == 409
          and r["json"].get("error") == "task_not_approved",
          "second payout -> 409 task_not_approved", r["body"][:200])
    return finish()


def finish():
    failed = [label for ok, label in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed")
    if failed:
        print("FAILED:", *failed, sep="\n  ")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
