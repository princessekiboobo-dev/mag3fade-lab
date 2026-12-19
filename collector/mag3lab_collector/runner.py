"""Collector service loop: sample MT5, queue to SQLite outbox, drain to Edge Functions.

Design properties:
- Sampling is throttled per data type (snapshot, positions, prices, deals).
- Every queued batch lives in a FIFO SQLite outbox and is removed only after
  the Edge Function returns ok, so short network outages do not lose samples.
- Retryable failures (network, 5xx, 429, 409) retry with exponential backoff
  and preserve order. Validation failures (400/422) are dead-lettered and
  logged so one bad batch cannot block the queue.
- Invalid/revoked collector token stops the service (CollectorAuthError).
- History backfill marks is_backfill=true so the server does not raise
  trade-closed alerts for old deals.
- Reconciliation compares terminal open tickets with the server every
  reconciliation interval and requests a fresh snapshot on drift.
"""

from __future__ import annotations

import json
import logging
import math
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .api import CollectorApi
from .config import CollectorConfig
from .errors import ApiError, CollectorAuthError, Mt5Error
from .mt5_adapter import Mt5Reader, to_iso
from .state import OutboxStore
from .version import VERSION

MAX_ITEMS_PER_BATCH_ARRAY = 1000
EVENT_THROTTLE_MS = 300_000
DRAIN_BATCHES = 20
DEAD_LETTER_LOG_EVERY = 1


def _naive_utc(ms: int) -> datetime:
    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).replace(tzinfo=None)


