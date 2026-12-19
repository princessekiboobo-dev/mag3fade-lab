-- Mag3Lab database functions and triggers.

-- ---------------------------------------------------------------------------
-- New auth user bootstrap: profile, Mag3Fade strategy, default alert rules.
-- Mag3Fade is created WITHOUT a magic number. The owner must map it explicitly.
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;

  insert into public.strategies (owner_id, name, slug, description)
  values (new.id, 'Mag3Fade', 'mag3fade', 'Initial Mag3Lab strategy. Map at least one MT5 magic number before live trades can be assigned to it.')
  on conflict (owner_id, slug) do nothing;

  insert into public.alert_rules (owner_id, rule_type, enabled, threshold, params) values
    (new.id, 'drawdown_pct', true, 5, '{}'::jsonb),
    (new.id, 'consecutive_losses', true, 5, '{}'::jsonb),
    (new.id, 'collector_offline_seconds', true, 60, '{}'::jsonb),
    (new.id, 'stale_data_seconds', true, 30, '{}'::jsonb),
    (new.id, 'new_trade', true, null, '{}'::jsonb),
    (new.id, 'trade_closed', true, null, '{}'::jsonb)
  on conflict (owner_id, rule_type) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Strategy version must belong to the same strategy and owner.
-- ---------------------------------------------------------------------------

create or replace function public.validate_version_reference()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.strategy_version_id is not null then
    if not exists (
      select 1 from public.strategy_versions v
      where v.id = new.strategy_version_id
        and v.strategy_id = new.strategy_id
        and v.owner_id = new.owner_id
    ) then
      raise exception 'strategy_version does not belong to the selected strategy and owner'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists strategy_assignments_validate_version on public.strategy_assignments;
create trigger strategy_assignments_validate_version
  before insert or update of strategy_id, strategy_version_id, owner_id on public.strategy_assignments
  for each row execute function public.validate_version_reference();

drop trigger if exists backtests_validate_version on public.backtests;
create trigger backtests_validate_version
  before insert or update of strategy_id, strategy_version_id, owner_id on public.backtests
  for each row execute function public.validate_version_reference();

-- ---------------------------------------------------------------------------
-- Atomic one-time pairing exchange.
-- Called only by the collector-pair Edge Function using the service role.
-- The plaintext pairing code and collector token are never stored.
-- ---------------------------------------------------------------------------

create or replace function public.exchange_pairing_code(
  p_code_hash text,
  p_name text,
  p_hostname text,
  p_platform text,
  p_version text,
  p_token_hash text,
  p_token_prefix text,
  p_metadata jsonb default '{}'::jsonb
)
returns table (collector_id uuid, owner_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code public.collector_pairing_codes%rowtype;
  v_collector_id uuid;
begin
  select * into v_code
  from public.collector_pairing_codes c
  where c.code_hash = p_code_hash
  for update;

  if not found
     or v_code.used_at is not null
     or v_code.revoked_at is not null
     or v_code.expires_at <= now() then
    raise exception 'invalid_or_expired_code' using errcode = 'P0001';
  end if;

  insert into public.collectors (
    owner_id, name, hostname, platform, version, token_hash, token_prefix, status, metadata
  ) values (
    v_code.owner_id,
    left(coalesce(nullif(p_name, ''), 'Mag3Lab Collector'), 100),
    left(p_hostname, 200),
    left(p_platform, 80),
    left(p_version, 40),
    p_token_hash,
    p_token_prefix,
    'offline',
    coalesce(p_metadata, '{}'::jsonb)
  )
  returning id into v_collector_id;

  update public.collector_pairing_codes
  set used_at = now(), used_by_collector_id = v_collector_id
  where id = v_code.id;

  return query select v_collector_id, v_code.owner_id;
end;
$$;

revoke all on function public.exchange_pairing_code(text, text, text, text, text, text, text, jsonb) from public;
revoke all on function public.exchange_pairing_code(text, text, text, text, text, text, text, jsonb) from anon;
revoke all on function public.exchange_pairing_code(text, text, text, text, text, text, text, jsonb) from authenticated;
grant execute on function public.exchange_pairing_code(text, text, text, text, text, text, text, jsonb) to service_role;

revoke all on function public.handle_new_user() from public;
revoke all on function public.validate_version_reference() from public;
