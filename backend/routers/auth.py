"""Authentication routes: login, first-admin bootstrap registration."""

from fastapi import APIRouter, Depends, HTTPException, Request, Security
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

import config
from database import get_db, utcnow
from models import User
from schemas import (
    ChangePasswordRequest,
    ForgotPasswordRequest,
    LinkedResponse,
    LoginRequest,
    PhoneChangeRequestCodeRequest,
    PhoneCodeResponse,
    PhoneRequestCodeRequest,
    PhoneVerifyRequest,
    RegisterRequest,
    ResetPasswordRequest,
    SocialCodeRequest,
    SocialConfigResponse,
    BrandingResponse,
    SocialLinksResponse,
    TelegramLoginRequest,
    TokenResponse,
    TwoFABackupCodesResponse,
    TwoFADisableRequest,
    TwoFALoginRequest,
    TwoFAResendLoginRequest,
    TwoFAResendResponse,
    TwoFASetupResponse,
    TwoFAStatusResponse,
    TwoFAVerifyRequest,
    UserCreateRequest,
    UserResponse,
)
from services import twofa as twofa_service
from services import users as user_service
from services import captcha as captcha_service
from services.audit import log_audit
from services.settings import bruteforce_limits, login_sms_code_settings
from utils.auth import (
    DUMMY_PASSWORD_HASH,
    access_token_for,
    get_current_user,
    hash_password,
    normalize_email,
    verify_access_token,
    verify_password,
)
from utils.rate_limit import (
    _check,
    client_ip,
    is_ip_banned,
    is_login_locked,
    rate_limit_2fa,
    rate_limit_auth,
    record_auth_failure,
)

router = APIRouter()
optional_security = HTTPBearer(auto_error=False)


def _record_failed_auth(request, db, identifier, max_attempts, ban_minutes):
    """Record one failed auth attempt (IP + account, v3.0.16); when
    this failure trips the IP ban, audit-log the ban. Returns True
    when the IP was just banned."""
    banned = record_auth_failure(request, identifier, max_attempts, ban_minutes)
    if banned:
        ip = client_ip(request)
        log_audit(
            db, identifier or "unknown", "user.ip_banned", "ip", ip, {"ip": ip}
        )
    return banned


def _optional_user(
    credentials: HTTPAuthorizationCredentials | None = Security(optional_security),
    db: Session = Depends(get_db),
) -> User | None:
    """The authenticated user when a Bearer token is present, else None.

    v3.0.6 (security, H1): a short-lived 2FA temp token (purpose="2fa")
    is NOT an access token — it must never authenticate here, or the
    second factor is defeated (a temp token from /login used to pass
    register()'s admin check and create an admin user with no 2FA).
    Same rule as get_current_user, plus the is_active check it has.
    A temp/inactive token behaves like no token: register() answers
    401 "Not authenticated".
    """
    if credentials is None:
        return None
    payload = verify_access_token(credentials.credentials)
    if payload.get("purpose") is not None:
        return None
    user_id = payload.get("sub")
    if user_id is None:
        return None
    try:
        # Audit fix F8: a non-numeric sub must behave like no token,
        # not raise a 500.
        user_id_int = int(user_id)
    except (TypeError, ValueError):
        return None
    user = db.query(User).filter(User.id == user_id_int).first()
    if user is None or not user.is_active:
        return None
    # Audit fix F3: a token minted before a password change/reset,
    # role change or logout is revoked.
    if payload.get("token_version") != (user.token_version or 0):
        return None
    return user



def _effective_twofa_channel(db: Session, user: User) -> str:
    """The channel that can actually verify THIS user (login audit
    2026-12-14): enrollment wins over the global setting. A user with
    a TOTP secret always verifies via the authenticator; a user
    enrolled via email/SMS (no secret) keeps receiving delivered
    codes even if the admin later switches the global channel to
    totp (email fallback — every account has an email). Switching
    the global channel therefore never strands an enrolled user."""
    from services.settings import get_setting_default

    channel = get_setting_default(db, "twofa_channel", "totp")
    if channel in ("email", "sms"):
        return channel
    if user.totp_secret or not user.totp_enabled:
        return "totp"
    # Enrolled via email/SMS, admin switched global to totp: keep
    # delivering codes (email) instead of stranding the user.
    return "email"

