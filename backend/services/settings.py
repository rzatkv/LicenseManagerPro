"""System settings business logic (unchanged behaviour, SQLAlchemy 2.x).

v3.0: settings are FIXED and predefined — there is no "create a setting"
and no deleting one. Only the keys in EDITABLE_VIA_API may be changed
through the HTTP API (the Settings page); app_version / latest_version /
last_updated are written by the system itself (install seed, update
check, update apply) and license_security has its own typed endpoint.
Arbitrary keys are rejected at the router with 404, system-managed keys
with 400. Internal code still uses update_setting() directly.
"""
import json
import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from models import SystemSetting

# Keys an admin may change through PUT /api/settings/{key}.
EDITABLE_VIA_API: frozenset[str] = frozenset(
    {
        "site_name",
        # Per-language display names (v3.0.20): the panel name the
        # admin sets in Persian and in English — the fa name shows
        # only when the UI language is Persian, the en name in every
        # other language. The legacy site_name above stays as the
        # notification sender name and the fallback for installs
        # that never set the per-language names.
        "site_name_fa",
        "site_name_en",
        # Meta description (Next.js migration, 2026-12-13): the
        # <meta name="description"> content, admin-editable in
        # Settings -> General. Empty = the factory default.
        "site_meta_description",
        "logo_url",
        # Per-theme logos (v3.0.17): one logo per theme; the legacy
        # logo_url above stays as the shared fallback.
        "logo_url_light",
        "logo_url_dark",
        # Dashboard widget list caps (v3.0.19): the news widget renders
        # exactly widget_news_visible items; the other list widgets show
        # widget_list_rows rows and scroll internally.
        # Site-wide admin settings (Settings -> Widget settings).
        "widget_news_visible",
        "widget_list_rows",
        "panel_domain",
        "maintenance_mode",
        "maintenance_message",
        # Date calendar (v3.0): gregorian | jalali | hijri.
        "date_calendar",
        # Auto-strip 4-byte characters (v3.0): on | off (default on).
        "strip_4byte",
        # 2FA delivery channel (v3.0): totp | email | sms.
        "twofa_channel",
        # Brute-force protection (v3.0.16): how many wrong passwords
        # (per IP and per account) trigger a ban, and how long the ban
        # lasts in minutes. Main-admin-only, like twofa_channel.
        "bruteforce_max_attempts",
        "bruteforce_ban_minutes",
        # 2FA SMS pattern (v3.0.14): IPPanel pattern code for the 2FA
        # SMS (empty = not set, free-text SMS) and the pattern
        # variable name carrying the code (default "code").
        "twofa_sms_pattern",
        "twofa_sms_pattern_var",
        # Login SMS (phone login, /phone/request-code): its own
        # IPPanel pattern + variable + free-text template, separate
        # from the 2FA SMS settings so login and 2FA never share
        # one setting — the login code is a different message.
        "login_sms_pattern",
        "login_sms_pattern_var",
        "login_sms_text",
        # Login SMS code policy (OTP round): code length + TTL +
        # resend cooldown / max resends / block. Phone-login ONLY —
        # the 2FA codes keep their own fixed 6 digits / 5 minutes.
        "login_sms_code_length",
        "login_sms_code_ttl_seconds",
        "login_sms_resend_cooldown_seconds",
        "login_sms_max_resends",
        "login_sms_resend_block_seconds",
        # Customer mobile verification (کاربران round): dedicated
        # IPPanel pattern + variable + free-text template.
        "customer_sms_pattern",
        "customer_sms_pattern_var",
        "customer_sms_text",
        # System encoding (v3.0): utf-8 | windows-1256 | iso-8859-1.
        "system_encoding",
        # Product & license notes (v3.0): on | off (default on).
        "product_notes_enabled",
        # System currency (2026-12-15): toman | rial (default toman).
        # Product period prices are whole amounts IN this currency,
        # stored as entered; switching the setting changes only the
        # label shown next to amounts, never the stored numbers
        # (no silent conversion — the admin re-enters prices if the
        # unit itself changes).
        "system_currency",
        # Social login OAuth credentials (v3.0.14): Google / GitHub
        # client IDs and secrets. Main-admin-only (like
        # twofa_channel); the secrets are never returned by any
        # public endpoint (only the client IDs are, via
        # GET /api/auth/social-config).
        "google_client_id",
        "google_client_secret",
        "github_client_id",
        "github_client_secret",
        # Web terminal: the gate confirmation mode (password | totp)
        # and the blocked-commands list (JSON array of command
        # names). Main-admin-only, like twofa_channel.
        "terminal_gate_mode",
        "terminal_blocked_commands",
        # Session lifetime (2026-12-14): how long a login session
        # (JWT) stays valid, in hours. Main-admin-only, like
        # twofa_channel. Applies to NEW logins; tokens already
        # issued keep the expiry they were minted with.
        "session_duration_hours",
        # Finance round (2026-12-15): VAT %, official-invoice global
        # switch, proforma validity, seller identity for invoices,
        # signature/stamp images (data URLs), invoice notes.
                "vat_percent",
        "official_invoice_enabled",
        "proforma_validity_days",
        "seller_name",
        "seller_economic_code",
        "seller_national_id",
        "seller_register_number",
        "seller_province",
        "seller_county",
        "seller_city",
        "seller_address",
        "seller_postal_code",
        "seller_phone",
        "invoice_signature_url",
        "invoice_stamp_url",
        "invoice_notes",
    }
)

