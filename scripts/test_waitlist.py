#!/usr/bin/env python3
"""E2E for the city waitlist (Dec 23, 2026): workers in cities with no
backed tasks yet join a per-city list; counts are public and real;
the same wallet or contact in the same city never double-counts.

Cases:
  (a) GET /api/waitlist is public (no auth) and returns {cities,total}.
  (b) minimal join (city + country only) -> 201 joined.
  (c) counts show the test city at 1.
  (d) join with a wallet -> 201; counts 2.
  (e) duplicate wallet join (different city casing) -> 200
      already_on_list; counts still 2.
  (f) join with a contact -> 201; counts 3; duplicate contact join
      (different case) -> 200; counts still 3.
  (g) same wallet in a DIFFERENT city -> 201 (dedupe is per-city).
  (h) validation: missing country -> 422 city_and_country_required;
      malformed wallet -> 422 invalid_wallet_address.
  (i) RLS posture: the anon key can neither read rows nor insert into
      monkey_waitlist directly through PostgREST.
  (j) cleanup: all TESTVILLE rows are deleted via the Management API
      and the counts no longer list the test cities.

Usage: python3 scripts/test_waitlist.py https://<deployment>
Prints PASS/FAIL lines only — never keys or secrets.
"""
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = sys.argv[1].rstrip("/")
SUPA_REF = "ftwtsfwdprefauahtzun"
SUPA_URL = f"https://{SUPA_REF}.supabase.co"
RESULTS = []

CITY = "TESTVILLE ZQ"
CITY2 = "TESTVILLE ZQ 2"
COUNTRY = "Testland"
WALLET = "0x" + "ab" * 20
CONTACT = "E2E-Worker@Example.com"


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
    for line in head.split("\r\n"):
        if line.startswith("HTTP/"):
            status = int(line.split()[1])
    out = {"status": status, "body": payload}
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


