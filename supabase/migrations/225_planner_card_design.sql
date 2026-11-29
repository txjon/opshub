-- 225: a Planner card belongs to a design (Nov 29 2026, the Studio rebuild).
-- The design is an art_brief: its working files (art_brief_files) are HPD's
-- and the designer's, and the cards pointing at it are how it shows on the
-- client's board (one design, several variants). A card with no design is
-- its own folder until a working file or another card joins it. Folders made
-- from the Planner are internal_only, so no client door lists them.
alter table public.line_sheet_items add column if not exists brief_id uuid references public.art_briefs(id) on delete set null;
create index if not exists line_sheet_items_brief on public.line_sheet_items (brief_id) where brief_id is not null;
notify pgrst, 'reload schema';
