"""System settings routes (all require a JWT). Mounted at /api/settings.

v3.0: settings are FIXED and predefined. There is no way to create an
arbitrary setting (PUT rejects unknown keys with 404) and no way to
delete one (the DELETE endpoint was removed entirely). System-managed
keys (app_version, latest_version, last_updated, license_security,
captcha_config) are rejected with 400 — they are written by the system
itself, never by a user. Values are validated (panel_domain must be a
hostname, maintenance_mode on/off).
"""
import re

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from models import User
from schemas import (
    CaptchaAdminConfigRequest,
    CaptchaPublicConfigResponse,
    LicenseSecurityConfig,
    LicenseSecurityUpdateRequest,
    SystemSettingRequest,
    SystemSettingResponse,
)
from services import captcha as captcha_service
from services import license_security as security_service
from services import logo_upload as logo_upload_service
from services import mail as mail_service
from services import notify_channels as notify_channels_service
from services import sms as sms_service
from services import features as features_service
from services import telegram as telegram_service
from services.audit import log_audit
from services.settings import (
    EDITABLE_VIA_API,
    NEVER_EXPOSE_VIA_API,
    SYSTEM_MANAGED,
    get_all_settings,
    get_setting,
    normalize_terminal_blocked_commands,
    update_setting,
    validate_setting_value,
)
from utils.auth import get_current_user
from utils.permissions import require_permission, user_has_permission

router = APIRouter()

# A setting whose key looks like a secret must never be readable by a
# user who cannot write settings (viewers/support): an admin may store
# a credential via the generic settings API, and the list endpoint
# would otherwise hand it to every authenticated user. Withheld keys
# are omitted from the list and read as 404 (indistinguishable from
# a missing key).
SENSITIVE_KEY_MARKERS = ("secret", "password", "token", "private", "credential")


def _is_sensitive_key(key: str) -> bool:
    lowered = (key or "").lower()
    return any(marker in lowered for marker in SENSITIVE_KEY_MARKERS)


@router.get("/license-security", response_model=LicenseSecurityConfig)
def get_license_security(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("security:license-locking")),
):
    """The global license-security config (v2.3, typed; also stored as
    the `license_security` system setting).

    Security audit B-F8: the GET was open to every authenticated user
    while the PUT needs security:license-locking — both now need it.
    """
    return security_service.get_license_security_config(db)


@router.put("/license-security", response_model=LicenseSecurityConfig)
def update_license_security(
    request: LicenseSecurityUpdateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("security:license-locking")),
):
    """Update the global license-security config (v2.3, partial: only
    the keys sent change; invalid values are ignored)."""
    cfg = security_service.set_license_security_config(
        db, request.model_dump(exclude_unset=True)
    )
    log_audit(
        db,
        current_user.email,
        "setting.update",
        "setting",
        "license_security",
        {"value": cfg},
    )
    return cfg


@router.get("/captcha-config", response_model=CaptchaPublicConfigResponse)
def get_captcha_config(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("security:captcha")),
):
    """Admin view of the CAPTCHA config (v3.0): everything except the
    secret key, which is never returned — only `secret_configured`."""
    return captcha_service.public_captcha_config(db)


@router.put("/captcha-config", response_model=CaptchaPublicConfigResponse)
def update_captcha_config(
    request: CaptchaAdminConfigRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("security:captcha")),
):
    """Update the CAPTCHA config (v3.0). An empty secret keeps the stored
    one; the literal "__CLEAR__" removes it. Invalid type/model/threshold
    values are rejected with 400."""
    try:
        cfg = captcha_service.set_captcha_config(
            db, request.model_dump(exclude_unset=True)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(
        db,
        current_user.email,
        "setting.update",
        "setting",
        "captcha_config",
        {"value": {k: v for k, v in cfg.items()}},
    )
    return cfg


@router.get("/sms-config")
def get_sms_config(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("sms:write")),
):
    """Admin view of the SMS config (v3.0): active provider + per-
    provider `configured` flags. Credentials are never returned."""
    return sms_service.public_sms_config(db)


