"""Social login helpers (v3.0.14): Telegram Login Widget, Google OAuth
and GitHub OAuth code exchange, plus phone-number normalization for
phone login.

No live calls are made in tests — ``create_google_client`` and
``create_github_client`` are the monkeypatch points (as
``create_telegram_client`` is in services.telegram). Login matches by
provider ID ONLY — no email fallback anywhere (explicit linking only);
the primary verified GitHub email is fetched but never used for
matching.
"""
import hashlib
import hmac
import re
import time

import httpx
from sqlalchemy.orm import Session

from models import User

# Telegram Login Widget data older than this is rejected.
TELEGRAM_AUTH_MAX_AGE_SECONDS = 24 * 60 * 60


# --- Telegram ---------------------------------------------------------------

def verify_telegram_auth(data: dict, bot_token: str) -> dict:
    """Verify Telegram Login Widget data (https://core.telegram.org/
    widgets/login#checking-authorization).

    Builds the data-check-string from all received fields except
    "hash", sorted by key, as "key=value" lines joined by "\\n";
    the key is SHA256(bot_token) and the check is HMAC-SHA256,
    compared in constant time against the "hash" field. Rejects
    auth_date older than 24h. Raises ValueError with a clear message
    on any failure. Returns the verified fields (without "hash").
    """
    if not bot_token:
        raise ValueError("Telegram login is not configured")
    fields = dict(data or {})
    received_hash = fields.pop("hash", None)
    if not received_hash:
        raise ValueError("Missing Telegram auth hash")
    auth_date = fields.get("auth_date")
    if auth_date is None:
        raise ValueError("Missing Telegram auth date")
    try:
        auth_date = int(auth_date)
    except (TypeError, ValueError):
        raise ValueError("Invalid Telegram auth date") from None
    if time.time() - auth_date > TELEGRAM_AUTH_MAX_AGE_SECONDS:
        raise ValueError("Telegram auth data is too old")
    check_string = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    secret_key = hashlib.sha256(bot_token.encode("utf-8")).digest()
    expected = hmac.new(
        secret_key, check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected, str(received_hash).lower()):
        raise ValueError("Invalid Telegram auth hash")
    return fields


# --- OAuth code exchange ----------------------------------------------------

def create_google_client() -> httpx.Client:
    """Factory for the Google OAuth HTTP client (monkeypatch point)."""
    return httpx.Client(trust_env=False, timeout=10)


def create_github_client() -> httpx.Client:
    """Factory for the GitHub OAuth HTTP client (monkeypatch point)."""
    return httpx.Client(trust_env=False, timeout=10)


def _provider_error(provider: str, resp: httpx.Response) -> str:
    """A clear error from a non-200 provider response, using the
    provider's own message when it supplies one."""
    detail = ""
    try:
        body = resp.json()
        if isinstance(body, dict):
            detail = (
                body.get("error_description")
                or body.get("error")
                or body.get("message")
                or ""
            )
            if isinstance(detail, dict):
                detail = detail.get("message", "") or ""
    except Exception:  # noqa: BLE001 - a non-JSON error body is fine
        detail = ""
    if detail:
        return f"{provider} login failed: {detail}"
    return f"{provider} login failed (HTTP {resp.status_code})"


