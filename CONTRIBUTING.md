# Contributing

Mag3Lab is a single-owner project. These notes keep changes safe and consistent.

## Ground rules

- **Read-only trading.** Never add code that places, modifies or closes trades or orders. Never automate broker login or ask for broker passwords.
- **No secrets in git, chat, logs or `NEXT_PUBLIC_*` variables.** Only `.env.example` with placeholders is committed.
- **Unassigned stays unassigned.** Never invent a magic number for Mag3Fade or attribute trades without an explicit active mapping.
- **Missing data is not zero.** Keep unavailable report fields `null` and show "Not available".
- **Backtest != live.** Never present backtest metrics as live performance or claim comparability when symbol, timeframe, period, deposit or currency differ.

## Local workflow

```bash
npm install
npm run typecheck
npm test
npm run build
python3 -m pytest collector/tests -q
```

Database changes go in `supabase/migrations/` as new numbered SQL files and are applied with the Supabase migration tool. Keep RLS enabled and grants least-privilege: authenticated owners read; collector writes go through Edge Functions only.

Collector changes:

- Keep all MT5 access read-only in `collector/mag3lab_collector/mt5_adapter.py`.
- Add or adjust tests in `collector/tests/`; use fakes, not a live account.
- Rebuild the ZIP with `python3 scripts/build_collector_zip.py` and commit `apps/web/public/downloads/mag3lab-collector.zip`.

## Style

- TypeScript strict mode; no `any` unless unavoidable.
- Keep analytics definitions in `apps/web/src/lib/analytics.ts`; every page and API must use them.
- Use clear, truthful UI copy: show data basis, caps and limitations.
- SQL: lowercase keywords, explicit security invoker/definer, `set search_path` on `security definer` functions.
- Python: standard library only where practical; type hints and docstrings for public functions.

## Commit checklist

1. Typecheck, tests and build pass.
2. No keys, tokens, passwords, `.env.local` or local database files staged.
3. Docs updated when routes, env vars, schema or setup steps change.
4. No claims about live MT5 or production behaviour that were not observed.
