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
    delivery._resend.clear()
    yield
    delivery._store.clear()
    delivery._resend.clear()


def _travel(phone, seconds):
    """Move the resend clock for `phone` back by `seconds` — time
    travel without sleeping, so cooldown/block tests run instantly.
    The code expiry moves with it, so travelling past the TTL
    expires the code exactly as real time passing would."""
    state = delivery._resend.get(phone)
    assert state is not None, f"no resend state for {phone}"
    state["last_sent_at"] -= seconds
    if state.get("blocked_until") is not None:
        state["blocked_until"] -= seconds
    if state.get("code_expires_at") is not None:
        state["code_expires_at"] -= seconds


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
    # The response carries the real code TTL so the frontend can run
    # its countdown from the same value the backend enforces, plus
    # the configured code length and resend policy.
    assert resp.json()["expires_in"] == delivery.CODE_TTL_SECONDS == 300
    assert resp.json()["code_length"] == 6
    assert resp.json()["resend_cooldown_seconds"] == 60
    assert resp.json()["resends_remaining"] == 3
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


def test_request_code_returns_expires_in(client, auth_headers, monkeypatch):
    """The request-code response carries expires_in == the code TTL
    (300s), taken from the public CODE_TTL_SECONDS constant."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers, "09121234567")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["expires_in"] == 300
    assert resp.json()["expires_in"] == delivery.CODE_TTL_SECONDS


def test_resend_returns_fresh_expires_in_and_replaces_old_code(
    client, auth_headers, monkeypatch
):
    """Resend invalidates the previous pending code: the store holds
    exactly one code per user, overwritten on every send. A frontend
    timer restart on resend is therefore semantically correct — the
    old code is dead the moment the new one is stored."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    code1 = delivery.pending_code_for(uid)
    assert code1 and len(code1) == 6
    # Resend until the fresh code differs (6-digit random — retry
    # guards the 1-in-a-million collision so the test stays
    # deterministic). Each resend waits out the 60s cooldown via
    # time travel, so the resend policy never interferes here.
    code2 = code1
    for _ in range(3):
        _travel("09121234567", 61)
        resp = _request_code(client, "09121234567")
        assert resp.status_code == 200, resp.text
        assert resp.json()["expires_in"] == delivery.CODE_TTL_SECONDS == 300
        code2 = delivery.pending_code_for(uid)
        if code2 != code1:
            break
    assert code2 != code1
    # The old code is dead the moment the new one was stored.
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code1},
        ).status_code
        == 401
    )
    # ...and the fresh code still verifies.
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code2},
        ).status_code
        == 200
    )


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
        # This test measures the 10/min per-IP/per-phone limiter, not
        # the resend policy: clear the resend state between requests
        # so the 60s cooldown / 3-resend cap never interferes.
        delivery.clear_login_resend_state("09121234567")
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


# --- Login SMS uses the LOGIN settings, not the 2FA ones ---------------------

def _set_sms_config_ippanel():
    import json

    from database import SessionLocal
    from services.settings import update_setting

    db = SessionLocal()
    try:
        update_setting(
            db,
            "sms_config",
            json.dumps(
                {
                    "active_provider": "ippanel",
                    "providers": {"ippanel": {"api_key": "test-key", "sender": "1000"}},
                }
            ),
        )
    finally:
        db.close()


def _set_setting(key, value):
    from database import SessionLocal
    from services.settings import update_setting

    db = SessionLocal()
    try:
        update_setting(db, key, value)
    finally:
        db.close()


def test_request_code_uses_login_pattern(client, auth_headers, monkeypatch):
    """POST /phone/request-code sends through the LOGIN pattern —
    a differently set 2FA pattern is ignored."""
    pattern_calls = []
    free_calls = []
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: pattern_calls.append((to, pattern, params)) or True,
    )
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    _set_phone(client, auth_headers, "09121234567")
    _set_sms_config_ippanel()
    _set_setting("twofa_sms_pattern", "twofa-pat")
    _set_setting("login_sms_pattern", "login-pat-9")
    _set_setting("login_sms_pattern_var", "login_code")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["sent"] is True
    assert len(pattern_calls) == 1
    assert pattern_calls[0][0] == "09121234567"
    assert pattern_calls[0][1] == "login-pat-9"
    assert set(pattern_calls[0][2]) == {"login_code"}
    assert free_calls == []


