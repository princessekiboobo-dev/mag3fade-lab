# Architecture

## Components

```text
Windows VPS                                Supabase (eu-west-1)                     Vercel
+-------------------------+   HTTPS POST   +------------------------------+          +----------------------+
| Standard MT5 terminal   |<-- read-only --| collector-* Edge Functions   |          | Next.js 15 web app   |
| (owner logged in)       |   Python 3.10+ | collector-pair               |          | apps/web             |
| Mag3Lab Collector       |--------------->| revoke-collector             |          | - RLS user queries   |
| - MT5 adapter (read)    |  X-Collector-  | collector-account            |          | - /api/analyst       |
| - SQLite FIFO outbox    |  Token         | collector-positions          |          | - /api/auth/bootstrap|
| - Backfill + reconcile  |                | collector-deals              |          +----------+-----------+
| - collector.json        |                | collector-events             |                     |
+-------------------------+                | collector-prices             |                     |
                                           | collector-reconciliation     |                     |
                                           +--------------+---------------+                     |
                                                          | service role                        | anon key + owner JWT
                                                          v                                     v
                                           +------------------------------+      +-----------------------------+
                                           | Postgres (17 tables, RLS)    |<-----| Auth, PostgREST, Storage    |
                                           | - raw MT5 history            |      | (private "backtests" bucket)|
                                           | - strategies/backtests       |      | Realtime private broadcast  |
                                           | - alerts/rules               |      +-----------------------------+
                                           | - read-model RPC functions   |
                                           +------------------------------+
```

## Data flow

1. **Owner action:** the browser signs in with Supabase Auth. Middleware refreshes the session cookie and redirects unauthenticated page requests to `/login`. All table reads use the browser Supabase client with the anon key and the owner's JWT, so RLS applies.
2. **Pairing:** Settings calls `collector-pair` with the owner's bearer JWT to create a one-time code. The collector sends the code (no token yet) to `collector-pair` `action=exchange` with the public anon key; the function hashes the code, calls `exchange_pairing_code` (service role, row lock, single use), generates a 64-hex token, stores only its SHA-256 hash and returns the token once.
3. **Collection:** the collector attaches to the running, already logged-in MT5 terminal (`mt5.initialize()`, no login). It samples account snapshot, positions/orders, incremental deals, prices and periodic reconciliation. Batches enter a local SQLite FIFO outbox and are POSTed to `collector-*` functions with `X-Collector-Token`. Direct heartbeats report terminal state, queue depth, latency and version.
4. **Binding:** the first `collector-account` call upserts `accounts` by `(owner_id, login, broker_server)` and links `accounts.collector_id`; other accounts previously linked to the same collector are unlinked. Collector-facing functions resolve the account through `accounts.collector_id` (there is no `account_id` column on `collectors`).
5. **Backfill:** the collector queues up to 90 days of deal history once in 72-hour windows with `is_backfill=true`. `collector-deals` skips trade-closed alerts for backfill and dedupes existing tickets locally and server-side. Deal alerts are raised only for new closing deals during incremental sync.
6. **Realtime:** after writes, Edge Functions broadcast JSON events to the private topic `account:<account uuid>` using the service role. The browser subscribes with `private: true` after setting the session token; the `realtime.messages` SELECT policy restricts topics to accounts owned by `auth.uid()`. A 15-second poll and 1-second clock tick are the fallback.
7. **Alerts:** server-side rules (`new_trade`, `trade_closed`) and critical events (`mt5_disconnected`, `sync_failure`, `collector_error`) insert deduplicated rows into `alerts` and broadcast an `alert` event. Threshold rules (`drawdown_pct`, `consecutive_losses`, `collector_offline_seconds`, `stale_data_seconds`) are evaluated in the browser provider on load, realtime events and every 15 seconds; alerts auto-resolve when the condition clears. Open alerts are deduplicated by a partial unique index on `(owner_id, coalesce(account_id, zero-uuid), dedupe_key) where resolved_at is null`.
8. **Analytics:** all metrics are derived in `apps/web/src/lib/analytics.ts` from stored deals, snapshots and positions:
   - Trades group deals by `(account_id, position_id > 0)`. Cash-flow deals with `position_id = 0` or types balance/credit/charge/correction/bonus are excluded from trades and shown as account events.
   - Partial closes aggregate into one trade. Net P/L = profit + commission + swap + fee across all deals of the position (including opening commission). A trade is closed when it has a closing deal and its position is not in the open-ticket set; when no set is supplied, closing volume ≥ opening volume is used.
   - Profit factor = gross profit / gross loss (gross loss positive magnitude); undefined (`null`) when there are no losses — never `Infinity`. Win rate = winners / closed trades. Account drawdown is measured from the running equity peak of snapshot history (the first snapshot is the reference peak, not original capital).
   - Strategy attribution uses active assignments ordered by priority descending: optional account scope, optional symbol scope, magic number, optional comment regex; a magic number and comment can both be required. Unmatched trades stay **Unassigned**. Magic 0 manual trades match only if a mapping explicitly uses magic 0.
