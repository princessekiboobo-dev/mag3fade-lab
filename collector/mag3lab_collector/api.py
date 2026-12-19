"""HTTP client for the Mag3Lab Edge Functions (standard library only).

Every call carries the public anon key in `apikey` and the collector's own
64-hex token in `X-Collector-Token`. No service-role key is ever used.
"""

from __future__ import annotations

import json
import socket
import urllib.error
import urllib.request
from typing import Any, Callable

from .errors import ApiError, CollectorAuthError
from .version import USER_AGENT

Opener = Callable[..., Any]

RETRYABLE_STATUS = {408, 409, 425, 429}


def _parse_error_body(raw: bytes) -> tuple[str, str]:
    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
        if isinstance(payload, dict):
            return str(payload.get("error") or "request_failed"), str(payload.get("message") or "")
    except Exception:
        pass
    text = raw.decode("utf-8", errors="replace").strip()
    return "request_failed", text[:300]


class CollectorApi:
    """POST-only client for collector-* Edge Functions."""

    def __init__(
        self,
        base_url: str,
        anon_key: str,
        collector_token: str,
        timeout: float = 20.0,
        opener: Opener | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.anon_key = anon_key.strip()
        self.collector_token = collector_token.strip().lower()
        self.timeout = timeout
        self._opener = opener or urllib.request.urlopen

    def post(self, function_slug: str, payload: dict[str, Any], timeout: float | None = None) -> dict[str, Any]:
        url = f"{self.base_url}/functions/v1/{function_slug}"
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "apikey": self.anon_key,
                "X-Collector-Token": self.collector_token,
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with self._opener(request, timeout=timeout or self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            raw_error = exc.read() if hasattr(exc, "read") else b""
            code, message = _parse_error_body(raw_error)
            status = int(exc.code)
            if status in (401, 403) or code in ("invalid_collector_token", "collector_revoked"):
                raise CollectorAuthError(
                    message or "Collector token is invalid or revoked. Pair the collector again."
                ) from exc
            retryable = status in RETRYABLE_STATUS or status >= 500
            raise ApiError(status, code, message or f"HTTP {status}", retryable=retryable) from exc
        except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
            raise ApiError(0, "network_error", f"Could not reach {function_slug}: {exc}", retryable=True) from exc

        try:
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
        except json.JSONDecodeError as exc:
            raise ApiError(200, "invalid_response", f"{function_slug} returned non-JSON data.", retryable=True) from exc
        if not isinstance(parsed, dict):
            raise ApiError(200, "invalid_response", f"{function_slug} returned an unexpected body.", retryable=True)
        if parsed.get("ok") is False:
            code = str(parsed.get("error") or "request_failed")
            message = str(parsed.get("message") or "")
            if code in ("invalid_collector_token", "collector_revoked"):
                raise CollectorAuthError(message or "Collector token is invalid or revoked.")
            raise ApiError(200, code, message or "Request was rejected.", retryable=False)
        return parsed

    # Convenience wrappers -----------------------------------------------------

    def heartbeat(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-heartbeat", payload)

    def account(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-account", payload)

    def positions(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-positions", payload)

    def deals(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-deals", payload)

    def events(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-events", payload)

    def prices(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-prices", payload)

    def reconciliation(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.post("collector-reconciliation", payload)