def test_request_code_uses_login_text_template(client, auth_headers, monkeypatch):
    """No login pattern: the login SMS text comes from the
    login_sms_text template with %code% substituted."""
    free_calls = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: True,
    )
    uid = _set_phone(client, auth_headers, "09121234567")
    _set_sms_config_ippanel()
    _set_setting("login_sms_text", "کد ورود: %code%")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert len(free_calls) == 1
    code = delivery.pending_code_for(uid)
    assert free_calls[0][1] == f"کد ورود: {code}"


# --- normalization (OTP round) ----------------------------------------------

def test_normalize_phone_spellings():
    """Every spelling of the same number → the ONE canonical form
    ("09121234567"): +98 / 98 / 0098 / 00 98 / leading 0 /
    spaces-dashes / Persian digits / Arabic-Indic digits."""
    canonical = "09121234567"
    for spelling in (
        "09121234567",
        "+989121234567",
        "989121234567",
        "00989121234567",
        "0098 912 123 4567",
        "00 98 912-123-4567",
        "+98 912 123 4567",
        "0912-123-4567",
        "۰۹۱۲۱۲۳۴۵۶۷",  # Persian digits
        "+۹۸۹۱۲۱۲۳۴۵۶۷",  # Persian digits with +98
        "۰۰۹۸۹۱۲۱۲۳۴۵۶۷",  # Persian digits with 0098
        "٠٩١٢١٢٣٤٥٦٧",  # Arabic-Indic digits
    ):
        assert social_auth.normalize_phone(spelling) == canonical, spelling


# --- login SMS code policy settings ------------------------------------------

def test_login_sms_settings_validation(client, auth_headers):
    """Server-side range validation on save (PUT /api/settings/{key})."""
    bad = (
        ("login_sms_code_length", "4"),
        ("login_sms_code_length", "9"),
        ("login_sms_code_length", "abc"),
        ("login_sms_code_ttl_seconds", "29"),
        ("login_sms_code_ttl_seconds", "3601"),
        ("login_sms_resend_cooldown_seconds", "9"),
        ("login_sms_resend_cooldown_seconds", "601"),
        ("login_sms_max_resends", "-1"),
        ("login_sms_max_resends", "11"),
        ("login_sms_resend_block_seconds", "59"),
        ("login_sms_resend_block_seconds", "86401"),
    )
    for key, value in bad:
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert resp.status_code == 400, (key, value, resp.text)
    good = (
        ("login_sms_code_length", "5"),
        ("login_sms_code_length", "8"),
        ("login_sms_code_ttl_seconds", "30"),
        ("login_sms_code_ttl_seconds", "3600"),
        ("login_sms_resend_cooldown_seconds", "10"),
        ("login_sms_resend_cooldown_seconds", "600"),
        ("login_sms_max_resends", "0"),
        ("login_sms_max_resends", "10"),
        ("login_sms_resend_block_seconds", "60"),
        ("login_sms_resend_block_seconds", "86400"),
    )
    for key, value in good:
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert resp.status_code == 200, (key, value, resp.text)


