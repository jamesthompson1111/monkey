#!/usr/bin/env python3
"""E2E for the x402 pay-per-call rail (Dec 24, 2026): the paid surface
exists only when X402_ENABLED is on, the paywall is scoped to the one
paid route, and an unpaid request gets a valid x402 v2 HTTP 402.

This battery runs against a server YOU start, in one of two modes:

  OFF mode — start:  npm run start -- -p 3101        (no X402_* env)
    (a) GET /api/paid/market -> 404 {error: not_found}: with the flag
        off the paid route is indistinguishable from a missing route.
    (b) GET /api/feed -> 200 {tasks}: existing routes unchanged.
    (c) GET /api/waitlist -> 200 {cities,total}: unchanged.

  ON mode — start:   X402_ENABLED=true X402_NETWORK=eip155:84532 \
                     npm run start -- -p 3102
    (d) GET /api/paid/market, no payment -> HTTP 402 whose payment
        requirements (PAYMENT-REQUIRED header, base64 JSON, or JSON
        body) parse as x402 v2: accepts[0] is scheme "exact", network
        eip155:84532 (Base Sepolia), payTo = the platform wallet,
        asset = Base Sepolia USDC, amount 10000 ($0.01).
    (e) GET /api/feed -> 200: the paywall does not leak onto
        existing routes when the flag is on.

Usage: python3 scripts/test_x402.py http://localhost:3101 off
       python3 scripts/test_x402.py http://localhost:3102 on
No real funds are used: ON mode runs on Base Sepolia against the
public x402.org test facilitator, and case (d) never pays — it only
reads the 402. Prints PASS/FAIL lines only — never keys or secrets.
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.parse as _urlparse
import urllib.request

BASE = sys.argv[1].rstrip("/")
MODE = sys.argv[2] if len(sys.argv) > 2 else "off"

# Production guard (same rule as the other batteries, Dec 23, 2026):
# never run a test battery against the production host by default.
if _urlparse.urlparse(BASE).netloc in {"monkey.jobs", "www.monkey.jobs"} and \
        os.environ.get("MONKEY_LIVE_TEST_OK") != "1":
    sys.exit(
        "REFUSING to run a test battery against production. "
        "Run it against a local/staging deployment, or set "
        "MONKEY_LIVE_TEST_OK=1 for a deliberate live run."
    )

PLATFORM_WALLET = "0x38Cf58025774D6304deE1EEf9121C134CfAc6d9B"
BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"

failures = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail and not ok else ""))
    if not ok:
        failures.append(name)


def get(path):
    req = urllib.request.Request(BASE + path, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, dict(res.headers), res.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def payment_required(headers, body):
    """Extract the x402 PaymentRequired object from a 402 response:
    the PAYMENT-REQUIRED header (base64 JSON) or a JSON body."""
    for key, value in headers.items():
        if key.lower() == "payment-required" and value:
            try:
                return json.loads(base64.b64decode(value))
            except Exception:
                pass
    try:
        parsed = json.loads(body)
        if isinstance(parsed, dict) and "accepts" in parsed:
            return parsed
    except Exception:
        pass
    return None


if MODE == "off":
    status, _, body = get("/api/paid/market")
    check("off: paid route is 404", status == 404, f"got {status}")
    try:
        check("off: 404 body is not_found", json.loads(body).get("error") == "not_found")
    except Exception:
        check("off: 404 body is not_found", False, body[:120])

    status, _, body = get("/api/feed")
    ok = status == 200
    if ok:
        try:
            ok = isinstance(json.loads(body).get("tasks"), list)
        except Exception:
            ok = False
    check("off: /api/feed unchanged (200, tasks list)", ok, f"got {status}")

    status, _, body = get("/api/waitlist")
    ok = status == 200
    if ok:
        try:
            ok = "cities" in json.loads(body)
        except Exception:
            ok = False
    check("off: /api/waitlist unchanged (200)", ok, f"got {status}")

elif MODE == "on":
    status, headers, body = get("/api/paid/market")
    check("on: unpaid paid route is 402", status == 402, f"got {status}")
    required = payment_required(headers, body)
    check("on: 402 carries payment requirements", required is not None,
          (body or "")[:160])
    if required:
        check("on: x402Version is 2", required.get("x402Version") == 2,
              str(required.get("x402Version")))
        accepts = required.get("accepts") or []
        first = accepts[0] if accepts else {}
        check("on: accepts[0].scheme is exact", first.get("scheme") == "exact",
              str(first.get("scheme")))
        check("on: accepts[0].network is Base Sepolia",
              first.get("network") == "eip155:84532", str(first.get("network")))
        check("on: accepts[0].payTo is the platform wallet",
              str(first.get("payTo", "")).lower() == PLATFORM_WALLET.lower(),
              str(first.get("payTo")))
        check("on: accepts[0].asset is Base Sepolia USDC",
              str(first.get("asset", "")).lower() == BASE_SEPOLIA_USDC.lower(),
              str(first.get("asset")))
        amount = first.get("amount") or first.get("maxAmountRequired")
        check("on: accepts[0].amount is 10000 ($0.01)", str(amount) == "10000",
              str(amount))

    status, _, _ = get("/api/feed")
    check("on: /api/feed not paywalled (200)", status == 200, f"got {status}")

else:
    sys.exit(f"unknown mode {MODE!r} — expected 'off' or 'on'")

print("RESULT:", "FAIL" if failures else "PASS", f"({MODE} mode)")
sys.exit(1 if failures else 0)
