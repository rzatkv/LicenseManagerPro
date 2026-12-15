"""Audit-fix regression tests — worker A (authentication) + worker D
auth-adjacent items (D#9 backup codes, D#11 SECRET_KEY strength).

Adapted from the phase-1 PoC (~/workspace/lmp-audit-a/backend/tests/
test_audit_poc_auth.py, read-only): where the PoC asserted the
VULNERABLE outcome, these tests assert the SECURE outcome.

Run ONLY this file:
    ~/workspace/lmp-venv/bin/pytest backend/tests/test_audit_fix_auth.py -q
"""
import hashlib
import json
import os
import time
from datetime import datetime, timedelta, timezone

import jwt
import pyotp
import pytest

from database import SessionLocal
from models import SystemSetting, User
from services import twofa_delivery as delivery
from utils.rate_limit import reset_rate_limits

BASE = "/api/auth"
USERS = "/api/users"
SECRET = os.environ["SECRET_KEY"]


@pytest.fixture(autouse=True)
def _clear_otp_state():
    delivery._store.clear()
    delivery._resend.clear()
    delivery.reset_phone_change_store()
    yield
    delivery._store.clear()
    delivery._resend.clear()
    delivery.reset_phone_change_store()


@pytest.fixture()
def mock_sms(monkeypatch):
    monkeypatch.setattr("services.sms.send_sms", lambda db, to, text: True)


def _set_setting(key, value):
    db = SessionLocal()
    try:
        row = db.query(SystemSetting).filter(SystemSetting.key == key).first()
        if row is None:
            db.add(SystemSetting(key=key, value=value))
        else:
            row.value = value
        db.commit()
    finally:
        db.close()


def _register(client, email="admin@example.com", password="adminpass123"):
    r = client.post(f"{BASE}/register", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    return r.json()


def _login(client, email="admin@example.com", password="adminpass123"):
    return client.post(f"{BASE}/login", json={"email": email, "password": password})


def _token(client, email="admin@example.com", password="adminpass123"):
    r = _login(client, email, password)
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _h(token):
    return {"Authorization": f"Bearer {token}"}


def _enable_totp(client, token):
    """Enable TOTP for the token owner; return (secret, backup_codes)."""
    r = client.post(f"{BASE}/2fa/setup", headers=_h(token))
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    code = pyotp.TOTP(secret).now()
    r = client.post(f"{BASE}/2fa/verify", headers=_h(token), json={"code": code})
    assert r.status_code == 200, r.text
    return secret, r.json()["backup_codes"]


def _set_phone_db(email, phone):
    """Test setup only: set a user's phone directly in the DB (the API
    path for changing a phone is itself under test)."""
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == email).first()
        assert user is not None
        user.phone = phone
        db.commit()
        return user.id
    finally:
        db.close()


def _user_id(client, token):
    r = client.get(f"{USERS}/me", headers=_h(token))
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _user_row(email):
    db = SessionLocal()
    try:
        return db.query(User).filter(User.email == email).first()
    finally:
        db.close()


def _set_backup_codes_db(email, hashed_list):
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == email).first()
        user.backup_codes = json.dumps(hashed_list)
        db.commit()
    finally:
        db.close()


def _trip_ip_ban(client):
    """5 failed logins trip the IP ban (testclient IP); returns after
    the ban is in force. Per-minute hit counters are cleared so the
    next calls reach the handlers."""
    from utils import rate_limit as rl

    for _ in range(5):
        r = _login(client, password="wrongpass123")
        assert r.status_code == 401, r.text
    r = _login(client)  # correct password, banned IP
    assert r.status_code == 429, r.text
    rl._hits.clear()


# ---------------------------------------------------------------- F1
def test_F1_sms_login_with_totp_requires_2fa_step(client, mock_sms):
    """SMS login for a TOTP user returns NO access token — only the
    2FA step-up (temp token), exchanged at /verify-2fa like the
    password login."""
    _register(client)
    token = _token(client)
    secret, _codes = _enable_totp(client, token)
    _set_phone_db("admin@example.com", "09121111111")
    r = client.post(f"{BASE}/phone/request-code", json={"phone": "+989121111111"})
    assert r.status_code == 200, r.text
    code = delivery.pending_code_for(_user_id(client, token))
    assert code is not None
    reset_rate_limits()
    r = client.post(f"{BASE}/phone/verify",
                    json={"phone": "0912 111 1111", "code": code})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"] == ""
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    assert temp
    # The temp token is not an access token.
    assert client.get(f"{USERS}/me", headers=_h(temp)).status_code == 401
    # Correct TOTP code exchanges it for a real JWT.
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp, "code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"]
    assert client.get(f"{USERS}/me",
                      headers=_h(r.json()["access_token"])).status_code == 200


