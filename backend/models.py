"""SQLAlchemy 2.x models."""
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Table,
    Text,
    UniqueConstraint,
    Column,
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
    # JSON list stored as text, e.g. ["products:write", "dashboard:read"].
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
    # Product type (2026-12-15): extensible enum, only "license" exists
    # today; new types are added to services.products.PRODUCT_TYPES.
    product_type: Mapped[str] = mapped_column(
        String(50), default="license", nullable=False
    )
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
    # Unique-part length (2026-12-15): when set, generated keys are
    # "<key_prefix>-<unique part>" with exactly this many characters in
    # the unique part (e.g. BotNotifier-xxxxx with length 5), ignoring
    # the segmented form above. NULL keeps the legacy segmented keys.
    license_key_length: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Per-product lock toggles (2026-12-15): when a toggle is off, that
    # lock is not enforced for licenses of this product (merged over
    # the global license_security config + security_overrides — see
    # services.license_security.effective_license_security). Defaults
    # preserve the historical all-locks-enforced behaviour.
    lock_ip: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    lock_domain: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    lock_install_path: Mapped[bool] = mapped_column(
        Boolean, default=True, nullable=False
    )
    # Whether the end user may see the install path of their license
    # (admin-side flag only for now; no customer area reads it yet).
    user_can_view_install_path: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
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
    periods: Mapped[list["ProductPeriod"]] = relationship(
        "ProductPeriod", back_populates="product", cascade="all, delete-orphan"
    )
    files: Mapped[list["ProductFile"]] = relationship(
        "ProductFile", back_populates="product", cascade="all, delete-orphan"
    )


class ProductPeriod(Base):
    """One priced period of a product (2026-12-15).

    `cycle` is one of the six billing cycles or "custom" (then
    `duration_days` carries the length). `price` is a whole amount in
    the SYSTEM currency (the `system_currency` setting: تومان/ریال) —
    the amount is stored as entered and is NEVER converted when the
    admin switches the currency setting; only its label changes.
    """

    __tablename__ = "product_periods"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True
    )
    cycle: Mapped[str] = mapped_column(String(50), nullable=False)
    duration_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    price: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    product: Mapped["Product"] = relationship("Product", back_populates="periods")


