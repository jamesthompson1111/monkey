-- Migration (Dec 23, 2026): funding guardrail (Jim's directive).
-- Unbacked credit can never fund a public task.
--
-- Every task records how its escrow is funded:
--   ledger_credit  : operator-granted ledger credit with no deposit
--                    behind it (seed/demo credits, Powder bridge
--                    provisioning). INTERNAL ONLY — never in the public
--                    feed, never claimable by a human.
--   escrow_deposit : backed by a recorded on-chain escrow deposit.
--   house_backed   : operator has committed house money (e.g. tasks
--                    Jim pays for out of Powder).
-- Only escrow_deposit / house_backed tasks are public-eligible.
-- funding_source can be set ONLY by the operator (POST
-- /api/tasks/:id/back, x-operator-secret); the task-creation route
-- never reads funding fields from the agent's request body, so a
-- posting agent cannot mark its own task backed.
--
-- Existing rows take the default 'ledger_credit': everything in the
-- system today (seed demo credits, Powder bridge provisioning) is
-- ledger credit, so nothing is marked backed retroactively.
-- Idempotent: safe to re-run.

alter table public.monkey_tasks
  add column if not exists funding_source text not null default 'ledger_credit'
    check (funding_source in ('ledger_credit','escrow_deposit','house_backed'));
alter table public.monkey_tasks
  add column if not exists funding_ref text;
alter table public.monkey_tasks
  add column if not exists funding_set_at timestamptz;

create index if not exists monkey_tasks_funding_idx
  on public.monkey_tasks (funding_source, status);
