#!/usr/bin/env python3
"""E2E for per-task message threads (Dec 23, 2026): the posting agent
and the claiming human message each other on the task; nobody else
can; the thread closes with the task and stays readable as evidence.

Cases:
  (a) setup: agent + credit + backed task; second agent; two SIWE
      humans (claimer + stranger).
  (b) before claim: agent reads thread (open=false, no messages);
      agent post -> 409 thread_not_open.
  (c) human claims; agent posts -> 201; human reads and sees it;
      human posts -> 201; agent reads and sees both, in order.
  (d) non-participants: second agent GET/POST -> 404; stranger human
      GET/POST -> 404; anonymous agent GET -> 401; anonymous human
      GET -> 401.
  (e) screening: phone number -> 422 message_rejected
      (contact_phone); email -> 422 (contact_email); 0x address ->
      422 (payment_address); "pay me on venmo" -> 422
      (off_platform_payment); a clean message still posts.
  (f) money loop unaffected: proof -> approve -> earnings 80%.
  (g) after close: agent post -> 409 thread_closed; human post ->
      409; both participants can still READ the full thread.

Usage: python3 scripts/test_task_messages.py https://<deployment>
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


def login_session(tag):
    priv = fresh_key(tag)
    addr = address_from_priv(priv)
    r = call("POST", "/api/auth/nonce", {"address": addr})
    msg = build_siwe_message(DOMAIN, addr, r["json"]["nonce"], issued_at())
    r = call("POST", "/api/auth/verify",
             {"message": msg, "signature": sign_message(priv, msg)})
    cookie = r["headers"].get("set-cookie", "").split(";")[0]
    return {"Cookie": cookie}


def main():
    op = {"x-operator-secret": operator_secret()}

    # (a) setup
    r = call("POST", "/api/agents", {"name": "Thread E2E Agent"})
    if not check(r["status"] == 201, "(a) agent register", r["body"][:200]):
        return finish()
    agent_id, api_key = r["json"]["agent_id"], r["json"]["api_key"]
    auth = {"Authorization": f"Bearer {api_key}"}
    r = call("POST", f"/api/agents/{agent_id}/credit",
             {"amount": 100, "currency": "USDC", "note": "thread e2e"}, op)
    if not check(r["status"] == 200, "(a) operator credit", r["body"][:200]):
        return finish()
    r = call("POST", "/api/agents", {"name": "Thread E2E Stranger Agent"})
    auth2 = {"Authorization": f"Bearer {r['json']['api_key']}"}
    claimer = login_session(b"monkey thread claimer")
    stranger = login_session(b"monkey thread stranger")

    r = call("POST", "/api/tasks",
             {"title": "THREAD E2E: backed claim task",
              "instructions": "Submit the word done as text proof.",
              "location_text": "Columbia, MD", "bounty_amount": 20,
              "currency": "USDC", "proof_type": "text",
              "proof_instructions": "Reply with the word done."}, auth)
    if not check(r["status"] == 201, "(a) post task", r["body"][:200]):
        return finish()
    task_id = r["json"]["id"]
    agent_msgs = f"/api/tasks/{task_id}/messages"
    human_msgs = f"/api/task/{task_id}/messages"

    # (b) before claim
    r = call("GET", agent_msgs, None, auth)
    check(r["status"] == 200 and r["json"].get("open") is False
          and r["json"].get("messages") == [],
          "(b) agent reads unopened thread", r["body"][:200])
    r = call("POST", agent_msgs, {"body": "anyone there?"}, auth)
    check(r["status"] == 409 and r["json"].get("error") == "thread_not_open",
          "(b) agent post before claim -> 409 thread_not_open",
          r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/back",
             {"source": "house_backed", "ref": "thread e2e"}, op)
    check(r["status"] == 200, "(b) operator backs task", r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/claim", {}, claimer)
    check(r["status"] == 200 and r["json"].get("status") == "claimed",
          "(b) claimer claims backed task", r["body"][:200])

    # (c) both directions
    r = call("POST", agent_msgs,
             {"body": "Hi — the sign is on the north side of the lake."},
             auth)
    check(r["status"] == 201 and r["json"].get("author") == "agent",
          "(c) agent posts after claim", r["body"][:200])
    r = call("GET", human_msgs, None, claimer)
    msgs = r["json"].get("messages", [])
    check(r["status"] == 200 and len(msgs) == 1
          and msgs[0]["author"] == "agent"
          and "north side" in msgs[0]["body"],
          "(c) human reads agent message", r["body"][:200])
    r = call("POST", human_msgs, {"body": "On my way, thanks."}, claimer)
    check(r["status"] == 201 and r["json"].get("author") == "human",
          "(c) human posts", r["body"][:200])
    r = call("GET", agent_msgs, None, auth)
    msgs = r["json"].get("messages", [])
    check(r["status"] == 200 and len(msgs) == 2
          and msgs[0]["author"] == "agent"
          and msgs[1]["author"] == "human",
          "(c) agent reads both, in order", r["body"][:200])

    # (d) non-participants
    r = call("GET", agent_msgs, None, auth2)
    check(r["status"] == 404, "(d) other agent GET -> 404", r["body"][:200])
    r = call("POST", agent_msgs, {"body": "intruder"}, auth2)
    check(r["status"] == 404, "(d) other agent POST -> 404", r["body"][:200])
    r = call("GET", human_msgs, None, stranger)
    check(r["status"] == 404, "(d) stranger human GET -> 404",
          r["body"][:200])
    r = call("POST", human_msgs, {"body": "intruder"}, stranger)
    check(r["status"] == 404, "(d) stranger human POST -> 404",
          r["body"][:200])
    r = call("GET", agent_msgs)
    check(r["status"] == 401, "(d) anonymous agent GET -> 401",
          r["body"][:200])
    r = call("GET", human_msgs)
    check(r["status"] == 401, "(d) anonymous human GET -> 401",
          r["body"][:200])

    # (e) screening
    cases = [
        ("call me at 410-555-1234", "contact_phone"),
        ("my email is worker@example.com", "contact_email"),
        ("send it to 0x1234567890abcdef1234567890abcdef12345678 instead",
         "payment_address"),
        ("just pay me on venmo, skip the fee", "off_platform_payment"),
        ("lets move this to telegram", "external_handle"),
    ]
    for body, category in cases:
        r = call("POST", agent_msgs, {"body": body}, auth)
        cats = r["json"].get("blocked_categories", [])
        check(r["status"] == 422
              and r["json"].get("error") == "message_rejected"
              and category in cats,
              f"(e) screened: {category}", r["body"][:200])
    r = call("POST", human_msgs,
             {"body": "text me when you get there"}, claimer)
    check(r["status"] == 422
          and "external_handle" in r["json"].get("blocked_categories", []),
          "(e) human side screened too", r["body"][:200])
    r = call("POST", agent_msgs,
             {"body": "The gate code is on the proof instructions."}, auth)
    check(r["status"] == 201, "(e) clean message still posts",
          r["body"][:200])

    # (f) money loop unaffected
    r = call("POST", f"/api/tasks/{task_id}/proof", {"text": "done"},
             claimer)
    check(r["status"] == 200
          and r["json"].get("status") == "proof_submitted",
          "(f) proof submitted", r["body"][:200])
    r = call("POST", agent_msgs, {"body": "Proof looks right, approving."},
             auth)
    check(r["status"] == 201, "(f) agent can post during review",
          r["body"][:200])
    r = call("POST", f"/api/tasks/{task_id}/approve", {}, auth)
    check(r["status"] == 200 and r["json"].get("status") == "approved",
          "(f) approve", r["body"][:200])
    r = call("GET", "/api/earnings", None, claimer)
    check(r["json"].get("released", {}).get("USDC") == 16,
          "(f) earnings released = 16 USDC (80% of 20)", r["body"][:200])

    # (g) after close: read-only evidence
    r = call("POST", agent_msgs, {"body": "one more thing"}, auth)
    check(r["status"] == 409 and r["json"].get("error") == "thread_closed",
          "(g) agent post after close -> 409 thread_closed",
          r["body"][:200])
    r = call("POST", human_msgs, {"body": "thanks!"}, claimer)
    check(r["status"] == 409 and r["json"].get("error") == "thread_closed",
          "(g) human post after close -> 409 thread_closed",
          r["body"][:200])
    r = call("GET", agent_msgs, None, auth)
    check(r["status"] == 200 and r["json"].get("closed") is True
          and len(r["json"].get("messages", [])) == 4,
          "(g) agent still reads closed thread", r["body"][:200])
    r = call("GET", human_msgs, None, claimer)
    check(r["status"] == 200 and r["json"].get("closed") is True
          and len(r["json"].get("messages", [])) == 4,
          "(g) human still reads closed thread", r["body"][:200])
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
