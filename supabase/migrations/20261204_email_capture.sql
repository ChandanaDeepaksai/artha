-- Email capture (bank alert emails forwarded to a private address) — see docs/EMAIL_CAPTURE.md.
-- Safe to run more than once.
--
-- profiles.email_token : the private part of the forwarding address u-<email_token>@<EMAIL_INGEST_DOMAIN>.
--                        Created / rotated by the user in Settings → Capture sources. Unique.
-- profiles.email_status: written by /api/ingest?source=email — last email received, what happened to it, and
--                        Gmail's forwarding confirmation code (so the user can finish Gmail's set-up).

alter table public.profiles add column if not exists email_token text;
alter table public.profiles add column if not exists email_status jsonb not null default '{}'::jsonb;

create unique index if not exists profiles_email_token_key on public.profiles (email_token) where email_token is not null;

alter table public.profiles drop constraint if exists profiles_email_token_format;
alter table public.profiles add constraint profiles_email_token_format
  check (email_token is null or email_token ~ '^[a-z0-9]{16,64}$');
