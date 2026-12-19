from datetime import datetime
from types import SimpleNamespace

import pytest

from mag3lab_collector.errors import Mt5Error
from mag3lab_collector.mt5_adapter import (
    RealMt5Reader,
    deal_type_name,
    entry_name,
    normalize_account,
    normalize_deal,
    normalize_order,
    normalize_position,
    normalize_tick,
    order_state_name,
    order_type_name,
    position_type_name,
    to_iso,
)


def test_timestamp_conversion_seconds_and_milliseconds():
    assert to_iso(1704153600) == "2024-01-02T00:00:00.000Z"
    assert to_iso(1704153600000) == "2024-01-02T00:00:00.000Z"
    assert to_iso(0) is None
    assert to_iso(None) is None
    assert to_iso("not-a-number") is None


def test_deal_type_entry_and_side_mapping():
    assert deal_type_name(0) == "buy"
    assert deal_type_name(1) == "sell"
    assert deal_type_name(2) == "balance"
    assert deal_type_name(7) == "commission"
    assert deal_type_name(999) == "unknown"
    assert entry_name(0) == "in"
    assert entry_name(1) == "out"
    assert entry_name(2) == "inout"
    assert entry_name(3) == "out_by"
    assert entry_name("OUT_BY") == "out_by"
    assert entry_name(99) == "unknown"
    assert position_type_name(0) == "buy"
    assert position_type_name(1) == "sell"
    assert position_type_name(7) == "unknown"
    assert order_type_name(2) == "buy_limit"
    assert order_state_name(1) == "placed"


def test_normalize_deal_keeps_raw_scalar_fields():
    raw = SimpleNamespace(
        ticket=101,
        order=55,
        time=1704153600,
        type=1,
        entry=1,
        magic=1234,
        position_id=77,
        volume=0.5,
        price=1.105,
        commission=-0.5,
        swap=-0.1,
        profit=12.5,
        fee=-0.2,
        symbol="EURUSD",
        comment="tp",
        _asdict=lambda: {
            "ticket": 101,
            "order": 55,
            "time": 1704153600,
            "type": 1,
            "entry": 1,
            "magic": 1234,
            "position_id": 77,
            "volume": 0.5,
            "price": 1.105,
            "commission": -0.5,
            "swap": -0.1,
            "profit": 12.5,
            "fee": -0.2,
            "symbol": "EURUSD",
            "comment": "tp",
        },
    )
    deal = normalize_deal(raw)
    assert deal["ticket"] == 101
    assert deal["order_ticket"] == 55
    assert deal["position_id"] == 77
    assert deal["type"] == "sell"
    assert deal["entry"] == "out"
    assert deal["volume"] == 0.5
    assert deal["profit"] == 12.5
    assert deal["commission"] == -0.5
    assert deal["swap"] == -0.1
    assert deal["fee"] == -0.2
    assert deal["magic"] == 1234
    assert deal["comment"] == "tp"
    assert deal["time"] == "2024-01-02T00:00:00.000Z"
    assert deal["raw"]["symbol"] == "EURUSD"
    assert deal["raw"]["entry"] == 1


