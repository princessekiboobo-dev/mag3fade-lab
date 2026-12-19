# Collector setup (Windows VPS)

This guide installs the read-only Mag3Lab Collector on the Windows VPS that runs your standard MetaTrader 5 terminal.

## Before you start

- The VPS has the **standard MetaTrader 5 terminal** installed (not a broker-branded copy requirement), with your Exness account logged in and the terminal left running.
- Python **3.10 or newer (64-bit)** is installed from <https://www.python.org/downloads/> with **"Add python.exe to PATH"** ticked. Verify in PowerShell: `python --version`.
- You can sign in to Mag3Lab in a browser.
- You have the Supabase anon (publishable) key. Copy `NEXT_PUBLIC_SUPABASE_ANON_KEY` from Vercel → Project Settings → Environment Variables or Supabase Dashboard → Project Settings → API. **Never use a service-role key or `sb_secret_...` key.**

The collector never asks for your broker login or password and never places, modifies or closes trades.

## Step 1 — Generate a pairing code

1. Open Mag3Lab → **Connections & Settings**.
2. Under **Pair a collector**, optionally enter a label such as `Exness VPS`.
3. Click **Generate pairing code**. Copy the `XXXX-XXXX` code. It is valid for 10 minutes, works once, and is shown only once. Generating another code cancels older unused codes.

## Step 2 — Download and extract

Click **Download collector ZIP** on the same page (or use `https://<your-domain>/downloads/mag3lab-collector.zip`). On the VPS, extract it to a temporary folder, for example:

```text
C:\Temp\mag3lab-collector\
  install-collector.ps1
  uninstall-collector.ps1
  build-exe.ps1
  README.md
  requirements.txt
  pyproject.toml
  run-collector.bat
  pair-collector.bat
  doctor-collector.bat
  mag3lab_collector\
```

## Step 3 — Run the installer

Open PowerShell in the extracted folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-collector.ps1
```

Useful parameters:

```powershell
# Install to a custom folder, backfill 180 days:
powershell -ExecutionPolicy Bypass -File .\install-collector.ps1 -InstallDir "D:\Mag3Lab" -BackfillDays 180

# Install and register the logon scheduled task:
powershell -ExecutionPolicy Bypass -File .\install-collector.ps1 -RegisterTask

# Pair later (after the installer):
powershell -ExecutionPolicy Bypass -File .\install-collector.ps1 -SkipPair
& "$env:LOCALAPPDATA\Mag3Lab\pair-collector.bat"
```

The installer:

1. Checks for Python 3.10+.
2. Copies the collector to `%LOCALAPPDATA%\Mag3Lab\app` (or `-InstallDir`).
3. Creates an isolated virtual environment in `.venv` and installs the `MetaTrader5` Python package.
4. Writes `run-collector.bat`, `pair-collector.bat`, `doctor-collector.bat`, `status-collector.bat`.
5. Starts the pairing wizard. Enter:
   - **Supabase URL:** `https://bdjudsmllbuedymnpvza.supabase.co`
   - **Supabase anon key:** the public anon key from above.
   - **Pairing code:** the one-time code from Step 1.
   - **Collector name:** press Enter to accept the VPS hostname.
6. With `-RegisterTask`, registers and starts a scheduled task named `Mag3LabCollector` at logon.

Success prints the collector id, token prefix (never the full token) and config path. The full token is saved only in `%LOCALAPPDATA%\Mag3Lab\collector.json`.

## Step 4 — Check the terminal and pairing

Make sure the standard MT5 terminal is running and logged in to your Exness account, then run:

```powershell
& "$env:LOCALAPPDATA\Mag3Lab\doctor-collector.bat"
```

Expected output includes `MT5 terminal connected : True`, account login/server/currency, and `Pairing / heartbeat : OK`. If `MT5 initialize()` fails, open the terminal and log in; if the path is non-standard, add `"mt5_path": "C:\\Program Files\\MetaTrader 5\\terminal64.exe"` to `collector.json` or pass `--mt5-path` to `pair-collector.bat`.

## Step 5 — Start collection

```powershell
& "$env:LOCALAPPDATA\Mag3Lab\run-collector.bat"
```

