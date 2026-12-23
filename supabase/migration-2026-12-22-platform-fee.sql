-- Migration (Dec 22, 2026): platform fee support in monkey_ledger.
-- Widens the three CHECK constraints so release can write the fee row:
-- party_type 'platform', account 'revenue', kind 'platform_fee'.
-- Idempotent: safe to re-run.

alter table public.monkey_ledger
  drop constraint if exists monkey_ledger_party_type_check;
alter table public.monkey_ledger
  add constraint monkey_ledger_party_type_check
  check (party_type in ('agent','human','platform'));

alter table public.monkey_ledger
  drop constraint if exists monkey_ledger_account_check;
alter table public.monkey_ledger
  add constraint monkey_ledger_account_check
  check (account in ('available','escrow','earnings','paid_out','revenue'));

alter table public.monkey_ledger
  drop constraint if exists monkey_ledger_kind_check;
alter table public.monkey_ledger
  add constraint monkey_ledger_kind_check
  check (kind in ('deposit_credit','escrow_hold','escrow_release',
                  'escrow_refund','payout_sent','platform_fee'));
