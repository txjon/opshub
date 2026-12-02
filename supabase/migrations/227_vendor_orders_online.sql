-- 227: vendors ordered online with a card at checkout (no PO). The job page
-- shows them one "Ordered online · card total" row instead of Send PO /
-- Mark sent, and that one tap logs the charge in billing (Jon, Dec 1 2026:
-- Sticker Mule and ONE OFF). Paid by card is a different thing
-- (default_bill_method): Elevate is paid by card but still gets a PO.
alter table public.ap_vendors add column if not exists orders_online boolean not null default false;
update public.ap_vendors set orders_online = true where match_keys && array['STICKER', 'ONE OFF'];
notify pgrst, 'reload schema';
