"""Audit logging service.

Every mutating admin action records one AuditLog row (who did what, to
which entity, when). Logging must never break the operation it records:
a failure to write the audit row is logged and swallowed.

Security (audit-logs round): audit details must NEVER carry a secret.
Two addon-router details payloads could: database row values (an admin
can write a row holding a password/token/secret column) and raw SQL
text (``CREATE USER ... IDENTIFIED BY '...'``). log_audit therefore
sanitizes every details payload centrally, before storing it:

- any dict key naming a credential (password, secret, token, totp,
  private key, api key, ...) has its value replaced with "[redacted]";
- password literals inside free text (SQL) are replaced the same way.

Deliberately NOT redacted: the bare ``key`` / ``license_key`` fields.
License keys in audit details are intentional (M8, user decision
2026-12-04 — admin, manager and support must see them); the viewer
role gets them redacted server-side in the list endpoint instead.
"""
import json
import logging
import re

from sqlalchemy.orm import Session

from models import AuditLog

logger = logging.getLogger(__name__)

REDACTED = "[redacted]"

# Dict keys whose value is a credential. Matched case-insensitively
# as a substring, so hashed_password, totp_secret, api_key,
# access_token, ... are all caught. Bare "key" is NOT in this list
# (see the module docstring — license keys stay, per M8).
_SECRET_KEY_RE = re.compile(
    r"password|passwd|pwd|secret|token|totp|private[_-]?key|"
    r"api[_-]?key|apikey|access[_-]?key|session|credential",
    re.IGNORECASE,
)

# Password literals inside free text (SQL): IDENTIFIED BY '...',
# PASSWORD('...') / PASSWORD = '...', SET PASSWORD ... — the quoted
# literal is replaced, the statement shape is kept.
_SQL_PASSWORD_RES = [
    re.compile(
        r"(IDENTIFIED\s+BY\s+)(['\"])(?:(?!\2).)*\2", re.IGNORECASE
    ),
    re.compile(
        r"(PASSWORD\s*\(\s*)(['\"])(?:(?!\2).)*\2", re.IGNORECASE
    ),
    re.compile(
        r"(PASSWORD\s*=\s*)(['\"])(?:(?!\2).)*\2", re.IGNORECASE
    ),
]


def _sanitize_string(value: str) -> str:
    redacted = value
    for pattern in _SQL_PASSWORD_RES:
        redacted = pattern.sub(
            lambda m: f"{m.group(1)}'{REDACTED}'", redacted
        )
    return redacted


def sanitize_audit_details(details):
    """Return a copy of ``details`` with secrets stripped.

    Dicts/lists are walked recursively; a dict value whose key names
    a credential becomes "[redacted]"; string values have SQL password
    literals redacted. Anything else passes through unchanged.
    """
    if isinstance(details, dict):
        return {
            key: (REDACTED if _SECRET_KEY_RE.search(str(key)) else
                  sanitize_audit_details(value))
            for key, value in details.items()
        }
    if isinstance(details, list):
        return [sanitize_audit_details(item) for item in details]
    if isinstance(details, str):
        return _sanitize_string(details)
    return details


def log_audit(
    db: Session,
    actor_email: str,
    action: str,
    entity: str,
    entity_id: str | None,
    details: dict | None = None,
    result: str = "success",
) -> AuditLog | None:
    """Record one audit row. ``details`` is stored as a JSON string.

    ``result`` is "success" (default — every call that records a
    completed action) or "failure" (a mutation attempt the service
    rejected; the ``details`` should then carry the error).

    ``details`` is sanitized first (see sanitize_audit_details): no
    password, secret, token or other credential is ever stored.
    """
    clean_details = (
        sanitize_audit_details(details) if details is not None else None
    )
    row = AuditLog(
        actor_email=actor_email,
        action=action,
        entity=entity,
        entity_id=str(entity_id) if entity_id is not None else None,
        details=json.dumps(clean_details) if clean_details is not None else None,
        result=result,
    )
    try:
        db.add(row)
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning("Could not write audit log %s %s: %s", action, entity, exc)
        return None
    db.refresh(row)
    return row
