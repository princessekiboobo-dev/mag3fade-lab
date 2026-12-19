-- Mag3Lab core schema
-- All timestamps are stored in UTC (timestamptz). Raw MT5 records are retained
-- in *_raw jsonb columns and are never overwritten by derived calculations.

create extension if not exists pgcrypto;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Identity and collectors
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.collectors (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  hostname text,
  platform text,
  version text,
  token_hash text not null unique check (char_length(token_hash) = 64),
  token_prefix text not null,
  status text not null default 'offline'
    check (status in ('offline', 'connected', 'delayed', 'syncing', 'error')),
  last_seen_at timestamptz,
  last_latency_ms integer check (last_latency_ms is null or last_latency_ms >= 0),
  last_error text,
  paired_at timestamptz not null default now(),
  revoked_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  collector_id uuid references public.collectors(id) on delete set null,
  login bigint not null check (login > 0),
  broker_server text not null default '',
  broker_name text,
  currency text not null default 'USD',
  leverage integer check (leverage is null or leverage > 0),
  is_active boolean not null default true,
  last_snapshot_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, login, broker_server),
  unique (id, owner_id)
);

create table public.collector_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null unique check (char_length(code_hash) = 64),
  code_prefix text not null,
  label text,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by_collector_id uuid references public.collectors(id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Strategies and versioning
-- ---------------------------------------------------------------------------

create table public.strategies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  slug text not null check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  description text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, slug),
  unique (id, owner_id)
);

create table public.strategy_versions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  strategy_id uuid not null,
  version text not null check (char_length(version) between 1 and 80),
  notes text,
  parameters jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (strategy_id, version),
  foreign key (strategy_id, owner_id) references public.strategies(id, owner_id) on delete cascade
);

