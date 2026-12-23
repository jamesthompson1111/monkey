#!/usr/bin/env python3
"""Deploy a Monkey source tree to the monkey Vercel project via the
files API. Usage: deploy.py <source-dir>

Rules (Jim's standing laws):
  - Deploy only clean `git archive HEAD` trees.
  - projectSettings.framework=nextjs, target=production.
  - Project id comes from hidden_files/vercel-project.json (bootstrap).
"""
import hashlib
import json
import os
import sys
import time
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "hidden_files", "vercel-project.json")) as fh:
    CFG = json.load(fh)
TEAM = CFG["team_id"]
PROJECT = CFG["project_id"]
BASE = "https://api.vercel.com"
SKIP_DIRS = {"node_modules", ".next", ".git", "__pycache__", "hidden_files", "mcp"}


def call(method, path, body=None, headers=None, raw=False):
    url = BASE + path
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    add_surrogate_to_request(req, "custom.vercel-land-pipeline",
                             allowed_hosts=["api.vercel.com"])
    try:
        with urllib.request.build_opener().open(req, timeout=120) as resp:
            data = resp.read()
            return resp.status, (data if raw else json.loads(data or b"{}"))
    except urllib.error.HTTPError as e:
        payload = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"{method} {path} -> HTTP {e.code}: {payload[:400]}")


def main():
    src = sys.argv[1]
    files = []
    for root, dirs, names in os.walk(src):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in names:
            full = os.path.join(root, name)
            rel = os.path.relpath(full, src)
            with open(full, "rb") as fh:
                content = fh.read()
            digest = hashlib.sha1(content).hexdigest()
            files.append({"file": rel, "sha": digest, "size": len(content),
                          "_content": content})
    print(f"{len(files)} files")
    for f in files:
        status, _ = call(
            "POST", f"/v2/files?teamId={TEAM}", body=f["_content"],
            headers={"x-vercel-digest": f["sha"],
                     "Content-Type": "application/octet-stream"},
            raw=True,
        )
        print(f"uploaded {f['file']} ({f['size']}b) -> {status}")
    manifest = [{"file": f["file"], "sha": f["sha"], "size": f["size"]}
                for f in files]
    body = json.dumps({
        "name": "monkey",
        "project": PROJECT,
        "files": manifest,
        "projectSettings": {"framework": "nextjs"},
        "target": "production",
    }).encode()
    status, dep = call("POST", f"/v13/deployments?teamId={TEAM}", body=body,
                       headers={"Content-Type": "application/json"})
    dep_id = dep.get("id")
    print(f"deployment created: {dep_id} (status {status})")
    for _ in range(60):
        time.sleep(10)
        _, d = call("GET", f"/v13/deployments/{dep_id}?teamId={TEAM}")
        state = d.get("readyState")
        print(f"  readyState={state}")
        if state in ("READY", "ERROR", "CANCELED"):
            print(json.dumps({"id": dep_id, "readyState": state,
                              "url": d.get("url"),
                              "alias": d.get("alias")}, indent=2))
            return 0 if state == "READY" else 1
    print("timed out waiting for deployment")
    return 1


if __name__ == "__main__":
    sys.exit(main())
