-- =============================================================================
-- Artha Jobs — Supabase schema (run AFTER supabase/schema.sql, in the same project)
-- Supabase → SQL Editor → New query → paste → Run. Idempotent (safe to run again).
--
-- Per-user tables — the Jobs app (public/jobs/) reads and writes them with the signed-in user's session; owner row level
-- security everywhere (user_id = auth.uid(), filled in by the database):
--   job_settings      one row per user: profile, answers and auto-apply rules (data), the SHA-256 of the Gmail script's key
--                     (connector_hash — the key itself is never stored) and the script's last sync (connector)
--   job_resumes       your résumés: label, facts read from them, file details
--   job_resume_files  the files themselves (base64), kept apart so lists stay small
--   job_posts         jobs found in LinkedIn emails / notifications, shared posts and company career pages
--   job_applications  applications and follow-ups: what was sent, when, to whom, and where each one stands
--   job_notices       LinkedIn notifications (messages, application updates, network news)
--   job_contacts      people you know, imported from your own LinkedIn data export
-- Server only (no policies, so browsers can never read it; the service role bypasses RLS):
--   job_boards        which public careers API a company uses (cache, no personal data)
-- /api/jobs uses the service-role key for the Gmail script, phone notifications and the daily check.
-- =============================================================================

-- ---------------------------------------------------------------- tables
create table if not exists public.job_settings (
  user_id         uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data            jsonb not null default '{}'::jsonb,
  connector_hash  text check (connector_hash is null or connector_hash ~ '^[0-9a-f]{64}$'),
  connector       jsonb not null default '{}'::jsonb,
  updated_at      timestamptz not null default now(),
  constraint job_settings_data_size check (pg_column_size(data) <= 262144)
);
create unique index if not exists job_settings_connector_key on public.job_settings (connector_hash) where connector_hash is not null;

create table if not exists public.job_resumes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label       text not null default 'Résumé' check (char_length(label) between 1 and 80),
  file_name   text,
  mime        text,
  size        integer,
  file_info   jsonb not null default '{}'::jsonb,        -- { pages, columns, unreadable, images }
  parsed      jsonb not null default '{}'::jsonb,        -- facts read from the résumé
  active      boolean not null default true,             -- may be used for applications
  parent_id   uuid references public.job_resumes(id) on delete set null,
  for_job     uuid,                                      -- a version tailored for one job
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists job_resumes_user_idx on public.job_resumes (user_id, created_at desc);

create table if not exists public.job_resume_files (
  resume_id   uuid primary key references public.job_resumes(id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data        text not null check (char_length(data) <= 4300000)   -- base64, about 3 MB
);
create index if not exists job_resume_files_user_idx on public.job_resume_files (user_id);

create table if not exists public.job_notices (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key          text not null,
  kind         text not null default 'other' check (kind in ('message', 'job_alert', 'application', 'network', 'post', 'profile', 'other')),
  title        text not null default '',
  body         text not null default '',
  person       text not null default '',
  role         text not null default '',
  recruiter    boolean not null default false,
  important    boolean not null default false,
  handled      boolean not null default false,
  url          text not null default '',
  jobs         integer not null default 0,
  application  jsonb,
  channel      text not null default 'email' check (channel in ('email', 'phone')),
  at           timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  constraint job_notices_user_key unique (user_id, key)
);
create index if not exists job_notices_user_at_idx on public.job_notices (user_id, at desc);

create table if not exists public.job_posts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key           text not null,                           -- the same job from two places has the same key
  source        text not null default 'manual' check (source in ('linkedin', 'phone', 'post', 'search', 'share', 'site', 'manual', 'import')),
  title         text not null default '',
  company       text not null default '',
  linkedin_id   text,
  url           text not null default '',
  method        text not null default 'unknown' check (method in ('email', 'site', 'form', 'linkedin', 'dm', 'unknown')),
  apply_to      text not null default '',
  apply_url     text not null default '',
  description   text not null default '' check (char_length(description) <= 40000),
  facts         jsonb not null default '{}'::jsonb,      -- skills, years, pay, places, warnings … read from the post
  status        text not null default 'new' check (status in ('new', 'saved', 'skipped', 'applied', 'closed')),
  score         integer,
  resume_id     uuid references public.job_resumes(id) on delete set null,
  decision      jsonb,                                   -- what auto-apply decided, and why
  needs_review  boolean not null default false,
  note          text not null default '',
  posted_at     timestamptz,
  found_at      timestamptz not null default now(),
  enriched_at   timestamptz,                             -- when the company's careers page was checked
  updated_at    timestamptz not null default now(),
  constraint job_posts_user_key unique (user_id, key)
);
create index if not exists job_posts_user_found_idx on public.job_posts (user_id, found_at desc);
create index if not exists job_posts_user_linkedin_idx on public.job_posts (user_id, linkedin_id) where linkedin_id is not null;
create index if not exists job_posts_enrich_idx on public.job_posts (user_id, found_at) where enriched_at is null and status = 'new';

