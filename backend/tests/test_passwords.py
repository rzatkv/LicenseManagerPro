"""Change password + forgot/reset password (v3.0.16)."""

import time

import pyotp
import pytest

from services import password_reset as password_reset_service


def _me_id(client, auth_headers):
    resp = client.get("/api/users/me", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()["id"]


def _enable_2fa(client, auth_headers):
    """Run setup + verify for the logged-in user; returns the secret."""
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    verify = client.post(
        "/api/auth/2fa/verify",
        json={"code": pyotp.TOTP(secret).now()},
        headers=auth_headers,
    )
    assert verify.status_code == 200, verify.text
    return secret


def _login(client, email, password):
    return client.post("/api/auth/login", json={"email": email, "password": password})


# --- Change password ---------------------------------------------------------


def test_change_password_requires_auth(client):
    assert (
        client.post(
            "/api/auth/change-password",
            json={"current_password": "adminpass123", "new_password": "newpass123"},
        ).status_code
        == 401
    )


def test_change_password_wrong_current_rejected(client, auth_headers):
    resp = client.post(
        "/api/auth/change-password",
        json={"current_password": "wrongpass123", "new_password": "newpass123"},
        headers=auth_headers,
    )
    assert resp.status_code == 401, resp.text
    # The old password still works.
    assert _login(client, "admin@example.com", "adminpass123").status_code == 200


def test_change_password_enforces_policy(client, auth_headers):
    # Too short (policy: 8+ chars, same as registration).
    assert (
        client.post(
            "/api/auth/change-password",
            json={"current_password": "adminpass123", "new_password": "short"},
            headers=auth_headers,
        ).status_code
        == 422
    )


def test_change_password_rejects_same_password(client, auth_headers):
    assert (
        client.post(
            "/api/auth/change-password",
            json={"current_password": "adminpass123", "new_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 400
    )


def test_change_password_success_rotates_credential(client, auth_headers):
    resp = client.post(
        "/api/auth/change-password",
        json={"current_password": "adminpass123", "new_password": "newpass123"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert _login(client, "admin@example.com", "adminpass123").status_code == 401
    assert _login(client, "admin@example.com", "newpass123").status_code == 200


# --- Forgot / reset password -------------------------------------------------


def test_forgot_password_unknown_email_answers_200_without_token(
    client, auth_headers, monkeypatch
):
    """No user enumeration: an unknown email still gets 200, no mail
    is sent and no token is minted."""
    sent = []
    monkeypatch.setattr(
        "services.mail.send_mail", lambda db, to, s, b: sent.append(to) or True
    )
    password_reset_service.reset_store()
    resp = client.post(
        "/api/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    assert resp.status_code == 200, resp.text
    assert sent == []
    assert password_reset_service.pending_token_for(999999) is None


def test_forgot_password_sends_link_for_known_email(
    client, auth_headers, monkeypatch
):
    sent = []
    monkeypatch.setattr(
        "services.mail.send_mail",
        lambda db, to, s, b: sent.append((to, s, b)) or True,
    )
    resp = client.post(
        "/api/auth/forgot-password", json={"email": "admin@example.com"}
    )
    assert resp.status_code == 200, resp.text
    assert len(sent) == 1
    assert sent[0][0] == "admin@example.com"
    assert "reset-password?token=" in sent[0][2]
    assert password_reset_service.pending_token_for(_me_id(client, auth_headers))


def test_reset_password_bad_token_rejected(client):
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": "no-such-token", "new_password": "newpass123"},
        ).status_code
        == 400
    )


def test_reset_password_success_single_use(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    assert (
        client.post(
            "/api/auth/forgot-password", json={"email": "admin@example.com"}
        ).status_code
        == 200
    )
    token = password_reset_service.pending_token_for(_me_id(client, auth_headers))
    assert token
    resp = client.post(
        "/api/auth/reset-password",
        json={"token": token, "new_password": "newpass123"},
    )
    assert resp.status_code == 200, resp.text
    # The token is spent: reuse fails.
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "otherpass123"},
        ).status_code
        == 400
    )
    assert _login(client, "admin@example.com", "adminpass123").status_code == 401
    assert _login(client, "admin@example.com", "newpass123").status_code == 200


def test_reset_password_expired_token_rejected(client, auth_headers, monkeypatch):
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    assert (
        client.post(
            "/api/auth/forgot-password", json={"email": "admin@example.com"}
        ).status_code
        == 200
    )
    token = password_reset_service.pending_token_for(_me_id(client, auth_headers))
    assert token
    # Expire it directly (the store is in-memory, like the 2FA codes).
    password_reset_service._store[token]["expires_at"] = time.time() - 1
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "newpass123"},
        ).status_code
        == 400
    )
    assert _login(client, "admin@example.com", "adminpass123").status_code == 200


def test_reset_password_keeps_2fa_required(client, auth_headers, monkeypatch):
    """After a reset, a 2FA-enabled account still needs its second
    factor at login — the reset never bypasses 2FA."""
    secret = _enable_2fa(client, auth_headers)
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    assert (
        client.post(
            "/api/auth/forgot-password", json={"email": "admin@example.com"}
        ).status_code
        == 200
    )
    token = password_reset_service.pending_token_for(_me_id(client, auth_headers))
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "newpass123"},
        ).status_code
        == 200
    )
    login = _login(client, "admin@example.com", "newpass123")
    assert login.status_code == 200, login.text
    assert login.json()["requires_2fa"] is True
    assert login.json()["access_token"] == ""
    ok = client.post(
        "/api/auth/verify-2fa",
        json={
            "temp_token": login.json()["temp_token"],
            "code": pyotp.TOTP(secret).now(),
        },
    )
    assert ok.status_code == 200, ok.text
