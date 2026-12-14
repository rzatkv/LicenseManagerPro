"""Password-reset tokens (v3.0.16).

A forgot-password request mints a single-use token (60-minute TTL)
and emails a reset link; the token is consumed by POST
/auth/reset-password. Tokens live in memory (same pattern as the
2FA delivery codes in twofa_delivery.py) — a server restart drops
pending tokens, which is safe: the user simply requests a new link.
The token itself is never logged and never reveals whether an email
exists: forgot-password always answers 200.

Audit fix F5: two throttles, both per user id (never per email
string, so nothing leaks about unknown emails):
- a 60-second cooldown between requests (the endpoint answers 429
  inside it);
- a still-valid pending token is REUSED instead of replaced, so a
  new request never kills the victim's earlier reset link.
"""

import secrets
import threading
import time

_TOKEN_TTL_SECONDS = 3600
# Audit fix F5: minimum seconds between two forgot-password requests
# for the same user.
_REQUEST_COOLDOWN_SECONDS = 60

_lock = threading.Lock()
_store: dict[str, dict] = {}  # token -> {"user_id": int, "expires_at": float}
_last_request: dict = {}  # user_id or "email:..." key -> epoch of last request


def record_request(key) -> None:
    """Record a forgot-password request time for the cooldown
    (login audit 2026-12-14: keyed by email string for ALL
    requests, known or unknown, so the 429 cannot enumerate)."""
    with _lock:
        _last_request[key] = time.time()


def cooldown_remaining(user_id) -> int:
    """Whole seconds left on the per-user forgot-password cooldown
    (0 when a new request may go ahead), rounded up so a countdown
    never shows 0 while the wait is still in force."""
    import math

    with _lock:
        last = _last_request.get(user_id)
    if last is None:
        return 0
    remaining = _REQUEST_COOLDOWN_SECONDS - (time.time() - last)
    return math.ceil(remaining) if remaining > 0 else 0


def create_token(user_id: int) -> str:
    """Mint a token for a user — or reuse the still-valid pending
    one (audit fix F5: a new request must not invalidate the link
    the user may already be holding). An expired pending token is
    dropped and replaced. Records the request time for the
    cooldown; callers must check cooldown_remaining() first."""
    now = time.time()
    with _lock:
        for old_token, entry in list(_store.items()):
            if entry["user_id"] == user_id:
                if now <= entry["expires_at"]:
                    _last_request[user_id] = now
                    return old_token
                del _store[old_token]
        token = secrets.token_urlsafe(32)
        _store[token] = {"user_id": user_id, "expires_at": now + _TOKEN_TTL_SECONDS}
        _last_request[user_id] = now
    return token


def consume_token(token: str) -> int | None:
    """Validate + consume a token (single-use). Returns the user id,
    or None when the token is unknown, expired or already used."""
    with _lock:
        entry = _store.pop((token or "").strip(), None)
    if entry is None:
        return None
    if time.time() > entry["expires_at"]:
        return None
    return entry["user_id"]


def pending_token_for(user_id: int) -> str | None:
    """Test helper: the currently pending token for a user (None when
    there is none). Not an API — tests import this directly."""
    with _lock:
        for token, entry in _store.items():
            if entry["user_id"] == user_id:
                return token
    return None


def reset_store() -> None:
    """Clear all pending tokens (tests)."""
    with _lock:
        _store.clear()
        _last_request.clear()
