"""2FA codes delivered by email or SMS (v3.0).

Extends TOTP (the authenticator-app channel) with two more channels,
chosen by the `twofa_channel` setting (totp | email | sms, default
totp). Codes are 6 digits, single-use, expire after 5 minutes, and
allow at most 5 verification attempts; everything is server-side and
in-memory (per-process, like the HMAC replay cache and the custom
captcha challenge store).

- email: sent via services.mail (SMTP from Settings → Email) using the
  `twofa_code` email template.
- sms: sent via services.sms using the single active SMS provider.
  The user needs a phone number (User.phone, editable in Profile);
  without one the send fails with a clear error.
"""
import secrets
import threading
import time

from sqlalchemy.orm import Session

from models import User
from utils.auth import normalize_code_digits

# Public: how long a delivered 6-digit code stays valid, in seconds.
# The phone-login response exposes this as `expires_in` so the
# frontend can run its countdown from the same value the backend
# enforces (see send_code / verify_code). The login flow reads its
# TTL from the login_sms_code_ttl_seconds setting (default: this);
# the 2FA flows always use this constant.
CODE_TTL_SECONDS = 5 * 60
_CODE_TTL_SECONDS = CODE_TTL_SECONDS
# Public: the 2FA code length. The login flow reads its length from
# the login_sms_code_length setting (default: this); the 2FA flows
# always use this constant.
DEFAULT_CODE_LENGTH = 6
_MAX_ATTEMPTS = 5

_store: dict[int, dict] = {}
_lock = threading.Lock()

# Login-SMS resend state (OTP round): per CANONICAL phone number
# (services.social_auth.normalize_phone, 0-prefixed digits), the same
# in-memory per-process pattern as _store above — NOT the DB, so it
# behaves exactly like the pending codes (lost on restart, like a
# pending code; the per-phone rate limiter is the outer guard).
# {"last_sent_at": float epoch, "resend_count": int,
#  "blocked_until": float epoch | None,
#  "code_expires_at": float epoch | None — when the code from the
#  last send stops being valid; once it passes, the resend counter
#  resets to a fresh cycle (see login_resend_evaluate).}
_resend: dict[str, dict] = {}


def _log_2fa_send(db: Session, channel: str, ok: bool, to: str) -> None:
    """Per-channel log (v3.0): every 2FA code send is recorded as
    `twofa.<channel>_sent|failed` so the Logs page can filter the 2FA
    stream. The code itself is NEVER logged."""
    from services.audit import log_audit

    log_audit(
        db,
        "system",
        f"twofa.{channel}_{'sent' if ok else 'failed'}",
        "notification",
        None,
        {"event": "twofa_code", "channel": channel, "to": to},
    )


def _generate_code(length: int = DEFAULT_CODE_LENGTH) -> str:
    # v3.0.6 (security, L2): secrets, not random — random.Random is a
    # Mersenne Twister whose state is recoverable from observed outputs;
    # a 6-digit login code must be unpredictable.
    length = min(8, max(5, int(length)))
    return f"{secrets.randbelow(10 ** length):0{length}d}"


def _send_sms_code(db: Session, phone: str, code: str, purpose: str) -> tuple[bool, str | None]:
    """Dispatch one SMS code to `phone` under the `purpose` settings
    ("login" → login_sms_pattern / login_sms_text; anything else →
    the 2FA settings). Returns (ok, error). Shared by send_code and
    the phone-change flow (audit fix F1), so both send exactly the
    same kind of SMS."""
    from services import sms as sms_service
    from services.settings import get_setting_default

    # Login and 2FA use DIFFERENT SMS settings (see the send_code
    # docstring): the login flow reads login_sms_*; every 2FA
    # flow reads twofa_sms_*.
    if purpose == "login":
        pattern_key, var_key = "login_sms_pattern", "login_sms_pattern_var"
        free_text_default = "کد ورود شما: %code%"
        free_text_key = "login_sms_text"
    else:
        pattern_key, var_key = "twofa_sms_pattern", "twofa_sms_pattern_var"
        free_text_default = "Your verification code is: {code}"
        free_text_key = None

    # v3.0.14: when an IPPanel pattern code is configured AND
    # IPPanel is the active SMS provider, send the code as a
    # pattern SMS (the code goes under the configured variable
    # name, default "code"). A failed pattern attempt is an error
    # — it never silently falls back to free text.
    pattern = (get_setting_default(db, pattern_key, "") or "").strip()
    if pattern and sms_service.active_provider(db) == "ippanel":
        var_name = (
            get_setting_default(db, var_key, "code") or ""
        ).strip() or "code"
        ok = sms_service.send_pattern_sms(
            db, phone, pattern, {var_name: code}
        )
        _log_2fa_send(db, "sms", ok, phone)
        if not ok:
            return False, (
                "SMS pattern send failed (Settings → SMS / "
                "login SMS pattern)"
                if purpose == "login"
                else "SMS pattern send failed (Settings → SMS / 2FA pattern)"
            )
    else:
        if free_text_key is not None:
            template = (
                get_setting_default(db, free_text_key, free_text_default)
                or ""
            ).strip() or free_text_default
            text = template.replace("%code%", code)
        else:
            text = f"Your verification code is: {code}"
        ok = sms_service.send_sms(db, phone, text)
        _log_2fa_send(db, "sms", ok, phone)
        if not ok:
            return False, "SMS is not configured (Settings → SMS)"
    return True, None


