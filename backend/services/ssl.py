"""Panel SSL page service (aaPanel-style) — the panel's own HTTPS cert.

Reuses the installer's machinery: certbot --nginx (Step 10), the
nginx vhost it rewrites, Let's Encrypt certs under
/etc/letsencrypt/live/<domain>/. All privileged work goes through
the pinned backend/ssl_helper.py via ``sudo -n`` (stage → nginx -t →
reload → TLS-handshake verify → byte-exact rollback on failure; see
that module). This layer validates uploads (cert/key pair + chain,
via cryptography), parses certificate metadata, and stores the
desired settings (one JSON blob, WAF/FTP pattern). Private keys are
forwarded to the helper on stdin only — never stored in the panel
DB, never returned, never audit-logged.

Demo mode is frontend-only; no backend demo path exists.
"""
import json
import logging
import os
import re
from pathlib import Path

from sqlalchemy.orm import Session

import ssl_helper
from services import cron as cron_service
from services.command_runner import CommandError, run_command
from services.ftp import parse_certificate, validate_custom_certificate
from services.settings import get_setting_default, update_setting

logger = logging.getLogger(__name__)

SETTINGS_KEY = "ssl_settings"
DEFAULT_SETTINGS = {"auto_renew": True, "force_https": False,
                    "hsts": True}
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_DOMAIN_RE = ssl_helper._DOMAIN_RE


class SslError(Exception):
    status_code = 400

    def __init__(self, detail, status_code=None):
        super().__init__(detail)
        self.detail = detail
        if status_code is not None:
            self.status_code = status_code


def load_settings(db: Session) -> dict:
    raw = get_setting_default(db, SETTINGS_KEY, "")
    out = dict(DEFAULT_SETTINGS)
    if raw:
        try:
            stored = json.loads(raw)
            if isinstance(stored, dict):
                for key in DEFAULT_SETTINGS:
                    if isinstance(stored.get(key), bool):
                        out[key] = stored[key]
        except ValueError:
            logger.warning("Stored ssl_settings invalid; defaults")
    return out


def save_settings(db: Session, settings: dict) -> None:
    update_setting(db, SETTINGS_KEY, json.dumps(settings))


def validate_settings_partial(data, current):
    if not isinstance(data, dict):
        raise SslError("settings must be an object")
    unknown = set(data) - set(DEFAULT_SETTINGS)
    if unknown:
        raise SslError(f"unknown settings: {', '.join(sorted(unknown))}")
    merged = dict(current)
    for key, value in data.items():
        if not isinstance(value, bool):
            raise SslError(f"{key} must be a boolean")
        merged[key] = value
    return merged


def panel_domain(db: Session):
    domain = get_setting_default(db, "panel_domain", "").strip()
    return domain or None


def validate_chain(cert_pem, chain_pem):
    """Validate an optional chain bundle; returns the fullchain PEM
    (leaf + chain). Each chain cert must parse, and the leaf must be
    issued by the first chain cert (signature-checked when the
    cryptography version supports it)."""
    if not chain_pem:
        return cert_pem
    if not isinstance(chain_pem, str) \
            or "BEGIN CERTIFICATE" not in chain_pem:
        raise SslError("chain_pem is not a PEM certificate bundle")
    if len(chain_pem) > 65536:
        raise SslError("chain_pem is too large")
    from cryptography import x509
    blocks = re.findall(
        r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
        chain_pem, re.DOTALL)
    if not blocks:
        raise SslError("chain_pem contains no certificates")
    try:
        leaf = x509.load_pem_x509_certificate(cert_pem.encode("utf-8"))
        chain = [x509.load_pem_x509_certificate(b.encode("utf-8"))
                  for b in blocks]
    except Exception:
        raise SslError("chain_pem could not be parsed") from None
    if leaf.subject == leaf.issuer:
        raise SslError(
            "a self-signed certificate cannot have a chain; upload it "
            "without chain_pem")
    issuer = chain[0]
    if leaf.issuer != issuer.subject:
        raise SslError(
            "the chain does not issue this certificate "
            f"(leaf issuer {leaf.issuer.rfc4514_string()!r}, chain "
            f"starts with {issuer.subject.rfc4514_string()!r})")
    verify = getattr(leaf, "verify_directly_issued_by", None)
    if verify is not None:
        try:
            verify(issuer)
        except Exception:
            raise SslError(
                "the chain signature does not verify this certificate"
            ) from None
    return cert_pem.rstrip() + "\n" + "\n".join(blocks) + "\n"


