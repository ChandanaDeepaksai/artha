-- =============================================================================
-- Artha Health — Supabase schema (run AFTER supabase/schema.sql, in the same project)
-- Supabase → SQL Editor → New query → paste → Run. Idempotent (safe to run again).
--
-- Per-user tables — the Health app (public/health/) reads and writes them directly with the signed-in user's session;
-- owner row level security everywhere (user_id = auth.uid(), filled in by the database):
--   health_profile    one row per user: the profile JSON (goals, diet, split, reminders, telegram opt-in, timezone …)
--   health_body       weight + body measurements, one row per day per source (manual re-entry replaces)
--   health_food_logs  food diary rows with calories and macros
--   health_workouts   training sessions (exercises / sets as JSON); ext_id de-duplicates imported sessions
--   health_meds       medicines and their schedule (times 'HH:MM', days 0 = Sunday … 6 = Saturday)
--   health_med_logs   doses taken / skipped, one row per medicine, day and scheduled time
--   health_daily      daily totals from the phone / watch: steps, sleep, heart rate, water …
--   health_plans      the day's meal plan JSON
-- Server only (no policies, so browsers can never read it; the service role bypasses RLS):
--   health_reminders_sent  Telegram dose reminders already sent (de-duplication for GET /api/health?cron=reminders)
-- /api/health uses the service-role key only for phone / Apple Shortcuts capture (POST ?token=<profiles.ingest_token>)
-- and for the opt-in Telegram briefing and reminders; everything else stays between the browser and these tables.
-- =============================================================================

-- ---------------------------------------------------------------- tables
create table if not exists public.health_profile (
  user_id     uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data        jsonb not null default '{}'::jsonb,       -- profile JSON (see the Health contract)
  updated_at  timestamptz not null default now()
);

create table if not exists public.health_body (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  kg          numeric check (kg is null or kg between 20 and 400),
  body_fat    numeric check (body_fat is null or body_fat between 0 and 100),   -- %
  waist_cm    numeric,
  chest_cm    numeric,
  hips_cm     numeric,
  arm_cm      numeric,
  thigh_cm    numeric,
  neck_cm     numeric,
  source      text not null default 'manual',           -- manual | apple | health_connect | …
  note        text,
  created_at  timestamptz not null default now(),
  constraint health_body_user_date_source_key unique (user_id, date, source)
);
create index if not exists health_body_user_date_idx on public.health_body (user_id, date desc);

create table if not exists public.health_food_logs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  meal        text not null default 'snack' check (meal in ('breakfast','lunch','dinner','snack')),
  name        text not null,
  food_id     text,                                     -- ingredient / recipe id from the food database
  qty         numeric,
  unit        text,
  grams       numeric,
  kcal        numeric default 0,
  protein     numeric default 0,
  carbs       numeric default 0,
  fat         numeric default 0,
  fiber       numeric default 0,
  source      text default 'manual',                    -- db | plan | ai | barcode | manual
  created_at  timestamptz not null default now()
);
create index if not exists health_food_logs_user_date_idx on public.health_food_logs (user_id, date);

create table if not exists public.health_workouts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date          date not null,
  title         text,
  started_at    timestamptz,
  duration_min  numeric,
  exercises     jsonb not null default '[]'::jsonb,     -- [{ exerciseId|null, name, sets: [{ reps, kg, seconds, rpe, warmup }], notes }]
  notes         text,
  kcal          numeric,
  source        text not null default 'manual',
  ext_id        text,                                   -- id of an imported session (Health Connect …); NULL for manual ones
  created_at    timestamptz not null default now(),
  constraint health_workouts_user_ext_key unique (user_id, ext_id)
);
create index if not exists health_workouts_user_date_idx on public.health_workouts (user_id, date desc);

create table if not exists public.health_meds (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null,
  dose        text,                                     -- '500 mg', '1 tablet' …
  form        text,                                     -- tablet | capsule | syrup | injection | drops | …
  times       text[] default '{}',                      -- ['08:00', '21:00'] (24 h, the profile's timezone)
  days        int[] default '{0,1,2,3,4,5,6}',          -- 0 = Sunday … 6 = Saturday
  with_food   text check (with_food is null or with_food in ('empty','before','with','after','any')),  -- NULL = any time
  start_date  date,
  end_date    date,
  stock       numeric,                                  -- units left (NULL = not tracked)
  per_dose    numeric default 1,
  refill_at   numeric default 5,
  active      boolean not null default true,
  notes       text,
  created_at  timestamptz not null default now(),
  constraint health_meds_id_user_key unique (id, user_id)  -- lets dose logs prove the medicine is the same user's
);
create index if not exists health_meds_user_idx on public.health_meds (user_id);

create table if not exists public.health_med_logs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  med_id      uuid not null,
  date        date not null,
  time        text not null,                            -- the scheduled time ('HH:MM') this log answers
  status      text not null check (status in ('taken','skipped')),
  taken_at    timestamptz,
  source      text,                                     -- app | reminder | android | apple | …
  created_at  timestamptz not null default now(),
  constraint health_med_logs_user_med_date_time_key unique (user_id, med_id, date, time),
  constraint health_med_logs_med_fkey foreign key (med_id, user_id) references public.health_meds (id, user_id) on delete cascade
);
create index if not exists health_med_logs_user_date_idx on public.health_med_logs (user_id, date);

