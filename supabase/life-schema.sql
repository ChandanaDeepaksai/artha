-- =============================================================================
-- Artha Life Suite schema (Split, Tax, Vault, Focus, Travel, Home)
-- Safe to run multiple times in Supabase -> SQL Editor (after schema.sql).
-- Row Level Security: only the signed-in owner can read or write their own rows.
-- =============================================================================

create table if not exists public.life_modules (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  module     text not null check (module in ('split', 'tax', 'vault', 'focus', 'travel', 'home')),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, module)
);

alter table public.life_modules enable row level security;

drop policy if exists "life_modules_owner" on public.life_modules;
create policy "life_modules_owner" on public.life_modules
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.life_modules_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_life_modules_touch on public.life_modules;
create trigger trg_life_modules_touch
  before update on public.life_modules
  for each row execute function public.life_modules_touch();

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'life_modules'
  ) then
    alter publication supabase_realtime add table public.life_modules;
  end if;
exception when others then
  null;
end $$;