# Keys that exist in the DB but are written by the system, never by a user.
SYSTEM_MANAGED: frozenset[str] = frozenset(
    {
        "app_version",
        "latest_version",
        "last_updated",
        "license_security",
        "captcha_config",
        # JSON configs with their own typed endpoints (v3.0).
        "sms_config",
        "email_config",
        "telegram_config",
        "notification_channels",
        # v3.0.7: editable texts + IPPanel pattern codes have their own
        # typed endpoints too — never via the generic settings PUT.
        "notification_texts",
        "sms_ippanel_patterns",
        # Jibit keys (JSON {api_key, secret_key}) have their own
        # main-admin endpoint under /api/jibit/settings — never via
        # the generic settings PUT.
        "jibit_config",
        # Analytics + SEO (2026-12-16): GA4 id/consent/anonymize,
        # retention and the Search Console site URL + service-account
        # JSON have their own typed endpoint under
        # /api/analytics/settings (analytics:settings) — never via
        # the generic settings PUT, so settings:write alone cannot
        # plant a GA id or read/replace the GSC key.
        "ga_measurement_id",
        "gtm_container_id",
        "ga_consent_enabled",
        "ga_ip_anonymize",
        "analytics_retention_days",
        "gsc_site_url",
        "gsc_service_account_json",
        "ga4_property_id",
        "ga4_service_account_json",
        # Anti-AI-scraping toggle (2026-12-16): same typed endpoint.
        "ai_bot_block_enabled",
        "google_oauth_client_id", "google_oauth_client_secret",
        "google_oauth_refresh_token", "google_oauth_email",
        "google_oauth_state", "matomo_token", "matomo_site_id", "matomo_url", "clarity_project_id",
        "clarity_api_token",
    }
)

# Keys that must never be returned by the generic settings API at all
# (their contents include a secret; they have a dedicated endpoint).
# v3.0.16: the OAuth client secrets are plain settings (edited via the
# generic PUT), but the generic GET must never hand the raw secret back
# — it returns only the boolean *_configured flags the list endpoint
# adds (see routers/settings.py), like captcha_config below.
NEVER_EXPOSE_VIA_API: frozenset[str] = frozenset(
    {"captcha_config", "sms_config", "email_config", "telegram_config",
     "google_client_secret", "github_client_secret", "jibit_config",
     "gsc_service_account_json", "ga4_service_account_json",
     "google_oauth_client_secret", "google_oauth_refresh_token", "matomo_token",
     "clarity_api_token",
     "google_oauth_state"}
)

_HOSTNAME_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
_HOSTNAME_RE = re.compile(rf"^{_HOSTNAME_LABEL}(?:\.{_HOSTNAME_LABEL})*$")


# A logo may be an uploaded image stored as a data URL. The old 500-char
# cap rejected every real logo the Settings page itself produced (a
# downscaled logo data URL is ~10-30KB), so the UI made a long link and
# Factory-default <meta name="description"> content (Next.js
# migration, 2026-12-13). The same string ships in the static HTML
# shell and in the frontend branding defaults; an empty stored
# site_meta_description reads back as this value.
DEFAULT_META_DESCRIPTION = (
    "License Manager Pro - product license verification and admin panel"
)

