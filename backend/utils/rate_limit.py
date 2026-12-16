"""In-memory sliding-window rate limiter (no new dependencies).

One deque of request timestamps per (endpoint, client IP) key, 60-second
window. Limits are read from ``config`` at request time so tests can
monkeypatch them. The store is resettable from tests via
:func:`reset_rate_limits`.
"""
import time
from collections import deque
from datetime import datetime, timezone

from fastapi import HTTPException, Request

import config

WINDOW_SECONDS = 60.0

# Failed-login tracking (brute-force protection): per (lowercased) email,
# 5 failures inside 15 minutes lock the account for 15 minutes. The
# lockout applies to unknown emails too, so it reveals nothing about
# whether an account exists.
LOGIN_LOCKOUT_WINDOW_SECONDS = 900.0
LOGIN_LOCKOUT_MAX_FAILURES = 5

_hits: dict[str, deque[float]] = {}
_failed_logins: dict[str, deque[float]] = {}

# IP bans (v3.0.16 brute-force protection): failed auth attempts are
# counted per client IP as well as per account. When an IP reaches the
# admin-configured threshold (settings bruteforce_max_attempts, default
# 5) inside the ban-duration window, the IP is banned for
# bruteforce_ban_minutes (default 15) and every auth endpoint answers
# 429 for it. The ban store maps IP -> ban expiry (epoch seconds).
_failed_by_ip: dict[str, deque[float]] = {}
_banned_ips: dict[str, float] = {}


def reset_rate_limits() -> None:
    """Clear all recorded hits (used by tests to isolate cases)."""
    _hits.clear()
    _failed_logins.clear()
    _failed_by_ip.clear()
    _banned_ips.clear()


def is_login_locked(
    email: str,
    max_failures: int = LOGIN_LOCKOUT_MAX_FAILURES,
    window_seconds: float = LOGIN_LOCKOUT_WINDOW_SECONDS,
) -> bool:
    """True when this email has too many recent failed logins."""
    key = (email or "").strip().lower()
    failures = _failed_logins.get(key)
    if not failures:
        return False
    now = time.monotonic()
    while failures and failures[0] <= now - window_seconds:
        failures.popleft()
    return len(failures) >= max(1, max_failures)


def record_failed_login(email: str) -> None:
    """Record one failed login attempt for the lockout tracker."""
    key = (email or "").strip().lower()
    _failed_logins.setdefault(key, deque()).append(time.monotonic())


def client_ip(request: Request | None) -> str:
    """Best-effort client IP for brute-force tracking."""
    if request is None or request.client is None:
        return "unknown"
    return request.client.host or "unknown"


def is_ip_banned(ip: str) -> bool:
    """True while the IP's ban is still in force (expired bans are
    dropped lazily)."""
    until = _banned_ips.get(ip)
    if until is None:
        return False
    if time.time() >= until:
        del _banned_ips[ip]
        return False
    return True


def ban_ip(ip: str, ban_minutes: float) -> None:
    """Ban an IP for `ban_minutes` minutes from now."""
    _banned_ips[ip] = time.time() + max(1, ban_minutes) * 60.0


def unban_ip(ip: str) -> bool:
    """Lift an IP ban. Returns True when a ban existed."""
    return _banned_ips.pop(ip, None) is not None


def lift_ban(ip: str) -> bool:
    """Lift an IP ban AND clear the failed-attempt counters that fed
    it (the IP's own failures and the per-account lockouts). Without
    this the manual unban could never release the admin's own IP: one
    more typo would re-ban instantly (the IP deque still holds the
    threshold failures) and the locked account would stay locked for
    the full ban duration. The unban is an explicit admin action and
    is audit-logged. Returns True when a ban existed."""
    existed = _banned_ips.pop(ip, None) is not None
    _failed_by_ip.pop(ip, None)
    _failed_logins.clear()
    return existed


def list_banned_ips() -> list[dict]:
    """Currently banned IPs, with wall-clock expiry for the admin UI."""
    now = time.time()
    out = []
    for ip, until in list(_banned_ips.items()):
        if until <= now:
            del _banned_ips[ip]
            continue
        out.append(
            {
                "ip": ip,
                "banned_until": datetime.fromtimestamp(until, timezone.utc).isoformat(),
                "seconds_remaining": int(until - now),
            }
        )
    return sorted(out, key=lambda b: b["banned_until"])


