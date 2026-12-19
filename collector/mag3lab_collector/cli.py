"""Command line interface for the Mag3Lab collector.

Commands:
  pair    Exchange a one-time pairing code and save the collector config.
  run     Start the read-only collection loop.
  status  Show local config / outbox state (no network call).
  doctor  Test the terminal, config and a direct heartbeat.
  version Print the collector version.
"""

from __future__ import annotations

import argparse
import getpass
import json
import logging
import socket
import sys
from pathlib import Path
from typing import Any

from .api import CollectorApi
from .config import (
    CollectorConfig,
    ConfigError,
    default_config_path,
    ensure_public_key,
    load_config,
    normalize_supabase_url,
    save_config,
)
from .errors import ApiError, CollectorAuthError, ConfigError as _ConfigError, Mt5Error, PairingError
from .logging_setup import setup_logging
from .mt5_adapter import RealMt5Reader
from .pairing import pair_collector
from .runner import CollectorRunner
from .state import OutboxStore
from .version import VERSION


def _print(message: str = "") -> None:
    print(message, flush=True)


def _prompt(label: str, secret: bool = False) -> str:
    try:
        return getpass.getpass(f"{label}: ") if secret else input(f"{label}: ")
    except (EOFError, KeyboardInterrupt):
        raise ConfigError("Input cancelled.")


def cmd_pair(args: argparse.Namespace) -> int:
    config_path = Path(args.config).expanduser() if args.config else default_config_path()
    try:
        url = args.url or _prompt("Supabase URL (https://<project-ref>.supabase.co)")
        anon_key = args.anon_key or _prompt("Supabase anon (publishable) key")
        code = args.code or _prompt("One-time pairing code (XXXX-XXXX)")
        name = args.name
        if not name:
            default_name = socket.gethostname() or "Mag3Lab Collector"
            if args.no_prompt:
                name = default_name
            else:
                entered = _prompt(f"Collector name [{default_name}]").strip()
                name = entered or default_name

        url = normalize_supabase_url(url)
        anon_key = ensure_public_key(anon_key)
    except ConfigError as exc:
        _print(f"Configuration error: {exc}")
        return 1

    try:
        result = pair_collector(
            supabase_url=url,
            supabase_anon_key=anon_key,
            pairing_code=code,
            collector_name=name,
            hostname=socket.gethostname(),
            platform="windows" if sys.platform.startswith("win") else sys.platform,
            version=VERSION,
            timeout=20.0,
        )
    except PairingError as exc:
        _print(f"Pairing failed [{exc.code}]: {exc.message}")
        _print("Generate a fresh pairing code in Connections & Settings and try again within 10 minutes.")
        return 1

    mt5_path = args.mt5_path or None
    config = CollectorConfig(
        supabase_url=url,
        supabase_anon_key=anon_key,
        collector_token=result["collector_token"],
        collector_id=result["collector_id"],
        collector_name=name,
        mt5_path=mt5_path,
        backfill_days=int(args.backfill_days) if args.backfill_days is not None else 90,
    )
    try:
        saved_to = save_config(config, config_path)
    except ConfigError as exc:
        _print(f"Paired, but the config could not be saved: {exc}")
        return 1
    _print("Pairing successful.")
    _print(f"Collector id : {result['collector_id']}")
    _print(f"Token prefix : {result['token_prefix']}… (full token saved locally only)")
    _print(f"Config file  : {saved_to}")
    _print("Next: start the collector on this VPS while MetaTrader 5 is running and logged in.")
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    config_path = Path(args.config).expanduser() if args.config else default_config_path()
    try:
        config = load_config(config_path, require_token=True)
    except ConfigError as exc:
        _print(f"Configuration error: {exc}")
        return 1

    logger = setup_logging(config_path.parent / "collector.log", config.log_level, console=not args.quiet)
    try:
        store = OutboxStore(config.default_state_path(config_path))
    except Exception as exc:
        logger.error("Could not open local state database: %s", exc)
        return 1
    api = CollectorApi(
        config.supabase_url,
        config.supabase_anon_key,
        config.collector_token,
        timeout=config.http_timeout_seconds,
    )
    reader = RealMt5Reader(mt5_path=config.mt5_path)
    runner = CollectorRunner(config, reader, api, store, logger=logger)
    logger.info(
        "Mag3Lab Collector %s starting. collector_id=%s supabase=%s backfill_days=%s queue=%s",
        VERSION,
        config.collector_id,
        config.supabase_url,
        config.backfill_days,
        store.queue_depth(),
    )
    logger.info("Mode: READ-ONLY. No login, order or trade-modification calls exist in this collector.")
    code = 0
    try:
        code = runner.run_forever()
    except KeyboardInterrupt:
        logger.info("Stopped by operator.")
    finally:
        store.close()
    return code