@router.put("/sms-config")
def update_sms_config(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("sms:write")),
):
    """Update the SMS config (v3.0). `active_provider` is a single
    field — setting it to B deactivates A by construction, so two
    providers can never be active at once. An empty credential keeps
    the stored one; "__CLEAR__" removes it."""
    try:
        cfg = sms_service.set_sms_config(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting", "sms_config",
              {"active_provider": cfg.get("active_provider")})
    return cfg


@router.get("/email-config")
def get_email_config(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("email:write")),
):
    """Admin view of the email config (v3.0): SMTP fields, templates and
    signature. The SMTP password is never returned — only
    `password_configured`."""
    return mail_service.public_email_config(db)


@router.put("/email-config")
def update_email_config(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("email:write")),
):
    """Update the email config (v3.0): SMTP settings, templates and
    signature. `reset_templates: true` restores the default templates
    + signature. Empty password keeps the stored one."""
    try:
        cfg = mail_service.set_email_config(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting", "email_config", {})
    return cfg


class EmailTestRequest(BaseModel):
    to: str = Field(..., min_length=3, max_length=254)


EMAIL_ADDRESS_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@router.post("/email-config/test")
def test_email_config(
    payload: EmailTestRequest,
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("*")),
):
    """Test-send (admin-only): renders the stored test_email template
    with sample values and sends it via the configured SMTP — a REAL
    email to the given address.

    Admin-only (v3.0.6 SMS-test precedent, M3): managers hold
    email:write, but a test send goes to an arbitrary address at the
    owner's expense, so only the main admin may send one.

    400 when the address is invalid or no SMTP host is configured.
    A failed send returns {"sent": false, "error": <reason>} — never
    a silent success. The attempt is logged as a
    notify.email_sent/failed entry (event "email_test") so it appears
    in the Logs page's Email filter and in the sending charts.
    """
    from services import templates as tpl_service
    from services.template_render import sample_context

    to = (payload.to or "").strip()
    if not EMAIL_ADDRESS_RE.match(to):
        raise HTTPException(status_code=400, detail="Invalid email address")
    cfg = mail_service.get_email_config(db)
    if not (cfg.get("smtp_host") or "").strip():
        raise HTTPException(status_code=400, detail="SMTP is not configured")
    context = {**sample_context(), "user_email": to}
    subject, body = tpl_service.render_template(db, "test_email", context)
    sent, error = mail_service.send_mail_detailed(db, to, subject, body)
    log_audit(
        db,
        "system",
        f"notify.email_{'sent' if sent else 'failed'}",
        "notification",
        None,
        {"event": "email_test", "channel": "email", "to": to},
    )
    return {"sent": sent, "error": error}


@router.get("/telegram-config")
def get_telegram_config(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("telegram:write")),
):
    """Admin view of the Telegram config (v3.0): `token_configured` +
    chat IDs. The bot token is never returned."""
    return telegram_service.public_telegram_config(db)


@router.put("/telegram-config")
def update_telegram_config(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("telegram:write")),
):
    """Update the Telegram config (v3.0). Empty bot_token keeps the
    stored one; "__CLEAR__" removes it."""
    try:
        cfg = telegram_service.set_telegram_config(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting", "telegram_config",
              {"chat_ids": cfg.get("chat_ids")})
    return cfg


@router.post("/telegram-config/test")
def test_telegram_config(
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("telegram:write")),
):
    """Test-send (v3.0): sends a test message to every configured chat
    via the stored bot token. Returns {"sent": bool} — False when the
    token/chats are missing or Telegram rejects the call. The attempt
    is logged as a notify.telegram_sent/failed entry (event
    "telegram_test") so it appears in the Logs page's Telegram filter
    and in the sending charts."""
    sent = telegram_service.send_telegram(
        db, "Test notification from License Manager Pro — Telegram is connected."
    )
    from services.audit import log_audit

    log_audit(
        db,
        "system",
        f"notify.telegram_{'sent' if sent else 'failed'}",
        "notification",
        None,
        {"event": "telegram_test", "channel": "telegram", "to": ""},
    )
    return {"sent": sent}