def test_F1_sms_login_without_totp_unchanged(client, mock_sms):
    """SMS login for a user WITHOUT TOTP still returns a JWT directly."""
    _register(client)
    token = _token(client)
    _set_phone_db("admin@example.com", "09121111111")
    r = client.post(f"{BASE}/phone/request-code", json={"phone": "09121111111"})
    assert r.status_code == 200, r.text
    code = delivery.pending_code_for(_user_id(client, token))
    reset_rate_limits()
    r = client.post(f"{BASE}/phone/verify",
                    json={"phone": "09121111111", "code": code})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"]
    assert r.json().get("requires_2fa") is not True


def test_F1b_phone_change_needs_password_and_sms_code(client, mock_sms):
    """PUT /users/me with a new phone: no password/code -> 403;
    password only -> 403; wrong code -> 400; password + fresh SMS
    code to the new number -> 200 and the number changes."""
    _register(client)
    token = _token(client)
    # No password, no code.
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09120000000"})
    assert r.status_code == 403, r.text
    # Password but no code.
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09120000000",
                         "current_password": "adminpass123"})
    assert r.status_code == 403, r.text
    # Wrong password.
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09120000000",
                         "current_password": "wrongpass123",
                         "phone_code": "000000"})
    assert r.status_code == 401, r.text
    # Request a code for the new number, then use a wrong code.
    r = client.post(f"{BASE}/phone/change/request-code", headers=_h(token),
                    json={"phone": "09120000000"})
    assert r.status_code == 200, r.text
    uid = _user_id(client, token)
    code = delivery.pending_phone_change_code_for(uid, "09120000000")
    assert code is not None
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09120000000",
                         "current_password": "adminpass123",
                         "phone_code": "000000"})
    assert r.status_code == 400, r.text
    # The wrong guess consumed one attempt, not the code: the real
    # code still works (fresh request not needed).
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09120000000",
                         "current_password": "adminpass123",
                         "phone_code": code})
    assert r.status_code == 200, r.text
    assert r.json()["phone"] == "09120000000"
    # The code is single-use: a second change needs a fresh code.
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"phone": "09121111111",
                         "current_password": "adminpass123",
                         "phone_code": code})
    assert r.status_code == 400, r.text


def test_F1b_phone_change_other_fields_still_jwt_only(client):
    """Display-name/avatar changes still need only the JWT — the
    password+code gate applies to the phone only."""
    _register(client)
    token = _token(client)
    r = client.put(f"{USERS}/me", headers=_h(token),
                   json={"display_name": "Reza"})
    assert r.status_code == 200, r.text
    assert r.json()["display_name"] == "Reza"


# ---------------------------------------------------------------- F2
def _mock_google(monkeypatch, sub="google-uid-1"):
    _set_setting("google_client_id", "cid")
    _set_setting("google_client_secret", "csecret")
    monkeypatch.setattr(
        "services.social_auth.exchange_google_code",
        lambda code, cid, csec, uri: {"sub": sub},
    )


def test_F2_social_login_with_totp_requires_2fa_step(client, monkeypatch):
    """Google login for a TOTP user returns the 2FA step-up, not a JWT."""
    _mock_google(monkeypatch)
    _register(client)
    token = _token(client)
    secret, _codes = _enable_totp(client, token)
    r = client.post(f"{BASE}/google/link", headers=_h(token),
                    json={"code": "authcode", "redirect_uri": "http://x/cb",
                          "current_password": "adminpass123"})
    assert r.status_code == 200, r.text
    reset_rate_limits()
    r = client.post(f"{BASE}/google",
                    json={"code": "authcode", "redirect_uri": "http://x/cb"})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"] == ""
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp, "code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"]


