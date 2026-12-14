"""TOTP two-factor authentication (v2.3).

Setup: an authenticated user requests a secret; the response carries the
base32 secret, the otpauth:// URL and a QR-code data URL (PNG). The
secret is stored on the user row but 2FA stays OFF until the user proves
possession by submitting a correct code. Disabling needs the password
plus a current code. Backup codes are one-time, bcrypt-hashed, shown
once at enable time (audit fix D#9: was unsalted SHA-256; a stored
legacy SHA-256 hash still verifies exactly once, then is consumed).

Login with 2FA: POST /api/auth/login verifies the password, then returns
{requires_2fa: true, temp_token} instead of a JWT. The temp token is a
short-lived (5 min) JWT with purpose "2fa" and must be exchanged at
POST /api/auth/verify-2fa with a TOTP code (or a backup code) for a
real access token.
"""

import base64
import hashlib
import io
import secrets
from datetime import timedelta

import pyotp
import qrcode
from fastapi import HTTPException
from sqlalchemy.orm import Session

from database import utcnow
from models import User
from utils.auth import (
    create_access_token,
    pwd_context,
    normalize_code_digits,
    verify_access_token,
    verify_password,
)

TEMP_TOKEN_PURPOSE = "2fa"
TEMP_TOKEN_MINUTES = 5
BACKUP_CODE_COUNT = 8


def _new_secret() -> str:
    return pyotp.random_base32()


def _qr_data_url(otpauth_url: str) -> str:
    img = qrcode.make(otpauth_url)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _hash_backup_code(code: str) -> str:
    """bcrypt hash of a backup code (audit fix D#9: unsalted SHA-256
    let a stolen database be brute-forced offline — backup codes
    are short and low-entropy, so they need a slow hash)."""
    return pwd_context.hash(code)


def _legacy_sha256_hash(code: str) -> str:
    """Pre-D#9 hash, kept ONLY to verify stored legacy codes."""
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _backup_code_matches(code: str, stored: str) -> bool:
    """True when `code` matches a stored backup-code hash — bcrypt
    for new codes, legacy SHA-256 hex for pre-D#9 codes. A stored
    value in neither format never matches."""
    if not isinstance(stored, str) or not stored:
        return False
    if stored.startswith("$2"):
        try:
            return bool(pwd_context.verify(code, stored))
        except (ValueError, TypeError):
            return False
    if len(stored) == 64 and all(c in "0123456789abcdef" for c in stored.lower()):
        import hmac as hmac_module

        return hmac_module.compare_digest(_legacy_sha256_hash(code), stored.lower())
    return False


def _new_backup_codes() -> tuple[list[str], list[str]]:
    """(plain codes to show once, hashes to store)."""
    plain = [
        "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(8))
        for _ in range(BACKUP_CODE_COUNT)
    ]
    return plain, [_hash_backup_code(c) for c in plain]


def setup_totp(user: User, db: Session, issuer: str = "LicenseManagerPro") -> dict:
    """Start 2FA setup: fresh secret + QR. 2FA stays disabled until verified."""

    secret = _new_secret()
    user.totp_secret = secret
    user.totp_enabled = False
    db.commit()
    totp = pyotp.TOTP(secret)
    otpauth_url = totp.provisioning_uri(name=user.email, issuer_name=issuer)
    return {
        "secret": secret,
        "otpauth_url": otpauth_url,
        "qr_data_url": _qr_data_url(otpauth_url),
    }


def verify_and_enable(user: User, code: str, db: Session) -> list[str]:
    """Verify a code against the pending secret; on success enable 2FA
    and return fresh backup codes (plain, shown once)."""
    import json

    if not user.totp_secret:
        raise HTTPException(status_code=400, detail="2FA setup has not been started")
    if user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is already enabled")
    totp = pyotp.TOTP(user.totp_secret)
    if not totp.verify(normalize_code_digits(code), valid_window=1):
        raise HTTPException(status_code=400, detail="Invalid verification code")
    plain, hashed = _new_backup_codes()
    user.totp_enabled = True
    user.backup_codes = json.dumps(hashed)
    db.commit()
    return plain


