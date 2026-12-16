"""Pydantic v2 request/response schemas."""
import json
from datetime import date as date_type, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, field_validator

# --- Auth -------------------------------------------------------------------

class LoginRequest(BaseModel):
    email: EmailStr
    password: str
    # v3.0 CAPTCHA (only checked when captcha is enabled server-side):
    # custom models send challenge id + answer; reCAPTCHA sends the token.
    captcha_challenge_id: str | None = None
    captcha_answer: str | None = None
    captcha_token: str | None = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    # v2.3: when the user has TOTP enabled, login returns no JWT yet —
    # instead requires_2fa=true and a short-lived temp_token to exchange
    # for a JWT at POST /api/auth/verify-2fa.
    requires_2fa: bool = False
    temp_token: str | None = None
    # v3.0: which channel the 2FA code uses (totp | email | sms) when
    # requires_2fa is true; the login page shows the matching prompt.
    twofa_channel: str | None = None


def _validate_password_length(password: str) -> str:
    """v3.0.6 (security, L7): bcrypt silently truncates passwords past
    72 BYTES, so two long passwords sharing the first 72 bytes would
    be equivalent. Reject anything over 72 bytes at the boundary
    instead of silently weakening it. (Login does NOT enforce this:
    an account created before this check with a long password must
    still be able to log in with its first-72-bytes equivalent.)"""
    if len(password.encode("utf-8")) > 72:
        raise ValueError("Password must be at most 72 bytes")
    return password


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, description="At least 8 characters")

    @field_validator("password")
    @classmethod
    def _password_length(cls, value: str) -> str:
        return _validate_password_length(value)
    role: str = Field(default="admin", description="admin, manager, support or viewer")


class UserCreateRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)

    @field_validator("password")
    @classmethod
    def _password_length(cls, value: str) -> str:
        return _validate_password_length(value)
    role: str = Field(default="viewer", description="admin, manager, support or viewer")
    # v2.3: link to a custom role row instead of a legacy role name.
    role_id: int | None = None


class ChangePasswordRequest(BaseModel):
    """v3.0.16: change password — the current password must match and
    the new one follows the same policy as registration (8+ chars,
    at most 72 bytes)."""

    current_password: str
    new_password: str = Field(..., min_length=8, description="At least 8 characters")

    @field_validator("new_password")
    @classmethod
    def _password_length(cls, value: str) -> str:
        return _validate_password_length(value)


class ForgotPasswordRequest(BaseModel):
    """v3.0.16: request a reset link. The endpoint always answers 200
    so it never reveals whether the email exists."""

    email: EmailStr


class ResetPasswordRequest(BaseModel):
    """v3.0.16: reset with a single-use token from the emailed link."""

    token: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=8, description="At least 8 characters")

    @field_validator("new_password")
    @classmethod
    def _password_length(cls, value: str) -> str:
        return _validate_password_length(value)


class UserUpdateRequest(BaseModel):
    role: str | None = None
    role_id: int | None = None
    is_active: bool | None = None
    # v2.3 profile fields.
    display_name: str | None = None
    avatar_url: str | None = None
    # v3.0: phone number for SMS 2FA codes / SMS notifications.
    phone: str | None = None
    # Audit fix F1: changing your own phone (PUT /users/me) needs
    # the current password plus a fresh SMS code sent to the NEW
    # number (POST /auth/phone/change/request-code). Both are
    # required only when `phone` actually changes.
    current_password: str | None = None
    phone_code: str | None = None


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    role: str
    role_id: int | None = None
    display_name: str | None = None
    avatar_url: str | None = None
    phone: str | None = None
    totp_enabled: bool = False
    last_login_at: datetime | None = None
    is_active: bool
    created_at: datetime
    # Effective permission list (audit-logs round): the same set
    # user_has_permission() checks — role-row JSON permissions, or
    # the builtin map; ["*"] for admin. Populated by the /users
    # endpoints; the frontend guard reads it from GET /users/me.
    permissions: list[str] = []


# --- API keys ---------------------------------------------------------------






# --- Product groups (v2.2) ------------------------------------------------


class ProductGroupCreateRequest(BaseModel):
    name: str
    slug: str | None = None
    description: str | None = None
    color: str = "#7B6CFF"
    sort_order: int = 0


class ProductGroupUpdateRequest(BaseModel):
    name: str | None = None
    slug: str | None = None
    description: str | None = None
    color: str | None = None
    sort_order: int | None = None


class ProductGroupResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    description: str | None = None
    color: str
    sort_order: int
    product_count: int = 0
    active_product_count: int = 0
    # Derived: active / inactive / empty (see services.product_groups).
    status: str = "empty"
    created_at: datetime
    updated_at: datetime


# --- Blacklist (v2.2) -----------------------------------------------------


class BlacklistCreateRequest(BaseModel):
    type: str = Field(..., description="ip or domain")
    value: str
    reason: str | None = None


class BlacklistResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    type: str
    value: str
    reason: str | None = None
    created_by: str | None = None
    created_at: datetime


