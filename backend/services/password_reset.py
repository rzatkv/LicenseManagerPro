"""Password-reset tokens (v3.0.16).

A forgot-password request mints a single-use token (60-minute TTL)
and emails a reset link; the token is consumed by POST
/auth/reset-password. Tokens live in memory (same pattern as the
2FA delivery codes in twofa_delivery.py) — a server restart drops
pending tokens, which is safe: the user simply requests a new link.
The token itself is never logged and never reveals whether an email
exists: forgot-password always answers 200.
"""

import secrets
import threading
import time

_TOKEN_TTL_SECONDS = 3600

_lock = threading.Lock()
_store: dict[str, dict] = {}  # token -> {"user_id": int, "expires_at": float}


def create_token(user_id: int) -> str:
    """Mint a fresh token for a user (any older token for the same
    user is dropped — only the latest link works)."""
    token = secrets.token_urlsafe(32)
    with _lock:
        for old_token, entry in list(_store.items()):
            if entry["user_id"] == user_id:
                del _store[old_token]
        _store[token] = {"user_id": user_id, "expires_at": time.time() + _TOKEN_TTL_SECONDS}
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