def send_code(
    db: Session,
    user: User,
    channel: str,
    purpose: str = "2fa",
    code_length: int = DEFAULT_CODE_LENGTH,
    ttl_seconds: int | None = None,
) -> tuple[bool, str | None]:
    """Send a fresh 6-digit code to `user` via `channel` ("email" or
    "sms"). Returns (ok, error): error is a human-readable string when
    the send could not happen (no email/SMS configured, no phone).

    `purpose` selects which SMS settings apply: "2fa" (the default,
    the 2FA flows) uses twofa_sms_pattern / twofa_sms_pattern_var and
    the hardcoded English free text; "login" (the phone-login flow,
    POST /phone/request-code) uses login_sms_pattern /
    login_sms_pattern_var and the login_sms_text template (Persian
    default). The two flows never share a setting.

    `code_length` / `ttl_seconds` are the OTP-round login-SMS policy
    (login_sms_code_length / login_sms_code_ttl_seconds); the 2FA
    callers omit them and get the fixed 6 digits / CODE_TTL_SECONDS.
    Verification is an exact-match check, so it accepts whatever
    length was generated — no length assumption lives in verify."""
    if channel not in ("email", "sms"):
        return False, "Unknown 2FA channel"
    code = _generate_code(code_length)
    ttl = CODE_TTL_SECONDS if ttl_seconds is None else int(ttl_seconds)
    if channel == "email":
        from services import mail as mail_service
        from services.templates import render_template

        subject, body = render_template(
            db, "twofa_code", {"code": code, "user_email": user.email}
        )
        ok = mail_service.send_mail(db, user.email, subject, body)
        _log_2fa_send(db, "email", ok, user.email)
        if not ok:
            return False, "Email is not configured (Settings → Email)"
    else:
        if not (user.phone or "").strip():
            return False, "No phone number on this account (set it in Profile)"
        ok, error = _send_sms_code(db, user.phone, code, purpose)
        if not ok:
            return False, error
    with _lock:
        # One pending code per user: a resend OVERWRITES the previous
        # entry, so the old code is invalidated the moment a new one
        # is stored (verify_code pops the single entry).
        _store[user.id] = {
            "code": code,
            "expires_at": time.time() + ttl,
            "attempts": 0,
        }
    return True, None


def invalidate_code_for(user_id: int) -> None:
    """Drop any pending code for a user (used when a resend block
    starts, so no code stays verifiable during the block)."""
    with _lock:
        _store.pop(user_id, None)


def _ceil_seconds(value: float) -> int:
    """Remaining whole seconds, rounded UP so a countdown never
    shows 0 while the wait is still in force."""
    import math

    return max(1, math.ceil(value))


