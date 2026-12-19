"""Read-only MetaTrader 5 adapter and normalization helpers.

The adapter only READS from the terminal:
- terminal_info(), account_info()
- positions_get(), orders_get()
- history_deals_get(), symbol_info_tick()

It never calls order_send, order_check, or any trading method, and it never
calls mt5.login(): the terminal must already be logged in to the broker by
the operator. No broker password is requested, stored or transmitted.

Time convention: MetaTrader 5 timestamps are converted with
datetime.fromtimestamp(seconds, timezone.utc). MT5 reports terminal/server
clock seconds; no broker server offset is guessed or applied.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Protocol

from .errors import Mt5Error

DEAL_TYPE_NAMES = {
    0: "buy",
    1: "sell",
    2: "balance",
    3: "credit",
    4: "charge",
    5: "repair",
    6: "bonus",
    7: "commission",
    8: "commission_daily",
    9: "commission_monthly",
    10: "commission_agent",
    11: "interest",
    12: "buy_cancel",
    13: "sell_cancel",
    14: "dividend",
    15: "dividend_franked",
    16: "dividend_tax",
}

ENTRY_NAMES = {
    0: "in",
    1: "out",
    2: "inout",
    3: "out_by",
    "in": "in",
    "out": "out",
    "inout": "inout",
    "in_out": "inout",
    "out_by": "out_by",
    "outby": "out_by",
}

ORDER_TYPE_NAMES = {
    0: "buy",
    1: "sell",
    2: "buy_limit",
    3: "sell_limit",
    4: "buy_stop",
    5: "sell_stop",
    6: "buy_stop_limit",
    7: "sell_stop_limit",
    8: "close_by",
}

ORDER_STATE_NAMES = {
    0: "started",
    1: "placed",
    2: "canceled",
    3: "partial",
    4: "filled",
    5: "rejected",
    6: "expired",
}


def _field(obj: Any, name: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _float_or_none(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed != parsed or parsed in (float("inf"), float("-inf")):
        return None
    return parsed


def _float(value: Any, default: float = 0.0) -> float:
    parsed = _float_or_none(value)
    return default if parsed is None else parsed


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def to_iso(value: Any) -> str | None:
    """Convert an MT5 epoch timestamp / datetime to an ISO-8601 UTC string."""
    if value is None or value == "":
        return None
    try:
        if isinstance(value, datetime):
            dt = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        numeric = float(value)
        if numeric != numeric or numeric <= 0:
            return None
        seconds = numeric / 1000.0 if numeric > 1e11 else numeric
        return (
            datetime.fromtimestamp(seconds, tz=timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def to_jsonable(value: Any) -> Any:
    """Recursively convert MT5 namedtuples/datetimes to JSON-safe values."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else None
    if isinstance(value, datetime):
        return to_iso(value)
    if isinstance(value, bytes):
        return value.hex()
    if hasattr(value, "_asdict"):
        try:
            return {str(k): to_jsonable(v) for k, v in value._asdict().items() if not str(k).startswith("_")}
        except Exception:
            return str(value)
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [to_jsonable(v) for v in value]
    return str(value)


def _mapped_name(mapping: dict[Any, str], value: Any, fallback: str) -> str:
    if isinstance(value, str):
        key = value.strip().lower().replace(" ", "_").replace("-", "_")
        if key in mapping:
            return mapping[key]
        return key or fallback
    if isinstance(value, bool):
        return fallback
    return mapping.get(_int(value, -999999), fallback)


def deal_type_name(value: Any) -> str:
    return _mapped_name(DEAL_TYPE_NAMES, value, "unknown")


def entry_name(value: Any) -> str:
    if isinstance(value, str):
        mapped = ENTRY_NAMES.get(value.strip().lower())
        if mapped:
            return mapped
        return "unknown"
    return ENTRY_NAMES.get(_int(value, -999999), "unknown")


def position_type_name(value: Any) -> str:
    if isinstance(value, str):
        lowered = value.strip().lower()
        return lowered if lowered in ("buy", "sell") else "unknown"
    return {0: "buy", 1: "sell"}.get(_int(value, -999999), "unknown")


def order_type_name(value: Any) -> str:
    return _mapped_name(ORDER_TYPE_NAMES, value, "unknown")