def test_F2_social_login_without_totp_unchanged(client, monkeypatch):
    """Google login for a user WITHOUT TOTP still returns a JWT."""
    _mock_google(monkeypatch)
    _register(client)
    token = _token(client)
    r = client.post(f"{BASE}/google/link", headers=_h(token),
                    json={"code": "authcode", "redirect_uri": "http://x/cb",
                          "current_password": "adminpass123"})
    assert r.status_code == 200, r.text
    reset_rate_limits()
    r = client.post(f"{BASE}/google",
                    json={"code": "authcode", "redirect_uri": "http://x/cb"})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"]


def test_F2b_google_link_needs_password(client, monkeypatch):
    """Linking Google with only a JWT -> 403; with the password -> 200."""
    _mock_google(monkeypatch)
    _register(client)
    token = _token(client)
    r = client.post(f"{BASE}/google/link", headers=_h(token),
                    json={"code": "authcode", "redirect_uri": "http://x/cb"})
    assert r.status_code == 403, r.text
    r = client.post(f"{BASE}/google/link", headers=_h(token),
                    json={"code": "authcode", "redirect_uri": "http://x/cb",
                          "current_password": "wrongpass123"})
    assert r.status_code == 401, r.text
    r = client.post(f"{BASE}/google/link", headers=_h(token),
                    json={"code": "authcode", "redirect_uri": "http://x/cb",
                          "current_password": "adminpass123"})
    assert r.status_code == 200, r.text


def test_F2b_telegram_link_needs_password(client, monkeypatch):
    """Linking Telegram with only a JWT -> 403; with the password -> 200."""
    _set_setting("telegram_config",
                 json.dumps({"bot_token": "123456:FAKE", "bot_username": "tbot"}))
    monkeypatch.setattr(
        "services.social_auth.verify_telegram_auth",
        lambda data, tok: {"id": 777001, "auth_date": 1},
    )
    _register(client)
    token = _token(client)
    payload = {"id": 777001, "first_name": "Attacker",
               "auth_date": 1700000000, "hash": "x"}
    r = client.post(f"{BASE}/telegram/link", headers=_h(token), json=payload)
    assert r.status_code == 403, r.text
    r = client.post(f"{BASE}/telegram/link", headers=_h(token),
                    json={**payload, "current_password": "adminpass123"})
    assert r.status_code == 200, r.text


def test_F2_telegram_login_with_totp_requires_2fa_step(client, monkeypatch):
    """Telegram login for a TOTP user returns the 2FA step-up, not a JWT."""
    _set_setting("telegram_config",
                 json.dumps({"bot_token": "123456:FAKE", "bot_username": "tbot"}))
    monkeypatch.setattr(
        "services.social_auth.verify_telegram_auth",
        lambda data, tok: {"id": 777001, "auth_date": 1},
    )
    _register(client)
    token = _token(client)
    secret, _codes = _enable_totp(client, token)
    payload = {"id": 777001, "first_name": "Attacker",
               "auth_date": 1700000000, "hash": "x",
               "current_password": "adminpass123"}
    r = client.post(f"{BASE}/telegram/link", headers=_h(token), json=payload)
    assert r.status_code == 200, r.text
    reset_rate_limits()
    r = client.post(f"{BASE}/telegram",
                    json={k: v for k, v in payload.items()
                          if k != "current_password"})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"] == ""
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp, "code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"]


# ---------------------------------------------------------------- F3
def test_F3_password_change_revokes_old_token(client):
    """A JWT issued before a password change is rejected afterwards."""
    _register(client)
    token = _token(client)
    r = client.post(f"{BASE}/change-password", headers=_h(token),
                    json={"current_password": "adminpass123",
                          "new_password": "ChangedPass123"})
    assert r.status_code == 200, r.text
    assert client.get(f"{USERS}/me", headers=_h(token)).status_code == 401
    # A fresh login works.
    assert _login(client, password="ChangedPass123").status_code == 200


def test_F3_password_reset_revokes_old_token(client, monkeypatch):
    """A JWT issued before a password reset is rejected afterwards."""
    from services import password_reset as pr

    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _register(client)
    token = _token(client)
    uid = _user_id(client, token)
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "admin@example.com"}).status_code == 200
    tok = pr.pending_token_for(uid)
    assert tok is not None
    r = client.post(f"{BASE}/reset-password",
                    json={"token": tok, "new_password": "ResetPass1234"})
    assert r.status_code == 200, r.text
    assert client.get(f"{USERS}/me", headers=_h(token)).status_code == 401
    assert _login(client, password="ResetPass1234").status_code == 200


