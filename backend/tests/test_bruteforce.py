"""Brute-force protection (v3.0.16): admin-configurable threshold +
ban duration, IP bans + per-account lockout, admin unban, expiry.

All requests in these tests come from the shared TestClient IP
("testclient"), which is exactly the point: the IP ban is proven by a
second, never-attacked account getting 429 too.
"""

import time

import pyotp

from utils import rate_limit


def _set_limits(client, auth_headers, max_attempts, ban_minutes):
    for key, value in (
        ("bruteforce_max_attempts", str(max_attempts)),
        ("bruteforce_ban_minutes", str(ban_minutes)),
    ):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text


def _make_user(client, auth_headers, email, role="manager"):
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role": role},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login(client, email, password="userpass123"):
    return client.post("/api/auth/login", json={"email": email, "password": password})


def _headers_for(client, auth_headers, email, role="manager"):
    _make_user(client, auth_headers, email, role)
    resp = _login(client, email)
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_bruteforce_settings_main_admin_only(client, auth_headers):
    """The limits are a global security policy: a manager (who holds
    settings:write) still gets 403; the main admin can change them."""
    mgr = _headers_for(client, auth_headers, "mgr@example.com", "manager")
    for key in ("bruteforce_max_attempts", "bruteforce_ban_minutes"):
        assert (
            client.put(
                f"/api/settings/{key}",
                json={"key": key, "value": "3"},
                headers=mgr,
            ).status_code
            == 403
        )
    _set_limits(client, auth_headers, 3, 15)
    resp = client.get("/api/settings/bruteforce_max_attempts", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["value"] == "3"


def test_bruteforce_settings_validation(client, auth_headers):
    for key, bad in (
        ("bruteforce_max_attempts", "0"),
        ("bruteforce_max_attempts", "101"),
        ("bruteforce_max_attempts", "abc"),
        ("bruteforce_ban_minutes", "0"),
        ("bruteforce_ban_minutes", "1441"),
    ):
        assert (
            client.put(
                f"/api/settings/{key}",
                json={"key": key, "value": bad},
                headers=auth_headers,
            ).status_code
            == 400
        )


def test_login_threshold_bans_ip(client, auth_headers):
    """3 wrong passwords (threshold 3) ban the shared IP: the 4th
    login — even with the RIGHT password, even for a different,
    never-attacked account — gets 429."""
    _set_limits(client, auth_headers, 3, 15)
    _make_user(client, auth_headers, "victim@example.com", "viewer")
    for _ in range(3):
        assert (
            _login(client, "admin@example.com", "wrongpass123").status_code == 401
        )
    assert _login(client, "admin@example.com", "adminpass123").status_code == 429
    assert _login(client, "victim@example.com", "userpass123").status_code == 429
    # Forgot-password is an auth endpoint too: banned while banned.
    assert (
        client.post(
            "/api/auth/forgot-password", json={"email": "victim@example.com"}
        ).status_code
        == 429
    )


def test_banned_ips_list_and_admin_unban(client, auth_headers):
    """The admin lists the banned IP and lifts it; logins work again.
    A manager may neither list nor unban; an unknown IP is a 404."""
    _set_limits(client, auth_headers, 3, 15)
    mgr = _headers_for(client, auth_headers, "mgr@example.com", "manager")
    for _ in range(3):
        _login(client, "admin@example.com", "wrongpass123")
    assert _login(client, "admin@example.com", "adminpass123").status_code == 429
    assert client.get("/api/system/banned-ips", headers=mgr).status_code == 403
    assert (
        client.delete("/api/system/banned-ips/testclient", headers=mgr).status_code
        == 403
    )
    assert (
        client.delete("/api/system/banned-ips/1.2.3.4", headers=auth_headers).status_code
        == 404
    )
    banned = client.get("/api/system/banned-ips", headers=auth_headers)
    assert banned.status_code == 200, banned.text
    assert len(banned.json()["banned"]) == 1
    assert banned.json()["banned"][0]["ip"] == "testclient"
    assert banned.json()["banned"][0]["seconds_remaining"] > 0
    assert (
        client.delete(
            "/api/system/banned-ips/testclient", headers=auth_headers
        ).status_code
        == 200
    )
    assert _login(client, "admin@example.com", "adminpass123").status_code == 200


def test_ban_expires_without_unban(client, auth_headers):
    """A ban whose expiry is in the past no longer blocks (lazy
    expiry on read) — same for the per-account lockout, which shares
    the ban window. The test fast-forwards both stores by 16 min."""
    _set_limits(client, auth_headers, 3, 15)
    for _ in range(3):
        _login(client, "admin@example.com", "wrongpass123")
    assert _login(client, "admin@example.com", "adminpass123").status_code == 429
    # Fast-forward 16 minutes: the IP ban is expired, and the
    # per-account failure records fall out of the 15-minute window.
    rate_limit._banned_ips["testclient"] = time.time() - 1
    for failures in rate_limit._failed_logins.values():
        for i in range(len(failures)):
            failures[i] = time.monotonic() - 901
    assert _login(client, "admin@example.com", "adminpass123").status_code == 200
    assert client.get("/api/system/banned-ips", headers=auth_headers).json()[
        "banned"
    ] == []


def test_verify_2fa_failures_ban_ip(client, auth_headers):
    """Wrong 2FA codes feed the same tracking: 3 failures ban the IP
    and the next attempt — even with the right code — gets 429."""
    _set_limits(client, auth_headers, 3, 15)
    setup = client.post("/api/auth/2fa/setup", headers=auth_headers)
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    assert (
        client.post(
            "/api/auth/2fa/verify",
            json={"code": pyotp.TOTP(secret).now()},
            headers=auth_headers,
        ).status_code
        == 200
    )
    login = _login(client, "admin@example.com", "adminpass123")
    assert login.json()["requires_2fa"] is True
    temp = login.json()["temp_token"]
    for _ in range(3):
        assert (
            client.post(
                "/api/auth/verify-2fa",
                json={"temp_token": temp, "code": "000000"},
            ).status_code
            == 401
        )
    assert (
        client.post(
            "/api/auth/verify-2fa",
            json={"temp_token": temp, "code": pyotp.TOTP(secret).now()},
        ).status_code
        == 429
    )


def test_change_password_failures_ban_ip(client, auth_headers):
    """Wrong current passwords on change-password count too: 3
    failures ban the IP and the correct current password then 429s."""
    _set_limits(client, auth_headers, 3, 15)
    for _ in range(3):
        assert (
            client.post(
                "/api/auth/change-password",
                json={"current_password": "wrongpass123", "new_password": "newpass123"},
                headers=auth_headers,
            ).status_code
            == 401
        )
    assert (
        client.post(
            "/api/auth/change-password",
            json={"current_password": "adminpass123", "new_password": "newpass123"},
            headers=auth_headers,
        ).status_code
        == 429
    )


def test_reset_password_bad_tokens_ban_ip(client, auth_headers, monkeypatch):
    """Bad reset tokens count as failures: 3 of them ban the IP, so
    even the real token then 429s — until the admin unbans it."""
    _set_limits(client, auth_headers, 3, 15)
    monkeypatch.setattr("services.mail.send_mail", lambda db, to, s, b: True)
    assert (
        client.post(
            "/api/auth/forgot-password", json={"email": "admin@example.com"}
        ).status_code
        == 200
    )
    from services import password_reset as password_reset_service

    me = client.get("/api/users/me", headers=auth_headers).json()["id"]
    token = password_reset_service.pending_token_for(me)
    assert token
    for _ in range(3):
        assert (
            client.post(
                "/api/auth/reset-password",
                json={"token": "bad-token", "new_password": "newpass123"},
            ).status_code
            == 400
        )
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "newpass123"},
        ).status_code
        == 429
    )
    assert (
        client.delete(
            "/api/system/banned-ips/testclient", headers=auth_headers
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/reset-password",
            json={"token": token, "new_password": "newpass123"},
        ).status_code
        == 200
    )
