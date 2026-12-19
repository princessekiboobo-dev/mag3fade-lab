# Database schema

Project: `bdjudsmllbuedymnpvza` (`Mag3Fade-Lab`, `eu-west-1`). All timestamps are `timestamptz` (UTC). Raw MT5 payloads are retained in `raw jsonb` columns. Every table in `public` has RLS enabled; see `SECURITY.md`.

## Tables (17)

| Table | Purpose | Key constraints / notes |
| --- | --- | --- |
| `profiles` | Owner profile: email, display_name, timezone. Created by trigger on `auth.users`. | PK `id` → `auth.users(id)`. Owner may update only `display_name`, `timezone`. |
| `collectors` | Paired collectors and health. | `token_hash` 64-char unique (SHA-256), `token_prefix`, status enum (`offline`, `connected`, `delayed`, `syncing`, `error`), `name`, `hostname`, `platform`, `version`, `last_seen_at`, `last_latency_ms`, `last_error`, `metadata`, `paired_at`, `revoked_at`. No account_id column: link is `accounts.collector_id`. Owner may update only `name`. |
| `accounts` | MT5 accounts registered by collectors. | Unique `(owner_id, login, broker_server)`; `collector_id` FK set null on delete; currency, leverage, is_active, last_snapshot_at. |
| `collector_pairing_codes` | One-time pairing codes. | `code_hash` unique, `code_prefix`, label, expires_at, used_at, used_by_collector_id, revoked_at. Owner select only; written through RPC/service role. |
| `strategies` | Strategies (Mag3Fade seeded on owner creation). | Unique `(owner_id, slug)`; slug regex lowercase hyphenated. |
| `strategy_versions` | Versions under a strategy. | Unique `(strategy_id, version)`; notes, parameters jsonb. Composite FK to strategies ensures same owner. |
| `strategy_assignments` | Magic/comment mappings from trades to strategy + optional version. | `magic_number` or (`comment_pattern` length ≥ 3) required; optional account and symbol scope; `priority`; `is_active`. Composite FKs to strategy and account. |
| `account_snapshots` | Account balance/equity snapshots. | Unique `(account_id, captured_at)`; balance, equity, profit, credit, margin, margin_free, margin_level, leverage, currency, raw. Immutable history (owner select only). |
| `positions` | Open and closed MT5 positions. | Unique `(account_id, ticket)`; symbol, position_type (buy/sell/unknown), volume, prices, sl, tp, profit, swap, commission, magic, comment, opened_at, closed_at, is_open, raw. Immutable (owner select only; collector writes via Edge Function). |
| `orders` | Active/pending orders. | Unique `(account_id, ticket)`; position_id, type, volumes, prices, sl, tp, state, magic, comment, setup_at, raw. |
| `deals` | MT5 deals, including cash-flow deals with position_id 0. | Unique `(account_id, ticket)`; order_ticket, position_id, symbol, deal_type, entry_type (`in`, `out`, `inout`, `out_by`, `unknown`), volume, price, profit, commission, swap, fee, magic, comment, executed_at, raw. Immutable. Trade analytics group by `(account_id, position_id > 0)`. |
| `market_observations` | Bid/ask/last samples for open-position symbols. | Identity PK; unique `(account_id, symbol, observed_at)`; bid, ask, last, spread, observed_at, raw. |
| `alerts` | In-app alerts. | severity (`info`, `warning`, `error`, `critical`), status (`unread`, `read`, `resolved`), data jsonb, dedupe_key, triggered_at, read_at, resolved_at. Partial unique index on open alerts: `(owner_id, coalesce(account_id, zero uuid), dedupe_key) where resolved_at is null`. |
| `alert_rules` | Threshold/event rules per owner. | Unique `(owner_id, rule_type)`; rule types: `drawdown_pct` (default 5%), `consecutive_losses` (5), `collector_offline_seconds` (60), `stale_data_seconds` (30), `new_trade`, `trade_closed`. enabled, threshold numeric, params jsonb. |
| `backtests` | Imported backtest reports. | name, source_format (`mt5_html`, `csv_trades`, `csv_deals`), source_filename, file_path (private bucket), file_sha256, symbol, timeframe, period_start/end, initial_deposit, currency, net_profit, gross_profit, gross_loss (positive magnitude), profit_factor, expected_payoff, win_rate, max_drawdown_abs/pct, recovery_factor, sharpe_ratio, total_trades, metrics jsonb (extras, derived_fields, warnings), equity_curve jsonb, imported_at. Version reference validated by trigger (same strategy/owner). |
| `backtest_trades` | Parsed closing trades for a backtest. | Unique `(backtest_id, trade_index)`; ticket, symbol, side, volume, open/close time & price, profit, commission, swap, net_profit, raw. |
| `collector_events` | Collector health/error events. | Unique `(collector_id, event_id)`; event_type (≤64 chars), severity, message, payload jsonb, occurred_at, received_at. |

## Functions

| Function | Kind | Purpose |
| --- | --- | --- |
| `touch_updated_at()` | trigger | Sets `updated_at = now()` on update. |
| `handle_new_user()` | trigger (security definer) | On new `auth.users`, inserts `profiles`, seeds strategy `Mag3Fade` **without any magic number**, and inserts six default `alert_rules`. |
| `validate_version_reference()` | trigger (security definer) | Ensures `strategy_version_id` belongs to the same strategy and owner for `strategy_assignments` and `backtests`. |
| `exchange_pairing_code(...)` | RPC (security definer, service_role execute only) | Atomically consumes an unused, unrevoked, unexpired pairing code under row lock, inserts a collector with hashed token and returns `(collector_id, owner_id)`. |
| `get_equity_curve(p_account_id, p_from, p_to, p_buckets)` | RPC (SQL, stable, authenticated execute) | Owner-scoped downsampled snapshot curve using `width_bucket`; returns at most ~buckets rows with the latest snapshot per bucket. |
| `get_drawdown_analysis(p_account_id, p_from, p_to)` | RPC (PL/pgSQL, stable, authenticated execute) | Owner-scoped JSON summary + episodes from running equity peak, including balance drawdown, peak/trough/recovery timestamps and durations. |

RLS policies rely on `auth.uid()`. Edge Functions use the service role and are the only writers to raw history tables.

## Storage and realtime

- Bucket `backtests`: private, 5 MB limit, MIME types `text/html`, `text/csv`, `text/plain`, `application/octet-stream`. Object path `<owner uuid>/<backtest uuid>/original.<ext>`. Policies for select/insert/update/delete require `(storage.foldername(name))[1] = auth.uid()::text`.
- Realtime: RLS on `realtime.messages`; policy `mag3lab_receive_account_broadcasts` allows `authenticated` SELECT on broadcast messages where the topic equals `'account:' || id` for an account owned by `auth.uid()`. No client publish policy; Edge Functions broadcast with the service role.

## Migration history (project)

Applied names: `mag3lab_core_schema`, `mag3lab_functions`, `mag3lab_rls`, `mag3lab_realtime_storage`, `mag3lab_read_models`. Local files are in `supabase/migrations/` (the names are recorded in Supabase's migration history; the local filenames include timestamps for ordering).

## Notes and limits

- `ALTER TABLE realtime.messages` requires ownership; the migration creates the policy without altering the table.
- Deal cash flows (balance/credit/charge/correction/bonus or `position_id = 0`) are stored but never counted as trades; Drawdown Intelligence lists them as account events.
- No table stores broker credentials. No table stores plaintext pairing codes or collector tokens.
- Backtest `gross_loss` is stored as a positive magnitude, matching the analytics convention.
