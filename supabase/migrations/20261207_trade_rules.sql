-- ARTHA Trade: your personal trading rules (settings → "My trading rules").
-- Run AFTER migrations/20261203_trade_least_privilege.sql in the Supabase SQL editor. Idempotent: safe to run
-- more than once (and safe to re-run after re-running the least-privilege migration, which resets grants).
--
-- trade_settings.rules (jsonb) holds { items: [{ id, type, on, params, text? }], autopilot, autopilot_checklist,
-- mistakes }. The browser edits it (column grant below); the worker reads it and enforces the auto-checked rules
-- on every manual order, approval and autopilot trade (public/trade/js/core/rules.js). Without this migration the
-- app still works: rules simply can't be saved and none are enforced.

begin;

alter table public.trade_settings add column if not exists rules jsonb not null default '{}'::jsonb;

-- The browser may write this one extra column of its own settings row (grants are additive).
grant insert (rules) on public.trade_settings to authenticated;
grant update (rules) on public.trade_settings to authenticated;

create or replace function public.trade_settings_rules_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  r jsonb := coalesce(new.rules, '{}'::jsonb);
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'UPDATE' and new.rules is not distinct from old.rules then return new; end if;
  if jsonb_typeof(r) <> 'object' then
    raise exception 'trading rules must be an object' using errcode = '23514';
  end if;
  if octet_length(r::text) > 16384 then
    raise exception 'trading rules are too large (16 KB maximum)' using errcode = '23514';
  end if;
  if r ? 'items' and (jsonb_typeof(r -> 'items') <> 'array' or jsonb_array_length(r -> 'items') > 30) then
    raise exception 'trading rules must be a list of at most 30 rules' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists trade_settings_rules_guard on public.trade_settings;
create trigger trade_settings_rules_guard before insert or update on public.trade_settings
  for each row execute function public.trade_settings_rules_guard();

commit;
