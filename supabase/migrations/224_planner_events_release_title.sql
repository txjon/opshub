-- 224: a Planner release event keeps the release's title (Nov 29 2026). A
-- client can delete a release that's still building; its id goes null on
-- the event (on delete set null), and the digest still has to say which.
alter table public.planner_events add column if not exists release_title text;
notify pgrst, 'reload schema';
