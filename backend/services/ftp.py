"""FTP (Pure-FTPd) administration service — aaPanel-style FTP page.

The panel user (``lmp``) is not root, so every host operation goes
through the pinned privileged helper backend/ftp_helper.py via
``sudo -n`` (see that module for the protocol and the sudoers
reasoning). This layer owns: payload validation (shared with the
helper by import, so both sides enforce identical rules), the panel
DB metadata (FtpAccount rows — never passwords), server settings
(one JSON blob in system_settings, the WAF pattern), FTPS certificate
parsing/validation (cryptography; the private key is forwarded to
the helper on stdin and never stored or returned), and log parsing.

Demo mode is frontend-only (static mock); there is no backend demo
path to keep in parity.
"""
import json
import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

import ftp_helper
from ftp_helper import HelperError
from models import FtpAccount
from services import cron as cron_service
from services.command_runner import CommandError, run_command
from services.settings import get_setting_default, update_setting

logger = logging.getLogger(__name__)

SETTINGS_KEY = "ftp_settings"
DEFAULT_SETTINGS = dict(ftp_helper.DEFAULT_SETTINGS)
ALLOWED_HOME_ROOTS = ftp_helper.ALLOWED_HOME_ROOTS

# Re-exported pure validators/renderers (single source: ftp_helper,
# so the config root writes is exactly what the tests render).
validate_username = ftp_helper.validate_username
validate_password = ftp_helper.validate_password
render_debian_conf = ftp_helper.render_debian_conf
render_rhel_conf = ftp_helper.render_rhel_conf
tls_mode = ftp_helper.tls_mode


class FtpError(Exception):
    """Base FTP error; ``status_code`` is the HTTP status to return."""

    status_code = 400

    def __init__(self, detail, status_code=None):
        super().__init__(detail)
        self.detail = detail
        if status_code is not None:
            self.status_code = status_code


def _as_ftp_error(exc):
    if isinstance(exc, HelperError):
        return FtpError(exc.detail, status_code=exc.code)
    return exc


def validate_home(home):
    try:
        return ftp_helper.validate_home(
            home, str(cron_service.install_dir()))
    except HelperError as exc:
        raise _as_ftp_error(exc) from exc


def validate_account_payload(data, partial=False):
    """Validate a create/update payload; returns cleaned fields
    (password included only when present — the router must never
    audit-log the returned dict wholesale)."""
    if not isinstance(data, dict):
        raise FtpError("request body must be an object")
    allowed = {"username", "password", "home", "home_directory", "home_dir",
               "quota_mb", "bandwidth_kbps", "enabled"}
    unknown = set(data) - allowed
    if unknown:
        raise FtpError(f"unknown fields: {', '.join(sorted(unknown))}")
    out = {}
    try:
        if not partial or "username" in data:
            out["username"] = validate_username(data.get("username"))
        if "password" in data and data["password"] is not None:
            out["password"] = validate_password(data["password"])
        elif not partial:
            raise FtpError("password is required")
        home = data.get("home") or data.get("home_directory") or data.get("home_dir")
        if not partial and not home:
            # aaPanel-style default home when the admin leaves it blank.
            home = f"/home/ftp/{out['username']}"
        if not partial or home is not None:
            out["home"] = validate_home(home)
        if not partial or "quota_mb" in data:
            out["quota_mb"] = ftp_helper.validate_non_negative_int(
                data.get("quota_mb") or 0, "quota_mb", 10_000_000)
        if not partial or "bandwidth_kbps" in data:
            out["bandwidth_kbps"] = ftp_helper.validate_non_negative_int(
                data.get("bandwidth_kbps") or 0, "bandwidth_kbps",
                10_000_000)
        if not partial or "enabled" in data:
            enabled = data.get("enabled", True)
            if not isinstance(enabled, bool):
                raise FtpError("enabled must be a boolean")
            out["enabled"] = enabled
    except HelperError as exc:
        raise _as_ftp_error(exc) from exc
    return out