@router.post("/login", response_model=TokenResponse)
def login(
    request: LoginRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Authenticate with email + password and return a JWT access token.

    No user enumeration: an unknown email, a wrong password and an
    inactive account all produce the same 401 message, and the password
    is always verified against a hash (a dummy one for unknown users)
    so the timing does not reveal whether the account exists. Five
    failures in 15 minutes lock the email for 15 minutes (429) —
    including for unknown emails, so the lockout reveals nothing either.
    Failures are audit-logged (admins can see them; the client cannot).
    v3.0.16: the 5/15 limits are the admin-configurable brute-force
    settings (bruteforce_max_attempts / bruteforce_ban_minutes), and
    failures are also counted per IP — reaching the threshold bans
    the IP for the ban duration (429 on every auth endpoint).
    """
    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(
            status_code=429, detail="Too many failed login attempts, try again later"
        )
    # Audit fix F7: the email is normalized before every lookup, so
    # "Admin@x" and "admin@x" are the same account at login, lockout
    # and audit time alike.
    email = normalize_email(request.email)
    if is_login_locked(email, max_attempts, ban_minutes * 60.0):
        raise HTTPException(
            status_code=429, detail="Too many failed login attempts, try again later"
        )
    # v3.0 CAPTCHA (when enabled in Settings → Security): verified
    # server-side before the password is even checked. A failed captcha
    # counts as a failed login, so it feeds the same lockout above.
    captcha_ok, captcha_error = captcha_service.verify_login_captcha(db, request)
    if not captcha_ok:
        _record_failed_auth(http_request, db, email, max_attempts, ban_minutes)
        log_audit(db, email, "user.login_failed", "user", None,
                  {"reason": "captcha_failed"})
        raise HTTPException(status_code=400, detail=captcha_error or "Captcha verification failed")
    user = db.query(User).filter(User.email == email).first()
    # Always run the bcrypt verify (dummy hash for unknown users) so the
    # response time does not reveal whether the email exists.
    password_ok = verify_password(
        request.password,
        user.hashed_password if user is not None else DUMMY_PASSWORD_HASH,
    )
    if user is None or not password_ok:
        _record_failed_auth(http_request, db, email, max_attempts, ban_minutes)
        log_audit(db, email, "user.login_failed", "user", None,
                  {"reason": "invalid_credentials"})
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if not user.is_active:
        _record_failed_auth(http_request, db, email, max_attempts, ban_minutes)
        log_audit(db, email, "user.login_failed", "user", user.id,
                  {"reason": "inactive"})
        raise HTTPException(status_code=401, detail="Invalid email or password")
    # v2.3: TOTP users do not get a JWT yet — password OK, second factor
    # pending. The temp token is exchanged at POST /auth/verify-2fa.
    # v3.0: the `twofa_channel` setting decides how the code reaches the
    # user — totp (authenticator app, as before), email or sms (a
    # 6-digit code is sent and verified server-side).
    if user.totp_enabled:
        from services import twofa as twofa_service
        from services import twofa_delivery as twofa_delivery_service
        from services.settings import get_setting_default

        channel = _effective_twofa_channel(db, user)
        if channel in ("email", "sms"):
            ok, error = twofa_delivery_service.send_code(db, user, channel)
            if not ok:
                raise HTTPException(
                    status_code=400,
                    detail=error or "Could not send the verification code",
                )
        return {
            "access_token": "",
            "token_type": "bearer",
            "requires_2fa": True,
            "temp_token": twofa_service.make_temp_token(user),
            "twofa_channel": channel,
        }
    user.last_login_at = utcnow()
    db.commit()
    log_audit(db, user.email, "user.login", "user", user.id)
    token = access_token_for(user, db)
    return {"access_token": token, "token_type": "bearer"}


@router.post("/register", response_model=UserResponse, status_code=201)
def register(
    request: RegisterRequest,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(_optional_user),
    _rate_limited=Depends(rate_limit_auth),
):
    """Create a user.

    Openly allowed ONLY when no users exist yet (first-admin bootstrap, the
    new user is always created as an admin). Afterwards an admin JWT is
    required.
    """
    user_count = db.query(User).count()
    if user_count == 0:
        user = user_service.create_user(
            UserCreateRequest(email=normalize_email(request.email), password=request.password, role="admin"),
            db,
        )
        log_audit(db, user.email, "user.create", "user", user.id, {"email": user.email, "role": "admin"})
        return user
    if current_user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin privileges required")
    user = user_service.create_user(
        UserCreateRequest(
            email=normalize_email(request.email), password=request.password, role=request.role
        ),
        db,
    )
    log_audit(
        db,
        current_user.email,
        "user.create",
        "user",
        user.id,
        {"email": user.email, "role": user.role},
    )
    return user


# --- Password change / reset (v3.0.16) --------------------------------------


def _reset_link(http_request: Request, db: Session, token: str) -> str:
    """Reset URL for the emailed link (login audit 2026-12-14): the
    Next.js route is /admin/reset-password?token=... — the old hash route
    (/#/reset-password) landed on the login page. Only the
    admin-configured panel domain is trusted for the host; the
    request Origin is attacker-controlled and must never decide
    where a victim's reset token is sent."""
    from services.settings import get_setting_default

    domain = (get_setting_default(db, "panel_domain", "") or "").strip()
    if domain:
        return f"https://{domain}/admin/reset-password?token={token}"
    return f"/admin/reset-password?token={token}"


@router.post("/change-password")
def change_password(
    body: ChangePasswordRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Change the logged-in user's password. The current password must
    match; the new one follows the registration policy (8+ chars, at
    most 72 bytes). A wrong current password counts as a failed auth
    attempt (IP + account brute-force tracking)."""
    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(
            status_code=429, detail="Too many failed attempts, try again later"
        )
    if not verify_password(body.current_password, current_user.hashed_password):
        _record_failed_auth(
            http_request, db, current_user.email, max_attempts, ban_minutes
        )
        log_audit(
            db, current_user.email, "user.password_change_failed", "user", current_user.id
        )
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    if body.new_password == body.current_password:
        raise HTTPException(
            status_code=400,
            detail="The new password must be different from the current password",
        )
    current_user.hashed_password = hash_password(body.new_password)
    # Audit fix F3: a password change revokes every token minted
    # before it — including the caller's own, which the frontend
    # replaces by logging in again.
    current_user.token_version = (current_user.token_version or 0) + 1
    db.commit()
    log_audit(db, current_user.email, "user.password_changed", "user", current_user.id)
    return {"message": "Password changed successfully"}


@router.post("/forgot-password")
def forgot_password(
    body: ForgotPasswordRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Request a password-reset link. Always answers 200 — it never
    reveals whether the email exists. When the account exists and is
    active, a single-use token (60 min) is emailed with the reset
    link; a banned IP gets 429 instead. Audit fix F5: at most one
    request per user per 60 seconds (429 inside the cooldown), and a
    still-valid pending token is reused, so a new request never
    kills the victim's earlier reset link."""
    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(
            status_code=429, detail="Too many failed attempts, try again later"
        )
    from services import password_reset as password_reset_service

    # Login audit 2026-12-14: the cooldown is keyed by the email
    # STRING and applied to every request, known or unknown — the
    # old per-user-only check made the second request 429 only for
    # existing accounts, enumerating them.
    email_key = f"email:{normalize_email(body.email)}"
    remaining = password_reset_service.cooldown_remaining(email_key)
    if remaining > 0:
        raise HTTPException(
            status_code=429,
            detail="A reset link was already requested recently — please wait before requesting another",
            headers={"Retry-After": str(remaining)},
        )
    password_reset_service.record_request(email_key)
    user = db.query(User).filter(User.email == normalize_email(body.email)).first()
    if user is not None and user.is_active:
        from services import mail as mail_service

        token = password_reset_service.create_token(user.id)
        link = _reset_link(http_request, db, token)
        mail_service.send_mail(
            db,
            user.email,
            "Reset your LicenseManagerPro password",
            "Someone requested a password reset for your LicenseManagerPro account.\n\n"
            f"Reset your password here (valid for 60 minutes, single use):\n{link}\n\n"
            "If you did not request this, ignore this email.",
        )
        log_audit(
            db, user.email, "user.password_reset_requested", "user", user.id
        )
    return {"message": "If an account exists for this email, a reset link has been sent"}


@router.post("/reset-password")
def reset_password(
    body: ResetPasswordRequest,
    http_request: Request,
    db: Session = Depends(get_db),
):
    """Reset with a single-use token from the emailed link. An
    unknown/expired/used token is a failed attempt (IP tracking); the
    token never reveals which account it was for. After a reset, 2FA
    still applies at login exactly as before (the login flow checks
    totp_enabled)."""
    from services import password_reset as password_reset_service

    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(
            status_code=429, detail="Too many failed attempts, try again later"
        )
    user_id = password_reset_service.consume_token(body.token)
    if user_id is None:
        _record_failed_auth(http_request, db, None, max_attempts, ban_minutes)
        raise HTTPException(status_code=400, detail="Invalid or expired reset link")
    user = db.query(User).filter(User.id == user_id).first()
    if user is None or not user.is_active:
        raise HTTPException(status_code=400, detail="Invalid or expired reset link")
    user.hashed_password = hash_password(body.new_password)
    # Audit fix F3: a password reset revokes every token minted
    # before it.
    user.token_version = (user.token_version or 0) + 1
    db.commit()
    log_audit(db, user.email, "user.password_reset", "user", user.id)
    return {"message": "Password reset successfully"}


@router.post("/logout")
def logout(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Log out: bump the user's token_version, which revokes the
    calling token (and every other token the user holds — a logout
    is a full session revocation, not a single-token blocklist).
    The frontend drops its stored token and returns to the login
    page."""
    current_user.token_version = (current_user.token_version or 0) + 1
    db.commit()
    log_audit(db, current_user.email, "user.logout", "user", current_user.id)
    return {"message": "Logged out successfully"}


# --- Two-factor authentication (v2.3) ---------------------------------------


@router.post("/verify-2fa", response_model=TokenResponse)
def verify_2fa_login(
    request: TwoFALoginRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Second step of a 2FA login: exchange a temp token + code for a JWT
    access token. The code is a TOTP code (or a one-time backup code)
    when the channel is totp, or the delivered 6-digit code when the
    channel is email/sms (v3.0)."""
    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts, please try again later",
        )
    user = twofa_service.user_from_temp_token(request.temp_token, db)
    # v3.0.6 (security, M6): the TOTP path had no per-account attempt
    # cap — only the 5/min per-IP rate limit. A distributed attacker
    # could guess unlimited codes against one account (6 digits, 3
    # live codes). Failed 2FA attempts now feed the same 5-in-15-min
    # per-account lockout as failed logins, and a locked account gets
    # 429 here too (a fresh login is required after the lockout).
    if is_login_locked(user.email, max_attempts, ban_minutes * 60.0):
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts, please try again later",
        )
    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled for this user")
    from services.settings import get_setting_default

    channel = _effective_twofa_channel(db, user)
    if channel in ("email", "sms"):
        from services import twofa_delivery as twofa_delivery_service

        code_ok = twofa_delivery_service.verify_code(db, user, request.code)
        if not code_ok:
            # A one-time backup code also unlocks a login on the
            # email/sms channels (v3.0.14).
            code_ok = twofa_service.verify_code(user, request.code, db)
    else:
        code_ok = twofa_service.verify_code(user, request.code, db)
    if not code_ok:
        _record_failed_auth(http_request, db, user.email, max_attempts, ban_minutes)
        log_audit(db, user.email, "user.login_2fa_failed", "user", user.id)
        raise HTTPException(status_code=401, detail="Invalid verification code")
    user.last_login_at = utcnow()
    db.commit()
    log_audit(db, user.email, "user.login", "user", user.id, {"via": "2fa"})
    token = access_token_for(user, db)
    return {"access_token": token, "token_type": "bearer"}


@router.get("/2fa/status", response_model=TwoFAStatusResponse)
def twofa_status(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Whether the current user has 2FA enabled (and backup codes left)."""
    from services.settings import get_setting_default

    return {
        "enabled": current_user.totp_enabled,
        "backup_codes_remaining": twofa_service.backup_codes_remaining(current_user),
        "channel": _effective_twofa_channel(db, current_user),
    }


@router.post("/2fa/setup", response_model=TwoFASetupResponse)
def twofa_setup(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Start 2FA setup. totp: a fresh secret + QR code (2FA stays OFF
    until POST /2fa/verify confirms a code). email/sms (v3.0.14): a
    6-digit code is sent to the user's email/phone instead — no TOTP
    secret is created — and the masked destination is returned."""
    if current_user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is already enabled")
    from services.settings import get_setting_default

    channel = get_setting_default(db, "twofa_channel", "totp")
    if channel in ("email", "sms"):
        from services import twofa_delivery as twofa_delivery_service

        ok, error = twofa_delivery_service.send_code(db, current_user, channel)
        if not ok:
            raise HTTPException(
                status_code=400,
                detail=error or "Could not send the verification code",
            )
        destination = (
            _mask_email(current_user.email)
            if channel == "email"
            else _mask_phone(current_user.phone or "")
        )
        return {
            "channel": channel,
            "code_sent": True,
            "destination": destination,
        }
    result = twofa_service.setup_totp(current_user, db)
    result["channel"] = "totp"
    return result


def _mask_email(email: str) -> str:
    """Mask an email for display: first char + "***" + domain."""
    local, _, domain = (email or "").partition("@")
    if not domain:
        return "***"
    return (local[:1] + "***@" + domain) if local else "***@" + domain


def _mask_phone(phone: str) -> str:
    """Mask a phone for display: first 2 + "***" + last 2."""
    value = (phone or "").strip()
    if len(value) <= 4:
        return "***"
    return value[:2] + "***" + value[-2:]


@router.post("/2fa/verify", response_model=TwoFABackupCodesResponse)
def twofa_verify(
    request: TwoFAVerifyRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Confirm the code to enable 2FA. Returns the one-time backup
    codes — shown once, never stored in plain text. totp: the code
    comes from the authenticator app; email/sms (v3.0.14): the
    delivered 6-digit code (no TOTP secret is stored)."""
    from services.settings import get_setting_default

    channel = get_setting_default(db, "twofa_channel", "totp")
    if channel in ("email", "sms"):
        if current_user.totp_enabled:
            raise HTTPException(status_code=400, detail="2FA is already enabled")
        from services import twofa_delivery as twofa_delivery_service

        if not twofa_delivery_service.verify_code(db, current_user, request.code):
            raise HTTPException(status_code=400, detail="Invalid verification code")
        plain, hashed = twofa_service._new_backup_codes()
        current_user.totp_enabled = True
        current_user.totp_secret = None
        import json

        current_user.backup_codes = json.dumps(hashed)
        db.commit()
        log_audit(db, current_user.email, "user.2fa_enable", "user", current_user.id)
        return {"backup_codes": plain}
    codes = twofa_service.verify_and_enable(current_user, request.code, db)
    log_audit(db, current_user.email, "user.2fa_enable", "user", current_user.id)
    return {"backup_codes": codes}


@router.post("/2fa/disable", response_model=TwoFABackupCodesResponse)
def twofa_disable(
    request: TwoFADisableRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Disable 2FA (needs the account password + a code). The code is
    a TOTP code or a backup code for totp users; for email/sms users
    (v3.0.14) it is the delivered 6-digit code or a backup code."""
    if not current_user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled")
    if not verify_password(request.password, current_user.hashed_password):
        raise HTTPException(status_code=401, detail="Invalid password")
    if current_user.totp_secret:
        code_ok = twofa_service.verify_code(current_user, request.code, db)
    else:
        from services import twofa_delivery as twofa_delivery_service

        code_ok = twofa_delivery_service.verify_code(db, current_user, request.code)
        if not code_ok:
            # Backup-code fallback: with no TOTP secret only backup
            # codes can match here.
            code_ok = twofa_service.verify_code(current_user, request.code, db)
    if not code_ok:
        raise HTTPException(status_code=400, detail="Invalid verification code")
    current_user.totp_enabled = False
    current_user.totp_secret = None
    current_user.backup_codes = "[]"
    db.commit()
    log_audit(db, current_user.email, "user.2fa_disable", "user", current_user.id)
    return {"backup_codes": []}


@router.post("/2fa/regenerate", response_model=TwoFABackupCodesResponse)
def twofa_regenerate(
    request: TwoFAVerifyRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Regenerate backup codes (v3.0.16): invalidates every existing
    code and returns a fresh set, shown once. Confirmation is a
    current TOTP code (or the delivered code for email/sms users) —
    never a backup code, since one stolen code must not mint ten
    more. Mirrors /2fa/disable's channel branching, minus its
    backup-code fallback."""
    import json

    if not current_user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled")
    if current_user.totp_secret:
        code_ok = twofa_service.verify_totp_only(current_user, request.code, db)
    else:
        from services import twofa_delivery as twofa_delivery_service

        code_ok = twofa_delivery_service.verify_code(db, current_user, request.code)
    if not code_ok:
        raise HTTPException(status_code=400, detail="Invalid verification code")
    plain, hashed = twofa_service._new_backup_codes()
    current_user.backup_codes = json.dumps(hashed)
    db.commit()
    log_audit(
        db, current_user.email, "user.2fa_backup_codes_regenerated", "user", current_user.id
    )
    return {"backup_codes": plain}


@router.post("/2fa/resend", response_model=TwoFAResendResponse)
def twofa_resend(
    http_request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Resend the setup code (v3.0.14): a fresh 6-digit code via the
    current email/sms channel. totp has nothing to resend — the code
    lives in the authenticator app."""
    # Audit fix F4: a banned IP gets nothing here either.
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(status_code=403, detail="This IP address is banned")
    from services.settings import get_setting_default

    channel = get_setting_default(db, "twofa_channel", "totp")
    if channel == "totp":
        raise HTTPException(
            status_code=400,
            detail="There is no code to resend for the authenticator app — use your authenticator app",
        )
    from services import twofa_delivery as twofa_delivery_service

    ok, error = twofa_delivery_service.send_code(db, current_user, channel)
    if not ok:
        raise HTTPException(
            status_code=400, detail=error or "Could not send the verification code"
        )
    return {"sent": True}


@router.post("/2fa/resend-login", response_model=TwoFAResendResponse)
def twofa_resend_login(
    request: TwoFAResendLoginRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Resend the login code (v3.0.14): same as /2fa/resend, but
    authenticated by the short-lived temp token from /login instead
    of a JWT (the user has no access token yet at this point)."""
    # Audit fix F4: a banned IP gets nothing here either.
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(status_code=403, detail="This IP address is banned")
    user = twofa_service.user_from_temp_token(request.temp_token, db)
    channel = _effective_twofa_channel(db, user)
    if channel == "totp":
        raise HTTPException(
            status_code=400,
            detail="There is no code to resend for the authenticator app — use your authenticator app",
        )
    from services import twofa_delivery as twofa_delivery_service

    ok, error = twofa_delivery_service.send_code(db, user, channel)
    if not ok:
        raise HTTPException(
            status_code=400, detail=error or "Could not send the verification code"
        )
    return {"sent": True}


# --- Social login + phone login (v3.0.14) -----------------------------------
# Login matches by provider ID ONLY — no email fallback anywhere
# (explicit linking only). The GitHub primary verified email is
# fetched but never used for matching.


def _issue_jwt(db: Session, user: User, via: str) -> dict:
    """A normal JWT for a user who just proved themselves via a
    social provider or an SMS code (no password, no extra 2FA step
    after the possession proof)."""
    user.last_login_at = utcnow()
    db.commit()
    log_audit(db, user.email, "user.login", "user", user.id, {"via": via})
    token = access_token_for(user, db)
    return {"access_token": token, "token_type": "bearer"}


def _issue_jwt_or_2fa(db: Session, user: User, via: str) -> dict:
    """Issue a JWT after a social/SMS login — or, when the user has
    TOTP enabled (audit fix F1/F2), return the 2FA step-up instead:
    no access token, a short-lived temp token, exactly like the
    password-login flow (exchanged at POST /auth/verify-2fa). Users
    WITHOUT TOTP are unaffected: they get their JWT immediately,
    as before."""
    if not user.totp_enabled:
        return _issue_jwt(db, user, via)
    from services import twofa as twofa_service
    from services import twofa_delivery as twofa_delivery_service
    from services.settings import get_setting_default

    channel = _effective_twofa_channel(db, user)
    if channel in ("email", "sms"):
        ok, error = twofa_delivery_service.send_code(db, user, channel)
        if not ok:
            raise HTTPException(
                status_code=400,
                detail=error or "Could not send the verification code",
            )
    return {
        "access_token": "",
        "token_type": "bearer",
        "requires_2fa": True,
        "temp_token": twofa_service.make_temp_token(user),
        "twofa_channel": channel,
    }


def _require_link_password(request, current_user: User) -> None:
    """Step-up for linking a social identity (audit fix F2): the
    current password must be supplied — a stolen JWT alone must
    never attach a permanent passwordless login to the account.
    Missing password is 403; a wrong one is 401."""
    password = getattr(request, "current_password", None)
    if not password:
        raise HTTPException(
            status_code=403,
            detail="Current password is required to link an account",
        )
    if not verify_password(password, current_user.hashed_password):
        raise HTTPException(status_code=401, detail="Current password is incorrect")


def _require_active(user: User) -> None:
    if not user.is_active:
        raise HTTPException(status_code=401, detail="Account is disabled")


def _check_link_conflict(
    db: Session, column, value: str, current_user_id: int, provider: str
) -> None:
    """409 when this provider account is already linked to a
    DIFFERENT user (re-linking to the same user is a no-op)."""
    other = (
        db.query(User)
        .filter(column == value, User.id != current_user_id)
        .first()
    )
    if other is not None:
        raise HTTPException(
            status_code=409,
            detail=f"This {provider} account is already linked to another user",
        )


@router.get("/social-config", response_model=SocialConfigResponse)
def social_config(db: Session = Depends(get_db)):
    """Public social-login config (no auth): client IDs, the bot
    username and the bot's numeric id ONLY — never secrets or
    tokens; missing values are null. The bot id is the public
    numeric prefix of the bot token (v3.0.15: the frontend's
    Telegram button calls Telegram.Login.auth, which needs the
    numeric id, not the username)."""
    from services import telegram as telegram_service
    from services.settings import get_setting_default

    telegram_config = telegram_service.get_telegram_config(db)
    bot_token = telegram_config.get("bot_token") or ""
    bot_id = None
    if ":" in bot_token:
        prefix = bot_token.split(":", 1)[0]
        if prefix.isdigit():
            bot_id = int(prefix)
    return {
        "telegram_bot_username": telegram_config.get("bot_username") or None,
        "telegram_bot_id": bot_id,
        "google_client_id": get_setting_default(db, "google_client_id", "") or None,
        "github_client_id": get_setting_default(db, "github_client_id", "") or None,
    }


@router.get("/branding", response_model=BrandingResponse)
def branding(db: Session = Depends(get_db)):
    """Public branding (no auth): site_name + logo URLs ONLY. One
    shared source for the login page and the sidebar (v3.0.17): GET
    /settings needs auth, so the login page could never show a custom
    name/logo in real mode, and the tab title/favicon never followed
    them anywhere. The frontend also listens for the branding-changed
    event, so a Settings save applies immediately without a reload.
    Per-language display names (v3.0.20): site_name_fa shows only
    when the UI language is Persian, site_name_en in every other
    language — the fa name is the user's own «لایسنس منیجر پرو», the
    en name «LicenseManagerPro». An install that set a custom legacy
    site_name but never set the per-language names keeps showing that
    custom name in both languages; a fresh install shows the defaults."""
    from services.settings import get_setting_default, DEFAULT_META_DESCRIPTION

    legacy = get_setting_default(db, "site_name", "License Manager Pro")
    # A custom legacy name (anything but the factory default) is the
    # pre-v3.0.20 custom name: keep showing it until the admin sets
    # the per-language names explicitly.
    custom_legacy = legacy if legacy != "License Manager Pro" else ""
    return {
        "site_name": legacy,
        "site_name_fa": get_setting_default(db, "site_name_fa", custom_legacy or "لایسنس منیجر پرو") or custom_legacy or "لایسنس منیجر پرو",
        "site_name_en": get_setting_default(db, "site_name_en", custom_legacy or "LicenseManagerPro") or custom_legacy or "LicenseManagerPro",
        "logo_url": get_setting_default(db, "logo_url", "./logo.svg"),
        "logo_url_light": get_setting_default(db, "logo_url_light", ""),
        "logo_url_dark": get_setting_default(db, "logo_url_dark", ""),
        # Meta description (Next.js migration, 2026-12-13): empty in
        # storage reads back as the factory default, like the names.
        "site_meta_description": get_setting_default(db, "site_meta_description", DEFAULT_META_DESCRIPTION) or DEFAULT_META_DESCRIPTION,
    }



@router.get("/manifest.webmanifest")
def branding_manifest(db: Session = Depends(get_db)):
    """Dynamic PWA manifest (2026-12-14): the installed app's name
    and icon follow the CONFIGURED branding, not the factory
    defaults baked into the static manifest.json. Public (browsers
    fetch the manifest without credentials) and branding-only —
    the same fields /auth/branding already exposes. no-cache so a
    Settings rename is picked up on the next install/update check
    instead of serving a stale name."""
    from services.settings import get_setting_default, DEFAULT_META_DESCRIPTION

    def custom(key, default):
        value = (get_setting_default(db, key, "") or "").strip()
        return value if value and value != default else ""

    name = (
        custom("site_name", "License Manager Pro")
        or custom("site_name_fa", "لایسنس منیجر پرو")
        or custom("site_name_en", "LicenseManagerPro")
        or "License Manager Pro"
    )
    icons = []
    logo = ""
    for key in ("logo_url_light", "logo_url", "logo_url_dark"):
        logo = (get_setting_default(db, key, "") or "").strip()
        if logo and logo != "./logo.svg":
            break
        logo = ""
    if logo.startswith("/api/settings/logo/file/"):
        ext = logo.rsplit(".", 1)[-1].lower()
        types = {"png": "image/png", "jpg": "image/jpeg",
                 "webp": "image/webp", "svg": "image/svg+xml"}
        if ext in types:
            # Uploaded raster logos are downscaled to 192px; SVG
            # scales to any size. Chrome installability still wants
            # a 512 PNG, so the factory icons stay as fallback below.
            icons.append({
                "src": logo,
                "type": types[ext],
                "sizes": "any" if ext == "svg" else "192x192",
                "purpose": "any",
            })
    elif logo.startswith(("http://", "https://")):
        icons.append({"src": logo, "sizes": "any", "purpose": "any"})
    icons += [
        {"src": "/icons/icon-192.png", "type": "image/png",
         "sizes": "192x192", "purpose": "any maskable"},
        {"src": "/icons/icon-512.png", "type": "image/png",
         "sizes": "512x512", "purpose": "any maskable"},
    ]
    body = {
        "name": name,
        "short_name": name,
        "description": get_setting_default(
            db, "site_meta_description", DEFAULT_META_DESCRIPTION
        ) or DEFAULT_META_DESCRIPTION,
        "start_url": "/admin",
        "scope": "/admin/",
        "display": "standalone",
        "orientation": "portrait-primary",
        "background_color": "#ffffff",
        "theme_color": "#111827",
        "icons": icons,
    }
    return JSONResponse(
        body,
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/social-links", response_model=SocialLinksResponse)
def social_links(current_user: User = Depends(get_current_user)):
    """Which providers are linked to the current user."""
    return {
        "telegram_linked": bool(current_user.telegram_id),
        "google_linked": bool(current_user.google_id),
        "github_linked": bool(current_user.github_id),
    }


def _verify_telegram_payload(request: TelegramLoginRequest, db: Session) -> dict:
    """Verify a Telegram Login Widget payload against the configured
    bot token. 400 when Telegram login is not configured, 401 when
    the data fails verification."""
    from services import social_auth
    from services import telegram as telegram_service

    token = telegram_service.get_telegram_config(db).get("bot_token") or ""
    if not token:
        raise HTTPException(
            status_code=400, detail="Telegram login is not configured"
        )
    try:
        # exclude_none: the widget only sends fields that are present;
        # a null optional field must not enter the data-check-string.
        # Audit fix F2: current_password (the link step-up) is NOT
        # part of Telegram's signed payload — it must never enter
        # the hash computation, or every link attempt fails the hash.
        return social_auth.verify_telegram_auth(
            request.model_dump(exclude_none=True, exclude={"current_password"}),
            token,
        )
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc


@router.post("/telegram", response_model=TokenResponse)
def telegram_login(
    request: TelegramLoginRequest,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Log in with a verified Telegram Login Widget payload. Finds
    the user by telegram_id; 404 when no account is linked."""
    fields = _verify_telegram_payload(request, db)
    user = (
        db.query(User)
        .filter(User.telegram_id == str(fields["id"]))
        .first()
    )
    if user is None:
        raise HTTPException(
            status_code=404,
            detail="No account is linked to this Telegram account",
        )
    _require_active(user)
    return _issue_jwt_or_2fa(db, user, "telegram")


@router.post("/telegram/link", response_model=LinkedResponse)
def telegram_link(
    request: TelegramLoginRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Link the current user to a verified Telegram account. 409 when
    that Telegram account is already linked to a different user.
    Audit fix F2: the current password is required (step-up) — a
    stolen JWT alone must not attach a permanent login."""
    _require_link_password(request, current_user)
    fields = _verify_telegram_payload(request, db)
    telegram_id = str(fields["id"])
    _check_link_conflict(db, User.telegram_id, telegram_id, current_user.id, "Telegram")
    current_user.telegram_id = telegram_id
    db.commit()
    return {"linked": True}


@router.post("/telegram/unlink", response_model=LinkedResponse)
def telegram_unlink(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unlink Telegram from the current user."""
    current_user.telegram_id = None
    db.commit()
    return {"linked": False}


def _oauth_credentials(db: Session, provider: str) -> tuple[str, str]:
    """(client_id, client_secret) for a provider, or 400 when the
    provider is not configured."""
    from services.settings import get_setting_default

    prefix = provider.lower()
    client_id = get_setting_default(db, f"{prefix}_client_id", "") or ""
    client_secret = get_setting_default(db, f"{prefix}_client_secret", "") or ""
    if not client_id or not client_secret:
        raise HTTPException(
            status_code=400, detail=f"{provider} login is not configured"
        )
    return client_id, client_secret


@router.post("/google", response_model=TokenResponse)
def google_login(
    request: SocialCodeRequest,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Log in with a Google authorization code. Finds the user by the
    google_id ("sub" claim); 404 when no account is linked."""
    from services import social_auth

    client_id, client_secret = _oauth_credentials(db, "Google")
    try:
        info = social_auth.exchange_google_code(
            request.code, client_id, client_secret, request.redirect_uri
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    user = db.query(User).filter(User.google_id == str(info["sub"])).first()
    if user is None:
        raise HTTPException(
            status_code=404, detail="No account is linked to this Google account"
        )
    _require_active(user)
    return _issue_jwt_or_2fa(db, user, "google")


@router.post("/google/link", response_model=LinkedResponse)
def google_link(
    request: SocialCodeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Link the current user to a Google account. 409 when that
    Google account is already linked to a different user. Audit fix
    F2: the current password is required (step-up)."""
    _require_link_password(request, current_user)
    from services import social_auth

    client_id, client_secret = _oauth_credentials(db, "Google")
    try:
        info = social_auth.exchange_google_code(
            request.code, client_id, client_secret, request.redirect_uri
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    google_id = str(info["sub"])
    _check_link_conflict(db, User.google_id, google_id, current_user.id, "Google")
    current_user.google_id = google_id
    db.commit()
    return {"linked": True}


@router.post("/google/unlink", response_model=LinkedResponse)
def google_unlink(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unlink Google from the current user."""
    current_user.google_id = None
    db.commit()
    return {"linked": False}


@router.post("/github", response_model=TokenResponse)
def github_login(
    request: SocialCodeRequest,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Log in with a GitHub authorization code. Finds the user by
    github_id; 404 when no account is linked. The primary verified
    email is fetched but NOT used for matching."""
    from services import social_auth

    client_id, client_secret = _oauth_credentials(db, "GitHub")
    try:
        user_info, _email = social_auth.exchange_github_code(
            request.code, client_id, client_secret, request.redirect_uri
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    user = db.query(User).filter(User.github_id == str(user_info["id"])).first()
    if user is None:
        raise HTTPException(
            status_code=404, detail="No account is linked to this GitHub account"
        )
    _require_active(user)
    return _issue_jwt_or_2fa(db, user, "github")


@router.post("/github/link", response_model=LinkedResponse)
def github_link(
    request: SocialCodeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Link the current user to a GitHub account. 409 when that
    GitHub account is already linked to a different user. Audit fix
    F2: the current password is required (step-up)."""
    _require_link_password(request, current_user)
    from services import social_auth

    client_id, client_secret = _oauth_credentials(db, "GitHub")
    try:
        user_info, _email = social_auth.exchange_github_code(
            request.code, client_id, client_secret, request.redirect_uri
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    github_id = str(user_info["id"])
    _check_link_conflict(db, User.github_id, github_id, current_user.id, "GitHub")
    current_user.github_id = github_id
    db.commit()
    return {"linked": True}


@router.post("/github/unlink", response_model=LinkedResponse)
def github_unlink(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unlink GitHub from the current user."""
    current_user.github_id = None
    db.commit()
    return {"linked": False}


@router.post("/phone/request-code", response_model=PhoneCodeResponse)
def phone_request_code(
    request: PhoneRequestCodeRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_auth),
):
    """Send an SMS login code to a phone number. Rate-limited per IP
    (rate_limit_auth) and per phone; the code goes through
    twofa_delivery.send_code("sms", purpose="login") so the LOGIN
    SMS settings (login_sms_pattern / login_sms_text) apply — never
    the 2FA settings. 404 when no account has the number; 400 when two
    accounts share it (never pick one silently).

    OTP round: the code length / TTL / resend policy come from the
    login_sms_* settings (defaults 6 digits / 300s / 60s cooldown /
    3 resends / 600s block). Resends are enforced server-side per
    canonical phone: inside the cooldown → 429 {"error": "cooldown",
    "retry_after_seconds": n}; past max_resends → 429 {"error":
    "blocked", "retry_after_seconds": n} and the pending code is
    invalidated. Success returns expires_in / code_length /
    resend_cooldown_seconds / resends_remaining."""
    # Audit fix F4: a banned IP gets nothing here — checked before
    # any lookup, so the answer never leaks whether the number exists.
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(status_code=403, detail="This IP address is banned")
    from services import social_auth
    from services import twofa_delivery as twofa_delivery_service

    normalized = social_auth.normalize_phone(request.phone)
    _check(f"phone:{normalized}", config.RATE_LIMIT_AUTH_PER_MINUTE)
    users = social_auth.find_user_by_phone(db, normalized)
    if not users:
        raise HTTPException(
            status_code=404, detail="No account with this number"
        )
    if len(users) > 1:
        raise HTTPException(
            status_code=400,
            detail="This phone number is linked to more than one account — ask an admin to fix it",
        )
    user = users[0]
    _require_active(user)
    policy = login_sms_code_settings(db)
    # Resend state is checked only for existing accounts (after the
    # 404/400 above) so a cooldown/block answer never leaks whether
    # an unknown number recently requested a code.
    decision = twofa_delivery_service.login_resend_evaluate(
        normalized,
        cooldown_seconds=policy["resend_cooldown_seconds"],
        max_resends=policy["max_resends"],
        block_seconds=policy["resend_block_seconds"],
        user_id=user.id,
    )
    if decision["action"] == "cooldown":
        retry_after = decision["retry_after_seconds"]
        raise HTTPException(
            status_code=429,
            detail={
                "error": "cooldown",
                "retry_after_seconds": retry_after,
                "message": (
                    "Please wait "
                    f"{retry_after} seconds before requesting a new code"
                ),
            },
            headers={"Retry-After": str(retry_after)},
        )
    if decision["action"] == "blocked":
        retry_after = decision["retry_after_seconds"]
        raise HTTPException(
            status_code=429,
            detail={
                "error": "blocked",
                "retry_after_seconds": retry_after,
                "message": (
                    "Too many code requests — try again in "
                    f"{retry_after} seconds"
                ),
            },
            headers={"Retry-After": str(retry_after)},
        )
    ok, error = twofa_delivery_service.send_code(
        db,
        user,
        "sms",
        purpose="login",
        code_length=policy["code_length"],
        ttl_seconds=policy["ttl_seconds"],
    )
    if not ok:
        raise HTTPException(
            status_code=400, detail=error or "Could not send the verification code"
        )
    resend_count = twofa_delivery_service.login_resend_record_sent(
        normalized, ttl_seconds=policy["ttl_seconds"]
    )
    return {
        "sent": True,
        "destination": _mask_phone(normalized),
        "expires_in": policy["ttl_seconds"],
        "code_length": policy["code_length"],
        "resend_cooldown_seconds": policy["resend_cooldown_seconds"],
        "resends_remaining": max(0, policy["max_resends"] - resend_count),
    }


@router.post("/phone/verify", response_model=TokenResponse)
def phone_verify(
    request: PhoneVerifyRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Verify an SMS login code and return a JWT directly — the SMS
    code is the possession proof, so there is no password and no
    extra 2FA step after it. Wrong/expired/reused codes are 401.
    Audit fix F1: when the user has TOTP enabled, the SMS code is
    only the FIRST factor — the response is the 2FA step-up
    (requires_2fa + temp token, exchanged at POST /auth/verify-2fa),
    exactly like the password login. Users without TOTP are
    unaffected."""
    # Audit fix F4: a banned IP gets nothing here — checked before
    # any lookup, so the answer never leaks whether the number exists.
    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(status_code=403, detail="This IP address is banned")
    from services import social_auth
    from services import twofa_delivery as twofa_delivery_service

    normalized = social_auth.normalize_phone(request.phone)
    users = social_auth.find_user_by_phone(db, normalized)
    if not users:
        raise HTTPException(
            status_code=404, detail="No account with this number"
        )
    if len(users) > 1:
        raise HTTPException(
            status_code=400,
            detail="This phone number is linked to more than one account — ask an admin to fix it",
        )
    user = users[0]
    _require_active(user)
    if not twofa_delivery_service.verify_code(db, user, request.code):
        raise HTTPException(status_code=401, detail="Invalid verification code")
    # Successful verification clears the phone's resend/block state,
    # so the next login starts a fresh cycle.
    twofa_delivery_service.clear_login_resend_state(normalized)
    return _issue_jwt_or_2fa(db, user, "phone")


@router.post("/phone/change/request-code", response_model=PhoneCodeResponse)
def phone_change_request_code(
    request: PhoneChangeRequestCodeRequest,
    http_request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _rate_limited=Depends(rate_limit_auth),
):
    """Send an SMS verification code to a NEW phone number, as the
    first half of a phone change (audit fix F1). The code is proven
    at PUT /users/me (phone_code) together with the current
    password. Rate-limited per IP and per phone, with a 60s resend
    cooldown per (user, phone). 400 when the number already belongs
    to another account; 429 inside the cooldown."""
    from services import social_auth
    from services import twofa_delivery as twofa_delivery_service

    if is_ip_banned(client_ip(http_request)):
        raise HTTPException(status_code=403, detail="This IP address is banned")
    normalized = social_auth.normalize_phone(request.phone)
    _check(f"phone:{normalized}", config.RATE_LIMIT_AUTH_PER_MINUTE)
    others = [
        u for u in social_auth.find_user_by_phone(db, normalized)
        if u.id != current_user.id
    ]
    if others:
        raise HTTPException(
            status_code=400,
            detail="This phone number is already linked to another account",
        )
    policy = login_sms_code_settings(db)
    remaining = twofa_delivery_service.phone_change_cooldown_remaining(
        current_user.id, normalized
    )
    if remaining > 0:
        raise HTTPException(
            status_code=429,
            detail={
                "error": "cooldown",
                "retry_after_seconds": remaining,
                "message": (
                    "Please wait "
                    f"{remaining} seconds before requesting a new code"
                ),
            },
            headers={"Retry-After": str(remaining)},
        )
    ok, error = twofa_delivery_service.send_phone_change_code(
        db,
        current_user,
        normalized,
        code_length=policy["code_length"],
        ttl_seconds=policy["ttl_seconds"],
    )
    if not ok:
        raise HTTPException(
            status_code=400, detail=error or "Could not send the verification code"
        )
    return {
        "sent": True,
        "destination": _mask_phone(normalized),
        "expires_in": policy["ttl_seconds"],
        "code_length": policy["code_length"],
        "resend_cooldown_seconds": policy["resend_cooldown_seconds"],
        "resends_remaining": policy["max_resends"],
    }
