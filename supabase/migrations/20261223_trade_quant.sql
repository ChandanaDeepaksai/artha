-- ARTHA Trade: Quant lab (strategies the bot builds, tests and trades by itself).
-- Run AFTER migrations/20261203_trade_least_privilege.sql in the Supabase SQL editor. Idempotent: safe to run more than
-- once (and safe to re-run after re-running the least-privilege migration, which resets grants).
--
-- trade_settings.quant (jsonb): your choices: { on, live, risk_pct, coins, max_drop_pct, auto_pause, auto_add,
--   strategies: [{ key, spec, on, from, since }] }. The browser edits it (column grant below). The worker only uses a
--   cleaned copy (public/trade/js/core/quant/settings.js) and never sends real orders on the strength of this alone: it
--   also wants the finished paper trial it recorded itself in trade_quant.
-- trade_quant: one row per user, written by the worker, read-only in the browser: current votes, how each strategy has
--   done since it joined, the latest research run and the paper trial.
-- Without this migration everything else keeps working; only the strategies stay off.

begin;

alter table public.trade_settings add column if not exists quant jsonb not null default '{}'::jsonb;

-- The browser may write this one extra column of its own settings row (grants are additive).
grant insert (quant) on public.trade_settings to authenticated;
grant update (quant) on public.trade_settings to authenticated;

create or replace function public.trade_settings_quant_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  q jsonb := coalesce(new.quant, '{}'::jsonb);
  k text;
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'UPDATE' and new.quant is not distinct from old.quant then return new; end if;
  if jsonb_typeof(q) <> 'object' then
    raise exception 'strategy settings must be an object' using errcode = '23514';
  end if;
  if octet_length(q::text) > 16384 then
    raise exception 'strategy settings are too large (16 KB maximum)' using errcode = '23514';
  end if;
  if q ? 'strategies' and (jsonb_typeof(q -> 'strategies') <> 'array' or jsonb_array_length(q -> 'strategies') > 20) then
    raise exception 'strategies must be a list of at most 20' using errcode = '23514';
  end if;
  foreach k in array array['on', 'live', 'auto_pause', 'auto_add'] loop
    if q ? k and jsonb_typeof(q -> k) <> 'boolean' then
      raise exception 'strategy setting % must be true or false', k using errcode = '23514';
    end if;
  end loop;
  if q ? 'risk_pct' and (jsonb_typeof(q -> 'risk_pct') <> 'number' or (q ->> 'risk_pct')::numeric not between 0.1 and 5) then
    raise exception 'strategy risk must be between 0.1 and 5 percent' using errcode = '23514';
  end if;
  if q ? 'max_drop_pct' and (jsonb_typeof(q -> 'max_drop_pct') <> 'number' or (q ->> 'max_drop_pct')::numeric not between 3 and 60) then
    raise exception 'the largest allowed fall must be between 3 and 60 percent' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists trade_settings_quant_guard on public.trade_settings;
create trigger trade_settings_quant_guard before insert or update on public.trade_settings
  for each row execute function public.trade_settings_quant_guard();

create table if not exists public.trade_quant (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  view       jsonb,                                 -- { at, riskPct, mode, coins: { BTC: { vote, votes, now } } }
  track      jsonb not null default '{}'::jsonb,    -- { <strategy key>: { since, result, drop, state, why, curve } , book }
  research   jsonb,                                 -- { at, report }
  state      jsonb not null default '{}'::jsonb,    -- { since, paperBars, paused, trial, real, search, failed }
  updated_at timestamptz not null default now()
);

alter table public.trade_quant enable row level security;
revoke all on public.trade_quant from anon, authenticated;
grant select on public.trade_quant to authenticated;
grant select, insert, update, delete on public.trade_quant to service_role;
drop policy if exists "own quant" on public.trade_quant;
create policy "own quant" on public.trade_quant for select to authenticated using (user_id = (select auth.uid()));

-- The page queues three more commands: a research run, closing the strategies' trades, and going on after a pause.
-- (The allowed list comes from migrations/20261202_trade_tenant_integrity.sql; this is the same list plus these three.)
alter table public.trade_commands drop constraint if exists trade_commands_allowed_type_check;
alter table public.trade_commands add constraint trade_commands_allowed_type_check check (
  type in (
    'reload_settings','place_order','approve_plan','reject_plan',
    'apply_update','dismiss_update','cancel_plan','close_plan',
    'move_sl','set_tps','kill_switch','analyze_text','reset_paper',
    'test_connections','simulate_post','hedge_quote','add_hedge','close_hedge',
    'quant_research','quant_close','quant_resume'
  )
) not valid;

-- Push changes to the open page. trade_settings joins too: the worker changes it as well (kill switch after a daily loss,
-- a new strategy on trial), and the page should show that without a reload. Row level security still applies.
do $$
declare t text;
begin
  foreach t in array array['trade_quant', 'trade_settings'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object or undefined_object then null;
    end;
  end loop;
end $$;

commit;