# ---------------------------------------------------------------------------
# Settings (one typed JSON blob: ftp_settings, WAF pattern)
# ---------------------------------------------------------------------------

def _sanitize_settings(raw):
    out = dict(DEFAULT_SETTINGS)
    if isinstance(raw, dict):
        for key in DEFAULT_SETTINGS:
            if key in raw:
                out[key] = raw[key]
    try:
        return ftp_helper.validate_settings(out)
    except HelperError:
        logger.warning("Stored ftp_settings invalid; using defaults")
        return dict(DEFAULT_SETTINGS)


def load_settings(db: Session) -> dict:
    raw = get_setting_default(db, SETTINGS_KEY, "")
    if not raw:
        return dict(DEFAULT_SETTINGS)
    try:
        return _sanitize_settings(json.loads(raw))
    except ValueError:
        logger.warning("Stored ftp_settings is not valid JSON; defaults")
        return dict(DEFAULT_SETTINGS)


def save_settings(db: Session, settings: dict) -> None:
    update_setting(db, SETTINGS_KEY, json.dumps(settings))


def validate_settings_partial(data, current):
    if not isinstance(data, dict):
        raise FtpError("settings must be an object")
    data = dict(data)
    for alias, canonical in (("passive_min_port", "passive_min"),
                             ("passive_max_port", "passive_max")):
        if alias in data and canonical not in data:
            data[canonical] = data.pop(alias)
        else:
            data.pop(alias, None)
    unknown = set(data) - set(DEFAULT_SETTINGS)
    if unknown:
        raise FtpError(f"unknown settings: {', '.join(sorted(unknown))}")
    merged = dict(current)
    merged.update(data)
    # Disabling FTPS also clears force-TLS (validate_settings would
    # otherwise re-enable FTPS from a stale force flag).
    if data.get("ftps_enabled") is False and "force_tls" not in data:
        merged["force_tls"] = False
    try:
        return ftp_helper.validate_settings(merged)
    except HelperError as exc:
        raise _as_ftp_error(exc) from exc


def panel_domain(db: Session):
    domain = get_setting_default(db, "panel_domain", "").strip()
    return domain or None


# ---------------------------------------------------------------------------
# Certificate parsing / validation (FTPS)
# ---------------------------------------------------------------------------

def parse_certificate(cert_pem):
    """Public metadata of the first cert in a PEM bundle. Never
    raises: returns None when unparsable."""
    if not cert_pem:
        return None
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives.serialization import (
            Encoding, PublicFormat,
        )
        cert = x509.load_pem_x509_certificate(cert_pem.encode("utf-8"))
    except Exception:
        return None
    try:
        sans = list(cert.extensions.get_extension_for_class(
            x509.SubjectAlternativeName).value.get_values_for_type(
                x509.DNSName))
    except Exception:
        sans = []
    not_after = cert.not_valid_after_utc
    not_before = cert.not_valid_before_utc
    now = datetime.now(timezone.utc)
    return {
        "subject": cert.subject.rfc4514_string(),
        "issuer": cert.issuer.rfc4514_string(),
        "sans": sans,
        "not_before": not_before.isoformat(),
        "not_after": not_after.isoformat(),
        "days_left": (not_after - now).days,
        "expired": not_after < now,
        "self_signed": cert.subject == cert.issuer,
        "_spki": cert.public_key().public_bytes(
            Encoding.DER, PublicFormat.SubjectPublicKeyInfo),
    }


