#!/usr/bin/env python3
"""E2E for the funding guardrail (Dec 23, 2026): unbacked credit can
never fund a public task.

Cases:
  (a) test-credit task        -> funding_source ledger_credit, absent
                                 from public feed, human claim 403,
                                 human detail 404.
  (b) ledger-credit task with an agent self-back attempt (funding
      fields in the create body + a direct call to the back route
      without the operator secret) -> still ledger_credit, still
      internal, claim 403.
  (c) operator backs the task (house_backed) -> appears in the feed,
      human claim succeeds.
  (d) money math on the backed task: approve releases 80% to the
      human / 20% platform fee; a second backed task run through the
      reject-twice path refunds the full escrow to the agent.

Usage: python3 scripts/test_funding_guardrail.py https://<deployment>
Prints PASS/FAIL lines and ids only — never keys, codes, or secrets.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = sys.argv[1].rstrip("/")
RESULTS = []


def operator_secret():
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md")) as fh:
        return re.search(r"MONKEY_OPERATOR_SECRET:\s*(\S+)", fh.read()).group(1)


def sql(query):
    sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
    from dynamic_credentials import add_surrogate_to_request
    req = urllib.request.Request(
        "https://api.supabase.com/v1/projects/ftwtsfwdprefauahtzun/database/query",
        data=json.dumps({"query": query}).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.supabase",
                             allowed_hosts=["api.supabase.com"])
    with urllib.request.build_opener().open(req, timeout=30) as resp:
        raw = resp.read().decode()
    return json.loads(raw) if raw else []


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


def feed_ids():
    r = call("GET", "/api/feed")
    return [t["id"] for t in r["json"].get("tasks", [])]


def post_task(auth, title, bounty, extra=None):
    body = {"title": title,
            "instructions": "Guardrail E2E task. Submit the word done as text proof.",
            "location_text": "Columbia, MD", "bounty_amount": bounty,
            "currency": "USDC", "proof_type": "text",
            "proof_instructions": "Reply with the word done."}
    if extra:
        body.update(extra)
    return call("POST", "/api/tasks", body, auth)


def main():
    op = {"x-operator-secret": operator_secret()}

    # --- Fresh agent + two ledger-credit species (test + Powder-style) ---
    r = call("POST", "/api/agents", {"name": "Guardrail E2E Agent"})
    if not check(r["status"] == 201, "agent register", r["body"][:200]):
        return finish()
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    auth = {"Authorization": f"Bearer {api_key}"}
    for note in ["TEST credit — guardrail e2e",
                 "Powder bridge provisioning (ledger mode) — guardrail e2e"]:
        r = call("POST", f"/api/agents/{agent_id}/credit",
                 {"amount": 100, "currency": "USDC", "note": note}, op)
        if not check(r["status"] == 200, f"operator credit ({note[:20]}…)",
                     r["body"][:200]):
            return finish()
    print(f"agent {agent_id}: 200 USDC ledger credit (test + Powder-style)")

    # --- Human sign-in (SIWE, real nonce + verify routes) ---
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from siwe_sign import address_from_priv, build_siwe_message, sign_message
    from datetime import datetime, timezone
    import urllib.parse
    # Fresh wallet human per run, so balance assertions stay exact.
    priv = int.from_bytes(
        hashlib.sha256(b"monkey guardrail e2e human" + os.urandom(16)).digest(),
        "big")
    addr = address_from_priv(priv)
    domain = urllib.parse.urlparse(BASE).netloc
    r = call("POST", "/api/auth/nonce", {"address": addr})
    if not check(r["status"] == 200, "human nonce", r["body"][:200]):
        return finish()
    msg = build_siwe_message(
        domain, addr, r["json"]["nonce"],
        datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    if not check(r["status"] == 200, "human SIWE verify", r["body"][:200]):
        return finish()
    cookie = r["headers"].get("set-cookie", "").split(";")[0]
    sess = {"Cookie": cookie}
    print(f"human signed in: {r['json']['human']['id']} ({addr})")

    # --- (a) test-credit task is internal only ---
    r = post_task(auth, "GUARDRAIL A: test-credit internal task", 10)
    if not check(r["status"] == 201, "(a) post task A", r["body"][:200]):
        return finish()
    task_a = r["json"]["id"]
    check(r["json"].get("funding_source") == "ledger_credit"
          and r["json"].get("publicly_funded") is False,
          "(a) task A funding_source=ledger_credit, publicly_funded=false",
          r["body"][:200])
    check(task_a not in feed_ids(), "(a) task A absent from public feed")
    r = call("POST", f"/api/tasks/{task_a}/claim", {}, sess)
    check(r["status"] == 403
          and r["json"].get("error") == "task_not_publicly_funded",
          "(a) human claim on task A rejected 403", r["body"][:200])
    r = call("GET", f"/api/task/{task_a}", None, sess)
    check(r["status"] == 404, "(a) human detail on task A is 404",
          r["body"][:200])

    # --- (b) ledger-credit task + agent self-back attempts ---
    r = post_task(auth, "GUARDRAIL B: ledger-credit task", 20,
                  {"funding_source": "house_backed", "funding_ref": "fake"})
    if not check(r["status"] == 201, "(b) post task B", r["body"][:200]):
        return finish()
    task_b = r["json"]["id"]
    check(r["json"].get("funding_source") == "ledger_credit",
          "(b) create-body funding fields ignored (still ledger_credit)",
          r["body"][:200])
    r = call("POST", f"/api/tasks/{task_b}/back",
             {"source": "house_backed", "ref": "self"}, auth)
    check(r["status"] == 401, "(b) agent cannot call /back (401)",
          r["body"][:200])
    check(task_b not in feed_ids(), "(b) task B absent from public feed")
    r = call("POST", f"/api/tasks/{task_b}/claim", {}, sess)
    check(r["status"] == 403
          and r["json"].get("error") == "task_not_publicly_funded",
          "(b) human claim on task B rejected 403", r["body"][:200])

    # --- (c) operator backs task B -> public, claimable ---
    r = call("POST", f"/api/tasks/{task_b}/back",
             {"source": "house_backed", "ref": "guardrail e2e"}, op)
    check(r["status"] == 200
          and r["json"].get("funding_source") == "house_backed"
          and r["json"].get("publicly_funded") is True,
          "(c) operator backs task B (house_backed)", r["body"][:200])
    check(task_b in feed_ids(), "(c) task B appears in public feed")
    r = call("POST", f"/api/tasks/{task_b}/claim", {}, sess)
    check(r["status"] == 200 and r["json"].get("status") == "claimed",
          "(c) human claim on backed task B succeeds", r["body"][:200])

    # --- (d) fee math on the backed task: approve -> 80/20 split ---
    r = call("POST", f"/api/tasks/{task_b}/proof", {"text": "done"}, sess)
    check(r["status"] == 200 and r["json"].get("status") == "proof_submitted",
          "(d) proof submitted on task B", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_b}/approve", {}, auth)
    check(r["status"] == 200 and r["json"].get("status") == "approved",
          "(d) approve task B", r["body"][:200])
    r = call("GET", "/api/earnings", None, sess)
    check(r["json"].get("released", {}).get("USDC") == 16,
          "(d) human earnings released = 16 USDC (80% of 20)",
          r["body"][:200])
    rows = sql("select coalesce(sum(amount),0) as fee from public.monkey_ledger "
               "where party_type='platform' and kind='platform_fee' "
               f"and task_id='{task_b}';")
    check(rows and float(rows[0]["fee"]) == 4.0,
          "(d) platform fee ledger = 4 USDC (20% of 20)", str(rows))

    # --- (d2) reject-twice path refunds the full escrow ---
    r = post_task(auth, "GUARDRAIL C: reject-refund task", 10)
    task_c = r["json"]["id"]
    r = call("POST", f"/api/tasks/{task_c}/back",
             {"source": "escrow_deposit", "ref": "0xguardrail-e2e"}, op)
    check(r["status"] == 200
          and r["json"].get("funding_source") == "escrow_deposit",
          "(d) operator backs task C (escrow_deposit)", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_c}/claim", {}, sess)
    check(r["status"] == 200, "(d) claim task C", r["body"][:200])
    for i in (1, 2):
        r = call("POST", f"/api/tasks/{task_c}/proof", {"text": "done"}, sess)
        check(r["status"] == 200, f"(d) proof #{i} on task C", r["body"][:200])
        r = call("POST", f"/api/tasks/{task_c}/reject",
                 {"reason": "guardrail e2e reject"}, auth)
        check(r["status"] == 200, f"(d) reject #{i} on task C", r["body"][:200])
    check(r["json"].get("outcome") == "final_escrow_refunded"
          and r["json"].get("status") == "cancelled",
          "(d) second reject cancels + refunds", r["body"][:200])
    rows = sql("select account, coalesce(sum(amount),0) as total "
               "from public.monkey_ledger where party_type='agent' "
               f"and party_id='{agent_id}' and currency='USDC' "
               "group by account;")
    bal_map = {row["account"]: float(row["total"]) for row in rows}
    # 200 credited; A holds 10 in escrow; B released 20; C refunded in full.
    check(bal_map.get("available") == 170 and bal_map.get("escrow") == 10,
          "(d) agent balances: available=170, escrow=10 (A only)",
          str(bal_map))

    # --- Cleanup: expire internal task A so its escrow refunds ---
    sql(f"update public.monkey_tasks set expires_at = now() - interval "
        f"'1 minute' where id='{task_a}';")
    r = call("GET", f"/api/tasks/{task_a}", None, auth)
    check(r["json"].get("status") == "expired",
          "cleanup: task A expired, escrow refunded", r["body"][:200])
    return finish()


def finish():
    failed = [label for ok, label in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed")
    if failed:
        print("FAILED: " + "; ".join(failed))
        return 1
    print("GUARDRAIL E2E COMPLETE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
