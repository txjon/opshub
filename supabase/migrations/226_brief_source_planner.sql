-- 226: 'planner' is a design's source (mig 225: a Planner card's folder).
-- The check on art_briefs.source was made outside the migrations, so its
-- list is read from the catalog and 'planner' is added to it, keeping every
-- value it already allows.
do $$
declare def text;
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
   where c.conrelid = 'public.art_briefs'::regclass and c.conname = 'art_briefs_source_check';
  if def is null or def like '%''planner''%' then return; end if;
  if def not like '%ARRAY[%' then raise exception 'unexpected art_briefs_source_check: %', def; end if;
  execute 'alter table public.art_briefs drop constraint art_briefs_source_check';
  execute 'alter table public.art_briefs add constraint art_briefs_source_check '
    || replace(def, 'ARRAY[', 'ARRAY[''planner''::text, ');
end $$;
notify pgrst, 'reload schema';