@router.get("/notification-channels")
def get_notification_channels(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("settings:write")),
):
    """The per-event channel matrix (v3.0): for every event, whether
    email / SMS / Telegram is enabled."""
    return notify_channels_service.get_notification_channels(db)


@router.put("/notification-channels")
def update_notification_channels(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("notifications:write")),
):
    """Replace the per-event channel matrix (v3.0). Unknown events or
    channels are rejected with 400. Admin-only: a manager can read the
    matrix but cannot change which channels an event uses."""
    try:
        matrix = notify_channels_service.set_notification_channels(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting",
              "notification_channels", {})
    return matrix


@router.get("/notification-texts")
def get_notification_texts(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("settings:write")),
):
    """The editable SMS/Telegram texts (v3.0.7): for every event, the
    template used for the SMS and the Telegram message. Defaults
    reproduce the pre-v3.0.7 hardcoded output byte-for-byte."""
    return notify_channels_service.get_notification_texts(db)


@router.put("/notification-texts")
def update_notification_texts(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("notifications:write")),
):
    """Replace the editable SMS/Telegram texts (v3.0.7). Unknown events
    or channels, non-string values and over-long texts are rejected
    with 400. Admin-only: a manager can read the texts but cannot
    change them."""
    try:
        matrix = notify_channels_service.set_notification_texts(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting",
              "notification_texts", {})
    return matrix


@router.get("/notification-patterns")
def get_notification_patterns(
    db: Session = Depends(get_db),
    _current_user=Depends(require_permission("settings:write")),
):
    """The per-event IPPanel pattern codes (v3.0.7): one code per event,
    IPPanel only; empty means the event sends as free text."""
    return notify_channels_service.get_ippanel_patterns(db)


