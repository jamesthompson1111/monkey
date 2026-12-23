#!/usr/bin/env python3
"""Monkey one-time bootstrap. Prints statuses only — secrets never print.

Steps:
  1. Fetch the Pipeline project's Supabase API keys (Management API).
  2. Apply supabase/schema.sql through the Management API query endpoint.
  3. Create the private Storage bucket "monkey-proofs".
  4. Create a Resend API key named "monkey-app" (sending from
     monkey@mail.powder.tools, a verified domain).
  5. Create the Vercel project "monkey" on Jim's personal team and set
     production env vars. MONKEY_OPERATOR_SECRET is generated here and
     written to hidden_files/OPERATOR.md (never printed).
  6. Write hidden_files/vercel-project.json for scripts/deploy.py.
"""
import json
import os
import secrets
import sys
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEAM = "team_Ufl4hQDT7hN9CRXvSzgBMY93"
SUPA_REF = "ftwtsfwdprefauahtzun"
SUPA_URL = f"https://{SUPA_REF}.supabase.co"


def call(provider, host, method, url, body=None, extra_headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    # Browser UA: api.resend.com sits behind Cloudflare, which 403s the
    # default Python UA ("error code: 1010") — see the Resend connector doc.
    req.add_header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")
    if data:
        req.add_header("Content-Type", "application/json")
    for k, v in (extra_headers or {}).items():
        req.add_header(k, v)
    add_surrogate_to_request(req, provider, allowed_hosts=[host])
    try:
        with urllib.request.build_opener().open(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        payload = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"{method} {url} -> HTTP {e.code}: {payload[:300]}")


def bearer_call(method, url, key, body=None, extra_headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {key}")
    if data:
        req.add_header("Content-Type", "application/json")
    for k, v in (extra_headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.build_opener().open(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        payload = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"{method} {url} -> HTTP {e.code}: {payload[:300]}")


def main():
    # 1. Supabase API keys
    _, keys = call(
        "custom.supabase", "api.supabase.com", "GET",
        f"https://api.supabase.com/v1/projects/{SUPA_REF}/api-keys",
    )
    by_name = {k["name"]: k["api_key"] for k in keys}
    service_key = by_name.get("service_role")
    anon_key = by_name.get("anon")
    assert service_key and anon_key, f"missing keys: {list(by_name)}"
    print("supabase keys: ok")

    # 2. Schema
    with open(os.path.join(ROOT, "supabase", "schema.sql")) as fh:
        sql = fh.read()
    call(
        "custom.supabase", "api.supabase.com", "POST",
        f"https://api.supabase.com/v1/projects/{SUPA_REF}/database/query",
        body={"query": sql},
    )
    print("schema applied: ok")

    # 3. Storage bucket (private)
    try:
        bearer_call(
            "POST", f"{SUPA_URL}/storage/v1/bucket", service_key,
            body={"id": "monkey-proofs", "name": "monkey-proofs", "public": False},
        )
        print("storage bucket: created")
    except RuntimeError as e:
        if "already exists" in str(e) or "409" in str(e):
            print("storage bucket: already exists")
        else:
            raise

    # 4. Resend key
    _, created = call(
        "custom.resend", "api.resend.com", "POST",
        "https://api.resend.com/api-keys",
        body={"name": "monkey-app", "permission": "full_access"},
    )
    resend_key = created.get("token")
    assert resend_key, "resend key creation returned no token"
    print("resend key: created")

    # 5. Vercel project
    try:
        _, project = call(
            "custom.vercel-land-pipeline", "api.vercel.com", "POST",
            f"https://api.vercel.com/v10/projects?teamId={TEAM}",
            body={"name": "monkey", "framework": "nextjs"},
        )
    except RuntimeError as e:
        if "already exists" in str(e) or "409" in str(e):
            _, project = call(
                "custom.vercel-land-pipeline", "api.vercel.com", "GET",
                f"https://api.vercel.com/v9/projects/monkey?teamId={TEAM}",
            )
            print("vercel project: already exists")
        else:
            raise
    project_id = project["id"]
    print(f"vercel project: {project_id}")

    operator_secret = secrets.token_urlsafe(32)
    envs = {
        "NEXT_PUBLIC_SUPABASE_URL": SUPA_URL,
        "SUPABASE_SERVICE_ROLE_KEY": service_key,
        "SUPABASE_ANON_KEY": anon_key,
        "RESEND_API_KEY": resend_key,
        "MONKEY_FROM_EMAIL": "Monkey <monkey@mail.powder.tools>",
        "MONKEY_OPERATOR_SECRET": operator_secret,
    }
    for key_name, value in envs.items():
        call(
            "custom.vercel-land-pipeline", "api.vercel.com", "POST",
            f"https://api.vercel.com/v10/projects/{project_id}/env?teamId={TEAM}",
            body={
                "key": key_name, "value": value,
                "type": "encrypted", "target": ["production"],
            },
        )
        print(f"env set: {key_name}")

    # 6. Local records (hidden; OPERATOR.md holds secrets, repo is private)
    os.makedirs(os.path.join(ROOT, "hidden_files"), exist_ok=True)
    with open(os.path.join(ROOT, "hidden_files", "vercel-project.json"), "w") as fh:
        json.dump({"project_id": project_id, "team_id": TEAM,
                   "project_name": "monkey"}, fh, indent=2)
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md"), "w") as fh:
        fh.write(
            "# Monkey operator notes (PRIVATE — repo is private, do not share)\n\n"
            f"- Vercel project: {project_id} (team {TEAM})\n"
            f"- Supabase: Pipeline project {SUPA_REF} (monkey_ tables)\n"
            f"- MONKEY_OPERATOR_SECRET: {operator_secret}\n"
            "- Operator endpoints take header `x-operator-secret` with that value.\n"
            "- Demo agent key is recorded in DEMO.md after seeding.\n"
        )
    print("local records written: hidden_files/vercel-project.json, hidden_files/OPERATOR.md")
    print("BOOTSTRAP DONE")


if __name__ == "__main__":
    sys.exit(main())
