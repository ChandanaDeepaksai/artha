-- ARTHA Trade tenant-integrity hardening
-- Run AFTER supabase/trade-schema.sql in Supabase SQL Editor.
-- Idempotent. Foreign keys are added NOT VALID so existing historical rows do not
-- block installation; PostgreSQL still enforces them for all new/updated rows.
-- Review and repair any historical violations before running VALIDATE CONSTRAINT.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'trade_plans_user_id_id_unique'
      and conrelid = 'public.trade_plans'::regclass
  ) then
    alter table public.trade_plans
      add constraint trade_plans_user_id_id_unique unique (user_id, id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'trade_events_user_plan_fk'
      and conrelid = 'public.trade_events'::regclass
  ) then
    alter table public.trade_events
      add constraint trade_events_user_plan_fk
      foreign key (user_id, plan_id)
      references public.trade_plans (user_id, id)
      on delete cascade not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'trade_tweets_user_plan_fk'
      and conrelid = 'public.trade_tweets'::regclass
  ) then
    alter table public.trade_tweets
      add constraint trade_tweets_user_plan_fk
      foreign key (user_id, plan_id)
      references public.trade_plans (user_id, id)
      on delete set null (plan_id) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'trade_commands_allowed_type_check'
      and conrelid = 'public.trade_commands'::regclass
  ) then
    alter table public.trade_commands
      add constraint trade_commands_allowed_type_check check (
        type in (
          'reload_settings','place_order','approve_plan','reject_plan',
          'apply_update','dismiss_update','cancel_plan','close_plan',
          'move_sl','set_tps','kill_switch','analyze_text','reset_paper',
          'test_connections','simulate_post','hedge_quote','add_hedge','close_hedge'
        )
      ) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'trade_commands_payload_object_check'
      and conrelid = 'public.trade_commands'::regclass
  ) then
    alter table public.trade_commands
      add constraint trade_commands_payload_object_check check (
        jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 16384
      ) not valid;
  end if;
end $$;

create index if not exists trade_commands_user_pending_idx
  on public.trade_commands (user_id, created_at)
  where status = 'pending';

create index if not exists trade_events_user_plan_idx
  on public.trade_events (user_id, plan_id)
  where plan_id is not null;

create index if not exists trade_tweets_user_plan_idx
  on public.trade_tweets (user_id, plan_id)
  where plan_id is not null;

-- After inspecting/repairing historical violations, validate each constraint:
-- alter table public.trade_events validate constraint trade_events_user_plan_fk;
-- alter table public.trade_tweets validate constraint trade_tweets_user_plan_fk;
-- alter table public.trade_commands validate constraint trade_commands_allowed_type_check;
-- alter table public.trade_commands validate constraint trade_commands_payload_object_check;
