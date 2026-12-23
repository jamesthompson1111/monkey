#!/usr/bin/env python3
"""Operator payout helper for Monkey.

v1 payout model (honest, manual): the operator sends USDC/ETH on Base
from the platform wallet to the human's wallet using their own tooling,
then records the send here. This script calls POST /api/operator/payout
with the operator secret from hidden_files/OPERATOR.md, which moves the
ledger earnings -> paid_out and marks the task paid_out.

Real on-chain signing is NOT wired in v1: PLATFORM_WALLET is unset and
no platform private key exists anywhere in this repo. To automate
payouts later, fund a platform wallet, set PLATFORM_WALLET, and add a
signer — see README "Turning on real money".

Usage:
  MONKEY_API_BASE=https://<deployment> \
  python3 scripts/payout.py <task_id> <tx_hash>
"""
import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def operator_secret():
    with open(os.path.join(ROOT, "hidden_files", "OPERATOR.md")) as fh:
        m = re.search(r"MONKEY_OPERATOR_SECRET:\s*(\S+)", fh.read())
    if not m:
        raise SystemExit("operator secret not found in hidden_files/OPERATOR.md")
    return m.group(1)


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    base = os.environ.get("MONKEY_API_BASE", "").rstrip("/")
    if not base:
        raise SystemExit("set MONKEY_API_BASE to the deployment URL")
    task_id, tx_hash = sys.argv[1], sys.argv[2]
    if os.environ.get("PLATFORM_WALLET"):
        print("note: PLATFORM_WALLET is set in your shell, but v1 never "
              "signs — the send must already have happened on-chain.")
    else:
        print("PLATFORM_WALLET unset (expected in v1): recording an "
              "operator-executed payout only.")
    req = urllib.request.Request(
        f"{base}/api/operator/payout",
        data=json.dumps({"task_id": task_id, "tx_hash": tx_hash}).encode(),
        method="POST",
    )
    req.add_header("Content-Type", "application/json")
    req.add_header("x-operator-secret", operator_secret())
    with urllib.request.build_opener().open(req, timeout=30) as resp:
        print(resp.read().decode())


if __name__ == "__main__":
    main()