create table if not exists public.health_daily (
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date         date not null,
  steps        numeric,
  distance_km  numeric,
  active_kcal  numeric,
  total_kcal   numeric,
  sleep_min    numeric,
  sleep_start  timestamptz,
  sleep_end    timestamptz,
  resting_hr   numeric,
  avg_hr       numeric,
  water_ml     numeric,
  source       text,                                    -- who wrote last: app | apple | health_connect | …
  updated_at   timestamptz not null default now(),
  primary key (user_id, date)
);

create table if not exists public.health_plans (
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  plan        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  primary key (user_id, date)
);

-- Telegram dose reminders already sent — written and read by the server only.
create table if not exists public.health_reminders_sent (
  user_id   uuid not null references auth.users(id) on delete cascade,
  med_id    uuid not null,
  date      date not null,
  time      text not null,
  sent_at   timestamptz not null default now(),
  primary key (user_id, med_id, date, time),
  constraint health_reminders_sent_med_fkey foreign key (med_id, user_id) references public.health_meds (id, user_id) on delete cascade
);
create index if not exists health_reminders_sent_at_idx on public.health_reminders_sent (sent_at);

-- ---------------------------------------------------------------- updated_at bookkeeping
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists health_profile_updated_at on public.health_profile;
create trigger health_profile_updated_at before update on public.health_profile for each row execute function public.set_updated_at();
drop trigger if exists health_daily_updated_at on public.health_daily;
create trigger health_daily_updated_at before update on public.health_daily for each row execute function public.set_updated_at();
drop trigger if exists health_plans_updated_at on public.health_plans;
create trigger health_plans_updated_at before update on public.health_plans for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- row level security
alter table public.health_profile        enable row level security;
alter table public.health_body           enable row level security;
alter table public.health_food_logs      enable row level security;
alter table public.health_workouts       enable row level security;
alter table public.health_meds           enable row level security;
alter table public.health_med_logs       enable row level security;
alter table public.health_daily          enable row level security;
alter table public.health_plans          enable row level security;
alter table public.health_reminders_sent enable row level security;

-- Owner-only rows (user_id = auth.uid()). health_reminders_sent intentionally has NO policies (service role only).
do $$
declare t text;
begin
  foreach t in array array['health_profile','health_body','health_food_logs','health_workouts','health_meds',
                           'health_med_logs','health_daily','health_plans'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

grant usage on schema public to authenticated, service_role;
revoke all on public.health_profile, public.health_body, public.health_food_logs, public.health_workouts, public.health_meds,
  public.health_med_logs, public.health_daily, public.health_plans, public.health_reminders_sent from anon;
revoke all on public.health_reminders_sent from authenticated;
grant select, insert, update, delete on public.health_profile, public.health_body, public.health_food_logs, public.health_workouts,
  public.health_meds, public.health_med_logs, public.health_daily, public.health_plans to authenticated;
grant select, insert, update, delete on public.health_profile, public.health_body, public.health_food_logs, public.health_workouts,
  public.health_meds, public.health_med_logs, public.health_daily, public.health_plans, public.health_reminders_sent to service_role;

-- ---------------------------------------------------------------- realtime
-- Doses ticked on the phone, Apple Health / Health Connect totals and weigh-ins reach an open app instantly
-- (Supabase Realtime respects row level security).
do $$
begin
  begin alter publication supabase_realtime add table public.health_med_logs; exception when duplicate_object or undefined_object then null; end;
  begin alter publication supabase_realtime add table public.health_daily;    exception when duplicate_object or undefined_object then null; end;
  begin alter publication supabase_realtime add table public.health_body;     exception when duplicate_object or undefined_object then null; end;
end $$;

-- Done. Optional server features (Vercel → Settings → Environment Variables):
--   LLM_API_KEY                 meal photos, pantry recipe ideas and workout text reading
--   CRON_SECRET                 the 07:00 IST Telegram briefing (GET /api/health?cron=1, Vercel Cron) and medicine
--                               reminders (GET /api/health?cron=reminders from any scheduler every 5–10 minutes)
--   TELEGRAM_BOT_TOKEN          Telegram messages to profiles.telegram_chat_id for users who switch Telegram on
--   SUPABASE_SERVICE_ROLE_KEY   phone / Apple Shortcuts capture and the Telegram jobs
