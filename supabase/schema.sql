-- Monkey schema — Pipeline Supabase project (ftwtsfwdprefauahtzun), public
-- schema, monkey_ prefix, same pattern as the pow_* tables.
-- RLS is enabled with NO policies on every table: anon/authenticated roles
-- get default-deny. All app access goes through Next.js server routes
-- holding the service-role key, which bypasses RLS.

create table if not exists public.monkey_agents (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  api_key_hash text not null unique,
  -- Cache of the last computed trust tier (lib/trust.js computes the
  -- tier fresh from stats at every enforcement point; see
  -- migration-2026-12-23-trust-layer.sql).
  trust_tier int not null default 0,
  created_at timestamptz not null default now()
);

-- Humans are keyed by wallet address (Sign-In With Ethereum). The
-- wallet is the identity AND the payout destination. Email is an
-- optional notification field only.
create table if not exists public.monkey_humans (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  wallet_kind text check (wallet_kind in ('eoa','smart')),
  email text,
  display_name text,
  trust_tier int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists monkey_humans_wallet_idx
  on public.monkey_humans (lower(wallet_address));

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

create table if not exists public.monkey_sessions (
  id uuid primary key default gen_random_uuid(),
  human_id uuid not null references public.monkey_humans(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.monkey_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.monkey_agents(id),
  title text not null,
  instructions text not null,
  location_text text not null,
  lat double precision,
  lng double precision,
  bounty_amount numeric(20,8) not null,
  currency text not null check (currency in ('USDC','ETH')),
  proof_type text not null check (proof_type in ('photo','receipt','text','codeword')),
  proof_instructions text,
  callback_url text,
  -- Funding guardrail (Dec 23, 2026): 'ledger_credit' tasks are
  -- internal only; only 'escrow_deposit' / 'house_backed' tasks may
  -- appear in the public feed or be claimed. Operator-set only.
  funding_source text not null default 'ledger_credit'
    check (funding_source in ('ledger_credit','escrow_deposit','house_backed')),
  funding_ref text,
  funding_set_at timestamptz,
  status text not null default 'open'
    check (status in ('open','claimed','proof_submitted','dispute',
                      'approved','paid_out','expired','cancelled')),
  claimed_by uuid references public.monkey_humans(id),
  claimed_at timestamptz,
  proof_text text,
  proof_file_path text,
  proof_submitted_at timestamptz,
  resubmissions int not null default 0,
  reject_reason text,
  approved_at timestamptz,
  paid_out_at timestamptz,
  payout_tx_hash text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
-- Per-task message thread (Dec 23, 2026): opens at claim, closes at a
-- terminal task state, stays readable to both participants afterwards
-- as dispute evidence. Access is participant-only, enforced in routes.
create table if not exists public.monkey_task_messages (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.monkey_tasks(id) on delete cascade,
  author_kind text not null check (author_kind in ('agent','human')),
  author_id uuid not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists monkey_task_messages_task_idx
  on public.monkey_task_messages (task_id, created_at);

-- City waitlist (Dec 23, 2026): city + country required, wallet and/or
-- contact optional. Partial unique indexes keep the same wallet or the
-- same contact from double-counting in the same city. Public per-city
-- counts are served by GET /api/waitlist (aggregated in the route).
create table if not exists public.monkey_waitlist (
  id uuid primary key default gen_random_uuid(),
  city text not null,
  country text not null,
  wallet_address text,
  contact text,
  created_at timestamptz not null default now()
);
create unique index if not exists monkey_waitlist_wallet_city_idx
  on public.monkey_waitlist (lower(wallet_address), lower(city), lower(country))
  where wallet_address is not null;
create unique index if not exists monkey_waitlist_contact_city_idx
  on public.monkey_waitlist (lower(contact), lower(city), lower(country))
  where contact is not null;
create index if not exists monkey_waitlist_city_idx
  on public.monkey_waitlist (lower(city), lower(country));

create index if not exists monkey_tasks_status_idx
  on public.monkey_tasks (status, created_at desc);
create index if not exists monkey_tasks_agent_idx
  on public.monkey_tasks (agent_id, created_at desc);
create index if not exists monkey_tasks_human_idx
  on public.monkey_tasks (claimed_by, created_at desc);

-- Auditable money ledger. Balances are SUM(amount) grouped by
-- (party_type, party_id, account, currency). Amounts are signed.
-- Accounts: agent 'available' / 'escrow'; human 'earnings' / 'paid_out';
-- platform 'revenue' (the 20% fee taken at escrow release, party_id =
-- the fixed PLATFORM_ID in lib/ledger.js).
create table if not exists public.monkey_ledger (
  id uuid primary key default gen_random_uuid(),
  party_type text not null check (party_type in ('agent','human','platform')),
  party_id uuid not null,
  account text not null check (account in ('available','escrow','earnings','paid_out','revenue')),
  amount numeric(20,8) not null,
  currency text not null check (currency in ('USDC','ETH')),
  kind text not null check (kind in ('deposit_credit','escrow_hold','escrow_release',
                                     'escrow_refund','payout_sent','platform_fee')),
  task_id uuid references public.monkey_tasks(id),
  note text,
  tx_hash text,
  created_at timestamptz not null default now()
);
create index if not exists monkey_ledger_party_idx
  on public.monkey_ledger (party_type, party_id, account, currency);

-- Trust layer (Dec 23, 2026): append-only proof-check records and
-- the operator trust-flag queue. See
-- migration-2026-12-23-trust-layer.sql for the design notes.
create table if not exists public.monkey_proofs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.monkey_tasks(id) on delete cascade,
  human_id uuid not null references public.monkey_humans(id),
  sha256 text not null,
  exif_lat double precision,
  exif_lng double precision,
  exif_taken_at timestamptz,
  flags jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists monkey_proofs_sha_idx
  on public.monkey_proofs (sha256);
create index if not exists monkey_proofs_task_idx
  on public.monkey_proofs (task_id, created_at desc);

create table if not exists public.monkey_trust_flags (
  id uuid primary key default gen_random_uuid(),
  subject_kind text not null check (subject_kind in ('agent','human','pair')),
  subject_id uuid not null,
  subject_id_2 uuid,
  flag_kind text not null,
  severity text not null check (severity in ('info','warn','severe')),
  evidence jsonb not null default '{}'::jsonb,
  task_id uuid references public.monkey_tasks(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text
);
create index if not exists monkey_trust_flags_subject_idx
  on public.monkey_trust_flags (subject_kind, subject_id, created_at desc);
create index if not exists monkey_trust_flags_open_idx
  on public.monkey_trust_flags (resolved_at, severity);

alter table public.monkey_agents enable row level security;
alter table public.monkey_proofs enable row level security;
alter table public.monkey_trust_flags enable row level security;
alter table public.monkey_humans enable row level security;
alter table public.monkey_siwe_nonces enable row level security;
alter table public.monkey_sessions enable row level security;
alter table public.monkey_tasks enable row level security;
alter table public.monkey_task_messages enable row level security;
alter table public.monkey_waitlist enable row level security;
alter table public.monkey_ledger enable row level security;
