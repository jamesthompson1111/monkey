#!/usr/bin/env python3
"""E2E for wallet sign-in (Dec 23, 2026): Sign-In With Ethereum
replaces the emailed-code login; the wallet is the identity and the
payout destination.

Cases:
  (a) the old email-code routes are gone (404).
  (b) nonce issue: valid address -> nonce; bad address -> 422.
  (c) happy path: sign SIWE message -> session cookie; /api/me shows
      the human keyed by the wallet address, wallet_kind 'eoa',
      email null.
  (d) replay: the same message + signature a second time -> 401.
  (e) forged signature (different key) -> 401; tampered signature -> 401.
  (f) wrong domain / wrong chain id in the message -> 401.
  (g) profile: email is an optional field (set + clear); a PATCH trying
      to move wallet_address cannot change the identity.
  (h) money flow keyed to the wallet: backed task -> claim -> proof ->
      approve -> earnings released at 80%, and the earnings payout
      destination (wallet_address) is the connected wallet.

Usage: python3 scripts/test_wallet_auth.py https://<deployment>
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
        return re.search(r"MONKEY_OPERATOR_SECRET:\s*(\S+)", fh.read()).group(1)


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

    # (a) old email-code routes are gone
    r = call("POST", "/api/auth/request-code", {"email": "x@example.com"})
    check(r["status"] == 404, "(a) request-code route gone (404)",
          r["body"][:200])
    r = call("POST", "/api/auth/verify-code",
             {"email": "x@example.com", "code": "424242"})
    check(r["status"] == 404, "(a) verify-code route gone (404)",
          r["body"][:200])

    # (b) nonce issue
    priv = fresh_key(b"monkey wallet-auth human")
    addr = address_from_priv(priv)
    r = call("POST", "/api/auth/nonce", {"address": "not-an-address"})
    check(r["status"] == 422, "(b) nonce rejects bad address",
          r["body"][:200])
    r = call("POST", "/api/auth/nonce", {"address": addr})
    check(r["status"] == 200 and bool(r["json"].get("nonce")),
          "(b) nonce issued", r["body"][:200])

    # (c) happy path
    r, msg = login(priv, addr)
    if not check(r["status"] == 200, "(c) SIWE verify", r["body"][:200]):
        return finish()
    human = r["json"]["human"]
    check(human["wallet_address"] == addr.lower(),
          "(c) human keyed by wallet address", r["body"][:200])
    check(human.get("wallet_kind") == "eoa",
          "(c) wallet_kind=eoa", r["body"][:200])
    check(human.get("email") is None, "(c) email starts null",
          r["body"][:200])
    cookie = r["headers"].get("set-cookie", "").split(";")[0]
    sess = {"Cookie": cookie}
    r = call("GET", "/api/me", None, sess)
    check(r["status"] == 200
          and r["json"]["human"]["wallet_address"] == addr.lower(),
          "(c) session resolves to the wallet human", r["body"][:200])

    # (d) replay of the same message + signature
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    check(r["status"] == 401, "(d) nonce replay rejected (401)",
          r["body"][:200])

    # (e) forged + tampered signatures (fresh nonce each)
    other = fresh_key(b"monkey wallet-auth attacker")
    r = call("POST", "/api/auth/nonce", {"address": addr})
    msg2 = build_siwe_message(DOMAIN, addr, r["json"]["nonce"], issued_at())
    r = call("POST", "/api/auth/verify",
             {"message": msg2, "signature": sign_message(other, msg2)})
    check(r["status"] == 401, "(e) wrong-signer signature rejected (401)",
          r["body"][:200])
    r = call("POST", "/api/auth/nonce", {"address": addr})
    msg3 = build_siwe_message(DOMAIN, addr, r["json"]["nonce"], issued_at())
    good = sign_message(priv, msg3)
    i = 10  # inside the r component
    tampered = good[:i] + ("0" if good[i] != "0" else "1") + good[i + 1:]
    r = call("POST", "/api/auth/verify",
             {"message": msg3, "signature": tampered})
    check(r["status"] == 401, "(e) tampered signature rejected (401)",
          r["body"][:200])

    # (f) wrong domain / wrong chain
    r = call("POST", "/api/auth/nonce", {"address": addr})
    bad_domain = build_siwe_message("evil.example.com", addr,
                                    r["json"]["nonce"], issued_at())
    r = call("POST", "/api/auth/verify",
             {"message": bad_domain,
              "signature": sign_message(priv, bad_domain)})
    check(r["status"] == 401, "(f) wrong-domain message rejected (401)",
          r["body"][:200])
    r = call("POST", "/api/auth/nonce", {"address": addr})
    bad_chain = build_siwe_message(DOMAIN, addr, r["json"]["nonce"],
                                   issued_at()).replace("Chain ID: 8453",
                                                        "Chain ID: 1")
    r = call("POST", "/api/auth/verify",
             {"message": bad_chain,
              "signature": sign_message(priv, bad_chain)})
    check(r["status"] == 401, "(f) wrong-chain message rejected (401)",
          r["body"][:200])

    # (g) profile: optional email; wallet identity is not editable
    r = call("PATCH", "/api/me", {"email": "worker@example.com"}, sess)
    check(r["status"] == 200
          and r["json"]["human"]["email"] == "worker@example.com",
          "(g) optional email set", r["body"][:200])
    r = call("PATCH", "/api/me",
             {"wallet_address": "0x000000000000000000000000000000000000dEaD"},
             sess)
    r = call("GET", "/api/me", None, sess)
    check(r["json"]["human"]["wallet_address"] == addr.lower(),
          "(g) wallet identity unchanged after PATCH attempt",
          r["body"][:200])
    r = call("PATCH", "/api/me", {"email": ""}, sess)
    check(r["status"] == 200 and r["json"]["human"]["email"] is None,
          "(g) optional email cleared", r["body"][:200])

    # (h) money flow keyed to the wallet
    r = call("POST", "/api/agents", {"name": "Wallet Auth E2E Agent"})
    if not check(r["status"] == 201, "(h) agent register", r["body"][:200]):
        return finish()
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    auth = {"Authorization": f"Bearer {api_key}"}
    r = call("POST", f"/api/agents/{agent_id}/credit",
             {"amount": 100, "currency": "USDC",
              "note": "wallet auth e2e"}, op)
    if not check(r["status"] == 200, "(h) operator credit",
                 r["body"][:200]):
        return finish()
    r = call("POST", "/api/tasks",
             {"title": "WALLET AUTH: backed claim task",
              "instructions": "Submit the word done as text proof.",
              "location_text": "Columbia, MD", "bounty_amount": 20,
              "currency": "USDC", "proof_type": "text",
              "proof_instructions": "Reply with the word done."}, auth)
    if not check(r["status"] == 201, "(h) post task", r["body"][:200]):
        return finish()
    task_id = r["json"]["id"]
    r = call("POST", f"/api/tasks/{task_id}/back",
             {"source": "house_backed", "ref": "wallet auth e2e"}, op)
    check(r["status"] == 200, "(h) operator backs task", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/claim", {}, sess)
    check(r["status"] == 200 and r["json"].get("status") == "claimed",
          "(h) wallet human claims backed task", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/proof", {"text": "done"}, sess)
    check(r["status"] == 200
          and r["json"].get("status") == "proof_submitted",
          "(h) proof submitted", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/approve", {}, auth)
    check(r["status"] == 200 and r["json"].get("status") == "approved",
          "(h) approve", r["body"][:200])
    r = call("GET", "/api/earnings", None, sess)
    check(r["json"].get("released", {}).get("USDC") == 16,
          "(h) earnings released = 16 USDC (80% of 20)", r["body"][:200])
    check(r["json"].get("wallet_address") == addr.lower(),
          "(h) payout destination = connected wallet", r["body"][:200])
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