def test_reset_email_link_points_to_admin_reset_password(client, monkeypatch):
    """Admin move (2026-12-15): the emailed reset link targets
    /admin/reset-password (legacy /reset-password still redirects)."""
    sent = {}
    monkeypatch.setattr(
        "services.mail.send_mail",
        lambda db, to, subject, body: sent.update(body=body) or True)
    _register(client)
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "admin@example.com"}).status_code == 200
    assert "/admin/reset-password?token=" in sent["body"]


def test_F3_logout_revokes_token(client):
    """POST /auth/logout invalidates the calling token."""
    _register(client)
    token = _token(client)
    r = client.post(f"{BASE}/logout", headers=_h(token))
    assert r.status_code == 200, r.text
    assert client.get(f"{USERS}/me", headers=_h(token)).status_code == 401
    assert client.post(f"{BASE}/logout", headers=_h(token)).status_code == 401


def test_F3_role_change_revokes_token(client):
    """An admin changing a user's role revokes that user's tokens."""
    _register(client)
    admin_token = _token(client)
    r = client.post(USERS, headers=_h(admin_token),
                    json={"email": "viewer@example.com",
                          "password": "viewerpass123", "role": "viewer"})
    assert r.status_code == 201, r.text
    viewer_id = r.json()["id"]
    viewer_token = _token(client, email="viewer@example.com",
                          password="viewerpass123")
    assert client.get(f"{USERS}/me", headers=_h(viewer_token)).status_code == 200
    r = client.put(f"{USERS}/{viewer_id}", headers=_h(admin_token),
                   json={"role": "support"})
    assert r.status_code == 200, r.text
    assert client.get(f"{USERS}/me", headers=_h(viewer_token)).status_code == 401


# ---------------------------------------------------------------- F4
def test_F4_ip_ban_enforced_on_phone_endpoints(client, mock_sms):
    """A banned IP gets 403 on /phone/request-code and /phone/verify."""
    _register(client)
    _set_phone_db("admin@example.com", "09121111111")
    _trip_ip_ban(client)
    r = client.post(f"{BASE}/phone/request-code",
                    json={"phone": "09121111111"})
    assert r.status_code == 403, r.text
    from utils import rate_limit as rl
    rl._hits.clear()
    r = client.post(f"{BASE}/phone/verify",
                    json={"phone": "09121111111", "code": "000000"})
    assert r.status_code == 403, r.text


def test_F4_ip_ban_enforced_on_2fa_resend(client):
    """A banned IP gets 403 on /2fa/resend (JWT) and /2fa/resend-login
    (temp token)."""
    _register(client)
    token = _token(client)
    secret, _codes = _enable_totp(client, token)
    # Temp token first (login is unusable once the IP is banned).
    r = _login(client)
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    _trip_ip_ban(client)
    r = client.post(f"{BASE}/2fa/resend", headers=_h(token), json={})
    assert r.status_code == 403, r.text
    from utils import rate_limit as rl
    rl._hits.clear()
    r = client.post(f"{BASE}/2fa/resend-login", json={"temp_token": temp})
    assert r.status_code == 403, r.text


# ---------------------------------------------------------------- F5
def test_F5_forgot_password_cooldown_and_token_reuse(client, monkeypatch):
    """Two rapid forgot-password requests: the second is 429, and the
    first token still works afterwards."""
    from services import password_reset as pr

    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _register(client)
    token = _token(client)
    uid = _user_id(client, token)
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "admin@example.com"}).status_code == 200
    first = pr.pending_token_for(uid)
    assert first is not None
    reset_rate_limits()
    r = client.post(f"{BASE}/forgot-password",
                    json={"email": "admin@example.com"})
    assert r.status_code == 429, r.text
    # The victim's link survived the second request.
    r = client.post(f"{BASE}/reset-password",
                    json={"token": first, "new_password": "ResetPass1234"})
    assert r.status_code == 200, r.text


