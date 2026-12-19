# Security

## Model in one page

- **One owner.** The web app requires Supabase Auth. There is no public sign-up UI. First-run setup works only while the project has zero auth users; the server route checks this with the service role and refuses afterwards. Disable public sign-ups in Supabase Dashboard → Authentication → Providers as an extra safeguard.
- **Row Level Security.** All 17 tables in `public` have RLS enabled. `anon` has no privileges on `public` tables or sequences. `authenticated` can select all own rows and insert/update/delete only the owner-editable tables (`accounts`, `strategies`, `strategy_versions`, `strategy_assignments`, `alerts`, `alert_rules`, `backtests`, `backtest_trades`). Immutable history tables (`account_snapshots`, `positions`, `orders`, `deals`, `market_observations`, `collector_events`, `collector_pairing_codes`) are read-only for the owner; collectors mutate only `collectors.name`. All policies compare `owner_id` (or `id`) to `auth.uid()`.
- **Collector authentication.** A collector token is 32 random bytes (64 hex characters). Only its SHA-256 hash and the first 8 characters (prefix for display) are stored. Collectors send `X-Collector-Token`; the Edge Functions hash the value, look up the hash, reject revoked/missing tokens with 401 and then use the service role internally. Collector Edge Functions are deployed with JWT verification disabled because they do not use user JWTs, but they validate the collector token themselves.
- **Pairing.** The owner creates a code via `collector-pair` (`action: "create"`) with their Supabase bearer JWT. The code is 8 characters from a 32-symbol unambiguous alphabet (`XXXX-XXXX`), valid for 10 minutes, single-use, and shown once. Creating a new code revokes older unused codes. Only `sha256(normalized code)` is stored. Exchange uses the `exchange_pairing_code` RPC (service_role only, `SELECT ... FOR UPDATE`), which consumes the code atomically and creates the collector row. The plaintext code and token are never stored.
- **Collector config safety.** `collector` validates that the Supabase key is a public anon/publishable key and rejects JWT `role=service_role`, `sb_secret...` and keys containing `service_role`. No broker password is requested or stored; `RealMt5Reader.connect()` calls `mt5.initialize()` without login arguments and the module exposes no trading methods.
- **Realtime.** Broadcast channels are private topics `account:<account uuid>`. The `realtime.messages` SELECT policy allows a signed-in owner to receive only topics for accounts they own. Clients never publish; Edge Functions broadcast with the service role through `/realtime/v1/api/broadcast` with `private: true`.
- **Storage.** The `backtests` bucket is private (5 MB limit, HTML/CSV/plain allowed types). Storage policies allow an owner to select/insert/update/delete only objects whose first folder is their `auth.uid()`. Original reports are served to the browser through short-lived signed URLs.
- **AI analyst.** The provider API key is server-only. The client receives only configuration state (`configured`, provider, model, missing env names). The server builds a computed data summary with the user-scoped client (RLS applies), sends no credentials or raw keys, and returns explicit `ai_not_configured` without calling any provider when unset. Treat model output as commentary, not advice.
- **Input validation.** Edge Functions cap body sizes, validate and coerce fields, chunk dedupe lookups, and use idempotent upserts keyed by account+ticket/timestamp. Client pages escape React text; no `dangerouslySetInnerHTML` is used for imported report content.

## Secrets handling

- Never commit `.env.local` or real values. `.env.example` has placeholders only.
- `SUPABASE_SERVICE_ROLE_KEY` is a server-only Vercel variable used only by `/api/auth/bootstrap`.
- The collector ZIP contains no keys. Each install creates its own `collector.json` on the VPS; `save_config` writes atomically with mode 0600 on POSIX. On Windows the file inherits permissions from the user's `%LOCALAPPDATA%\Mag3Lab` folder.
- The collector never logs its token. `status` prints only the 8-character prefix.
- Supabase Edge Function logs contain error objects, not collector tokens or keys.

## Rotation and revocation

- Revoke a collector in Connections & Settings. `revoke-collector` marks `revoked_at`, sets status offline and broadcasts a collector event; all collector-authenticated functions reject the token immediately (401). Re-pairing creates a new collector row and token.
- If a collector token file leaks, revoke it, generate a new pairing code, pair again with `pair-collector.bat`, and delete the old `collector.json`.
- If the service-role key leaks, rotate it in Supabase Dashboard and update the Vercel secret, then redeploy.

## Known limitations / manual checks

- Supabase Auth public sign-up setting is a project setting; confirm "Allow new users to sign up" is disabled in the Dashboard. The app itself never exposes a sign-up form.
- Rate limiting on Edge Functions and `/api/analyst` is not implemented in-app; Supabase/Vercel platform limits apply.
- The AI endpoint can be called by any signed-in owner session; there is only one owner.
- No CSRF token is needed for JSON-only same-origin `/api/analyst` beyond Supabase cookies; CORS is not enabled on that route. Edge Functions use permissive CORS by default unless `APP_ORIGIN` is set; they still require valid bearer/token credentials.
- Report a suspected vulnerability privately to the repository owner; do not open a public issue with exploit details.
