from mag3lab_collector.state import OutboxStore


def make_store(tmp_path):
    return OutboxStore(tmp_path / "outbox.sqlite3")


def test_enqueue_peek_delete_is_fifo(tmp_path):
    store = make_store(tmp_path)
    seq1 = store.enqueue("collector-account", {"a": 1}, created_at_ms=1000)
    seq2 = store.enqueue("collector-positions", {"b": 2}, created_at_ms=1001)
    assert (seq1, seq2) == (1, 2)
    assert store.queue_depth() == 2

    first = store.peek_oldest()
    assert first["seq"] == 1
    assert first["endpoint"] == "collector-account"
    assert first["attempts"] == 0
    assert first["next_attempt_ms"] == 0

    store.delete(seq1)
    assert store.peek_oldest()["seq"] == 2
    store.delete(seq2)
    assert store.peek_oldest() is None
    assert store.queue_depth() == 0
    store.close()


def test_mark_retry_increments_attempts_and_keeps_order(tmp_path):
    store = make_store(tmp_path)
    seq = store.enqueue("collector-account", {"a": 1}, created_at_ms=1000)
    store.enqueue("collector-positions", {"b": 2}, created_at_ms=1001)
    store.mark_retry(seq, next_attempt_ms=5000, error="offline")
    row = store.peek_oldest()
    assert row["seq"] == seq
    assert row["attempts"] == 1
    assert row["next_attempt_ms"] == 5000
    assert row["last_error"] == "offline"
    store.mark_retry(seq, next_attempt_ms=9000, error="offline again")
    row = store.peek_oldest()
    assert row["attempts"] == 2
    assert row["next_attempt_ms"] == 9000
    assert store.queue_depth() == 2
    store.close()


def test_dead_letter_moves_item_out_of_queue(tmp_path):
    store = make_store(tmp_path)
    seq = store.enqueue("collector-positions", {"bad": True}, created_at_ms=1000)
    store.dead_letter(seq, "invalid_payload", failed_at_ms=2000)
    assert store.queue_depth() == 0
    assert store.dead_letter_count() == 1
    recent = store.recent_dead_letters()
    assert recent[0]["endpoint"] == "collector-positions"
    assert recent[0]["error"] == "invalid_payload"
    assert recent[0]["failed_at_ms"] == 2000
    store.close()


def test_kv_round_trip(tmp_path):
    store = make_store(tmp_path)
    assert store.get_kv("missing") is None
    assert store.get_kv("missing", "fallback") == "fallback"
    store.set_kv("deals_cursor_ms", "123")
    assert store.get_kv("deals_cursor_ms") == "123"
    store.set_kv("deals_cursor_ms", "456")
    assert store.get_kv("deals_cursor_ms") == "456"
    store.close()


def test_filter_new_deals_dedupes_by_ticket(tmp_path):
    store = make_store(tmp_path)
    deals = [
        {"ticket": 1, "position_id": 10, "time": "2024-01-02T00:00:00.000Z"},
        {"ticket": 2, "position_id": 10, "time": "2024-01-02T00:01:00.000Z"},
        {"ticket": 2, "position_id": 10, "time": "2024-01-02T00:01:00.000Z"},
        {"ticket": 0, "position_id": 0, "time": "2024-01-02T00:02:00.000Z"},
        {"position_id": 10, "time": "2024-01-02T00:03:00.000Z"},
        {"ticket": 3, "position_id": 12, "time": "not-a-date"},
    ]
    fresh = store.filter_new_deals(deals)
    assert [d["ticket"] for d in fresh] == [1, 2, 3]
    assert store.filter_new_deals(deals) == []
    store.close()
