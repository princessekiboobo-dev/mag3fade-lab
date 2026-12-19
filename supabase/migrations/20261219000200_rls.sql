-- Mag3Lab Row Level Security and API privileges.
-- Only the authenticated owner can read or change private trading data.
-- Collector-facing writes go through Edge Functions using the service role.

alter table public.profiles enable row level security;
alter table public.collectors enable row level security;
alter table public.accounts enable row level security;
alter table public.collector_pairing_codes enable row level security;
alter table public.strategies enable row level security;
alter table public.strategy_versions enable row level security;
alter table public.strategy_assignments enable row level security;
alter table public.account_snapshots enable row level security;
alter table public.positions enable row level security;
alter table public.orders enable row level security;
alter table public.deals enable row level security;
alter table public.market_observations enable row level security;
alter table public.alerts enable row level security;
alter table public.alert_rules enable row level security;
alter table public.backtests enable row level security;
alter table public.backtest_trades enable row level security;
alter table public.collector_events enable row level security;

-- No anonymous access to any public table.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all tables in schema public from authenticated;

grant usage on schema public to authenticated, service_role;
grant select on public.profiles, public.collectors, public.accounts, public.collector_pairing_codes,
  public.strategies, public.strategy_versions, public.strategy_assignments, public.account_snapshots,
  public.positions, public.orders, public.deals, public.market_observations, public.alerts,
  public.alert_rules, public.backtests, public.backtest_trades, public.collector_events
  to authenticated;

grant update (display_name, timezone) on public.profiles to authenticated;
grant update (name) on public.collectors to authenticated;

grant insert, update, delete on public.accounts, public.strategies, public.strategy_versions,
  public.strategy_assignments, public.alerts, public.alert_rules, public.backtests, public.backtest_trades
  to authenticated;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy collectors_select_own on public.collectors
  for select to authenticated using (owner_id = (select auth.uid()));
create policy collectors_update_own_name on public.collectors
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create policy pairing_codes_select_own on public.collector_pairing_codes
  for select to authenticated using (owner_id = (select auth.uid()));

create policy accounts_select_own on public.accounts
  for select to authenticated using (owner_id = (select auth.uid()));
create policy accounts_insert_own on public.accounts
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy accounts_update_own on public.accounts
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy accounts_delete_own on public.accounts
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy strategies_select_own on public.strategies
  for select to authenticated using (owner_id = (select auth.uid()));
create policy strategies_insert_own on public.strategies
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy strategies_update_own on public.strategies
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy strategies_delete_own on public.strategies
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy strategy_versions_select_own on public.strategy_versions
  for select to authenticated using (owner_id = (select auth.uid()));
create policy strategy_versions_insert_own on public.strategy_versions
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy strategy_versions_update_own on public.strategy_versions
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy strategy_versions_delete_own on public.strategy_versions
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy strategy_assignments_select_own on public.strategy_assignments
  for select to authenticated using (owner_id = (select auth.uid()));
create policy strategy_assignments_insert_own on public.strategy_assignments
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy strategy_assignments_update_own on public.strategy_assignments
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy strategy_assignments_delete_own on public.strategy_assignments
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy account_snapshots_select_own on public.account_snapshots
  for select to authenticated using (owner_id = (select auth.uid()));
create policy positions_select_own on public.positions
  for select to authenticated using (owner_id = (select auth.uid()));
create policy orders_select_own on public.orders
  for select to authenticated using (owner_id = (select auth.uid()));
create policy deals_select_own on public.deals
  for select to authenticated using (owner_id = (select auth.uid()));
create policy market_observations_select_own on public.market_observations
  for select to authenticated using (owner_id = (select auth.uid()));
create policy collector_events_select_own on public.collector_events
  for select to authenticated using (owner_id = (select auth.uid()));

create policy alerts_select_own on public.alerts
  for select to authenticated using (owner_id = (select auth.uid()));
create policy alerts_insert_own on public.alerts
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy alerts_update_own on public.alerts
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy alerts_delete_own on public.alerts
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy alert_rules_select_own on public.alert_rules
  for select to authenticated using (owner_id = (select auth.uid()));
create policy alert_rules_insert_own on public.alert_rules
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy alert_rules_update_own on public.alert_rules
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy alert_rules_delete_own on public.alert_rules
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy backtests_select_own on public.backtests
  for select to authenticated using (owner_id = (select auth.uid()));
create policy backtests_insert_own on public.backtests
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy backtests_update_own on public.backtests
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy backtests_delete_own on public.backtests
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy backtest_trades_select_own on public.backtest_trades
  for select to authenticated using (owner_id = (select auth.uid()));
create policy backtest_trades_insert_own on public.backtest_trades
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy backtest_trades_update_own on public.backtest_trades
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy backtest_trades_delete_own on public.backtest_trades
  for delete to authenticated using (owner_id = (select auth.uid()));
