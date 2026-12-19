import logging
from datetime import datetime, timezone

import pytest

from mag3lab_collector.config import CollectorConfig
from mag3lab_collector.errors import ApiError, CollectorAuthError
from mag3lab_collector.runner import CollectorRunner, build_account_payload
from mag3lab_collector.state import OutboxStore

UUID = "11111111-1111-4111-8111-111111111111"
TOKEN = "a" * 64
NOW = 1704153600000  # 2024-01-02T00:00:00Z


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def account_sample(login=123456) -> dict:
    return {
        "login": login,
        "server": "Exness-MT5Trial8",
        "company": "Exness",
        "currency": "USD",
        "leverage": 200,
        "balance": 1000.0,
        "equity": 1010.0,
        "profit": 10.0,
        "credit": 0.0,
        "margin": 100.0,
        "margin_free": 910.0,
        "margin_level": 1010.0,
        "raw": {"login": login},
    }


def position_sample(ticket=10) -> dict:
    return {
        "ticket": ticket,
        "symbol": "EURUSD",
        "type": "buy",
        "volume": 0.5,
        "price_open": 1.1,
        "price_current": 1.105,
        "sl": 0.0,
        "tp": 0.0,
        "profit": 25.0,
        "swap": -0.5,
        "commission": -1.0,
        "magic": 777,
        "comment": "magic",
        "time": iso(NOW - 3_600_000),
        "raw": {"ticket": ticket},
    }


def order_sample(ticket=50) -> dict:
    return {
        "ticket": ticket,
        "position_id": 0,
        "symbol": "EURUSD",
        "type": "buy_limit",
        "volume_initial": 0.5,
        "volume_current": 0.5,
        "price_open": 1.09,
        "sl": 1.08,
        "tp": 1.12,
        "state": "placed",
        "magic": 777,
        "comment": "limit",
        "setup_time": iso(NOW - 600_000),
        "raw": {},
    }


def deal_sample(ticket: int, time_ms: int, position_id: int = 5, entry: str = "out", profit: float = 5.0) -> dict:
    return {
        "ticket": ticket,
        "order_ticket": ticket + 1000,
        "position_id": position_id,
        "symbol": "EURUSD",
        "type": "sell",
        "entry": entry,
        "volume": 0.5,
        "price": 1.105,
        "profit": profit,
        "commission": -0.5,
        "swap": 0.0,
        "fee": 0.0,
        "magic": 777,
        "comment": "tp",
        "time": iso(time_ms),
        "raw": {"ticket": ticket},
    }


def config_for(**overrides) -> CollectorConfig:
    base = dict(
        supabase_url="https://abc.supabase.co",
        supabase_anon_key="anon-key",
        collector_token=TOKEN,
        collector_id=UUID,
        backfill_days=0,
        snapshot_seconds=3600,
        positions_seconds=3600,
        prices_seconds=3600,
        incremental_seconds=3600,
        heartbeat_seconds=3600,
        reconciliation_seconds=60,
        deals_batch_size=2,
    )
    base.update(overrides)
    return CollectorConfig(**base)


class FakeReader:
    def __init__(self, connected=True):
        self.connected = connected
        self.connect_calls = 0
        self.closed = False
        self.account = account_sample()
        self.positions_data = [position_sample()]
        self.orders_data = [order_sample()]
        self.deals_data = [deal_sample(1, NOW - 60_000), deal_sample(2, NOW - 30_000)]
        self.ticks = {"EURUSD": {"symbol": "EURUSD", "bid": 1.1, "ask": 1.1002, "last": 1.1, "spread": 0.0002, "time": iso(NOW)}}
        self.history_calls = []
        self.positions_error = None

    def connect(self):
        self.connect_calls += 1
        self.connected = True
        return True

    def close(self):
        self.closed = True

    def terminal_connected(self):
        return self.connected

    def account_info(self):
        return self.account if self.connected else None

    def positions(self):
        if self.positions_error:
            raise self.positions_error
        return list(self.positions_data) if self.connected else []

    def orders(self):
        return list(self.orders_data) if self.connected else []

    def history_deals(self, start, end):
        self.history_calls.append((start, end))
        start_ms = start.replace(tzinfo=timezone.utc).timestamp() * 1000
        end_ms = end.replace(tzinfo=timezone.utc).timestamp() * 1000
        result = []
        for deal in self.deals_data:
            ms = datetime.fromisoformat(deal["time"].replace("Z", "+00:00")).timestamp() * 1000
            if start_ms <= ms <= end_ms:
                result.append(deal)
        return result

    def tick(self, symbol):
        return self.ticks.get(symbol)