def exchange_google_code(
    code: str, client_id: str, client_secret: str, redirect_uri: str
) -> dict:
    """Exchange a Google authorization code for the userinfo dict
    (with the "sub" claim). Transport failure raises ValueError
    saying Google is unreachable from this server; a non-200
    response raises ValueError with the provider's message."""
    client = create_google_client()
    try:
        token_resp = client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
            },
        )
    except httpx.HTTPError as exc:
        raise ValueError(
            "Google is unreachable from this server"
        ) from exc
    if token_resp.status_code != 200:
        raise ValueError(_provider_error("Google", token_resp))
    access_token = (token_resp.json() or {}).get("access_token")
    if not access_token:
        raise ValueError("Google did not return an access token")
    try:
        info_resp = client.get(
            "https://openidconnect.googleapis.com/v1/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
    except httpx.HTTPError as exc:
        raise ValueError(
            "Google is unreachable from this server"
        ) from exc
    if info_resp.status_code != 200:
        raise ValueError(_provider_error("Google", info_resp))
    info = info_resp.json() or {}
    if not info.get("sub"):
        raise ValueError("Google did not return a user id")
    return info


def exchange_github_code(
    code: str, client_id: str, client_secret: str, redirect_uri: str
) -> tuple[dict, str | None]:
    """Exchange a GitHub authorization code for (user dict, primary
    verified email | None). The email is fetched but NEVER used for
    matching — login matches by GitHub user id only. Transport
    failure raises ValueError saying GitHub is unreachable from this
    server; a non-200 response raises ValueError with the provider's
    message."""
    client = create_github_client()
    try:
        token_resp = client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "code": code,
                "redirect_uri": redirect_uri,
            },
        )
    except httpx.HTTPError as exc:
        raise ValueError(
            "GitHub is unreachable from this server"
        ) from exc
    if token_resp.status_code != 200:
        raise ValueError(_provider_error("GitHub", token_resp))
    access_token = (token_resp.json() or {}).get("access_token")
    if not access_token:
        raise ValueError("GitHub did not return an access token")
    headers = {"Authorization": f"Bearer {access_token}"}
    try:
        user_resp = client.get("https://api.github.com/user", headers=headers)
    except httpx.HTTPError as exc:
        raise ValueError(
            "GitHub is unreachable from this server"
        ) from exc
    if user_resp.status_code != 200:
        raise ValueError(_provider_error("GitHub", user_resp))
    user = user_resp.json() or {}
    if user.get("id") is None:
        raise ValueError("GitHub did not return a user id")
    email: str | None = None
    try:
        emails_resp = client.get(
            "https://api.github.com/user/emails", headers=headers
        )
    except httpx.HTTPError:
        emails_resp = None
    if emails_resp is not None and emails_resp.status_code == 200:
        emails = emails_resp.json() or []
        for entry in emails:
            if entry.get("primary") and entry.get("verified"):
                email = entry.get("email")
                break
    return user, email


# --- Phone normalization ----------------------------------------------------

# Persian (۰-۹) and Arabic-Indic (٠-٩) digits → ASCII 0-9, so the
# same number typed in any script normalizes to one form.
_DIGIT_TRANSLATION = str.maketrans(
    "۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "0123456789" * 2
)


def normalize_phone(phone: str) -> str:
    """Normalize an Iranian mobile number to the 0-prefixed digits
    (the ONE canonical form, e.g. "09121234567"). Every spelling of
    the same number maps here, so the canonical form is the key for
    the user lookup AND for the login-SMS resend/cooldown/block
    counting — the limit cannot be dodged by retyping the number
    differently.

    Handled: spaces/dashes/parens/dots stripped; Persian and
    Arabic-Indic digits translated to ASCII; a leading +98, 98 (12
    digits total), 0098 or 00+98 becomes 0. Returns the digits."""
    value = (phone or "").translate(_DIGIT_TRANSLATION)
    value = re.sub(r"[\s\-\(\)\.]", "", value)
    if value.startswith("00"):
        # International dial-out prefix: 0098... / 00 98... — drop
        # the 00, then the 98 handling below applies.
        value = value[2:]
    if value.startswith("+98"):
        value = "0" + value[3:]
    elif value.startswith("98") and len(value) == 12:
        value = "0" + value[2:]
    return re.sub(r"\D", "", value)


def find_user_by_phone(db: Session, normalized: str) -> list[User]:
    """All users whose stored phone normalizes to `normalized`."""
    if not normalized:
        return []
    matches = []
    for user in db.query(User).filter(User.phone.isnot(None)).all():
        if user.phone and normalize_phone(user.phone) == normalized:
            matches.append(user)
    return matches