# the API refused it. 200,000 chars is far above any downscaled logo and
# far below the MEDIUMTEXT storage (16MB) the value column now uses.
LOGO_URL_MAX_LENGTH = 200_000


def is_valid_hostname(value: str) -> bool:
    """A bare hostname/domain: labels of alphanumerics/hyphens, no scheme,
    port, path or underscores; total length <= 253. Single-label names
    (e.g. "localhost") are accepted for local installs."""
    if not isinstance(value, str) or not value or len(value) > 253:
        return False
    if "://" in value or "/" in value or ":" in value or "_" in value:
        return False
    return _HOSTNAME_RE.match(value) is not None


# Web terminal blocked commands: bare command names only (no paths,
# no arguments, no shell metacharacters) — the terminal compares the
# basename of each command segment against this list, lowercased.
TERMINAL_BLOCKED_COMMAND_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
TERMINAL_BLOCKED_COMMANDS_MAX = 100


def normalize_terminal_blocked_commands(value: str) -> str:
    """Validate + normalize the terminal_blocked_commands value.

    The stored form is a JSON array of command names, lowercased,
    de-duplicated (first occurrence wins, order kept). An empty
    string means "nothing blocked" and normalizes to "[]". Raises
    HTTPException(400) on anything else.
    """
    raw = str(value).strip()
    if not raw:
        return "[]"
    try:
        parsed = json.loads(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail="terminal_blocked_commands must be a JSON list of command names",
        ) from None
    if not isinstance(parsed, list):
        raise HTTPException(
            status_code=400,
            detail="terminal_blocked_commands must be a JSON list of command names",
        )
    if len(parsed) > TERMINAL_BLOCKED_COMMANDS_MAX:
        raise HTTPException(
            status_code=400,
            detail=(
                "terminal_blocked_commands must contain at most "
                f"{TERMINAL_BLOCKED_COMMANDS_MAX} commands"
            ),
        )
    normalized: list[str] = []
    for entry in parsed:
        if not isinstance(entry, str) or not TERMINAL_BLOCKED_COMMAND_RE.match(
            entry.strip()
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    "terminal_blocked_commands entries must be plain "
                    "command names (letters, digits, '_', '.', '-')"
                ),
            )
        name = entry.strip().lower()
        if name not in normalized:
            normalized.append(name)
    return json.dumps(normalized)


