"""SQLAlchemy 2.x models."""
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database import Base, utcnow


def _utcnow():
    return utcnow()


class Role(Base):
    """A user role (v2.3): a named set of permissions.

    Built-in roles (admin/manager/support/viewer) are seeded at startup
    and protected from deletion/renaming. Custom roles carry any subset
    of the permission keys listed in utils/permissions.ALL_PERMISSIONS.
    Users reference a role by role_id; the legacy `User.role` string is
    kept in sync for backward compatibility.
    """

    __tablename__ = "roles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    slug: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # JSON list stored as text, e.g. ["licenses:create", "products:write"].
    # ["*"] means every permission.
    permissions: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    is_builtin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class UserSetting(Base):
    """Per-user preferences (v2.3): theme, custom theme, dashboard layout,
    calendar system (v3.0.35: "calendar_system", jalali | gregorian |
    hijri, default jalali — shared by the header popover, the
    date-field picker and Settings > General).

    One row per (user_id, key); value is JSON stored as text.
    """

    __tablename__ = "user_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    key: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    value: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class User(Base):
    """Application user (admin panel login)."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(50), default="user", nullable=False)
    # Custom-role link (v2.3); NULL means "use the legacy role string".
    role_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("roles.id", ondelete="SET NULL"), nullable=True
    )
    role_row: Mapped["Role | None"] = relationship(
        "Role", foreign_keys=[role_id], lazy="joined"
    )
    # Profile (v2.3).
    display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # v3.0.13 fix: a phone photo is 100KB-2MB as a data URL, but plain
    # MySQL TEXT holds only 64KB, so saving an avatar 500'd at commit
    # ("Data too long for column 'avatar_url'"). Text(16777215) renders
    # MEDIUMTEXT on MySQL (16MB) and plain TEXT on SQLite.
    avatar_url: Mapped[str | None] = mapped_column(Text(16777215), nullable=True)
    # Phone number (v3.0): used for SMS 2FA codes and SMS notifications.
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Social login links (v3.0.14): provider user IDs, linked explicitly
    # by the user (Settings → Linked accounts). Login matches by
    # provider ID ONLY — never by email. Nullable + unique + indexed.
    telegram_id: Mapped[str | None] = mapped_column(
        String(64), unique=True, index=True, nullable=True
    )
    google_id: Mapped[str | None] = mapped_column(
        String(128), unique=True, index=True, nullable=True
    )
    github_id: Mapped[str | None] = mapped_column(
        String(64), unique=True, index=True, nullable=True
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # TOTP two-factor authentication (v2.3): base32 secret (encrypted at
    # rest is out of scope for this release; it lives only in the DB),
    # enabled flag, and bcrypt hashes of one-time backup codes
    # (audit fix D#9: was unsalted SHA-256; legacy SHA-256 hashes
    # still verify once, see services.twofa).
    totp_secret: Mapped[str | None] = mapped_column(String(255), nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    backup_codes: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    # JWT revocation (audit fix F3): every access token carries this
    # version; bumping it (password change/reset, role change,
    # logout) invalidates all previously issued tokens. Added to
    # pre-existing databases by database.ensure_schema (same
    # no-Alembic pattern as every other column).
    token_version: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # v2.3 TOTP replay protection: the last accepted code + when it was
    # used. A code equal to this one within its validity window is
    # rejected (a code may only ever authenticate once).
    totp_last_code: Mapped[str | None] = mapped_column(String(8), nullable=True)
    totp_last_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)


class Product(Base):
    """A sellable product; licenses link to it (v2.0)."""

    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(50), default="active", nullable=False
    )  # active / inactive
    # JSON lists stored as text: e.g. ["monthly", "annual"].
    billing_cycles: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    webhook_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    webhook_events: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    webhook_secret: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Product group (v2.2); NULL means "ungrouped".
    group_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("product_groups.id", ondelete="SET NULL"), nullable=True
    )
    # Per-product key generator (v2.2, from competitor research): keys are
    # "<prefix>-XXXX-XXXX-..." with key_segments chunks of
    # key_segment_length chars. Empty prefix keeps the legacy "XXXX-..." form.
    key_prefix: Mapped[str | None] = mapped_column(String(50), nullable=True)
    key_segments: Mapped[int] = mapped_column(Integer, default=4, nullable=False)
    key_segment_length: Mapped[int] = mapped_column(Integer, default=4, nullable=False)
    # Max times a license of this product may be reissued (v2.2); NULL = unlimited.
    max_reissues: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Admin notes on the product (v3.0); gated by the
    # `product_notes_enabled` setting — NULL when notes are disabled.
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Per-product license-security overrides (v2.3): JSON object with the
    # same keys as the global `license_security` setting; any key present
    # here overrides the global value for this product. NULL = use global.
    security_overrides: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    licenses: Mapped[list["License"]] = relationship(
        "License", back_populates="product_obj"
    )
    webhook_deliveries: Mapped[list["WebhookDelivery"]] = relationship(
        "WebhookDelivery", back_populates="product"
    )
    group: Mapped["ProductGroup | None"] = relationship(
        "ProductGroup", back_populates="products"
    )


class ProductGroup(Base):
    """A group of products (v2.2), e.g. "Hosting", "SaaS tools"."""

    __tablename__ = "product_groups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    color: Mapped[str] = mapped_column(String(10), default="#7B6CFF", nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    products: Mapped[list["Product"]] = relationship(
        "Product", back_populates="group"
    )


class BlacklistEntry(Base):
    """A blocked IP (exact or CIDR) or domain (exact or subdomain) (v2.2).

    Blacklisted values can never validate a license or pass an API-key
    check, whatever else they present.
    """

    __tablename__ = "blacklist"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    type: Mapped[str] = mapped_column(String(20), nullable=False)  # "ip" | "domain"
    value: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)


class Notification(Base):
    """An in-app notification (v2.2).

    user_id NULL means "all admins"; otherwise the notification belongs to
    one user. The bell in the topbar shows unread notifications.
    """

    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    type: Mapped[str] = mapped_column(
        String(20), default="info", nullable=False
    )  # info / success / warning / error
    link: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)


class CustomCalendarEvent(Base):
    """A custom calendar event (v3.0.23), owned by one admin.

    The header calendar shows these alongside the built-in occasions;
    each admin sees only their own events. New tables are created by
    create_all() at startup (this project has no Alembic — see
    database.ensure_schema); on an existing database the table is
    created the same way, since ensure_schema only has to add columns
    to tables that already exist.
    """

    __tablename__ = "custom_calendar_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    admin_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class LicenseActivation(Base):
    """One activation instance of a license (v2.2, Keygen-style).

    A fingerprint identifies one machine/install (domain, IP or install
    path, whichever the client sends). Deactivating one instance frees one
    activation slot without touching the others.
    """

    __tablename__ = "license_activations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    license_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("licenses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    fingerprint: Mapped[str] = mapped_column(String(512), nullable=False)
    label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)


class WebhookDelivery(Base):
    """One recorded attempt to POST a webhook event to a product URL."""

    __tablename__ = "webhook_deliveries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    product_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="SET NULL"), nullable=True
    )
    event: Mapped[str] = mapped_column(String(255), nullable=False)
    url: Mapped[str] = mapped_column(String(1024), nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    success: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    response_body: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)

    product: Mapped[Product | None] = relationship(
        "Product", back_populates="webhook_deliveries"
    )


class CustomLanguage(Base):
    """A user-added language (code + full translation map).

    Built-in languages (en/fa) live in the frontend, not in this table.
    """

    __tablename__ = "custom_languages"

    code: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    # JSON object stored as text: {key: value, ...}.
    translations: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class ApiKey(Base):
    """API key with access rights and optional restrictions.

    v2.3 security: the secret itself is NEVER stored. ``key_hash`` holds
    the HMAC-SHA256 hex of the secret, peppered with SECRET_KEY (audit
    fix D#10), looked up on every use; ``key`` holds
    only the display prefix (e.g. "lmp_a1b2c3d4") so lists never leak a
    usable secret. The plaintext secret is returned ONCE, at creation
    (and rotation), in the ``plain_key`` response field. Pre-v2.3 rows
    (plaintext in ``key``) are migrated on startup by
    services.api_keys.migrate_api_key_hashes: hash, then replace ``key``
    with the prefix.
    """

    __tablename__ = "api_keys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    key: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    # HMAC-SHA256 hex of the secret (audit fix D#10), peppered with
    # SECRET_KEY; NULL only until the startup migration runs.
    key_hash: Mapped[str | None] = mapped_column(String(64), unique=True, index=True, nullable=True)
    # v2.3 scopes: JSON list, e.g. ["module"]. Empty = legacy full key
    # (governed by access_rights only). "module" = module preset.
    scopes: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    # v2.3: when true, calls with this key must carry X-LMP-Timestamp +
    # X-LMP-Signature (HMAC-SHA256 over method+path+timestamp+body hash).
    require_signed_requests: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Last time an expiry warning notification was sent for this key
    # (dedup: at most one warning per day).
    expiry_warned_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    access_rights: Mapped[str] = mapped_column(Text, nullable=False)  # comma-separated
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    associated_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    associated_domain: Mapped[str | None] = mapped_column(String(255), nullable=True)
    associated_directory: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # True when the key is single-use; consumed is set on first successful use.
    single_use: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    consumed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)

    usage_logs: Mapped[list["ApiUsageLog"]] = relationship(
        "ApiUsageLog", back_populates="api_key", cascade="all, delete-orphan"
    )


class ApiUsageLog(Base):
    """Per-day request counter for one API key (date, not datetime)."""

    __tablename__ = "api_usage_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    api_key_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("api_keys.id", ondelete="CASCADE"), nullable=False
    )
    date: Mapped[date] = mapped_column(Date, default=date.today, nullable=False)
    request_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    api_key: Mapped[ApiKey] = relationship("ApiKey", back_populates="usage_logs")


class License(Base):
    """A software license issued to a customer."""

    __tablename__ = "licenses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    key: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    # Legacy free-text product name, kept for backward compatibility; filled
    # from the linked product's name when product_id is given.
    product: Mapped[str] = mapped_column(String(255), nullable=False)
    product_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="SET NULL"), nullable=True
    )
    billing_cycle: Mapped[str | None] = mapped_column(String(50), nullable=True)
    # Comma-separated lock lists; empty/None means "no restriction".
    allowed_domains: Mapped[str | None] = mapped_column(Text, nullable=True)
    allowed_ips: Mapped[str | None] = mapped_column(Text, nullable=True)
    install_path: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    owner_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Stored status: active / inactive / revoked. "expired" is derived on read
    # when expires_at is in the past.
    status: Mapped[str] = mapped_column(String(50), default="active", nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    max_activations: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    activations: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Times this license has been reissued (v2.2).
    reissue_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Admin notes on the license (v3.0); gated by the
    # `product_notes_enabled` setting.
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    product_obj: Mapped[Product | None] = relationship(
        "Product", back_populates="licenses"
    )
    activation_records: Mapped[list["LicenseActivation"]] = relationship(
        "LicenseActivation", cascade="all, delete-orphan"
    )

    @property
    def effective_status(self) -> str:
        """Status as the outside world sees it (expired is derived)."""
        if self.status == "active" and self.expires_at and self.expires_at < utcnow():
            return "expired"
        return self.status


class SystemSetting(Base):
    """A single key/value system setting."""

    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(255), primary_key=True)
    # v3.0.13 fix: was plain Text (64KB on MySQL) while logo_url may hold
    # a downscaled logo data URL (up to ~200KB by validation). Text(N)
    # creates the smallest TEXT type large enough for N, i.e. MEDIUMTEXT
    # on MySQL and plain TEXT on SQLite (same as users.avatar_url).
    value: Mapped[str] = mapped_column(Text(16777215), nullable=False)


class AuditLog(Base):
    """One recorded admin action (who did what, to which entity, when)."""

    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    actor_email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    entity: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    entity_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # JSON object stored as text, or NULL.
    details: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Audit-logs round: outcome of the recorded attempt — "success"
    # (default; every pre-existing row reads as success) or "failure"
    # (a mutation attempt the service rejected, e.g. a 400/403/503).
    result: Mapped[str] = mapped_column(String(20), default="success", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)


class MonitorSample(Base):
    """One system-monitor sample (aaPanel-style), taken every minute by
    the background sampler in services/monitor.py from /proc.

    Rates (disk/network) are computed against the previous sample's
    counters at sample time and stored ready to chart; the first
    sample after a restart stores 0 rates. ``network_json`` is a JSON
    object {interface: {"up_kbps": f, "down_kbps": f}}. ``ts`` is
    naive UTC like every other datetime in this schema. A new table,
    so create_all() creates it on existing installs too (no Alembic —
    see CustomCalendarEvent). Rows older than the
    monitor_retention_days setting are pruned by the sampler.
    """

    __tablename__ = "monitor_samples"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    ts: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True
    )
    load1: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    load5: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    load15: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    cpu_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    memory_percent: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    swap_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    disk_read_kbps: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    disk_write_kbps: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    disk_read_iops: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    disk_write_iops: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    network_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class WafListEntry(Base):
    """One WAF black/white list entry (aaPanel-style WAF round).

    ``kind`` is one of ip-whitelist / ip-blacklist / ua-whitelist /
    ua-blacklist / url-whitelist / url-blacklist. IP entries hold a
    single IP, a CIDR, or a range (``value`` = start, ``end_value`` =
    end); UA/URL entries hold a literal string (regex-escaped by the
    nginx config generator, never raw). ``expires_at`` is set only for
    automatic temporary bans (request-defence threshold); NULL means
    permanent. New table, so create_all() creates it on existing
    installs too (no Alembic — see MonitorSample).
    """

    __tablename__ = "waf_list_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    value: Mapped[str] = mapped_column(String(1024), nullable=False)
    end_value: Mapped[str | None] = mapped_column(String(64), nullable=True)
    remarks: Mapped[str | None] = mapped_column(String(500), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )


class WafRegionRule(Base):
    """One WAF region (country) rule: intercept with ``status_code`` or
    pass traffic from ``country_code`` (ISO 3166-1 alpha-2)."""

    __tablename__ = "waf_region_rules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    country_code: Mapped[str] = mapped_column(
        String(2), nullable=False, index=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    status_code: Mapped[int] = mapped_column(Integer, default=403, nullable=False)
    action: Mapped[str] = mapped_column(
        String(16), default="intercept", nullable=False
    )  # intercept | pass
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )


class WafTrafficRule(Base):
    """One WAF per-URL traffic limit (limit_req zone): a single IP may
    hit ``url_pattern`` (literal path prefix) at most ``rate_per_sec``
    times per second; excess gets ``action_status``. ``hits`` is a
    stored counter kept for shape compatibility — the read path
    derives the live count from the WAF access log (see
    services/waf.py), because nginx limit_req rejections are only
    visible there."""

    __tablename__ = "waf_traffic_rules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    url_pattern: Mapped[str] = mapped_column(String(500), nullable=False)
    rate_per_sec: Mapped[int] = mapped_column(Integer, default=10, nullable=False)
    action_status: Mapped[int] = mapped_column(Integer, default=503, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    hits: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )


class WafCustomRule(Base):
    """One WAF custom interception rule: ALL ``conditions`` (JSON list
    of {field, operator, value, header_name?}) must match, then the
    request is answered with ``action_status``. ``hits`` as on
    WafTrafficRule — derived from the access log on read."""

    __tablename__ = "waf_custom_rules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    conditions: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    action_status: Mapped[int] = mapped_column(Integer, default=403, nullable=False)
    hits: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )


class CronTask(Base):
    """One aaPanel-style scheduled task (Cron round).

    ``type`` is shell / backup_database / backup_directory /
    access_url / cut_log. The schedule is stored flattened
    (``cycle_kind`` + the one or two fields that kind uses; the rest
    stay NULL): minutes (``cycle_interval`` 1-59), hourly
    (``cycle_minute``), daily (hour+minute), weekly (day_of_week
    0-6, Sunday=0, + hour+minute), monthly (day_of_month 1-31 +
    hour+minute). ``execute_user`` is root or lmp and decides whose
    system crontab the task is synced into. Type-specific fields
    that do not apply stay NULL (script for shell, url/user_agent
    for access_url, backup_dir/keep_count for the backups and
    cut_log, source_path for backup_directory/cut_log, exclusions
    a JSON list for backup_directory). ``last_run_at`` is naive UTC
    like every other datetime here; ``last_status`` is
    success/failed or NULL when the task never ran. New table, so
    create_all() creates it on existing installs too (no Alembic —
    see MonitorSample).
    """

    __tablename__ = "cron_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    cycle_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    cycle_interval: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycle_minute: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycle_hour: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycle_day_of_week: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cycle_day_of_month: Mapped[int | None] = mapped_column(Integer, nullable=True)
    execute_user: Mapped[str] = mapped_column(
        String(16), default="lmp", nullable=False
    )  # root | lmp
    script: Mapped[str | None] = mapped_column(Text(16777215), nullable=True)
    url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(512), nullable=True)
    backup_dir: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    keep_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    source_path: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    # JSON list of relative exclusion patterns (backup_directory).
    exclusions: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class CronScript(Base):
    """One reusable shell script in the Cron page's script library.

    Library entries are templates the admin copies into a shell
    task; they are never executed by themselves.
    """

    __tablename__ = "cron_scripts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(String(500), nullable=True)
    content: Mapped[str] = mapped_column(Text(16777215), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class CronLog(Base):
    """One execution of a CronTask, written by backend/cron_runner.py.

    ``trigger`` is cron (system crontab) or manual (Execute now).
    ``output_tail`` holds at most the last 64 KB of combined
    stdout+stderr. ``started_at``/``finished_at`` are naive UTC.
    """

    __tablename__ = "cron_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    task_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("cron_tasks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    duration_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    exit_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(
        String(16), default="failed", nullable=False
    )  # success | failed
    trigger: Mapped[str] = mapped_column(
        String(16), default="cron", nullable=False
    )  # cron | manual
    output_tail: Mapped[str | None] = mapped_column(
        Text(16777215), nullable=True
    )


class FtpAccount(Base):
    """One Pure-FTPd virtual account (FTP page round).

    Metadata only: the password lives exclusively in pure-ftpd's own
    userdb (/etc/pure-ftpd/pureftpd.passwd, hashed by pure-pw) and is
    NEVER stored here, returned by the API, or audit-logged.
    ``quota_mb`` / ``bandwidth_kbps`` of 0 mean unlimited. New table,
    so create_all() creates it on existing installs too (no Alembic —
    see MonitorSample)."""

    __tablename__ = "ftp_accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(
        String(32), unique=True, index=True, nullable=False
    )
    home_directory: Mapped[str] = mapped_column(String(1024), nullable=False)
    quota_mb: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    bandwidth_kbps: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class JibitInquiryHistory(Base):
    """One performed Jibit inquiry (history-tab round, Reza 2026-12-15).

    Every inquiry attempt — success and failure — is persisted so the
    «استعلام‌های انجام‌شده» tab can list it. Inputs are stored MASKED
    (same masking as the audit log); the result snapshot is stored
    with sensitive identifier fields masked too (card/IBAN/national
    code/mobile/deposit/fida), while the actual inquiry answer (names,
    addresses, match outcome) stays readable. Keys/tokens are never
    stored. New table, so create_all() creates it on existing
    installs too (no Alembic — see MonitorSample). Rows are kept
    (no pruning) and paginated in the API."""

    __tablename__ = "jibit_inquiry_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    actor_email: Mapped[str] = mapped_column(
        String(255), nullable=False, index=True
    )
    operation: Mapped[str] = mapped_column(
        String(64), nullable=False, index=True
    )
    # "success" | "failure"
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, index=True
    )
    # JSON object (masked inputs) stored as text.
    inputs_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    # JSON result snapshot (sensitive fields masked), success only.
    result_json: Mapped[str | None] = mapped_column(
        Text(16777215), nullable=True
    )
    error_code: Mapped[str | None] = mapped_column(String(128), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    track_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Admin-editable note («یادداشت», Reza 2026-12-15). The inquiry
    # record itself (inputs/result) is never editable; only this
    # label is. Additive column: database.py auto-adds it on
    # existing installs.
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True
    )
