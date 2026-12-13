"""Social login (v3.0.14): Telegram Login Widget, Google OAuth and
GitHub OAuth — hash verification, code exchange (mocked httpx, never
live), link/unlink, and the public social-config endpoint.

Login matches by provider ID ONLY — no email fallback anywhere.
"""
import hashlib
import hmac
import json
import time

import httpx
import pytest

from services import social_auth
from services.settings import update_setting

BOT_TOKEN = "123456:TESTBOTTOKEN"
BOT_USERNAME = "test_login_bot"


# --- fakes ------------------------------------------------------------------

class FakeResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload or {}

    def json(self):
        return self._payload


class FakeClient:
    """Minimal httpx stand-in: routes (method, url) -> response/exc."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs))
        result = self.routes.get(("POST", url))
        if isinstance(result, Exception):
            raise result
        return result

    def get(self, url, **kwargs):
        self.calls.append(("GET", url, kwargs))
        result = self.routes.get(("GET", url))
        if isinstance(result, Exception):
            raise result
        return result


def _google_client(sub="google-sub-123"):
    return FakeClient(
        {
            ("POST", "https://oauth2.googleapis.com/token"): FakeResponse(
                200, {"access_token": "google-access-token", "expires_in": 3600}
            ),
            ("GET", "https://openidconnect.googleapis.com/v1/userinfo"): FakeResponse(
                200,
                {"sub": sub, "email": "user@example.com", "name": "Test User"},
            ),
        }
    )


def _github_client(user_id=424242):
    return FakeClient(
        {
            ("POST", "https://github.com/login/oauth/access_token"): FakeResponse(
                200, {"access_token": "gh-access-token", "token_type": "bearer"}
            ),
            ("GET", "https://api.github.com/user"): FakeResponse(
                200, {"id": user_id, "login": "octocat"}
            ),
            ("GET", "https://api.github.com/user/emails"): FakeResponse(
                200,
                [
                    {"email": "secondary@example.com", "primary": False, "verified": True},
                    {"email": "primary-verified@example.com", "primary": True, "verified": True},
                    {"email": "primary-unverified@example.com", "primary": True, "verified": False},
                ],
            ),
        }
    )


def _connect_error():
    return httpx.ConnectError(
        "unreachable", request=httpx.Request("POST", "https://example.com")
    )


# --- helpers ----------------------------------------------------------------

def _telegram_payload(telegram_id, auth_date=None, **extra):
    """A Telegram widget payload with a CORRECT hash, computed here
    from the fixed bot token (an independent implementation of the
    data-check-string, so the test is a real known vector)."""
    fields = {"id": telegram_id, "first_name": "Test", "username": "tester"}
    fields.update(extra)
    fields["auth_date"] = int(auth_date if auth_date is not None else time.time())
    check_string = "\n".join(f"{k}={fields[k]}" for k in sorted(fields))
    secret = hashlib.sha256(BOT_TOKEN.encode()).digest()
    fields["hash"] = hmac.new(
        secret, check_string.encode(), hashlib.sha256
    ).hexdigest()
    return fields


def _set_telegram_config(client, auth_headers, token=BOT_TOKEN, username=BOT_USERNAME):
    resp = client.put(
        "/api/settings/telegram-config",
        json={"bot_token": token, "bot_username": username},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


def _set_oauth_settings(client, auth_headers):
    for key, value in (
        ("google_client_id", "google-client-id-123"),
        ("google_client_secret", "google-secret-xyz"),
        ("github_client_id", "github-client-id-456"),
        ("github_client_secret", "github-secret-xyz"),
    ):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text


def _user_id(client, auth_headers):
    resp = client.get("/api/users", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()[0]["id"]


def _db_user(email="admin@example.com"):
    from database import SessionLocal
    from models import User

    db = SessionLocal()
    try:
        return db.query(User).filter(User.email == email).first()
    finally:
        db.close()


def _make_user_token(client, auth_headers, email, password="userpass123"):
    created = client.post(
        "/api/users",
        json={"email": email, "password": password, "role": "viewer"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    login = client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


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


# --- Telegram hash verification (unit) --------------------------------------

def test_telegram_hash_known_vector():
    """verify_telegram_auth accepts a hash computed from a fixed bot
    token + fixed fields, and returns the verified fields."""
    fields = {"id": 999, "first_name": "Test", "username": "tester",
              "auth_date": int(time.time())}
    payload = _telegram_payload(999, auth_date=fields["auth_date"])
    verified = social_auth.verify_telegram_auth(payload, BOT_TOKEN)
    assert verified == fields


def test_telegram_hash_tampered_fails():
    payload = _telegram_payload(999)
    payload["hash"] = "0" * 64
    with pytest.raises(ValueError):
        social_auth.verify_telegram_auth(payload, BOT_TOKEN)


def test_telegram_hash_old_auth_date_fails():
    payload = _telegram_payload(999, auth_date=int(time.time()) - 25 * 3600)
    with pytest.raises(ValueError):
        social_auth.verify_telegram_auth(payload, BOT_TOKEN)


# --- Telegram login / link / unlink (API) -----------------------------------

def test_telegram_login_success(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    link = client.post(
        "/api/auth/telegram/link",
        json={**_telegram_payload(999), "current_password": "adminpass123"},
        headers=auth_headers,
    )
    assert link.status_code == 200, link.text
    assert link.json() == {"linked": True}
    resp = client.post("/api/auth/telegram", json=_telegram_payload(999))
    assert resp.status_code == 200, resp.text
    assert resp.json()["access_token"]
    headers = {"Authorization": f"Bearer {resp.json()['access_token']}"}
    assert client.get("/api/auth/2fa/status", headers=headers).status_code == 200


def test_telegram_login_unknown_id_404(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    resp = client.post("/api/auth/telegram", json=_telegram_payload(12345))
    assert resp.status_code == 404
    assert "linked" in resp.text.lower()


def test_telegram_login_tampered_hash_401(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    payload = _telegram_payload(999)
    payload["hash"] = "0" * 64
    assert client.post("/api/auth/telegram", json=payload).status_code == 401


def test_telegram_login_old_auth_date_401(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    payload = _telegram_payload(999, auth_date=int(time.time()) - 25 * 3600)
    assert client.post("/api/auth/telegram", json=payload).status_code == 401


def test_telegram_login_not_configured_400(client):
    resp = client.post("/api/auth/telegram", json=_telegram_payload(999))
    assert resp.status_code == 400
    assert "not configured" in resp.text.lower()


def test_telegram_link_stores_id_and_unlink_clears(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    assert _db_user().telegram_id is None
    resp = client.post(
        "/api/auth/telegram/link",
        json={**_telegram_payload(999), "current_password": "adminpass123"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert _db_user().telegram_id == "999"
    links = client.get("/api/auth/social-links", headers=auth_headers)
    assert links.json()["telegram_linked"] is True
    resp = client.post("/api/auth/telegram/unlink", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"linked": False}
    assert _db_user().telegram_id is None
    links = client.get("/api/auth/social-links", headers=auth_headers)
    assert links.json()["telegram_linked"] is False


def test_telegram_link_conflict_409(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    assert (
        client.post(
            "/api/auth/telegram/link",
            json={**_telegram_payload(999), "current_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    other_headers = _make_user_token(
        client, auth_headers, "second@example.com", "secondpass123"
    )
    resp = client.post(
        "/api/auth/telegram/link",
        json={**_telegram_payload(999), "current_password": "secondpass123"},
        headers=other_headers,
    )
    assert resp.status_code == 409, resp.text


def test_telegram_bot_username_in_social_config(client, auth_headers):
    _set_telegram_config(client, auth_headers, username="@mybot")
    resp = client.get("/api/auth/social-config")
    assert resp.status_code == 200, resp.text
    assert resp.json()["telegram_bot_username"] == "mybot"


# --- Google (mocked exchange) -----------------------------------------------

def test_google_login_success(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client", lambda: _google_client()
    )
    assert (
        client.post(
            "/api/auth/google/link",
            json={"code": "auth-code", "redirect_uri": "https://example.com/cb",
                  "current_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    assert _db_user().google_id == "google-sub-123"
    resp = client.post(
        "/api/auth/google",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["access_token"]


def test_google_login_unknown_id_404(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client",
        lambda: _google_client(sub="nobody-knows-this-sub"),
    )
    resp = client.post(
        "/api/auth/google",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 404
    assert "linked" in resp.text.lower()


def test_google_exchange_failure_clear_error(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client",
        lambda: FakeClient(
            {
                ("POST", "https://oauth2.googleapis.com/token"): FakeResponse(
                    400,
                    {"error": "invalid_grant", "error_description": "Bad verification code"},
                )
            }
        ),
    )
    resp = client.post(
        "/api/auth/google",
        json={"code": "bad-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 400
    assert "Bad verification code" in resp.text


def test_google_unreachable_clear_error(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client",
        lambda: FakeClient({("POST", "https://oauth2.googleapis.com/token"): _connect_error()}),
    )
    resp = client.post(
        "/api/auth/google",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 400
    assert "Google is unreachable from this server" in resp.text


def test_google_link_unlink_roundtrip(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client", lambda: _google_client()
    )
    body = {"code": "auth-code", "redirect_uri": "https://example.com/cb",
            "current_password": "adminpass123"}
    assert client.post("/api/auth/google/link", json=body, headers=auth_headers).json() == {"linked": True}
    assert client.get("/api/auth/social-links", headers=auth_headers).json()["google_linked"] is True
    assert client.post("/api/auth/google/unlink", headers=auth_headers).json() == {"linked": False}
    assert _db_user().google_id is None
    assert client.get("/api/auth/social-links", headers=auth_headers).json()["google_linked"] is False


def test_google_link_conflict_409(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client", lambda: _google_client()
    )
    body = {"code": "auth-code", "redirect_uri": "https://example.com/cb",
            "current_password": "adminpass123"}
    assert client.post("/api/auth/google/link", json=body, headers=auth_headers).status_code == 200
    other_headers = _make_user_token(
        client, auth_headers, "second@example.com", "secondpass123"
    )
    assert (
        client.post("/api/auth/google/link",
                    json={**body, "current_password": "secondpass123"},
                    headers=other_headers).status_code
        == 409
    )


def test_google_login_not_configured_400(client):
    resp = client.post(
        "/api/auth/google",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 400
    assert "not configured" in resp.text.lower()


# --- GitHub (mocked exchange) -----------------------------------------------

def test_github_exchange_picks_primary_verified_email(monkeypatch):
    """The exchange returns (user, primary+verified email) — the
    email is fetched but never used for matching."""
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client()
    )
    user, email = social_auth.exchange_github_code(
        "code", "cid", "csecret", "https://example.com/cb"
    )
    assert user["id"] == 424242
    assert email == "primary-verified@example.com"


def test_github_exchange_no_verified_email_is_none(monkeypatch):
    monkeypatch.setattr(
        "services.social_auth.create_github_client",
        lambda: FakeClient(
            {
                ("POST", "https://github.com/login/oauth/access_token"): FakeResponse(
                    200, {"access_token": "gh-token"}
                ),
                ("GET", "https://api.github.com/user"): FakeResponse(
                    200, {"id": 7, "login": "someone"}
                ),
                ("GET", "https://api.github.com/user/emails"): FakeResponse(
                    200,
                    [{"email": "x@example.com", "primary": True, "verified": False}],
                ),
            }
        ),
    )
    user, email = social_auth.exchange_github_code(
        "code", "cid", "csecret", "https://example.com/cb"
    )
    assert user["id"] == 7
    assert email is None


def test_github_login_success(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client()
    )
    body = {"code": "auth-code", "redirect_uri": "https://example.com/cb",
            "current_password": "adminpass123"}
    assert client.post("/api/auth/github/link", json=body, headers=auth_headers).status_code == 200
    assert _db_user().github_id == "424242"
    resp = client.post("/api/auth/github", json=body)
    assert resp.status_code == 200, resp.text
    assert resp.json()["access_token"]


def test_github_login_unknown_id_404(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client(user_id=999999)
    )
    resp = client.post(
        "/api/auth/github",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 404
    assert "linked" in resp.text.lower()


def test_github_exchange_failure_clear_error(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client",
        lambda: FakeClient(
            {
                ("POST", "https://github.com/login/oauth/access_token"): FakeResponse(
                    401, {"message": "Bad credentials"}
                )
            }
        ),
    )
    resp = client.post(
        "/api/auth/github",
        json={"code": "bad-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 400
    assert "Bad credentials" in resp.text


def test_github_unreachable_clear_error(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client",
        lambda: FakeClient(
            {("POST", "https://github.com/login/oauth/access_token"): _connect_error()}
        ),
    )
    resp = client.post(
        "/api/auth/github",
        json={"code": "auth-code", "redirect_uri": "https://example.com/cb"},
    )
    assert resp.status_code == 400
    assert "GitHub is unreachable from this server" in resp.text


def test_github_link_unlink_roundtrip(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client()
    )
    body = {"code": "auth-code", "redirect_uri": "https://example.com/cb",
            "current_password": "adminpass123"}
    assert client.post("/api/auth/github/link", json=body, headers=auth_headers).json() == {"linked": True}
    assert client.get("/api/auth/social-links", headers=auth_headers).json()["github_linked"] is True
    assert client.post("/api/auth/github/unlink", headers=auth_headers).json() == {"linked": False}
    assert _db_user().github_id is None


def test_github_link_conflict_409(client, auth_headers, monkeypatch):
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client()
    )
    body = {"code": "auth-code", "redirect_uri": "https://example.com/cb",
            "current_password": "adminpass123"}
    assert client.post("/api/auth/github/link", json=body, headers=auth_headers).status_code == 200
    other_headers = _make_user_token(
        client, auth_headers, "second@example.com", "secondpass123"
    )
    assert (
        client.post("/api/auth/github/link",
                    json={**body, "current_password": "secondpass123"},
                    headers=other_headers).status_code
        == 409
    )


# --- social-config / social-links / settings gating -------------------------

def test_social_config_exposes_no_secrets(client, auth_headers):
    _set_telegram_config(client, auth_headers)
    _set_oauth_settings(client, auth_headers)
    resp = client.get("/api/auth/social-config")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["telegram_bot_username"] == BOT_USERNAME
    # v3.0.15: the public numeric bot id (token prefix) is exposed
    # for Telegram.Login.auth; the token itself never is.
    assert body["telegram_bot_id"] == int(BOT_TOKEN.split(":")[0])
    assert body["google_client_id"] == "google-client-id-123"
    assert body["github_client_id"] == "github-client-id-456"
    assert "client_secret" not in resp.text
    assert "google-secret-xyz" not in resp.text
    assert "github-secret-xyz" not in resp.text
    assert BOT_TOKEN not in resp.text
    assert "bot_token" not in resp.text


def test_social_config_missing_values_are_null(client):
    resp = client.get("/api/auth/social-config")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "telegram_bot_username": None,
        "telegram_bot_id": None,
        "google_client_id": None,
        "github_client_id": None,
    }


def test_social_config_telegram_bot_id_from_token(client, auth_headers):
    # v3.0.15: telegram_bot_id is the numeric prefix of the bot token.
    _set_telegram_config(client, auth_headers, token="987654321:AAFakeTokenForTestsOnly")
    resp = client.get("/api/auth/social-config")
    assert resp.status_code == 200, resp.text
    assert resp.json()["telegram_bot_id"] == 987654321
    # A token without a numeric prefix exposes no bot id.
    _set_telegram_config(client, auth_headers, token="not-a-bot-token")
    resp = client.get("/api/auth/social-config")
    assert resp.status_code == 200, resp.text
    assert resp.json()["telegram_bot_id"] is None


def test_branding_is_public_and_returns_defaults(client):
    # v3.0.17: GET /auth/branding needs NO auth (the login page reads
    # it before login); unset values fall back to the defaults. The
    # per-theme logos default to EMPTY (unset) so the resolver falls
    # back to the shared logo_url — seeding them to "./logo.svg"
    # would make the shared logo unreachable.
    resp = client.get("/api/auth/branding")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "site_name": "License Manager Pro",
        # v3.0.20: per-language names default to the user's own names
        # (fa «لایسنس منیجر پرو», en «LicenseManagerPro»).
        "site_name_fa": "لایسنس منیجر پرو",
        "site_name_en": "LicenseManagerPro",
        "logo_url": "./logo.svg",
        "logo_url_light": "",
        "logo_url_dark": "",
        # Meta description (Next.js migration, 2026-12-13): the branding
        # response carries the admin-set <meta name="description"> value.
        "site_meta_description": "License Manager Pro - manage API keys, licenses, users and system settings",
    }


def test_branding_returns_configured_values(client, auth_headers):
    # v3.0.17: values saved through the settings API show up here —
    # including the per-theme logos (PUT proves the new keys are
    # editable through the API, not system-managed).
    for key, value in (
        ("site_name", "Acme Panel"),
        ("logo_url", "data:image/png;base64,AAAA"),
        ("logo_url_light", "data:image/png;base64,BBBB"),
        ("logo_url_dark", "data:image/png;base64,CCCC"),
    ):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text
    resp = client.get("/api/auth/branding")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "site_name": "Acme Panel",
        # v3.0.20: a custom legacy name is the fallback for both
        # languages until the per-language names are set explicitly.
        "site_name_fa": "Acme Panel",
        "site_name_en": "Acme Panel",
        "logo_url": "data:image/png;base64,AAAA",
        "logo_url_light": "data:image/png;base64,BBBB",
        "logo_url_dark": "data:image/png;base64,CCCC",
        # site_meta_description unset here, so it falls back to the default.
        "site_meta_description": "License Manager Pro - manage API keys, licenses, users and system settings",
    }


def test_social_links_reflects_linked_state(client, auth_headers, monkeypatch):
    _set_telegram_config(client, auth_headers)
    _set_oauth_settings(client, auth_headers)
    monkeypatch.setattr(
        "services.social_auth.create_google_client", lambda: _google_client()
    )
    monkeypatch.setattr(
        "services.social_auth.create_github_client", lambda: _github_client()
    )
    links = client.get("/api/auth/social-links", headers=auth_headers).json()
    assert links == {
        "telegram_linked": False,
        "google_linked": False,
        "github_linked": False,
    }
    assert (
        client.post(
            "/api/auth/telegram/link",
            json={**_telegram_payload(999), "current_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/google/link",
            json={"code": "c", "redirect_uri": "https://example.com/cb",
                  "current_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/github/link",
            json={"code": "c", "redirect_uri": "https://example.com/cb",
                  "current_password": "adminpass123"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    links = client.get("/api/auth/social-links", headers=auth_headers).json()
    assert links == {
        "telegram_linked": True,
        "google_linked": True,
        "github_linked": True,
    }


def test_oauth_settings_main_admin_only_and_validated(client, auth_headers):
    """The OAuth keys are main-admin-only like twofa_channel; admin
    can set them, over-long values are rejected."""
    manager_headers = _make_manager_headers(client, auth_headers)
    for key in (
        "google_client_id",
        "google_client_secret",
        "github_client_id",
        "github_client_secret",
    ):
        resp = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": "abc"},
            headers=manager_headers,
        )
        assert resp.status_code == 403, resp.text
    assert (
        client.put(
            "/api/settings/google_client_id",
            json={"key": "google_client_id", "value": "gid-1"},
            headers=auth_headers,
        ).status_code
        == 200
    )
    assert (
        client.put(
            "/api/settings/google_client_id",
            json={"key": "google_client_id", "value": "x" * 201},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.put(
            "/api/settings/github_client_secret",
            json={"key": "github_client_secret", "value": "x" * 501},
            headers=auth_headers,
        ).status_code
        == 400
    )
    assert (
        client.get("/api/settings/google_client_id", headers=auth_headers).json()["value"]
        == "gid-1"
    )


def test_oauth_secret_configured_flags(client, auth_headers):
    """v3.0.16: GET /api/settings exposes only boolean *_configured
    flags for the OAuth secrets — never the raw values. The single-key
    GET 404s, like captcha_config."""
    resp = client.get("/api/settings", headers=auth_headers)
    assert resp.status_code == 200
    data = resp.json()
    assert data["google_client_secret_configured"] is False
    assert data["github_client_secret_configured"] is False
    assert "google_client_secret" not in data
    assert "github_client_secret" not in data

    _set_oauth_settings(client, auth_headers)
    resp = client.get("/api/settings", headers=auth_headers)
    assert resp.status_code == 200
    data = resp.json()
    assert data["google_client_secret_configured"] is True
    assert data["github_client_secret_configured"] is True
    # The client IDs are still returned; the secrets never are.
    assert data["google_client_id"] == "google-client-id-123"
    assert data["github_client_id"] == "github-client-id-456"
    assert "google-secret-xyz" not in resp.text
    assert "github-secret-xyz" not in resp.text
    assert "google_client_secret" not in data
    assert "github_client_secret" not in data

    # Single-key reads 404, like captcha_config.
    assert (
        client.get("/api/settings/google_client_secret", headers=auth_headers).status_code
        == 404
    )
    assert (
        client.get("/api/settings/github_client_secret", headers=auth_headers).status_code
        == 404
    )