# --- Notifications (v2.2) -------------------------------------------------


class NotificationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int | None = None
    title: str
    message: str
    type: str
    link: str | None = None
    is_read: bool
    created_at: datetime


class NotificationsListResponse(BaseModel):
    total: int
    unread: int
    notifications: list[NotificationResponse]


# --- License activations + reissue (v2.2) ---------------------------------




# --- Products (v2.0) ------------------------------------------------------

BILLING_CYCLES = ["monthly", "quarterly", "semiannual", "annual", "biennial", "lifetime"]

# Period cycles: the six billing cycles plus "custom" (duration_days).
PERIOD_CYCLES = BILLING_CYCLES + ["custom"]


class ProductPeriodRequest(BaseModel):
    """One priced period. `price` is a whole amount in the system
    currency (system_currency setting), stored as entered — switching
    the currency setting never converts stored amounts."""

    cycle: str = Field(..., description="monthly|quarterly|semiannual|annual|biennial|lifetime|custom")
    duration_days: int | None = Field(default=None, ge=1, le=36500)
    label: str | None = Field(default=None, max_length=255)
    price: int = Field(default=0, ge=0)
    is_active: bool = True
    sort_order: int = 0


class ProductPeriodResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    product_id: int
    cycle: str
    duration_days: int | None = None
    label: str | None = None
    price: int = 0
    is_active: bool = True
    sort_order: int = 0
    created_at: datetime
    updated_at: datetime


class ProductFileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    product_id: int
    version_label: str
    original_filename: str
    content_type: str | None = None
    size_bytes: int = 0
    uploaded_by: str | None = None
    created_at: datetime


class ProductCreateRequest(BaseModel):
    name: str
    slug: str | None = None
    description: str | None = None
    status: str = "active"
    # Extensible product type; only "license" exists today.
    product_type: str = "license"
    billing_cycles: list[str] = Field(..., description="Non-empty subset of the six cycles")
    webhook_url: str | None = None
    webhook_events: list[str] = Field(default_factory=list)
    webhook_secret: str | None = None
    group_id: int | None = None
    key_prefix: str | None = None
    key_segments: int = Field(default=4, ge=1, le=8)
    key_segment_length: int = Field(default=4, ge=2, le=8)
    # Unique-part character count; when set, keys are
    # "<prefix>-<unique part>" with exactly this many characters.
    license_key_length: int | None = Field(default=None, ge=4, le=64)
    lock_ip: bool = True
    lock_domain: bool = True
    lock_install_path: bool = True
    user_can_view_install_path: bool = False
    # Priced periods (needs the products:pricing permission).
    periods: list[ProductPeriodRequest] | None = None
    max_reissues: int | None = Field(default=None, ge=0)
    # v2.3: per-product license-security overrides (same keys as the
    # global LicenseSecurityConfig); keys present here override global.
    security_overrides: dict | None = None
    # v3.0: admin notes; accepted only when the product_notes_enabled
    # setting is "on" (the service layer enforces this).
    notes: str | None = None


class ProductUpdateRequest(BaseModel):
    name: str | None = None
    slug: str | None = None
    description: str | None = None
    status: str | None = None
    product_type: str | None = None
    billing_cycles: list[str] | None = None
    webhook_url: str | None = None
    webhook_events: list[str] | None = None
    webhook_secret: str | None = None
    group_id: int | None = None
    key_prefix: str | None = None
    key_segments: int | None = Field(default=None, ge=1, le=8)
    key_segment_length: int | None = Field(default=None, ge=2, le=8)
    license_key_length: int | None = Field(default=None, ge=4, le=64)
    lock_ip: bool | None = None
    lock_domain: bool | None = None
    lock_install_path: bool | None = None
    user_can_view_install_path: bool | None = None
    # When sent, replaces ALL periods of the product (products:pricing).
    periods: list[ProductPeriodRequest] | None = None
    max_reissues: int | None = Field(default=None, ge=0)
    security_overrides: dict | None = None
    notes: str | None = None


class ProductResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    description: str | None = None
    status: str
    product_type: str = "license"
    billing_cycles: list[str] = Field(default_factory=list)
    webhook_url: str | None = None
    webhook_events: list[str] = Field(default_factory=list)
    webhook_secret: str | None = None
    group_id: int | None = None
    key_prefix: str | None = None
    key_segments: int = 4
    key_segment_length: int = 4
    license_key_length: int | None = None
    lock_ip: bool = True
    lock_domain: bool = True
    lock_install_path: bool = True
    user_can_view_install_path: bool = False
    # Priced periods; empty for actors without products:pricing
    # (module keys never see prices). period_count/file_count are
    # counts only, safe for every actor.
    periods: list[ProductPeriodResponse] = Field(default_factory=list)
    period_count: int = 0
    file_count: int = 0
    license_count: int = 0
    max_reissues: int | None = None
    security_overrides: dict | None = None
    notes: str | None = None
    created_at: datetime
    updated_at: datetime


