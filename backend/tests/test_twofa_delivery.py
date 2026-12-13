"""2FA codes via email/SMS (v3.0): delivery, single-use, TTL, attempts."""
import pytest

from services import twofa_delivery as delivery


def _set_channel(client, auth_headers, channel):
    resp = client.put(
        "/api/settings/twofa_channel",
        json={"key": "twofa_channel", "value": channel},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


def _user_id(client, auth_headers):
    resp = client.get("/api/users", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()[0]["id"]


def _enable_totp(client, auth_headers):
    """Enable TOTP for the admin via the setup/verify flow (uses the
    real TOTP service); returns the secret."""
    resp = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    secret = resp.json()["secret"]
    import pyotp

    code = pyotp.TOTP(secret).now()
    resp = client.post(
        "/api/auth/2fa/verify", json={"code": code}, headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    return secret


def test_email_code_flow(client, auth_headers, monkeypatch):
    """Email channel: login sends a code (mail mocked), verify-2fa
    accepts it once, then rejects reuse."""
    sent = []

    def fake_send_mail(db, to, subject, body):
        sent.append((to, subject, body))
        return True

    monkeypatch.setattr("services.mail.send_mail", fake_send_mail)
    _enable_totp(client, auth_headers)
    _set_channel(client, auth_headers, "email")

    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["requires_2fa"] is True
    assert resp.json()["twofa_channel"] == "email"
    assert len(sent) == 1
    assert sent[0][0] == "admin@example.com"

    code = delivery.pending_code_for(_user_id(client, auth_headers))
    assert code and len(code) == 6
    temp = resp.json()["temp_token"]
    resp = client.post(
        "/api/auth/verify-2fa", json={"temp_token": temp, "code": code}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["access_token"]
    # Reuse fails (single-use).
    resp = client.post(
        "/api/auth/verify-2fa", json={"temp_token": temp, "code": code}
    )
    assert resp.status_code == 401


def test_email_code_wrong_code_fails(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _enable_totp(client, auth_headers)
    _set_channel(client, auth_headers, "email")
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    temp = resp.json()["temp_token"]
    resp = client.post(
        "/api/auth/verify-2fa", json={"temp_token": temp, "code": "000000"}
    )
    assert resp.status_code == 401


def test_sms_code_requires_phone(client, auth_headers, monkeypatch):
    """SMS channel with no phone on the account: login fails with a
    clear error (400), no temp token is issued."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _enable_totp(client, auth_headers)
    _set_channel(client, auth_headers, "sms")
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert resp.status_code == 400
    assert "phone" in resp.text.lower()


def test_sms_code_flow_with_phone(client, auth_headers, monkeypatch):
    sent = []
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: sent.append((to, text)) or True,
    )
    # Give the admin a phone number.
    uid = _user_id(client, auth_headers)
    resp = client.put(
        f"/api/users/{uid}", json={"phone": "+989121234567"}, headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    _enable_totp(client, auth_headers)
    _set_channel(client, auth_headers, "sms")
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["twofa_channel"] == "sms"
    assert len(sent) == 1
    assert sent[0][0] == "+989121234567"
    code = delivery.pending_code_for(uid)
    resp = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": resp.json()["temp_token"], "code": code},
    )
    assert resp.status_code == 200, resp.text


def test_attempts_limit(client, auth_headers, monkeypatch):
    """5 wrong attempts exhaust the code (the 6th verify fails with 429 —
    locked out — even with the right code)."""
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _enable_totp(client, auth_headers)
    _set_channel(client, auth_headers, "email")
    # Audit fix F6: /2fa/verify (called by _enable_totp above) now
    # shares the per-IP 2FA rate-limit bucket with /verify-2fa, so
    # clear the bucket here — the loop below must see 5 plain 401s
    # (the per-account lockout), not a 429 from the setup call.
    from utils.rate_limit import reset_rate_limits

    reset_rate_limits()
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    temp = resp.json()["temp_token"]
    uid = _user_id(client, auth_headers)
    code = delivery.pending_code_for(uid)
    for _ in range(5):
        resp = client.post(
            "/api/auth/verify-2fa", json={"temp_token": temp, "code": "000000"}
        )
        assert resp.status_code == 401
    resp = client.post(
        "/api/auth/verify-2fa", json={"temp_token": temp, "code": code}
    )
    assert resp.status_code == 429


def test_totp_channel_unchanged(client, auth_headers):
    """Default channel (totp): login returns requires_2fa with the
    totp channel and the TOTP code still works."""
    import pyotp

    secret = _enable_totp(client, auth_headers)
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert resp.status_code == 200
    assert resp.json()["twofa_channel"] == "totp"
    code = pyotp.TOTP(secret).now()
    resp = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": resp.json()["temp_token"], "code": code},
    )
    assert resp.status_code == 200, resp.text


def test_generate_code_uses_secrets_csprng(monkeypatch):
    """v3.0.6 (security, L2): 2FA codes must come from a CSPRNG.
    Before the fix _generate_code used random.randint (Mersenne
    Twister — predictable from observed outputs). Pinning
    secrets.randbelow proves the code path uses it."""
    from services import twofa_delivery

    monkeypatch.setattr(
        twofa_delivery.secrets, "randbelow", lambda n: 42
    )
    assert twofa_delivery._generate_code() == "000042"
    monkeypatch.setattr(
        twofa_delivery.secrets, "randbelow", lambda n: 999999
    )
    assert twofa_delivery._generate_code() == "999999"


# --- v3.0.14: email/sms setup + verify (no TOTP secret) --------------------

def _set_phone(client, auth_headers, phone="+989121234567"):
    uid = _user_id(client, auth_headers)
    resp = client.put(
        f"/api/users/{uid}", json={"phone": phone}, headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    return uid


def _db_user_flags(email="admin@example.com"):
    """Plain totp flags for a user, read straight from the test DB."""
    from database import SessionLocal
    from models import User

    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == email).first()
        return {"totp_enabled": user.totp_enabled, "totp_secret": user.totp_secret}
    finally:
        db.close()


@pytest.fixture(autouse=True)
def _reset_delivery_store():
    """The delivery code store is module-global in-memory state: clear
    it around every test so a code stored by one test can never leak
    into another test's pending_code_for() check."""
    delivery._store.clear()
    yield
    delivery._store.clear()


def _enable_via_sms(client, auth_headers, monkeypatch, send_sms=None):
    """Full sms-channel setup: returns (uid, backup codes). `send_sms`
    is the mock used for the sends (a plain always-True one when
    omitted) — passed in so a caller that counts sends keeps its own
    mock instead of having it overwritten here."""
    monkeypatch.setattr(
        "services.sms.send_sms", send_sms or (lambda db, to, t: True)
    )
    uid = _set_phone(client, auth_headers)
    _set_channel(client, auth_headers, "sms")
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    assert setup.json()["code_sent"] is True
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    verify = client.post(
        "/api/auth/2fa/verify", json={"code": code}, headers=auth_headers
    )
    assert verify.status_code == 200, verify.text
    codes = verify.json()["backup_codes"]
    assert len(codes) == 8
    return uid, codes


def test_sms_setup_sends_code_no_secret(client, auth_headers, monkeypatch):
    """Setup via sms returns code_sent + a MASKED destination and
    creates NO TOTP secret (user.totp_secret stays None)."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_phone(client, auth_headers)
    _set_channel(client, auth_headers, "sms")
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    body = setup.json()
    assert body["channel"] == "sms"
    assert body["code_sent"] is True
    assert body["destination"] == "+9***67"
    assert body["secret"] is None
    assert body["otpauth_url"] is None
    assert body["qr_data_url"] is None
    assert "989121234567" not in setup.text
    assert _db_user_flags()["totp_secret"] is None
    assert _db_user_flags()["totp_enabled"] is False


def test_email_setup_sends_code_no_secret(client, auth_headers, monkeypatch):
    """Setup via email: code_sent + masked email destination, no secret."""
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _set_channel(client, auth_headers, "email")
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    body = setup.json()
    assert body["channel"] == "email"
    assert body["code_sent"] is True
    assert body["destination"] == "a***@example.com"
    assert body["secret"] is None
    assert "admin@example.com" not in setup.text


def test_sms_setup_verify_enables_2fa(client, auth_headers, monkeypatch):
    """Verify with the delivered sms code enables 2FA with NO TOTP
    secret stored, and returns backup codes."""
    uid, _codes = _enable_via_sms(client, auth_headers, monkeypatch)
    assert client.get("/api/auth/2fa/status", headers=auth_headers).json()["enabled"] is True
    flags = _db_user_flags()
    assert flags["totp_enabled"] is True
    assert flags["totp_secret"] is None
    # A wrong code after enabling does not re-verify (already enabled).
    assert (
        client.post(
            "/api/auth/2fa/verify",
            json={"code": delivery.pending_code_for(uid) or "000000"},
            headers=auth_headers,
        ).status_code
        == 400
    )


def test_sms_setup_without_phone_fails(client, auth_headers, monkeypatch):
    """Setup via sms with no phone on the account: 400, clear error."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    _set_channel(client, auth_headers, "sms")
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 400
    assert "phone" in setup.text.lower()


def test_sms_login_with_delivered_code(client, auth_headers, monkeypatch):
    """Login on the sms channel sends a code; verify-2fa accepts it."""
    sent = []
    uid, _codes = _enable_via_sms(
        client,
        auth_headers,
        monkeypatch,
        send_sms=lambda db, to, text: sent.append((to, text)) or True,
    )
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert login.status_code == 200, login.text
    assert login.json()["requires_2fa"] is True
    assert login.json()["twofa_channel"] == "sms"
    assert len(sent) == 2  # one at setup, one at login
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": login.json()["temp_token"], "code": code},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["access_token"]


def test_sms_login_backup_code_accepted(client, auth_headers, monkeypatch):
    """A backup code unlocks a login on the sms channel too."""
    _uid, codes = _enable_via_sms(client, auth_headers, monkeypatch)
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert login.status_code == 200, login.text
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": login.json()["temp_token"], "code": codes[0]},
    )
    assert ok.status_code == 200, ok.text
    headers = {"Authorization": f"Bearer {ok.json()['access_token']}"}
    assert client.get("/api/auth/2fa/status", headers=headers).json()["backup_codes_remaining"] == 7


def test_sms_disable_via_delivered_code(client, auth_headers, monkeypatch):
    """Disable for an sms user works with a fresh delivered code."""
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, t: True)
    uid, _codes = _enable_via_sms(client, auth_headers, monkeypatch)
    resend = client.post("/api/auth/2fa/resend", headers=auth_headers)
    assert resend.status_code == 200, resend.text
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    disable = client.post(
        "/api/auth/2fa/disable",
        json={"password": "adminpass123", "code": code},
        headers=auth_headers,
    )
    assert disable.status_code == 200, disable.text
    assert client.get("/api/auth/2fa/status", headers=auth_headers).json()["enabled"] is False
    assert _db_user_flags()["totp_secret"] is None


def test_sms_disable_via_backup_code(client, auth_headers, monkeypatch):
    """Disable for an sms user works with a backup code."""
    _uid, codes = _enable_via_sms(client, auth_headers, monkeypatch)
    disable = client.post(
        "/api/auth/2fa/disable",
        json={"password": "adminpass123", "code": codes[0]},
        headers=auth_headers,
    )
    assert disable.status_code == 200, disable.text
    assert client.get("/api/auth/2fa/status", headers=auth_headers).json()["enabled"] is False


def test_sms_disable_wrong_code_fails(client, auth_headers, monkeypatch):
    """Disable for an sms user rejects a wrong code (and a wrong
    password is still checked first)."""
    _uid, _codes = _enable_via_sms(client, auth_headers, monkeypatch)
    assert (
        client.post(
            "/api/auth/2fa/disable",
            json={"password": "wrongpass", "code": "000000"},
            headers=auth_headers,
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/2fa/disable",
            json={"password": "adminpass123", "code": "000000"},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert client.get("/api/auth/2fa/status", headers=auth_headers).json()["enabled"] is True


# --- v3.0.14: resend endpoints ----------------------------------------------

def test_resend_endpoints_send_fresh_code(client, auth_headers, monkeypatch):
    """Both resend endpoints send a fresh code; the fresh code logs in."""
    sent = []
    uid, _codes = _enable_via_sms(
        client,
        auth_headers,
        monkeypatch,
        send_sms=lambda db, to, text: sent.append((to, text)) or True,
    )
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert login.status_code == 200, login.text
    temp_token = login.json()["temp_token"]
    first_code = delivery.pending_code_for(uid)
    # Authenticated resend.
    resend = client.post("/api/auth/2fa/resend", headers=auth_headers)
    assert resend.status_code == 200, resend.text
    assert resend.json() == {"sent": True}
    # Temp-token resend.
    resend_login = client.post(
        "/api/auth/2fa/resend-login", json={"temp_token": temp_token}
    )
    assert resend_login.status_code == 200, resend_login.text
    assert resend_login.json() == {"sent": True}
    fresh_code = delivery.pending_code_for(uid)
    assert fresh_code and len(fresh_code) == 6
    assert len(sent) == 4  # setup + login + 2 resends
    # The fresh code exchanges for a JWT.
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": temp_token, "code": fresh_code},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["access_token"]


def test_resend_rejects_totp(client, auth_headers, monkeypatch):
    """Resend on the totp channel is a 400 — the code lives in the
    authenticator app, there is nothing to resend."""
    secret = _enable_totp(client, auth_headers)
    assert secret
    assert (
        client.post("/api/auth/2fa/resend", headers=auth_headers).status_code == 400
    )
    login = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert login.status_code == 200, login.text
    assert (
        client.post(
            "/api/auth/2fa/resend-login",
            json={"temp_token": login.json()["temp_token"]},
        ).status_code
        == 400
    )


def test_resend_login_bad_temp_token(client):
    assert (
        client.post("/api/auth/2fa/resend-login", json={"temp_token": "garbage"}).status_code
        == 401
    )


# --- v3.0.14: 2FA SMS pattern setting ----------------------------------------

def _make_manager_headers(client, auth_headers):
    created = client.post(
        "/api/users",
        json={"email": "mgr@example.com", "password": "mgrpass123", "role": "manager"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    login = client.post(
        "/api/auth/login",
        json={"email": "mgr@example.com", "password": "mgrpass123"},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_twofa_sms_pattern_settings_main_admin_only(client, auth_headers):
    """The pattern keys are main-admin-only like twofa_channel; admin
    can set them, over-long values are rejected."""
    manager_headers = _make_manager_headers(client, auth_headers)
    for key in ("twofa_sms_pattern", "twofa_sms_pattern_var"):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": "abc"},
            headers=manager_headers,
        )
        assert resp.status_code == 403, resp.text
    resp = client.put(
        "/api/settings/twofa_sms_pattern",
        json={"key": "twofa_sms_pattern", "value": "pat123"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    resp = client.put(
        "/api/settings/twofa_sms_pattern_var",
        json={"key": "twofa_sms_pattern_var", "value": "code"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert (
        client.put(
            "/api/settings/twofa_sms_pattern",
            json={"key": "twofa_sms_pattern", "value": "x" * 201},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.get("/api/settings/twofa_sms_pattern", headers=auth_headers).json()["value"]
        == "pat123"
    )


def _set_sms_config_ippanel(db):
    """Activate IPPanel in the stored sms_config (direct setting write)."""
    import json

    from services.settings import update_setting

    update_setting(
        db,
        "sms_config",
        json.dumps(
            {
                "active_provider": "ippanel",
                "providers": {
                    "ippanel": {"api_key": "test-key", "sender": "1000"},
                },
            }
        ),
    )


def _sms_user_and_db(client, auth_headers):
    """An sms-channel user with a phone, plus an open DB session."""
    from database import SessionLocal
    from models import User

    uid = _set_phone(client, auth_headers)
    db = SessionLocal()
    user = db.query(User).filter(User.id == uid).first()
    assert user is not None
    return user, db


def test_sms_pattern_send_uses_pattern_var(client, auth_headers, monkeypatch):
    """Pattern configured + IPPanel active: send_code calls
    send_pattern_sms with the code under the configured variable."""
    import json

    from services.settings import update_setting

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
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "twofa_sms_pattern", "pat-42")
        update_setting(db, "twofa_sms_pattern_var", "otp_code")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert len(pattern_calls) == 1
        to, pattern, params = pattern_calls[0]
        assert to == "+989121234567"
        assert pattern == "pat-42"
        assert set(params) == {"otp_code"}
        assert len(params["otp_code"]) == 6
        assert params["otp_code"] == delivery.pending_code_for(user.id)
        assert free_calls == []
    finally:
        db.close()


def test_sms_pattern_default_var_is_code(client, auth_headers, monkeypatch):
    """Blank pattern var means the code goes under "code"."""
    from services.settings import update_setting

    pattern_calls = []
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: pattern_calls.append(params) or True,
    )
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, text: True)
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "twofa_sms_pattern", "pat-42")
        update_setting(db, "twofa_sms_pattern_var", "")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert len(pattern_calls) == 1
        assert set(pattern_calls[0]) == {"code"}
    finally:
        db.close()


def test_sms_no_pattern_uses_free_text(client, auth_headers, monkeypatch):
    """No pattern configured: free-text send_sms as before."""
    pattern_calls = []
    free_calls = []
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: pattern_calls.append(params) or True,
    )
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert pattern_calls == []
        assert len(free_calls) == 1
        assert free_calls[0][0] == "+989121234567"
    finally:
        db.close()


def test_sms_pattern_no_provider_falls_back_to_free_text(client, auth_headers, monkeypatch):
    """Pattern configured but IPPanel is NOT the active provider (no
    provider active): the code goes out as free text. With only
    IPPanel left, 'another provider active' can no longer happen —
    the equivalent case is no provider active at all."""
    import json

    from services.settings import update_setting

    pattern_calls = []
    free_calls = []
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: pattern_calls.append(params) or True,
    )
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        update_setting(
            db,
            "sms_config",
            json.dumps({"active_provider": "", "providers": {"ippanel": {}}}),
        )
        update_setting(db, "twofa_sms_pattern", "pat-42")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert pattern_calls == []
        assert len(free_calls) == 1
    finally:
        db.close()


def test_sms_pattern_failure_no_fallback(client, auth_headers, monkeypatch):
    """A failed pattern send returns an error and does NOT fall back
    to free text; no code is stored."""
    from services.settings import update_setting

    free_calls = []
    monkeypatch.setattr("services.sms.send_pattern_sms", lambda db, to, p, params: False)
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "twofa_sms_pattern", "pat-42")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is False
        assert error and "pattern" in error.lower()
        assert free_calls == []
        assert delivery.pending_code_for(user.id) is None
    finally:
        db.close()


def test_sms_channel_regenerate_with_delivered_code(client, auth_headers, monkeypatch):
    """v3.0.16: on the sms channel (no TOTP secret) a freshly
    delivered code confirms regeneration; a backup code does not,
    and the old codes are replaced by a fresh set of 8."""
    uid, old_codes = _enable_via_sms(client, auth_headers, monkeypatch)
    assert (
        client.post(
            "/api/auth/2fa/regenerate",
            json={"code": old_codes[0]},
            headers=auth_headers,
        ).status_code
        == 400
    )
    resend = client.post("/api/auth/2fa/resend", headers=auth_headers)
    assert resend.status_code == 200, resend.text
    code = delivery.pending_code_for(uid)
    assert code and len(code) == 6
    regen = client.post(
        "/api/auth/2fa/regenerate", json={"code": code}, headers=auth_headers
    )
    assert regen.status_code == 200, regen.text
    new_codes = regen.json()["backup_codes"]
    assert len(new_codes) == 8
    assert set(new_codes).isdisjoint(set(old_codes))
    status = client.get("/api/auth/2fa/status", headers=auth_headers)
    assert status.json()["backup_codes_remaining"] == 8


# --- Login SMS settings (phone login, separate from 2FA) ---------------------

def test_login_sms_settings_main_admin_only(client, auth_headers):
    """The login SMS keys are main-admin-only like the 2FA pattern
    keys; a non-empty text template without %code% is rejected, and
    over-long pattern/var values are rejected."""
    manager_headers = _make_manager_headers(client, auth_headers)
    for key in ("login_sms_pattern", "login_sms_pattern_var", "login_sms_text"):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": "abc"},
            headers=manager_headers,
        )
        assert resp.status_code == 403, resp.text
    resp = client.put(
        "/api/settings/login_sms_pattern",
        json={"key": "login_sms_pattern", "value": "login-pat"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    resp = client.put(
        "/api/settings/login_sms_text",
        json={"key": "login_sms_text", "value": "کد ورود شما: %code%"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert (
        client.put(
            "/api/settings/login_sms_text",
            json={"key": "login_sms_text", "value": "کد ورود شما"},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.put(
            "/api/settings/login_sms_pattern",
            json={"key": "login_sms_pattern", "value": "x" * 201},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.put(
            "/api/settings/login_sms_pattern_var",
            json={"key": "login_sms_pattern_var", "value": "x" * 101},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.get("/api/settings/login_sms_pattern", headers=auth_headers).json()["value"]
        == "login-pat"
    )


def test_login_sms_pattern_send_uses_login_pattern(client, auth_headers, monkeypatch):
    """purpose="login" reads login_sms_pattern/var — a differently
    set twofa pattern is ignored for login."""
    from services.settings import update_setting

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
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "twofa_sms_pattern", "twofa-pat")
        update_setting(db, "login_sms_pattern", "login-pat-7")
        update_setting(db, "login_sms_pattern_var", "login_code")
        ok, error = delivery.send_code(db, user, "sms", purpose="login")
        assert ok is True and error is None, error
        assert len(pattern_calls) == 1
        to, pattern, params = pattern_calls[0]
        assert to == "+989121234567"
        assert pattern == "login-pat-7"
        assert set(params) == {"login_code"}
        assert params["login_code"] == delivery.pending_code_for(user.id)
        assert free_calls == []
    finally:
        db.close()


def test_login_sms_free_text_uses_template(client, auth_headers, monkeypatch):
    """No login pattern: the free text comes from login_sms_text
    with %code% substituted; a cleared template falls back to the
    built-in Persian default."""
    from services.settings import update_setting

    free_calls = []
    monkeypatch.setattr(
        "services.sms.send_pattern_sms",
        lambda db, to, pattern, params: True,
    )
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "login_sms_text", "کد شما برای ورود: %code% — منقضی در ۵ دقیقه")
        ok, error = delivery.send_code(db, user, "sms", purpose="login")
        assert ok is True and error is None, error
        assert len(free_calls) == 1
        code = delivery.pending_code_for(user.id)
        assert free_calls[0][1] == f"کد شما برای ورود: {code} — منقضی در ۵ دقیقه"
        # Cleared template -> the Persian default.
        delivery._store.clear()
        update_setting(db, "login_sms_text", "")
        ok, error = delivery.send_code(db, user, "sms", purpose="login")
        assert ok is True and error is None, error
        assert len(free_calls) == 2
        code = delivery.pending_code_for(user.id)
        assert free_calls[1][1] == f"کد ورود شما: {code}"
    finally:
        db.close()


def test_login_sms_pattern_failure_no_fallback(client, auth_headers, monkeypatch):
    """A failed login pattern send is an error and does NOT fall
    back to free text; no code is stored."""
    from services.settings import update_setting

    free_calls = []
    monkeypatch.setattr("services.sms.send_pattern_sms", lambda db, to, p, params: False)
    monkeypatch.setattr(
        "services.sms.send_sms",
        lambda db, to, text: free_calls.append((to, text)) or True,
    )
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "login_sms_pattern", "login-pat-7")
        ok, error = delivery.send_code(db, user, "sms", purpose="login")
        assert ok is False
        assert error and "pattern" in error.lower()
        assert free_calls == []
        assert delivery.pending_code_for(user.id) is None
    finally:
        db.close()


def test_twofa_ignores_login_pattern(client, auth_headers, monkeypatch):
    """2FA keeps its own settings: with only a login pattern set,
    a 2FA send goes out as free text (English, as before); with
    both set, 2FA uses the twofa pattern."""
    from services.settings import update_setting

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
    user, db = _sms_user_and_db(client, auth_headers)
    try:
        _set_sms_config_ippanel(db)
        update_setting(db, "login_sms_pattern", "login-pat-7")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert pattern_calls == []
        assert len(free_calls) == 1
        assert free_calls[0][1].startswith("Your verification code is: ")
        # Both set: 2FA uses the twofa pattern, login still its own.
        delivery._store.clear()
        update_setting(db, "twofa_sms_pattern", "twofa-pat")
        ok, error = delivery.send_code(db, user, "sms")
        assert ok is True and error is None, error
        assert len(pattern_calls) == 1
        assert pattern_calls[0][1] == "twofa-pat"
    finally:
        db.close()
