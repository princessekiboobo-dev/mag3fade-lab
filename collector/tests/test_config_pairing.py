import base64
import io
import json
import urllib.error
import uuid

import pytest

from mag3lab_collector.config import (
    CollectorConfig,
    ConfigError,
    ensure_public_key,
    jwt_role,
    load_config,
    normalize_supabase_url,
    save_config,
)
from mag3lab_collector.errors import PairingError
from mag3lab_collector.pairing import format_pairing_code, normalize_pairing_code, pair_collector


def _jwt(payload: dict) -> str:
    def b64(obj: dict) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")

    return f"{b64({'alg': 'HS256', 'typ': 'JWT'})}.{b64(payload)}.fake-signature"


ANON_KEY = _jwt({"role": "anon", "iss": "supabase"})
SERVICE_KEY = _jwt({"role": "service_role", "iss": "supabase"})
UUID = "11111111-1111-4111-8111-111111111111"
TOKEN = "a" * 64


class FakeResponse:
    def __init__(self, payload: dict, status: int = 200):
        self._body = json.dumps(payload).encode()
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def make_opener(response=None, error: urllib.error.HTTPError | None = None):
    calls = []

    def opener(request, timeout=None):
        calls.append({"url": request.full_url, "headers": dict(request.header_items()), "body": json.loads(request.data), "timeout": timeout})
        if error is not None:
            raise error
        return FakeResponse(response or {})

    opener.calls = calls
    return opener


def test_pairing_code_normalization_and_formatting():
    assert normalize_pairing_code("abcd-2345") == "ABCD2345"
    assert normalize_pairing_code(" AB CD 2345 ") == "ABCD2345"
    assert format_pairing_code("ABCD2345") == "ABCD-2345"
    with pytest.raises(PairingError):
        normalize_pairing_code("ABC-123")


def test_public_key_validation_rejects_secret_and_service_role_keys():
    assert ensure_public_key(ANON_KEY) == ANON_KEY
    assert jwt_role(ANON_KEY) == "anon"
    assert jwt_role(SERVICE_KEY) == "service_role"
    with pytest.raises(ConfigError):
        ensure_public_key(SERVICE_KEY)
    with pytest.raises(ConfigError):
        ensure_public_key("sb_secret_abcdef")
    with pytest.raises(ConfigError):
        ensure_public_key("")
    with pytest.raises(ConfigError):
        ensure_public_key("anon key with spaces")


def test_url_validation():
    assert normalize_supabase_url("https://abc.supabase.co/") == "https://abc.supabase.co"
    with pytest.raises(ConfigError):
        normalize_supabase_url("http://")
    with pytest.raises(ConfigError):
        normalize_supabase_url("ftp://abc.supabase.co")
    with pytest.raises(ConfigError):
        normalize_supabase_url("https://abc.supabase.co?x=1")


def test_config_round_trip_and_secret_refusal(tmp_path):
    path = tmp_path / "collector.json"
    config = CollectorConfig(
        supabase_url="https://abc.supabase.co/",
        supabase_anon_key=ANON_KEY,
        collector_token=TOKEN,
        collector_id=UUID,
        collector_name="VPS collector",
        backfill_days=30,
    )
    saved = save_config(config, path)
    assert saved == path
    loaded = load_config(path)
    assert loaded.supabase_url == "https://abc.supabase.co"
    assert loaded.collector_token == TOKEN
    assert loaded.collector_id == UUID
    assert loaded.backfill_days == 30
    assert "service_role" not in path.read_text()

    raw = json.loads(path.read_text())
    raw["supabase_anon_key"] = SERVICE_KEY
    path.write_text(json.dumps(raw))
    with pytest.raises(ConfigError):
        load_config(path)


def test_load_config_rejects_missing_token_when_required(tmp_path):
    path = tmp_path / "collector.json"
    config = CollectorConfig(supabase_url="https://abc.supabase.co", supabase_anon_key=ANON_KEY, collector_id=UUID)
    save_config(config, path)
    assert load_config(path, require_token=False).collector_token == ""
    with pytest.raises(ConfigError):
        load_config(path, require_token=True)


def test_pair_collector_exchanges_code(monkeypatch):
    opener = make_opener({"ok": True, "collector_id": UUID, "collector_token": TOKEN, "token_prefix": TOKEN[:8]})
    result = pair_collector(
        supabase_url="https://abc.supabase.co/",
        supabase_anon_key=ANON_KEY,
        pairing_code="abcd-2345",
        collector_name="VPS",
        hostname="vps-host",
        opener=opener,
    )
    assert result == {"collector_id": UUID, "collector_token": TOKEN, "token_prefix": TOKEN[:8]}
    call = opener.calls[0]
    assert call["url"] == "https://abc.supabase.co/functions/v1/collector-pair"
    assert call["headers"]["Apikey"] == ANON_KEY
    assert "X-Collector-Token" not in call["headers"]
    assert call["body"]["action"] == "exchange"
    assert call["body"]["pairing_code"] == "ABCD-2345"
    assert call["body"]["hostname"] == "vps-host"
    assert call["body"]["platform"] == "windows"


def test_pair_collector_reports_invalid_or_expired_code():
    body = json.dumps({"ok": False, "error": "invalid_or_expired_code", "message": "Pairing code is invalid, used, revoked or expired."}).encode()
    error = urllib.error.HTTPError(
        "https://abc.supabase.co/functions/v1/collector-pair", 400, "Bad Request", hdrs=None, fp=io.BytesIO(body)
    )
    opener = make_opener(error=error)
    with pytest.raises(PairingError) as excinfo:
        pair_collector("https://abc.supabase.co", ANON_KEY, "ABCD-2345", opener=opener)
    assert excinfo.value.code == "invalid_or_expired_code"
    assert "expired" in excinfo.value.message


def test_pair_collector_rejects_service_role_key_before_network():
    opener = make_opener({"ok": True, "collector_id": UUID, "collector_token": TOKEN})
    with pytest.raises(PairingError) as excinfo:
        pair_collector("https://abc.supabase.co", SERVICE_KEY, "ABCD-2345", opener=opener)
    assert excinfo.value.code == "invalid_configuration"
    assert opener.calls == []


def test_pair_collector_rejects_bad_response_token():
    opener = make_opener({"ok": True, "collector_id": UUID, "collector_token": "not-a-token"})
    with pytest.raises(PairingError) as excinfo:
        pair_collector("https://abc.supabase.co", ANON_KEY, "ABCD-2345", opener=opener)
    assert excinfo.value.code == "invalid_response"