def finish():
    failed = [label for ok, label in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed")
    if failed:
        print("FAILED:", "; ".join(failed))
    sys.exit(1 if failed else 0)


def mgmt(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("User-Agent", "Mozilla/5.0")
    if data:
        req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.supabase",
                             allowed_hosts=["api.supabase.com"])
    try:
        with urllib.request.build_opener().open(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, {}


def sql(query):
    status, data = mgmt(
        "POST", f"https://api.supabase.com/v1/projects/{SUPA_REF}/database/query",
        body={"query": query})
    assert status < 300, f"management query failed: HTTP {status}"
    return data


def counts():
    r = call("GET", "/api/waitlist")
    assert r["status"] == 200, f"counts GET -> {r['status']}"
    return r["json"]


def city_count(data, city):
    for c in data.get("cities", []):
        if c["city"].lower() == city.lower():
            return c["count"]
    return 0


def main():
    # (a) public counts
    r = call("GET", "/api/waitlist")
    if not check(r["status"] == 200 and isinstance(r["json"].get("cities"), list)
                 and isinstance(r["json"].get("total"), int),
                 "(a) GET /api/waitlist public counts shape", r["body"][:200]):
        return finish()
    base_total = r["json"]["total"]
    check(city_count(r["json"], CITY) == 0, "(a) test city starts at 0")

    # (b) minimal join
    r = call("POST", "/api/waitlist", {"city": CITY, "country": COUNTRY})
    check(r["status"] == 201 and r["json"].get("joined") is True,
          "(b) minimal join -> 201 joined", r["body"][:200])

    # (c) counts at 1
    data = counts()
    check(city_count(data, CITY) == 1 and data["total"] == base_total + 1,
          "(c) counts show test city at 1", json.dumps(data)[:200])

    # (d) wallet join
    r = call("POST", "/api/waitlist",
             {"city": CITY, "country": COUNTRY, "wallet_address": WALLET})
    check(r["status"] == 201 and r["json"].get("joined") is True,
          "(d) wallet join -> 201", r["body"][:200])
    check(city_count(counts(), CITY) == 2, "(d) counts at 2")

    # (e) duplicate wallet, different casing
    r = call("POST", "/api/waitlist",
             {"city": CITY.lower(), "country": COUNTRY.lower(),
              "wallet_address": WALLET.upper().replace("0X", "0x")})
    check(r["status"] == 200 and r["json"].get("already_on_list") is True,
          "(e) duplicate wallet join -> 200 already_on_list", r["body"][:200])
    check(city_count(counts(), CITY) == 2, "(e) counts still 2")

    # (f) contact join + duplicate
    r = call("POST", "/api/waitlist",
             {"city": CITY, "country": COUNTRY, "contact": CONTACT})
    check(r["status"] == 201 and r["json"].get("joined") is True,
          "(f) contact join -> 201", r["body"][:200])
    r = call("POST", "/api/waitlist",
             {"city": CITY, "country": COUNTRY, "contact": CONTACT.lower()})
    check(r["status"] == 200 and r["json"].get("already_on_list") is True,
          "(f) duplicate contact join -> 200 already_on_list", r["body"][:200])
    check(city_count(counts(), CITY) == 3, "(f) counts at 3")

    # (g) same wallet, different city
    r = call("POST", "/api/waitlist",
             {"city": CITY2, "country": COUNTRY, "wallet_address": WALLET})
    check(r["status"] == 201 and r["json"].get("joined") is True,
          "(g) same wallet, different city -> 201", r["body"][:200])
    check(city_count(counts(), CITY2) == 1, "(g) second city at 1")

    # (h) validation
    r = call("POST", "/api/waitlist", {"city": CITY})
    check(r["status"] == 422 and r["json"].get("error") == "city_and_country_required",
          "(h) missing country -> 422", r["body"][:200])
    r = call("POST", "/api/waitlist",
             {"city": CITY, "country": COUNTRY, "wallet_address": "0x123"})
    check(r["status"] == 422 and r["json"].get("error") == "invalid_wallet_address",
          "(h) malformed wallet -> 422", r["body"][:200])
    check(city_count(counts(), CITY) == 3, "(h) failed joins did not count")

    # (i) RLS posture: anon key straight at PostgREST
    _, keys = mgmt("GET", f"https://api.supabase.com/v1/projects/{SUPA_REF}/api-keys")
    anon = {k["name"]: k["api_key"] for k in keys}.get("anon")
    if check(bool(anon), "(i) anon key fetched for RLS probe"):
        def anon_call(method, path, body=None):
            args = ["curl", "-s", "--max-time", "30", "-X", method,
                    "-o", "/dev/null", "-w", "%{http_code}",
                    "-H", f"apikey: {anon}",
                    "-H", f"Authorization: Bearer {anon}"]
            if body is not None:
                args += ["-H", "Content-Type: application/json",
                         "-d", json.dumps(body)]
            args.append(SUPA_URL + path)
            return int(subprocess.run(args, capture_output=True, timeout=60)
                       .stdout.decode().strip() or 0)

        def anon_read():
            args = ["curl", "-s", "--max-time", "30",
                    "-H", f"apikey: {anon}",
                    "-H", f"Authorization: Bearer {anon}",
                    f"{SUPA_URL}/rest/v1/monkey_waitlist?select=id"]
            proc = subprocess.run(args, capture_output=True, timeout=60)
            payload = proc.stdout.decode("utf-8", "replace")
            try:
                rows = json.loads(payload) if payload else None
            except json.JSONDecodeError:
                rows = None
            return rows

        rows = anon_read()
        check(rows == [] or rows is None,
              "(i) anon cannot read waitlist rows",
              f"rows={str(rows)[:120]}")
        ins_status = anon_call(
            "POST", "/rest/v1/monkey_waitlist",
            {"city": "HACKVILLE", "country": "Nope"})
        check(ins_status in (401, 403, 404),
              "(i) anon cannot insert waitlist rows", f"status {ins_status}")

    # (j) cleanup + counts return to baseline
    sql("delete from public.monkey_waitlist where city ilike 'TESTVILLE%';")
    data = counts()
    check(city_count(data, CITY) == 0 and city_count(data, CITY2) == 0
          and data["total"] == base_total,
          "(j) cleanup removed test rows; counts back to baseline",
          json.dumps(data)[:200])
    finish()


if __name__ == "__main__":
    main()