def test_login_sms_settings_main_admin_only(client, auth_headers):
    """The code policy is a global security policy: a manager (who
    holds settings:write) still gets 403; the main admin can set it."""
    created = client.post(
        "/api/users",
        json={"email": "mgr@example.com", "password": "userpass123", "role": "manager"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    login = client.post(
        "/api/auth/login",
        json={"email": "mgr@example.com", "password": "userpass123"},
    )
    assert login.status_code == 200, login.text
    mgr_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    for key in (
        "login_sms_code_length",
        "login_sms_code_ttl_seconds",
        "login_sms_resend_cooldown_seconds",
        "login_sms_max_resends",
        "login_sms_resend_block_seconds",
    ):
        assert (
            client.put(
                f"/api/settings/{key}",
                json={"key": key, "value": "6"},
                headers=mgr_headers,
            ).status_code
            == 403
        )
    assert (
        client.put(
            "/api/settings/login_sms_code_length",
            json={"key": "login_sms_code_length", "value": "6"},
            headers=auth_headers,
        ).status_code
        == 200
    )


def test_request_code_uses_configured_ttl_and_length(
    client, auth_headers, monkeypatch
):
    """expires_in / code_length follow the settings, not the constants."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    _set_setting("login_sms_code_ttl_seconds", "120")
    _set_setting("login_sms_code_length", "7")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["expires_in"] == 120
    assert resp.json()["code_length"] == 7
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 7


# --- resend / cooldown / block ----------------------------------------------

def test_resend_before_cooldown_429(client, auth_headers, monkeypatch):
    """A resend inside the 60s cooldown → 429 with a machine-readable
    detail object (the shape the frontend reads) and a Retry-After
    header; nothing new is sent and the first code stays pending."""
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    code1 = delivery.pending_code_for(uid)
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 429, resp.text
    detail = resp.json()["detail"]
    assert detail["error"] == "cooldown"
    assert 1 <= detail["retry_after_seconds"] <= 60
    assert resp.headers.get("retry-after") == str(detail["retry_after_seconds"])
    assert len(sent) == 1
    assert delivery.pending_code_for(uid) == code1


def _drive_to_blocked(client, phone):
    """Initial send + 3 resends (defaults: cooldown 60, max 3) + the
    (N+1)-th attempt; returns that blocked response."""
    assert _request_code(client, phone).status_code == 200
    for _ in range(3):
        _travel("09121234567", 61)
        assert _request_code(client, phone).status_code == 200
    _travel("09121234567", 61)
    return _request_code(client, phone)


def test_resends_up_to_max_then_block(client, auth_headers, monkeypatch):
    """Reza's example: validity 300, cooldown 60, max resends 3,
    block 600 → resends at 60s intervals work 3 times (remaining
    3→2→1→0); the 4th resend attempt sends NOTHING, invalidates the
    pending code, and returns blocked for 600s."""
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    uid = _set_phone(client, auth_headers, "09121234567")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["resends_remaining"] == 3
    for remaining in (2, 1, 0):
        _travel("09121234567", 61)
        resp = _request_code(client, "09121234567")
        assert resp.status_code == 200, resp.text
        assert resp.json()["resends_remaining"] == remaining
    assert len(sent) == 4
    code4 = delivery.pending_code_for(uid)
    assert code4 and len(code4) == 6
    _travel("09121234567", 61)
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 429, resp.text
    detail = resp.json()["detail"]
    assert detail["error"] == "blocked"
    assert detail["retry_after_seconds"] == 600
    assert resp.headers.get("retry-after") == "600"
    # Nothing sent on the blocked attempt; the pending code is dead.
    assert len(sent) == 4
    assert delivery.pending_code_for(uid) is None
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code4},
        ).status_code
        == 401
    )


def test_block_expiry_resets_cycle(client, auth_headers, monkeypatch):
    """After the 600s block, the cycle resets: a fresh code is
    requestable and verifiable, with a full resend budget."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    resp = _drive_to_blocked(client, "09121234567")
    assert resp.status_code == 429, resp.text
    assert resp.json()["detail"]["error"] == "blocked"
    _travel("09121234567", 601)
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["resends_remaining"] == 3
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )


def test_same_number_spellings_share_resend_state(
    client, auth_headers, monkeypatch
):
    """One identity: a resend under a different spelling of the same
    number still counts against the same cooldown/counter."""
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    for spelling in (
        "+989121234567",
        "00989121234567",
        "۰۹۱۲۱۲۳۴۵۶۷",
        "0098 912 123 4567",
    ):
        resp = _request_code(client, spelling)
        assert resp.status_code == 429, (spelling, resp.text)
        assert resp.json()["detail"]["error"] == "cooldown"
    assert len(sent) == 1


def test_verify_success_clears_resend_state(client, auth_headers, monkeypatch):
    """A successful verification clears the resend/block state, so
    the next login starts a fresh cycle (no cooldown on re-request)."""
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
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["resends_remaining"] == 3


def test_code_expiry_resets_resend_counter(client, auth_headers, monkeypatch):
    """Exhausting the resends and then letting the code expire resets
    the counter: the next request sends immediately (no cooldown, no
    block) with the FULL resend allowance, and resends work up to
    the max again. Without the reset the 4th attempt would block."""
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    for _ in range(3):
        _travel("09121234567", 61)
        assert _request_code(client, "09121234567").status_code == 200
    assert len(sent) == 4
    # 3 resends at 61s intervals = 183s since the first send; the
    # last code is 300s valid, so travel past its expiry (301s).
    _travel("09121234567", 301)
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["resends_remaining"] == 3
    assert resp.json()["expires_in"] == delivery.CODE_TTL_SECONDS == 300
    assert len(sent) == 5
    # The fresh cycle gets the full allowance again.
    for remaining in (2, 1, 0):
        _travel("09121234567", 61)
        resp = _request_code(client, "09121234567")
        assert resp.status_code == 200, resp.text
        assert resp.json()["resends_remaining"] == remaining
    assert len(sent) == 8
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )


