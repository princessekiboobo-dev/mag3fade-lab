"""SQLite local state: FIFO outbox, KV cursors, dead letters and seen deals.

All Edge Functions used by the outbox are idempotent (dedupe by deal ticket,
snapshot timestamp, position ticket, event UUID), so resending a batch after
an uncertain network failure is safe.
"""

from __future__ import annotations

import json
import os
import sqlite3
import time
from pathlib import Path
from typing import Any, Iterable

SCHEMA = """
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_ms INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS outbox_due_idx ON outbox (seq);
CREATE TABLE IF NOT EXISTS dead_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_seq INTEGER NOT NULL,
  endpoint TEXT NOT NULL,
  payload TEXT NOT NULL,
  error TEXT NOT NULL,
  failed_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS seen_deals (
  ticket INTEGER PRIMARY KEY,
  executed_ms INTEGER,
  position_id INTEGER
);
"""


def now_ms() -> int:
    return int(time.time() * 1000)


class OutboxStore:
    def __init__(self, path: str | os.PathLike[str]):
        self.path = Path(path).expanduser()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.path), timeout=10.0)
        self.conn.row_factory = sqlite3.Row
        try:
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.DatabaseError:
            pass
        self.conn.executescript(SCHEMA)
        self.conn.commit()

    def close(self) -> None:
        try:
            self.conn.close()
        except Exception:
            pass

    # -- KV -------------------------------------------------------------------

    def get_kv(self, key: str, default: str | None = None) -> str | None:
        row = self.conn.execute("SELECT value FROM kv WHERE key = ?", (key,)).fetchone()
        return str(row["value"]) if row is not None else default

    def set_kv(self, key: str, value: str) -> None:
        with self.conn:
            self.conn.execute(
                "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, str(value)),
            )

    # -- Outbox ---------------------------------------------------------------

    def enqueue(self, endpoint: str, payload: dict[str, Any], created_at_ms: int | None = None) -> int:
        created = int(created_at_ms if created_at_ms is not None else now_ms())
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        with self.conn:
            cursor = self.conn.execute(
                "INSERT INTO outbox (endpoint, payload, created_at_ms, attempts, next_attempt_ms) VALUES (?, ?, ?, 0, 0)",
                (endpoint, body, created),
            )
            return int(cursor.lastrowid)

    def queue_depth(self) -> int:
        row = self.conn.execute("SELECT COUNT(*) AS n FROM outbox").fetchone()
        return int(row["n"]) if row is not None else 0

    def peek_oldest(self) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM outbox ORDER BY seq ASC LIMIT 1").fetchone()

    def list_outbox(self) -> list[sqlite3.Row]:
        return list(self.conn.execute("SELECT * FROM outbox ORDER BY seq ASC"))

    def delete(self, seq: int) -> None:
        with self.conn:
            self.conn.execute("DELETE FROM outbox WHERE seq = ?", (int(seq),))

    def mark_retry(self, seq: int, next_attempt_ms: int, error: str) -> None:
        with self.conn:
            self.conn.execute(
                "UPDATE outbox SET attempts = attempts + 1, next_attempt_ms = ?, last_error = ? WHERE seq = ?",
                (int(next_attempt_ms), error[:1000], int(seq)),
            )

    def dead_letter(self, seq: int, error: str, failed_at_ms: int | None = None) -> None:
        failed = int(failed_at_ms if failed_at_ms is not None else now_ms())
        row = self.conn.execute("SELECT * FROM outbox WHERE seq = ?", (int(seq),)).fetchone()
        if row is None:
            return
        with self.conn:
            self.conn.execute(
                "INSERT INTO dead_letters (original_seq, endpoint, payload, error, failed_at_ms) VALUES (?, ?, ?, ?, ?)",
                (int(row["seq"]), row["endpoint"], row["payload"], error[:1000], failed),
            )
            self.conn.execute("DELETE FROM outbox WHERE seq = ?", (int(seq),))

    def dead_letter_count(self) -> int:
        row = self.conn.execute("SELECT COUNT(*) AS n FROM dead_letters").fetchone()
        return int(row["n"]) if row is not None else 0

    def recent_dead_letters(self, limit: int = 5) -> list[sqlite3.Row]:
        return list(
            self.conn.execute(
                "SELECT id, endpoint, error, failed_at_ms FROM dead_letters ORDER BY id DESC LIMIT ?",
                (int(limit),),
            )
        )

    # -- Deal dedupe ----------------------------------------------------------

    def filter_new_deals(self, deals: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
        """Keep only deals whose ticket has not been enqueued before.

        Tickets are recorded in the local database when enqueued so overlapping
        live/backfill windows never enqueue the same deal twice.
        """
        fresh: list[dict[str, Any]] = []
        with self.conn:
            for deal in deals:
                try:
                    ticket = int(deal.get("ticket") or 0)
                except (TypeError, ValueError):
                    continue
                if ticket <= 0:
                    continue
                executed_ms = None
                time_text = deal.get("time")
                if isinstance(time_text, str) and time_text:
                    from datetime import datetime

                    try:
                        executed_ms = int(datetime.fromisoformat(time_text.replace("Z", "+00:00")).timestamp() * 1000)
                    except ValueError:
                        executed_ms = None
                cursor = self.conn.execute(
                    "INSERT OR IGNORE INTO seen_deals (ticket, executed_ms, position_id) VALUES (?, ?, ?)",
                    (ticket, executed_ms, int(deal.get("position_id") or 0)),
                )
                if cursor.rowcount:
                    fresh.append(deal)
        return fresh
