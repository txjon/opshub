-- 229: a release's plan carries the sizes each line comes in, and a Final
-- release stays changeable with every change flagged (Dec 5 2026, Jon:
-- "Final" is the starting gun for the store build, not a lock; FOG changes
-- things at the 11th hour). The lineup locks for the client at Live.
--   release_slots.sizes   the sizes a line is offered in (the store is built
--                         from it; the order's sizes start from it)
--   release_changes       one row per change to a Final release: what moved,
--                         by whom. emailed_at: in a change email yet
--                         (api/cron/release-changes batches a sitting);
--                         acked_at: the store matches (HPD's Got it).
alter table public.release_slots add column if not exists sizes text[];

create table if not exists public.release_changes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  release_id uuid not null references public.releases(id) on delete cascade,
  slot_id uuid,                 -- the line (gone if it was taken off)
  name text,                    -- the line's name when it changed
  what text not null,           -- "added" | "removed" | "renamed from X" | "sizes S-XL → S-3XL" | "retail $60 → $65"
  actor text not null check (actor in ('client', 'hpd')),
  at timestamptz not null default now(),
  emailed_at timestamptz,
  acked_at timestamptz
);
create index if not exists release_changes_open on public.release_changes (release_id, at) where acked_at is null;
create index if not exists release_changes_unsent on public.release_changes (at) where emailed_at is null;
alter table public.release_changes enable row level security;
drop policy if exists "team read" on public.release_changes;
create policy "team read" on public.release_changes for select to authenticated using (true);
grant select on table public.release_changes to authenticated;
grant all on table public.release_changes to service_role;
drop trigger if exists fill_company_id on public.release_changes;
create trigger fill_company_id before insert on public.release_changes for each row execute function default_company_id_to_hpd();
notify pgrst, 'reload schema';
