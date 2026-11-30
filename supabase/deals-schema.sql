-- =============================================================================
-- Artha Deals — Supabase schema (run AFTER supabase/schema.sql, in the same project)
-- Supabase → SQL Editor → New query → paste → Run. Idempotent (safe to run again).
--
-- /api/deals reads and writes these tables with the service-role key:
--   deal_links    the user's Swiggy / Zomato OAuth tokens (+ cached default address)   → server only
--   deal_clients  OAuth clients registered per platform + redirect URI (RFC 7591)     → server only
--   deal_offers   public card / wallet offers found with Google Search grounding,
--                 cached 12 h and shared by all users                                  → signed-in users may read
-- Per-user tables (owner row level security, user_id = auth.uid()):
--   deal_user_offers  personal coupons (brand promo SMS saved by /api/ingest, or pasted in the app)
--   deal_watches      price / offer / usual-order watches checked by the daily cron
--   deal_alerts       in-app inbox written by the cron (the browser reads, marks read, deletes)
--   deal_prices       prices the user has seen ("₹40 below your usual")
-- Row level security is ON everywhere. deal_links and deal_clients have NO policies, so browsers (anon or
-- authenticated) can never read tokens; the service role bypasses RLS.
-- =============================================================================

-- ---------------------------------------------------------------- tables
create table if not exists public.deal_links (
  user_id        uuid not null references auth.users(id) on delete cascade,
  platform       text not null check (platform in ('swiggy','zomato')),  -- Swiggy Food / Instamart / Dineout / Scenes share one login
  client_id      text,
  client_secret  text,                       -- only when the platform issued one at registration
  access_token   text,
  refresh_token  text,                       -- rotates on every refresh
  expires_at     timestamptz,
  address_id     text,                       -- the user's default saved delivery address (cached)
  updated_at     timestamptz not null default now(),
  primary key (user_id, platform)
);
alter table public.deal_links add column if not exists client_secret text;
alter table public.deal_links add column if not exists address_id text;

create table if not exists public.deal_clients (
  platform       text not null check (platform in ('swiggy','zomato')),
  redirect_uri   text not null,
  client_id      text not null,
  client_secret  text,
  created_at     timestamptz not null default now(),
  primary key (platform, redirect_uri)
);
alter table public.deal_clients add column if not exists client_secret text;

create table if not exists public.deal_offers (
  id            text primary key,                     -- 'ai:<platform>:<hash>' offers · 'run:p:<platform>' / 'run:b:<bank>' refresh markers
  platform      text not null,                        -- platform id ('swiggy', 'amazon', …) or 'any'
  offer         jsonb not null default '{}'::jsonb,   -- the Offer object (see api/deals.js); run markers keep search metadata
  source        text not null default 'ai',           -- 'ai' = grounded offer · 'run' = refresh marker (hidden from browsers)
  source_url    text,
  refreshed_at  timestamptz not null default now(),
  created_at    timestamptz not null default now()    -- first seen (offer watches alert on new offers)
);
alter table public.deal_offers add column if not exists created_at timestamptz not null default now();
create index if not exists deal_offers_platform_idx on public.deal_offers (platform, refreshed_at desc);
create index if not exists deal_offers_refreshed_idx on public.deal_offers (refreshed_at);
create index if not exists deal_offers_created_idx on public.deal_offers (created_at);