# --- Webhooks (v2.0) --------------------------------------------------------


class WebhookDeliveryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    product_id: int | None = None
    event: str
    url: str
    status_code: int | None = None
    success: bool
    response_body: str | None = None
    created_at: datetime


class TestWebhookResponse(BaseModel):
    success: bool
    status_code: int | None = None


# --- Custom languages (v2.0) ------------------------------------------------


class CustomLanguageListItem(BaseModel):
    code: str
    name: str


class CustomLanguageUpsertRequest(BaseModel):
    name: str
    translations: dict = Field(default_factory=dict)


class CustomLanguageResponse(BaseModel):
    code: str
    name: str
    translations: dict = Field(default_factory=dict)


# --- Licenses ---------------------------------------------------------------

def _split_lock_list(value):
    """Accept a comma-separated string or a list for lock fields.

    The frontend sends lock fields as comma-separated strings; the API
    also accepts a JSON list. Normalise both to a list of strings.
    """
    if value is None:
        return None
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    return value


class LicenseCreateRequest(BaseModel):
    key: str | None = Field(
        default=None, description="License key; generated server-side when omitted"
    )
    product: str | None = Field(
        default=None,
        description="Legacy product name; filled from the product when product_id is given",
    )
    product_id: int | None = None
    billing_cycle: str | None = Field(
        default=None,
        description="Required with product_id; one of the product's cycles",
    )
    allowed_domains: list[str] | None = None
    allowed_ips: list[str] | None = None
    install_path: str | None = None
    owner_email: EmailStr | None = None
    status: str = Field(default="active", description="active / inactive / revoked")
    expires_in_days: int | None = Field(default=None, description="Days until expiry")
    max_activations: int = Field(default=1, ge=1)
    # v3.0: admin notes; accepted only when product_notes_enabled is "on".
    notes: str | None = None

    @field_validator("allowed_domains", "allowed_ips", mode="before")
    @classmethod
    def _split_lock_fields(cls, value):
        return _split_lock_list(value)


class LicenseUpdateRequest(BaseModel):
    product: str | None = None
    product_id: int | None = None
    billing_cycle: str | None = None
    allowed_domains: list[str] | None = None
    allowed_ips: list[str] | None = None
    install_path: str | None = None
    owner_email: EmailStr | None = None
    status: str | None = None
    expires_in_days: int | None = None
    max_activations: int | None = Field(default=None, ge=1)
    notes: str | None = None

    @field_validator("allowed_domains", "allowed_ips", mode="before")
    @classmethod
    def _split_lock_fields(cls, value):
        return _split_lock_list(value)


class LicenseRenewRequest(BaseModel):
    extend_days: int | None = Field(
        default=None,
        gt=0,
        description="Days to extend by; when omitted the license's billing_cycle decides",
    )


class LicenseValidateRequest(BaseModel):
    key: str
    domain: str | None = None
    ip: str | None = None
    install_path: str | None = None



class LicenseValidateInfo(BaseModel):
    """The only license fields the PUBLIC validate endpoint returns
    (v3.0.6, security M2): status + expiry + activation counts are what
    modules actually use (e.g. the WooCommerce "My Licenses" page).
    owner_email, notes, allowed_domains, allowed_ips, install_path and
    the key itself never leave the server through this unauthenticated
    endpoint."""

    product: str
    product_id: int | None = None
    billing_cycle: str | None = None
    status: str
    expires_at: datetime | None = None
    max_activations: int
    activations: int


class LicenseValidateResponse(BaseModel):
    valid: bool
    detail: str
    license: LicenseValidateInfo | None = None
    # v2.3 lenient mode: valid but with a grace warning (e.g. a lock
    # mismatch that was allowed through in lenient mode).
    grace: bool = False
    warnings: list[str] = Field(default_factory=list)


# --- Settings ---------------------------------------------------------------

class SystemSettingRequest(BaseModel):
    key: str
    value: str


class SystemSettingResponse(BaseModel):
    key: str
    value: str


# --- Dashboard / system -----------------------------------------------------

class DashboardTicketItem(BaseModel):
    """One awaiting-reply ticket row for the Support widget. Only
    filled when the caller holds tickets:read (see routers/dashboard)."""

    id: int
    subject: str
    status: str
    last_reply_at: datetime | None = None
    created_at: datetime | None = None


class DashboardCustomerItem(BaseModel):
    """One recent-customer row for the ClientActivity widget. Only
    filled when the caller holds customers:read. No last-login field
    exists on Customer, so created_at (registration) is the honest
    timestamp shown."""

    id: int
    name: str
    company_name: str | None = None
    status: str = "active"
    created_at: datetime | None = None


