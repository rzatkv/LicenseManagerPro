"""Login audit 2026-12-14 regressions: Persian-digit codes, backup
codes, reset-link shape, forgot-password enumeration, channel-switch
stranding."""

import pyotp

from services import twofa_delivery as delivery

FA = "۰۱۲۳۴۵۶۷۸۹"


def _fa(code: str) -> str:
    return "".join(FA[int(c)] if c.isdigit() else c for c in code)


def _enable_totp(client, auth_headers):
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    verify = client.post(
        "/api/auth/2fa/verify",
        json={"code": pyotp.TOTP(secret).now()},
        headers=auth_headers,
    )
    assert verify.status_code == 200, verify.text
    return secret, verify.json()["backup_codes"]


def _login_temp(client):
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["requires_2fa"] is True
    return resp.json()


def test_totp_login_accepts_persian_digits(client, auth_headers):
    secret, _codes = _enable_totp(client, auth_headers)
    body = _login_temp(client)
    # Next-step code (enable consumed the current one: anti-replay).
    import time

    code = pyotp.TOTP(secret).at(time.time() + 30)
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": body["temp_token"], "code": _fa(code)},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["access_token"]


def test_backup_code_login_case_insensitive(client, auth_headers):
    _secret, codes = _enable_totp(client, auth_headers)
    body = _login_temp(client)
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": body["temp_token"], "code": codes[0].lower()},
    )
    assert ok.status_code == 200, ok.text


def test_reset_link_is_next_route_and_ignores_origin(client, auth_headers, monkeypatch):
    sent = []
    monkeypatch.setattr(
        "services.mail.send_mail",
        lambda db, to, subject, body: sent.append(body) or True,
    )
    resp = client.post(
        "/api/auth/forgot-password",
        json={"email": "admin@example.com"},
        headers={"Origin": "https://evil.example"},
    )
    assert resp.status_code == 200, resp.text
    assert len(sent) == 1
    assert "/reset-password?token=" in sent[0]
    assert "#/reset-password" not in sent[0]
    assert "evil.example" not in sent[0]


def test_forgot_password_cooldown_does_not_enumerate(client):
    first = client.post(
        "/api/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    assert first.status_code == 200, first.text
    second = client.post(
        "/api/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    # Unknown emails get the same 429 shape as known ones.
    assert second.status_code == 429, second.text


def test_email_enrolled_user_not_stranded_by_channel_switch(
    client, auth_headers, monkeypatch
):
    """Enroll via email (no TOTP secret), admin switches global
    channel to totp: login must still deliver a code (email
    fallback), not demand an authenticator the user never had."""
    sent = []
    monkeypatch.setattr(
        "services.mail.send_mail",
        lambda db, to, subject, body: sent.append((to, body)) or True,
    )
    resp = client.put(
        "/api/settings/twofa_channel",
        json={"key": "twofa_channel", "value": "email"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    users = client.get("/api/users", headers=auth_headers).json()
    code = delivery.pending_code_for(users[0]["id"])
    assert code
    verify = client.post(
        "/api/auth/2fa/verify", json={"code": code}, headers=auth_headers
    )
    assert verify.status_code == 200, verify.text

    resp = client.put(
        "/api/settings/twofa_channel",
        json={"key": "twofa_channel", "value": "totp"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = _login_temp(client)
    assert body["twofa_channel"] == "email"
    code = delivery.pending_code_for(users[0]["id"])
    assert code
    ok = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": body["temp_token"], "code": _fa(code)},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["access_token"]
