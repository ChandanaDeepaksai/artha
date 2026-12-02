-- ARTHA Trade: least-privilege access for the trading tables.
-- Run AFTER supabase/trade-schema.sql and migrations/20261202_trade_tenant_integrity.sql in the
-- Supabase SQL editor. Idempotent: safe to run more than once. Verify with
-- supabase/tests/verify_trade_rls.sql afterwards.
--
-- Why: trade-schema.sql gives every signed-in user one "own rows" policy FOR ALL on every trade
-- table. Any browser session (or anyone holding a user's access token) could therefore rewrite the
-- worker's safety state for that user: plan status, close intents, fills and P&L, the kill-switch
-- flag, paper equity, command results and the heartbeat, or store unbounded risk settings. The
-- worker uses the service role (which bypasses RLS) and is the only component that writes those rows.
--
-- After this migration (browser = role "authenticated"):
--   trade_plans, trade_state, trade_events, trade_tweets, trade_equity → read own rows only
--   trade_commands → read own rows; insert (user_id, type, payload) only, always 'pending',
--                    at most 30 per minute and 20 waiting
--   trade_settings → read, insert and update own row; only user-editable columns; values validated
--   api_rate_limits + rate_limit_hit() → persistent rate limiting for API routes (service role only)
-- The worker (service_role) keeps full access.

begin;

-- 1. Read-only by default -------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['trade_settings','trade_state','trade_tweets','trade_plans','trade_events','trade_commands','trade_equity'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('drop policy if exists "own rows read" on public.%I', t);
    execute format('create policy "own rows read" on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    -- Table-level revokes also remove column-level grants, so re-running starts clean.
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- 2. Commands: the browser may only queue new, pending commands -----------------------------------
drop policy if exists "own pending commands" on public.trade_commands;
create policy "own pending commands" on public.trade_commands
  for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending' and result is null and completed_at is null);
grant insert (user_id, type, payload) on public.trade_commands to authenticated;

create or replace function public.trade_commands_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  recent int;
  waiting int;
begin
  if current_user <> 'authenticated' then return new; end if;
  select count(*) into recent from public.trade_commands
    where user_id = new.user_id and created_at > now() - interval '1 minute';
  if recent >= 30 then
    raise exception 'Too many trading commands in the last minute; wait a moment and try again';
  end if;
  select count(*) into waiting from public.trade_commands
    where user_id = new.user_id and status = 'pending';
  if waiting >= 20 then
    raise exception 'Too many trading commands are waiting for the autopilot server; check that it is online';
  end if;
  return new;
end $$;
drop trigger if exists trade_commands_guard on public.trade_commands;
create trigger trade_commands_guard before insert on public.trade_commands
  for each row execute function public.trade_commands_guard();

-- 3. Settings: user-editable columns only, with validated values ----------------------------------
drop policy if exists "own settings insert" on public.trade_settings;
drop policy if exists "own settings update" on public.trade_settings;
create policy "own settings insert" on public.trade_settings
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own settings update" on public.trade_settings
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- kill_switch, paper_equity, paper_start_equity and artha_account_id are worker-owned: no grant.
grant insert (user_id, bot_enabled, mode, auto_execute, sources, risk, hedge, alerts, telegram_chat_id, sync_to_artha, fx_usd_inr, updated_at)
  on public.trade_settings to authenticated;
grant update (bot_enabled, mode, auto_execute, sources, risk, hedge, alerts, telegram_chat_id, sync_to_artha, fx_usd_inr, updated_at)
  on public.trade_settings to authenticated;

create or replace function public.trade_settings_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  r jsonb := coalesce(new.risk, '{}'::jsonb);
  k text;
  b jsonb;
  x jsonb;
  total numeric := 0;
  -- Same ranges as the Autopilot settings form (public/trade/js/pages/bot.js). The worker applies
  -- stricter, operator-configured caps for live trading on top of these (worker/limits.js).
  bounds constant jsonb := '{
    "risk_pct": [0.1, 10], "default_leverage": [1, 100], "max_leverage": [1, 200],
    "max_positions": [1, 20], "max_daily_loss_pct": [0.5, 50], "max_notional_usd": [0, 10000000],
    "max_chase_pct": [0, 10], "entry_timeout_min": [5, 10080], "max_tweet_age_min": [1, 120],
    "min_confidence": [0, 1], "min_confluence": [0, 9], "slippage_bps": [0, 100],
    "taker_fee": [0, 0.01], "maker_fee": [0, 0.01]
  }'::jsonb;
begin
  if current_user <> 'authenticated' then return new; end if;

  -- Worker-owned columns (column grants already block them; this keeps the rule if grants widen).
  if tg_op = 'UPDATE' and (new.kill_switch is distinct from old.kill_switch
      or new.paper_equity is distinct from old.paper_equity
      or new.paper_start_equity is distinct from old.paper_start_equity
      or new.artha_account_id is distinct from old.artha_account_id) then
    raise exception 'kill_switch, paper equity and artha_account_id are managed by the trading worker' using errcode = '42501';
  end if;

  -- Only validate what changed, so a legacy value can never block turning the bot or live mode OFF.
  if tg_op = 'INSERT' or new.risk is distinct from old.risk or new.mode is distinct from old.mode then
    if jsonb_typeof(r) <> 'object' then
      raise exception 'risk settings must be an object' using errcode = '23514';
    end if;
    if octet_length(r::text) > 16384 then
      raise exception 'risk settings are too large' using errcode = '23514';
    end if;
    for k, b in select key, value from jsonb_each(bounds) loop
      if r ? k then
        if jsonb_typeof(r -> k) <> 'number' then
          raise exception 'risk.% must be a number', k using errcode = '23514';
        end if;
        if (r ->> k)::numeric < (b ->> 0)::numeric or (r ->> k)::numeric > (b ->> 1)::numeric then
          raise exception 'risk.% must be between % and %', k, b ->> 0, b ->> 1 using errcode = '23514';
        end if;
      end if;
    end loop;
    if r ? 'default_leverage' and r ? 'max_leverage'
        and (r ->> 'default_leverage')::numeric > (r ->> 'max_leverage')::numeric then
      raise exception 'risk.default_leverage cannot exceed risk.max_leverage' using errcode = '23514';
    end if;
    foreach k in array array['require_sl','breakeven_after_tp1','cancel_closes_open','follow_updates'] loop
      if r ? k and jsonb_typeof(r -> k) <> 'boolean' then
        raise exception 'risk.% must be true or false', k using errcode = '23514';
      end if;
    end loop;
    if r ? 'allowed_assets' and (jsonb_typeof(r -> 'allowed_assets') <> 'array' or jsonb_array_length(r -> 'allowed_assets') > 20) then
      raise exception 'risk.allowed_assets must be a short list of markets' using errcode = '23514';
    end if;
    if r ? 'tp_split' then
      if jsonb_typeof(r -> 'tp_split') <> 'array' or jsonb_array_length(r -> 'tp_split') > 10 then
        raise exception 'risk.tp_split must be a list of percentages' using errcode = '23514';
      end if;
      for x in select value from jsonb_array_elements(r -> 'tp_split') loop
        if jsonb_typeof(x) <> 'number' or (x #>> '{}')::numeric < 0 then
          raise exception 'risk.tp_split must contain non-negative numbers' using errcode = '23514';
        end if;
        total := total + (x #>> '{}')::numeric;
      end loop;
      if total > 100 then
        raise exception 'risk.tp_split cannot close more than 100%% of a position' using errcode = '23514';
      end if;
    end if;
    if new.mode = 'live' and (r -> 'require_sl') = 'false'::jsonb then
      raise exception 'A stop loss is mandatory in live mode (risk.require_sl cannot be false)' using errcode = '23514';
    end if;
  end if;

  if (tg_op = 'INSERT' or new.sources is distinct from old.sources)
      and (jsonb_typeof(coalesce(new.sources, '[]'::jsonb)) <> 'array'
        or jsonb_array_length(coalesce(new.sources, '[]'::jsonb)) > 50
        or octet_length(coalesce(new.sources, '[]'::jsonb)::text) > 32768) then
    raise exception 'sources must be a list of at most 50 accounts' using errcode = '23514';
  end if;
  if (tg_op = 'INSERT' or new.alerts is distinct from old.alerts)
      and (jsonb_typeof(coalesce(new.alerts, '{}'::jsonb)) <> 'object' or octet_length(coalesce(new.alerts, '{}'::jsonb)::text) > 65536) then
    raise exception 'alert settings must be an object under 64 KB' using errcode = '23514';
  end if;
  if (tg_op = 'INSERT' or new.hedge is distinct from old.hedge)
      and (jsonb_typeof(coalesce(new.hedge, '{}'::jsonb)) <> 'object' or octet_length(coalesce(new.hedge, '{}'::jsonb)::text) > 4096) then
    raise exception 'hedge settings must be a small object' using errcode = '23514';
  end if;
  if new.telegram_chat_id is not null and length(new.telegram_chat_id) > 64 then
    raise exception 'telegram_chat_id is too long' using errcode = '23514';
  end if;
  if new.fx_usd_inr is not null and (new.fx_usd_inr < 1 or new.fx_usd_inr > 1000) then
    raise exception 'fx_usd_inr must be between 1 and 1000' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists trade_settings_guard on public.trade_settings;
create trigger trade_settings_guard before insert or update on public.trade_settings
  for each row execute function public.trade_settings_guard();

-- 4. Persistent rate limiting for API routes (fixed windows; service role only) -----------------
create table if not exists public.api_rate_limits (
  key          text not null,
  window_start timestamptz not null,
  hits         int not null default 0,
  primary key (key, window_start)
);
alter table public.api_rate_limits enable row level security; -- no policies: invisible to browsers
revoke all on public.api_rate_limits from anon, authenticated;
grant select, insert, update, delete on public.api_rate_limits to service_role;

create or replace function public.rate_limit_hit(p_key text, p_window_seconds int, p_max int)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  w timestamptz;
  n int;
begin
  if p_key is null or length(p_key) > 200 or p_window_seconds < 1 or p_max < 1 then
    raise exception 'invalid rate limit arguments';
  end if;
  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.api_rate_limits as r (key, window_start, hits) values (p_key, w, 1)
    on conflict (key, window_start) do update set hits = r.hits + 1
    returning hits into n;
  if random() < 0.01 then
    delete from public.api_rate_limits where window_start < now() - interval '2 days';
  end if;
  return n <= p_max;
end $$;
revoke all on function public.rate_limit_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, int, int) to service_role;

commit;