class DashboardSummaryResponse(BaseModel):
    usersCount: int
    productsCount: int
    customersCount: int = 0
    ordersCount: int = 0
    activeServicesCount: int = 0
    pendingTicketsCount: int = 0
    # WHMCS-style dashboard widgets (2026-12-16), real aggregates.
    billingToday: int = 0
    billingMonth: int = 0
    billingYear: int = 0
    billingTotal: int = 0
    currency: str = "toman"
    ticketsAwaitingReply: int = 0
    ticketsAssignedToMe: int = 0
    activeCustomersCount: int = 0
    onlineCustomersLastHour: int | None = None
    invoicesCreatedCount: int = 0
    # Dariush widgets (2026-12-16): zebra lists. The lists stay
    # empty unless the caller holds the page permission
    # (tickets:read / customers:read) — counts alone never leak rows.
    recentTickets: list[DashboardTicketItem] = []
    recentCustomers: list[DashboardCustomerItem] = []


class DashboardOverviewPoint(BaseModel):
    label: str
    orders: int = 0
    services: int = 0
    income: int = 0


class DashboardOverviewResponse(BaseModel):
    period: str
    currency: str = "toman"
    points: list[DashboardOverviewPoint] = []


class DashboardAutomationMetric(BaseModel):
    key: str
    today: int = 0
    series: list[int] = []


class DashboardAutomationResponse(BaseModel):
    metrics: list[DashboardAutomationMetric] = []
    last_activity_at: datetime | None = None


class TodoCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("title must not be blank")
        return value


class TodoUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    done: bool | None = None

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("title must not be blank")
        return value


class TodoResponse(BaseModel):
    id: int
    title: str
    done: bool = False
    created_at: datetime | None = None
    updated_at: datetime | None = None




class SystemInfoResponse(BaseModel):
    version: str
    lastUpdated: str
    # v3.0: the admin-configured panel domain ("" when unset).
    panel_domain: str = ""
    # v3.0.2: full stack, all live runtime values (see
    # routers/system.py get_system_info) — never hardcoded.
    python_version: str = "unknown"
    fastapi_version: str = "unknown"
    sqlalchemy_version: str = "unknown"
    pydantic_version: str = "unknown"
    database_engine: str = "unknown"
    database_version: str = "unknown"
    os: str = "unknown"


class MaintenanceStatusResponse(BaseModel):
    enabled: bool
    message: str


class CaptchaPublicConfigResponse(BaseModel):
    type: str
    model: str
    site_key: str
    v3_threshold: float
    secret_configured: bool


class CaptchaChallengeResponse(BaseModel):
    challenge_id: str
    model: str
    prompt: str
    display: str


class CaptchaAdminConfigRequest(BaseModel):
    type: str | None = None
    model: str | None = None
    site_key: str | None = None
    # Empty string keeps the stored secret; "__CLEAR__" removes it.
    secret_key: str | None = None
    v3_threshold: float | None = None


class CheckUpdatesResponse(BaseModel):
    updateAvailable: bool
    currentVersion: str
    latestVersion: str


class UpdateCheckResponse(BaseModel):
    """Live GitHub release check (v2.2)."""

    current_version: str
    latest_version: str | None = None
    update_available: bool = False
    release_url: str | None = None
    release_notes: str | None = None
    published_at: str | None = None
    error: str | None = None


class StageUpdateResponse(BaseModel):
    """Result of staging a release tarball (v2.2)."""

    staged: bool
    version: str | None = None
    file: str | None = None
    next_step: str
    auto_applied: bool = False


class UpdateStatusResponse(BaseModel):
    """Live state of the background update job (v3.0.14): the About
    page's update popup polls this while the job runs."""

    status: str
    progress: int = 0
    version: str | None = None
    message: str | None = None
    error: str | None = None
    auto_applied: bool = False
    next_step: str | None = None


class UpdateStartRequest(BaseModel):
    """Start the background update job. `apply` is the admin's explicit
    click in the update popup: it runs the apply script even when
    LMP_ALLOW_SELF_UPDATE is off — the click itself is the opt-in."""

    apply: bool = False




class MessageResponse(BaseModel):
    message: str


# --- Audit log (v2.1) -------------------------------------------------------


class AuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    actor_email: str
    action: str
    entity: str
    entity_id: str | None = None
    details: dict | None = None
    result: str = "success"
    created_at: datetime

    @field_validator("details", mode="before")
    @classmethod
    def _parse_details(cls, value):
        # Stored as a JSON string in the database (or NULL).
        if isinstance(value, str):
            try:
                return json.loads(value)
            except ValueError:
                return None
        return value


# --- Roles (v2.3) -----------------------------------------------------------

class RoleCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    slug: str | None = None
    description: str | None = None
    permissions: list[str] = Field(default_factory=list)


class RoleUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = None
    permissions: list[str] | None = None


class RoleResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    description: str | None = None
    permissions: list[str] = Field(default_factory=list)
    is_builtin: bool = False
    users_count: int = 0
    created_at: datetime
    updated_at: datetime


# --- Two-factor authentication (v2.3) --------------------------------------

