-- 231: The Business (Dec 17 2026). Owner-only section: what the company owes
-- on a schedule, what each cost bills to, the operating runbook, and who to
-- call. Readable and writable by is_god sessions ONLY, enforced here and not
-- just in the page guard (middleware fails open on a profile-read error).
-- Rows are entered in the app or loaded by hand. Never commit them: no seed
-- data belongs in this repo.
create or replace function public.is_god_session() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and is_god = true);
$$;

create table if not exists public.business_payment_methods (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  label text not null,
  kind text not null default 'credit card',
  holder text,
  status text not null default 'active' check (status in ('active', 'closing', 'closed')),
  closes_on date,               -- closing: the day it dies. closed: its last charge
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists business_payment_methods_label on public.business_payment_methods (company_id, label);

create table if not exists public.business_contacts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  name text not null,
  org text,
  role text,
  email text,
  phone text,
  owns text,
  note text,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_obligations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  vendor text not null,
  account text,
  annual_amount numeric(12,2) not null default 0,
  -- only 'monthly' rows have a computable next due date (day_of_month)
  cadence text not null default 'monthly' check (cadence in ('monthly', 'quarterly', 'semiannual', 'yearly', 'usage')),
  day_of_month int check (day_of_month between 1 and 31),
  payment_method_id uuid references public.business_payment_methods(id) on delete set null,
  contact_id uuid references public.business_contacts(id) on delete set null,
  owner text not null default 'Unassigned',
  pay_url text,
  login_url text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists business_obligations_method on public.business_obligations (payment_method_id);

create table if not exists public.business_tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete restrict,
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
  sort int not null default 0,
  title text not null,
  owner text not null default 'Unassigned',
  detail text,
  why text,
  at_risk boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['business_payment_methods', 'business_contacts', 'business_obligations', 'business_tasks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "god only" on public.%I', t);
    execute format('create policy "god only" on public.%I for all to authenticated using (public.is_god_session()) with check (public.is_god_session())', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    execute format('drop trigger if exists fill_company_id on public.%I', t);
    execute format('create trigger fill_company_id before insert on public.%I for each row execute function default_company_id_to_hpd()', t);
  end loop;
end $$;
notify pgrst, 'reload schema';