def order_state_name(value: Any) -> str:
    return _mapped_name(ORDER_STATE_NAMES, value, "unknown")


def normalize_deal(row: Any) -> dict[str, Any]:
    return {
        "ticket": _int(_field(row, "ticket"), 0),
        "order_ticket": _field(row, "order"),
        "position_id": _int(_field(row, "position_id"), 0),
        "symbol": _text(_field(row, "symbol")),
        "type": deal_type_name(_field(row, "type")),
        "entry": entry_name(_field(row, "entry")),
        "volume": _float(_field(row, "volume")),
        "price": _float(_field(row, "price")),
        "profit": _float(_field(row, "profit")),
        "commission": _float(_field(row, "commission")),
        "swap": _float(_field(row, "swap")),
        "fee": _float(_field(row, "fee")),
        "magic": _int(_field(row, "magic"), 0),
        "comment": _text(_field(row, "comment")),
        "time": to_iso(_field(row, "time")),
        "raw": to_jsonable(row),
    }


def normalize_position(row: Any) -> dict[str, Any]:
    return {
        "ticket": _int(_field(row, "ticket"), 0),
        "symbol": _text(_field(row, "symbol")) or "",
        "type": position_type_name(_field(row, "type")),
        "volume": _float(_field(row, "volume")),
        "price_open": _float(_field(row, "price_open")),
        "price_current": _float(_field(row, "price_current")),
        "sl": _float_or_none(_field(row, "sl")),
        "tp": _float_or_none(_field(row, "tp")),
        "profit": _float(_field(row, "profit")),
        "swap": _float(_field(row, "swap")),
        "commission": _float(_field(row, "commission")),
        "magic": _int(_field(row, "magic"), 0),
        "comment": _text(_field(row, "comment")),
        "time": to_iso(_field(row, "time")),
        "raw": to_jsonable(row),
    }


def normalize_order(row: Any) -> dict[str, Any]:
    position_id = _field(row, "position_id")
    return {
        "ticket": _int(_field(row, "ticket"), 0),
        "position_id": _int(position_id, 0) if position_id is not None else None,
        "symbol": _text(_field(row, "symbol")) or "",
        "type": order_type_name(_field(row, "type")),
        "volume_initial": _float(_field(row, "volume_initial")),
        "volume_current": _float(_field(row, "volume_current")),
        "price_open": _float(_field(row, "price_open")),
        "sl": _float_or_none(_field(row, "sl")),
        "tp": _float_or_none(_field(row, "tp")),
        "state": order_state_name(_field(row, "state")),
        "magic": _int(_field(row, "magic"), 0),
        "comment": _text(_field(row, "comment")),
        "setup_time": to_iso(_field(row, "time_setup")),
        "raw": to_jsonable(row),
    }


def normalize_tick(symbol: str, row: Any) -> dict[str, Any]:
    bid = _float_or_none(_field(row, "bid"))
    ask = _float_or_none(_field(row, "ask"))
    spread = None
    if bid is not None and ask is not None:
        spread = max(0.0, ask - bid)
    return {
        "symbol": symbol,
        "bid": bid,
        "ask": ask,
        "last": _float_or_none(_field(row, "last")),
        "spread": spread,
        "time": to_iso(_field(row, "time")),
        "raw": to_jsonable(row),
    }


def normalize_account(row: Any) -> dict[str, Any]:
    return {
        "login": _int(_field(row, "login"), 0),
        "server": _text(_field(row, "server")) or "",
        "company": _text(_field(row, "company")),
        "name": _text(_field(row, "name")),
        "currency": (_text(_field(row, "currency")) or "USD").upper(),
        "leverage": _int(_field(row, "leverage"), 0) or None,
        "balance": _float(_field(row, "balance")),
        "equity": _float(_field(row, "equity")),
        "profit": _float(_field(row, "profit")),
        "credit": _float(_field(row, "credit")),
        "margin": _float_or_none(_field(row, "margin")),
        "margin_free": _float_or_none(_field(row, "margin_free")),
        "margin_level": _float_or_none(_field(row, "margin_level")),
        "raw": to_jsonable(row),
    }


