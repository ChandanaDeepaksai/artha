-- ARTHA Trade: per-user exchange credentials (sealed), for the multi-user worker.
-- Run AFTER migrations/20261203_trade_least_privilege.sql. Idempotent.
--
-- Each user connects their OWN Delta Exchange API key from the Setup page. The website seals the
-- key + secret with the vault PUBLIC key (api/_lib/trade-vault.js) before storing it here; only the
-- trading worker holds the private key that can open it. Browsers cannot read this table at all
-- (RLS on, no policies, no grants): they see a masked status through trade_credential_status().
-- The worker verifies each new key from its static IP and records the result in `status`.

create table if not exists public.trade_credentials (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  env         text not null check (env in ('testnet','prod')),
  key_last4   text not null check (char_length(key_last4) <= 4),
  sealed      jsonb not null,                       -- { v, alg, kid, wk, iv, ct }; '{}' once revoked
  kid         text not null,                        -- vault key id used to seal
  status      text not null default 'pending' check (status in ('pending','verified','failed','revoked')),
  last_error  text check (last_error is null or char_length(last_error) <= 500),
  verified_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint trade_credentials_sealed_shape check (
    jsonb_typeof(sealed) = 'object' and octet_length(sealed::text) <= 8192
    and (status = 'revoked' or (sealed ? 'ct' and sealed ? 'wk' and sealed ? 'iv' and sealed ? 'kid'))
  )
);
create index if not exists trade_credentials_status_idx on public.trade_credentials (status, env);

alter table public.trade_credentials enable row level security; -- no policies on purpose
revoke all on public.trade_credentials from public, anon, authenticated;
grant select, insert, update, delete on public.trade_credentials to service_role;

-- Masked status for the signed-in user (never returns the sealed box).
create or replace function public.trade_credential_status()
returns table (env text, key_last4 text, status text, last_error text, verified_at timestamptz, updated_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.env, c.key_last4, c.status, c.last_error, c.verified_at, c.updated_at
  from public.trade_credentials c
  where c.user_id = (select auth.uid())
$$;
revoke all on function public.trade_credential_status() from public, anon;
grant execute on function public.trade_credential_status() to authenticated, service_role;
