# Mag3Lab

Mag3Lab is a personal quantitative trading intelligence platform for one owner. It combines a read-only MetaTrader 5 collector, private Supabase storage and realtime updates with a Next.js research terminal.

- GitHub: <https://github.com/princessekiboobo-dev/mag3fade-lab>
- Production web app: `https://mag3fade-lab.vercel.app` (set/confirm after the Vercel deployment)
- Supabase project: `Mag3Fade-Lab` (`bdjudsmllbuedymnpvza`, `eu-west-1`)

> **Read-only by design.** Mag3Lab never places, modifies or closes trades. The collector attaches to an already logged-in MetaTrader 5 terminal, never calls `mt5.login()`, never asks for a broker password and never receives a Supabase service-role key.

## What is included

- **Web app** (`apps/web`, Next.js 15 App Router, React 19, TypeScript, Tailwind):
  - Overview — equity curve, KPIs, period performance, open positions, connection health.
  - Live Monitor — realtime snapshot/positions/deals feed, filters, account status.
  - Strategy Intelligence — strategies, versions, magic-number/comment mappings, live attribution, strategy statistics.
  - Drawdown Intelligence — account equity/balance drawdown from running peaks, episodes, recovery timing, trade and cash-event attribution.
  - Backtest Laboratory — import MT5 Strategy Tester HTML reports or CSV exports, parse trades/equity curve, store the original report privately.
  - Version Comparison — compare backtest vs live metrics per EA version, with explicit test-condition differences and no false comparability claims.
  - AI Research Analyst — provider-independent analyst over computed account data; returns explicit `ai_not_configured` until AI env vars are set.
  - Connections & Settings — one-time pairing codes, collector list/revoke, collector ZIP download, alert rules CRUD, account list.
  - First-run owner setup and sign-in. No public self-registration UI.
- **Analytics engine** (`apps/web/src/lib/analytics.ts`) with unit tests for trade grouping, partial closes, net P/L, profit factor, drawdown, strategy assignment and period performance.
- **Backtest parser** (`apps/web/src/lib/backtests/parser.ts`) with unit tests for MT5 HTML reports, trade CSV and deals CSV.
- **Supabase** (`supabase/`): 17 tables, RLS, atomic one-time pairing RPC, read-model functions, private realtime topic policy, private `backtests` storage bucket and 9 Edge Functions.
- **Windows collector** (`collector/`, `apps/web/public/downloads/mag3lab-collector.zip`): read-only MT5 adapter, pairing CLI, SQLite FIFO outbox/backfill, reconciliation, Windows installer/PowerShell scripts and pytest tests.
- **Docs** (`docs/`): architecture, deployment, collector setup, schema, API reference, security and discovery state.

## Quick start (development)

Requirements: Node.js 20.9+ (tested with 24), Python 3.10+ (optional, for collector tests).

```bash
npm install
cp .env.example .env.local   # fill in Supabase public URL, anon key and server-only service key
npm run dev                  # http://localhost:3000
```

Checks:

```bash
npm run typecheck            # shared-types + web
npm test                     # analytics + backtest parser (Vitest)
npm run build                # production build
python3 -m pytest collector/tests -q
python3 scripts/build_collector_zip.py   # rebuild the Windows collector ZIP
```

First run: open `/login`. When the Supabase project has zero auth users, the page shows a one-time owner setup form (`POST /api/auth/bootstrap`); after the first owner exists, the bootstrap route always refuses to create more users. Disable public sign-ups in the Supabase Dashboard as an extra safeguard.

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel (all envs) | Public Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel (all envs) | Public anon/publishable key; RLS protects data. |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel (server-only secret) | Used only by first-run owner bootstrap. Never expose to the browser. |
| `NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL` | Vercel (production) | `https://<domain>/downloads/mag3lab-collector.zip`. |
| `NEXT_PUBLIC_GITHUB_REPO_URL` | Vercel (production) | Repository link used in Settings. |
| `NEXT_PUBLIC_APP_URL` | Vercel (production) | Public app URL. |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` | Vercel (optional, server-only) | Research analyst provider (`openai`, `openrouter`, `anthropic` or `custom`). Leave unset to show `ai_not_configured`. |
| `APP_ORIGIN` | Supabase Edge Function secret (optional) | Restricts CORS on Edge Functions; defaults to `*`. |

No secret is stored in `NEXT_PUBLIC_*` variables, git or the collector package.

## Collector install (short version)

Full guide: [docs/COLLECTOR_SETUP.md](docs/COLLECTOR_SETUP.md).

1. In **Connections & Settings**, generate a one-time pairing code (10-minute expiry).
2. Download and extract `mag3lab-collector.zip` on the Windows VPS. Requirements: Python 3.10+ 64-bit, the standard MetaTrader 5 terminal running and logged in to your Exness account.
3. In PowerShell in the extracted folder run `powershell -ExecutionPolicy Bypass -File .\install-collector.ps1` and enter the Supabase URL, public anon key and pairing code.
4. Run `doctor-collector.bat`, then `run-collector.bat` (or re-run the installer with `-RegisterTask` to start at logon).
5. The account appears in Mag3Lab after the first snapshot. The first run backfills 90 days of deal history by default.

The ZIP is Python source plus Windows scripts. An optional PyInstaller build script (`build-exe.ps1`) is included but was **not built or tested**; the supported path is the Python installer.

## Security summary

- Strict owner-only RLS on all 17 tables; anon has no table privileges.
- One-time pairing codes and collector tokens are stored only as SHA-256 hashes; one atomic RPC consumes a code.
- Collector tokens are sent in `X-Collector-Token`; owner actions require the owner's Supabase bearer JWT.
- Realtime uses private `account:<uuid>` broadcast topics with an owner-scoped `realtime.messages` SELECT policy. Edge Functions broadcast with the service role.
- Backtest originals live in a private Storage bucket under `<owner>/<backtest>/...` with owner-only policies.
- Collector is read-only and rejects service-role/secret keys by configuration validation.

See [SECURITY.md](SECURITY.md) for details and limitation notes.

## Verified vs unverified

Verified in the build environment (December 2026):

- `npm run typecheck`, `npm test` (32 tests), `npm run build`.
- `python3 -m pytest collector/tests -q` (30 tests) using fake MT5 adapter and fake HTTP transport.
- Supabase migrations applied and read models, RLS grants, private bucket and realtime policy created.
- Production deployment, Edge Function deployment, anon access denial, unauthenticated rejection and page HTTP checks — see [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md) for the exact results.

Not verified here (must be checked by the owner):

- Real MetaTrader 5 terminal on a Windows VPS, real Exness data, the PowerShell installer and PyInstaller build.
- End-to-end owner sign-in, pairing-code creation, collector ingestion, private realtime broadcast delivery and alerts with a live owner session.
- AI provider calls (no AI key configured; page returns `ai_not_configured`).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Collector setup](docs/COLLECTOR_SETUP.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [API reference](docs/API_REFERENCE.md)
- [Security](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Discovery state](docs/DISCOVERY.md)
- [Final report](docs/FINAL_REPORT.md)