class TwoFASetupResponse(BaseModel):
    # v3.0.14: totp setup returns secret/otpauth_url/qr_data_url;
    # email/sms setup returns channel/code_sent/destination instead
    # (no TOTP secret is created for those channels).
    secret: str | None = None
    otpauth_url: str | None = None
    qr_data_url: str | None = None
    channel: str = "totp"
    code_sent: bool = False
    destination: str | None = None


class TwoFAResendResponse(BaseModel):
    sent: bool = True


class TwoFAResendLoginRequest(BaseModel):
    temp_token: str


class TwoFAVerifyRequest(BaseModel):
    code: str = Field(..., min_length=6, max_length=8)


class TwoFADisableRequest(BaseModel):
    password: str
    code: str = Field(..., min_length=6, max_length=8)


class TwoFAStatusResponse(BaseModel):
    enabled: bool
    backup_codes_remaining: int = 0
    # v3.0: the channel codes are delivered on (totp | email | sms).
    channel: str = "totp"


class TwoFALoginRequest(BaseModel):
    temp_token: str
    code: str = Field(..., min_length=6, max_length=8)


class TwoFABackupCodesResponse(BaseModel):
    backup_codes: list[str]


# --- Social login + phone login (v3.0.14) -----------------------------------

class TelegramLoginRequest(BaseModel):
    """Telegram Login Widget payload (id is the Telegram user id)."""

    id: int
    first_name: str
    last_name: str | None = None
    username: str | None = None
    photo_url: str | None = None
    auth_date: int
    hash: str
    # Audit fix F2: linking a Telegram account (POST /telegram/link)
    # needs the current password as a step-up. Ignored on login.
    current_password: str | None = None


class SocialCodeRequest(BaseModel):
    """OAuth authorization-code exchange (Google / GitHub)."""

    code: str
    redirect_uri: str
    # Audit fix F2: linking a Google/GitHub account needs the
    # current password as a step-up. Ignored on login.
    current_password: str | None = None


class SocialConfigResponse(BaseModel):
    """Public social-login config: client IDs + bot username + the
    bot's numeric id ONLY — never secrets or tokens. The bot id is
    the public numeric prefix of the bot token; the frontend needs
    it for Telegram.Login.auth (v3.0.15, no widget iframe)."""

    telegram_bot_username: str | None = None
    telegram_bot_id: int | None = None
    google_client_id: str | None = None
    github_client_id: str | None = None


class BrandingResponse(BaseModel):
    """Public branding: the panel's display name + logo URLs ONLY —
    no secrets, no other settings. The login page reads this without
    auth (v3.0.17: GET /settings needs auth, so the login page could
    never show a custom name/logo in real mode). Two logos (v3.0.17):
    one per theme; logo_url stays as the shared fallback. Per-language
    display names (v3.0.20): site_name_fa shows only when the UI
    language is Persian, site_name_en in every other language."""

    site_name: str = "License Manager Pro"
    site_name_fa: str = "لایسنس منیجر پرو"
    site_name_en: str = "LicenseManagerPro"
    logo_url: str = "./logo.svg"
    logo_url_light: str = ""
    logo_url_dark: str = ""
    # Meta description (Next.js migration, 2026-12-13): the admin-set
    # <meta name="description"> content; empty in storage reads back
    # as the factory default (see routers/auth.py branding()).
    site_meta_description: str = (
        "License Manager Pro - product license verification and admin panel"
    )


class SocialLinksResponse(BaseModel):
    telegram_linked: bool = False
    google_linked: bool = False
    github_linked: bool = False


class LinkedResponse(BaseModel):
    linked: bool


class PhoneRequestCodeRequest(BaseModel):
    phone: str


class PhoneChangeRequestCodeRequest(BaseModel):
    """Audit fix F1: request an SMS verification code for a NEW phone
    number before changing it (PUT /users/me with phone_code)."""

    phone: str


class PhoneVerifyRequest(BaseModel):
    phone: str
    # 5–8: the login-SMS code length is configurable
    # (login_sms_code_length, default 6); verification is an
    # exact-match check and accepts whatever length was generated.
    code: str = Field(..., min_length=5, max_length=8)


class PhoneCodeResponse(BaseModel):
    sent: bool = True
    destination: str | None = None
    # Seconds until the code expires — the real code TTL
    # (login_sms_code_ttl_seconds setting, default 300). Old clients
    # ignore the new fields.
    expires_in: int = 300
    # The configured code length (login_sms_code_length, default 6).
    code_length: int = 6
    # Resend cooldown for this phone (login_sms_resend_cooldown_seconds,
    # default 60): the frontend disables resend until it elapses.
    resend_cooldown_seconds: int = 60
    # Resends left in this cycle (max_resends − resend_count AFTER
    # this send). 0 means the next resend attempt will block.
    resends_remaining: int = 3


# --- License security (v2.3) ------------------------------------------------

class LicenseSecurityConfig(BaseModel):
    strictness: str = Field(default="strict", description="strict | lenient")
    enforce_domain_lock: bool = True
    enforce_ip_lock: bool = True
    enforce_install_path_lock: bool = True
    enforce_activation_limit: bool = True
    missing_lock_behavior: str = Field(
        default="deny", description="deny | allow"
    )