9. **Backtests:** reports are parsed in the browser (5 MB limit). Summary metrics are taken from the report; missing metrics can be derived from parsed closing deals and are flagged in `metrics.derived_fields`. Sharpe and other absent fields stay `null`. The original file is uploaded to the private `backtests` bucket; parsed trades go to `backtest_trades`. The equity curve includes the initial deposit (anchored before the first close when no earlier test start exists).
10. **AI analyst:** `/api/analyst` runs server-side with the user-scoped Supabase client (RLS). It computes live summaries, account drawdown from up to 5,000 snapshots, strategy mapping, latest 12 backtests and recent alerts, then calls the configured provider (`openai`, `openrouter`, `anthropic` or `custom` OpenAI-compatible). Without configuration it returns HTTP 503 with `ai_not_configured` and makes no external request. The prompt forbids inventing numbers, mixing live/backtest results or giving trade instructions.

## Collector reliability model

- **SQLite outbox:** `outbox(seq, endpoint, payload, created_at_ms, attempts, next_attempt_ms, last_error)` is FIFO. Items are deleted only after `{ok: true}`. Retryable failures (network, 429/5xx/409) keep the item at the head with exponential backoff (2 s → 60 s) so order is preserved. Non-retryable 400/422 responses move the item to `dead_letters` for inspection and processing continues. HTTP 401/403 (`CollectorAuthError`) stops `run`.
- **Idempotency:** account snapshots are unique on `(account_id, captured_at)`; positions/orders/deals on `(account_id, ticket)`; prices on `(account_id, symbol, observed_at)`; events on `(collector_id, event_id UUID)`. Safe to resend after an uncertain timeout.
- **Seen deals:** a local `seen_deals(ticket)` table deduplicates overlapping windows between backfill and incremental polling before enqueueing.
- **Backfill state:** keys `backfill_anchor_ms`, `backfill_next_ms`, `backfill_enqueued`, `backfill_done`. Backfill does not block live incremental polling.
- **Reconciliation:** after the account is linked, every 60 seconds the collector POSTs open tickets to `collector-reconciliation`. If `drift.positions_match` is false it emits `sync_failure` and clears the position timer so the next cycle sends a full snapshot (present tickets upsert, missing tickets close on the server).
- **Limits:** at most 1,000 open positions/orders per snapshot, 1,000 deals per `collector-deals` request (collector batch default 150), 500 price observations, 200 events, 4 MB deals body, 2 MB positions body. Snapshots are never truncated; if more than 1,000 positions are open the collector raises an error event instead. When the local queue reaches `max_queue_depth` (default 5,000 batches), sampling pauses and heartbeats report `delayed` until the queue drains.
- **Time convention:** MT5 epoch values are converted with `datetime.fromtimestamp(value, timezone.utc)`. MT5 reports server/terminal clock seconds; no broker server offset is guessed. The UI labels these timestamps UTC.

## Frontend structure

- `apps/web/src/app/(app)/layout.tsx` is a server layout that forces dynamic rendering and wraps client pages with `AppProvider` + `AppShell`.
- `AppProvider` owns session state, metadata refresh, selected account persistence (localStorage), private realtime subscription, polling and client-side threshold alert evaluation.
- Pages use the browser Supabase client directly with RLS; RPC read models `get_equity_curve` and `get_drawdown_analysis` return owner-scoped data and are bucketed server-side for charts.
- `TimeSeriesChart` wraps `lightweight-charts` and accepts multiple series; input data is sorted/deduplicated.

## Deployment topology

- Vercel project `mag3fade-lab`, root directory `apps/web`, framework Next.js. The build runs at the repository root workspace; the app depends on `@mag3lab/shared-types` via npm workspaces.
- Supabase Edge Functions are self-contained single-file Deno modules importing `npm:@supabase/supabase-js@2`; no shared files are required for deployment.
- Static collector ZIP is served from the Next.js `public/downloads/mag3lab-collector.zip`.