create table if not exists public.job_applications (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind            text not null default 'apply' check (kind in ('apply', 'follow')),
  parent_id       uuid references public.job_applications(id) on delete cascade,   -- a follow-up's application
  job_id          uuid references public.job_posts(id) on delete set null,
  resume_id       uuid references public.job_resumes(id) on delete set null,
  title           text not null default '',
  company         text not null default '',
  method          text not null default 'other' check (method in ('email', 'site', 'form', 'linkedin', 'other')),
  auto            boolean not null default false,        -- queued by the auto-apply rules (not by you)
  status          text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled', 'done')),
  stage           text not null default 'applied' check (stage in ('applied', 'replied', 'interview', 'offer', 'rejected')),
  to_email        text check (to_email is null or to_email ~* '^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,24}$'),
  subject         text not null default '' check (char_length(subject) <= 300),
  body            text not null default '' check (char_length(body) <= 12000),
  send_after      timestamptz,
  claimed_at      timestamptz,
  sent_at         timestamptz,
  message_id      text,
  thread_id       text,
  checked_at      timestamptz,
  followed_up_at  timestamptz,
  interview_at    timestamptz,
  last_reply      jsonb,
  events          jsonb not null default '[]'::jsonb,
  error           text,
  note            text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint job_applications_email_target check (method <> 'email' or status = 'cancelled' or to_email is not null)
);
create index if not exists job_applications_user_idx on public.job_applications (user_id, created_at desc);
create index if not exists job_applications_outbox_idx on public.job_applications (user_id, send_after) where status in ('queued', 'sending');
-- One live application per job: a double click, or the script and the page acting together, can't apply twice.
create unique index if not exists job_applications_one_per_job on public.job_applications (user_id, job_id)
  where job_id is not null and kind = 'apply' and status in ('queued', 'sending', 'sent', 'done');

create table if not exists public.job_contacts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name          text not null,
  company       text not null default '',
  company_key   text not null default '',
  position      text not null default '',
  url           text not null default '',
  connected_on  date,
  constraint job_contacts_user_person unique (user_id, name, company_key)
);
create index if not exists job_contacts_company_idx on public.job_contacts (user_id, company_key);

create table if not exists public.job_boards (
  company_key  text primary key,
  ats          text,                                     -- null: none of the supported careers APIs has this company
  token        text,
  name         text,
  checked_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- row level security
do $$
declare t text;
begin
  foreach t in array array['job_settings', 'job_resumes', 'job_resume_files', 'job_notices', 'job_posts', 'job_applications', 'job_contacts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner', t);
    execute format('create policy %I on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t || '_owner', t);
  end loop;
end $$;
alter table public.job_boards enable row level security;   -- no policies: server only
revoke all on public.job_boards from anon, authenticated;

-- An email that has left can't be edited into something else from the browser, and only the server reports sync status.
create or replace function public.job_applications_guard()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if current_user in ('anon', 'authenticated') then
    if old.status in ('sending', 'sent') and (new.to_email is distinct from old.to_email or new.subject is distinct from old.subject or new.body is distinct from old.body or new.sent_at is distinct from old.sent_at) then
      raise exception 'This email has already been sent';
    end if;
    if new.status in ('sending', 'sent') and new.status is distinct from old.status then
      raise exception 'Only the Gmail connection can mark an email as sent';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_job_applications_guard on public.job_applications;
create trigger trg_job_applications_guard before update on public.job_applications for each row execute function public.job_applications_guard();

create or replace function public.job_settings_guard()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and current_user in ('anon', 'authenticated') and new.connector_hash is not distinct from old.connector_hash then
    new.connector := old.connector;
  elsif current_user in ('anon', 'authenticated') then
    new.connector := '{}'::jsonb;   -- a new key starts with a clean status
  end if;
  return new;
end $$;
drop trigger if exists trg_job_settings_guard on public.job_settings;
create trigger trg_job_settings_guard before insert or update on public.job_settings for each row execute function public.job_settings_guard();

create or replace function public.job_touch()
returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_job_posts_touch on public.job_posts;
create trigger trg_job_posts_touch before update on public.job_posts for each row execute function public.job_touch();
drop trigger if exists trg_job_resumes_touch on public.job_resumes;
create trigger trg_job_resumes_touch before update on public.job_resumes for each row execute function public.job_touch();

-- ---------------------------------------------------------------- live updates
do $$
declare t text;
begin
  foreach t in array array['job_settings', 'job_posts', 'job_applications', 'job_notices'] loop
    begin
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    exception when others then null;   -- live updates are optional
    end;
  end loop;
end $$;
