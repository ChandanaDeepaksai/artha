-- =============================================================================
-- Artha Trade — Supabase schema (run AFTER supabase/schema.sql, in the same project)
-- Supabase → SQL Editor → New query → paste → Run. Idempotent.
-- The worker (worker/index.js) uses the service-role key; the browser only sees
-- the signed-in user's own rows (row level security).
-- =============================================================================

create table if not exists public.trade_settings (
  user_id            uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  bot_enabled        boolean not null default false,
  mode               text not null default 'paper' check (mode in ('paper','live')),
  auto_execute       boolean not null default false,
  sources            jsonb not null default '[]'::jsonb,   -- each user adds the X accounts they follow (Autopilot → Sources on X)
  risk               jsonb not null default '{}'::jsonb,   -- see public/trade/js/core/risk.js DEFAULT_RISK
  hedge              jsonb not null default '{"enabled":false,"budget_pct":0.5,"strike":"stop"}'::jsonb,
  paper_equity       numeric(18,2) not null default 10000,
  paper_start_equity numeric(18,2) not null default 10000,
  fx_usd_inr         numeric(10,4) not null default 88,
  sync_to_artha      boolean not null default true,
  artha_account_id   uuid,
  kill_switch        boolean not null default false,
  telegram_chat_id   text,
  alerts             jsonb not null default '{}'::jsonb,   -- see public/trade/js/core/alerts.js DEFAULT_ALERTS
  updated_at         timestamptz not null default now()
);
alter table public.trade_settings add column if not exists alerts jsonb not null default '{}'::jsonb;
-- New users start with no sources (older versions pre-filled two accounts). Existing rows are not changed.
alter table public.trade_settings alter column sources set default '[]'::jsonb;

-- Live snapshot written by the worker every few seconds.
create table if not exists public.trade_state (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  heartbeat_at   timestamptz,
  worker_version text,
  mode           text,
  equity         numeric(18,2),
  available      numeric(18,2),
  unrealized     numeric(18,2),
  realized_today numeric(18,2),
  positions      jsonb not null default '[]'::jsonb,
  orders         jsonb not null default '[]'::jsonb,
  statuses       jsonb not null default '{}'::jsonb,   -- { x:{ok,message,at}, delta:{...}, llm:{...}, telegram:{...} }
  x_since_id     text,
  updated_at     timestamptz not null default now()
);

create table if not exists public.trade_tweets (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tweet_id        text not null,
  author          text,
  text            text,
  url             text,
  tweet_at        timestamptz,
  in_reply_to_id  text,
  conversation_id text,
  analysis        jsonb,
  decision        text,       -- plan_created | pending_approval | blocked | update_applied | update_pending | commentary | ignored
  plan_id         uuid,
  created_at      timestamptz not null default now(),
  constraint trade_tweets_user_tweet_key unique (user_id, tweet_id)
);

create table if not exists public.trade_plans (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  source         text not null default 'tweet',      -- tweet | manual | strategy
  author         text,
  tweet_id       text,
  asset          text not null,
  product_symbol text not null,
  side           text not null check (side in ('long','short')),
  entry_type     text not null default 'market',     -- market | limit | zone
  entry_low      numeric(20,8),
  entry_high     numeric(20,8),
  stop_loss      numeric(20,8),
  take_profits   numeric(20,8)[] not null default '{}',
  leverage       numeric(8,2),
  size_contracts numeric(20,4),
  remaining      numeric(20,4),
  risk_usd       numeric(18,2),
  confidence     numeric(5,3),
  confluence     jsonb,
  status         text not null default 'pending_approval',  -- pending_approval | approved | blocked | placed | open | closed | cancelled | expired | rejected | error
  mode           text not null default 'paper',
  blockers       text[] not null default '{}',
  orders         jsonb not null default '{}'::jsonb,  -- exchange order ids
  entry_fill     numeric(20,8),
  exit_price     numeric(20,8),
  tp_index       int not null default 0,
  realized_pnl   numeric(18,2) not null default 0,
  fees           numeric(18,2) not null default 0,
  fills          jsonb not null default '[]'::jsonb,
  pending_update jsonb,
  hedge          jsonb,
  close_reason   text,
  notes          text,
  opened_at      timestamptz,
  closed_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists trade_plans_user_status_idx on public.trade_plans (user_id, status, created_at desc);

create table if not exists public.trade_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan_id    uuid,
  kind       text not null,          -- tweet | analysis | order | fill | modify | cancel | close | risk | error | info | command
  message    text not null,
  data       jsonb,
  created_at timestamptz not null default now()
);
create index if not exists trade_events_user_idx on public.trade_events (user_id, created_at desc);

-- Dashboard → worker command queue (manual orders, approvals, kill switch …).
create table if not exists public.trade_commands (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type         text not null,
  payload      jsonb not null default '{}'::jsonb,
  status       text not null default 'pending' check (status in ('pending','running','done','error')),
  result       jsonb,
  created_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists trade_commands_pending_idx on public.trade_commands (status, created_at);

create table if not exists public.trade_equity (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date       date not null,
  mode       text not null default 'paper',
  equity     numeric(18,2) not null,
  realized   numeric(18,2) not null default 0,
  unrealized numeric(18,2) not null default 0,
  primary key (user_id, date, mode)
);

-- ---------------------------------------------------------------- security
-- Least privilege: a signed-in browser can READ its own rows; only the worker (service role, which
-- bypasses RLS) writes trading state. The few browser writes the app needs (queueing commands and
-- editing settings) are granted by migrations/20261203_trade_least_privilege.sql — run the files in
-- supabase/migrations/ in order after this one. Re-running this file never re-opens write access.
-- (Versions before December 2026 created a FOR ALL "own rows" policy here; it is dropped below.)
do $$
declare t text;
begin
  foreach t in array array['trade_settings','trade_state','trade_tweets','trade_plans','trade_events','trade_commands','trade_equity'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- realtime
do $$
declare t text;
begin
  foreach t in array array['trade_state','trade_tweets','trade_plans','trade_events','trade_commands'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object or undefined_object then null;
    end;
  end loop;
end $$;