def test_F5_forgot_password_reuses_valid_token_after_cooldown(client, monkeypatch):
    """After the 60s cooldown, a new request reuses the still-valid
    pending token instead of minting (and killing) a new one."""
    from services import password_reset as pr

    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    _register(client)
    token = _token(client)
    uid = _user_id(client, token)
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "admin@example.com"}).status_code == 200
    first = pr.pending_token_for(uid)
    assert first is not None
    # Move the cooldown clock back 61s (test-only store poke).
    pr._last_request[uid] = time.time() - 61
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "admin@example.com"}).status_code == 200
    assert pr.pending_token_for(uid) == first
    r = client.post(f"{BASE}/reset-password",
                    json={"token": first, "new_password": "ResetPass1234"})
    assert r.status_code == 200, r.text


def test_F5_forgot_password_unknown_email_never_429(client, monkeypatch):
    """Unknown emails always get 200 — the cooldown must not leak
    whether an email exists."""
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "nobody@example.com"}).status_code == 200
    reset_rate_limits()
    assert client.post(f"{BASE}/forgot-password",
                       json={"email": "nobody@example.com"}).status_code == 200


# ---------------------------------------------------------------- F6
def test_F6_2fa_verify_rate_limited(client):
    """Hammering /2fa/verify hits 429 (was: unlimited TOTP guesses)."""
    _register(client)
    token = _token(client)
    r = client.post(f"{BASE}/2fa/setup", headers=_h(token))
    assert r.status_code == 200, r.text
    statuses = set()
    for _ in range(30):
        r = client.post(f"{BASE}/2fa/verify", headers=_h(token),
                        json={"code": "000000"})
        statuses.add(r.status_code)
    assert 429 in statuses, statuses
    assert statuses <= {400, 429}, statuses


def test_F6_2fa_disable_and_regenerate_rate_limited(client):
    """Hammering /2fa/disable and /2fa/regenerate hits 429."""
    _register(client)
    token = _token(client)
    _enable_totp(client, token)
    statuses = set()
    for _ in range(30):
        r = client.post(f"{BASE}/2fa/disable", headers=_h(token),
                        json={"password": "adminpass123", "code": "000000"})
        statuses.add(r.status_code)
    assert 429 in statuses, statuses
    assert statuses <= {400, 429}, statuses
    reset_rate_limits()
    statuses = set()
    for _ in range(30):
        r = client.post(f"{BASE}/2fa/regenerate", headers=_h(token),
                        json={"code": "000000"})
        statuses.add(r.status_code)
    assert 429 in statuses, statuses
    assert statuses <= {400, 429}, statuses


# ---------------------------------------------------------------- F7
def test_F7_email_case_insensitive(client):
    """Registering Admin@Example.com stores admin@example.com; login
    works in any case; a second account differing only by case is 400."""
    r = client.post(f"{BASE}/register",
                    json={"email": "Admin@Example.com", "password": "adminpass123"})
    assert r.status_code == 201, r.text
    assert r.json()["email"] == "admin@example.com"
    r = client.post(f"{BASE}/login",
                    json={"email": "ADMIN@EXAMPLE.COM", "password": "adminpass123"})
    assert r.status_code == 200, r.text
    token = r.json()["access_token"]
    r = client.post(USERS, headers=_h(token),
                    json={"email": "ADMIN@example.com",
                          "password": "otherpass123", "role": "viewer"})
    assert r.status_code == 400, r.text
    # Failing the other case no longer locks out the real account:
    # the lockout key is the same normalized email, so 5 failures
    # for ADMIN@... DO lock admin@... — that is correct behaviour
    # (one identity, one lockout). What must NOT happen is two
    # accounts; that is asserted above.


# ---------------------------------------------------------------- F8
def test_F8_non_numeric_jwt_sub_401(client):
    """A validly signed token with sub="abc" is 401, not 500."""
    exp = datetime.now(timezone.utc) + timedelta(minutes=5)
    bad = jwt.encode({"sub": "abc", "email": "a@b.c", "role": "admin",
                      "exp": exp}, SECRET, algorithm="HS256")
    from fastapi.testclient import TestClient

    from main import app

    with TestClient(app, raise_server_exceptions=False) as c2:
        r = c2.get(f"{USERS}/me", headers=_h(bad))
    assert r.status_code == 401, r.text


