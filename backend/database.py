"""Database setup (SQLAlchemy 2.x style).

The database URL comes from the DATABASE_URL environment variable and
defaults to a local SQLite file so the app runs out of the box. Point it at
a MySQL URL (mysql+pymysql://...) to use MySQL instead.
"""
import logging
from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from config import ACCESS_TOKEN_EXPIRE_MINUTES, DATABASE_URL

logger = logging.getLogger(__name__)


def utcnow() -> datetime:
    """Naive UTC now (datetimes are stored naive in the database)."""
    return datetime.now(UTC).replace(tzinfo=None)


def escape_like(value: str) -> str:
    """Escape a user-supplied term for a SQL LIKE pattern.

    SQLAlchemy parameterises the value (no SQL injection), but ``%``
    and ``_`` in the input would still act as wildcards — a search for
    "%" would match every row. Escape them (and the escape char itself)
    and always pair with ``.like(pattern, escape="\\\\")``.
    """
    return (
        (value or "")
        .replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )


class Base(DeclarativeBase):
    pass


def _create_engine(url: str):
    if url.startswith("sqlite"):
        return create_engine(
            url, connect_args={"check_same_thread": False}, pool_pre_ping=True
        )
    return create_engine(url, pool_pre_ping=True, pool_size=10, max_overflow=20)


