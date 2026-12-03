-- Artha Trade: single-worker lease (see worker/lib/lease.js). Safe to run more than once.
--
-- Only one worker process may run the trading loop. Two workers on the same database would both see
-- the same plans and could both send orders for them. A worker claims the lease and renews it every
-- few seconds; another worker can take it over only after it expires (the database clock decides).
-- Browsers never see or touch this table (no policies; the functions are service-role only).

create table if not exists public.trade_worker_lease (
  name        text primary key,
  holder      text,
  host        text,
  acquired_at timestamptz,
  renewed_at  timestamptz,
  expires_at  timestamptz not null default 'epoch'
);
alter table public.trade_worker_lease enable row level security;
revoke all on public.trade_worker_lease from anon, authenticated;

insert into public.trade_worker_lease (name) values ('trade-worker') on conflict (name) do nothing;

-- Claim or renew: succeeds when the lease is free/expired or already held by p_holder.
create or replace function public.claim_trade_worker_lease(p_name text, p_holder text, p_host text, p_ttl_seconds int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if p_holder is null or length(p_holder) = 0 or p_ttl_seconds is null or p_ttl_seconds < 5 or p_ttl_seconds > 600 then
    raise exception 'invalid lease request';
  end if;
  insert into public.trade_worker_lease (name) values (p_name) on conflict (name) do nothing;
  update public.trade_worker_lease
     set holder = p_holder,
         host = p_host,
         acquired_at = case when holder is distinct from p_holder or expires_at < now() then now() else acquired_at end,
         renewed_at = now(),
         expires_at = now() + make_interval(secs => p_ttl_seconds)
   where name = p_name
     and (holder = p_holder or expires_at < now());
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

create or replace function public.release_trade_worker_lease(p_name text, p_holder text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  update public.trade_worker_lease set expires_at = 'epoch', renewed_at = now()
   where name = p_name and holder = p_holder;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

revoke all on function public.claim_trade_worker_lease(text, text, text, int) from public, anon, authenticated;
revoke all on function public.release_trade_worker_lease(text, text) from public, anon, authenticated;
grant execute on function public.claim_trade_worker_lease(text, text, text, int) to service_role;
grant execute on function public.release_trade_worker_lease(text, text) to service_role;