class FakeApi:
    def __init__(self):
        self.calls = []
        self.heartbeat_calls = []
        self.reconcile_calls = []
        self.fail = None
        self.heartbeat_fail = None
        self.reconciliation_response = {"ok": True, "drift": {"positions_match": True}}
        self.account_id = "acct-uuid-1"

    def post(self, endpoint, payload):
        self.calls.append((endpoint, payload))
        if self.fail:
            self.fail(endpoint, payload)
        if endpoint == "collector-account":
            return {"ok": True, "account_id": self.account_id}
        return {"ok": True}

    def heartbeat(self, payload):
        self.heartbeat_calls.append(payload)
        if self.heartbeat_fail:
            self.heartbeat_fail(payload)
        return {"ok": True, "collector_id": UUID, "account_id": self.account_id}

    def reconciliation(self, payload):
        self.reconcile_calls.append(payload)
        return self.reconciliation_response


def make_runner(tmp_path, config=None, reader=None, api=None):
    store = OutboxStore(tmp_path / "outbox.sqlite3")
    runner = CollectorRunner(
        config or config_for(),
        reader or FakeReader(),
        api or FakeApi(),
        store,
        logger=logging.getLogger("test_collector"),
    )
    return runner, store


def endpoints(api):
    return [endpoint for endpoint, _ in api.calls]


def test_first_cycle_enqueues_and_sends_in_order(tmp_path):
    api = FakeApi()
    runner, store = make_runner(tmp_path, config=config_for(deals_batch_size=10), api=api)
    stats = runner.run_once(NOW)
    assert endpoints(api) == ["collector-account", "collector-deals", "collector-positions", "collector-prices"]
    assert stats["sent"] == 4
    assert stats["enqueued"] == 4
    assert stats["heartbeat_sent"] == 1
    assert stats["queue_depth"] == 0
    assert store.queue_depth() == 0

    account_payload = api.calls[0][1]
    assert account_payload["login"] == 123456
    assert account_payload["server"] == "Exness-MT5Trial8"
    assert account_payload["currency"] == "USD"
    assert account_payload["balance"] == 1000.0
    assert account_payload["equity"] == 1010.0
    assert account_payload["collected_at"] == iso(NOW)

    deals_payload = api.calls[1][1]
    assert deals_payload["is_backfill"] is False
    assert [d["ticket"] for d in deals_payload["deals"]] == [1, 2]

    positions_payload = api.calls[2][1]
    assert positions_payload["captured_at"] == iso(NOW)
    assert [p["ticket"] for p in positions_payload["positions"]] == [10]
    assert [o["ticket"] for o in positions_payload["orders"]] == [50]

    prices_payload = api.calls[3][1]
    assert prices_payload["observations"][0]["symbol"] == "EURUSD"

    heartbeat = api.heartbeat_calls[0]
    assert heartbeat["terminal_connected"] is True
    assert heartbeat["status"] == "connected"
    assert heartbeat["local_queue_depth"] == 0
    assert heartbeat["collector_version"]
    assert store.get_kv("account_linked_id") == "acct-uuid-1"
    assert store.get_kv("backfill_done") == "1"

    # Second cycle: overlapping history returns the same tickets; they are deduped.
    runner.run_once(NOW + 1000)
    assert endpoints(api).count("collector-deals") == 1
    store.close()


def test_retryable_failure_preserves_fifo_and_retries(tmp_path):
    api = FakeApi()

    def fail(endpoint, payload):
        raise ApiError(0, "network_error", "network down", retryable=True)

    api.fail = fail
    runner, store = make_runner(tmp_path, api=api)
    stats = runner.run_once(NOW)
    assert stats["sent"] == 0
    assert stats["retry"] == 1
    assert stats["enqueued"] == 4
    assert store.queue_depth() == 4
    oldest = store.peek_oldest()
    assert oldest["endpoint"] == "collector-account"
    assert oldest["attempts"] == 1
    assert oldest["next_attempt_ms"] == NOW + 2000
    assert "network down" in oldest["last_error"]

    # Before the backoff deadline: nothing is sent and FIFO order is untouched.
    api.fail = None
    stats2 = runner.run_once(NOW + 1000)
    assert stats2["sent"] == 0
    assert store.queue_depth() == 4

    # After the deadline: all four batches are sent in the original order.
    api.calls.clear()
    stats3 = runner.run_once(NOW + 2500)
    assert stats3["sent"] == 4
    assert store.queue_depth() == 0
    assert endpoints(api) == ["collector-account", "collector-deals", "collector-positions", "collector-prices"]
    store.close()


def test_validation_error_dead_letters_and_queue_continues(tmp_path):
    api = FakeApi()
    failed_once = {"done": False}

    def fail(endpoint, payload):
        if endpoint == "collector-positions" and not failed_once["done"]:
            failed_once["done"] = True
            raise ApiError(422, "invalid_payload", "bad position", retryable=False)

    api.fail = fail
    runner, store = make_runner(tmp_path, config=config_for(deals_batch_size=10), api=api)
    stats = runner.run_once(NOW)
    assert stats["dead"] == 1
    assert stats["sent"] == 3
    assert store.queue_depth() == 0
    assert store.dead_letter_count() == 1
    assert store.recent_dead_letters()[0]["endpoint"] == "collector-positions"
    assert endpoints(api) == ["collector-account", "collector-deals", "collector-positions", "collector-prices"]
    store.close()