def cmd_status(args: argparse.Namespace) -> int:
    config_path = Path(args.config).expanduser() if args.config else default_config_path()
    try:
        config = load_config(config_path, require_token=False)
    except ConfigError as exc:
        _print(f"Configuration: {exc}")
        return 1
    info: dict[str, Any] = {
        "config_file": str(config_path),
        "paired": bool(config.collector_token),
        "collector_id": config.collector_id or None,
        "collector_name": config.collector_name,
        "supabase_url": config.supabase_url,
        "token_prefix": config.collector_token[:8] + "…" if config.collector_token else None,
        "mt5_path": config.mt5_path,
        "backfill_days": config.backfill_days,
    }
    state_path = config.default_state_path(config_path)
    if state_path.exists():
        try:
            store = OutboxStore(state_path)
            info.update(
                {
                    "state_db": str(state_path),
                    "queue_depth": store.queue_depth(),
                    "dead_letters": store.dead_letter_count(),
                    "backfill_done": store.get_kv("backfill_done", "0") == "1",
                    "account_linked_id": store.get_kv("account_linked_id"),
                    "last_heartbeat_ms": store.get_kv("last_heartbeat_ms"),
                }
            )
            recent = [dict(row) for row in store.recent_dead_letters(3)]
            if recent:
                info["recent_dead_letters"] = recent
            store.close()
        except Exception as exc:
            info["state_error"] = str(exc)
    else:
        info["state_db"] = f"not created yet ({state_path})"
    _print(json.dumps(info, indent=2))
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    config_path = Path(args.config).expanduser() if args.config else default_config_path()
    try:
        config = load_config(config_path, require_token=True)
    except ConfigError as exc:
        _print(f"Configuration error: {exc}")
        return 1
    reader = RealMt5Reader(mt5_path=config.mt5_path)
    try:
        reader.connect()
    except Mt5Error as exc:
        _print(f"MT5: FAILED - {exc}")
        return 1
    try:
        connected = reader.terminal_connected()
        account = reader.account_info() if connected else None
        _print(f"MT5 terminal connected : {connected}")
        if account:
            _print(
                f"MT5 account            : {account.get('login')} · {account.get('server')} · "
                f"{account.get('currency')} · leverage {account.get('leverage')}"
            )
            _print(f"Balance / equity       : {account.get('balance')} / {account.get('equity')}")
        api = CollectorApi(
            config.supabase_url,
            config.supabase_anon_key,
            config.collector_token,
            timeout=config.http_timeout_seconds,
        )
        response = api.heartbeat(
            {
                "status": "connected" if connected and account else "error",
                "terminal_connected": bool(connected),
                "local_queue_depth": 0,
                "last_error": None if connected and account else "Doctor check: terminal or account not available.",
                "collector_version": VERSION,
            }
        )
        _print(f"Pairing / heartbeat    : OK (collector {response.get('collector_id')}, account {response.get('account_id')})")
        if not connected:
            return 1
        if not account:
            _print("MT5 account info is unavailable. Make sure the terminal is logged in.")
            return 1
        return 0
    except CollectorAuthError as exc:
        _print(f"Pairing / heartbeat    : FAILED - {exc}")
        _print("Generate a new pairing code in Connections & Settings and pair again.")
        return 2
    except ApiError as exc:
        _print(f"Pairing / heartbeat    : FAILED - {exc.message}")
        return 1
    except Mt5Error as exc:
        _print(f"MT5 read               : FAILED - {exc}")
        return 1
    finally:
        reader.close()


def cmd_version(_args: argparse.Namespace) -> int:
    _print(VERSION)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mag3lab-collector",
        description="Mag3Lab read-only MetaTrader 5 collector. It never places, modifies or closes trades.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    pair = sub.add_parser("pair", help="Pair this collector with a one-time code from Mag3Lab Settings.")
    pair.add_argument("--config", help="Path to collector.json (default: %%LOCALAPPDATA%%\\Mag3Lab\\collector.json).")
    pair.add_argument("--url", help="Supabase project URL, e.g. https://<ref>.supabase.co")
    pair.add_argument("--anon-key", help="Supabase public anon/publishable key (never a service-role key).")
    pair.add_argument("--code", help="One-time pairing code (XXXX-XXXX).")
    pair.add_argument("--name", help="Collector name shown in Mag3Lab.")
    pair.add_argument("--mt5-path", help="Optional path to terminal64.exe if auto-detection fails.")
    pair.add_argument("--backfill-days", type=int, default=None, help="Days of deal history to backfill (default 90).")
    pair.add_argument("--no-prompt", action="store_true", help="Use the hostname as the collector name without asking.")
    pair.set_defaults(func=cmd_pair)

    run = sub.add_parser("run", help="Run the read-only collection loop.")
    run.add_argument("--config", help="Path to collector.json.")
    run.add_argument("--quiet", action="store_true", help="Log to file only, not to the console.")
    run.set_defaults(func=cmd_run)

    status = sub.add_parser("status", help="Show local configuration and outbox state.")
    status.add_argument("--config", help="Path to collector.json.")
    status.set_defaults(func=cmd_status)

    doctor = sub.add_parser("doctor", help="Check MT5, the terminal and the collector pairing.")
    doctor.add_argument("--config", help="Path to collector.json.")
    doctor.set_defaults(func=cmd_doctor)

    version = sub.add_parser("version", help="Print the collector version.")
    version.set_defaults(func=cmd_version)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except KeyboardInterrupt:
        _print("Cancelled.")
        return 130
    except _ConfigError as exc:
        _print(f"Configuration error: {exc}")
        return 1
    except Exception as exc:  # pragma: no cover - top-level safety net
        logging.getLogger("mag3lab_collector").exception("Unexpected error")
        _print(f"Unexpected error: {exc}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