class LicenseSecurityUpdateRequest(BaseModel):
    """Partial update: only the keys sent are changed; the rest keep
    their stored values. Invalid values are ignored (never open a hole)."""

    strictness: str | None = None
    enforce_domain_lock: bool | None = None
    enforce_ip_lock: bool | None = None
    enforce_install_path_lock: bool | None = None
    enforce_activation_limit: bool | None = None
    missing_lock_behavior: str | None = None


# --- Global search (v2.3) ---------------------------------------------------

class SearchResultItem(BaseModel):
    type: str  # license | product | user
    id: int
    title: str
    subtitle: str | None = None
    link: str


class SearchResponse(BaseModel):
    products: list[SearchResultItem] = Field(default_factory=list)
    users: list[SearchResultItem] = Field(default_factory=list)


# --- Per-user preferences (v2.3) --------------------------------------------

class UserPreferencesPutRequest(BaseModel):
    key: str = Field(..., min_length=1, max_length=100)
    # v3.0.35: most values are dicts (theme, dashboard layout), but the
    # calendar-system preference is a plain string ("jalali" |
    # "gregorian" | "hijri") — the same shape the header popover has
    # always sent for its legacy "calendar" key. (Before this change
    # the `dict` type 422'd every string-valued preference PUT, so the
    # popover's per-admin persist silently never worked on the real
    # backend — only localStorage held the choice. Per-key validation
    # in routers/users.py still guards the values that have one.)
    value: Any = Field(default_factory=dict)


class UserPreferencesResponse(BaseModel):
    preferences: dict = Field(default_factory=dict)


# --- Dashboard extras (v2.3) ------------------------------------------------

class WebhookStatsResponse(BaseModel):
    total: int = 0
    success: int = 0
    failed: int = 0
    success_rate: float = 0.0
    by_event: dict = Field(default_factory=dict)


# --- Custom calendar events (v3.0.23) ---------------------------------------

class CalendarEventCreateRequest(BaseModel):
    # Pydantic parses "YYYY-MM-DD" into a real date and rejects
    # impossible ones (2026-02-30, "not-a-date") with a 422.
    date: date_type
    title: str = Field(..., min_length=1, max_length=200)
    description: str | None = None

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str) -> str:
        """A title of only whitespace is an empty title."""
        if not value.strip():
            raise ValueError("title must not be blank")
        return value


class CalendarEventUpdateRequest(BaseModel):
    date: date_type | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, value: str | None) -> str | None:
        """A title of only whitespace is an empty title."""
        if value is not None and not value.strip():
            raise ValueError("title must not be blank")
        return value


class CalendarEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    date: date_type
    title: str
    description: str | None = None


# --- Customers (کاربران, Reza 2026-12-15) -----------------------------------
# Customers are natural persons managed by admins — DISTINCT from
# User (admin-panel logins, مدیران). birth_date travels as a Gregorian
# ISO date; the frontend DatePicker shows/enters it in Shamsi.

class CustomerGroupCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    discount_percent: float = Field(default=0, ge=0, le=100)
    official_invoice_allowed: bool = True


class CustomerGroupUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    discount_percent: float | None = Field(default=None, ge=0, le=100)
    official_invoice_allowed: bool | None = None


class CustomerGroupResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None = None
    customers_count: int = 0
    discount_percent: float = 0
    official_invoice_allowed: bool = True
    created_at: datetime | None = None
    updated_at: datetime | None = None


class _CustomerFields(BaseModel):
    full_name: str | None = Field(default=None, max_length=255)
    father_name: str | None = Field(default=None, max_length=255)
    birth_date: date_type | None = None
    email: str | None = Field(default=None, max_length=255)
    mobile: str | None = Field(default=None, max_length=32)
    national_code: str | None = Field(default=None, max_length=32)
    # natural (حقیقی) | legal (حقوقی); for legal customers the
    # natural-person fields are the company representative.
    customer_type: str | None = Field(default=None, max_length=20)
    legal_national_code: str | None = Field(default=None, max_length=32)
    economic_code: str | None = Field(default=None, max_length=32)
    company_name: str | None = Field(default=None, max_length=255)
    company_register_number: str | None = Field(default=None, max_length=64)
    company_register_date: str | None = Field(default=None, max_length=64)
    company_registration_unit: str | None = Field(default=None, max_length=255)
    company_type: str | None = Field(default=None, max_length=128)
    company_state: str | None = Field(default=None, max_length=128)
    company_address: str | None = Field(default=None, max_length=4000)
    company_total_stock: str | None = Field(default=None, max_length=128)
    company_signature_authority: str | None = Field(default=None, max_length=4000)
    company_province: str | None = Field(default=None, max_length=255)
    company_city: str | None = Field(default=None, max_length=255)
    company_postal_code: str | None = Field(default=None, max_length=32)
    company_checked_at: datetime | None = None
    status: str | None = Field(default=None, max_length=32)
    group_id: int | None = None
    postal_code: str | None = Field(default=None, max_length=32)
    province: str | None = Field(default=None, max_length=255)
    county: str | None = Field(default=None, max_length=255)
    city: str | None = Field(default=None, max_length=255)
    village: str | None = Field(default=None, max_length=255)
    district: str | None = Field(default=None, max_length=255)
    street: str | None = Field(default=None, max_length=512)
    plaque: str | None = Field(default=None, max_length=64)
    floor: str | None = Field(default=None, max_length=64)
    address: str | None = Field(default=None, max_length=4000)
    # Placeholder per-customer permission flags (Reza defines the
    # real set later): a flat {flag: bool} object.
    permissions: dict[str, bool] | None = None
    notes: str | None = Field(default=None, max_length=4000)
    official_invoice_allowed: bool | None = None


