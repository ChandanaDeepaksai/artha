-- Deals v2 Supabase schema: user offers, price/offer watches, alerts (+ realtime), price history, RLS.
-- Safe to re-run over v1 schema.

create table if not exists public.deal_offers (
  id uuid primary key default gen_random_uuid(),
  app text not null,
  code text,
  title text,
  offer_type text not null default 'flat',
  value numeric not null default 0,
  min_spend numeric default 0,
  valid_until date,
  created_at timestamptz not null default now()
);

alter table public.deal_offers add column if not exists created_at timestamptz not null default now();

create table if not exists public.deal_user_offers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  app text not null,
  code text,
  offer_type text not null default 'flat',
  value numeric not null default 0,
  max_discount numeric,
  min_spend numeric default 0,
  valid_until date,
  raw_text text,
  source text default 'manual',
  created_at timestamptz not null default now()
);

create table if not exists public.deal_watches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  item text not null,
  app text,
  bank text,
  target_price numeric,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.deal_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  watch_id uuid references public.deal_watches(id) on delete set null,
  kind text not null default 'price_drop',
  message text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.deal_prices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  item_key text not null,
  app text not null,
  effective_price numeric not null,
  observed_on date not null default current_date,
  created_at timestamptz not null default now()
);

alter table public.deal_user_offers enable row level security;
alter table public.deal_watches enable row level security;
alter table public.deal_alerts enable row level security;
alter table public.deal_prices enable row level security;

drop policy if exists "owner deal_user_offers" on public.deal_user_offers;
create policy "owner deal_user_offers" on public.deal_user_offers for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "owner deal_watches" on public.deal_watches;
create policy "owner deal_watches" on public.deal_watches for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "owner deal_alerts" on public.deal_alerts;
create policy "owner deal_alerts" on public.deal_alerts for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "owner deal_prices" on public.deal_prices;
create policy "owner deal_prices" on public.deal_prices for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