def validate_custom_certificate(cert_pem, key_pem):
    """Validate an uploaded cert+key pair; returns public metadata
    (no key material). Mismatched pair / unparsable PEM -> 400.
    An expired cert is accepted but flagged (``expired: true``) so
    the admin sees it in status instead of a silent failure."""
    if not isinstance(cert_pem, str) or "BEGIN CERTIFICATE" not in cert_pem:
        raise FtpError("cert_pem is not a PEM certificate")
    if not isinstance(key_pem, str) or "PRIVATE KEY" not in key_pem:
        raise FtpError("key_pem is not a PEM private key")
    if len(cert_pem) > 65536 or len(key_pem) > 65536:
        raise FtpError("certificate/key PEM is too large")
    meta = parse_certificate(cert_pem)
    if meta is None:
        raise FtpError("cert_pem could not be parsed as an X.509 certificate")
    try:
        from cryptography.hazmat.primitives.serialization import (
            Encoding, PublicFormat, load_pem_private_key,
        )
        key = load_pem_private_key(key_pem.encode("utf-8"), password=None)
    except Exception:
        raise FtpError(
            "key_pem could not be parsed as an unencrypted PEM "
            "private key") from None
    key_spki = key.public_key().public_bytes(
        Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    if key_spki != meta.pop("_spki"):
        raise FtpError("the private key does not match the certificate")
    return meta


def ssl_status(settings, helper_ssl):
    """Shape the ssl block for status/settings/SSL endpoints from the
    helper's cert state (public cert PEM parsed here, then dropped)."""
    helper_ssl = helper_ssl or {}
    meta = parse_certificate(helper_ssl.get("cert_pem"))
    if meta is not None:
        meta.pop("_spki", None)
    source = helper_ssl.get("source", "none")
    if meta is None:
        source = "none"
    return {
        "enabled": bool(settings.get("ftps_enabled")),
        "force_tls": bool(settings.get("force_tls")),
        "source": source,
        "letsencrypt_available":
            bool(helper_ssl.get("letsencrypt_available")),
        "letsencrypt_domain": helper_ssl.get("letsencrypt_domain"),
        "custom_present": bool(helper_ssl.get("custom_present")),
        "issuer": meta["issuer"] if meta else None,
        "subject": meta["subject"] if meta else None,
        "sans": meta["sans"] if meta else [],
        "not_before": meta["not_before"] if meta else None,
        "not_after": meta["not_after"] if meta else None,
        "days_left": meta["days_left"] if meta else None,
        "expired": meta["expired"] if meta else False,
        "self_signed": meta["self_signed"] if meta else False,
    }


# ---------------------------------------------------------------------------
# Log parsing (pure)
# ---------------------------------------------------------------------------

_LOGIN_RE = re.compile(r"(\S+) is now logged in")
_LOGIN_FAIL_RE = re.compile(
    r"Authentication failed for user \[([^\]]+)\]")
_TRANSFER_RE = re.compile(r"\b(uploaded|downloaded)\b")
_IP_RE = re.compile(r"\((?:[^@()]*@)?(\d{1,3}(?:\.\d{1,3}){3})\)")
_TIME_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:?\d{2})?)")


def parse_log_line(line):
    time_match = _TIME_RE.match(line)
    ip_match = _IP_RE.search(line)
    entry_type = "other"
    username = None
    login = _LOGIN_RE.search(line)
    failed = _LOGIN_FAIL_RE.search(line)
    transfer = _TRANSFER_RE.search(line)
    if login:
        entry_type, username = "login", login.group(1)
    elif failed:
        entry_type, username = "login_failed", failed.group(1)
    elif transfer:
        entry_type = "upload" if transfer.group(1) == "uploaded" \
            else "download"
        user_match = re.search(r"\(([^@()]+)@\d", line)
        username = user_match.group(1) if user_match else None
    return {
        "time": time_match.group(1) if time_match else None,
        "username": username,
        "ip": ip_match.group(1) if ip_match else None,
        "type": entry_type,
        "message": line.strip()[:500],
    }


