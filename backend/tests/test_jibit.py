"""Jibit inquiry integration tests: token generate/cache/refresh/
401-regenerate with a fake HTTP transport, Persian error mapping,
permission slices (jibit:read vs jibit:query vs none vs main admin),
settings main-admin-only + secret never in any response/audit, input
validation per operation group, and the addon feature switches
(Jibit + IPPanel off -> 403 feature_disabled; settings stay open;
internal SMS endpoints are not gated)."""
import json

import pytest

from database import SessionLocal
from main import app
from models import AuditLog
from routers.jibit import get_jibit_client
from services import jibit as jibit_service
from services.jibit import JibitClient, JibitError
from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

API_KEY = "jibit-api-key-123456"
SECRET_KEY = "jibit-secret-key-abcdef"


class FakeResponse:
    def __init__(self, status_code=200, payload=None, headers=None):
        self.status_code = status_code
        self._payload = payload or {}
        self.headers = headers or {}

    def json(self):
        return self._payload


class FakeTransport:
    """Records calls; answers by (method, path-suffix) queue or default."""

    def __init__(self):
        self.calls = []
        self.queue = {}

    def queue_response(self, suffix, response):
        self.queue.setdefault(suffix, []).append(response)

    def __call__(self, method, url, headers, params, json_body, timeout):
        self.calls.append({
            "method": method, "url": url, "headers": dict(headers),
            "params": params, "json": json_body, "timeout": timeout})
        for suffix, responses in self.queue.items():
            if url.endswith(suffix) and responses:
                return responses.pop(0)
        if url.endswith("/v1/tokens/generate"):
            n = sum(1 for c in self.calls if c["url"].endswith("/generate"))
            return FakeResponse(200, {"accessToken": f"access-{n}",
                                      "refreshToken": f"refresh-{n}"})
        if url.endswith("/v1/tokens/refresh"):
            return FakeResponse(200, {"accessToken": "access-refreshed",
                                      "refreshToken": "refresh-refreshed"})
        if url.endswith("/v1/balances"):
            return FakeResponse(200, {"balances": [
                {"balanceType": "PRF", "currency": "IRR", "amount": 1250000},
                {"balanceType": "POF", "currency": "IRR", "amount": 0}]})
        if url.endswith("/v1/reports/daily"):
            return FakeResponse(200, {"report": [{"services": [
                {"service": "cards", "persianName": "استعلام کارت",
                 "count": 3}]}]})
        return FakeResponse(200, {"matched": True})


@pytest.fixture()
def transport():
    fake = FakeTransport()
    jibit_service._clear_token_cache()
    app.dependency_overrides[get_jibit_client] = (
        lambda: JibitClient(transport=fake))
    yield fake
    app.dependency_overrides.pop(get_jibit_client, None)
    jibit_service._clear_token_cache()


