"""Phone login (v3.0.14): SMS code request + verify via
twofa_delivery (mocked SMS, never live). The SMS code is the
possession proof — a successful verify returns a JWT directly."""
import time

import pytest

from services import social_auth
from services import twofa_delivery as delivery


@pytest.fixture(autouse=True)
def _reset_delivery_store():
    delivery._store.clear()
    yield
    delivery._store.clear()


def _user_id(client, auth_headers):
    resp = client.get("/api/users", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()[0]["id"]


def _set_phone(client, auth_headers, phone, uid=None):
    uid = uid if uid is not None else _user_id(client, auth_headers)
    resp = client.put(
        f"/api/users/{uid}", json={"phone": phone}, headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    return uid


def _make_user(client, auth_headers, email, phone=None, password="userpass123"):
    created = client.post(
        "/api/users",
        json={"email": email, "password": password, "role": "viewer"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    uid = created.json()["id"]
    if phone is not None:
        _set_phone(client, auth_headers, phone, uid=uid)
    return uid


def _request_code(client, phone):
    return client.post("/api/auth/phone/request-code", json={"phone": phone})


# --- normalization (unit) ---------------------------------------------------

def test_normalize_phone():
    assert social_auth.normalize_phone("+989121234567") == "09121234567"
    assert social_auth.normalize_phone("989121234567") == "09121234567"
    assert social_auth.normalize_phone("0912-345-6789") == "09123456789"
    assert social_auth.normalize_phone("+98 912 345 6789") == "09123456789"
    assert social_auth.normalize_phone("09121234567") == "09121234567"


def test_find_user_by_phone_matches_normalized_forms(client, auth_headers):
    uid = _set_phone(client, auth_headers, "09121234567")
    from database import SessionLocal

    db = SessionLocal()
    try:
        matches = social_auth.find_user_by_phone(db, "09121234567")
        assert [u.id for u in matches] == [uid]
        assert social_auth.find_user_by_phone(db, "09129999999") == []
    finally:
        db.close()


# --- request-code + verify --------------------------------------------------

def test_request_code_sends_sms_and_verify_returns_jwt(
    client, auth_headers, monkeypatch
):
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    uid = _set_phone(client, auth_headers, "09121234567")
    # Request with the +98 form; the stored number is the 09 form.
    resp = _request_code(client, "+989121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["sent"] is True
    assert resp.json()["destination"] == "09***67"
    assert len(sent) == 1
    assert sent[0][0] == "09121234567"
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    verify = client.post(
        "/api/auth/phone/verify",
        json={"phone": "+989121234567", "code": code},
    )
    assert verify.status_code == 200, verify.text
    assert verify.json()["access_token"]
    headers = {"Authorization": f"Bearer {verify.json()['access_token']}"}
    assert client.get("/api/auth/2fa/status", headers=headers).status_code == 200


def test_verify_wrong_code_401(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    resp = client.post(
        "/api/auth/phone/verify",
        json={"phone": "09121234567", "code": "000000"},
    )
    assert resp.status_code == 401


def test_verify_reused_code_401(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    code = delivery.pending_code_for(uid)
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )
    # Single-use: the same code no longer works.
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 401
    )


def test_verify_expired_code_401(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    code = delivery.pending_code_for(uid)
    delivery._store[uid]["expires_at"] = time.time() - 1
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 401
    )


def test_request_code_unknown_phone_404(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    resp = _request_code(client, "09129999999")
    assert resp.status_code == 404
    assert "no account" in resp.text.lower()


def test_verify_unknown_phone_404(client, auth_headers):
    resp = client.post(
        "/api/auth/phone/verify",
        json={"phone": "09129999999", "code": "123456"},
    )
    assert resp.status_code == 404


def test_request_code_duplicate_phone_400(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    _make_user(client, auth_headers, "second@example.com", phone="09121234567")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 400
    assert "admin" in resp.text.lower()


def test_request_code_sms_failure_returns_error(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: False)
    _set_phone(client, auth_headers, "09121234567")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 400
    assert "sms" in resp.text.lower()


# --- rate limiting ----------------------------------------------------------

def test_request_code_rate_limited(client, auth_headers, monkeypatch):
    """10 requests per minute per IP and per phone; the 11th is 429."""
    from utils.rate_limit import reset_rate_limits

    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    # The admin_token fixture already spent 2 per-IP auth hits
    # (register + login); reset so this test measures exactly the
    # 10/min budget of the endpoint itself.
    reset_rate_limits()
    for _ in range(10):
        assert _request_code(client, "09121234567").status_code == 200
    assert _request_code(client, "09121234567").status_code == 429


def test_verify_rate_limited(client, auth_headers, monkeypatch):
    """5 verify attempts per minute per IP (rate_limit_2fa); the 6th
    is 429 even before the code is checked."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    for _ in range(5):
        assert (
            client.post(
                "/api/auth/phone/verify",
                json={"phone": "09121234567", "code": "000000"},
            ).status_code
            == 401
        )
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": "000000"},
        ).status_code
        == 429
    )
