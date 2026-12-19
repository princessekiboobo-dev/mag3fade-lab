# API reference

Base Supabase URL: `https://bdjudsmllbuedymnpvza.supabase.co`.

All Edge Functions are `POST` JSON (CORS preflight `OPTIONS` allowed). Collector endpoints require header `X-Collector-Token: <64 lowercase hex>`; they also need the public `apikey` header as sent by Supabase clients. Owner endpoints require `Authorization: Bearer <owner access token>`.

Error shape: `{"ok": false, "error": "<code>", "message": "<text>"}` with HTTP 400/401/403/404/405/409/422/500.

| Function | Auth | Body (summary) | Success response |
| --- | --- | --- | --- |
| `collector-pair` | `action:"create"`: owner bearer JWT. `action:"exchange"`: anon key only. | create: `{action:"create", label?}`. exchange: `{action:"exchange", pairing_code:"XXXX-XXXX", collector_name, hostname, platform, version, metadata?}`. | create: `{ok:true, pairing_code, expires_at, expires_in_seconds:600, note}`. exchange: `{ok:true, collector_id, collector_token, token_prefix, note}`. |
| `collector-heartbeat` | X-Collector-Token | `{status, terminal_connected, latency_ms?, local_queue_depth?, last_error?, collector_version?}` | `{ok:true, collector_id, account_id, server_time, status}`. Updates collector health and broadcasts `collector` to the account topic. |
| `collector-account` | X-Collector-Token | `{collected_at, login, server, broker?, currency, leverage?, balance, equity, profit?, credit?, margin?, margin_free?, margin_level?, raw?}` | `{ok:true, duplicate, account_id, snapshot_id, server_time}`. Upserts account, links `accounts.collector_id` (unlinking the same collector from other accounts), stores snapshot idempotently, broadcasts `snapshot` if new. |
| `collector-positions` | X-Collector-Token | `{captured_at, positions:[{ticket, symbol, type, volume, price_open, price_current, sl?, tp?, profit, swap?, commission?, magic?, comment?, time, raw?}], orders?:[{ticket, position_id?, symbol, type, volume_initial, volume_current, price_open, sl?, tp?, state, magic, comment?, setup_time, raw?}]}` (≤1000 each, ≤2 MB) | `{ok:true, open, closed, opened, orders}`. Upserts present tickets, marks missing open tickets closed, raises `new_trade` alerts if enabled, broadcasts `positions`. 409 `account_not_initialized` until an account snapshot exists. |
| `collector-deals` | X-Collector-Token | `{deals:[{ticket, order_ticket?, position_id, symbol?, type, entry, volume, price, profit, commission?, swap?, fee?, magic?, comment?, time, raw?}], orders?:[...], is_backfill?:boolean}` (≤1000 each, ≤4 MB) | `{ok:true, accepted, inserted, duplicates, orders}`. Idempotent by `(account_id, ticket)`; new closing deals raise `trade_closed` alerts unless `is_backfill`; broadcasts `deal` and `alert`. |
| `collector-events` | X-Collector-Token | `{events:[{event_id:uuid, event_type, severity, message, occurred_at, payload?}]}` (≤200) | `{ok:true, accepted, inserted, duplicates, alerts_changed}`. `mt5_disconnected`, `sync_failure`, `collector_error` raise deduplicated alerts; `mt5_reconnected` resolves them. Broadcasts `collector_event`. |
| `collector-prices` | X-Collector-Token | `{observations:[{symbol, time, bid?, ask?, last?, spread?, raw?}]}` (≤500) | `{ok:true, accepted}`. Idempotent on `(account_id, symbol, observed_at)`. |
| `collector-reconciliation` | X-Collector-Token | `{open_position_tickets?: number[]}` | `{ok:true, server_time, collector_id, account_id, state:{account, open_position_tickets, latest_deal_at, latest_deal_ticket, latest_snapshot_at, open_alerts, alert_rules}, drift}`. If `open_position_tickets` is sent, `drift` reports `positions_match`, `missing_on_server`, `missing_on_client`. |
| `revoke-collector` | Owner bearer JWT | `{collector_id: uuid}` | `{ok:true, collector_id, revoked_at?, already_revoked?}`. Sets `revoked_at`, status offline, broadcasts `collector` to linked accounts. |

Collector auth behaviour: missing/malformed token → 401 `invalid_collector_token`; revoked → 401 `collector_revoked`. Owner auth failure → 401 `unauthorized`.

## Next.js route handlers (`apps/web`)

| Route | Auth | Description |
| --- | --- | --- |
| `GET /api/auth/bootstrap` | none | Returns `{needsBootstrap: boolean}` — true only when Supabase Auth has zero users. Uses the server-only service-role key. |
| `POST /api/auth/bootstrap` | none | Body `{email, password}`. Creates the single owner (email confirmed) only when zero users exist; otherwise 403. Validates email and password length 10–200. |
| `GET /api/analyst` | Supabase session cookie | Returns public AI config: `{configured, provider, provider_label, model, base_url_set, missing, issue, not_configured_code}`. No secrets. |
| `POST /api/analyst` | Supabase session cookie | Body `{question (3–1500 chars), accountId?, strategyId?}`. Loads RLS-scoped data (accounts, latest up to 5,000 deal rows, open positions, up to 5,000 snapshots, strategies, versions, mappings, latest 12 backtests, alert rules, recent alerts), computes live summaries, drawdown, strategy groups, then calls the configured AI provider. Returns `{ok:true, analysis, provider, model, generated_at, context_summary, disclaimer}`. Without AI config returns HTTP 503 `{ok:false, error:"ai_not_configured", message, config}` and calls no provider. Other errors: 401 `unauthorized`, 422 `invalid_question`, 502 `ai_request_failed`/`ai_timeout`/`ai_empty_response`, 500 `analyst_failed`. |

## PostgREST / RPC (browser, owner JWT)

- Table reads/writes for owner-editable tables go through `supabase.from(...)` with RLS. Raw history tables are read-only for the owner.
- `supabase.rpc("get_equity_curve", {p_account_id, p_from, p_to, p_buckets})` → rows `{captured_at, balance, equity, profit}`.
- `supabase.rpc("get_drawdown_analysis", {p_account_id})` → JSON `{summary, episodes}` (owner-scoped; see `DATABASE_SCHEMA.md`).

## Collector outbox endpoints

The collector queues these endpoint slugs in SQLite and calls `/functions/v1/<endpoint>` with `X-Collector-Token`: `collector-account`, `collector-positions`, `collector-deals`, `collector-prices`, `collector-events`. Heartbeats and reconciliation are direct calls. HTTP 401/403 stops the collector; 400/422 dead-letters the batch; network/429/5xx/409 retries with FIFO backoff.