def login_resend_evaluate(
    phone: str,
    *,
    cooldown_seconds: int,
    max_resends: int,
    block_seconds: int,
    user_id: int,
) -> dict:
    """Decide whether a login-SMS send for canonical `phone` may go
    ahead. Exact state machine (OTP round):

    - now < blocked_until → {"action": "blocked"} (countdown =
      remaining block seconds). Code expiry during a block does NOT
      unblock early.
    - blocked_until passed → the state is cleared, fresh cycle.
    - now > code_expires_at → the current code has expired, so the
      resend counter resets: the state is cleared, fresh cycle
      (full resend allowance, no cooldown). This is checked AFTER
      the block checks, so an expired code never lifts an active
      block, and it works even if the pending code entry was
      already consumed by a verify attempt — the expiry lives in
      the resend state itself, recorded at send time.
    - now - last_sent_at < cooldown → {"action": "cooldown"}
      (countdown = remaining cooldown seconds).
    - resend_count >= max_resends → this is the (N+1)-th resend:
      blocked_until is set, any pending code is INVALIDATED, and
      {"action": "blocked"} is returned — nothing is sent.
    - otherwise → {"action": "send"}; the caller sends, then records
      the send with login_resend_record_sent().

    The caller checks this BEFORE sending, so no SMS goes out on a
    cooldown/blocked outcome. Note the evaluate → send → record gap:
    two concurrent requests could both evaluate "send" (same race
    the _store already had); the per-phone 10/min rate limiter
    bounds it, and the second send still replaces the first code."""
    now = time.time()
    with _lock:
        state = _resend.get(phone)
        if state is None:
            return {"action": "send", "retry_after_seconds": None,
                    "resend_count": 0}
        blocked_until = state.get("blocked_until")
        if blocked_until is not None:
            if now < blocked_until:
                return {
                    "action": "blocked",
                    "retry_after_seconds": _ceil_seconds(blocked_until - now),
                    "resend_count": state.get("resend_count", 0),
                }
            # Block expired: clear the state, fresh cycle.
            del _resend[phone]
            return {"action": "send", "retry_after_seconds": None,
                    "resend_count": 0}
        code_expires_at = state.get("code_expires_at")
        if code_expires_at is not None and now > code_expires_at:
            # Code expired: reset the counter, fresh cycle (full
            # resend allowance, no cooldown to wait out).
            del _resend[phone]
            return {"action": "send", "retry_after_seconds": None,
                    "resend_count": 0}
        last_sent_at = state.get("last_sent_at")
        if last_sent_at is not None and now - last_sent_at < cooldown_seconds:
            return {
                "action": "cooldown",
                "retry_after_seconds": _ceil_seconds(
                    cooldown_seconds - (now - last_sent_at)
                ),
                "resend_count": state.get("resend_count", 0),
            }
        if state.get("resend_count", 0) >= max_resends:
            # (N+1)-th resend: start the block and kill the pending
            # code, so NO code is verifiable during the block.
            state["blocked_until"] = now + block_seconds
            _store.pop(user_id, None)
            return {
                "action": "blocked",
                "retry_after_seconds": block_seconds,
                "resend_count": state.get("resend_count", 0),
            }
        return {"action": "send", "retry_after_seconds": None,
                "resend_count": state.get("resend_count", 0)}


def login_resend_record_sent(phone: str, ttl_seconds: int | None = None) -> int:
    """Record a successful login-SMS send for canonical `phone`:
    updates last_sent_at; a fresh cycle (no prior send) leaves
    resend_count at 0, a resend increments it. Returns the new
    resend_count (resends_remaining = max_resends - this).

    `ttl_seconds` is the code TTL the send used (the router passes
    the login_sms_code_ttl_seconds policy); it is stored as
    code_expires_at so login_resend_evaluate can reset the counter
    once the code expires — even if the pending code entry itself
    was already consumed by a verify attempt. Defaults to
    CODE_TTL_SECONDS when omitted."""
    now = time.time()
    ttl = CODE_TTL_SECONDS if ttl_seconds is None else int(ttl_seconds)
    with _lock:
        state = _resend.get(phone)
        if state is None:
            _resend[phone] = {
                "last_sent_at": now,
                "resend_count": 0,
                "blocked_until": None,
                "code_expires_at": now + ttl,
            }
            return 0
        state["last_sent_at"] = now
        state["resend_count"] = state.get("resend_count", 0) + 1
        state["code_expires_at"] = now + ttl
        return state["resend_count"]


def clear_login_resend_state(phone: str) -> None:
    """Clear the resend/block state for canonical `phone` — called
    after a successful verification, so the next login starts a
    fresh cycle."""
    with _lock:
        _resend.pop(phone, None)


def login_resend_state_for(phone: str) -> dict | None:
    """Test helper: the current resend state for a phone (None when
    there is none). Not an API — tests import this directly."""
    with _lock:
        state = _resend.get(phone)
        return dict(state) if state is not None else None


