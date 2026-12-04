-- PLANNER ORDERS (Dec 3 2026). A board orders as many times as it likes: pick
-- cards, name each product, pick its production files, Create order = a NEW
-- intake job each time (Fantasy Hat alone while Forward's pre-order is still
-- being planned). The card says which job it went on; that is the ONE link.
-- Replaces jobs.type_meta.line_sheet_item_ids (+ the one-order-per-sheet
-- index from mig 212), which assumed a board makes a single order.
alter table line_sheet_items
  add column if not exists order_job_id uuid references jobs(id) on delete set null;
create index if not exists line_sheet_items_order_job_idx on line_sheet_items (order_job_id) where order_job_id is not null;

-- carry the existing orders over (HPD-2611-022): every card its job recorded
update line_sheet_items c set order_job_id = j.id
  from jobs j
  where j.type_meta ? 'line_sheet_item_ids' and j.phase <> 'cancelled'
    and c.order_job_id is null
    and j.type_meta->'line_sheet_item_ids' ? c.id::text;

drop index if exists jobs_one_order_per_line_sheet;
