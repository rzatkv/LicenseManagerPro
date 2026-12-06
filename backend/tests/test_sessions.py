"""Active Sessions (v3.0.39): one DB row per issued access token,
listable and revocable by the owner, and by admins for any user.
"""
from datetime import timedelta

import pyotp


def _make_user(client, auth_headers, email, role):
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "password123", "role": role},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login(client, email, password="password123"):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def _headers(token):
    return {"Authorization": f"Bearer {token}"}


def _enable_2fa(client, headers):
    """Enable TOTP 2FA; returns (secret, backup_codes)."""
    resp = client.post("/api/auth/2fa/setup", headers=headers)
    assert resp.status_code == 200, resp.text
    secret = resp.json()["secret"]
    code = pyotp.TOTP(secret).now()
    resp = client.post("/api/auth/2fa/verify", json={"code": code}, headers=headers)
    assert resp.status_code == 200, resp.text
    return secret, resp.json()["backup_codes"]


def _my_sessions(client, headers):
    resp = client.get("/api/sessions/me", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()["sessions"]


# --- Session creation on login --------------------------------------------


def test_login_creates_session_row(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    sessions = _my_sessions(client, _headers(token))
    assert len(sessions) == 1
    row = sessions[0]
    assert row["is_current"] is True
    # No geo source exists: location is always null, never faked.
    assert row["location"] is None
    # The token hash is never exposed in the API.
    assert "token_hash" not in row and "token" not in row
    assert row["ip"]  # TestClient reports an IP ("testclient")
    assert row["user_agent"]
    assert row["created_at"] and row["last_active_at"]


def test_me_lists_only_own_sessions(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    _make_user(client, auth_headers, "bob@example.com", "viewer")
    alice = _login(client, "alice@example.com")
    bob = _login(client, "bob@example.com")
    alice_rows = _my_sessions(client, _headers(alice))
    assert len(alice_rows) == 1
    assert all(r["is_current"] for r in alice_rows)
    bob_rows = _my_sessions(client, _headers(bob))
    assert len(bob_rows) == 1
    assert bob_rows[0]["id"] != alice_rows[0]["id"]


def test_multiple_logins_list_current_first(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    first = _login(client, "alice@example.com")
    second = _login(client, "alice@example.com")
    rows = _my_sessions(client, _headers(second))
    assert len(rows) == 2
    # Current session first, even though it is the newer one here;
    # check the flag rather than the order alone.
    assert rows[0]["is_current"] is True
    assert rows[1]["is_current"] is False
    # The older token sees itself as current instead.
    rows = _my_sessions(client, _headers(first))
    assert rows[0]["is_current"] is True
    assert rows[1]["is_current"] is False


# --- Terminating own sessions ----------------------------------------------


def test_terminate_one_own_session_then_401(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    first = _login(client, "alice@example.com")
    second = _login(client, "alice@example.com")
    # With the first token, its own session is listed first (current).
    first_id = _my_sessions(client, _headers(first))[0]["id"]
    resp = client.delete(f"/api/sessions/me/{first_id}", headers=_headers(second))
    assert resp.status_code == 200, resp.text
    # The terminated token no longer authenticates anywhere.
    assert client.get("/api/users/me", headers=_headers(first)).status_code == 401
    assert client.get("/api/sessions/me", headers=_headers(first)).status_code == 401
    # The surviving token still works.
    assert client.get("/api/users/me", headers=_headers(second)).status_code == 200
    assert len(_my_sessions(client, _headers(second))) == 1


def test_terminate_current_session_allowed(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    row_id = _my_sessions(client, _headers(token))[0]["id"]
    resp = client.delete(f"/api/sessions/me/{row_id}", headers=_headers(token))
    assert resp.status_code == 200, resp.text
    assert client.get("/api/users/me", headers=_headers(token)).status_code == 401


def test_terminate_others_keeps_current(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    first = _login(client, "alice@example.com")
    second = _login(client, "alice@example.com")
    current = _login(client, "alice@example.com")
    resp = client.delete("/api/sessions/me/others", headers=_headers(current))
    assert resp.status_code == 200, resp.text
    assert resp.json()["terminated"] == 2
    assert client.get("/api/users/me", headers=_headers(current)).status_code == 200
    assert client.get("/api/users/me", headers=_headers(first)).status_code == 401
    assert client.get("/api/users/me", headers=_headers(second)).status_code == 401
    assert len(_my_sessions(client, _headers(current))) == 1


def test_terminate_others_when_only_current(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    resp = client.delete("/api/sessions/me/others", headers=_headers(token))
    assert resp.status_code == 200
    assert resp.json()["terminated"] == 0


def test_cannot_terminate_other_users_session(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    _make_user(client, auth_headers, "bob@example.com", "viewer")
    alice = _login(client, "alice@example.com")
    bob = _login(client, "bob@example.com")
    alice_id = _my_sessions(client, _headers(alice))[0]["id"]
    # Bob's delete of Alice's session is 404 (no leak that it exists).
    resp = client.delete(f"/api/sessions/me/{alice_id}", headers=_headers(bob))
    assert resp.status_code == 404
    assert client.get("/api/users/me", headers=_headers(alice)).status_code == 200
    # Unknown ids are 404 too.
    assert (
        client.delete("/api/sessions/me/999999", headers=_headers(bob)).status_code
        == 404
    )


# --- Admin endpoints --------------------------------------------------------


def test_admin_list_search_and_user_filter(client, auth_headers):
    alice = _make_user(client, auth_headers, "alice@example.com", "viewer")
    _make_user(client, auth_headers, "bob@example.com", "viewer")
    _login(client, "alice@example.com")
    _login(client, "bob@example.com")
    resp = client.get("/api/sessions/admin", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    rows = resp.json()["sessions"]
    # Admin's own session + Alice's + Bob's.
    assert len(rows) == 3
    emails = {r["user_email"] for r in rows}
    assert emails == {"admin@example.com", "alice@example.com", "bob@example.com"}
    assert all(r["location"] is None for r in rows)
    # Newest first.
    assert rows[0]["created_at"] >= rows[-1]["created_at"]

    resp = client.get("/api/sessions/admin?search=alice", headers=auth_headers)
    assert [r["user_email"] for r in resp.json()["sessions"]] == ["alice@example.com"]
    resp = client.get(
        "/api/sessions/admin?search=alice@example.com", headers=auth_headers
    )
    assert len(resp.json()["sessions"]) == 1
    resp = client.get("/api/sessions/admin?search=nomatch", headers=auth_headers)
    assert resp.json()["sessions"] == []
    resp = client.get(
        f"/api/sessions/admin?user_id={alice['id']}", headers=auth_headers
    )
    assert [r["user_email"] for r in resp.json()["sessions"]] == ["alice@example.com"]


def test_admin_terminate_one_session(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    row_id = _my_sessions(client, _headers(token))[0]["id"]
    resp = client.delete(f"/api/sessions/admin/{row_id}", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert client.get("/api/users/me", headers=_headers(token)).status_code == 401
    # Already-terminated / unknown ids are 404.
    assert client.delete(f"/api/sessions/admin/{row_id}", headers=auth_headers).status_code == 404
    assert client.delete("/api/sessions/admin/999999", headers=auth_headers).status_code == 404


def test_admin_terminate_all_of_user(client, auth_headers):
    alice = _make_user(client, auth_headers, "alice@example.com", "viewer")
    first = _login(client, "alice@example.com")
    second = _login(client, "alice@example.com")
    admin_token = _login(client, "admin@example.com", "adminpass123")
    resp = client.delete(
        f"/api/sessions/admin/user/{alice['id']}", headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["terminated"] == 2
    assert client.get("/api/users/me", headers=_headers(first)).status_code == 401
    assert client.get("/api/users/me", headers=_headers(second)).status_code == 401
    # The admin's own sessions survive (a fresh admin login still works).
    assert client.get("/api/users/me", headers=_headers(admin_token)).status_code == 200
    # Terminating a user with no live sessions reports zero.
    resp = client.delete(
        f"/api/sessions/admin/user/{alice['id']}", headers=auth_headers
    )
    assert resp.json()["terminated"] == 0


def test_non_admin_forbidden_on_all_admin_endpoints(client, auth_headers):
    for role in ("viewer", "support", "manager"):
        _make_user(client, auth_headers, f"{role}@example.com", role)
        headers = _headers(_login(client, f"{role}@example.com"))
        assert client.get("/api/sessions/admin", headers=headers).status_code == 403
        assert (
            client.get("/api/sessions/admin?search=x", headers=headers).status_code
            == 403
        )
        assert client.delete("/api/sessions/admin/1", headers=headers).status_code == 403
        assert (
            client.delete("/api/sessions/admin/user/1", headers=headers).status_code
            == 403
        )


def test_termination_is_audit_logged(client, auth_headers):
    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    row_id = _my_sessions(client, _headers(token))[0]["id"]
    client.delete(f"/api/sessions/me/{row_id}", headers=_headers(token))
    resp = client.get(
        "/api/audit-logs?actor=alice@example.com", headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    entries = [e for e in resp.json() if e["action"] == "session.terminated"]
    assert len(entries) == 1
    assert entries[0]["entity"] == "user_session"
    assert entries[0]["entity_id"] == str(row_id)
    # No token material ever lands in the audit details.
    assert "token" not in str(entries[0].get("details") or "").lower()


# --- Tokens without a session row -------------------------------------------


def test_valid_jwt_without_session_row_is_401(client, auth_headers):
    from utils.auth import create_access_token

    forged_valid = create_access_token(
        {"sub": "1", "email": "admin@example.com", "role": "admin"}
    )
    assert (
        client.get("/api/users/me", headers=_headers(forged_valid)).status_code == 401
    )
    assert (
        client.get("/api/sessions/me", headers=_headers(forged_valid)).status_code
        == 401
    )


def test_2fa_temp_token_creates_no_session(client, auth_headers):
    alice = _make_user(client, auth_headers, "alice@example.com", "viewer")
    headers = _headers(_login(client, "alice@example.com"))
    _secret, backup_codes = _enable_2fa(client, headers)
    # Password login now returns a temp token, not a JWT.
    resp = client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "password123"},
    )
    assert resp.status_code == 200 and resp.json().get("requires_2fa")
    temp = resp.json()["temp_token"]
    assert temp
    # The temp token opened no session and authenticates nothing.
    assert client.get("/api/users/me", headers=_headers(temp)).status_code == 401
    resp = client.get(
        f"/api/sessions/admin?user_id={alice['id']}", headers=auth_headers
    )
    # Only the pre-2FA login session exists — the temp login added none.
    assert len(resp.json()["sessions"]) == 1
    # Completing 2FA (with a backup code, so no TOTP replay flakiness)
    # issues a real token AND a session.
    resp = client.post(
        "/api/auth/verify-2fa",
        json={"temp_token": temp, "code": backup_codes[0]},
    )
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    assert client.get("/api/users/me", headers=_headers(token)).status_code == 200
    resp = client.get(
        f"/api/sessions/admin?user_id={alice['id']}", headers=auth_headers
    )
    assert len(resp.json()["sessions"]) == 2


# --- last_active_at refresh --------------------------------------------------


def test_last_active_refreshes_only_after_a_minute(client, auth_headers):
    from database import SessionLocal, utcnow
    from models import UserSession

    _make_user(client, auth_headers, "alice@example.com", "viewer")
    token = _login(client, "alice@example.com")
    row_id = _my_sessions(client, _headers(token))[0]["id"]

    def _read_last_active():
        db = SessionLocal()
        try:
            row = db.query(UserSession).filter(UserSession.id == row_id).first()
            return row.last_active_at
        finally:
            db.close()

    first_seen = _read_last_active()
    # An immediate second call does not rewrite it (throttled to 1/min).
    client.get("/api/users/me", headers=_headers(token))
    assert _read_last_active() == first_seen
    # Age the stored value past the throttle, then a call refreshes it.
    db = SessionLocal()
    try:
        row = db.query(UserSession).filter(UserSession.id == row_id).first()
        row.last_active_at = utcnow() - timedelta(minutes=2)
        db.commit()
    finally:
        db.close()
    client.get("/api/users/me", headers=_headers(token))
    refreshed = _read_last_active()
    assert refreshed > first_seen
    assert (utcnow() - refreshed) < timedelta(seconds=30)
