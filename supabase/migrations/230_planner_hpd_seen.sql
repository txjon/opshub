-- 230: when HPD last opened a client's Planner (Dec 5 2026). The Planners
-- list is home now (Jon: "every time I go to do work on an open thing, I go
-- straight to the planner for that client"); each row says what's waiting,
-- and "new from the client" means since this stamp. Opening the Planner
-- stamps it. Starts at now: history isn't news.
alter table public.line_sheets add column if not exists hpd_seen_at timestamptz;
update public.line_sheets set hpd_seen_at = now() where hpd_seen_at is null;
notify pgrst, 'reload schema';