class CustomerCreateRequest(_CustomerFields):
    full_name: str = Field(..., min_length=1, max_length=255)
    # Optional initial password for the future customer area
    # (hashed server-side, never returned).
    password: str | None = Field(default=None, min_length=8)

    @field_validator("password")
    @classmethod
    def _password_length(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _validate_password_length(value)


class CustomerUpdateRequest(_CustomerFields):
    pass


class CustomerResponse(BaseModel):
    """Rich customer detail (list rows use the same shape). Secrets
    (password hash, TOTP secret, pending codes) are NEVER included."""

    id: int
    full_name: str
    father_name: str | None = None
    birth_date: date_type | None = None
    age: int | None = None
    email: str | None = None
    mobile: str | None = None
    national_code: str | None = None
    customer_type: str = "natural"
    legal_national_code: str | None = None
    economic_code: str | None = None
    company_name: str | None = None
    company_register_number: str | None = None
    company_register_date: str | None = None
    company_registration_unit: str | None = None
    company_type: str | None = None
    company_state: str | None = None
    company_address: str | None = None
    company_total_stock: str | None = None
    company_signature_authority: str | None = None
    company_province: str | None = None
    company_city: str | None = None
    company_postal_code: str | None = None
    company_checked_at: datetime | None = None
    status: str = "active"
    group_id: int | None = None
    group_name: str | None = None
    official_invoice_allowed: bool | None = None
    postal_code: str | None = None
    province: str | None = None
    county: str | None = None
    city: str | None = None
    village: str | None = None
    district: str | None = None
    street: str | None = None
    plaque: str | None = None
    floor: str | None = None
    address: str | None = None
    permissions: dict = Field(default_factory=dict)
    notes: str | None = None
    has_password: bool = False
    totp_enabled: bool = False
    backup_codes_remaining: int = 0
    mobile_verified: bool = False
    mobile_verified_at: datetime | None = None
    shahkar_status: str = "not_checked"
    shahkar_matched: bool | None = None
    shahkar_checked_at: datetime | None = None
    shahkar_message: str | None = None
    email_verified: bool = False
    email_verified_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class CustomerPasswordRequest(BaseModel):
    new_password: str = Field(..., min_length=8)

    @field_validator("new_password")
    @classmethod
    def _password_length(cls, value: str) -> str:
        return _validate_password_length(value)


class CustomerCodeRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=128)


class CustomerLegalLookupRequest(BaseModel):
    legal_national_code: str = Field(..., min_length=1, max_length=32)


class CustomerPostalLookupRequest(BaseModel):
    postal_code: str = Field(..., min_length=1, max_length=32)

# --- Support departments + tickets (tickets round, 2026-12-15) -------------



TicketStatus = Literal["open", "in_progress", "answered", "closed"]
TicketPriority = Literal["low", "medium", "high", "urgent"]


class DepartmentCreateRequest(BaseModel):
    name_fa: str = Field(..., min_length=1, max_length=255)
    name_en: str = Field(..., min_length=1, max_length=255)
    description_fa: str | None = Field(default=None, max_length=2000)
    description_en: str | None = Field(default=None, max_length=2000)
    is_active: bool = True
    sort_order: int = 0
    default_priority: TicketPriority = "medium"


class DepartmentUpdateRequest(BaseModel):
    name_fa: str | None = Field(default=None, min_length=1, max_length=255)
    name_en: str | None = Field(default=None, min_length=1, max_length=255)
    description_fa: str | None = Field(default=None, max_length=2000)
    description_en: str | None = Field(default=None, max_length=2000)
    is_active: bool | None = None
    sort_order: int | None = None
    default_priority: TicketPriority | None = None


class DepartmentResponse(BaseModel):
    id: int
    name_fa: str
    name_en: str
    description_fa: str | None = None
    description_en: str | None = None
    is_active: bool
    sort_order: int
    default_priority: str
    ticket_count: int = 0
    open_ticket_count: int = 0
    created_at: datetime
    updated_at: datetime