def record_auth_failure(
    request: Request | None,
    identifier: str | None,
    max_attempts: int,
    ban_minutes: float,
) -> bool:
    """Record one failed auth attempt for the caller's IP and (when
    known) for the targeted account. Returns True when this failure
    tripped the IP ban — the caller audit-logs the ban. The per-IP
    window is the ban duration; the per-account lockout keeps its own
    tracker (see record_failed_login)."""
    ip = client_ip(request)
    now = time.monotonic()
    window = max(1, ban_minutes) * 60.0
    failures = _failed_by_ip.setdefault(ip, deque())
    while failures and failures[0] <= now - window:
        failures.popleft()
    failures.append(now)
    if identifier:
        record_failed_login(identifier)
    if len(failures) >= max(1, max_attempts):
        ban_ip(ip, ban_minutes)
        return True
    return False


# Alias: both names are used in the codebase/tests.
clear_rate_limits = reset_rate_limits


def _key(request: Request, name: str) -> str:
    ip = request.client.host if request.client else "unknown"
    return f"{name}:{ip}"


def _check(key: str, limit: int) -> None:
    now = time.monotonic()
    window = _hits.setdefault(key, deque())
    while window and window[0] <= now - WINDOW_SECONDS:
        window.popleft()
    if len(window) >= limit:
        raise HTTPException(
            status_code=429,
            detail="Too many requests, please try again later",
        )
    window.append(now)


def rate_limit_auth(request: Request) -> None:
    """FastAPI dependency: limit auth attempts (login/register)."""
    _check(_key(request, "auth"), config.RATE_LIMIT_AUTH_PER_MINUTE)


def rate_limit_validate(request: Request) -> None:
    """FastAPI dependency: limit license/key validation calls."""
    _check(_key(request, "validate"), config.RATE_LIMIT_VALIDATE_PER_MINUTE)


def rate_limit_public(request: Request) -> None:
    """FastAPI dependency: limit the public landing endpoints
    (GET /api/public/products) — same 60/min per-IP ceiling as
    license validation, but its own bucket so landing traffic can
    never starve /api/licenses/validate."""
    _check(_key(request, "public"), config.RATE_LIMIT_PUBLIC_PER_MINUTE)


def rate_limit_captcha(request: Request) -> None:
    """FastAPI dependency: limit unauthenticated challenge minting
    (v3.0.6, security L3) — without it an attacker could grow the
    in-memory challenge store without bound."""
    _check(_key(request, "captcha"), config.RATE_LIMIT_CAPTCHA_PER_MINUTE)


def rate_limit_2fa(request: Request) -> None:
    """FastAPI dependency: stricter limit for the 2FA code exchange
    (5/min per IP) — TOTP codes must not be brute-forceable."""
    _check(_key(request, "2fa"), config.RATE_LIMIT_2FA_PER_MINUTE)


def rate_limit_waf_challenge(request: Request) -> None:
    """FastAPI dependency: WAF challenge page minting (30/min per IP)
    — bounds stage-token creation by unauthenticated visitors."""
    _check(_key(request, "waf_challenge"), 30)


def rate_limit_waf_challenge_verify(request: Request) -> None:
    """FastAPI dependency: WAF challenge verification attempts
    (15/min per IP) — captcha answers must not be brute-forceable."""
    _check(_key(request, "waf_challenge_verify"), 15)


def rate_limit_magazine_public(request: Request) -> None:
    """FastAPI dependency: public magazine reads (120/min per IP) —
    its own bucket so magazine traffic never starves the landing."""
    _check(_key(request, "magazine_public"), 120)


def rate_limit_magazine_engage(request: Request) -> None:
    """FastAPI dependency: guest engagement writes — comments,
    reactions, ratings, bookmarks, views (30/min per IP)."""
    _check(_key(request, "magazine_engage"), 30)


def rate_limit_magazine_comment(request: Request) -> None:
    """FastAPI dependency: comment submission (5/min per IP) — the
    strictest magazine bucket; moderation is the second wall."""
    _check(_key(request, "magazine_comment"), 5)