def disable_totp(user: User, password: str, code: str, db: Session) -> None:
    """Disable 2FA: needs the account password plus a current TOTP code."""
    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled")
    if not verify_password(password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Invalid password")
    totp = pyotp.TOTP(user.totp_secret)
    if not totp.verify(normalize_code_digits(code), valid_window=1):
        raise HTTPException(status_code=400, detail="Invalid verification code")
    user.totp_enabled = False
    user.totp_secret = None
    user.backup_codes = "[]"
    db.commit()


def verify_totp_only(user: User, code: str, db: Session) -> bool:
    """Check a TOTP code ONLY — backup codes never match here. Used by
    POST /2fa/regenerate (v3.0.16): one stolen backup code must not be
    able to mint ten more. Same replay protection as verify_code
    (a code authenticates exactly once per window)."""
    code = normalize_code_digits(code)
    if not (user.totp_enabled and user.totp_secret):
        return False
    if (
        user.totp_last_code == code
        and user.totp_last_used_at is not None
        and (utcnow() - user.totp_last_used_at) < timedelta(seconds=90)
    ):
        return False
    if pyotp.TOTP(user.totp_secret).verify(code, valid_window=1):
        user.totp_last_code = code
        user.totp_last_used_at = utcnow()
        db.commit()
        return True
    return False


def verify_code(user: User, code: str, db: Session) -> bool:
    """Check a TOTP code (or a one-time backup code, which is consumed).
    Returns True on success, False otherwise.

    Replay protection: a TOTP code that was already accepted within its
    validity window is rejected — a code authenticates exactly once.
    pyotp's verify uses hmac.compare_digest internally (constant time).
    """
    import json

    code = normalize_code_digits(code).upper()
    if user.totp_enabled and user.totp_secret:
        # Reject a replay of the last accepted code inside its window
        # (TOTP steps are 30s; valid_window=1 admits ±1 step, so 90s
        # covers every step the previous acceptance could have used).
        if (
            user.totp_last_code == code
            and user.totp_last_used_at is not None
            and (utcnow() - user.totp_last_used_at) < timedelta(seconds=90)
        ):
            return False
        if pyotp.TOTP(user.totp_secret).verify(code, valid_window=1):
            user.totp_last_code = code
            user.totp_last_used_at = utcnow()
            db.commit()
            return True
    # Backup codes: try each stored hash (bcrypt for new codes,
    # legacy SHA-256 for pre-D#9 codes); consume the code on match
    # (single-use).
    try:
        hashed = json.loads(user.backup_codes or "[]")
    except (ValueError, TypeError):
        hashed = []
    matched = None
    for stored in hashed:
        if _backup_code_matches(code, stored):
            matched = stored
            break
    if matched is not None:
        hashed.remove(matched)
        user.backup_codes = json.dumps(hashed)
        db.commit()
        return True
    return False


def make_temp_token(user: User) -> str:
    """Short-lived token proving "password OK, 2FA pending". Carries
    the token_version (audit fix F3), so a password change between
    login and the 2FA step invalidates the pending login."""
    return create_access_token(
        {
            "sub": str(user.id),
            "purpose": TEMP_TOKEN_PURPOSE,
            "token_version": user.token_version or 0,
        },
        expires_delta=timedelta(minutes=TEMP_TOKEN_MINUTES),
    )


def user_from_temp_token(temp_token: str, db: Session) -> User:
    """Validate a temp token and return its user (401 on any problem)."""
    try:
        payload = verify_access_token(temp_token)
    except HTTPException as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired 2FA session") from exc
    if payload.get("purpose") != TEMP_TOKEN_PURPOSE:
        raise HTTPException(status_code=401, detail="Invalid 2FA session")
    user_id = payload.get("sub")
    if user_id is None:
        raise HTTPException(status_code=401, detail="Invalid 2FA session")
    try:
        # Audit fix F8: a non-numeric sub must be a 401, not a 500.
        user_id_int = int(user_id)
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid 2FA session") from None
    user = db.query(User).filter(User.id == user_id_int).first()
    if user is None or not user.is_active:
        raise HTTPException(status_code=401, detail="User not found or inactive")
    # Audit fix F3: a temp token minted before a password change /
    # role change / logout must not exchange for a JWT.
    if payload.get("token_version") != (user.token_version or 0):
        raise HTTPException(status_code=401, detail="Invalid 2FA session")
    return user


def backup_codes_remaining(user: User) -> int:
    import json

    try:
        return len(json.loads(user.backup_codes or "[]"))
    except (ValueError, TypeError):
        return 0
