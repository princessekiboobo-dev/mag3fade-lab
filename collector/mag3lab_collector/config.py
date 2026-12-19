"""Collector configuration stored on the Windows VPS.

Security rules enforced here:
- The Supabase URL and anon (publishable) key are the only Supabase values
  accepted. A service-role key or secret key is rejected.
- The long-lived collector token is received once from collector-pair and
  stored only in the local config file. It is never printed or logged.
- No broker login or password is stored. The collector attaches to an already
  logged-in MetaTrader 5 terminal with mt5.initialize() and never calls
  mt5.login().
"""

from __future__ import annotations

import base64
import json
import os
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .errors import ConfigError


def default_data_dir() -> Path:
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "Mag3Lab"
    base = os.environ.get("XDG_CONFIG_HOME")
    return (Path(base) if base else Path.home() / ".config") / "mag3lab"


def default_config_path() -> Path:
    return default_data_dir() / "collector.json"


def default_state_db_path(config_path: str | os.PathLike[str] | None = None) -> Path:
    base = Path(config_path).expanduser().parent if config_path else default_data_dir()
    return base / "outbox.sqlite3"


def normalize_supabase_url(value: str) -> str:
    url = (value or "").strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ConfigError("Supabase URL must start with https:// and include a host.")
    if parsed.query or parsed.fragment:
        raise ConfigError("Supabase URL must not include a query string or fragment.")
    return url


def jwt_role(token: str) -> str | None:
    """Return the role claim of a legacy Supabase JWT, or None if not a JWT."""
    parts = (token or "").strip().split(".")
    if len(parts) != 3:
        return None
    try:
        payload = parts[1] + "=" * (-len(parts[1]) % 4)
        decoded = json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
        role = decoded.get("role") if isinstance(decoded, dict) else None
        return str(role) if role is not None else None
    except Exception:
        return None


def ensure_public_key(key: str, name: str = "Supabase anon key") -> str:
    """Accept only a public anon/publishable key; reject secret keys."""
    value = (key or "").strip()
    if not value:
        raise ConfigError(f"{name} is required.")
    role = jwt_role(value)
    if role == "service_role":
        raise ConfigError(
            f"Refusing to use a service-role key as {name}. The collector must only use the public anon key."
        )
    lowered = value.lower()
    if lowered.startswith("sb_secret") or "service_role" in lowered:
        raise ConfigError(
            f"Refusing to use a secret/service-role key as {name}. Use the public anon/publishable key only."
        )
    if any(ch.isspace() for ch in value):
        raise ConfigError(f"{name} must not contain whitespace.")
    return value


@dataclass
class CollectorConfig:
    supabase_url: str
    supabase_anon_key: str
    collector_token: str = ""
    collector_id: str = ""
    collector_name: str = "Mag3Lab Collector"
    mt5_path: str | None = None
    state_db_path: str | None = None
    log_level: str = "INFO"
    poll_seconds: float = 2.0
    snapshot_seconds: float = 5.0
    positions_seconds: float = 3.0
    prices_seconds: float = 10.0
    heartbeat_seconds: float = 10.0
    reconciliation_seconds: float = 60.0
    incremental_seconds: float = 3.0
    backfill_days: int = 90
    backfill_window_hours: int = 72
    backfill_windows_per_cycle: int = 2
    deals_batch_size: int = 150
    max_queue_depth: int = 5000
    http_timeout_seconds: float = 20.0
    deals_overlap_seconds: int = 120

    def validate(self, require_token: bool = True) -> None:
        self.supabase_url = normalize_supabase_url(self.supabase_url)
        self.supabase_anon_key = ensure_public_key(self.supabase_anon_key)
        self.collector_token = (self.collector_token or "").strip().lower()
        if require_token and not self.collector_token:
            raise ConfigError("Collector is not paired: collector_token is missing. Run the pair command first.")
        if self.collector_token and not _is_hex(self.collector_token, 64):
            raise ConfigError("collector_token must be 64 hexadecimal characters.")
        if not self.collector_id:
            raise ConfigError("collector_id is missing. Run the pair command first.")
        self.collector_name = (self.collector_name or "Mag3Lab Collector").strip()[:100] or "Mag3Lab Collector"
        if self.poll_seconds < 0.5:
            raise ConfigError("poll_seconds must be at least 0.5.")
        if self.backfill_days < 0 or self.backfill_days > 3650:
            raise ConfigError("backfill_days must be between 0 and 3650.")
        if self.backfill_window_hours < 1 or self.backfill_window_hours > 24 * 31:
            raise ConfigError("backfill_window_hours must be between 1 and 744.")
        if self.deals_batch_size < 1 or self.deals_batch_size > 500:
            raise ConfigError("deals_batch_size must be between 1 and 500.")
        if self.max_queue_depth < 50:
            raise ConfigError("max_queue_depth must be at least 50.")
        if self.mt5_path is not None and not str(self.mt5_path).strip():
            self.mt5_path = None

    def default_state_path(self, config_path: str | os.PathLike[str] | None = None) -> Path:
        if self.state_db_path:
            return Path(self.state_db_path).expanduser()
        return default_state_db_path(config_path)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CollectorConfig":
        known = {f.name for f in fields(cls)}
        unknown = sorted(set(data) - known)
        if unknown:
            raise ConfigError(f"Unknown config field(s): {', '.join(unknown)}.")
        if not isinstance(data.get("supabase_url"), str) or not isinstance(data.get("supabase_anon_key"), str):
            raise ConfigError("Config must include supabase_url and supabase_anon_key.")
        return cls(**{k: v for k, v in data.items() if k in known})


def _is_hex(value: str, length: int) -> bool:
    return len(value) == length and all(ch in "0123456789abcdef" for ch in value)


def load_config(path: str | os.PathLike[str] | None = None, require_token: bool = True) -> CollectorConfig:
    config_path = Path(path).expanduser() if path else default_config_path()
    if not config_path.exists():
        raise ConfigError(f"Config file not found: {config_path}. Run the pair command first.")
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ConfigError(f"Could not read config file {config_path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ConfigError("Config file must contain a JSON object.")
    config = CollectorConfig.from_dict(raw)
    config.validate(require_token=require_token)
    return config


def save_config(config: CollectorConfig, path: str | os.PathLike[str] | None = None) -> Path:
    config.validate(require_token=bool(config.collector_token))
    config_path = Path(path).expanduser() if path else default_config_path()
    config_path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(config.to_dict(), indent=2, sort_keys=True) + "\n"
    tmp_path = config_path.with_name(config_path.name + ".tmp")
    tmp_path.write_text(payload, encoding="utf-8")
    try:
        os.chmod(tmp_path, 0o600)
    except OSError:
        pass  # Windows ACLs are inherited from the user's profile directory.
    os.replace(tmp_path, config_path)
    return config_path
