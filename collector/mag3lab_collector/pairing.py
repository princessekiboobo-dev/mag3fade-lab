"""One-time pairing code exchange (no collector token required yet)."""

from __future__ import annotations

import json
import re
import socket
import urllib.error
import urllib.request
from typing import Any, Callable

from .config import ensure_public_key, normalize_supabase_url
from .errors import ConfigError, PairingError
from .version import USER_AGENT, VERSION

ALPHABET_PATTERN = re.compile(r"[^A-Z0-9]")
UUID_PATTERN = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
TOKEN_PATTERN = re.compile(r"^[a-f0-9]{64}$")


def normalize_pairing_code(code: str) -> str:
    """Strip formatting and validate the 8-character pairing code."""
    compact = ALPHABET_PATTERN.sub("", (code or "").upper())
    if len(compact) != 8:
        raise PairingError("invalid_pairing_code", "Pairing code must contain 8 letters/digits (format XXXX-XXXX).")
    return compact


def format_pairing_code(compact: str) -> str:
    return f"{compact[:4]}-{compact[4:]}"


def pair_collector(
    supabase_url: str,
    supabase_anon_key: str,
    pairing_code: str,
    collector_name: str = "Mag3Lab Collector",
    hostname: str | None = None,
    platform: str = "windows",
    version: str = VERSION,
    metadata: dict[str, Any] | None = None,
    timeout: float = 20.0,
    opener: Callable[..., Any] | None = None,
) -> dict[str, str]:
    """Exchange a one-time code for a collector token.

    Returns {"collector_id", "collector_token", "token_prefix"}. Raises
    PairingError on failure. The token is never logged here.
    """
    try:
        base_url = normalize_supabase_url(supabase_url)
        anon_key = ensure_public_key(supabase_anon_key)
    except ConfigError as exc:
        raise PairingError("invalid_configuration", str(exc)) from exc

    compact_code = normalize_pairing_code(pairing_code)
    payload = {
        "action": "exchange",
        "pairing_code": format_pairing_code(compact_code),
        "collector_name": (collector_name or "Mag3Lab Collector").strip()[:100] or "Mag3Lab Collector",
        "hostname": (hostname if hostname is not None else socket.gethostname())[:200],
        "platform": (platform or "windows")[:80],
        "version": (version or VERSION)[:40],
        "metadata": metadata if isinstance(metadata, dict) else {},
    }
    request = urllib.request.Request(
        f"{base_url}/functions/v1/collector-pair",
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "apikey": anon_key,
            "User-Agent": USER_AGENT,
        },
    )

    open_fn = opener or urllib.request.urlopen
    try:
        with open_fn(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        body = exc.read() if hasattr(exc, "read") else b""
        code, message = _error_from_body(body)
        if exc.code >= 500:
            raise PairingError("pairing_service_unavailable", message or f"Pairing service returned HTTP {exc.code}.") from exc
        raise PairingError(code, message or "Pairing code is invalid, used, revoked or expired.") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise PairingError("network_error", f"Could not reach the pairing service: {exc}") from exc

    try:
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
    except json.JSONDecodeError as exc:
        raise PairingError("invalid_response", "Pairing service returned non-JSON data.") from exc
    if not isinstance(parsed, dict) or parsed.get("ok") is not True:
        code, message = _error_from_body(raw)
        raise PairingError(code, message or "Pairing failed.")

    collector_id = str(parsed.get("collector_id") or "")
    token = str(parsed.get("collector_token") or "").strip().lower()
    if not UUID_PATTERN.match(collector_id):
        raise PairingError("invalid_response", "Pairing response did not include a valid collector id.")
    if not TOKEN_PATTERN.match(token):
        raise PairingError("invalid_response", "Pairing response did not include a valid collector token.")
    return {
        "collector_id": collector_id,
        "collector_token": token,
        "token_prefix": str(parsed.get("token_prefix") or token[:8]),
    }


def _error_from_body(raw: bytes) -> tuple[str, str]:
    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
        if isinstance(payload, dict):
            return str(payload.get("error") or "pairing_failed"), str(payload.get("message") or "")
    except Exception:
        pass
    return "pairing_failed", raw.decode("utf-8", errors="replace").strip()[:300]