def validate_setting_value(key: str, value: str) -> None:
    """Raise HTTPException(400) when a user-supplied value is invalid."""
    if key == "panel_domain":
        # Empty clears the domain (falls back to the request host).
        if value and not is_valid_hostname(value):
            raise HTTPException(
                status_code=400,
                detail="panel_domain must be a valid hostname, e.g. panel.example.com",
            )
    elif key == "maintenance_mode":
        if value not in ("on", "off"):
            raise HTTPException(
                status_code=400, detail="maintenance_mode must be 'on' or 'off'"
            )
    elif key == "maintenance_message":
        if len(str(value)) > 500:
            raise HTTPException(
                status_code=400, detail="maintenance_message must be at most 500 characters"
            )
    elif key == "site_name":
        if not str(value).strip() or len(str(value)) > 100:
            raise HTTPException(
                status_code=400, detail="site_name must be 1-100 characters"
            )
    elif key in ("site_name_fa", "site_name_en"):
        if not str(value).strip() or len(str(value)) > 100:
            raise HTTPException(
                status_code=400, detail=f"{key} must be 1-100 characters"
            )
    elif key == "site_meta_description":
        # Meta description (Next.js migration, 2026-12-13): free text,
        # at most 160 characters (the search-engine display limit);
        # empty is allowed and reads back as the factory default.
        if len(str(value)) > 160:
            raise HTTPException(
                status_code=400,
                detail="site_meta_description must be at most 160 characters",
            )
    elif key in ("logo_url", "logo_url_light", "logo_url_dark"):
        if len(str(value)) > LOGO_URL_MAX_LENGTH:
            raise HTTPException(
                status_code=400, detail=f"{key} must be at most {LOGO_URL_MAX_LENGTH} characters"
            )
    elif key == "date_calendar":
        if value not in ("gregorian", "jalali", "hijri"):
            raise HTTPException(
                status_code=400,
                detail="date_calendar must be gregorian, jalali or hijri",
            )
    elif key in ("strip_4byte", "product_notes_enabled"):
        if value not in ("on", "off"):
            raise HTTPException(
                status_code=400, detail=f"{key} must be 'on' or 'off'"
            )
    elif key == "system_currency":
        if value not in ("toman", "rial"):
            raise HTTPException(
                status_code=400,
                detail="system_currency must be 'toman' or 'rial'",
            )
    elif key == "twofa_channel":
        if value not in ("totp", "email", "sms"):
            raise HTTPException(
                status_code=400,
                detail="twofa_channel must be totp, email or sms",
            )
    elif key in ("bruteforce_max_attempts", "bruteforce_ban_minutes"):
        try:
            n = int(str(value))
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400, detail=f"{key} must be a whole number"
            ) from None
        if key == "bruteforce_max_attempts" and not 1 <= n <= 100:
            raise HTTPException(
                status_code=400,
                detail="bruteforce_max_attempts must be between 1 and 100",
            )
        if key == "bruteforce_ban_minutes" and not 1 <= n <= 1440:
            raise HTTPException(
                status_code=400,
                detail="bruteforce_ban_minutes must be between 1 and 1440",
            )
    elif key in ("widget_news_visible", "widget_list_rows"):
        # Dashboard widget list caps (v3.0.19): whole numbers — the
        # news widget shows widget_news_visible items, every other
        # list widget shows widget_list_rows rows, the rest scrolling
        # inside the widget. Stored as strings, like every setting.
        try:
            n = int(str(value))
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400, detail=f"{key} must be a whole number"
            ) from None
        if key == "widget_news_visible" and not 1 <= n <= 10:
            raise HTTPException(
                status_code=400,
                detail="widget_news_visible must be between 1 and 10",
            )
        if key == "widget_list_rows" and not 1 <= n <= 20:
            raise HTTPException(
                status_code=400,
                detail="widget_list_rows must be between 1 and 20",
            )
    elif key == "twofa_sms_pattern":
        # Light validation: a plain string (the IPPanel pattern code);
        # empty means "not set".
        if len(str(value)) > 200:
            raise HTTPException(
                status_code=400,
                detail="twofa_sms_pattern must be at most 200 characters",
            )
    elif key == "twofa_sms_pattern_var":
        # Light validation: a plain string; blank means "code".
        if len(str(value)) > 100:
            raise HTTPException(
                status_code=400,
                detail="twofa_sms_pattern_var must be at most 100 characters",
            )
    elif key in ("login_sms_pattern", "customer_sms_pattern"):
        # Same light validation as the 2FA pattern: a plain string
        # (the IPPanel pattern code); empty means "not set".
        if len(str(value)) > 200:
            raise HTTPException(
                status_code=400,
                detail=f"{key} must be at most 200 characters",
            )
    elif key in ("login_sms_pattern_var", "customer_sms_pattern_var"):
        # Light validation: a plain string; blank means "code".
        if len(str(value)) > 100:
            raise HTTPException(
                status_code=400,
                detail=f"{key} must be at most 100 characters",
            )
    elif key in ("login_sms_text", "customer_sms_text"):
        # The free-text template for the login SMS: it must carry
        # the %code% placeholder (an empty value is allowed and
        # means "use the built-in Persian default").
        if len(str(value)) > 1000:
            raise HTTPException(
                status_code=400,
                detail=f"{key} must be at most 1000 characters",
            )
        if str(value).strip() and "%code%" not in str(value):
            raise HTTPException(
                status_code=400,
                detail=f"{key} must contain %code%",
            )
    elif key in ("login_sms_code_length", "login_sms_code_ttl_seconds", "login_sms_resend_cooldown_seconds", "login_sms_max_resends", "login_sms_resend_block_seconds"):
        # Login SMS code policy (OTP round): whole numbers inside
        # the ranges the phone-login flow enforces. Defaults (when
        # unset) preserve today's behaviour: 6 digits, 300s TTL,
        # 60s cooldown, 3 resends, 600s block.
        try:
            n = int(str(value))
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400, detail=f"{key} must be a whole number"
            ) from None
        ranges = {
            "login_sms_code_length": (5, 8),
            "login_sms_code_ttl_seconds": (30, 3600),
            "login_sms_resend_cooldown_seconds": (10, 600),
            "login_sms_max_resends": (0, 10),
            "login_sms_resend_block_seconds": (60, 86400),
        }
        low, high = ranges[key]
        if not low <= n <= high:
            raise HTTPException(
                status_code=400,
                detail=f"{key} must be between {low} and {high}",
            )
    elif key == "system_encoding":
        # Whitelist only; anything else is rejected. The value is
        # normalized to lowercase before storage (the router passes
        # the raw value through here — normalize in place).
        if str(value).lower() not in ("utf-8", "windows-1256", "iso-8859-1"):
            raise HTTPException(
                status_code=400,
                detail="system_encoding must be utf-8, windows-1256 or iso-8859-1",
            )
    elif key == "google_client_id":
        if len(str(value)) > 200:
            raise HTTPException(
                status_code=400, detail="google_client_id must be at most 200 characters"
            )
    elif key == "google_client_secret":
        if len(str(value)) > 500:
            raise HTTPException(
                status_code=400, detail="google_client_secret must be at most 500 characters"
            )
    elif key == "github_client_id":
        if len(str(value)) > 200:
            raise HTTPException(
                status_code=400, detail="github_client_id must be at most 200 characters"
            )
    elif key == "github_client_secret":
        if len(str(value)) > 500:
            raise HTTPException(
                status_code=400, detail="github_client_secret must be at most 500 characters"
            )
    elif key == "terminal_gate_mode":
        # Web terminal gate: password confirmation or a TOTP code.
        if str(value).strip().lower() not in ("password", "totp"):
            raise HTTPException(
                status_code=400,
                detail="terminal_gate_mode must be password or totp",
            )
    elif key == "terminal_blocked_commands":
        # Raises 400 itself; the router stores the normalized form.
        normalize_terminal_blocked_commands(value)
    elif key == "session_duration_hours":
        try:
            n = int(str(value))
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400,
                detail="session_duration_hours must be a whole number",
            ) from None
        if not SESSION_DURATION_MIN_HOURS <= n <= SESSION_DURATION_MAX_HOURS:
            raise HTTPException(
                status_code=400,
                detail=(
                    "session_duration_hours must be between "
                    f"{SESSION_DURATION_MIN_HOURS} and "
                    f"{SESSION_DURATION_MAX_HOURS}"
                ),
            )
    elif key == "vat_percent":
        try:
            n = float(str(value))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="vat_percent must be a number") from None
        if not 0 <= n <= 100:
            raise HTTPException(status_code=400, detail="vat_percent must be between 0 and 100")
    elif key == "official_invoice_enabled":
        if value not in ("on", "off"):
            raise HTTPException(status_code=400, detail="official_invoice_enabled must be 'on' or 'off'")
    elif key == "proforma_validity_days":
        try:
            n = int(str(value))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="proforma_validity_days must be a whole number") from None
        if not 1 <= n <= 365:
            raise HTTPException(status_code=400, detail="proforma_validity_days must be between 1 and 365")
    elif key in ("seller_name", "seller_economic_code", "seller_national_id", "seller_register_number", "seller_province", "seller_county", "seller_city", "seller_postal_code", "seller_phone"):
        if len(str(value)) > 255:
            raise HTTPException(status_code=400, detail=f"{key} must be at most 255 characters")
    elif key in ("seller_address", "invoice_notes"):
        if len(str(value)) > 2000:
            raise HTTPException(status_code=400, detail=f"{key} must be at most 2000 characters")
    elif key in ("invoice_signature_url", "invoice_stamp_url"):
        v = str(value).strip()
        if v and not v.startswith(("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,")):
            raise HTTPException(status_code=400, detail=f"{key} must be a PNG, JPEG or WebP image")
        if len(v) > 700000:
            raise HTTPException(status_code=400, detail=f"{key} image is too large")