Leave the window open. For automatic start at logon, use `-RegisterTask` as shown above; if scheduled-task registration is blocked for a standard user, run the installer from an elevated PowerShell or register the task manually with `schtasks` / Task Scheduler pointing to `run-collector.bat` in the install folder.

`status-collector.bat` prints local queue depth, backfill state and dead letters without network access. Logs are in `%LOCALAPPDATA%\Mag3Lab\collector.log` (UTC timestamps, rotated 2 MB × 3).

## Step 6 — Confirm in Mag3Lab

Refresh **Connections & Settings** and **Live Monitor**. After the first account snapshot the account appears with login, broker server, currency and leverage. The collector shows **Connected** when heartbeat and snapshot are current. The first run backfills up to 90 days of deal history (`-BackfillDays` / `backfill_days`), queued in 72-hour windows; the collector reports `Synchronising` until backfill completes.

## How data moves

| Data | Default cadence | Edge Function | Notes |
| --- | --- | --- | --- |
| Account snapshot | 5 s | `collector-account` | Upserts account, stores snapshot keyed by captured_at. First data creates the account and links `accounts.collector_id`. |
| Positions / active orders | 3 s | `collector-positions` | Full snapshot; missing tickets are marked closed; new positions can raise an in-app alert. |
| Deals | 3 s incremental; 90-day backfill once | `collector-deals` | Overlap 120 s; local + server dedupe by ticket; backfill skips trade-closed alerts. |
| Price observations | 10 s for open-position symbols | `collector-prices` | Bid/ask/last/spread samples. |
| Collector events | on change | `collector-events` | `mt5_disconnected`, `mt5_reconnected`, `sync_failure`, `collector_error`, `backfill_complete`. Critical events become alerts. |
| Heartbeat | 10 s (direct, not queued) | `collector-heartbeat` | Terminal state, queue depth, latency, version, last error. |
| Reconciliation | 60 s after account linked | `collector-reconciliation` | Compares terminal open tickets with server; drift emits `sync_failure` and requests a fresh snapshot next cycle. |

Offline behaviour: every batch is written to the SQLite outbox before sending. Retryable errors keep FIFO order with backoff up to 60 s; non-retryable validation errors go to dead letters and are logged. If the token is revoked, the collector stops with exit code 2.

## Pairing again / moving to another account

- Token revoked or collector replaced: generate a new code in Settings, run `pair-collector.bat`, enter the values, then restart the collector.
- Moving to another MT5 account: log the terminal in to the new account, pair again (new collector token), and start. The first snapshot registers the new account and unlinks the old account from this collector; historical data for each account stays separate.
- Do not copy `collector.json` between VPSs; pair each VPS separately.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Mag3Lab\uninstall-collector.ps1"
```

Add `-RemoveData` to delete `collector.json`, the local queue and logs. Revoke the collector in Mag3Lab → Connections & Settings afterwards so its token stops working immediately.

## Optional EXE build (untested)

`build-exe.ps1` is an optional PyInstaller build helper. It was **not built or tested** in this project. Use the Python installer above unless you specifically need a standalone EXE; if you build one, test it on the VPS with `doctor` before relying on it.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `invalid_or_expired_code` | Generate a new code; use it within 10 minutes via `pair-collector.bat`. |
| `Collector authentication failed` in log | Token revoked/replaced. Pair again and restart. |
| `MT5 terminal is not connected` event | Start the terminal and log in; keep it running. Check `doctor-collector.bat`. |
| Queue grows | Check internet access and Supabase status. Queue survives restarts. `status-collector.bat` shows local state. |
| PowerShell blocks the script | Use `powershell -ExecutionPolicy Bypass -File .\install-collector.ps1` as shown. |
| No account appears | Run `doctor-collector.bat`; confirm heartbeat OK, then check the log for outbox errors. |

## Tests and limits

- Collector unit tests: `python3 -m pytest collector/tests -q` (uses a fake MT5 adapter; no Windows or MetaTrader needed). They cover pairing/config key rejection, outbox FIFO/retry/dead-letter, MT5 normalization, fake read-only terminal, backfill, disconnect/reconnect, reconciliation drift and token revocation.
- Real MT5, the PowerShell installer and the scheduled task are not exercised by automated tests in this repository.
- Timestamps use the MT5 terminal clock seconds converted with UTC; no broker server offset is guessed. If your broker server clock is not UTC, timestamps carry the same clock reading labelled UTC.