create table public.strategy_assignments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  strategy_id uuid not null,
  strategy_version_id uuid references public.strategy_versions(id) on delete set null,
  account_id uuid,
  magic_number bigint,
  symbol text,
  comment_pattern text,
  priority integer not null default 0 check (priority >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (magic_number is not null or (comment_pattern is not null and char_length(comment_pattern) >= 3)),
  foreign key (strategy_id, owner_id) references public.strategies(id, owner_id) on delete cascade,
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Raw MT5 records
-- ---------------------------------------------------------------------------

create table public.account_snapshots (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  collector_id uuid references public.collectors(id) on delete set null,
  captured_at timestamptz not null,
  received_at timestamptz not null default now(),
  balance numeric(24, 6) not null,
  equity numeric(24, 6) not null,
  profit numeric(24, 6) not null default 0,
  credit numeric(24, 6) not null default 0,
  margin numeric(24, 6),
  margin_free numeric(24, 6),
  margin_level numeric(24, 6),
  leverage integer,
  currency text,
  raw jsonb not null default '{}'::jsonb,
  unique (account_id, captured_at),
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

create table public.positions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  collector_id uuid references public.collectors(id) on delete set null,
  ticket bigint not null check (ticket > 0),
  symbol text not null,
  position_type text not null default 'unknown' check (position_type in ('buy', 'sell', 'unknown')),
  volume numeric(24, 8) not null check (volume >= 0),
  price_open numeric(24, 8) not null default 0,
  price_current numeric(24, 8) not null default 0,
  sl numeric(24, 8),
  tp numeric(24, 8),
  profit numeric(24, 6) not null default 0,
  swap numeric(24, 6) not null default 0,
  commission numeric(24, 6) not null default 0,
  magic bigint not null default 0,
  comment text,
  opened_at timestamptz not null,
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  is_open boolean not null default true,
  raw jsonb not null default '{}'::jsonb,
  unique (account_id, ticket),
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  ticket bigint not null check (ticket > 0),
  position_id bigint,
  symbol text not null,
  order_type text not null,
  volume_initial numeric(24, 8) not null default 0,
  volume_current numeric(24, 8) not null default 0,
  price_open numeric(24, 8) not null default 0,
  sl numeric(24, 8),
  tp numeric(24, 8),
  state text not null default 'unknown',
  magic bigint not null default 0,
  comment text,
  setup_at timestamptz not null,
  updated_at timestamptz not null default now(),
  raw jsonb not null default '{}'::jsonb,
  unique (account_id, ticket),
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

create table public.deals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  ticket bigint not null check (ticket > 0),
  order_ticket bigint,
  position_id bigint not null default 0,
  symbol text,
  deal_type text not null,
  entry_type text not null default 'unknown'
    check (entry_type in ('in', 'out', 'inout', 'out_by', 'unknown')),
  volume numeric(24, 8) not null default 0 check (volume >= 0),
  price numeric(24, 8) not null default 0,
  profit numeric(24, 6) not null default 0,
  commission numeric(24, 6) not null default 0,
  swap numeric(24, 6) not null default 0,
  fee numeric(24, 6) not null default 0,
  magic bigint not null default 0,
  comment text,
  executed_at timestamptz not null,
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (account_id, ticket),
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

create table public.market_observations (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  collector_id uuid references public.collectors(id) on delete set null,
  symbol text not null,
  bid numeric(24, 8),
  ask numeric(24, 8),
  last numeric(24, 8),
  spread numeric(24, 8),
  observed_at timestamptz not null,
  raw jsonb not null default '{}'::jsonb,
  unique (account_id, symbol, observed_at),
  foreign key (account_id, owner_id) references public.accounts(id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Alerts and settings
-- ---------------------------------------------------------------------------

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete cascade,
  collector_id uuid references public.collectors(id) on delete set null,
  alert_type text not null,
  severity text not null default 'warning' check (severity in ('info', 'warning', 'error', 'critical')),
  title text not null,
  message text not null default '',
  data jsonb not null default '{}'::jsonb,
  status text not null default 'unread' check (status in ('unread', 'read', 'resolved')),
  dedupe_key text not null,
  triggered_at timestamptz not null default now(),
  read_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index alerts_open_dedupe_idx
  on public.alerts (owner_id, (coalesce(account_id, '00000000-0000-0000-0000-000000000000'::uuid)), dedupe_key)
  where resolved_at is null;

create table public.alert_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  rule_type text not null check (rule_type in (
    'drawdown_pct', 'consecutive_losses', 'collector_offline_seconds',
    'stale_data_seconds', 'new_trade', 'trade_closed'
  )),
  enabled boolean not null default true,
  threshold numeric,
  params jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, rule_type)
);

-- ---------------------------------------------------------------------------
-- Backtests
-- ---------------------------------------------------------------------------

create table public.backtests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  strategy_id uuid not null,
  strategy_version_id uuid references public.strategy_versions(id) on delete set null,
  name text not null check (char_length(name) between 1 and 150),
  source_format text not null check (source_format in ('mt5_html', 'csv_trades', 'csv_deals')),
  source_filename text,
  file_path text,
  file_sha256 text,
  symbol text,
  timeframe text,
  period_start timestamptz,
  period_end timestamptz,
  initial_deposit numeric(24, 6),
  currency text,
  net_profit numeric(24, 6),
  gross_profit numeric(24, 6),
  gross_loss numeric(24, 6),
  profit_factor numeric(20, 6),
  expected_payoff numeric(24, 6),
  win_rate numeric(12, 6),
  max_drawdown_abs numeric(24, 6),
  max_drawdown_pct numeric(12, 6),
  recovery_factor numeric(20, 6),
  sharpe_ratio numeric(20, 6),
  total_trades integer,
  metrics jsonb not null default '{}'::jsonb,
  equity_curve jsonb not null default '[]'::jsonb,
  imported_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (strategy_id, owner_id) references public.strategies(id, owner_id) on delete cascade
);

create table public.backtest_trades (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  backtest_id uuid not null,
  trade_index integer not null,
  ticket bigint,
  symbol text,
  side text,
  volume numeric(24, 8),
  open_time timestamptz,
  close_time timestamptz,
  open_price numeric(24, 8),
  close_price numeric(24, 8),
  profit numeric(24, 6) not null default 0,
  commission numeric(24, 6) not null default 0,
  swap numeric(24, 6) not null default 0,
  net_profit numeric(24, 6) not null default 0,
  raw jsonb not null default '{}'::jsonb,
  unique (backtest_id, trade_index),
  foreign key (backtest_id, owner_id) references public.backtests(id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Collector events and indexes
-- ---------------------------------------------------------------------------

create table public.collector_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  collector_id uuid not null references public.collectors(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete set null,
  event_id uuid not null,
  event_type text not null check (char_length(event_type) between 1 and 64),
  severity text not null default 'info' check (severity in ('info', 'warning', 'error', 'critical')),
  message text not null default '',
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (collector_id, event_id)
);

create index collectors_owner_idx on public.collectors (owner_id);
create index collectors_last_seen_idx on public.collectors (last_seen_at desc);
create index pairing_codes_owner_expires_idx on public.collector_pairing_codes (owner_id, expires_at desc);
create index accounts_owner_idx on public.accounts (owner_id);
create index strategy_assignments_strategy_idx on public.strategy_assignments (owner_id, strategy_id);
create index strategy_assignments_account_idx on public.strategy_assignments (account_id) where is_active;
create index strategy_assignments_magic_idx on public.strategy_assignments (magic_number) where is_active and magic_number is not null;
create index strategy_versions_strategy_idx on public.strategy_versions (strategy_id);
create index account_snapshots_account_time_idx on public.account_snapshots (account_id, captured_at desc);
create index account_snapshots_owner_time_idx on public.account_snapshots (owner_id, captured_at desc);
create index positions_account_open_idx on public.positions (account_id, is_open);
create index positions_account_symbol_idx on public.positions (account_id, symbol, is_open);
create index positions_account_magic_idx on public.positions (account_id, magic);
create index positions_owner_opened_idx on public.positions (owner_id, opened_at desc);
create index orders_account_setup_idx on public.orders (account_id, setup_at desc);
create index deals_account_time_idx on public.deals (account_id, executed_at desc);
create index deals_account_position_idx on public.deals (account_id, position_id);
create index deals_account_magic_idx on public.deals (account_id, magic);
create index deals_owner_time_idx on public.deals (owner_id, executed_at desc);
create index market_observations_account_symbol_time_idx on public.market_observations (account_id, symbol, observed_at desc);
create index alerts_owner_status_idx on public.alerts (owner_id, status, triggered_at desc);
create index alerts_account_time_idx on public.alerts (account_id, triggered_at desc);
create index backtests_owner_strategy_idx on public.backtests (owner_id, strategy_id, imported_at desc);
create index backtests_version_idx on public.backtests (strategy_version_id);
create index backtest_trades_backtest_idx on public.backtest_trades (backtest_id, trade_index);
create index collector_events_collector_time_idx on public.collector_events (collector_id, occurred_at desc);
create index collector_events_owner_time_idx on public.collector_events (owner_id, occurred_at desc);
create index collector_events_account_time_idx on public.collector_events (account_id, occurred_at desc);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger collectors_touch before update on public.collectors
  for each row execute function public.touch_updated_at();
create trigger accounts_touch before update on public.accounts
  for each row execute function public.touch_updated_at();
create trigger strategies_touch before update on public.strategies
  for each row execute function public.touch_updated_at();
create trigger strategy_versions_touch before update on public.strategy_versions
  for each row execute function public.touch_updated_at();
create trigger strategy_assignments_touch before update on public.strategy_assignments
  for each row execute function public.touch_updated_at();
create trigger orders_touch before update on public.orders
  for each row execute function public.touch_updated_at();
create trigger alert_rules_touch before update on public.alert_rules
  for each row execute function public.touch_updated_at();