def test_revoked_token_stops_the_cycle(tmp_path):
    api = FakeApi()

    def fail(endpoint, payload):
        raise CollectorAuthError("Collector has been revoked.")

    api.fail = fail
    runner, store = make_runner(tmp_path, api=api)
    with pytest.raises(CollectorAuthError):
        runner.run_once(NOW)
    assert store.queue_depth() == 4
    store.close()


def test_disconnected_terminal_queues_one_event_and_sends_error_heartbeat(tmp_path):
    api = FakeApi()
    reader = FakeReader(connected=False)
    reader.account = None
    runner, store = make_runner(
        tmp_path,
        config=config_for(heartbeat_seconds=0, snapshot_seconds=3600, positions_seconds=3600, incremental_seconds=3600),
        reader=reader,
        api=api,
    )
    runner.run_once(NOW)
    assert endpoints(api) == ["collector-events"]
    event = api.calls[0][1]["events"][0]
    assert event["event_type"] == "mt5_disconnected"
    assert event["severity"] == "error"
    hb = api.heartbeat_calls[0]
    assert hb["terminal_connected"] is False
    assert hb["status"] == "error"
    assert hb["last_error"]

    # Still disconnected: no duplicate event.
    runner.run_once(NOW + 1000)
    assert endpoints(api).count("collector-events") == 1

    # Reconnect: mt5_reconnected event plus normal sampling; heartbeat becomes healthy.
    reader.connected = True
    reader.account = account_sample()
    runner.run_once(NOW + 2000)
    event_types = [api.calls[i][1]["events"][0]["event_type"] for i, ep in enumerate(endpoints(api)) if ep == "collector-events"]
    assert event_types == ["mt5_disconnected", "mt5_reconnected"]
    assert api.heartbeat_calls[-1]["terminal_connected"] is True
    assert api.heartbeat_calls[-1]["status"] == "connected"
    assert store.queue_depth() == 0
    store.close()


def test_backfill_marks_backfill_and_dedupes_across_windows(tmp_path):
    api = FakeApi()
    reader = FakeReader()
    reader.deals_data = [
        deal_sample(1, NOW - 36 * 3_600_000),  # 36h ago -> first window
        deal_sample(2, NOW - 12 * 3_600_000),  # 12h ago -> second window
        deal_sample(3, NOW),  # now -> second window end
    ]
    runner, store = make_runner(
        tmp_path,
        config=config_for(
            backfill_days=2,
            backfill_window_hours=24,
            backfill_windows_per_cycle=2,
            deals_batch_size=2,
        ),
        reader=reader,
        api=api,
    )
    stats = runner.run_once(NOW)
    deal_calls = [payload for endpoint, payload in api.calls if endpoint == "collector-deals"]
    assert len(deal_calls) == 2
    assert all(call["is_backfill"] is True for call in deal_calls)
    tickets = [d["ticket"] for call in deal_calls for d in call["deals"]]
    assert sorted(tickets) == [1, 2, 3]
    assert endpoints(api).count("collector-deals") == 2  # no duplicate live batch
    assert endpoints(api)[0] == "collector-account"
    assert store.get_kv("backfill_done") == "1"
    assert store.get_kv("backfill_enqueued") == "3"
    assert stats["sent"] >= 3
    # backfill_complete event was queued after the deal batches.
    event_calls = [payload for endpoint, payload in api.calls if endpoint == "collector-events"]
    assert event_calls and event_calls[0]["events"][0]["event_type"] == "backfill_complete"
    store.close()


def test_reconciliation_drift_emits_sync_failure_and_requests_fresh_snapshot(tmp_path):
    api = FakeApi()
    runner, store = make_runner(tmp_path, api=api)

    runner.run_once(NOW)
    assert store.get_kv("account_linked_id") == "acct-uuid-1"

    # Second cycle starts the reconciliation interval without calling the server.
    runner.run_once(NOW + 1000)
    assert api.reconcile_calls == []

    # Third cycle reaches the interval and detects drift.
    api.reconciliation_response = {
        "ok": True,
        "drift": {"positions_match": False, "missing_on_server": [10], "missing_on_client": []},
    }
    runner.run_once(NOW + 61_000)
    assert api.reconcile_calls == [{"open_position_tickets": [10]}]
    assert store.get_kv("last_positions_ms") == "0"
    events = [payload["events"][0] for endpoint, payload in api.calls if endpoint == "collector-events"]
    assert events[-1]["event_type"] == "sync_failure"
    assert events[-1]["payload"]["missing_on_server"] == [10]
    store.close()


def test_build_account_payload_rejects_invalid_login_or_balance():
    assert build_account_payload({"login": 0, "balance": 1, "equity": 1}, NOW) is None
    assert build_account_payload({"login": 1, "balance": None, "equity": 1}, NOW) is None
    payload = build_account_payload(
        {"login": 1, "server": "S", "currency": "eur", "balance": 10, "equity": 9, "profit": -1, "raw": {"x": 1}},
        NOW,
    )
    assert payload["currency"] == "EUR"
    assert payload["collected_at"] == iso(NOW)
    assert payload["raw"] == {"x": 1}