class Mt5Reader(Protocol):
    """Read-only interface used by the runner and by test fakes."""

    def connect(self) -> bool: ...
    def close(self) -> None: ...
    def terminal_connected(self) -> bool: ...
    def account_info(self) -> dict[str, Any] | None: ...
    def positions(self) -> list[dict[str, Any]]: ...
    def orders(self) -> list[dict[str, Any]]: ...
    def history_deals(self, start: datetime, end: datetime) -> list[dict[str, Any]]: ...
    def tick(self, symbol: str) -> dict[str, Any] | None: ...


class RealMt5Reader:
    """Thin read-only wrapper around the MetaTrader5 Python package."""

    def __init__(self, mt5_path: str | None = None, module: Any = None):
        self.mt5_path = mt5_path
        self._mt5 = module
        self._initialized = False

    def _load(self) -> Any:
        if self._mt5 is None:
            try:
                import MetaTrader5 as mt5  # type: ignore[import-not-found]
            except ImportError as exc:
                raise Mt5Error(
                    "The MetaTrader5 Python package is not installed. Install it on Windows with: pip install MetaTrader5"
                ) from exc
            self._mt5 = mt5
        return self._mt5

    def last_error(self) -> str:
        if self._mt5 is None:
            return "MetaTrader5 is not loaded."
        try:
            err = self._mt5.last_error()
            if isinstance(err, (tuple, list)) and len(err) >= 2:
                return f"{err[0]}: {err[1]}"
            return str(err)
        except Exception:
            return "unknown MT5 error"

    def connect(self) -> bool:
        mt5 = self._load()
        kwargs: dict[str, Any] = {}
        if self.mt5_path:
            kwargs["path"] = str(self.mt5_path)
        try:
            # Deliberately no login/password/server arguments: attach to the
            # terminal that the operator has already logged in to.
            ok = mt5.initialize(**kwargs)
        except Exception as exc:
            raise Mt5Error(f"Could not initialize MetaTrader 5: {exc}") from exc
        self._initialized = bool(ok)
        if not ok:
            raise Mt5Error(
                f"MetaTrader 5 initialize() failed ({self.last_error()}). "
                "Start the standard MT5 terminal, log in to the broker account, and keep the terminal running."
            )
        return True

    def close(self) -> None:
        if self._mt5 is not None and self._initialized:
            try:
                self._mt5.shutdown()
            except Exception:
                pass
        self._initialized = False

    def terminal_connected(self) -> bool:
        if self._mt5 is None:
            return False
        try:
            info = self._mt5.terminal_info()
        except Exception:
            return False
        if info is None:
            return False
        return bool(_field(info, "connected", True))

    def account_info(self) -> dict[str, Any] | None:
        mt5 = self._load()
        try:
            row = mt5.account_info()
        except Exception as exc:
            raise Mt5Error(f"Could not read MT5 account info: {exc}") from exc
        return normalize_account(row) if row is not None else None

    def positions(self) -> list[dict[str, Any]]:
        mt5 = self._load()
        try:
            rows = mt5.positions_get()
        except Exception as exc:
            raise Mt5Error(f"Could not read MT5 positions: {exc}") from exc
        if rows is None:
            raise Mt5Error(f"MT5 positions_get() failed ({self.last_error()}).")
        return [normalize_position(row) for row in rows]

    def orders(self) -> list[dict[str, Any]]:
        mt5 = self._load()
        try:
            rows = mt5.orders_get()
        except Exception as exc:
            raise Mt5Error(f"Could not read MT5 orders: {exc}") from exc
        if rows is None:
            return []
        return [normalize_order(row) for row in rows]

    def history_deals(self, start: datetime, end: datetime) -> list[dict[str, Any]]:
        mt5 = self._load()
        try:
            rows = mt5.history_deals_get(start, end)
        except Exception as exc:
            raise Mt5Error(f"Could not read MT5 deal history: {exc}") from exc
        if rows is None:
            # MT5 returns None when a window has no history; treat it as empty.
            return []
        return [normalize_deal(row) for row in rows]

    def tick(self, symbol: str) -> dict[str, Any] | None:
        mt5 = self._load()
        try:
            row = mt5.symbol_info_tick(symbol)
        except Exception:
            return None
        return normalize_tick(symbol, row) if row is not None else None