def test_code_expiry_during_block_does_not_unblock(
    client, auth_headers, monkeypatch
):
    """Block behavior is unchanged: once blocked, letting the code
    expire mid-block does NOT lift the block — the request is still
    429 blocked with the remaining block time."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    resp = _drive_to_blocked(client, "09121234567")
    assert resp.status_code == 429, resp.text
    assert resp.json()["detail"]["error"] == "blocked"
    # The last code was sent 61s before the blocked attempt, so it
    # expires 239s after it; travel 301s so it is expired, while
    # 600 - 301 = 299s of the block remain.
    _travel("09121234567", 301)
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 429, resp.text
    detail = resp.json()["detail"]
    assert detail["error"] == "blocked"
    assert 200 <= detail["retry_after_seconds"] <= 300
    assert resp.headers.get("retry-after") == str(detail["retry_after_seconds"])
    assert delivery.pending_code_for(uid) is None


def test_verify_success_after_resends_resets_counter(
    client, auth_headers, monkeypatch
):
    """Successful verification still resets the counter even after
    resends were used: verify mid-cycle, then re-request starts a
    fresh cycle with the full allowance and no cooldown."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    assert _request_code(client, "09121234567").status_code == 200
    for _ in range(2):
        _travel("09121234567", 61)
        assert _request_code(client, "09121234567").status_code == 200
    code = delivery.pending_code_for(uid)
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["resends_remaining"] == 3


def test_code_length_5_sms_code_is_five_digits(client, auth_headers, monkeypatch):
    """Regression (reported 12-13, clarified 13:16 by Reza): with the
    code-length setting at 5, the SMS code itself IS 5 digits — the
    generation path honors login_sms_code_length. Locks in the
    live-confirmed behavior: the generated/pending code is 5 digits,
    the response says code_length 5, and verification accepts it."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    _set_setting("login_sms_code_length", "5")
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["code_length"] == 5
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 5
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )


# --- dynamic code length ------------------------------------------------------

@pytest.mark.parametrize("length", [5, 8])
def test_code_length_end_to_end(client, auth_headers, monkeypatch, length):
    """With the setting at N, an N-digit code is generated and verifies."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid = _set_phone(client, auth_headers, "09121234567")
    _set_setting("login_sms_code_length", str(length))
    resp = _request_code(client, "09121234567")
    assert resp.status_code == 200, resp.text
    assert resp.json()["code_length"] == length
    code = delivery.pending_code_for(uid)
    assert code and len(code) == length
    assert (
        client.post(
            "/api/auth/phone/verify",
            json={"phone": "09121234567", "code": code},
        ).status_code
        == 200
    )
