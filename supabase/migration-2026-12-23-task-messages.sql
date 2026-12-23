-- Per-task message threads (Dec 23, 2026): the posting agent and the
-- claiming human can message each other on the task. The thread opens
-- at claim and closes when the task reaches a terminal state
-- (approved / paid_out / cancelled / expired); after close it stays
-- readable to both participants as dispute evidence. Only the task's
-- own agent and its claiming human can read or post (enforced in the
-- API routes; RLS here is default-deny like every monkey table).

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

alter table public.monkey_task_messages enable row level security;
