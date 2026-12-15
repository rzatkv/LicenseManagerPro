"""Session expiry + admin-configurable session duration (2026-12-14).

Reza's bugs: an expired session showed a raw "Token has expired"
error instead of returning to login (frontend fix), the session
lifetime was not admin-configurable, and expiry looked inconsistent
across pages. Server-side, expiry must be enforced on every
protected endpoint while the intended public endpoints stay public.
"""
from datetime import timedelta

import jwt as pyjwt
import pytest
from fastapi import HTTPException

from config import SECRET_KEY
from services.settings import (
    default_session_duration_hours,
    session_duration_hours,
    validate_setting_value,
)
from utils.auth import create_access_token


def _exp_hours_from_now(token: str) -> float:
    payload = pyjwt.decode(
        token, SECRET_KEY, algorithms=["HS256"], options={"verify_exp": False}
    )
    from database import utcnow

    return (payload["exp"] - utcnow().timestamp()) / 3600


def _login(client):
    response = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "adminpass123"},
    )
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def test_expired_token_rejected_on_protected_endpoints(client, admin_token):
    expired = create_access_token(
        {"sub": "1", "email": "admin@example.com", "role": "admin",
         "token_version": 0},
        expires_delta=timedelta(minutes=-5),
    )
    headers = {"Authorization": f"Bearer {expired}"}
    for path in (
        "/api/users/me",
        "/api/products",
        "/api/settings",
        "/api/dashboard/summary",
        "/api/monitor/status",
        "/api/waf/status",
        "/api/terminal/config",
        "/api/audit-logs",
    ):
        response = client.get(path, headers=headers)
        assert response.status_code == 401, (path, response.status_code)
        assert response.json()["detail"] == "Token has expired", path


def test_public_endpoints_stay_public_with_expired_token(client):
    expired = create_access_token(
        {"sub": "1", "token_version": 0},
        expires_delta=timedelta(minutes=-5),
    )
    headers = {"Authorization": f"Bearer {expired}"}
    for path in (
        "/api/auth/branding",
        "/api/auth/social-config",
        "/api/captcha/config",
        "/api/news",
        "/api/system/maintenance",
        "/api/system/ready",
    ):
        response = client.get(path, headers=headers)
        assert response.status_code == 200, (path, response.status_code)


def test_session_duration_setting_validation():
    validate_setting_value("session_duration_hours", "1")
    validate_setting_value("session_duration_hours", "720")
    for bad in ("0", "721", "-3", "abc", "1.5", ""):
        with pytest.raises(HTTPException) as exc:
            validate_setting_value("session_duration_hours", bad)
        assert exc.value.status_code == 400, bad


def test_default_session_duration_matches_env():
    # ACCESS_TOKEN_EXPIRE_MINUTES defaults to 60 -> 1 hour.
    assert default_session_duration_hours() == 1


def test_new_login_uses_configured_duration(client, auth_headers):
    response = client.put(
        "/api/settings/session_duration_hours",
        json={"key": "session_duration_hours", "value": "48"},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    token = _login(client)
    assert _exp_hours_from_now(token) == pytest.approx(48, abs=0.1)


def test_setting_change_does_not_alter_existing_token(client, auth_headers):
    # auth_headers token was minted under the default (1h). Raising
    # the setting must neither extend it nor invalidate it.
    before = _exp_hours_from_now(auth_headers["Authorization"].split()[1])
    response = client.put(
        "/api/settings/session_duration_hours",
        json={"key": "session_duration_hours", "value": "720"},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    after = _exp_hours_from_now(auth_headers["Authorization"].split()[1])
    assert after == pytest.approx(before, abs=0.01)
    # ...and the existing session still works.
    assert client.get("/api/users/me", headers=auth_headers).status_code == 200


def test_session_duration_main_admin_only(client, auth_headers):
    # Create a manager and log in as them.
    response = client.post(
        "/api/auth/register",
        json={"email": "mgr@example.com", "password": "managerpass1",
              "role": "manager"},
        headers=auth_headers,
    )
    assert response.status_code == 201, response.text
    response = client.post(
        "/api/auth/login",
        json={"email": "mgr@example.com", "password": "managerpass1"},
    )
    assert response.status_code == 200, response.text
    mgr_headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    response = client.put(
        "/api/settings/session_duration_hours",
        json={"key": "session_duration_hours", "value": "24"},
        headers=mgr_headers,
    )
    assert response.status_code == 403, response.text


def test_session_duration_change_is_audit_logged(client, auth_headers):
    response = client.put(
        "/api/settings/session_duration_hours",
        json={"key": "session_duration_hours", "value": "12"},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    response = client.get("/api/audit-logs", headers=auth_headers)
    assert response.status_code == 200, response.text
    entries = response.json()
    if isinstance(entries, dict):
        entries = entries.get("items", [])
    assert any(
        e.get("action") == "setting.update"
        and "session_duration_hours" in str(e)
        for e in entries
    ), entries


def test_session_duration_hours_helper_clamps(client):
    from database import SessionLocal
    from services.settings import update_setting

    db = SessionLocal()
    try:
        update_setting(db, "session_duration_hours", "99999")
        assert session_duration_hours(db) == 720
        update_setting(db, "session_duration_hours", "junk")
        assert session_duration_hours(db) == default_session_duration_hours()
    finally:
        db.close()
