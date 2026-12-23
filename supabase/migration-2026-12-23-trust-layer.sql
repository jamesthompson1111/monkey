-- Trust layer v1 (Dec 23, 2026): tiers, proof checks, collusion flags.
--
-- Tiers are COMPUTED from stored stats by a pure function
-- (lib/trust.js); the trust_tier columns on agents/humans are only a
-- cache of the last computed earned tier. Enforcement always uses the
-- freshly computed effective tier (earned tier, or 0 while frozen by
-- an unresolved severe trust flag).
--
-- monkey_proofs is the append-only record of every photo proof
-- submission (resubmissions included): content hash, extracted EXIF,
-- and the automated check flags computed at submission. Flags advise;
-- they never auto-reject — the posting agent still decides.
--
-- monkey_trust_flags is the operator review queue. A 'pair' subject
-- stores the agent id in subject_id and the human id in
-- subject_id_2. Severe unresolved flags freeze BOTH pair members (and
-- a severe flag's single subject) at tier-0 caps until the operator
-- resolves the flag. RLS default-deny like every monkey table.

alter table public.monkey_agents
  add column if not exists trust_tier int not null default 0;
alter table public.monkey_humans
  add column if not exists trust_tier int not null default 0;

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

alter table public.monkey_proofs enable row level security;
alter table public.monkey_trust_flags enable row level security;