def verify_code(db: Session, user: User, code: str) -> bool:
    """Check a delivered code: single-use (consumed whatever the
    outcome), 5-minute TTL, max 5 attempts. Returns False on any
    failure — expired, unknown, reused, or too many attempts."""
    with _lock:
        entry = _store.pop(user.id, None)
    if entry is None:
        return False
    if time.time() > entry["expires_at"]:
        return False
    if entry["attempts"] >= _MAX_ATTEMPTS:
        return False
    entry["attempts"] += 1
    if normalize_code_digits(code) != entry["code"]:
        # Wrong code: put the entry back (attempts count) unless the
        # limit is now reached.
        if entry["attempts"] < _MAX_ATTEMPTS:
            with _lock:
                _store[user.id] = entry
        return False
    return True


def pending_code_for(user_id: int) -> str | None:
    """Test helper: the currently pending code for a user (None when
    there is none). Not an API — tests import this directly."""
    with _lock:
        entry = _store.get(user_id)
    if entry is None or time.time() > entry["expires_at"]:
        return None
    return entry["code"]


# --- Phone-change verification codes (audit fix F1) ----------------------
# A phone change must be proven by a fresh SMS code sent to the NEW
# number — never by a JWT alone. These codes live in their own store,
# keyed by (user_id, canonical new phone), so they can never collide
# with (or invalidate) a pending login/2FA code for the same user.
# Same mechanics as the login codes: single-use, TTL, max 5 attempts,
# 60s resend cooldown, sent with the login-SMS settings.
_PHONE_CHANGE_MAX_ATTEMPTS = 5
_PHONE_CHANGE_COOLDOWN_SECONDS = 60
_phone_change: dict[tuple[int, str], dict] = {}


def phone_change_cooldown_remaining(user_id: int, phone: str) -> int:
    """Whole seconds left before another phone-change code may be
    sent to this (user, phone) pair (0 when a send may go ahead)."""
    import math

    with _lock:
        entry = _phone_change.get((user_id, phone))
    if entry is None:
        return 0
    remaining = _PHONE_CHANGE_COOLDOWN_SECONDS - (
        time.time() - entry["last_sent_at"]
    )
    return math.ceil(remaining) if remaining > 0 else 0


def send_phone_change_code(
    db: Session,
    user: User,
    new_phone: str,
    code_length: int = DEFAULT_CODE_LENGTH,
    ttl_seconds: int | None = None,
) -> tuple[bool, str | None]:
    """Send a fresh verification code to a NEW phone number, for a
    phone change. Returns (ok, error)."""
    code = _generate_code(code_length)
    ttl = CODE_TTL_SECONDS if ttl_seconds is None else int(ttl_seconds)
    ok, error = _send_sms_code(db, new_phone, code, "login")
    if not ok:
        return False, error
    with _lock:
        _phone_change[(user.id, new_phone)] = {
            "code": code,
            "expires_at": time.time() + ttl,
            "attempts": 0,
            "last_sent_at": time.time(),
        }
    return True, None


def verify_phone_change_code(user_id: int, phone: str, code: str) -> bool:
    """Check a phone-change code: single-use (consumed whatever the
    outcome), TTL, max 5 attempts. Returns False on any failure —
    expired, unknown, reused, or too many attempts."""
    with _lock:
        entry = _phone_change.pop((user_id, phone), None)
    if entry is None:
        return False
    if time.time() > entry["expires_at"]:
        return False
    if entry["attempts"] >= _PHONE_CHANGE_MAX_ATTEMPTS:
        return False
    entry["attempts"] += 1
    if normalize_code_digits(code) != entry["code"]:
        # Wrong code: put the entry back (attempts count) unless the
        # limit is now reached.
        if entry["attempts"] < _PHONE_CHANGE_MAX_ATTEMPTS:
            with _lock:
                _phone_change[(user_id, phone)] = entry
        return False
    return True


def pending_phone_change_code_for(user_id: int, phone: str) -> str | None:
    """Test helper: the currently pending phone-change code for a
    (user, phone) pair (None when there is none). Not an API —
    tests import this directly."""
    with _lock:
        entry = _phone_change.get((user_id, phone))
    if entry is None or time.time() > entry["expires_at"]:
        return None
    return entry["code"]


def reset_phone_change_store() -> None:
    """Clear all pending phone-change codes (tests)."""
    with _lock:
        _phone_change.clear()