def _configure(client, auth_headers):
    resp = client.put("/api/jibit/settings",
                      json={"api_key": API_KEY, "secret_key": SECRET_KEY},
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post("/api/roles",
                       json={"name": f"Role for {email}",
                             "permissions": permissions},
                       headers=auth_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post("/api/users",
                       json={"email": email, "password": "userpass123",
                             "role_id": resp.json()["id"]},
                       headers=auth_headers)
    assert resp.status_code == 201, resp.text
    login = client.post("/api/auth/login",
                        json={"email": email, "password": "userpass123"})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _audit_rows():
    db = SessionLocal()
    try:
        return [(r.action, r.details or "", r.result)
                for r in db.query(AuditLog).all()]
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Permissions registration
# ---------------------------------------------------------------------------

def test_permissions_registered_default_none():
    for perm in ("jibit:read", "jibit:query"):
        assert perm in ALL_PERMISSIONS
        for role, perms in ROLE_PERMISSIONS.items():
            if role != "admin":
                assert perm not in perms, (perm, role)


def test_only_4_kept_inquiry_operations_allowlisted():
    assert set(jibit_service.OPERATIONS) == {
        "identity.info", "identity.legal",
        "matching.nationalcode_mobile", "postal.address"}


# ---------------------------------------------------------------------------
# Settings: main-admin only, secret write-only
# ---------------------------------------------------------------------------

def test_settings_masked_and_secret_never_returned(client, auth_headers,
                                                    transport):
    resp = _configure(client, auth_headers)
    body = resp.text
    assert API_KEY not in body and SECRET_KEY not in body
    data = resp.json()
    assert data["configured"] is True
    assert data["api_key_masked"].endswith(API_KEY[-2:])
    assert data["enabled"] is True

    resp = client.get("/api/jibit/settings", headers=auth_headers)
    assert resp.status_code == 200
    assert API_KEY not in resp.text and SECRET_KEY not in resp.text

    # Generic settings API never exposes the config either.
    resp = client.get("/api/settings", headers=auth_headers)
    assert "jibit_config" not in resp.json()
    assert SECRET_KEY not in resp.text
    resp = client.get("/api/settings/jibit_config", headers=auth_headers)
    assert resp.status_code == 404
    resp = client.put("/api/settings/jibit_config",
                      json={"key": "jibit_config", "value": "{}"},
                      headers=auth_headers)
    assert resp.status_code == 400

    # Audit carries flags only.
    for _action, details, _result in _audit_rows():
        assert API_KEY not in details and SECRET_KEY not in details


def test_settings_main_admin_only(client, auth_headers, transport):
    reader = _user_with_permissions(client, auth_headers,
                                    "reader@example.com",
                                    ["jibit:read", "jibit:query",
                                     "settings:write"])
    assert client.get("/api/jibit/settings",
                      headers=reader).status_code == 403
    assert client.put("/api/jibit/settings",
                      json={"api_key": "x", "secret_key": "y"},
                      headers=reader).status_code == 403
    assert client.post("/api/jibit/settings/test",
                       headers=reader).status_code == 403


def test_settings_partial_update_and_clear(client, auth_headers, transport):
    _configure(client, auth_headers)
    # Empty keeps the stored secret.
    resp = client.put("/api/jibit/settings", json={"secret_key": ""},
                      headers=auth_headers)
    assert resp.json()["secret_key_configured"] is True
    # __CLEAR__ removes it.
    resp = client.put("/api/jibit/settings",
                      json={"secret_key": "__CLEAR__"},
                      headers=auth_headers)
    assert resp.json()["secret_key_configured"] is False
    assert resp.json()["configured"] is False


# ---------------------------------------------------------------------------
# Token lifecycle
# ---------------------------------------------------------------------------

def test_token_cached_across_calls(client, auth_headers, transport):
    _configure(client, auth_headers)
    for _ in range(3):
        resp = client.get("/api/jibit/balances", headers=auth_headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["balances"][0]["balanceType"] == "PRF"
    generates = [c for c in transport.calls
                 if c["url"].endswith("/v1/tokens/generate")]
    assert len(generates) == 1
    assert generates[0]["json"] == {"apiKey": API_KEY,
                                    "secretKey": SECRET_KEY}
    balance_calls = [c for c in transport.calls
                     if c["url"].endswith("/v1/balances")]
    assert all(c["headers"]["Authorization"] == "Bearer access-1"
               for c in balance_calls)
    # Every call carries a track id within the documented 50 chars.
    assert all(0 < len(c["headers"]["X-TRACK-ID"]) <= 50
               for c in transport.calls)


def test_token_refresh_before_expiry(client, auth_headers, transport):
    _configure(client, auth_headers)
    client.get("/api/jibit/balances", headers=auth_headers)
    # Age the cached access token past the refresh buffer.
    with jibit_service._token_lock:
        jibit_service._token_cache["access_expires_at"] = 0
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.status_code == 200
    refreshes = [c for c in transport.calls
                 if c["url"].endswith("/v1/tokens/refresh")]
    assert len(refreshes) == 1
    assert refreshes[0]["json"] == {"accessToken": "access-1",
                                    "refreshToken": "refresh-1"}
    last = [c for c in transport.calls if c["url"].endswith("/v1/balances")][-1]
    assert last["headers"]["Authorization"] == "Bearer access-refreshed"


def test_401_on_cached_token_regenerates_once(client, auth_headers,
                                              transport):
    _configure(client, auth_headers)
    client.get("/api/jibit/balances", headers=auth_headers)
    transport.queue_response("/v1/balances", FakeResponse(
        401, {"code": "forbidden", "message": "دسترسی مجاز نیست"}))
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    generates = [c for c in transport.calls
                 if c["url"].endswith("/v1/tokens/generate")]
    assert len(generates) == 2  # initial + one regenerate
    last = [c for c in transport.calls if c["url"].endswith("/v1/balances")][-1]
    assert last["headers"]["Authorization"] == "Bearer access-2"


def test_forbidden_on_fresh_token_surfaces(client, auth_headers, transport):
    _configure(client, auth_headers)
    transport.queue_response("/v1/balances", FakeResponse(
        403, {"code": "forbidden", "message": "اشتراک فعال نیست"}))
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.status_code == 403
    detail = resp.json()["detail"]
    assert detail["code"] == "forbidden"
    assert "اشتراک" in detail["message"] or "مجاز" in detail["message"]
    assert detail["track_id"]


def test_not_configured_error(client, auth_headers, transport):
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "not_configured"
    assert transport.calls == []


def test_connection_test_generates_and_reads_balance(client, auth_headers,
                                                     transport):
    _configure(client, auth_headers)
    resp = client.post("/api/jibit/settings/test", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["ok"] is True
    assert resp.json()["balances"][0]["amount"] == 1250000
    assert SECRET_KEY not in resp.text


# ---------------------------------------------------------------------------
# Error mapping
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("code,status", [
    ("daily_limit.reached", 429),
    ("providers.not_available", 503),
    ("server.error", 502),
    ("nationalCode.not_valid", 400),
    ("postalCode.not_found", 404),
    ("invalid.credentials", 400),
])
def test_error_mapping(client, auth_headers, transport, code, status):
    _configure(client, auth_headers)
    suffix = "/v1/tokens/generate" if code == "invalid.credentials" \
        else "/v1/balances"
    transport.queue_response(suffix, FakeResponse(
        400, {"code": code, "message": "پیام جیبیت"}))
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.status_code == status, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == code
    # Our Persian mapping wins over the upstream message, and
    # Jibit's raw code/message + tracking ID ride along verbatim.
    assert detail["message"] == jibit_service.ERROR_MESSAGES_FA[code]
    assert detail["jibit_message"] == "پیام جیبیت"
    assert detail["track_id"]


def test_legal_daily_limit_surfaces_raw_jibit_detail(
        client, auth_headers, transport):
    """Reza live 2026-12-15: legal inquiry works in Jibit's own
    panel but the panel API call returns daily_limit.reached — the
    per-service API subscription cap, not our request. The error
    must show Jibit's raw code/message/track ID plus guidance to
    check the API subscription (panel test != API subscription),
    and history must keep all of it."""
    _configure(client, auth_headers)
    transport.queue_response(
        "/v1/services/identity/legal", FakeResponse(
            429, {"code": "daily_limit.reached",
                  "message": "محدودیت روزانه تمام شده است"}))
    resp = client.post(
        "/api/jibit/query",
        json={"operation": "identity.legal",
              "params": {"nationalCode": "14012463917"}},
        headers=auth_headers)
    assert resp.status_code == 429, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "daily_limit.reached"
    assert detail["jibit_message"] == "محدودیت روزانه تمام شده است"
    assert "اشتراک API" in detail["message"]
    assert "پنل جیبیت" in detail["message"]
    assert detail["track_id"]
    # The upstream request itself is byte-exact vs the doc.
    call = [c for c in transport.calls
            if c["url"].endswith("/v1/services/identity/legal")][-1]
    assert call["method"] == "GET"
    assert call["params"] == {"nationalCode": "14012463917"}
    assert call["headers"]["Authorization"].startswith("Bearer ")
    # History keeps code + guidance + raw Jibit message + track ID.
    hist = client.get("/api/jibit/history", headers=auth_headers).json()
    row = hist["items"][0]
    assert row["status"] == "failure"
    assert row["error_code"] == "daily_limit.reached"
    assert "محدودیت روزانه تمام شده است" in row["error_message"]
    assert row["track_id"] == detail["track_id"]


def test_unknown_error_code_falls_back_to_jibit_message(
        client, auth_headers, transport):
    _configure(client, auth_headers)
    transport.queue_response("/v1/balances", FakeResponse(
        400, {"code": "brand.new_code", "message": "پیام فارسی جیبیت"}))
    resp = client.get("/api/jibit/balances", headers=auth_headers)
    assert resp.json()["detail"]["message"] == "پیام فارسی جیبیت"


# ---------------------------------------------------------------------------
# Permission slices
# ---------------------------------------------------------------------------

def test_permission_slices(client, auth_headers, transport):
    _configure(client, auth_headers)
    reader = _user_with_permissions(client, auth_headers,
                                    "jread@example.com", ["jibit:read"])
    querier = _user_with_permissions(client, auth_headers,
                                     "jquery@example.com", ["jibit:query"])
    nobody = _user_with_permissions(client, auth_headers,
                                    "jnone@example.com", [])

    assert client.get("/api/jibit/balances",
                      headers=reader).status_code == 200
    assert client.get("/api/jibit/reports/daily?yearMonthDay=040915",
                      headers=reader).status_code == 200
    assert client.post("/api/jibit/query",
                       json={"operation": "postal.address",
                             "params": {"code": "1234567890"}},
                       headers=reader).status_code == 403

    assert client.get("/api/jibit/balances",
                      headers=querier).status_code == 403
    assert client.post("/api/jibit/query",
                       json={"operation": "postal.address",
                             "params": {"code": "1234567890"}},
                       headers=querier).status_code == 200

    assert client.get("/api/jibit/balances",
                      headers=nobody).status_code == 403
    assert client.post("/api/jibit/query",
                       json={"operation": "postal.address",
                             "params": {"code": "1234567890"}},
                       headers=nobody).status_code == 403
    # Main admin: everything.
    assert client.get("/api/jibit/balances",
                      headers=auth_headers).status_code == 200


# ---------------------------------------------------------------------------
# Input validation per operation group
# ---------------------------------------------------------------------------

VALID = {
    "identity.info": {"nationalCode": "0012345678",
                            "birthDate": "13600331"},
    "identity.legal": {"nationalCode": "14012463917"},
    "matching.nationalcode_mobile": {"nationalCode": "0012345678",
                                     "mobileNumber": "09123456789"},
    "postal.address": {"code": "1234567890"},
}


def test_every_operation_validates_and_calls(client, auth_headers, transport):
    _configure(client, auth_headers)
    assert set(VALID) == set(jibit_service.OPERATIONS)
    for operation, params in VALID.items():
        resp = client.post("/api/jibit/query",
                           json={"operation": operation, "params": params},
                           headers=auth_headers)
        assert resp.status_code == 200, (operation, resp.text)
        assert resp.json()["operation"] == operation
        assert resp.json()["track_id"]
    # Removed operations are rejected by the allowlist.
    for removed in ("cards.info", "ibans.info", "postal.wgs",
                    "foreigners.identity", "social.msq", "social.sana",
                    "matching.card_name", "availability.card_to_iban",
                    "identity.similarity", "corporation.identity"):
        resp = client.post("/api/jibit/query",
                           json={"operation": removed, "params": {}},
                           headers=auth_headers)
        assert resp.status_code == 400, (removed, resp.text)


def test_legal_national_id_11_digits_accepted(
        client, auth_headers, transport):
    """Reza live 2026-12-15: شناسه ملی حقوقی 14012463917 (11 digits,
    valid check digit) was rejected as invalid. Persian digits too;
    getLegalIdentity takes it as nationalCode."""
    _configure(client, auth_headers)
    for code in ("14012463917", "۱۴۰۱۲۴۶۳۹۱۷"):
        resp = client.post(
            "/api/jibit/query",
            json={"operation": "identity.legal",
                  "params": {"nationalCode": code}},
            headers=auth_headers)
        assert resp.status_code == 200, (code, resp.text)
    sent = [c for c in transport.calls
            if "/v1/services/identity/legal" in c["url"]]
    assert [c["params"] for c in sent] == [
        {"nationalCode": "14012463917"},
        {"nationalCode": "14012463917"}]


@pytest.mark.parametrize("operation,params", [
    ("postal.address", {"code": "12345"}),
    ("postal.address", {"code": "1234567890", "wgs": "true"}),
    ("matching.nationalcode_mobile",
     {"nationalCode": "1111111111", "mobileNumber": "09123456789"}),
    ("matching.nationalcode_mobile",
     {"nationalCode": "0012345678", "mobileNumber": "08123456789"}),
    ("identity.info",
     {"nationalCode": "0012345678", "birthDate": "13601331"}),
    # Name parts were deleted (Reza, 2026-12-15): unknown param now.
    ("identity.info",
     {"nationalCode": "0012345678", "birthDate": "13600331",
      "firstName": "علی"}),
    ("identity.legal", {"nationalCode": "123"}),
    # 10-digit guild code no longer accepted (getLegalIdentity).
    ("identity.legal", {"nationalCode": "0123456789"}),
    # 11 digits but wrong check digit.
    ("identity.legal", {"nationalCode": "14012463918"}),
    ("identity.legal", {"nationalCode": "1401246391a"}),
    ("identity.legal", {"code": "14012463917"}),
    ("matching.nationalcode_mobile", {"nationalCode": "0012345678"}),
    ("unknown.operation", {}),
    ("postal.address", {}),
])
def test_invalid_inputs_rejected_before_upstream(
        client, auth_headers, transport, operation, params):
    _configure(client, auth_headers)
    before = len(transport.calls)
    resp = client.post("/api/jibit/query",
                       json={"operation": operation, "params": params},
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert len(transport.calls) == before  # nothing reached Jibit


def test_persian_digits_and_mobile_prefixes_normalized():
    query = jibit_service.validate_operation(
        "matching.nationalcode_mobile",
        {"nationalCode": "۰۰۱۲۳۴۵۶۷۸", "mobileNumber": "+989123456789"})
    assert query == {"nationalCode": "0012345678",
                     "mobileNumber": "09123456789"}


def test_daily_report_validation(client, auth_headers, transport):
    _configure(client, auth_headers)
    resp = client.get("/api/jibit/reports/daily?yearMonthDay=040915",
                      headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["report"][0]["services"][0]["count"] == 3
    resp = client.get("/api/jibit/reports/daily?yearMonthDay=123",
                      headers=auth_headers)
    assert resp.status_code == 400


def test_query_audit_masks_sensitive_inputs(client, auth_headers, transport):
    _configure(client, auth_headers)
    resp = client.post(
        "/api/jibit/query",
        json={"operation": "identity.info",
              "params": VALID["identity.info"]},
        headers=auth_headers)
    assert resp.status_code == 200
    rows = [d for a, d, _r in _audit_rows() if a == "jibit.query"]
    assert rows
    assert "0012345678" not in rows[-1]
    assert "13600331" not in rows[-1]
    assert "identity.info" in rows[-1]


# ---------------------------------------------------------------------------
# Feature switches (Jibit + IPPanel)
# ---------------------------------------------------------------------------

def test_feature_defaults_on(client, auth_headers):
    resp = client.get("/api/settings/features", headers=auth_headers)
    assert resp.json() == {"ippanel": True, "jibit": True}
    resp = client.get("/api/settings", headers=auth_headers)
    assert resp.json()["feature_ippanel_enabled"] == "on"
    assert resp.json()["feature_jibit_enabled"] == "on"


def test_jibit_off_blocks_apis_but_settings_stay(client, auth_headers,
                                                 transport):
    _configure(client, auth_headers)
    resp = client.put("/api/settings/features/jibit",
                      json={"enabled": False}, headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["jibit"] is False

    for method, url, kwargs in [
            ("get", "/api/jibit/balances", {}),
            ("get", "/api/jibit/reports/daily?yearMonthDay=040915", {}),
            ("post", "/api/jibit/query",
             {"json": {"operation": "postal.address",
                       "params": {"code": "1234567890"}}})]:
        resp = getattr(client, method)(url, headers=auth_headers, **kwargs)
        assert resp.status_code == 403, (url, resp.text)
        assert resp.json()["detail"]["code"] == "feature_disabled"
        assert resp.json()["detail"]["feature"] == "jibit"

    # Settings + test stay reachable for the main admin; keys retained.
    resp = client.get("/api/jibit/settings", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["configured"] is True
    assert resp.json()["enabled"] is False
    assert client.post("/api/jibit/settings/test",
                       headers=auth_headers).status_code == 200

    # Re-enable restores everything.
    client.put("/api/settings/features/jibit", json={"enabled": True},
               headers=auth_headers)
    assert client.get("/api/jibit/balances",
                      headers=auth_headers).status_code == 200
    # Toggle was audit-logged.
    actions = [a for a, _d, _r in _audit_rows()]
    assert actions.count("feature.toggle") == 2


def test_ippanel_off_blocks_addon_apis_not_internal_sms(
        client, auth_headers, transport):
    # Default ON: the addon API answers (400 not configured here, but
    # crucially not feature_disabled).
    resp = client.get("/api/ippanel/numbers", headers=auth_headers)
    assert resp.status_code != 403 or \
        resp.json()["detail"].get("code") != "feature_disabled"

    client.put("/api/settings/features/ippanel", json={"enabled": False},
               headers=auth_headers)
    resp = client.get("/api/ippanel/numbers", headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"
    assert resp.json()["detail"]["feature"] == "ippanel"
    resp = client.post("/api/ippanel/send", json={"sending_type": "peer_to_peer"},
                       headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"

    # Internal SMS plumbing is NOT gated (login codes/notifications
    # through IPPanel keep working): /api/sms/* must not answer
    # feature_disabled.
    resp = client.get("/api/sms/balance", headers=auth_headers)
    assert not (resp.status_code == 403
                and isinstance(resp.json().get("detail"), dict)
                and resp.json()["detail"].get("code") == "feature_disabled")

    # Re-enable restores the addon API.
    client.put("/api/settings/features/ippanel", json={"enabled": True},
               headers=auth_headers)
    resp = client.get("/api/ippanel/numbers", headers=auth_headers)
    assert not (resp.status_code == 403
                and isinstance(resp.json().get("detail"), dict)
                and resp.json()["detail"].get("code") == "feature_disabled")


def test_feature_toggle_main_admin_only(client, auth_headers):
    manager = _user_with_permissions(client, auth_headers,
                                     "mgr@example.com",
                                     ["settings:write", "sms:write"])
    for name in ("jibit", "ippanel"):
        resp = client.put(f"/api/settings/features/{name}",
                          json={"enabled": False}, headers=manager)
        assert resp.status_code == 403
    resp = client.put("/api/settings/features/nope",
                      json={"enabled": False}, headers=auth_headers)
    assert resp.status_code == 404
    resp = client.put("/api/settings/features/jibit",
                      json={"enabled": "off"}, headers=auth_headers)
    assert resp.status_code == 400
    # Still on after the refused toggles.
    assert client.get("/api/settings/features",
                      headers=auth_headers).json() == {
                          "ippanel": True, "jibit": True}


# ---------------------------------------------------------------------------
# Inquiry history («استعلام‌های انجام‌شده» tab)
# ---------------------------------------------------------------------------

def _query(client, headers, operation, params):
    return client.post("/api/jibit/query",
                       json={"operation": operation, "params": params},
                       headers=headers)


def test_history_written_on_success_unmasked(client, auth_headers, transport):
    _configure(client, auth_headers)
    transport.queue_response("/v1/services/postal", FakeResponse(200, {
        "code": "1234567890",
        "addressInfo": {"postalCode": "1234567890", "province": "تهران",
                        "county": "تهران", "district": "روستای نمونه",
                        "districtDescription": "توضیح اضافه",
                        "address": "تهران، خیابان ولیعصر، پلاک ۱۲"}}))
    resp = _query(client, auth_headers, "postal.address",
                  {"code": "1234567890"})
    assert resp.status_code == 200, resp.text

    resp = client.get("/api/jibit/history", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total"] == 1 and body["page"] == 1
    item = body["items"][0]
    assert item["operation"] == "postal.address"
    assert item["status"] == "success"
    assert item["actor_email"]
    assert item["track_id"]
    assert item["created_at"].endswith("Z")
    # Inputs stored in FULL (Reza 2026-12-15: performed inquiries
    # must not be masked, for later viewing).
    assert item["inputs"]["code"] == "1234567890"
    assert "••••" not in resp.text
    assert item["actor_email"] in body["admins"]

    detail = client.get(f"/api/jibit/history/{item['id']}",
                        headers=auth_headers)
    assert detail.status_code == 200, detail.text
    result = detail.json()["result"]
    # Result snapshot: full values, answer readable.
    # Duplicate top-level code + description fields stripped (Reza).
    assert "code" not in result
    assert "districtDescription" not in result["addressInfo"]
    assert result["addressInfo"]["county"] == "تهران"
    assert result["addressInfo"]["postalCode"] == "1234567890"
    assert result["addressInfo"]["province"] == "تهران"
    assert "••••" not in detail.text


def test_history_written_on_failure(client, auth_headers, transport):
    _configure(client, auth_headers)
    transport.queue_response("/v1/services/identity/legal",
        FakeResponse(400, {"code": "legal_identity_info.not_found",
                           "message": "اطلاعات حقوقی یافت نشد."},
                     headers={"X-TRACK-ID": "track-fail-1"}))
    resp = _query(client, auth_headers, "identity.legal",
                  {"nationalCode": "14012463917"})
    assert resp.status_code == 404

    # Validation failure is recorded too, with the submitted values
    # for the operation's known fields (full, for later viewing).
    resp = _query(client, auth_headers, "matching.nationalcode_mobile",
                  {"nationalCode": "123", "mobileNumber": "09123456789"})
    assert resp.status_code == 400

    body = client.get("/api/jibit/history?status=failure",
                      headers=auth_headers).json()
    assert body["total"] == 2
    by_op = {i["operation"]: i for i in body["items"]}
    assert by_op["identity.legal"]["error_code"] == "legal_identity_info.not_found"
    assert by_op["identity.legal"]["error_message"]
    assert by_op["identity.legal"]["track_id"] == "track-fail-1"
    assert by_op["identity.legal"]["inputs"]["nationalCode"] == "14012463917"
    assert by_op["matching.nationalcode_mobile"]["error_code"] == "invalid.input"
    assert by_op["matching.nationalcode_mobile"]["inputs"] == {
        "nationalCode": "123", "mobileNumber": "09123456789"}
    detail = client.get(
        f"/api/jibit/history/{by_op['identity.legal']['id']}",
        headers=auth_headers).json()
    assert detail["result"] is None


def test_history_filters_pagination_search(client, auth_headers, transport):
    _configure(client, auth_headers)
    for _ in range(3):
        assert _query(client, auth_headers, "postal.address",
                      {"code": "1234567890"}).status_code == 200
    assert _query(client, auth_headers, "matching.nationalcode_mobile",
                  {"nationalCode": "0012345678",
                   "mobileNumber": "09123456789"}).status_code == 200

    page1 = client.get("/api/jibit/history?per_page=2&page=1",
                       headers=auth_headers).json()
    assert page1["total"] == 4 and page1["pages"] == 2
    assert len(page1["items"]) == 2
    page2 = client.get("/api/jibit/history?per_page=2&page=2",
                       headers=auth_headers).json()
    assert len(page2["items"]) == 2
    assert page1["items"][0]["id"] > page2["items"][0]["id"]  # newest first

    by_op = client.get("/api/jibit/history?operation=matching.nationalcode_mobile",
                       headers=auth_headers).json()
    assert by_op["total"] == 1
    assert by_op["items"][0]["inputs"]["nationalCode"] == "0012345678"

    # Search sees full stored inputs (no masking): the 3 postal rows
    # plus the matching row (national code/mobile contain 123).
    by_search = client.get("/api/jibit/history?search=123",
                           headers=auth_headers).json()
    assert by_search["total"] == 4
    by_admin = client.get(
        f"/api/jibit/history?admin={page1['admins'][0]}",
        headers=auth_headers).json()
    assert by_admin["total"] == 4
    future = client.get("/api/jibit/history?date_from=2999-01-01",
                        headers=auth_headers).json()
    assert future["total"] == 0
    today = client.get("/api/jibit/history?date_to=2999-01-01",
                       headers=auth_headers).json()
    assert today["total"] == 4
    bad = client.get("/api/jibit/history?status=nope",
                     headers=auth_headers)
    assert bad.status_code == 400
    missing = client.get("/api/jibit/history/999999",
                         headers=auth_headers)
    assert missing.status_code == 404


def test_history_permission_and_feature_gate(client, auth_headers, transport):
    _configure(client, auth_headers)
    assert _query(client, auth_headers, "postal.address",
                  {"code": "1234567890"}).status_code == 200

    reader = _user_with_permissions(client, auth_headers,
                                    "jibit-reader@example.com",
                                    ["jibit:read"])
    assert client.get("/api/jibit/history",
                      headers=reader).status_code == 200
    no_perm = _user_with_permissions(client, auth_headers,
                                     "jibit-none@example.com", [])
    assert client.get("/api/jibit/history",
                      headers=no_perm).status_code == 403
    assert client.get("/api/jibit/history/1",
                      headers=no_perm).status_code == 403

    client.put("/api/settings/features/jibit", json={"enabled": False},
               headers=auth_headers)
    resp = client.get("/api/jibit/history", headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"
    resp = client.get("/api/jibit/history/1", headers=auth_headers)
    assert resp.status_code == 403
    client.put("/api/settings/features/jibit", json={"enabled": True},
               headers=auth_headers)
    assert client.get("/api/jibit/history",
                      headers=auth_headers).status_code == 200


def test_sanitize_result_unit():
    # Full values stored (Reza: no masking); only credential-named
    # fields are redacted so secrets/tokens are never persisted.
    stored = jibit_service.sanitize_result({
        "matched": True,
        "nationalCode": "0012345678",
        "owners": [{"firstName": "علی", "mobileNumber": "09123456789"}],
        "accessToken": "should-not-stay",
        "note": "6037991234567890",
    })
    assert stored["matched"] is True
    assert stored["nationalCode"] == "0012345678"
    assert stored["owners"][0]["firstName"] == "علی"
    assert stored["owners"][0]["mobileNumber"] == "09123456789"
    assert stored["accessToken"] == "[redacted]"
    assert stored["note"] == "6037991234567890"


def test_description_fields_never_returned_or_stored(
        client, auth_headers, transport):
    """Reza 2026-12-15: «حتی ذخیرشون هم نکن» — explanation fields of
    every operation are stripped before return AND history storage."""
    _configure(client, auth_headers)
    shapes = [
        ("identity.info", "/v1/services/identity",
         {"nationalCode": "0012345678", "birthDate": "13600331"},
         {"identityInfo": {"firstName": "علی",
                           "nationalCode": "0012345678",
                           "birthDate": "13600331",
                           "genderDescription": "مرد",
                           "توضیح": "اضافه"},
          "explanation": "اضافه"}),
        ("identity.legal", "/v1/services/identity/legal",
         {"nationalCode": "14012463917"},
         {"legalIdentityInfo": {"name": "شرکت نمونه",
                                "nationalCode": "14012463917",
                                "companyTypeDescription": "سهامی خاص",
                                "stateDescription": "فعال",
                                "description": "اضافه"}}),
        ("matching.nationalcode_mobile", "/v1/services/matching",
         {"nationalCode": "0012345678", "mobileNumber": "09123456789"},
         {"matched": True, "matchDescription": "تطابق دارد",
          "explanationText": "اضافه"}),
        ("postal.address", "/v1/services/postal",
         {"code": "1234567890"},
         {"code": "1234567890",
          "addressInfo": {"postalCode": "1234567890",
                          "province": "تهران",
                          "districtDescription": "مرکزی",
                          "streetDescription": "خیابان امام خمینی"}}),
    ]
    for operation, suffix, params, payload in shapes:
        transport.queue_response(suffix, FakeResponse(200, payload))
        resp = _query(client, auth_headers, operation, params)
        assert resp.status_code == 200, resp.text
        assert "اضافه" not in resp.text, operation
        assert "Description" not in resp.text.replace(
            "companyTypeDescription", ""), operation
    # Company type (a value, not an explanation) survives.
    history = client.get("/api/jibit/history?per_page=10",
                         headers=auth_headers).json()
    assert history["total"] == 4
    for item in history["items"]:
        detail = client.get(f"/api/jibit/history/{item['id']}",
                            headers=auth_headers)
        assert "اضافه" not in detail.text, item["operation"]
        assert "Description" not in detail.text.replace(
            "companyTypeDescription", ""), item["operation"]
    legal = next(i for i in history["items"]
                 if i["operation"] == "identity.legal")
    detail = client.get(f"/api/jibit/history/{legal['id']}",
                        headers=auth_headers).json()
    assert detail["result"]["legalIdentityInfo"][
        "companyTypeDescription"] == "سهامی خاص"


def test_legacy_history_row_cleaned_on_read(client, auth_headers):
    """Old stored postal snapshot (Reza screenshot): duplicate code,
    توضیح rows, طبقه/پلاک 0 never display again."""
    from models import JibitInquiryHistory
    db = SessionLocal()
    try:
        db.add(JibitInquiryHistory(
            actor_email="demo@demo.com", operation="postal.address",
            status="success",
            inputs_json=json.dumps({"code": "6561234575"}),
            result_json=json.dumps({
                "code": "6561234575",
                "addressInfo": {
                    "postalCode": "6561234575", "province": "همدان",
                    "district": "اسله", "city": "فامنین", "floor": 0,
                    "districtDescription": "مرکزی", "village": "مفتح",
                    "streetDescription": "خیابان امام خمینی",
                    "no": 0}}),
            track_id="lmp-legacy-1"))
        db.commit()
    finally:
        db.close()
    items = client.get("/api/jibit/history",
                       headers=auth_headers).json()["items"]
    detail = client.get(f"/api/jibit/history/{items[0]['id']}",
                        headers=auth_headers)
    assert detail.status_code == 200, detail.text
    result = detail.json()["result"]
    assert "code" not in result
    assert "Description" not in detail.text
    assert "مرکزی" not in detail.text
    assert result["addressInfo"]["postalCode"] == "6561234575"
    assert result["addressInfo"]["province"] == "همدان"


def test_history_note_edit_and_delete(client, auth_headers, transport):
    """Reza 2026-12-15: per-row ویرایش (note only) + حذف."""
    _configure(client, auth_headers)
    assert _query(client, auth_headers, "postal.address",
                  {"code": "1234567890"}).status_code == 200
    item = client.get("/api/jibit/history",
                      headers=auth_headers).json()["items"][0]
    assert item["note"] is None

    resp = client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": "  برای مشتری نمونه  "},
                        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["note"] == "برای مشتری نمونه"
    # Record itself untouched.
    assert resp.json()["inputs"]["code"] == "1234567890"
    listed = client.get("/api/jibit/history?search=مشتری",
                        headers=auth_headers).json()
    assert listed["total"] == 1
    assert listed["items"][0]["note"] == "برای مشتری نمونه"

    # Editing anything but the note is refused.
    resp = client.patch(f"/api/jibit/history/{item['id']}",
                        json={"inputs": {"code": "9999999999"}},
                        headers=auth_headers)
    assert resp.status_code == 400
    resp = client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": "x" * 1001}, headers=auth_headers)
    assert resp.status_code == 400
    resp = client.patch("/api/jibit/history/999999",
                        json={"note": "x"}, headers=auth_headers)
    assert resp.status_code == 404

    # Clear the note, then delete the row.
    resp = client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": ""}, headers=auth_headers)
    assert resp.json()["note"] is None
    resp = client.delete(f"/api/jibit/history/{item['id']}",
                         headers=auth_headers)
    assert resp.status_code == 200 and resp.json()["deleted"] == 1
    assert client.get("/api/jibit/history",
                      headers=auth_headers).json()["total"] == 0
    resp = client.delete(f"/api/jibit/history/{item['id']}",
                         headers=auth_headers)
    assert resp.status_code == 404

    actions = [a for a, _, _ in _audit_rows()]
    assert "jibit.history.update" in actions
    assert "jibit.history.delete" in actions
    # Note content never reaches the audit log.
    assert all("مشتری نمونه" not in d for _, d, _ in _audit_rows())


def test_history_edit_delete_permissions_and_delete_all(
        client, auth_headers, transport):
    _configure(client, auth_headers)
    for _ in range(2):
        assert _query(client, auth_headers, "postal.address",
                      {"code": "1234567890"}).status_code == 200
    item = client.get("/api/jibit/history",
                      headers=auth_headers).json()["items"][0]

    # jibit:read alone cannot edit or delete.
    reader = _user_with_permissions(client, auth_headers,
                                    "jibit-hist-reader@example.com",
                                    ["jibit:read"])
    assert client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": "x"},
                        headers=reader).status_code == 403
    assert client.delete(f"/api/jibit/history/{item['id']}",
                         headers=reader).status_code == 403
    assert client.delete("/api/jibit/history",
                         headers=reader).status_code == 403

    # jibit:query can edit + delete one, but bulk clear is main-admin.
    querier = _user_with_permissions(client, auth_headers,
                                     "jibit-hist-querier@example.com",
                                     ["jibit:read", "jibit:query"])
    assert client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": "یادداشت"},
                        headers=querier).status_code == 200
    assert client.delete("/api/jibit/history",
                         headers=querier).status_code == 403

    # Feature off blocks edit/delete too.
    client.put("/api/settings/features/jibit", json={"enabled": False},
               headers=auth_headers)
    resp = client.patch(f"/api/jibit/history/{item['id']}",
                        json={"note": "y"}, headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"
    assert client.delete(f"/api/jibit/history/{item['id']}",
                         headers=auth_headers).status_code == 403
    assert client.delete("/api/jibit/history",
                         headers=auth_headers).status_code == 403
    client.put("/api/settings/features/jibit", json={"enabled": True},
               headers=auth_headers)

    resp = client.delete("/api/jibit/history", headers=auth_headers)
    assert resp.status_code == 200 and resp.json()["deleted"] == 2
    assert client.get("/api/jibit/history",
                      headers=auth_headers).json()["total"] == 0
    assert "jibit.history.delete_all" in [a for a, _, _ in _audit_rows()]


def test_identity_and_legal_exact_endpoints_and_cleaning(
        client, auth_headers, transport):
    """getIdentity / getLegalIdentity per developers.jibit.ir saved
    pages (Reza 2026-12-15): exact paths+params, duplicate echoes,
    internal codes and unrequested sections stripped."""
    _configure(client, auth_headers)
    transport.queue_response("/v1/services/identity", FakeResponse(200, {
        "nationalCode": "0012345678", "birthDate": "13600331",
        "identityInfo": {
            "nationalCode": "0012345678", "birthDate": "13600331",
            "firstName": "علی", "lastName": "رضایی",
            "fatherName": "حسن", "gender": "MALE",
            "identificationNumber": 12345,
            "identificationSerialCode": "الف",
            "identificationSerialNumber": 67890,
            "birthPlaceCode": 1, "birthPlace": "تهران",
            "alive": True, "description": "توضیح اضافی"}}))
    resp = _query(client, auth_headers, "identity.info",
                  {"nationalCode": "0012345678", "birthDate": "13600331"})
    assert resp.status_code == 200, resp.text
    result = resp.json()["result"]
    assert set(result) == {"identityInfo"}
    assert result["identityInfo"]["firstName"] == "علی"
    assert "description" not in result["identityInfo"]
    call = [c for c in transport.calls
            if c["url"].endswith("/v1/services/identity")][-1]
    assert call["method"] == "GET"
    assert call["params"] == {"nationalCode": "0012345678",
                              "birthDate": "13600331"}

    transport.queue_response("/v1/services/identity/legal",
        FakeResponse(200, {
            "nationalCode": "14012463917",
            "legalIdentityInfo": {
                "nationalCode": "14012463917", "name": "شرکت نمونه",
                "economicCode": "411234567890",
                "registerNumber": "123456", "postalCode": "1234567890",
                "address": "تهران", "addressInfo": {
                    "province": "تهران", "city": "تهران"},
                "companyTypeId": 2,
                "companyTypeDescription": "سهامی خاص",
                "state": "فعال", "stateCode": "1", "typeCode": "2",
                "members": [{"firstName": "علی"}],
                "description": "توضیح اضافی"},
            "query": "14012463917"}))
    resp = _query(client, auth_headers, "identity.legal",
                  {"nationalCode": "14012463917"})
    assert resp.status_code == 200, resp.text
    result = resp.json()["result"]
    assert set(result) == {"legalIdentityInfo"}
    info = result["legalIdentityInfo"]
    assert info["name"] == "شرکت نمونه"
    assert info["companyTypeDescription"] == "سهامی خاص"
    assert info["addressInfo"] == {"province": "تهران", "city": "تهران"}
    for dropped in ("companyTypeId", "stateCode", "typeCode",
                    "members", "description"):
        assert dropped not in info
    call = [c for c in transport.calls
            if c["url"].endswith("/v1/services/identity/legal")][-1]
    assert call["params"] == {"nationalCode": "14012463917"}