def parse_logs(lines, q=None, limit=100, offset=0):
    entries = [parse_log_line(line) for line in lines if line.strip()]
    entries.reverse()  # newest first
    if q:
        needle = q.lower()
        entries = [e for e in entries
                   if needle in e["message"].lower()
                   or needle in (e["username"] or "").lower()]
    total = len(entries)
    return {"logs": entries[offset:offset + limit], "total": total,
            "limit": limit, "offset": offset}


def last_logins(lines):
    """{username: iso-time} of the most recent successful login."""
    result = {}
    for line in lines:
        entry = parse_log_line(line)
        if entry["type"] == "login" and entry["username"] \
                and entry["time"]:
            result[entry["username"]] = entry["time"]
    return result


# ---------------------------------------------------------------------------
# Service (helper runner injectable for tests, firewall pattern)
# ---------------------------------------------------------------------------

def helper_path():
    override = os.environ.get("LMP_FTP_HELPER")
    if override:
        return Path(override)
    return cron_service.install_dir() / "backend" / "ftp_helper.py"


def _default_runner(argv, input_text=None):
    return run_command(argv, timeout=60, sudo=True, input_text=input_text)


class FtpService:
    def __init__(self, runner=None):
        self._runner = runner or _default_runner

    def _helper(self, payload):
        argv = [str(cron_service.python_path()), str(helper_path())]
        try:
            proc = self._runner(argv, input_text=json.dumps(payload))
        except CommandError as exc:
            # sudo refusal / missing helper: honest 503, never fake.
            raise FtpError(
                "the FTP helper could not run (sudoers drop-in "
                f"missing?): {exc}", status_code=503) from exc
        try:
            result = json.loads(proc.stdout or "{}")
        except ValueError:
            raise FtpError(
                "the FTP helper returned an unreadable response",
                status_code=503) from None
        if not result.get("ok"):
            if result.get("error_key"):
                # Structured detail: the UI translates error_key and
                # shows the journal tail (the real cause).
                raise FtpError(
                    {"error_key": result["error_key"],
                     "message": result.get("error", "FTP helper error"),
                     "journal": result.get("journal"),
                     "rolled_back": bool(result.get("rolled_back"))},
                    status_code=result.get("code", 503))
            raise FtpError(result.get("error", "FTP helper error"),
                           status_code=result.get("code", 503))
        return result

    # -- status / settings -------------------------------------------------
    def _status_or_degraded(self, db):
        try:
            return self._helper(
                {"command": "status", "domain_hint": panel_domain(db)}), None
        except FtpError as exc:
            # The page must still load (installed=false + the reason)
            # when sudo/the helper is unavailable, not 503 wholesale.
            return {"installed": False, "running": False,
                    "version": None, "ssl": {}}, exc.detail

    def status(self, db):
        settings = load_settings(db)
        helper, helper_error = self._status_or_degraded(db)
        account_count = db.query(FtpAccount).count()
        host = panel_domain(db)
        return {
            "installed": helper["installed"],
            "running": helper["running"],
            "version": helper.get("version"),
            "port": settings["port"],
            "passive_min": settings["passive_min"],
            "passive_max": settings["passive_max"],
            "passive_min_port": settings["passive_min"],
            "passive_max_port": settings["passive_max"],
            "passive_port_range": {
                "min": settings["passive_min"],
                "max": settings["passive_max"],
            },
            "max_clients": settings["max_clients"],
            "ftps_enabled": settings["ftps_enabled"],
            "force_tls": settings["force_tls"],
            "tls_enabled": settings["ftps_enabled"],
            "anonymous": False,
            "chroot": True,
            "account_count": account_count,
            "accounts_count": account_count,
            "connection": {
                "host": host,
                "port": settings["port"],
                "passive_min": settings["passive_min"],
                "passive_max": settings["passive_max"],
                "ftps_enabled": settings["ftps_enabled"],
                "force_tls": settings["force_tls"],
            },
            "ssl": ssl_status(settings, helper.get("ssl")),
            "helper_error": helper_error,
        }

    def get_settings(self, db):
        settings = load_settings(db)
        helper, helper_error = self._status_or_degraded(db)
        return {
            **settings,
            "passive_min_port": settings["passive_min"],
            "passive_max_port": settings["passive_max"],
            "anonymous": False,
            "chroot": True,
            "installed": helper["installed"],
            "running": helper["running"],
            "ssl": ssl_status(settings, helper.get("ssl")),
            "helper_error": helper_error,
        }

    def update_settings(self, db, data):
        current = load_settings(db)
        merged = validate_settings_partial(data, current)
        result = self._helper({
            "command": "apply-settings", "settings": merged,
            "domain_hint": panel_domain(db),
        })
        # Saved only after the helper accepted them (e.g. FTPS without
        # a certificate is rejected and nothing is stored). When
        # Pure-FTPd is absent the settings are still stored so they
        # apply on first start after a repair installs it.
        save_settings(db, merged)
        return {**self.get_settings(db),
                "applied": result.get("installed", False),
                "restarted": result.get("restarted", False)}

    def service_action(self, db, action):
        if action not in ("start", "stop", "restart"):
            raise FtpError("action must be start, stop or restart")
        result = self._helper({
            "command": "service", "action": action,
            "settings": load_settings(db),
            "domain_hint": panel_domain(db),
        })
        return {"ok": True, "action": action,
                "running": result.get("running", False)}

    # -- accounts ------------------------------------------------------------
    def serialize(self, account, last_login=None):
        return {
            "id": account.id,
            "username": account.username,
            "home": account.home_directory,
            "home_directory": account.home_directory,
            "home_dir": account.home_directory,
            "enabled": account.enabled,
            "quota_mb": account.quota_mb,
            "bandwidth_kbps": account.bandwidth_kbps,
            "created_by": account.created_by,
            "created_at": account.created_at.isoformat()
            if account.created_at else None,
            "updated_at": account.updated_at.isoformat()
            if account.updated_at else None,
            "last_login": last_login,
        }

    def list_accounts(self, db):
        accounts = db.query(FtpAccount).order_by(
            FtpAccount.username).all()
        logins = {}
        try:
            lines = self._helper({"command": "logs", "limit": 2000}
                                 ).get("lines", [])
            logins = last_logins(lines)
        except FtpError:
            pass  # last_login is best-effort; the list must still load
        return {"accounts": [
            self.serialize(a, logins.get(a.username)) for a in accounts]}

    def _get_account(self, db, username):
        account = db.query(FtpAccount).filter(
            FtpAccount.username == username).first()
        if account is None:
            raise FtpError(
                f"FTP account {username!r} not found", status_code=404)
        return account

    def create_account(self, db, data, created_by):
        cleaned = validate_account_payload(data)
        existing = db.query(FtpAccount).filter(
            FtpAccount.username == cleaned["username"]).first()
        if existing is not None:
            raise FtpError(
                f"FTP account {cleaned['username']!r} already exists",
                status_code=409)
        self._helper({"command": "useradd", **cleaned})
        account = FtpAccount(
            username=cleaned["username"],
            home_directory=cleaned["home"],
            quota_mb=cleaned["quota_mb"],
            bandwidth_kbps=cleaned["bandwidth_kbps"],
            enabled=cleaned["enabled"],
            created_by=created_by,
        )
        db.add(account)
        try:
            db.commit()
        except Exception:
            db.rollback()
            try:  # roll the virtual user back too
                self._helper({"command": "userdel",
                              "username": cleaned["username"],
                              "home": cleaned["home"],
                              "delete_files": False})
            except FtpError:
                logger.warning("FTP useradd rollback failed for %s",
                               cleaned["username"])
            raise
        db.refresh(account)
        return self.serialize(account)

    def update_account(self, db, username, data):
        account = self._get_account(db, username)
        if isinstance(data, dict) and data.get("username") not in (
                None, username):
            raise FtpError("username cannot be changed")
        if isinstance(data, dict) and data.get("password") is not None:
            raise FtpError(
                "use POST /accounts/{username}/password to change "
                "the password")
        cleaned = validate_account_payload(
            {**data, "username": username}, partial=True)
        merged = {
            "home": cleaned.get("home", account.home_directory),
            "quota_mb": cleaned.get("quota_mb", account.quota_mb),
            "bandwidth_kbps": cleaned.get(
                "bandwidth_kbps", account.bandwidth_kbps),
            "enabled": cleaned.get("enabled", account.enabled),
        }
        self._helper({"command": "usermod", "username": username,
                      **merged})
        account.home_directory = merged["home"]
        account.quota_mb = merged["quota_mb"]
        account.bandwidth_kbps = merged["bandwidth_kbps"]
        account.enabled = merged["enabled"]
        db.commit()
        db.refresh(account)
        return self.serialize(account)

    def reset_password(self, db, username, password):
        account = self._get_account(db, username)
        try:
            validate_password(password)
        except HelperError as exc:
            raise _as_ftp_error(exc) from exc
        self._helper({"command": "passwd", "username": username,
                      "password": password,
                      "enabled": account.enabled})
        return {"ok": True, "username": username}

    def delete_account(self, db, username, delete_files=False):
        account = self._get_account(db, username)
        result = self._helper({
            "command": "userdel", "username": username,
            "home": account.home_directory,
            "delete_files": bool(delete_files),
        })
        db.delete(account)
        db.commit()
        return {"ok": True, "username": username,
                "files_deleted": result.get("files_deleted", False)}

    # -- logs ------------------------------------------------------------------
    def logs(self, q=None, limit=100, offset=0):
        if isinstance(limit, bool) or not isinstance(limit, int) \
                or not 1 <= limit <= 200:
            raise FtpError("limit must be between 1 and 200")
        if isinstance(offset, bool) or not isinstance(offset, int) \
                or offset < 0:
            raise FtpError("offset must be a non-negative integer")
        lines = self._helper({"command": "logs", "limit": 5000}
                             ).get("lines", [])
        return parse_logs(lines, q=q, limit=limit, offset=offset)

    # -- FTPS certificate --------------------------------------------------------
    def get_ssl(self, db):
        settings = load_settings(db)
        helper, _error = self._status_or_degraded(db)
        return ssl_status(settings, helper.get("ssl"))

    def _apply_if_ftps_enabled(self, db):
        settings = load_settings(db)
        if settings["ftps_enabled"]:
            self._helper({
                "command": "apply-settings", "settings": settings,
                "domain_hint": panel_domain(db)})

    def upload_custom_certificate(self, db, cert_pem, key_pem):
        meta = validate_custom_certificate(cert_pem, key_pem)
        self._helper({"command": "ssl-custom", "cert_pem": cert_pem,
                      "key_pem": key_pem,
                      "domain_hint": panel_domain(db)})
        self._apply_if_ftps_enabled(db)
        return {**self.get_ssl(db), "uploaded": meta}

    def use_letsencrypt_certificate(self, db):
        self._helper({"command": "ssl-use-letsencrypt",
                      "domain_hint": panel_domain(db)})
        self._apply_if_ftps_enabled(db)
        return self.get_ssl(db)

    def delete_custom_certificate(self, db):
        settings = load_settings(db)
        current = self.get_ssl(db)
        if settings["ftps_enabled"] \
                and current["source"] == "custom" \
                and not current["letsencrypt_available"]:
            raise FtpError(
                "FTPS is enabled with this custom certificate and no "
                "Let's Encrypt certificate is available; disable FTPS "
                "or upload another certificate first")
        self._helper({"command": "ssl-delete-custom",
                      "domain_hint": panel_domain(db)})
        self._apply_if_ftps_enabled(db)
        return self.get_ssl(db)
