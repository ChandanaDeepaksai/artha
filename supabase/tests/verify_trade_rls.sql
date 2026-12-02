-- Verifies supabase/migrations/20261203_trade_least_privilege.sql.
-- Run in the Supabase SQL editor AFTER the migration. Everything happens inside one transaction that
-- is rolled back at the end, so no data is changed. It impersonates the oldest auth user as a
-- signed-in browser session ("authenticated" role) and checks that each forbidden write fails while
-- the writes the app needs still work. Expected output: a list of "ok:" notices and no ERROR.
-- If any check fails you will see an ERROR starting with "FAIL:".

begin;

select set_config('artha.test_uid', (select id::text from auth.users order by created_at limit 1), true);
do $$ begin
  if current_setting('artha.test_uid', true) is null or current_setting('artha.test_uid', true) = '' then
    raise exception 'FAIL: create at least one user (sign in to the app once) before running this check';
  end if;
end $$;

-- Rows the checks need, created as the database owner (rolled back at the end).
insert into public.trade_settings (user_id) values (current_setting('artha.test_uid')::uuid) on conflict (user_id) do nothing;
insert into public.trade_plans (id, user_id, asset, product_symbol, side, status, mode)
  values ('00000000-0000-4000-8000-00000000a771', current_setting('artha.test_uid')::uuid, 'BTC', 'BTCUSD', 'long', 'open', 'live');

select set_config('request.jwt.claims', json_build_object('sub', current_setting('artha.test_uid'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare
  uid uuid := current_setting('artha.test_uid')::uuid;
  n int;
begin
  if (select auth.uid()) is distinct from uid then raise exception 'FAIL: impersonation did not work (auth.uid() is %)', auth.uid(); end if;

  -- Reads still work.
  select count(*) into n from public.trade_plans where id = '00000000-0000-4000-8000-00000000a771';
  if n <> 1 then raise exception 'FAIL: owner cannot read own trade plan'; end if;
  raise notice 'ok: owner can read own plans';

  -- Worker-owned tables are read-only.
  begin
    update public.trade_plans set status = 'closed', orders = '{}'::jsonb where id = '00000000-0000-4000-8000-00000000a771';
    raise exception 'FAIL: browser session could update trade_plans';
  exception when insufficient_privilege then raise notice 'ok: trade_plans update denied';
  end;
  begin
    insert into public.trade_plans (user_id, asset, product_symbol, side) values (uid, 'ETH', 'ETHUSD', 'long');
    raise exception 'FAIL: browser session could insert into trade_plans';
  exception when insufficient_privilege then raise notice 'ok: trade_plans insert denied';
  end;
  begin
    delete from public.trade_plans where id = '00000000-0000-4000-8000-00000000a771';
    raise exception 'FAIL: browser session could delete trade_plans';
  exception when insufficient_privilege then raise notice 'ok: trade_plans delete denied';
  end;
  begin
    insert into public.trade_events (user_id, kind, message) values (uid, 'info', 'forged');
    raise exception 'FAIL: browser session could insert into trade_events';
  exception when insufficient_privilege then raise notice 'ok: trade_events insert denied';
  end;
  begin
    insert into public.trade_state (user_id, heartbeat_at) values (uid, now());
    raise exception 'FAIL: browser session could write trade_state (fake heartbeat)';
  exception when insufficient_privilege then raise notice 'ok: trade_state write denied';
  end;
  begin
    insert into public.trade_equity (user_id, date, equity) values (uid, current_date, 1);
    raise exception 'FAIL: browser session could write trade_equity';
  exception when insufficient_privilege then raise notice 'ok: trade_equity write denied';
  end;

  -- Commands: only new pending commands with (user_id, type, payload).
  insert into public.trade_commands (user_id, type, payload) values (uid, 'reload_settings', '{}'::jsonb);
  raise notice 'ok: owner can queue a pending command';
  begin
    insert into public.trade_commands (user_id, type, payload, status, result) values (uid, 'reload_settings', '{}'::jsonb, 'done', '{"ok":true}'::jsonb);
    raise exception 'FAIL: browser session could insert a command already marked done';
  exception when insufficient_privilege then raise notice 'ok: forged command status denied';
  end;
  begin
    update public.trade_commands set status = 'pending' where user_id = uid;
    raise exception 'FAIL: browser session could update trade_commands';
  exception when insufficient_privilege then raise notice 'ok: trade_commands update denied';
  end;
  begin
    insert into public.trade_commands (user_id, type, payload) values ('00000000-0000-4000-8000-000000000000', 'reload_settings', '{}'::jsonb);
    raise exception 'FAIL: browser session could queue a command for another user';
  exception when insufficient_privilege or foreign_key_violation then raise notice 'ok: cross-user command denied';
  end;

  -- Settings: user-editable columns only, validated values.
  update public.trade_settings set bot_enabled = false, risk = '{"risk_pct":1,"max_leverage":10,"default_leverage":5,"require_sl":true}'::jsonb where user_id = uid;
  raise notice 'ok: owner can update editable settings';
  begin
    update public.trade_settings set kill_switch = false where user_id = uid;
    raise exception 'FAIL: browser session could change kill_switch directly';
  exception when insufficient_privilege then raise notice 'ok: kill_switch is worker-owned';
  end;
  begin
    update public.trade_settings set paper_equity = 99999999 where user_id = uid;
    raise exception 'FAIL: browser session could change paper_equity directly';
  exception when insufficient_privilege then raise notice 'ok: paper_equity is worker-owned';
  end;
  begin
    update public.trade_settings set risk = '{"risk_pct":95}'::jsonb where user_id = uid;
    raise exception 'FAIL: out-of-range risk_pct was accepted';
  exception when check_violation then raise notice 'ok: out-of-range risk rejected';
  end;
  begin
    update public.trade_settings set risk = '{"max_leverage":"200x"}'::jsonb where user_id = uid;
    raise exception 'FAIL: non-numeric risk value was accepted';
  exception when check_violation then raise notice 'ok: non-numeric risk rejected';
  end;
  begin
    update public.trade_settings set risk = '{"tp_split":[80,40]}'::jsonb where user_id = uid;
    raise exception 'FAIL: targets closing more than 100%% were accepted';
  exception when check_violation then raise notice 'ok: tp_split over 100%% rejected';
  end;
  begin
    update public.trade_settings set mode = 'live', risk = '{"require_sl":false}'::jsonb where user_id = uid;
    raise exception 'FAIL: live mode without a mandatory stop loss was accepted';
  exception when check_violation then raise notice 'ok: live mode requires a stop loss';
  end;

  -- Rate limiter and credential vault are not reachable from the browser.
  begin
    perform public.rate_limit_hit('x', 60, 10);
    raise exception 'FAIL: browser session could call rate_limit_hit';
  exception when insufficient_privilege then raise notice 'ok: rate_limit_hit is service-role only';
  end;
  if to_regclass('public.trade_credentials') is not null then
    begin
      perform 1 from public.trade_credentials limit 1;
      raise exception 'FAIL: browser session could read trade_credentials';
    exception when insufficient_privilege then raise notice 'ok: trade_credentials is not readable by browsers';
    end;
  end if;
end $$;

rollback;