class ProductFile(Base):
    """One downloadable version file of a product (2026-12-15).

    The bytes live on disk under backend/uploads/product-files/ with a
    random `stored_filename`; the original name is display/download
    metadata only and never reaches the filesystem path.
    """

    __tablename__ = "product_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    product_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version_label: Mapped[str] = mapped_column(String(100), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    stored_filename: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(255), nullable=True)
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    uploaded_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_utcnow, nullable=False)

    product: Mapped["Product"] = relationship("Product", back_populates="files")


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
    """Legacy API-key table, kept only to avoid a destructive migration.

    API keys were removed 2026-12-15 (the public API is only product
    license verification, which needs no key): no endpoint, service or
    UI reads or writes this table anymore.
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


class CustomerGroup(Base):
    """A customer group (کاربران round, Reza 2026-12-15) — minimal:
    a name (+ optional description) customers can belong to, used by
    the customers-list group filter. Distinct from product_groups.
    New table, so create_all() creates it on existing installs too
    (no Alembic — see MonitorSample)."""

    __tablename__ = "customer_groups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(
        String(255), unique=True, index=True, nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Finance round (2026-12-15): group discount % applied to
    # orders, and whether members may receive an official invoice.
    discount_percent: Mapped[float] = mapped_column(
        Float, default=0, nullable=False)
    official_invoice_allowed: Mapped[bool] = mapped_column(
        Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)

    customers: Mapped[list["Customer"]] = relationship(
        "Customer", back_populates="group"
    )


class SupportDepartment(Base):
    """One support department (tickets round, Reza 2026-12-15).

    Admin-managed now; the future customer side selects a department
    when opening a ticket, so names/descriptions are bilingual
    (fa + en) and only ``is_active`` departments are offered there.
    ``default_priority`` seeds a new ticket's priority when the
    creator does not pick one. New table, so create_all() creates it
    on existing installs too (no Alembic — see MonitorSample).
    """

    __tablename__ = "support_departments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name_fa: Mapped[str] = mapped_column(String(255), nullable=False)
    name_en: Mapped[str] = mapped_column(String(255), nullable=False)
    description_fa: Mapped[str | None] = mapped_column(Text, nullable=True)
    description_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # low | medium | high | urgent
    default_priority: Mapped[str] = mapped_column(
        String(16), default="medium", nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    tickets: Mapped[list["Ticket"]] = relationship(
        "Ticket", back_populates="department"
    )


class Customer(Base):
    """A customer (کاربر, natural or legal person) — DISTINCT from User
    (مدیر, admin-panel login). Admin-side only for now (Reza
    2026-12-15): there is no customer login area yet, so
    ``hashed_password`` / TOTP are provisioned by the admin for the
    future customer area and never returned by the API.

    ``birth_date`` is a Gregorian date; the frontend DatePicker
    displays/enters it in Shamsi (jalali) and always emits Gregorian
    ISO, and age is computed on read. Verification state:
    mobile/email verified flags + timestamps, and the Jibit Shahkar
    (national-code ↔ mobile) match result. Pending OTP/email codes
    are stored HASHED (HMAC, see services/customers.py) with expiry
    + attempt counters — never in plain text. ``permissions_json``
    is the placeholder per-customer permission flags object (JSON
    text); Reza defines the real set later. New table, so
    create_all() creates it on existing installs too (no Alembic —
    see MonitorSample); later columns are added by
    database.ensure_schema like every other table."""

    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    father_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    birth_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    email: Mapped[str | None] = mapped_column(
        String(255), unique=True, index=True, nullable=True
    )
    # Canonical Iranian mobile: 09xxxxxxxxx (normalized on write).
    mobile: Mapped[str | None] = mapped_column(
        String(32), unique=True, index=True, nullable=True
    )
    # کدملی (10 digits, checksum-validated on write); needed for Shahkar.
    national_code: Mapped[str | None] = mapped_column(
        String(10), unique=True, index=True, nullable=True
    )
    # natural (حقیقی) | legal (حقوقی). For legal customers the
    # natural-person fields above are the company representative
    # (نماینده شرکت); the company fields below come from the Jibit
    # getLegalIdentity inquiry (identity.legal) or manual entry.
    customer_type: Mapped[str] = mapped_column(
        String(20), default="natural", nullable=False, index=True
    )
    # شناسه ملی شرکت (11 digits, checksum-validated) + شناسه مالیاتی
    # شرکت / کد اقتصادی.
    legal_national_code: Mapped[str | None] = mapped_column(
        String(11), unique=True, index=True, nullable=True
    )
    economic_code: Mapped[str | None] = mapped_column(
        String(32), unique=True, index=True, nullable=True
    )
    company_name: Mapped[str | None] = mapped_column(
        String(255), nullable=True, index=True
    )
    company_register_number: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    company_register_date: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    company_registration_unit: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    company_type: Mapped[str | None] = mapped_column(
        String(128), nullable=True
    )
    # وضعیت شرکت as Jibit reports it («فعال» = active). A legal
    # customer whose company is not active cannot be registered
    # (enforced in services/customers.py).
    company_state: Mapped[str | None] = mapped_column(
        String(128), nullable=True
    )
    company_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    company_total_stock: Mapped[str | None] = mapped_column(
        String(128), nullable=True
    )
    company_signature_authority: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    company_province: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    company_city: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    company_postal_code: Mapped[str | None] = mapped_column(
        String(10), nullable=True
    )
    company_checked_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    # active | inactive | suspended
    status: Mapped[str] = mapped_column(
        String(32), default="active", nullable=False, index=True
    )
    group_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("customer_groups.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    group: Mapped["CustomerGroup | None"] = relationship(
        "CustomerGroup", back_populates="customers"
    )
    # Finance round: per-customer official-invoice override.
    # None = inherit group/global; True/False = explicit override.
    official_invoice_allowed: Mapped[bool | None] = mapped_column(
        Boolean, nullable=True)
    # Address (filled by the Jibit postal inquiry or typed by hand):
    # استان / شهرستان / شهر / روستا / بخش / خیابان / پلاک / طبقه /
    # آدرس کامل + کدپستی.
    postal_code: Mapped[str | None] = mapped_column(String(10), nullable=True)
    province: Mapped[str | None] = mapped_column(String(255), nullable=True)
    county: Mapped[str | None] = mapped_column(String(255), nullable=True)
    city: Mapped[str | None] = mapped_column(String(255), nullable=True)
    village: Mapped[str | None] = mapped_column(String(255), nullable=True)
    district: Mapped[str | None] = mapped_column(String(255), nullable=True)
    street: Mapped[str | None] = mapped_column(String(512), nullable=True)
    plaque: Mapped[str | None] = mapped_column(String(64), nullable=True)
    floor: Mapped[str | None] = mapped_column(String(64), nullable=True)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Placeholder per-customer permission flags (JSON object text).
    permissions_json: Mapped[str] = mapped_column(
        Text, default="{}", nullable=False
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Credentials for the future customer area (admin-provisioned).
    hashed_password: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    totp_secret: Mapped[str | None] = mapped_column(String(255), nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    # JSON list of bcrypt backup-code hashes (same as User.backup_codes).
    backup_codes: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    # Mobile verification (IPPanel OTP, then Jibit Shahkar).
    mobile_verified: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    mobile_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    # not_checked | matched | not_matched | error | unavailable
    shahkar_status: Mapped[str] = mapped_column(
        String(32), default="not_checked", nullable=False
    )
    shahkar_matched: Mapped[bool | None] = mapped_column(
        Boolean, nullable=True
    )
    shahkar_checked_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    shahkar_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Pending mobile OTP (hashed) + resend policy state (the login-SMS
    # OTP settings govern length/TTL/cooldown/max-resends/block).
    mobile_otp_hash: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    mobile_otp_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    mobile_otp_attempts: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    mobile_otp_last_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    mobile_otp_resend_count: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    mobile_otp_blocked_until: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    # Email verification (code + token link, admin confirms/marks).
    email_verified: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    email_code_hash: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    email_token_hash: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    email_code_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    email_code_attempts: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )


class Ticket(Base):
    """One support ticket (tickets round, Reza 2026-12-15).

    Opened by an admin for a customer now; ``source`` records who
    opened it (admin | customer) so the future customer side reuses
    the same table. The customers entity is built separately, so
    there is deliberately NO foreign key to it: ``customer_id`` is a
    plain integer reference and name/mobile/email are denormalized
    snapshots taken at creation (they stay correct even if the
    customer record later changes or is deleted). ``assignee_id`` /
    ``created_by_id`` reference admin panel users.

    Status: open | in_progress | answered | closed. Priority:
    low | medium | high | urgent. ``admin_unread`` / ``customer_unread``
    drive the unread indicators on each side; an admin reply sets
    customer_unread, a customer reply (future) sets admin_unread.
    """

    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    department_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("support_departments.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # Loose reference to the (separately built) customers entity.
    customer_id: Mapped[int | None] = mapped_column(
        Integer, nullable=True, index=True
    )
    customer_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    customer_mobile: Mapped[str | None] = mapped_column(String(32), nullable=True)
    customer_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), default="open", nullable=False, index=True
    )
    priority: Mapped[str] = mapped_column(
        String(16), default="medium", nullable=False, index=True
    )
    assignee_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True, index=True,
    )
    created_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    source: Mapped[str] = mapped_column(
        String(16), default="admin", nullable=False
    )  # admin | customer
    admin_unread: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    customer_unread: Mapped[bool] = mapped_column(
        Boolean, default=True, nullable=False
    )
    last_reply_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True
    )
    last_reply_by: Mapped[str | None] = mapped_column(
        String(16), nullable=True
    )  # admin | customer
    closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False
    )

    department: Mapped["SupportDepartment | None"] = relationship(
        "SupportDepartment", back_populates="tickets"
    )
    messages: Mapped[list["TicketMessage"]] = relationship(
        "TicketMessage", back_populates="ticket",
        cascade="all, delete-orphan",
    )
    attachments: Mapped[list["TicketAttachment"]] = relationship(
        "TicketAttachment", back_populates="ticket",
        cascade="all, delete-orphan",
    )


class TicketMessage(Base):
    """One message in a ticket thread.

    ``author_type`` is admin | customer | system; ``author_name`` is a
    snapshot so the thread stays readable after a user is deleted.
    ``is_internal_note`` messages are admin-only and are never shown
    to the customer side. ``notification_status`` records the outcome
    of the optional SMS/email notification of an admin reply, e.g.
    "sms:sent,email:not_configured" (NULL when none was requested).
    """

    __tablename__ = "ticket_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    ticket_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("tickets.id", ondelete="CASCADE"),
        nullable=False, index=True,
    )
    author_type: Mapped[str] = mapped_column(
        String(16), default="admin", nullable=False
    )
    author_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    author_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    is_internal_note: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    notification_status: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True
    )

    ticket: Mapped["Ticket"] = relationship("Ticket", back_populates="messages")
    attachments: Mapped[list["TicketAttachment"]] = relationship(
        "TicketAttachment", back_populates="message"
    )


class TicketAttachment(Base):
    """One file attached to a ticket (optionally to one message).

    The bytes live under backend/uploads/tickets/ with a random
    ``stored_name`` (never the client-supplied name, so no path
    traversal and no overwrite); ``filename`` is the original display
    name. Downloads go through the permission-gated API only.
    """

    __tablename__ = "ticket_attachments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    ticket_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("tickets.id", ondelete="CASCADE"),
        nullable=False, index=True,
    )
    message_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("ticket_messages.id", ondelete="SET NULL"),
        nullable=True, index=True,
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    stored_name: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(128), nullable=True)
    size_bytes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    uploaded_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False
    )

    ticket: Mapped["Ticket"] = relationship(
        "Ticket", back_populates="attachments"
    )
    message: Mapped["TicketMessage | None"] = relationship(
        "TicketMessage", back_populates="attachments"
    )


# --- Finance: orders / services / invoices / transactions ------------------
# (Reza 2026-12-15, domain D) Admin-only, manual payment, no gateway.
# Money is whole amounts in the system currency (toman/rial), BigInteger.
# New tables: create_all() creates them on existing installs too.


class Order(Base):
    """pending | paid | active | completed | cancelled | refunded."""

    __tablename__ = "orders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    number: Mapped[str] = mapped_column(
        String(32), unique=True, index=True, nullable=False)
    customer_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("customers.id", ondelete="CASCADE"),
        nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(32), default="pending", nullable=False, index=True)
    payment_status: Mapped[str] = mapped_column(
        String(32), default="unpaid", nullable=False, index=True)
    discount_percent: Mapped[float] = mapped_column(
        Float, default=0, nullable=False)
    subtotal: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    discount_amount: Mapped[int] = mapped_column(
        BigInteger, default=0, nullable=False)
    total: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    currency: Mapped[str] = mapped_column(
        String(16), default="toman", nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)

    customer: Mapped["Customer"] = relationship("Customer")
    items: Mapped[list["OrderItem"]] = relationship(
        "OrderItem", back_populates="order", cascade="all, delete-orphan")


class OrderItem(Base):
    __tablename__ = "order_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    order_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("orders.id", ondelete="CASCADE"),
        nullable=False, index=True)
    product_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="SET NULL"), nullable=True)
    period_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("product_periods.id", ondelete="SET NULL"),
        nullable=True)
    product_name: Mapped[str] = mapped_column(String(255), nullable=False)
    period_label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    cycle: Mapped[str | None] = mapped_column(String(50), nullable=True)
    duration_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quantity: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    unit_price: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    license_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("licenses.id", ondelete="SET NULL"), nullable=True)
    service_id: Mapped[int | None] = mapped_column(Integer, nullable=True)

    order: Mapped["Order"] = relationship("Order", back_populates="items")


class CustomerService(Base):
    """A provisioned service for a customer (from a paid order item)."""

    __tablename__ = "customer_services"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("customers.id", ondelete="CASCADE"),
        nullable=False, index=True)
    order_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("orders.id", ondelete="SET NULL"), nullable=True)
    order_item_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    product_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("products.id", ondelete="SET NULL"), nullable=True)
    license_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("licenses.id", ondelete="SET NULL"), nullable=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    period_label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), default="active", nullable=False, index=True)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)

    customer: Mapped["Customer"] = relationship("Customer")


class Invoice(Base):
    """kind: proforma (پیش‌فاکتور) | general (فاکتور عمومی) |
    official (فاکتور رسمی). Sequential number per kind."""

    __tablename__ = "invoices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    kind: Mapped[str] = mapped_column(
        String(32), default="general", nullable=False, index=True)
    number: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    serial: Mapped[str] = mapped_column(
        String(64), unique=True, index=True, nullable=False)
    order_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("orders.id", ondelete="SET NULL"),
        nullable=True, index=True)
    customer_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("customers.id", ondelete="CASCADE"),
        nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(32), default="unpaid", nullable=False, index=True)
    subtotal: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    discount_amount: Mapped[int] = mapped_column(
        BigInteger, default=0, nullable=False)
    vat_percent: Mapped[float] = mapped_column(Float, default=0, nullable=False)
    vat_amount: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    total: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    currency: Mapped[str] = mapped_column(
        String(16), default="toman", nullable=False)
    # Buyer/seller snapshots (JSON text) frozen at issue time.
    seller_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    buyer_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    validity_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)

    customer: Mapped["Customer"] = relationship("Customer")
    order: Mapped["Order | None"] = relationship("Order")
    items: Mapped[list["InvoiceItem"]] = relationship(
        "InvoiceItem", back_populates="invoice", cascade="all, delete-orphan")


class InvoiceItem(Base):
    __tablename__ = "invoice_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    invoice_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("invoices.id", ondelete="CASCADE"),
        nullable=False, index=True)
    description: Mapped[str] = mapped_column(String(512), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    unit_price: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    discount_amount: Mapped[int] = mapped_column(
        BigInteger, default=0, nullable=False)
    vat_amount: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    total: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)

    invoice: Mapped["Invoice"] = relationship("Invoice", back_populates="items")


class FinancialTransaction(Base):
    """Manual money entry (no gateway): income | expense | refund."""

    __tablename__ = "financial_transactions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    kind: Mapped[str] = mapped_column(
        String(32), default="income", nullable=False, index=True)
    amount: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    currency: Mapped[str] = mapped_column(
        String(16), default="toman", nullable=False)
    customer_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("customers.id", ondelete="SET NULL"),
        nullable=True, index=True)
    order_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("orders.id", ondelete="SET NULL"), nullable=True)
    invoice_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("invoices.id", ondelete="SET NULL"), nullable=True)
    method: Mapped[str | None] = mapped_column(String(64), nullable=True)
    reference: Mapped[str | None] = mapped_column(String(255), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)
    created_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)

    customer: Mapped["Customer | None"] = relationship("Customer")


class EmailLog(Base):
    """Emails sent to a customer (user-detail ایمیل‌ها tab)."""

    __tablename__ = "email_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("customers.id", ondelete="SET NULL"),
        nullable=True, index=True)
    recipient: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(512), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), default="sent", nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)


# ---------------------------------------------------------------------------
# Magazine (مجله, 2026-12-16): articles, categories, tags, moderated
# comments, reactions, ratings, bookmarks and deduped views. New tables,
# so create_all() creates them on existing installs too (no Alembic —
# same pattern as every other round). Guest engagement rows key on a
# salted hash of the browser visitor id, never the raw id or IP.
# ---------------------------------------------------------------------------

magazine_article_tags = Table(
    "magazine_article_tags",
    Base.metadata,
    Column("article_id", Integer,
           ForeignKey("magazine_articles.id", ondelete="CASCADE"),
           primary_key=True),
    Column("tag_id", Integer,
           ForeignKey("magazine_tags.id", ondelete="CASCADE"),
           primary_key=True),
)


class MagazineCategory(Base):
    """One magazine category (دسته‌بندی); an article has at most one."""

    __tablename__ = "magazine_categories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    slug: Mapped[str] = mapped_column(
        String(180), unique=True, index=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    color: Mapped[str] = mapped_column(
        String(32), default="#C1165E", nullable=False)
    sort_order: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)


class MagazineTag(Base):
    """One magazine tag (برچسب); articles carry many via the link table."""

    __tablename__ = "magazine_tags"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    slug: Mapped[str] = mapped_column(
        String(140), unique=True, index=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)


class MagazineArticle(Base):
    """One magazine article.

    ``status`` is draft / published / scheduled; a scheduled article
    becomes public when ``published_at`` passes (no cron needed — the
    public queries compare against now). ``body`` is the markdown-lite
    source the admin typed; ``body_html`` is the sanitized rendering
    computed server-side on every save (services/magazine.py), so the
    public API never renders untrusted markup at request time.
    ``reading_time_minutes`` / ``word_count`` are likewise computed on
    save (fa ~180 wpm, en ~220 wpm, minimum 1 minute).
    """

    __tablename__ = "magazine_articles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    slug: Mapped[str] = mapped_column(
        String(320), unique=True, index=True, nullable=False)
    excerpt: Mapped[str | None] = mapped_column(Text, nullable=True)
    body: Mapped[str] = mapped_column(Text(16777215), nullable=False, default="")
    body_html: Mapped[str] = mapped_column(
        Text(16777215), nullable=False, default="")
    language: Mapped[str] = mapped_column(
        String(5), default="fa", nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(20), default="draft", nullable=False, index=True)
    is_featured: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False)
    cover_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    cover_alt: Mapped[str | None] = mapped_column(String(300), nullable=True)
    seo_title: Mapped[str | None] = mapped_column(String(300), nullable=True)
    seo_description: Mapped[str | None] = mapped_column(
        String(500), nullable=True)
    author_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # Byline snapshot: the admin's display name at save time, so the
    # public byline survives the admin account being renamed/removed.
    author_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    category_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("magazine_categories.id", ondelete="SET NULL"),
        nullable=True, index=True)
    word_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    reading_time_minutes: Mapped[int] = mapped_column(
        Integer, default=1, nullable=False)
    view_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    published_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)

    category: Mapped["MagazineCategory | None"] = relationship(
        "MagazineCategory")
    tags: Mapped[list["MagazineTag"]] = relationship(
        "MagazineTag", secondary=magazine_article_tags,
        order_by="MagazineTag.name")


class MagazineComment(Base):
    """One guest comment (دیدگاه). Nothing is public until an admin
    approves it: status pending / approved / rejected / spam. Replies
    nest exactly one level (parent_id points at a top-level comment).
    author_email and ip_hash are moderation-only, never serialized
    publicly."""

    __tablename__ = "magazine_comments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("magazine_articles.id", ondelete="CASCADE"),
        nullable=False, index=True)
    parent_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("magazine_comments.id", ondelete="CASCADE"),
        nullable=True, index=True)
    author_name: Mapped[str] = mapped_column(String(120), nullable=False)
    author_email: Mapped[str] = mapped_column(String(255), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), default="pending", nullable=False, index=True)
    ip_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    moderated_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    moderated_at: Mapped[datetime | None] = mapped_column(
        DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)


class MagazineReaction(Base):
    """One like (+1) / dislike (-1) on an article or a comment, keyed
    by the salted visitor fingerprint — one row per visitor per target,
    so toggling/switching is an update, never a double count."""

    __tablename__ = "magazine_reactions"
    __table_args__ = (
        UniqueConstraint("target_type", "target_id", "fingerprint",
                         name="uq_magazine_reaction_visitor"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    target_type: Mapped[str] = mapped_column(
        String(20), nullable=False, index=True)  # article | comment
    target_id: Mapped[int] = mapped_column(
        Integer, nullable=False, index=True)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    value: Mapped[int] = mapped_column(Integer, nullable=False)  # 1 | -1
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)


class MagazineRating(Base):
    """One 1-5 star rating per visitor per article (re-rating updates)."""

    __tablename__ = "magazine_ratings"
    __table_args__ = (
        UniqueConstraint("article_id", "fingerprint",
                         name="uq_magazine_rating_visitor"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("magazine_articles.id", ondelete="CASCADE"),
        nullable=False, index=True)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    stars: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, onupdate=_utcnow, nullable=False)


class MagazineBookmark(Base):
    """One bookmark (نشانک) per visitor per article; the row count is
    the public bookmark count, the browser keeps its own list too."""

    __tablename__ = "magazine_bookmarks"
    __table_args__ = (
        UniqueConstraint("article_id", "fingerprint",
                         name="uq_magazine_bookmark_visitor"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("magazine_articles.id", ondelete="CASCADE"),
        nullable=False, index=True)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)


class MagazineView(Base):
    """Deduped article view: one counted view per visitor per day."""

    __tablename__ = "magazine_views"
    __table_args__ = (
        UniqueConstraint("article_id", "fingerprint", "view_day",
                         name="uq_magazine_view_visitor_day"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    article_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("magazine_articles.id", ondelete="CASCADE"),
        nullable=False, index=True)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    view_day: Mapped[str] = mapped_column(String(10), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)


class AnalyticsEvent(Base):
    """One public pageview or crawler visit (analytics round).

    Humans: ``visitor_hash`` is a daily-salted HMAC of IP+UA and the
    raw IP is NEVER stored (``bot_ip`` stays NULL). Crawlers: the IP
    is stored (infrastructure address, needed for the reverse-DNS
    verification flag ``bot_verified``: True/False/None=unknown).
    ``source`` is beacon (public-page JS) or access_log (nginx log
    ingest). Retention is enforced by services/analytics.py.
    """

    __tablename__ = "analytics_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False, index=True)
    path: Mapped[str] = mapped_column(String(512), nullable=False, index=True)
    status: Mapped[int] = mapped_column(Integer, default=200, nullable=False)
    referrer: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    referrer_host: Mapped[str | None] = mapped_column(
        String(255), nullable=True, index=True)
    search_engine: Mapped[str | None] = mapped_column(
        String(50), nullable=True, index=True)
    search_term: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_bot: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False, index=True)
    bot_name: Mapped[str | None] = mapped_column(
        String(80), nullable=True, index=True)
    bot_verified: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    bot_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    visitor_hash: Mapped[str] = mapped_column(
        String(64), nullable=False, index=True)
    user_agent: Mapped[str | None] = mapped_column(String(512), nullable=True)
    source: Mapped[str] = mapped_column(
        String(20), default="beacon", nullable=False)


class AnalyticsBotVerification(Base):
    """DB cache for light crawler verification (analytics round).

    No local DNS server: the system resolver (resolv.conf) does the
    reverse lookup + forward confirm in a background thread, with an
    optional DoH (dns.google) fallback. One row per (bot, IP);
    ``verified`` True/False/None=unknown («تأییدنشده»), rechecked
    after the TTL in services/analytics.py.
    """

    __tablename__ = "analytics_bot_verifications"
    __table_args__ = (
        UniqueConstraint("bot_name", "ip",
                         name="uq_analytics_bot_verification"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    bot_name: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    ip: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    hostname: Mapped[str | None] = mapped_column(String(255), nullable=True)
    verified: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    checked_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utcnow, nullable=False)