@router.put("/notification-patterns")
def update_notification_patterns(
    payload: dict,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("notifications:write")),
):
    """Replace the per-event IPPanel pattern codes (v3.0.7). Unknown
    events, non-string values and over-long codes are rejected with
    400. Admin-only: a manager can read the codes but cannot change
    them."""
    try:
        mapping = notify_channels_service.set_ippanel_patterns(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    log_audit(db, current_user.email, "setting.update", "setting",
              "sms_ippanel_patterns", {})
    return mapping


@router.get("/features", response_model=dict)
def get_features(
    db: Session = Depends(get_db),
    _current_user: User = Depends(get_current_user),
):
    """Addon feature switches {ippanel: bool, jibit: bool} — read by
    the sidebar/menu for every logged-in user."""
    return features_service.all_features(db)


@router.put("/features/{name}", response_model=dict)
def update_feature(
    name: str,
    body: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Enable/disable an addon (Settings -> Security tiles). Main
    admin only; keys/settings are retained while off. When off, the
    menu item hides for everyone and the addon APIs refuse with 403
    feature_disabled (internal IPPanel SMS sending is not gated)."""
    if current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change feature switches",
        )
    if name not in features_service.FEATURES:
        raise HTTPException(status_code=404, detail=f"Feature '{name}' not found")
    enabled = (body or {}).get("enabled")
    if not isinstance(enabled, bool):
        raise HTTPException(status_code=400, detail="enabled must be a boolean")
    result = features_service.set_feature_enabled(db, name, enabled)
    log_audit(db, current_user.email, "feature.toggle", "feature", name,
              {"enabled": enabled})
    return result


@router.get("", response_model=dict)
def get_all_system_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return all system settings as a {key: value} object. Secret-looking
    keys are withheld from users without settings:write; the captcha
    config (which holds the reCAPTCHA secret) is never exposed here.
    v3.0.16: the OAuth client secrets are never exposed either — the
    response carries only boolean google/github_client_secret_configured
    flags (derived from the stored values before they are dropped),
    mirroring the captcha/email/telegram *_configured pattern."""
    settings = get_all_settings(db)
    google_configured = bool(settings.get("google_client_secret"))
    github_configured = bool(settings.get("github_client_secret"))
    settings = {k: v for k, v in settings.items() if k not in NEVER_EXPOSE_VIA_API}
    settings["google_client_secret_configured"] = google_configured
    settings["github_client_secret_configured"] = github_configured
    if user_has_permission(current_user, "settings:write"):
        return settings
    return {k: v for k, v in settings.items() if not _is_sensitive_key(k)}


# --- Logos as files (v3.0.20, item 5) -----------------------------------
# The logos used to be base64 data URLs in the text settings, capped
# at 200000 characters — a detailed logo exceeded the cap and the
# General save failed with the raw backend error, and a stored giant
# data URL broke EVERY later save. Logos are files now: the upload
# stores the image under backend/uploads/logos/ (downscaled to 192px,
# content-hash filename) and only the short /api/settings/logo/file/…
# path is stored. The file route is PUBLIC (no auth): the login page
# renders the logo before anyone logs in. The generic /{key} routes
# below cannot shadow these (different segment counts), but the logo
# routes are registered first anyway.
@router.post("/logo/{field}", response_model=dict)
async def upload_logo(
    field: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("settings:write")),
):
    """Upload one logo (logo_url / logo_url_light / logo_url_dark) as
    a file. Returns the short URL path now stored in the setting."""
    if field not in logo_upload_service.LOGO_FIELDS:
        raise HTTPException(status_code=404, detail=f"Setting '{field}' not found")
    content = await file.read()
    url = logo_upload_service.store_logo(db, field, content)
    log_audit(db, current_user.email, "setting.logo_upload", "setting", field, {"url": url})
    # Branding-flash fix: the served HTML carries the logo via
    # nginx sub_filter (waf-server.conf) — regenerate it (debounced,
    # fail-open: the next WAF apply / startup sync does it anyway).
    try:
        from services import waf as waf_service
        waf_service.schedule_branding_apply()
    except Exception:  # noqa: BLE001
        pass
    return {"field": field, "url": url}


@router.get("/logo/file/{name}")
def get_logo_file(name: str):
    """Serve a stored logo file (public — the login page needs it
    unauthenticated). The filename is allow-listed and resolved
    inside the uploads dir; anything else 404s."""
    path, media_type = logo_upload_service.logo_file_path(name)
    # Audit fix C-F3: an SVG is an XML document a browser can execute
    # when navigated to directly. It was served as an attachment,
    # but browsers then REFUSE it as the tab favicon (2026-12-14:
    # the configured SVG logo showed in the sidebar yet the tab
    # kept the factory icon). Inline + a sandbox CSP is the safe
    # standard: direct navigation renders it in an opaque origin
    # with scripting disabled (the API-wide CSP default-src 'none'
    # is a second layer), while <img>/favicon use works normally.
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if media_type == "image/svg+xml":
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
        headers["X-Content-Type-Options"] = "nosniff"
    return FileResponse(
        path,
        media_type=media_type,
        headers=headers,
    )


@router.get("/{key}", response_model=SystemSettingResponse)
def get_system_setting(
    key: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return the value of one setting (secret-looking keys 404 for
    users without settings:write; the captcha config 404s for everyone —
    it has its own endpoint)."""
    if key in NEVER_EXPOSE_VIA_API:
        raise HTTPException(status_code=404, detail=f"Setting '{key}' not found")
    if _is_sensitive_key(key) and not user_has_permission(current_user, "settings:write"):
        raise HTTPException(status_code=404, detail=f"Setting '{key}' not found")
    value = get_setting(db, key)
    return {"key": key, "value": value}


@router.put("/{key}", response_model=dict)
def update_system_setting(
    key: str,
    request: SystemSettingRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("settings:write")),
):
    """Update one PREDEFINED setting. Unknown keys are rejected (404 —
    settings cannot be created) and system-managed keys with 400."""
    if key != request.key:
        raise HTTPException(status_code=400, detail="Key in path and body must match")
    if key in SYSTEM_MANAGED:
        raise HTTPException(
            status_code=400,
            detail=f"Setting '{key}' is managed by the system and cannot be edited",
        )
    if key not in EDITABLE_VIA_API:
        raise HTTPException(status_code=404, detail=f"Setting '{key}' not found")
    # v3.0.4: the 2FA MODEL (which delivery channel is used) is a global
    # policy set ONLY by the main admin (role admin). A manager holds
    # settings:write but must never change it — 403, never UI-hiding
    # alone.
    if key == "twofa_channel" and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the 2FA model",
        )
    # v3.0.14: the 2FA SMS pattern is part of the same 2FA model —
    # main admin only, like twofa_channel. The login SMS pattern /
    # text is the same kind of security-sensitive sending setting —
    # main admin only too.
    if key in ("twofa_sms_pattern", "twofa_sms_pattern_var", "login_sms_pattern", "login_sms_pattern_var", "login_sms_text", "customer_sms_pattern", "customer_sms_pattern_var", "customer_sms_text") and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the SMS pattern settings",
        )
    # v3.0.16: the brute-force limits are a global security policy —
    # main admin only, like twofa_channel.
    if key in ("bruteforce_max_attempts", "bruteforce_ban_minutes") and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the brute-force limits",
        )
    # OTP round: the login SMS code policy (length / TTL / resend
    # cooldown / max resends / block) is the same kind of global
    # security policy — main admin only too.
    if key in (
        "login_sms_code_length",
        "login_sms_code_ttl_seconds",
        "login_sms_resend_cooldown_seconds",
        "login_sms_max_resends",
        "login_sms_resend_block_seconds",
    ) and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the login SMS code settings",
        )
    # v3.0.14: the social-login OAuth credentials are main-admin-only
    # too, like twofa_channel.
    if (
        key
        in (
            "google_client_id",
            "google_client_secret",
            "github_client_id",
            "github_client_secret",
        )
        and current_user.role != "admin"
    ):
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the social login settings",
        )
    # Web terminal: the gate mode and the blocked-commands list are
    # a global security policy — main admin only, like twofa_channel.
    if (
        key in ("terminal_gate_mode", "terminal_blocked_commands")
        and current_user.role != "admin"
    ):
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the terminal settings",
        )
    # Session lifetime is a global security policy — main admin only.
    if key == "session_duration_hours" and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can change the session duration",
        )
    validate_setting_value(key, request.value)
    value = request.value
    if key == "system_encoding":
        # Normalize the whitelist value to lowercase before storage.
        value = str(value).lower()
    if key == "terminal_gate_mode":
        value = str(value).strip().lower()
    if key == "terminal_blocked_commands":
        # Store the canonical JSON list (lowercased, de-duplicated).
        value = normalize_terminal_blocked_commands(value)
    update_setting(db, key, value)
    log_audit(
        db,
        current_user.email,
        "setting.update",
        "setting",
        key,
        # Secrets are never written into the audit log in plain text.
        {"value": "***" if "secret" in key else value},
    )
    # Branding-flash fix: a branding key change regenerates the
    # nginx sub_filter lines that brand the served HTML for
    # crawlers/first visits. Debounced (the Settings UI PUTs the
    # keys sequentially) and fail-open, like the analytics toggle.
    try:
        from services import waf as waf_service
        if key in waf_service.BRANDING_SETTING_KEYS:
            waf_service.schedule_branding_apply()
    except Exception:  # noqa: BLE001
        pass
    return {"message": f"Setting '{key}' updated successfully"}