def get_setting(db: Session, key: str) -> str:
    """Return the value of one setting, or 404 when it does not exist."""
    setting = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if not setting:
        raise HTTPException(status_code=404, detail=f"Setting '{key}' not found")
    return setting.value


def get_setting_default(db: Session, key: str, default: str) -> str:
    """Return the value of one setting, or `default` when it is missing."""
    setting = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    return setting.value if setting else default


def login_sms_code_settings(db: Session) -> dict:
    """Phone-login (login SMS) code policy, from the admin settings —
    clamped to the validated ranges, with the defaults 6 digits /
    300s TTL / 60s resend cooldown / 3 max resends / 600s block when
    unset or unparsable. Phone-login ONLY: the 2FA codes keep their
    own fixed 6 digits / 5 minutes and never read these keys."""
    defaults = {
        # output name: (setting key, default, low, high)
        "code_length": ("login_sms_code_length", 6, 5, 8),
        "ttl_seconds": ("login_sms_code_ttl_seconds", 300, 30, 3600),
        "resend_cooldown_seconds": ("login_sms_resend_cooldown_seconds", 60, 10, 600),
        "max_resends": ("login_sms_max_resends", 3, 0, 10),
        "resend_block_seconds": ("login_sms_resend_block_seconds", 600, 60, 86400),
    }
    out = {}
    for name, (key, default, low, high) in defaults.items():
        try:
            value = int(get_setting_default(db, key, str(default)))
        except (TypeError, ValueError):
            value = default
        out[name] = min(high, max(low, value))
    return out