engine = _create_engine(DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db():
    """FastAPI dependency: open a database session and close it afterwards."""
    db = SessionLocal()
    try:
        yield db
    except HTTPException:
        # Normal API errors (401/403/404/...) are not database errors:
        # re-raise them without logging noise.
        raise
    except Exception as e:
        db.rollback()
        logger.error("Database error: %s", e)
        raise
    finally:
        db.close()


def create_tables():
    """Create all tables (imports models so they are registered first)."""
    import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    logger.info("Tables created successfully.")


def ensure_schema():
    """Bring pre-v2.0 databases up to the current models (no Alembic).

    After create_all, inspect every mapped table and ADD COLUMN for any
    mapped column missing from the real table. New tables are already
    created by create_all, so only missing columns are handled here. Column
    types are rendered through the dialect's type compiler, and new columns
    are all nullable/simple types (String/Text/Integer/Float/Boolean/
    DateTime) so the DDL works on both SQLite and MySQL.
    """
    import models  # noqa: F401

    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    preparer = engine.dialect.identifier_preparer
    with engine.begin() as conn:
        for table in Base.metadata.tables.values():
            if table.name not in existing_tables:
                continue  # create_all already created it
            existing_cols = {
                col["name"] for col in inspector.get_columns(table.name)
            }
            for column in table.columns:
                if column.name in existing_cols:
                    continue
                coltype = column.type.compile(dialect=engine.dialect)
                ddl = (
                    f"ALTER TABLE {preparer.quote(table.name)} "
                    f"ADD COLUMN {preparer.quote(column.name)} {coltype}"
                )
                if not column.nullable:
                    default = (
                        column.default.arg
                        if column.default is not None and column.default.arg is not None
                        else None
                    )
                    if default is None:
                        # A NOT NULL column with no default cannot be added
                        # to a populated table; add it nullable instead and
                        # let the application enforce the constraint.
                        logger.warning(
                            "Adding column %s.%s as nullable (mapped NOT NULL, no default)",
                            table.name,
                            column.name,
                        )
                    else:
                        ddl += f" DEFAULT {default!r}"
                logger.info("Schema migration: %s", ddl)
                conn.execute(text(ddl)
                )

        # Retired columns (v3.0.0): two product columns were removed —
        # this is not a financial system. Drop them from pre-v3.0.0
        # databases when present; a failure is logged, never fatal.
        retired = {"products": ("price", "currency")}
        for table_name, columns in retired.items():
            if table_name not in existing_tables:
                continue
            present = {c["name"] for c in inspector.get_columns(table_name)}
            for column_name in columns:
                if column_name not in present:
                    continue
                drop_ddl = (
                    f"ALTER TABLE {preparer.quote(table_name)} "
                    f"DROP COLUMN {preparer.quote(column_name)}"
                )
                try:
                    conn.execute(text(drop_ddl))
                    logger.info("Schema migration: %s", drop_ddl)
                except Exception as e:  # noqa: BLE001 - old engines may lack DROP COLUMN
                    logger.warning(
                        "Could not drop retired column %s.%s: %s",
                        table_name, column_name, e,
                    )

        # Avatar column widening (v3.0.13 fix): users.avatar_url was plain
        # TEXT (64KB on MySQL) while the API accepts data URLs up to ~3MB,
        # so saving a phone-photo avatar 500'd at commit. Fresh databases
        # get MEDIUMTEXT from the model; widen pre-existing columns here.
        # MySQL-only and best-effort — a failure is logged, never fatal.
        if engine.dialect.name == "mysql" and "users" in existing_tables:
            try:
                col_row = conn.execute(
                    text("SHOW COLUMNS FROM `users` LIKE 'avatar_url'")
                ).fetchone()
                if col_row is not None and str(col_row[1]).lower() == "text":
                    widen_ddl = "ALTER TABLE `users` MODIFY `avatar_url` MEDIUMTEXT NULL"
                    conn.execute(text(widen_ddl))
                    logger.info("Schema migration: %s", widen_ddl)
            except Exception as e:  # noqa: BLE001 - never break startup
                logger.warning("Could not widen users.avatar_url: %s", e)

        # System-setting value widening (v3.0.13 fix): system_settings.value
        # was plain TEXT (64KB) while logo_url may hold a downscaled logo
        # data URL (up to 200KB by validation), so saving a logo 500'd at
        # commit the same way the avatar did. Same pattern as above.
        if engine.dialect.name == "mysql" and "system_settings" in existing_tables:
            try:
                col_row = conn.execute(
                    text("SHOW COLUMNS FROM `system_settings` LIKE 'value'")
                ).fetchone()
                if col_row is not None and str(col_row[1]).lower() == "text":
                    widen_ddl = "ALTER TABLE `system_settings` MODIFY `value` MEDIUMTEXT NOT NULL"
                    conn.execute(text(widen_ddl))
                    logger.info("Schema migration: %s", widen_ddl)
            except Exception as e:  # noqa: BLE001 - never break startup
                logger.warning("Could not widen system_settings.value: %s", e)

        # Email lowercasing (security audit, F7): login/register now
        # normalize emails to lowercase, so a pre-existing account
        # created with an uppercase email would no longer be found
        # by a normalized login. Lowercase stored emails once.
        # LOWER() works on both SQLite and MySQL; best-effort and
        # never fatal (a case-colliding pair would fail the unique
        # constraint and is logged, not fatal).
        if "users" in existing_tables:
            try:
                u = preparer.quote("users")
                em = preparer.quote("email")
                result = conn.execute(
                    text(f"UPDATE {u} SET {em} = LOWER({em}) WHERE {em} != LOWER({em})")
                )
                if result.rowcount:
                    logger.info("Schema migration: lowercased %s user email(s)", result.rowcount)
            except Exception as e:  # noqa: BLE001 - never break startup
                logger.warning("Could not lowercase user emails: %s", e)


def _default_session_hours() -> str:
    """ACCESS_TOKEN_EXPIRE_MINUTES as whole hours, clamped 1..720 —
    mirrors services.settings.default_session_duration_hours (kept
    local so seeding never imports the settings service)."""
    return str(min(720, max(1, round(ACCESS_TOKEN_EXPIRE_MINUTES / 60))))


def seed_settings(db):
    """Seed the system settings the app depends on, if they are missing."""
    from datetime import date

    from config import APP_VERSION
    from models import SystemSetting

    defaults = {
        "app_version": APP_VERSION,
        "latest_version": APP_VERSION,
        "last_updated": date.today().isoformat(),
        # Branding (v2.2): the site name and logo shown in the sidebar and
        # on the login page; both are editable from Settings.
        "site_name": "License Manager Pro",
        "logo_url": "./logo.svg",
        # Per-theme logos (v3.0.17): one logo per theme; unset falls
        # back to logo_url above, then to the default logo.
        "logo_url_light": "",
        "logo_url_dark": "",
        # Dashboard widget list caps (v3.0.19): how many news items /
        # list rows a widget shows before it scrolls internally.
        # Site-wide; editable in Settings -> Widget settings.
        "widget_news_visible": "2",
        "widget_list_rows": "5",
        # License security defaults (v2.3): strict validation, all locks
        # enforced, missing lock data denies. See services/license_security.
        "license_security": (
            '{"strictness": "strict", "enforce_domain_lock": true, '
            '"enforce_ip_lock": true, "enforce_install_path_lock": true, '
            '"enforce_activation_limit": true, "missing_lock_behavior": "deny"}'
        ),
        # Panel domain (v3.0): the admin-configured domain the panel runs
        # on; empty means "use the request host". Editable in Settings.
        "panel_domain": "",
        # Maintenance mode (v3.0): off by default; the message is shown to
        # visitors while maintenance is on (empty = the frontend default).
        "maintenance_mode": "off",
        "maintenance_message": "",
        # Date calendar (v3.0): gregorian | jalali | hijri.
        # v3.0.19 fix: default is jalali (Shamsi), not gregorian.
        "date_calendar": "jalali",
        # Auto-strip 4-byte characters (v3.0): on by default — MySQL
        # utf8 cannot store emoji; off keeps input untouched.
        "strip_4byte": "on",
        # 2FA delivery channel (v3.0): totp | email | sms.
        "twofa_channel": "totp",
        # 2FA SMS pattern (v3.0.14): IPPanel pattern code (empty = not
        # set, free-text SMS) + the variable name carrying the code.
        "twofa_sms_pattern": "",
        "twofa_sms_pattern_var": "code",
        # Login SMS (phone login): its own pattern + variable +
        # free-text template, separate from the 2FA settings. The
        # template defaults to Persian and must contain %code%.
        "login_sms_pattern": "",
        "login_sms_pattern_var": "code",
        "login_sms_text": "کد ورود شما: %code%",
        # Login SMS code policy (OTP round): 6 digits, 300s TTL,
        # 60s resend cooldown, 3 max resends, 600s block. These
        # govern the PHONE LOGIN flow only — 2FA codes stay fixed
        # at 6 digits / 5 minutes and never read these keys.
        "login_sms_code_length": "6",
        "login_sms_code_ttl_seconds": "300",
        "login_sms_resend_cooldown_seconds": "60",
        "login_sms_max_resends": "3",
        "login_sms_resend_block_seconds": "600",
        # Customer mobile verification (کاربران round): its own
        # IPPanel pattern + variable + free-text template, separate
        # from the login/2FA SMS settings. The OTP code policy
        # (length/TTL/cooldown/max resends/block) reuses the
        # login-SMS settings above.
        "customer_sms_pattern": "",
        "customer_sms_pattern_var": "code",
        "customer_sms_text": "کد تأیید شماره موبایل شما: %code%",
        # System encoding (v3.0): response charset; utf-8 default. This
        # NEVER changes the database charset or stored data.
        "system_encoding": "utf-8",
        # Product & license notes (v3.0): on by default.
        "product_notes_enabled": "on",
        # System currency (2026-12-15): toman | rial. Period prices
        # are whole amounts in this currency, stored as entered —
        # switching relabels, never converts.
        "system_currency": "toman",
        # Web terminal: gate confirmation mode (password | totp) and
        # the blocked-commands JSON list (empty = nothing blocked).
        # Main-admin-only settings; existing installs pick the
        # defaults up here on the next start.
        "terminal_gate_mode": "password",
        "terminal_blocked_commands": "[]",
        # Session lifetime in hours (main-admin setting). Seeded
        # from the ACCESS_TOKEN_EXPIRE_MINUTES env default so an
        # existing install keeps its current session length.
        "session_duration_hours": _default_session_hours(),
        # JSON configs (v3.0) — written by their dedicated endpoints.
        "sms_config": '{"active_provider": "", "providers": {"ippanel": {}}}',
        "email_config": "{}",
        "telegram_config": '{"bot_token": "", "chat_ids": []}',
        "notification_channels": "{}",
        # Addon feature switches (Settings -> Security, main admin):
        # both ON by default — IPPanel preserves existing behaviour,
        # Jibit's menu stays permission-gated and needs keys.
        "feature_ippanel_enabled": "on",
        "feature_jibit_enabled": "on",
        # Jibit keys JSON, written by /api/jibit/settings only.
        "jibit_config": "{}",
        # Finance round defaults.
        "vat_percent": "10",
        "official_invoice_enabled": "on",
        "proforma_validity_days": "7",
        "seller_name": "", "seller_economic_code": "",
        "seller_national_id": "", "seller_register_number": "",
        "seller_province": "", "seller_county": "", "seller_city": "",
        "seller_address": "", "seller_postal_code": "", "seller_phone": "",
        "invoice_signature_url": "", "invoice_stamp_url": "",
        "invoice_notes": "",
        # Analytics + SEO defaults (2026-12-16): no GA id = nothing
        # injected on public pages; consent banner on; IP anonymize
        # on; 90-day retention; Search Console unconfigured.
        "ga_measurement_id": "",
        "gtm_container_id": "",
        "ga_consent_enabled": "on",
        "ga_ip_anonymize": "on",
        "analytics_retention_days": "90",
        "gsc_site_url": "",
        "gsc_service_account_json": "",
        "ga4_property_id": "",
        "ga4_service_account_json": "",
    }
    for key, value in defaults.items():
        existing = db.query(SystemSetting).filter(SystemSetting.key == key).first()
        if existing is None:
            db.add(SystemSetting(key=key, value=value))
    db.commit()


def seed_roles(db):
    """Seed the four built-in roles (v2.3) if they are missing.

    v3.0.4: existing installs keep their stored builtin rows, so the
    permissions added in this version are MERGED into those rows
    (added only, never removed — an admin's deliberate removal of an
    old permission is untouched).
    """
    import json

    from models import Role
    from utils.permissions import (
        ROLE_PERMISSIONS,
        ROLE_PERMISSION_ADDITIONS_SMS_READ,
        ROLE_PERMISSION_ADDITIONS_V304,
        ROLE_PERMISSION_ADDITIONS_V306,
        REMOVED_PERMISSIONS,
    )

    for slug, perms in ROLE_PERMISSIONS.items():
        if slug == "user":
            continue  # legacy alias, not a real role
        existing = db.query(Role).filter(Role.slug == slug).first()
        if existing is None:
            db.add(
                Role(
                    name=slug.capitalize(),
                    slug=slug,
                    description=None,
                    permissions=json.dumps(sorted(perms)),
                    is_builtin=True,
                )
            )
        else:
            additions = (
                ROLE_PERMISSION_ADDITIONS_V304.get(slug, set())
                | ROLE_PERMISSION_ADDITIONS_V306.get(slug, set())
                | ROLE_PERMISSION_ADDITIONS_SMS_READ.get(slug, set())
            )
            try:
                stored = set(json.loads(existing.permissions or "[]"))
            except (ValueError, TypeError):
                stored = set()
            merged = (stored | set(additions)) - REMOVED_PERMISSIONS
            if merged != stored:
                existing.permissions = json.dumps(sorted(merged))
    db.commit()