def test_normalize_position_order_tick_and_account():
    position = normalize_position(
        {
            "ticket": 9,
            "symbol": "EURUSD",
            "type": 0,
            "volume": 0.25,
            "price_open": 1.1,
            "price_current": 1.105,
            "sl": 0.0,
            "tp": 0.0,
            "profit": 5.0,
            "swap": -0.2,
            "commission": -0.5,
            "magic": 42,
            "comment": None,
            "time": 1704153600,
        }
    )
    assert position["ticket"] == 9
    assert position["type"] == "buy"
    assert position["volume"] == 0.25
    assert position["price_current"] == 1.105
    assert position["sl"] == 0.0
    assert position["magic"] == 42
    assert position["time"] == "2024-01-02T00:00:00.000Z"

    order = normalize_order(
        {
            "ticket": 10,
            "position_id": 0,
            "symbol": "EURUSD",
            "type": 2,
            "volume_initial": 0.5,
            "volume_current": 0.5,
            "price_open": 1.09,
            "sl": 1.08,
            "tp": 1.12,
            "state": 1,
            "magic": 42,
            "comment": "limit",
            "time_setup": 1704153600,
        }
    )
    assert order["type"] == "buy_limit"
    assert order["state"] == "placed"
    assert order["position_id"] == 0
    assert order["setup_time"] == "2024-01-02T00:00:00.000Z"

    tick = normalize_tick("EURUSD", {"bid": 1.1000, "ask": 1.1002, "last": 1.1001, "time": 1704153600})
    assert tick["spread"] == pytest.approx(0.0002)
    assert tick["time"] == "2024-01-02T00:00:00.000Z"

    account = normalize_account(
        {
            "login": 123456,
            "server": "Exness-MT5Trial8",
            "company": "Exness",
            "currency": "usd",
            "leverage": 200,
            "balance": 1000.0,
            "equity": 1005.0,
            "profit": 5.0,
            "credit": 0.0,
            "margin": 100.0,
            "margin_free": 905.0,
            "margin_level": 1005.0,
            "name": "Owner",
        }
    )
    assert account["login"] == 123456
    assert account["currency"] == "USD"
    assert account["leverage"] == 200
    assert account["raw"]["server"] == "Exness-MT5Trial8"


class FakeMt5Module:
    def __init__(self, initialize_ok=True):
        self.calls = []
        self.initialize_ok = initialize_ok
        self.shutdown_called = False

    def initialize(self, **kwargs):
        self.calls.append(("initialize", kwargs))
        return self.initialize_ok

    def login(self, *args, **kwargs):  # pragma: no cover - must never be called
        raise AssertionError("collector must never call mt5.login()")

    def shutdown(self):
        self.shutdown_called = True

    def last_error(self):
        return (-1, "test")

    def terminal_info(self):
        return SimpleNamespace(connected=True)

    def account_info(self):
        return {
            "login": 1,
            "server": "Test",
            "currency": "USD",
            "leverage": 100,
            "balance": 100,
            "equity": 100,
            "profit": 0,
            "credit": 0,
        }

    def positions_get(self):
        return []

    def orders_get(self):
        return []

    def history_deals_get(self, start, end):
        self.history_call = (start, end)
        return None

    def symbol_info_tick(self, symbol):
        return {"bid": 1.0, "ask": 1.1, "last": 1.0, "time": 1704153600}


def test_real_reader_attaches_without_login_or_credentials():
    module = FakeMt5Module()
    reader = RealMt5Reader(module=module)
    assert reader.connect() is True
    assert module.calls == [("initialize", {})]
    assert reader.terminal_connected() is True
    assert reader.account_info()["login"] == 1
    assert reader.positions() == []
    assert reader.orders() == []
    start = datetime(2024, 1, 1)
    end = datetime(2024, 1, 2)
    assert reader.history_deals(start, end) == []
    assert module.history_call == (start, end)
    tick = reader.tick("EURUSD")
    assert tick["symbol"] == "EURUSD"
    reader.close()
    assert module.shutdown_called is True


def test_real_reader_passes_only_terminal_path_executable():
    module = FakeMt5Module()
    reader = RealMt5Reader(mt5_path=r"C:\Program Files\MetaTrader 5\terminal64.exe", module=module)
    reader.connect()
    assert module.calls == [("initialize", {"path": r"C:\Program Files\MetaTrader 5\terminal64.exe"})]


def test_real_reader_connect_failure_raises_mt5_error():
    module = FakeMt5Module(initialize_ok=False)
    reader = RealMt5Reader(module=module)
    with pytest.raises(Mt5Error):
        reader.connect()
    reader.close()
    assert module.shutdown_called is False


def test_real_reader_disconnected_when_terminal_info_is_none():
    module = FakeMt5Module()
    module.terminal_info = lambda: None
    reader = RealMt5Reader(module=module)
    assert reader.terminal_connected() is False
    unloaded = RealMt5Reader(module=None)
    assert unloaded.terminal_connected() is False
