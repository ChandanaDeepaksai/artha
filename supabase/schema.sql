-- =============================================================================
-- Artha — Supabase schema
-- Run this whole file once in Supabase → SQL Editor → New query → Run.
-- It is idempotent (safe to run again after updates).
-- =============================================================================

-- ---------------------------------------------------------------- tables
create table if not exists public.profiles (
  id                uuid primary key references auth.users(id) on delete cascade,
  name              text,
  currency          text not null default 'INR',
  locale            text default 'en-IN',
  month_start_day   int  not null default 1 check (month_start_day between 1 and 28),
  default_upi_app   text,
  ingest_token      text unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  telegram_chat_id  text,
  seeded            boolean not null default false,
  settings          jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);

-- Email capture (docs/EMAIL_CAPTURE.md): private forwarding-address token + last-email status.
alter table public.profiles add column if not exists email_token text;
alter table public.profiles add column if not exists email_status jsonb not null default '{}'::jsonb;
create unique index if not exists profiles_email_token_key on public.profiles (email_token) where email_token is not null;
alter table public.profiles drop constraint if exists profiles_email_token_format;
alter table public.profiles add constraint profiles_email_token_format check (email_token is null or email_token ~ '^[a-z0-9]{16,64}$');

create table if not exists public.accounts (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name                text not null,
  type                text not null check (type in ('bank','cash','wallet','credit_card','investment','asset','loan')),
  subtype             text,
  institution         text,
  last4               text,
  balance             numeric(16,2) not null default 0,   -- liabilities (cards, loans) store the amount OWED
  credit_limit        numeric(16,2),
  due_day             int check (due_day between 1 and 31),
  interest_rate       numeric(6,3),
  include_in_networth boolean not null default true,
  archived            boolean not null default false,
  sort                int not null default 0,
  notes               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.categories (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key            text,
  name           text not null,
  type           text not null default 'expense' check (type in ('expense','income','transfer')),
  icon           text,
  color          text,
  bucket         text,                                    -- 'needs' | 'wants'
  monthly_limit  numeric(16,2),
  weekly_limit   int,                                     -- max payments / week (cut-back mode)
  alert_at       int not null default 80,                 -- warn at this % of the budget
  is_restricted  boolean not null default false,          -- cut-back / diet mode
  sort           int not null default 0,
  archived       boolean not null default false,
  created_at     timestamptz not null default now()
);

create table if not exists public.rules (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pattern      text not null,                             -- keywords separated by |
  category_id  uuid not null references public.categories(id) on delete cascade,
  priority     int not null default 0,                    -- your rules = 10, built-in = 0
  is_default   boolean not null default false,
  created_at   timestamptz not null default now()
);

create table if not exists public.transactions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date             date not null,
  time             text,
  amount           numeric(16,2) not null check (amount > 0),
  type             text not null check (type in ('expense','income','transfer')),
  category_id      uuid references public.categories(id) on delete set null,
  account_id       uuid references public.accounts(id) on delete set null,
  to_account_id    uuid references public.accounts(id) on delete set null,
  merchant         text,
  note             text,
  method           text,                                  -- upi | card | cash | netbanking | auto_debit | wallet | atm | other
  app              text,                                  -- PhonePe | Google Pay | Paytm | CRED | ...
  source           text not null default 'manual',        -- manual | sms | import | demo
  ref              text,                                  -- UPI ref / RRN / hash (de-duplication)
  raw              text,                                  -- original SMS / narration
  tags             text[] not null default '{}',
  affects_balance  boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint transactions_user_ref_key unique (user_id, ref)
);
create index if not exists transactions_user_date_idx on public.transactions (user_id, date desc);
create index if not exists transactions_user_cat_idx  on public.transactions (user_id, category_id, date);

create table if not exists public.goals (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name           text not null,
  target_amount  numeric(16,2) not null,
  saved_amount   numeric(16,2) not null default 0,
  target_date    date,
  icon           text,
  color          text,
  account_id     uuid references public.accounts(id) on delete set null,
  archived       boolean not null default false,
  created_at     timestamptz not null default now()
);

