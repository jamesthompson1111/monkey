-- Wallet auth migration (Dec 23, 2026): the human identity is the
-- wallet address (Sign-In With Ethereum, EIP-4361, chain context Base).
-- Email is demoted to an optional notification field. The emailed-code
-- sign-in is removed.
--
-- Existing monkey_humans rows are test/demo-era accounts keyed by
-- email. They are KEPT (task claimed_by FKs and ledger history point at
-- them) but can no longer sign in: they have no wallet key. New humans
-- are created by wallet sign-in, keyed on wallet_address.

alter table public.monkey_humans alter column email drop not null;

alter table public.monkey_humans
  add column if not exists wallet_kind text
    check (wallet_kind in ('eoa','smart'));

-- One human per wallet (case-insensitive; addresses are stored
-- lowercased by the app).
create unique index if not exists monkey_humans_wallet_idx
  on public.monkey_humans (lower(wallet_address))
  where wallet_address is not null;

-- SIWE nonces: single-use, short-lived, bound to the address that
-- requested them.
create table if not exists public.monkey_siwe_nonces (
  id uuid primary key default gen_random_uuid(),
  nonce text not null unique,
  address text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists monkey_siwe_nonces_address_idx
  on public.monkey_siwe_nonces (address, created_at desc);
alter table public.monkey_siwe_nonces enable row level security;

-- The emailed-code login path is gone.
drop table if exists public.monkey_auth_codes;
