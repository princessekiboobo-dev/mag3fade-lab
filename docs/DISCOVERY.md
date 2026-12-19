# Discovery state (start of build)

Recorded at the start of the build on 19 December 2026.

## GitHub

- Repository: `princessekiboobo-dev/mag3fade-lab` (public, numeric ID `1503232129`).
- Initial state: empty repository, default branch `main` did not exist yet.
- Local workspace: `/workspace/chats/45d55f678495a80cabeab4b9`, branch `freebuff/45d55f678495a80cabeab4b9`; no remote and no credentials in the workspace.

## Supabase

- Project: `Mag3Fade-Lab`, ref `bdjudsmllbuedymnpvza`, region `eu-west-1`.
- Initial state: empty project with 17 public tables already created by the initial schema migration, no data and no auth users. RLS/functions/read models/storage/realtime policies were added during the build.
- Schema baseline: the tables from `20261219000100_schema.sql`; Edge Functions were later corrected to link accounts through `accounts.collector_id` (no `account_id` column exists on `collectors`).

## Vercel

- Team: `team_Ra9vYiwfvN2y0LBjuwEWAEkp`; user `princessekiboobo-8556`.
- Initial state: no `mag3fade` project existed. Project `mag3fade-lab` was created and deployed during the build.

## Collector and tests

- Workspace tooling available: Node 24.22.1, npm 11.19.1, Python 3.12, zip.
- No Windows/PowerShell, MetaTrader 5 terminal, or `pwsh` is available in the build environment. Real MT5 integration cannot be exercised here; collector tests use a fake read-only adapter.
- `pytest` was not installed initially; installed with pip for tests. `node_modules` installed from the lockfile/workspace manifests.

## Design decisions taken from the initial state

- Standard MT5 terminal on a Windows VPS with the Exness account logged in; no Exness-branded executable assumed.
- Read-only integration only; no broker login automation or password handling.
- Initial Mag3Fade strategy has no magic number; the owner must map magic numbers explicitly. Unassigned trades are never attributed to Mag3Fade.
- Collector endpoints authenticate with a hashed 64-hex token in `X-Collector-Token`; owner actions use the owner's bearer JWT; pairing codes are one-time, hashed, 10-minute TTL and consumed atomically.
- Private realtime broadcast topics `account:<uuid>` with owner-scoped receive policy; Edge Functions broadcast using the service role.
- Backtest originals go to a private `backtests` bucket and are served via short-lived signed URLs.
- The collector is distributed as a source ZIP with Windows installer scripts served from the web app; the optional PyInstaller script is not built or tested here.