def shape_status(helper_status, settings):
    """Public status shape. The helper's cert PEM is parsed for
    metadata and then dropped — it never reaches the API response
    (and no key ever reaches this layer at all)."""
    meta = parse_certificate(helper_status.get("cert_pem"))
    if meta is not None:
        meta.pop("_spki", None)
    source = helper_status.get("source", "none")
    if meta is None:
        cert_type = "none"
    elif source == "letsencrypt":
        cert_type = "letsencrypt"
    elif meta["self_signed"]:
        cert_type = "self-signed"
    else:
        cert_type = "custom"
    return {
        "domain": helper_status.get("domain"),
        "sans": meta["sans"] if meta else [],
        "issuer": meta["issuer"] if meta else None,
        "subject": meta["subject"] if meta else None,
        "not_before": meta["not_before"] if meta else None,
        "not_after": meta["not_after"] if meta else None,
        "days_left": meta["days_left"] if meta else None,
        "expired": meta["expired"] if meta else False,
        "type": cert_type,
        "source": source if meta else "none",
        # Ground truth from the host (vhost/timer), not just the
        # stored desired settings.
        "auto_renew": bool(helper_status.get(
            "auto_renew", settings["auto_renew"])),
        "auto_renew_mechanism":
            helper_status.get("auto_renew_mechanism"),
        "force_https": bool(helper_status.get(
            "force_https", settings["force_https"])),
        "hsts": bool(helper_status.get("hsts", settings["hsts"])),
        "has_https": bool(helper_status.get("has_443")),
        "certbot_available":
            bool(helper_status.get("certbot_available")),
        "custom_present": bool(helper_status.get("custom_present")),
    }


def helper_path():
    override = os.environ.get("LMP_SSL_HELPER")
    if override:
        return Path(override)
    return cron_service.install_dir() / "backend" / "ssl_helper.py"


def _default_runner(argv, input_text=None):
    return run_command(argv, timeout=360, sudo=True,
                       input_text=input_text)


class SslService:
    def __init__(self, runner=None):
        self._runner = runner or _default_runner

    def _helper(self, payload):
        argv = [str(cron_service.python_path()), str(helper_path())]
        try:
            proc = self._runner(argv, input_text=json.dumps(payload))
        except CommandError as exc:
            raise SslError(
                "the SSL helper could not run (sudoers drop-in "
                f"missing?): {exc}", status_code=503) from exc
        try:
            result = json.loads(proc.stdout or "{}")
        except ValueError:
            raise SslError(
                "the SSL helper returned an unreadable response",
                status_code=503) from None
        if not result.get("ok"):
            raise SslError(result.get("error", "SSL helper error"),
                           status_code=result.get("code", 503))
        return result

    def status(self, db):
        try:
            helper = self._helper({"command": "status",
                                   "domain_hint": panel_domain(db)})
        except SslError as exc:
            # Page still loads with type=none + the reason when
            # sudo/the helper is unavailable.
            degraded = shape_status({}, load_settings(db))
            degraded["helper_error"] = exc.detail
            return degraded
        result = shape_status(helper, load_settings(db))
        result["helper_error"] = None
        return result

    def apply_letsencrypt(self, db, email, actor_email):
        email = email or actor_email
        if not email or not _EMAIL_RE.match(email):
            raise SslError("a valid email is required for Let's Encrypt")
        domain = panel_domain(db)
        if domain and not _DOMAIN_RE.match(domain):
            raise SslError(
                f"panel domain {domain!r} is not a valid domain for "
                "Let's Encrypt")
        settings = load_settings(db)
        helper = self._helper({
            "command": "apply-letsencrypt", "domain": domain,
            "email": email, "domain_hint": domain, **settings})
        return shape_status(helper, settings)

    def renew(self, db):
        settings = load_settings(db)
        helper = self._helper({"command": "renew",
                               "domain_hint": panel_domain(db)})
        return shape_status(helper, settings)

    def upload_custom(self, db, cert_pem, key_pem, chain_pem=None):
        try:
            meta = validate_custom_certificate(cert_pem, key_pem)
        except Exception as exc:  # FtpError from the shared validator
            raise SslError(getattr(exc, "detail", str(exc)),
                           status_code=getattr(exc, "status_code",
                                               400)) from exc
        fullchain = validate_chain(cert_pem, chain_pem)
        settings = load_settings(db)
        helper = self._helper({
            "command": "apply-custom", "cert_pem": fullchain,
            "key_pem": key_pem, "domain_hint": panel_domain(db),
            **settings})
        return {**shape_status(helper, settings), "uploaded": meta}

    def update_settings(self, db, data):
        merged = validate_settings_partial(data, load_settings(db))
        helper = self._helper({
            "command": "apply-settings",
            "domain_hint": panel_domain(db), **merged})
        save_settings(db, merged)
        return shape_status(helper, merged)
