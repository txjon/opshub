-- 223: what the client did on their Planner (Nov 29 2026). One row per client
-- action from the hub: an answer (with the answer it replaced), a note, a
-- share, a card into or out of a release. HPD clicks on the client's link
-- are never logged. The client digest cron (api/cron/client-digest) emails
-- whatever isn't emailed yet, then stamps emailed_at.
create table if not exists public.planner_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  sheet_id uuid not null references public.line_sheets(id) on delete cascade,
  item_id uuid references public.line_sheet_items(id) on delete cascade,
  kind text not null,          -- verdict | note | share | release_add | release_remove
  from_verdict text,           -- verdict: what it was
  to_verdict text,             -- verdict: what it is now (null = undone)
  note text,                   -- note / share: his words
  release_id uuid references public.releases(id) on delete set null,
  at timestamptz not null default now(),
  emailed_at timestamptz       -- null = not in a digest yet
);
create index if not exists planner_events_unsent on public.planner_events (at) where emailed_at is null;
create index if not exists planner_events_sheet on public.planner_events (sheet_id, at desc);
alter table public.planner_events enable row level security;
drop policy if exists "team read" on public.planner_events;
create policy "team read" on public.planner_events for select to authenticated using (true);
grant select on table public.planner_events to authenticated;
grant all on table public.planner_events to service_role;
drop trigger if exists fill_company_id on public.planner_events;
create trigger fill_company_id before insert on public.planner_events for each row execute function default_company_id_to_hpd();
notify pgrst, 'reload schema';