-- Personal coupons: brand promo SMS forwarded by the Android app (opt-in) and saved by /api/ingest (source 'sms',
-- id 'sms:<platform>:<code|hash>'), or pasted in the app (source 'user', id 'user:<platform>:<rand>').
create table if not exists public.deal_user_offers (
  id           text not null,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  offer        jsonb not null default '{}'::jsonb,    -- Offer object (title, code, validUntil, platform, …)
  source       text not null default 'sms',
  sender       text,                                  -- SMS sender header, e.g. 'SWIGGY'
  valid_until  date,
  reminded_at  timestamptz,                           -- set by the cron when the "expires soon" reminder went out
  created_at   timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists deal_user_offers_valid_idx on public.deal_user_offers (valid_until) where reminded_at is null;

-- Watches checked by the daily cron: 'price' (alert when the best final price ≤ target), 'offer' (new offers for an
-- app, optionally for one bank / card), 'usual' (an order re-priced on Fridays).
create table if not exists public.deal_watches (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind          text check (kind in ('price','offer','usual')),
  category      text,
  query         text,
  platform      text,
  store         text,
  target        numeric,
  bank          text,
  card_name     text,
  active        boolean default true,
  last_value    numeric,
  last_checked  timestamptz,
  last_alerted  timestamptz,
  created_at    timestamptz default now()
);
create index if not exists deal_watches_user_idx on public.deal_watches (user_id);
create index if not exists deal_watches_due_idx on public.deal_watches (kind, last_checked) where active;

-- In-app inbox (and the Telegram message log). Only the server inserts.
create table if not exists public.deal_alerts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  watch_id    uuid references public.deal_watches(id) on delete set null,
  kind        text check (kind in ('price','offer','coupon','usual')),
  title       text,
  body        text,
  link        text,
  created_at  timestamptz default now(),
  read_at     timestamptz
);
create index if not exists deal_alerts_user_idx on public.deal_alerts (user_id, created_at desc);

-- Price memory. platform / store are '' (not NULL) when unknown so the unique key really de-duplicates.
create table if not exists public.deal_prices (
  id          bigserial primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_key    text not null,
  category    text,
  platform    text not null default '',
  store       text not null default '',
  title       text,
  price       numeric,
  final       numeric,
  source      text,
  seen_on     date not null default current_date,
  created_at  timestamptz default now(),
  unique (user_id, item_key, platform, store, seen_on)
);
create index if not exists deal_prices_item_idx on public.deal_prices (user_id, item_key, seen_on desc);

-- ---------------------------------------------------------------- row level security
alter table public.deal_links       enable row level security;
alter table public.deal_clients     enable row level security;
alter table public.deal_offers      enable row level security;
alter table public.deal_user_offers enable row level security;
alter table public.deal_watches     enable row level security;
alter table public.deal_alerts      enable row level security;
alter table public.deal_prices      enable row level security;

-- deal_links / deal_clients: intentionally NO policies (service role only).
drop policy if exists "read offers" on public.deal_offers;
create policy "read offers" on public.deal_offers for select to authenticated
  using (source <> 'run');

-- Owner-only rows (user_id = auth.uid()).
do $$
declare t text;
begin
  foreach t in array array['deal_user_offers','deal_watches','deal_prices'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;
-- deal_alerts: owners read, mark read and delete; only the server (service role) inserts.
drop policy if exists "own alerts read" on public.deal_alerts;
drop policy if exists "own alerts update" on public.deal_alerts;
drop policy if exists "own alerts delete" on public.deal_alerts;
create policy "own alerts read" on public.deal_alerts for select to authenticated using (user_id = (select auth.uid()));
create policy "own alerts update" on public.deal_alerts for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own alerts delete" on public.deal_alerts for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.deal_links, public.deal_clients from anon, authenticated;
revoke all on public.deal_offers, public.deal_user_offers, public.deal_watches, public.deal_alerts, public.deal_prices from anon;
revoke insert, update, delete on public.deal_offers from authenticated;
revoke insert on public.deal_alerts from authenticated;
grant select on public.deal_offers to authenticated;
grant select, insert, update, delete on public.deal_user_offers, public.deal_watches, public.deal_prices to authenticated;
grant select, update, delete on public.deal_alerts to authenticated;
grant usage, select on sequence public.deal_prices_id_seq to authenticated;
grant select, insert, update, delete on public.deal_links, public.deal_clients, public.deal_offers,
  public.deal_user_offers, public.deal_watches, public.deal_alerts, public.deal_prices to service_role;
grant usage, select on sequence public.deal_prices_id_seq to service_role;

-- Live inbox: new alerts reach an open app instantly (Supabase Realtime respects RLS).
do $$
begin
  begin alter publication supabase_realtime add table public.deal_alerts; exception when duplicate_object or undefined_object then null; end;
end $$;

-- Done. Optional: set CRON_SECRET in Vercel so the daily job (GET /api/deals?cron=1) can run — it refreshes offers,
-- checks watches, sends coupon reminders and (on Fridays) re-prices usual orders. TELEGRAM_BOT_TOKEN adds Telegram alerts.