def _finite(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _chunks(items: list[Any], size: int) -> list[list[Any]]:
    return [items[i : i + size] for i in range(0, len(items), size)] or []


def _parse_iso_ms(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.tzinfo is not None and parsed.timestamp() > 0
    except ValueError:
        return False


def valid_deal(deal: Any) -> bool:
    if not isinstance(deal, dict):
        return False
    try:
        ticket = int(deal.get("ticket") or 0)
        position_id = int(deal.get("position_id") or 0)
    except (TypeError, ValueError):
        return False
    return (
        ticket > 0
        and position_id >= 0
        and bool(deal.get("type"))
        and _finite(deal.get("volume"))
        and _finite(deal.get("price"))
        and _finite(deal.get("profit"))
        and _parse_iso_ms(deal.get("time"))
    )


def valid_position(position: Any) -> bool:
    if not isinstance(position, dict):
        return False
    try:
        ticket = int(position.get("ticket") or 0)
    except (TypeError, ValueError):
        return False
    volume = position.get("volume")
    return (
        ticket > 0
        and bool(position.get("symbol"))
        and _finite(volume)
        and float(volume) >= 0
        and _finite(position.get("price_open"))
        and _finite(position.get("price_current"))
        and _finite(position.get("profit"))
        and _parse_iso_ms(position.get("time"))
    )


def valid_order(order: Any) -> bool:
    if not isinstance(order, dict):
        return False
    try:
        ticket = int(order.get("ticket") or 0)
    except (TypeError, ValueError):
        return False
    return ticket > 0 and bool(order.get("symbol")) and bool(order.get("type")) and _parse_iso_ms(order.get("setup_time"))


def build_account_payload(account: dict[str, Any], now_ms: int) -> dict[str, Any] | None:
    try:
        login = int(account.get("login") or 0)
    except (TypeError, ValueError):
        return None
    balance = account.get("balance")
    equity = account.get("equity")
    if login <= 0 or not _finite(balance) or not _finite(equity):
        return None

    def opt_num(key: str) -> float | None:
        value = account.get(key)
        return float(value) if _finite(value) else None

    def opt_int(key: str) -> int | None:
        value = account.get(key)
        try:
            parsed = int(value)
        except (TypeError, ValueError):
            return None
        return parsed if parsed > 0 else None

    raw = account.get("raw")
    return {
        "collected_at": to_iso(now_ms),
        "login": login,
        "server": str(account.get("server") or "")[:120],
        "broker": str(account.get("company") or "")[:120] or None,
        "currency": (str(account.get("currency") or "USD")[:12] or "USD").upper(),
        "leverage": opt_int("leverage"),
        "balance": float(balance),
        "equity": float(equity),
        "profit": float(account["profit"]) if _finite(account.get("profit")) else 0.0,
        "credit": float(account["credit"]) if _finite(account.get("credit")) else 0.0,
        "margin": opt_num("margin"),
        "margin_free": opt_num("margin_free"),
        "margin_level": opt_num("margin_level"),
        "raw": raw if isinstance(raw, dict) else {},
    }


class CollectorRunner:
    def __init__(
        self,
        config: CollectorConfig,
        reader: Mt5Reader,
        api: CollectorApi,
        store: OutboxStore,
        logger: logging.Logger | None = None,
        now_provider: Callable[[], int] | None = None,
    ):
        self.config = config
        self.reader = reader
        self.api = api
        self.store = store
        self.logger = logger or logging.getLogger("mag3lab_collector")
        self._clock = now_provider or (lambda: int(time.time() * 1000))
        self.last_error: str | None = None
        self.last_latency_ms: int | None = None
        self._last_account_error_emit_ms = 0
        self._last_sync_error_emit_ms = 0

    # -- Public API -----------------------------------------------------------

    def run_once(self, now_ms: int | None = None) -> dict[str, Any]:
        now = int(now_ms if now_ms is not None else self._clock())
        stats: dict[str, Any] = {
            "sent": 0,
            "retry": 0,
            "dead": 0,
            "enqueued": 0,
            "heartbeat_sent": 0,
            "heartbeat_failed": 0,
            "connected": False,
            "queue_depth": 0,
            "skipped_sampling": False,
        }

        # Send anything left over from earlier cycles first.
        self._drain(now, stats, DRAIN_BATCHES)

        connected = False
        try:
            connected = bool(self.reader.terminal_connected())
        except Exception as exc:
            self.logger.warning("Could not read terminal connection state: %s", exc)
        stats["connected"] = connected

        was_connected = self.store.get_kv("was_connected")
        if not connected:
            if was_connected != "0":
                self.last_error = "MT5 terminal is not connected."
                self._emit_event(
                    "mt5_disconnected",
                    "error",
                    "MT5 terminal is not connected. The collector is waiting for the running, logged-in terminal.",
                    now,
                )
                self.store.set_kv("was_connected", "0")
            self.last_error = "MT5 terminal is not connected."
            self._heartbeat(now, terminal_connected=False, status="error", last_error=self.last_error, stats=stats)
            self._drain(now, stats, 10)
            stats["queue_depth"] = self.store.queue_depth()
            return stats

        if was_connected == "0":
            self._emit_event("mt5_reconnected", "info", "MT5 terminal connection restored.", now)
            self.last_error = None
        self.store.set_kv("was_connected", "1")

        account: dict[str, Any] | None = None
        try:
            account = self.reader.account_info()
        except Mt5Error as exc:
            self._emit_throttled_event("collector_error", "error", f"Could not read MT5 account information: {exc}", now)
            account = None

        account_payload = build_account_payload(account, now) if account else None
        if account_payload is None:
            self.last_error = "Could not read MT5 account information. Is the terminal logged in?"
            self._emit_throttled_event("collector_error", "warning", self.last_error, now)
            self._heartbeat(now, terminal_connected=True, status="error", last_error=self.last_error, stats=stats)
            self._drain(now, stats, 10)
            stats["queue_depth"] = self.store.queue_depth()
            return stats

        self.last_error = None

        queue_depth = self.store.queue_depth()
        stats["queue_depth"] = queue_depth
        if queue_depth >= self.config.max_queue_depth:
            stats["skipped_sampling"] = True
            self.last_error = f"Local queue is full ({queue_depth} batches). Waiting for the server."
            self._heartbeat(now, terminal_connected=True, status="delayed", last_error=self.last_error, stats=stats)
            return stats

        # Account snapshot (first in FIFO so positions/deals find a linked account).
        interval_snapshot = int(self.config.snapshot_seconds * 1000)
        last_snapshot = int(self.store.get_kv("last_snapshot_enqueued_ms", "0") or 0)
        if last_snapshot == 0 or now - last_snapshot >= interval_snapshot:
            self._enqueue("collector-account", account_payload, stats, now)
            self.store.set_kv("last_snapshot_enqueued_ms", str(now))

        # Backfill history once, then incremental history.
        self._process_backfill(now, stats)
        self._process_incremental(now, stats)

        positions_this_cycle = self._process_positions(now, stats)
        self._process_prices(now, stats)
        self._maybe_reconcile(now, stats, positions_this_cycle)

        self._drain(now, stats, 15)

        backfill_done = self.store.get_kv("backfill_done", "0") == "1"
        if not backfill_done:
            status = "syncing"
        elif self.last_error:
            status = "error"
        else:
            status = "connected"
        self._heartbeat(now, terminal_connected=True, status=status, last_error=self.last_error, stats=stats)
        stats["queue_depth"] = self.store.queue_depth()
        return stats

    def run_forever(self, stop_event: Any = None) -> int:
        next_connect_ms = 0
        try:
            while not self._stopped(stop_event):
                now = self._clock()
                try:
                    if not self.reader.terminal_connected() and now >= next_connect_ms:
                        try:
                            self.reader.connect()
                            self.logger.info("Connected to the running MetaTrader 5 terminal.")
                        except Mt5Error as exc:
                            self.logger.info("MT5 is not available yet: %s", exc)
                        except Exception as exc:  # pragma: no cover - defensive
                            self.logger.warning("MT5 connect attempt failed: %s", exc)
                        next_connect_ms = self._clock() + 5000
                    self.run_once()
                except CollectorAuthError as exc:
                    self.logger.error(
                        "Collector authentication failed: %s. Stopping. Generate a new pairing code in Settings and pair again.",
                        exc,
                    )
                    return 2
                except Exception:  # pragma: no cover - defensive
                    self.logger.exception("Unexpected collector cycle error")
                self._sleep(self.config.poll_seconds, stop_event)
        finally:
            try:
                self.reader.close()
            except Exception:
                pass
        return 0

    # -- Outbox ---------------------------------------------------------------

    def _drain(self, now_ms: int, stats: dict[str, Any], max_batches: int) -> None:
        for _ in range(max_batches):
            row = self.store.peek_oldest()
            if row is None:
                break
            if int(row["next_attempt_ms"]) > now_ms:
                break
            seq = int(row["seq"])
            endpoint = str(row["endpoint"])
            try:
                payload = json.loads(row["payload"])
            except json.JSONDecodeError as exc:
                self.store.dead_letter(seq, f"Invalid local payload JSON: {exc}", now_ms)
                stats["dead"] += 1
                self.logger.error("Dead-lettered batch %s (%s): invalid local JSON.", seq, endpoint)
                continue

            try:
                response = self.api.post(endpoint, payload)
            except CollectorAuthError:
                raise
            except ApiError as exc:
                if exc.retryable:
                    attempts = int(row["attempts"]) + 1
                    delay_ms = min(60_000, 2000 * (2 ** min(attempts - 1, 5)))
                    self.store.mark_retry(seq, now_ms + delay_ms, str(exc) or exc.code)
                    self.last_error = exc.message
                    stats["retry"] += 1
                    self.logger.warning(
                        "Batch %s (%s) failed (retryable, attempt %s): %s. Retrying in %.1fs.",
                        seq,
                        endpoint,
                        attempts,
                        exc.message,
                        delay_ms / 1000,
                    )
                    # Preserve FIFO ordering: do not send later batches ahead of this one.
                    break
                self.store.dead_letter(seq, str(exc) or exc.code, now_ms)
                stats["dead"] += 1
                self.last_error = exc.message
                self.logger.error("Dead-lettered batch %s (%s): %s [%s]", seq, endpoint, exc.message, exc.code)
                continue
            except Exception as exc:  # Unexpected local/client error: keep the batch and retry later.
                attempts = int(row["attempts"]) + 1
                delay_ms = min(60_000, 2000 * (2 ** min(attempts - 1, 5)))
                self.store.mark_retry(seq, now_ms + delay_ms, f"unexpected: {exc}")
                self.last_error = str(exc)
                stats["retry"] += 1
                self.logger.warning("Batch %s (%s) hit an unexpected send error: %s", seq, endpoint, exc)
                break

            self.store.delete(seq)
            stats["sent"] += 1
            if endpoint == "collector-account" and response.get("account_id"):
                self.store.set_kv("account_linked_id", str(response["account_id"]))

    def _enqueue(self, endpoint: str, payload: dict[str, Any], stats: dict[str, Any], now_ms: int) -> None:
        self.store.enqueue(endpoint, payload, now_ms)
        stats["enqueued"] = int(stats.get("enqueued", 0)) + 1

    def _emit_event(
        self,
        event_type: str,
        severity: str,
        message: str,
        now_ms: int,
        payload: dict[str, Any] | None = None,
    ) -> None:
        event = {
            "event_id": str(uuid.uuid4()),
            "event_type": event_type[:64],
            "severity": severity,
            "message": message[:1000],
            "occurred_at": to_iso(now_ms),
            "payload": payload or {},
        }
        self.store.enqueue("collector-events", {"events": [event]}, now_ms)
        self.logger.info("Event %s: %s", event_type, message)

    def _emit_throttled_event(self, event_type: str, severity: str, message: str, now_ms: int) -> None:
        key = f"event_ts:{event_type}"
        last = int(self.store.get_kv(key, "0") or 0)
        if last and now_ms - last < EVENT_THROTTLE_MS:
            return
        self._emit_event(event_type, severity, message, now_ms)
        self.store.set_kv(key, str(now_ms))

    # -- Sampling -------------------------------------------------------------

    def _process_backfill(self, now_ms: int, stats: dict[str, Any]) -> None:
        if self.store.get_kv("backfill_done", "0") == "1":
            return
        anchor_raw = self.store.get_kv("backfill_anchor_ms")
        anchor_ms = int(anchor_raw) if anchor_raw else 0
        if anchor_ms <= 0:
            if self.config.backfill_days <= 0:
                self.store.set_kv("backfill_done", "1")
                return
            anchor_ms = now_ms
            self.store.set_kv("backfill_anchor_ms", str(anchor_ms))
            self.store.set_kv("backfill_next_ms", str(anchor_ms - self.config.backfill_days * 86_400_000))
            self.store.set_kv("backfill_enqueued", "0")
        next_raw = self.store.get_kv("backfill_next_ms")
        next_ms = int(next_raw) if next_raw else anchor_ms - self.config.backfill_days * 86_400_000
        window_ms = self.config.backfill_window_hours * 3_600_000

        for _ in range(max(1, self.config.backfill_windows_per_cycle)):
            if next_ms >= anchor_ms:
                break
            window_end = min(next_ms + window_ms, anchor_ms)
            try:
                raw_deals = self.reader.history_deals(_naive_utc(next_ms), _naive_utc(window_end))
            except Mt5Error as exc:
                self._emit_throttled_event("sync_failure", "error", f"Backfill deal history failed: {exc}", now_ms)
                self.last_error = f"Backfill deal history failed: {exc}"
                return
            deals = [deal for deal in raw_deals if valid_deal(deal)]
            fresh = self.store.filter_new_deals(deals)
            for chunk in _chunks(fresh, self.config.deals_batch_size):
                self._enqueue("collector-deals", {"deals": chunk, "orders": [], "is_backfill": True}, stats, now_ms)
            total = int(self.store.get_kv("backfill_enqueued", "0") or 0) + len(fresh)
            self.store.set_kv("backfill_enqueued", str(total))
            next_ms = window_end
            self.store.set_kv("backfill_next_ms", str(next_ms))

        if next_ms >= anchor_ms:
            self.store.set_kv("backfill_done", "1")
            total = int(self.store.get_kv("backfill_enqueued", "0") or 0)
            self._emit_event(
                "backfill_complete",
                "info",
                f"History backfill finished: {total} deal(s) queued from the last {self.config.backfill_days} day(s).",
                now_ms,
                {"deals_enqueued": total, "backfill_days": self.config.backfill_days},
            )

    def _process_incremental(self, now_ms: int, stats: dict[str, Any]) -> None:
        last = int(self.store.get_kv("last_incremental_ms", "0") or 0)
        interval = int(self.config.incremental_seconds * 1000)
        if last and now_ms - last < interval:
            return
        cursor = int(self.store.get_kv("deals_cursor_ms", "0") or 0)
        if cursor <= 0:
            cursor = now_ms - 300_000
        start_ms = cursor - self.config.deals_overlap_seconds * 1000
        try:
            raw_deals = self.reader.history_deals(_naive_utc(start_ms), _naive_utc(now_ms))
        except Mt5Error as exc:
            self._emit_throttled_event("sync_failure", "error", f"Incremental deal sync failed: {exc}", now_ms)
            self.last_error = f"Incremental deal sync failed: {exc}"
            return
        deals = [deal for deal in raw_deals if valid_deal(deal)]
        fresh = self.store.filter_new_deals(deals)
        for chunk in _chunks(fresh, self.config.deals_batch_size):
            self._enqueue("collector-deals", {"deals": chunk, "orders": [], "is_backfill": False}, stats, now_ms)
        self.store.set_kv("deals_cursor_ms", str(now_ms))
        self.store.set_kv("last_incremental_ms", str(now_ms))

    def _process_positions(self, now_ms: int, stats: dict[str, Any]) -> list[dict[str, Any]] | None:
        last = int(self.store.get_kv("last_positions_ms", "0") or 0)
        interval = int(self.config.positions_seconds * 1000)
        if last and now_ms - last < interval:
            return None
        try:
            raw_positions = self.reader.positions()
            raw_orders = self.reader.orders()
        except Mt5Error as exc:
            self._emit_throttled_event("sync_failure", "error", f"Open position/order sync failed: {exc}", now_ms)
            self.last_error = f"Open position/order sync failed: {exc}"
            return None

        positions = [position for position in raw_positions if valid_position(position)]
        orders = [order for order in raw_orders if valid_order(order)]
        skipped_positions = len(raw_positions) - len(positions)
        skipped_orders = len(raw_orders) - len(orders)
        if skipped_positions or skipped_orders:
            self.logger.warning("Skipped %s invalid position(s) and %s invalid order(s).", skipped_positions, skipped_orders)

        if len(positions) > MAX_ITEMS_PER_BATCH_ARRAY:
            # Never truncate a position snapshot: the server would mark the
            # missing tickets as closed. Report and skip this snapshot.
            self._emit_throttled_event(
                "collector_error",
                "error",
                f"Terminal has {len(positions)} open positions, above the supported snapshot limit of {MAX_ITEMS_PER_BATCH_ARRAY}. Snapshot not sent.",
                now_ms,
            )
            return None
        if len(orders) > MAX_ITEMS_PER_BATCH_ARRAY:
            self.logger.warning("Truncating active orders from %s to %s for the snapshot.", len(orders), MAX_ITEMS_PER_BATCH_ARRAY)
            orders = orders[:MAX_ITEMS_PER_BATCH_ARRAY]

        self._enqueue(
            "collector-positions",
            {"captured_at": to_iso(now_ms), "positions": positions, "orders": orders},
            stats,
            now_ms,
        )
        self.store.set_kv("last_positions_ms", str(now_ms))
        symbols = sorted({str(p["symbol"]) for p in positions if p.get("symbol")})
        self.store.set_kv("open_position_symbols", json.dumps(symbols[:200]))
        return positions

    def _process_prices(self, now_ms: int, stats: dict[str, Any]) -> None:
        last = int(self.store.get_kv("last_prices_ms", "0") or 0)
        interval = int(self.config.prices_seconds * 1000)
        if last and now_ms - last < interval:
            return
        try:
            symbols = json.loads(self.store.get_kv("open_position_symbols", "[]") or "[]")
        except json.JSONDecodeError:
            symbols = []
        observations: list[dict[str, Any]] = []
        for symbol in symbols if isinstance(symbols, list) else []:
            try:
                tick = self.reader.tick(str(symbol))
            except Mt5Error:
                tick = None
            if tick and tick.get("time") and tick.get("symbol"):
                observations.append(tick)
        if observations:
            self._enqueue("collector-prices", {"observations": observations[:500]}, stats, now_ms)
        self.store.set_kv("last_prices_ms", str(now_ms))

    def _maybe_reconcile(self, now_ms: int, stats: dict[str, Any], positions_this_cycle: list[dict[str, Any]] | None) -> None:
        if not self.store.get_kv("account_linked_id"):
            return
        last = int(self.store.get_kv("last_reconciliation_ms", "0") or 0)
        interval = int(self.config.reconciliation_seconds * 1000)
        if last == 0:
            # Start the interval once the account link exists; do not reconcile
            # during the same cycle in which the account was first ingested.
            self.store.set_kv("last_reconciliation_ms", str(now_ms))
            return
        if now_ms - last < interval:
            return
        self.store.set_kv("last_reconciliation_ms", str(now_ms))

        if positions_this_cycle is not None:
            tickets = sorted({int(p["ticket"]) for p in positions_this_cycle})
        else:
            try:
                raw_positions = self.reader.positions()
            except Mt5Error as exc:
                self.logger.warning("Reconciliation skipped: could not read positions: %s", exc)
                return
            tickets = sorted({int(p["ticket"]) for p in raw_positions if valid_position(p)})

        try:
            response = self.api.reconciliation({"open_position_tickets": tickets})
        except CollectorAuthError:
            raise
        except ApiError as exc:
            self.logger.warning("Reconciliation request failed: %s", exc.message)
            return
        drift = response.get("drift")
        if isinstance(drift, dict) and drift.get("positions_match") is False:
            self.logger.warning("Position drift detected against server: %s", drift)
            self.last_error = "Reconciliation found a position mismatch; requesting a fresh snapshot."
            self._emit_event(
                "sync_failure",
                "warning",
                "Server and terminal open positions differ. A fresh position snapshot will be sent.",
                now_ms,
                {
                    "missing_on_server": drift.get("missing_on_server"),
                    "missing_on_client": drift.get("missing_on_client"),
                },
            )
            # Force a position snapshot on the next cycle.
            self.store.set_kv("last_positions_ms", "0")

    def _heartbeat(
        self,
        now_ms: int,
        terminal_connected: bool,
        status: str,
        last_error: str | None,
        stats: dict[str, Any],
    ) -> None:
        last_attempt = int(self.store.get_kv("last_heartbeat_attempt_ms", "0") or 0)
        interval = int(self.config.heartbeat_seconds * 1000)
        if last_attempt and now_ms - last_attempt < interval:
            return
        self.store.set_kv("last_heartbeat_attempt_ms", str(now_ms))
        payload = {
            "status": status,
            "terminal_connected": bool(terminal_connected),
            "latency_ms": int(self.last_latency_ms) if self.last_latency_ms is not None else None,
            "local_queue_depth": self.store.queue_depth(),
            "last_error": (last_error or "")[:1000] or None,
            "collector_version": VERSION,
        }
        started = time.monotonic()
        try:
            response = self.api.heartbeat(payload)
        except CollectorAuthError:
            raise
        except ApiError as exc:
            stats["heartbeat_failed"] = int(stats.get("heartbeat_failed", 0)) + 1
            self.logger.warning("Heartbeat failed: %s", exc.message)
            return
        self.last_latency_ms = int((time.monotonic() - started) * 1000)
        stats["heartbeat_sent"] = int(stats.get("heartbeat_sent", 0)) + 1
        self.store.set_kv("last_heartbeat_ms", str(now_ms))
        account_id = response.get("account_id")
        if account_id:
            self.store.set_kv("account_linked_id", str(account_id))

    # -- Run loop helpers -----------------------------------------------------

    @staticmethod
    def _stopped(stop_event: Any) -> bool:
        return bool(stop_event is not None and hasattr(stop_event, "is_set") and stop_event.is_set())

    @staticmethod
    def _sleep(seconds: float, stop_event: Any = None) -> None:
        if stop_event is not None and hasattr(stop_event, "wait"):
            stop_event.wait(seconds)
        else:
            time.sleep(seconds)