class TicketCreateRequest(BaseModel):
    subject: str = Field(..., min_length=1, max_length=255)
    message: str = Field(..., min_length=1, max_length=10000)
    department_id: int | None = None
    # Loose customer reference + snapshots (customers entity is built
    # separately; the integrator wires the selector to it later).
    customer_id: int | None = None
    customer_name: str | None = Field(default=None, max_length=255)
    customer_mobile: str | None = Field(default=None, max_length=32)
    customer_email: EmailStr | None = None
    # None = the department's default priority (or medium).
    priority: TicketPriority | None = None
    assignee_id: int | None = None
    notify_sms: bool = False
    notify_email: bool = False


class TicketUpdateRequest(BaseModel):
    subject: str | None = Field(default=None, min_length=1, max_length=255)
    department_id: int | None = None
    priority: TicketPriority | None = None
    status: TicketStatus | None = None
    # assignee_id uses exclude_unset semantics in the service: an
    # explicit null unassigns, an absent field leaves it unchanged.
    assignee_id: int | None = None
    customer_id: int | None = None
    customer_name: str | None = Field(default=None, max_length=255)
    customer_mobile: str | None = Field(default=None, max_length=32)
    customer_email: EmailStr | None = None


class TicketReplyRequest(BaseModel):
    body: str = Field(..., min_length=1, max_length=10000)
    is_internal_note: bool = False
    notify_sms: bool = False
    notify_email: bool = False


class TicketAttachmentResponse(BaseModel):
    id: int
    ticket_id: int
    message_id: int | None = None
    filename: str
    content_type: str | None = None
    size_bytes: int
    created_at: datetime


class TicketMessageResponse(BaseModel):
    id: int
    ticket_id: int
    author_type: str
    author_id: int | None = None
    author_name: str | None = None
    body: str
    is_internal_note: bool
    notification_status: str | None = None
    attachments: list[TicketAttachmentResponse] = []
    created_at: datetime


class TicketResponse(BaseModel):
    id: int
    subject: str
    department_id: int | None = None
    department_name_fa: str | None = None
    department_name_en: str | None = None
    customer_id: int | None = None
    customer_name: str | None = None
    customer_mobile: str | None = None
    customer_email: str | None = None
    status: str
    priority: str
    assignee_id: int | None = None
    assignee_name: str | None = None
    created_by_id: int | None = None
    created_by_name: str | None = None
    source: str
    admin_unread: bool
    customer_unread: bool
    message_count: int = 0
    attachment_count: int = 0
    last_reply_at: datetime | None = None
    last_reply_by: str | None = None
    closed_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class TicketDetailResponse(TicketResponse):
    messages: list[TicketMessageResponse] = []
    attachments: list[TicketAttachmentResponse] = []


class TicketStatsResponse(BaseModel):
    total: int
    open: int
    in_progress: int
    answered: int
    closed: int
    closed_today: int
    created_today: int
    unread: int
    unassigned: int
    urgent_open: int


class TicketAssigneeResponse(BaseModel):
    id: int
    name: str
    email: str


# --- Finance: orders / invoices / transactions (2026-12-15) -------------

class FinanceItemRequest(BaseModel):
    product_id: int | None = None
    period_id: int | None = None
    product_name: str | None = Field(default=None, max_length=255)
    period_label: str | None = Field(default=None, max_length=255)
    quantity: int = Field(default=1, ge=1, le=10000)
    unit_price: int | None = Field(default=None, ge=0)


class OrderCreateRequest(BaseModel):
    customer_id: int
    items: list[FinanceItemRequest] = Field(default_factory=list)
    discount_percent: float | None = Field(default=None, ge=0, le=100)
    notes: str | None = Field(default=None, max_length=4000)
    status: str | None = Field(default=None, max_length=32)


class OrderUpdateRequest(BaseModel):
    items: list[FinanceItemRequest] | None = None
    discount_percent: float | None = Field(default=None, ge=0, le=100)
    notes: str | None = Field(default=None, max_length=4000)
    status: str | None = Field(default=None, max_length=32)


class InvoiceCreateRequest(BaseModel):
    order_id: int | None = None
    customer_id: int | None = None
    kind: str = Field(default="general", max_length=32)
    items: list[FinanceItemRequest] | None = None
    discount_percent: float | None = Field(default=None, ge=0, le=100)
    vat_percent: float | None = Field(default=None, ge=0, le=100)
    notes: str | None = Field(default=None, max_length=4000)
    validity_days: int | None = Field(default=None, ge=1, le=365)


class InvoiceUpdateRequest(BaseModel):
    status: str | None = Field(default=None, max_length=32)
    notes: str | None = Field(default=None, max_length=4000)


class TransactionCreateRequest(BaseModel):
    kind: str = Field(default="income", max_length=32)
    amount: int = Field(..., ge=0)
    customer_id: int | None = None
    order_id: int | None = None
    invoice_id: int | None = None
    method: str | None = Field(default=None, max_length=64)
    reference: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
    occurred_at: datetime | None = None
