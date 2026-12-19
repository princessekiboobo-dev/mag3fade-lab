# Deployment

This describes the production setup used for Mag3Lab.

## 1. Supabase project

Project: `Mag3Fade-Lab` — reference `bdjudsmllbuedymnpvza` — region `eu-west-1`.

Migrations in `supabase/migrations/` (applied to the project):

| File | Migration name | Contents |
| --- | --- | --- |
| `20261219000100_schema.sql` | `mag3lab_core_schema` | 17 tables, constraints, indexes, `touch_updated_at`. |
| `20261219000200_rls.sql` | `mag3lab_rls` | RLS on every table, anon revoked, grants, owner policies. |
| `20261219000300_functions.sql` | `mag3lab_functions` | New-user bootstrap trigger, version validation trigger, atomic `exchange_pairing_code` RPC. |
| `20261219000400_realtime_storage.sql` | `mag3lab_realtime_storage` | Private `account:<uuid>` realtime receive policy and private `backtests` bucket with owner policies. |
| `20261219000500_read_models.sql` | `mag3lab_read_models` | `get_equity_curve` and `get_drawdown_analysis` read-model functions. |

Apply a new migration with the Supabase tooling or CLI; do not edit applied migrations. After applying, check:

```sql
select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename;
select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1;
```

Manual dashboard actions:

1. Authentication → Providers/Email: turn OFF "Allow new users to sign up" (the app has no sign-up UI and bootstrap refuses after the first owner, but the Supabase endpoint should also be closed).
2. Authentication → URL Configuration: set Site URL to the production URL and add it to Redirect URLs.
3. Confirm the `backtests` bucket is private (migration does this).
4. Optional: set the Edge Function secret `APP_ORIGIN=https://<production-domain>` to restrict CORS. Without it Edge Functions return `Access-Control-Allow-Origin: *` (credentials still required for every call).

### Edge Functions

Nine functions live in `supabase/functions/<slug>/index.ts`: `collector-pair`, `collector-heartbeat`, `collector-account`, `collector-positions`, `collector-deals`, `collector-events`, `collector-prices`, `collector-reconciliation`, `revoke-collector`.

All are deployed with `verify_jwt: false` because collector endpoints authenticate with `X-Collector-Token` and `collector-pair`/`revoke-collector` validate the owner bearer JWT inside the function. Deploy each function from its raw GitHub URL (or with the Supabase CLI):

```bash
supabase functions deploy collector-pair --project-ref bdjudsmllbuedymnpvza --no-verify-jwt
# ... repeat for every slug
```

Via the deployment tooling, call `SUPABASE_DEPLOY_FUNCTION` with `{ref, slug, file_url: "https://raw.githubusercontent.com/princessekiboobo-dev/mag3fade-lab/main/supabase/functions/<slug>/index.ts"}`. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically to Edge Functions by the platform. `APP_ORIGIN` is optional.

Smoke checks without a collector token (all should reject cleanly):

```bash
curl -sS -X POST "https://bdjudsmllbuedymnpvza.supabase.co/functions/v1/collector-heartbeat" \
  -H "apikey: <anon>" -H "Content-Type: application/json" -d '{}'
# => 401 {"ok":false,"error":"invalid_collector_token",...}
```

## 2. Vercel project

- Team: `team_Ra9vYiwfvN2y0LBjuwEWAEkp`, project `mag3fade-lab`.
- Git repository: `princessekiboobo-dev/mag3fade-lab` (numeric ID `1503232129`), production branch `main`.
- Framework: Next.js. Root directory: `apps/web`. Build command: `npm run build`. Node.js: 22.x (or 24.x, both satisfy `>=20.9`).
- Vercel must be authorized to read the GitHub repository. If Git integration is blocked, authorize the Vercel GitHub app for `mag3fade-lab`, or use the deployment tooling with `gitSource: {type: "github", repoId: "1503232129", ref: "main"}`.

Environment variables (Production, Preview, Development as appropriate):

| Key | Type | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | plain | `https://bdjudsmllbuedymnpvza.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | plain | Supabase anon/publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | sensitive/encrypted | Supabase service-role key (server only) |
| `NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL` | plain | `https://<production-domain>/downloads/mag3lab-collector.zip` |
| `NEXT_PUBLIC_GITHUB_REPO_URL` | plain | `https://github.com/princessekiboobo-dev/mag3fade-lab` |
| `NEXT_PUBLIC_APP_URL` | plain | `https://<production-domain>` |

Optional AI analyst variables (server-only): `AI_PROVIDER` (`openai`, `openrouter`, `anthropic`, `custom`), `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` (required for `custom`, optional override otherwise). With them unset, `/analyst` shows `ai_not_configured` and `POST /api/analyst` returns HTTP 503 with that code.

Deployment flow:

1. Push `main` to GitHub.
2. Create the Vercel project linked to the repository with root `apps/web` and the env vars above.
3. Deploy from Git `main`; confirm the READY deployment URL.
4. Set `NEXT_PUBLIC_COLLECTOR_DOWNLOAD_URL` and `NEXT_PUBLIC_APP_URL` to the actual production URL, then redeploy if needed.
5. Never commit `.env` values to git.

## 3. Post-deploy verification

1. `GET https://<domain>/` redirects to `/login` when signed out; `/login` renders the owner setup form while zero auth users exist.
2. `GET https://<domain>/api/auth/bootstrap` returns `{"needsBootstrap":true}` before setup and `false` after the owner is created.
3. `POST /api/auth/bootstrap` creates the single owner only when zero auth users exist; afterwards it returns 403.
4. `POST /api/analyst` without a session returns 401; with a session and no AI env it returns `ai_not_configured` (HTTP 503).
5. Anon REST calls such as `GET https://<ref>.supabase.co/rest/v1/deals?select=*` with only the anon key are denied (no table grants) — never return rows.
6. `/downloads/mag3lab-collector.zip` downloads and its SHA-256 matches `apps/web/public/downloads/mag3lab-collector.zip` / `downloads/mag3lab-collector.zip.sha256` in the build workspace.
7. Signed-in flow: create owner, create a pairing code in Settings, pair the collector, run it on the VPS, confirm the account, snapshot, positions, deals, heartbeat, realtime updates and alerts.

## 4. Rollback

- Vercel: promote the previous READY deployment.
- Edge Functions: redeploy the previous source from git history.
- Database: migrations are additive; write explicit rollback SQL before destructive changes. Never drop owner data tables without a backup.
