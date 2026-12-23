-- City waitlist (Dec 23, 2026): workers in cities with no backed tasks
-- yet join a per-city list (city + country required; wallet and/or
-- contact optional). Public per-city counts feed the City Board social
-- graphic and let agents/operators read density. Dedupe: the same
-- wallet or the same contact joining the same city twice must not
-- double-count — enforced by the partial unique indexes below AND by
-- the join route's pre-check. RLS default-deny like every monkey
-- table; all access goes through server routes (service role).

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

alter table public.monkey_waitlist enable row level security;