# ---------------------------------------------------------------- D#9
def test_D9_new_backup_code_is_bcrypt_and_verifies(client):
    """Fresh backup codes are stored as bcrypt hashes (not SHA-256)
    and still verify exactly once."""
    _register(client)
    token = _token(client)
    _secret, codes = _enable_totp(client, token)
    assert len(codes) == 8
    row = _user_row("admin@example.com")
    stored = json.loads(row.backup_codes)
    assert len(stored) == 8
    assert all(s.startswith("$2") for s in stored), stored
    r = _login(client)
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp, "code": codes[0]})
    assert r.status_code == 200, r.text
    # Single-use: the same code is dead now.
    reset_rate_limits()
    r = _login(client)
    temp2 = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp2, "code": codes[0]})
    assert r.status_code == 401, r.text


def test_D9_legacy_sha256_backup_code_still_verifies_once(client):
    """A pre-fix SHA-256 backup-code hash still verifies exactly
    once (backward compat for codes issued before the bcrypt change)."""
    _register(client)
    token = _token(client)
    _secret, _codes = _enable_totp(client, token)
    legacy_code = "ABCDEFGH"
    legacy_hash = hashlib.sha256(legacy_code.encode("utf-8")).hexdigest()
    assert len(legacy_hash) == 64 and not legacy_hash.startswith("$2")
    _set_backup_codes_db("admin@example.com", [legacy_hash])
    r = _login(client)
    assert r.json()["requires_2fa"] is True
    temp = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp, "code": legacy_code})
    assert r.status_code == 200, r.text
    # Consumed: a second use fails.
    reset_rate_limits()
    r = _login(client)
    temp2 = r.json()["temp_token"]
    reset_rate_limits()
    r = client.post(f"{BASE}/verify-2fa",
                    json={"temp_token": temp2, "code": legacy_code})
    assert r.status_code == 401, r.text


# ---------------------------------------------------------------- D#11
def test_D11_short_secret_refused_and_long_secret_ok(monkeypatch):
    """Boot refuses a short SECRET_KEY; a >= 32-char secret boots;
    the documented LMP_ALLOW_DEFAULT_SECRET=1 override still works."""
    import main as main_module

    monkeypatch.delenv("LMP_ALLOW_DEFAULT_SECRET", raising=False)
    monkeypatch.setattr(main_module, "SECRET_KEY", "too-short")
    with pytest.raises(RuntimeError, match="too short"):
        main_module._require_real_secret_key()
    monkeypatch.setattr(main_module, "SECRET_KEY", "x" * 31)
    with pytest.raises(RuntimeError, match="too short"):
        main_module._require_real_secret_key()
    monkeypatch.setattr(main_module, "SECRET_KEY", "x" * 32)
    main_module._require_real_secret_key()  # exactly 32: OK
    monkeypatch.setattr(main_module, "SECRET_KEY", "x" * 64)
    main_module._require_real_secret_key()
    # The override still allows even the default / a short secret.
    monkeypatch.setattr(main_module, "SECRET_KEY", main_module.DEFAULT_SECRET_KEY)
    monkeypatch.setenv("LMP_ALLOW_DEFAULT_SECRET", "1")
    main_module._require_real_secret_key()
    monkeypatch.setattr(main_module, "SECRET_KEY", "short")
    main_module._require_real_secret_key()


def test_ensure_schema_lowercases_legacy_mixed_case_email(client):
    """Pre-F7 account with an uppercase email must still log in after
    the audit: ensure_schema lowercases stored emails once (F7 follow-up —
    without this, a legacy mixed-case account is invisible to the
    normalized login)."""
    from database import ensure_schema
    from utils.auth import hash_password

    db = SessionLocal()
    try:
        db.add(User(email="Legacy@Example.COM", hashed_password=hash_password("legacypass123"), role="viewer", is_active=True))
        db.commit()
    finally:
        db.close()
    try:
        ensure_schema()
        row = _user_row("legacy@example.com")
        assert row is not None
        assert row.email == "legacy@example.com"
        r = _login(client, email="legacy@example.com", password="legacypass123")
        assert r.status_code == 200, r.text
    finally:
        db = SessionLocal()
        try:
            db.query(User).filter(User.email == "legacy@example.com").delete()
            db.commit()
        finally:
            db.close()