create table if not exists public.bills (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name         text not null,
  amount       numeric(16,2) not null,
  category_id  uuid references public.categories(id) on delete set null,
  account_id   uuid references public.accounts(id) on delete set null,
  frequency    text not null default 'monthly' check (frequency in ('weekly','monthly','quarterly','yearly')),
  due_day      int,
  next_due     date,
  autopay      boolean not null default false,
  active       boolean not null default true,
  last_paid    date,
  notes        text,
  created_at   timestamptz not null default now()
);

create table if not exists public.snapshots (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date         date not null,
  assets       numeric(18,2) not null default 0,
  liabilities  numeric(18,2) not null default 0,
  net_worth    numeric(18,2) not null default 0,
  created_at   timestamptz not null default now(),
  constraint snapshots_user_date_key unique (user_id, date)
);

-- ---------------------------------------------------------------- row level security
alter table public.profiles     enable row level security;
alter table public.accounts     enable row level security;
alter table public.categories   enable row level security;
alter table public.rules        enable row level security;
alter table public.transactions enable row level security;
alter table public.goals        enable row level security;
alter table public.bills        enable row level security;
alter table public.snapshots    enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['accounts','categories','rules','transactions','goals','bills','snapshots'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on
  public.profiles, public.accounts, public.categories, public.rules,
  public.transactions, public.goals, public.bills, public.snapshots
  to authenticated, service_role;

-- ---------------------------------------------------------------- triggers
-- Profile row for every new user.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- updated_at bookkeeping
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists accounts_updated_at on public.accounts;
create trigger accounts_updated_at before update on public.accounts for each row execute function public.set_updated_at();
drop trigger if exists transactions_updated_at on public.transactions;
create trigger transactions_updated_at before update on public.transactions for each row execute function public.set_updated_at();

-- Keep account balances in sync with transactions (mirrors public/js/data/balance.js).
create or replace function public.apply_tx_effect(t public.transactions, s int) returns void
language plpgsql security definer set search_path = public as $$
declare amt numeric := t.amount * s;
begin
  if not coalesce(t.affects_balance, true) then return; end if;
  if t.type = 'expense' then
    update public.accounts set balance = balance + (case when type in ('credit_card','loan') then amt else -amt end), updated_at = now()
      where id = t.account_id and user_id = t.user_id;
  elsif t.type = 'income' then
    update public.accounts set balance = balance + (case when type in ('credit_card','loan') then -amt else amt end), updated_at = now()
      where id = t.account_id and user_id = t.user_id;
  elsif t.type = 'transfer' then
    update public.accounts set balance = balance + (case when type in ('credit_card','loan') then amt else -amt end), updated_at = now()
      where id = t.account_id and user_id = t.user_id;
    update public.accounts set balance = balance + (case when type in ('credit_card','loan') then -amt else amt end), updated_at = now()
      where id = t.to_account_id and user_id = t.user_id;
  end if;
end $$;
revoke execute on function public.apply_tx_effect(public.transactions, int) from public, anon, authenticated;

create or replace function public.tx_balance_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE','DELETE') then perform public.apply_tx_effect(old, -1); end if;
  if tg_op in ('INSERT','UPDATE') then perform public.apply_tx_effect(new, 1); end if;
  return null;
end $$;
drop trigger if exists tx_balance on public.transactions;
create trigger tx_balance
  after insert or delete or update of amount, type, account_id, to_account_id, affects_balance
  on public.transactions for each row execute function public.tx_balance_trigger();

-- ---------------------------------------------------------------- realtime (live updates when an SMS lands)
do $$
begin
  begin alter publication supabase_realtime add table public.transactions; exception when duplicate_object or undefined_object then null; end;
  begin alter publication supabase_realtime add table public.accounts;     exception when duplicate_object or undefined_object then null; end;
end $$;

-- Done. Next: Authentication → URL Configuration → set Site URL to your Vercel URL.
