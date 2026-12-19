# Mag3Lab Collector (Windows VPS, read-only)

The Mag3Lab Collector reads your MetaTrader 5 account, open positions, orders and deal history from a **running, already logged-in standard MT5 terminal** and sends them to your private Mag3Lab Supabase project.

It is **read-only by design**:

- It never places, modifies or closes trades or orders.
- It never calls `mt5.login()` and never asks for your broker login or password.
- It never accepts or stores a Supabase service-role key. It uses only the public anon key for the one-time pairing exchange, then its own 64-character collector token.
- The token is stored only on the VPS and in the database as a SHA-256 hash.

## Requirements on the VPS

- Windows 10/11 or Windows Server 2019+ (64-bit).
- The standard MetaTrader 5 terminal installed, with your Exness account already logged in and the terminal left running.
- Python 3.10 or newer (64-bit) from [python.org](https://www.python.org/downloads/), with **"Add python.exe to PATH"** ticked.
- Internet access to your Supabase project.

## Install (5 steps)

1. In Mag3Lab, open **Connections & Settings** and click **Generate pairing code**. Copy the code (format `XXXX-XXXX`). It expires in 10 minutes and works once.
2. Download `mag3lab-collector.zip` from the same page and extract it to a temporary folder, for example `C:\Temp\mag3lab-collector`.
3. Open **PowerShell** in the extracted `mag3lab-collector` folder and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-collector.ps1
   ```

   The installer copies the collector to `%LOCALAPPDATA%\Mag3Lab`, creates an isolated Python environment there, installs the MetaTrader5 package, and starts the pairing wizard. Enter:
   - Supabase URL: `https://<project-ref>.supabase.co` (for Mag3Lab: `https://bdjudsmllbuedymnpvza.supabase.co`)
   - Supabase anon (publishable) key: copy `NEXT_PUBLIC_SUPABASE_ANON_KEY` from the Vercel project environment variables or Supabase Dashboard → Project Settings → API. Never use a service-role or `sb_secret_...` key.
   - Pairing code: the one-time code from step 1.
   - Collector name: press Enter to accept the VPS hostname.
4. Start the standard MetaTrader 5 terminal and log in to your Exness account (if it is not already running). Keep the terminal running.
5. Check the setup and start collection:

   ```powershell
   & "$env:LOCALAPPDATA\Mag3Lab\doctor-collector.bat"
   & "$env:LOCALAPPDATA\Mag3Lab\run-collector.bat"
   ```

   To start automatically at Windows logon, run the installer again from the extracted folder with `-RegisterTask`:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-collector.ps1 -SkipPair -RegisterTask
   ```

   The scheduled task can also be created from an elevated PowerShell if registration is blocked for a standard user.

After the first snapshot, the account appears in **Connections & Settings** and **Live Monitor**. The collector backfills up to 90 days of deal history on first run (`-BackfillDays 90` by default; change with the installer parameter or `backfill_days` in `collector.json`).

## Files and commands

Installed under `%LOCALAPPDATA%\Mag3Lab`:

| File | Purpose |
| --- | --- |
| `collector.json` | Supabase URL, public anon key, collector id and collector token. Keep it private to the VPS user. |
| `outbox.sqlite3` | Local FIFO queue, cursors, seen deal tickets and dead letters. Safe to keep across restarts. |
| `collector.log` | Rotating log (2 MB × 3), UTC timestamps. Never contains the collector token. |
| `run-collector.bat` | Start the collection loop. |
| `doctor-collector.bat` | Test MT5, account info and a direct heartbeat to Supabase. |
| `status-collector.bat` | Show local pairing/queue status without network access. |
| `pair-collector.bat` | Pair again with a new one-time code. |

Manual commands using the installed environment:

```powershell
$env:PYTHONPATH = "$env:LOCALAPPDATA\Mag3Lab\app"
& "$env:LOCALAPPDATA\Mag3Lab\.venv\Scripts\python.exe" -m mag3lab_collector doctor --config "$env:LOCALAPPDATA\Mag3Lab\collector.json"
& "$env:LOCALAPPDATA\Mag3Lab\.venv\Scripts\python.exe" -m mag3lab_collector status --config "$env:LOCALAPPDATA\Mag3Lab\collector.json"
```

If MetaTrader 5 is installed in a non-standard location and auto-detection fails, add `"mt5_path": "C:\\Program Files\\MetaTrader 5\\terminal64.exe"` to `collector.json` or pass `--mt5-path` to `pair`. The path is only used by `mt5.initialize(path=...)`; no credentials are involved.

## How it works

- **Account snapshots** are queued every 5 seconds (default) with balance, equity, margin and currency.
- **Open positions and active orders** are sent as a full snapshot every 3 seconds. The server upserts present tickets and marks missing tickets as closed.
- **Deals** are backfilled once over the configured number of days with `is_backfill=true` (no trade-closed alerts for old deals), then polled incrementally with a 2-minute overlap. Tickets are deduplicated locally and by the server's `(account_id, ticket)` unique key.
- **Price observations** (bid/ask/last) are sampled for symbols with open positions every 10 seconds.
- **Heartbeats** are sent directly every 10 seconds with terminal state, local queue depth, latency and version.
- **Outbox**: every batch is stored in SQLite first and removed only after Supabase accepts it. Retryable failures (network, HTTP 429/5xx, HTTP 409 before the account is linked) keep FIFO order with exponential backoff up to 60 seconds. Validation failures (HTTP 400/422) go to dead letters and are logged; other batches continue.
- **Reconciliation** compares terminal open tickets with the server every 60 seconds once the account is linked. On a mismatch it raises a `sync_failure` event and sends a fresh position snapshot on the next cycle.
- **Revoked token**: any HTTP 401/403 stops the collector with exit code 2 and a clear log message. Generate a new pairing code in Settings, pair again, and start it again.
- **Time convention**: MT5 epochs are converted with UTC via `datetime.fromtimestamp(..., timezone.utc)`. MT5 reports terminal/server clock seconds; no broker server offset is guessed. Timestamps therefore use the MT5 clock reading tagged as UTC.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `MetaTrader5 initialize() failed` | Start the standard MT5 terminal, log in to the account, keep the terminal open, then run `doctor-collector.bat`. If needed set `mt5_path` in `collector.json`. |
| `invalid_or_expired_code` during pairing | Generate a new code in Settings and run `pair-collector.bat` within 10 minutes. |
| `Collector authentication failed` in the log | The token was revoked or replaced. Pair again with a new code. |
| Queue depth keeps growing | Check internet access to `https://<project-ref>.supabase.co` and the log for retryable errors. The queue survives restarts. |
| No account appears in Mag3Lab | Run `doctor-collector.bat`. The first account snapshot creates the account. The pairing browser page must show an active collector. |
| Broker clock differs from UTC | Timestamps reflect the MT5 terminal clock tagged as UTC. Verify candle/session alignment if your broker's server time is not UTC. |

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Mag3Lab\uninstall-collector.ps1"
```

Add `-RemoveData` to delete `collector.json`, the local queue and logs. Then revoke the collector in **Connections & Settings** so its token stops working immediately.

## Optional EXE build (untested)

`build-exe.ps1` is an optional starting point for a PyInstaller one-file build on Windows. It is **not built or tested** by this project. The supported path is the Python installer above.

## Tests

From the repository root (on any OS; the MetaTrader5 package is not needed for tests because a fake adapter is used):

```bash
python3 -m pytest collector/tests -q
```

Tests cover pairing/config safety, outbox FIFO/retry/dead-letter behaviour, MT5 normalization and a fake read-only MT5 adapter, and the collector cycle including backfill, disconnect/reconnect events, reconciliation drift and token revocation. They do not test a real Windows MetaTrader 5 terminal.