# Session lifetime bounds (hours): at least 1 hour, at most 30 days.
SESSION_DURATION_MIN_HOURS = 1
SESSION_DURATION_MAX_HOURS = 720


def default_session_duration_hours() -> int:
    """Factory default: the ACCESS_TOKEN_EXPIRE_MINUTES env value
    expressed in whole hours (60 minutes -> 1), clamped to bounds."""
    from config import ACCESS_TOKEN_EXPIRE_MINUTES

    hours = round(ACCESS_TOKEN_EXPIRE_MINUTES / 60)
    return min(
        SESSION_DURATION_MAX_HOURS,
        max(SESSION_DURATION_MIN_HOURS, hours),
    )


def session_duration_hours(db: Session) -> int:
    """Login-session lifetime in hours, from the admin setting —
    clamped to the validated bounds, factory default when unset or
    unparsable. Read at token-minting time only: changing it never
    extends or shortens tokens that are already issued."""
    try:
        value = int(
            get_setting_default(
                db,
                "session_duration_hours",
                str(default_session_duration_hours()),
            )
        )
    except (TypeError, ValueError):
        value = default_session_duration_hours()
    return min(
        SESSION_DURATION_MAX_HOURS,
        max(SESSION_DURATION_MIN_HOURS, value),
    )


def bruteforce_limits(db: Session) -> tuple[int, int]:
    """(max wrong passwords, ban minutes) for brute-force protection,
    from the admin settings — clamped to the validated ranges, with
    the defaults 5 / 15 when unset or unparsable."""
    try:
        max_attempts = int(get_setting_default(db, "bruteforce_max_attempts", "5"))
    except (TypeError, ValueError):
        max_attempts = 5
    try:
        ban_minutes = int(get_setting_default(db, "bruteforce_ban_minutes", "15"))
    except (TypeError, ValueError):
        ban_minutes = 15
    return (min(100, max(1, max_attempts)), min(1440, max(1, ban_minutes)))


SYSTEM_CURRENCIES = ("toman", "rial")


def system_currency(db: Session) -> str:
    """The system currency ("toman" | "rial", default "toman").

    Product period prices are whole amounts in this currency, stored
    as entered. Changing the setting relabels amounts; it NEVER
    converts stored numbers (see the EDITABLE_VIA_API note)."""
    value = get_setting_default(db, "system_currency", "toman")
    return value if value in SYSTEM_CURRENCIES else "toman"


def notes_enabled(db: Session) -> bool:
    """Whether the product/license notes feature is enabled (v3.0)."""
    return get_setting_default(db, "product_notes_enabled", "on") == "on"


def require_notes_enabled(db: Session, notes) -> None:
    """Reject notes input while the notes feature is disabled (v3.0):
    the backend does not accept/store new notes when the setting is off."""
    if notes not in (None, "") and not notes_enabled(db):
        raise HTTPException(
            status_code=400,
            detail="Product & license notes are disabled in Settings → General",
        )


def update_setting(db: Session, key: str, value: str):
    """Create or update a setting (internal use; the HTTP API allowlists
    keys and validates values before calling this)."""
    setting = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if setting:
        setting.value = value
    else:
        setting = SystemSetting(key=key, value=value)
        db.add(setting)
    db.commit()
    return {"message": f"Setting '{key}' updated successfully"}


def get_all_settings(db: Session) -> dict:
    """Return all settings as a {key: value} dict."""
    settings = db.query(SystemSetting).all()
    return {setting.key: setting.value for setting in settings}
