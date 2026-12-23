"""Audit-log listing (v2.1, admin/manager only) + deletion (v3.0, admin only).

GET /api/audit-logs returns audit rows newest first, with skip/limit
pagination (X-Total-Count header) and optional ?entity= (exact match) and
?actor= (substring match on actor_email) filters.

Audit-logs round: per-page scope filters (?scope=firewall|network|
database|terminal, matching the firewall./network./database./
terminal. action prefixes),
free-text ?q=, exact ?action=, ?from_date=/?to_date= (ISO date or
datetime), ?result=success|failure and ?entity_id= (substring). A
/summary endpoint returns per-admin / per-action / per-day counts
under the same filters.

DELETE /api/audit-logs/{id} removes one row; DELETE /api/audit-logs
removes all rows. Both require the "audit:delete" permission (admin
only in the built-in map). Unscoped deletes are deliberately NOT
audit-logged: logging a clear-all would immediately re-create a row,
and logging single deletes would be inconsistent for every caller.
Scoped deletes (?scope=<page>) DO self-log one row afterwards
(action audit.delete / audit.purge, entity=<scope>) — those actions
use the "audit.*" prefix, so they never match a page-scope filter.
"""

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from database import escape_like, get_db
from models import AuditLog
from schemas import AuditLogResponse
from utils.auth import get_current_user
from utils.key_redaction import live_license_keys, redact_details
from utils.pagination import Pagination, paginate_query, pagination_params
from utils.permissions import (
    require_permission,
    user_can_see_license_keys,
    user_has_permission,
)
from services.audit import log_audit

router = APIRouter()

# Per-page scope -> action prefix (mirrors the channel-param pattern).
SCOPE_PREFIXES = {
    "firewall": "firewall.",
    "network": "network.",
    "database": "database.",
    "terminal": "terminal.",
    "ftp": "ftp.",
    "ssl": "ssl.",
    "jibit": "jibit.",
    "files": "files.",
}

# Per-page scope -> the page's view permission. The terminal page is
# gated by terminal:use (there is no terminal:read), so the scope
# permission cannot be derived as f"{scope}:read" for every page.
SCOPE_PERMISSIONS = {
    "firewall": "firewall:read",
    "network": "network:read",
    "database": "database:read",
    "terminal": "terminal:use",
    # FTP page: the audit-log tab follows the page view permission.
    "ftp": "ftp:read",
    # SSL page: same pattern.
    "ssl": "ssl:read",
    # Jibit page: the audit-log tab follows the page view permission.
    "jibit": "jibit:read",
    # File manager page: same pattern.
    "files": "files:read",
}


def _require_audit_scope_access(
    scope: str | None = Query(default=None),
    current_user=Depends(get_current_user),
):
    """Auth for the audit list/summary endpoints.

    The log tab inherits its page's view permission: with a valid
    ?scope=<page> only that page's key (firewall:read / network:read /
    database:read / terminal:use) is required — audit:read is NOT
    also needed. The unscoped global list/summary keep requiring
    audit:read. An unknown scope falls back to audit:read here; the
    endpoint itself then rejects it with 400.
    """
    perm = SCOPE_PERMISSIONS.get(scope, "audit:read")
    if not user_has_permission(current_user, perm):
        raise HTTPException(
            status_code=403, detail=f"Permission '{perm}' required"
        )
    return current_user


def _validate_scope(scope: str | None) -> str | None:
    if scope is None:
        return None
    if scope not in SCOPE_PREFIXES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown scope: {scope!r} (expected one of {sorted(SCOPE_PREFIXES)})",
        )
    return scope


def _parse_date_param(value: str, name: str) -> tuple[datetime, bool]:
    """Parse an ISO date or datetime. Returns (datetime, date_only)."""
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid {name}: {value!r} (expected ISO date or datetime)",
        ) from None
    # A bare date ("2026-12-13") parses to midnight; remember that so
    # to_date can be treated as end-of-day (exclusive next midnight).
    date_only = "T" not in value and " " not in value
    return parsed, date_only


def _apply_filters(
    query,
    entity: str | None,
    actor: str | None,
    channel: str | None,
    scope: str | None,
    q: str | None,
    action: str | None,
    from_date: str | None,
    to_date: str | None,
    result: str | None,
    entity_id: str | None,
):
    if entity is not None:
        query = query.filter(AuditLog.entity == entity)
    if actor is not None:
        # Escape LIKE wildcards: the term is a literal string.
        query = query.filter(AuditLog.actor_email.like(f"%{escape_like(actor)}%", escape="\\"))
    if channel is not None:
        prefixes = {
            "email": "notify.email_",
            "sms": "notify.sms_",
            "telegram": "notify.telegram_",
            "twofa": "twofa.",
            "system": "service_status.",
        }
        if channel not in prefixes:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown channel: {channel!r} (expected one of {sorted(prefixes)})",
            )
        query = query.filter(AuditLog.action.like(f"{prefixes[channel]}%", escape="\\"))
    if scope is not None:
        _validate_scope(scope)
        query = query.filter(AuditLog.action.like(f"{SCOPE_PREFIXES[scope]}%", escape="\\"))
    if q is not None:
        term = f"%{escape_like(q)}%"
        query = query.filter(
            or_(
                AuditLog.actor_email.like(term, escape="\\"),
                AuditLog.action.like(term, escape="\\"),
                AuditLog.entity.like(term, escape="\\"),
                AuditLog.entity_id.like(term, escape="\\"),
                AuditLog.details.like(term, escape="\\"),
            )
        )
    if action is not None:
        query = query.filter(AuditLog.action == action)
    if from_date is not None:
        start, _ = _parse_date_param(from_date, "from_date")
        query = query.filter(AuditLog.created_at >= start)
    if to_date is not None:
        end, date_only = _parse_date_param(to_date, "to_date")
        if date_only:
            # A bare date covers the whole day.
            end = end + timedelta(days=1)
            query = query.filter(AuditLog.created_at < end)
        else:
            query = query.filter(AuditLog.created_at <= end)
    if result is not None:
        if result not in ("success", "failure"):
            raise HTTPException(
                status_code=400,
                detail=f"Unknown result: {result!r} (expected 'success' or 'failure')",
            )
        query = query.filter(AuditLog.result == result)
    if entity_id is not None:
        query = query.filter(
            AuditLog.entity_id.like(f"%{escape_like(entity_id)}%", escape="\\")
        )
    return query


@router.get("", response_model=list[AuditLogResponse])
def list_audit_logs(
    response: Response,
    entity: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    # v3.0 per-channel filter for the Logs page tabs: email / sms /
    # telegram / twofa / system. Matches the action prefixes the
    # channel logs use (notify.<channel>_sent|failed, twofa.*,
    # service_status.*). Unknown values are rejected with 400.
    channel: str | None = Query(default=None),
    # Audit-logs round: per-page scope (firewall|network|database),
    # free-text search, exact action, date range, result, entity_id.
    scope: str | None = Query(default=None),
    q: str | None = Query(default=None),
    action: str | None = Query(default=None),
    from_date: str | None = Query(default=None),
    to_date: str | None = Query(default=None),
    result: str | None = Query(default=None),
    entity_id: str | None = Query(default=None),
    page: Pagination = Depends(pagination_params),
    db: Session = Depends(get_db),
    current_user=Depends(_require_audit_scope_access),
):
    """List audit rows, newest first.

    M8 remainder (v3.0.38): audit details carry license keys
    ({"key": ...} on license.create/update/renew/reissue, plus rendered
    channel text). A caller who holds audit:read but is a viewer-role
    account (e.g. a custom role granting audit:read to the viewer slug)
    gets the keys redacted server-side: structured key fields become
    None and free text has the keys replaced with "Hidden". Admin,
    manager and support keep the full details, unchanged.
    """
    query = _apply_filters(
        db.query(AuditLog), entity, actor, channel, scope, q, action,
        from_date, to_date, result, entity_id,
    )
    rows = paginate_query(query.order_by(AuditLog.id.desc()), response, page)
    if user_can_see_license_keys(current_user):
        return rows
    keys = live_license_keys(db)
    redacted = []
    for row in rows:
        data = AuditLogResponse.model_validate(row).model_dump()
        data["details"] = redact_details(data.get("details"), keys)
        redacted.append(data)
    return redacted


@router.get("/summary", response_model=dict)
def audit_logs_summary(
    entity: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    channel: str | None = Query(default=None),
    scope: str | None = Query(default=None),
    q: str | None = Query(default=None),
    action: str | None = Query(default=None),
    from_date: str | None = Query(default=None),
    to_date: str | None = Query(default=None),
    result: str | None = Query(default=None),
    entity_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
    _current_user=Depends(_require_audit_scope_access),
):
    """Counts under the same filters as the list endpoint.

    Returns {total, by_admin: [{actor, count}], by_action: [{action,
    count}], by_day: [{date, count}]}; date is YYYY-MM-DD in UTC
    (created_at is stored naive UTC).
    """
    query = _apply_filters(
        db.query(AuditLog), entity, actor, channel, scope, q, action,
        from_date, to_date, result, entity_id,
    )
    total = query.count()
    by_admin = [
        {"actor": actor_email, "count": count}
        for actor_email, count in (
            query.with_entities(AuditLog.actor_email, func.count())
            .group_by(AuditLog.actor_email)
            .order_by(func.count().desc(), AuditLog.actor_email)
            .all()
        )
    ]
    by_action = [
        {"action": act, "count": count}
        for act, count in (
            query.with_entities(AuditLog.action, func.count())
            .group_by(AuditLog.action)
            .order_by(func.count().desc(), AuditLog.action)
            .all()
        )
    ]
    by_day = [
        {"date": str(day), "count": count}
        for day, count in (
            query.with_entities(func.date(AuditLog.created_at), func.count())
            .group_by(func.date(AuditLog.created_at))
            .order_by(func.date(AuditLog.created_at))
            .all()
        )
    ]
    return {
        "total": total,
        "by_admin": by_admin,
        "by_action": by_action,
        "by_day": by_day,
    }


@router.delete("/{log_id}", response_model=dict)
def delete_audit_log(
    log_id: int,
    scope: str | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("audit:delete")),
):
    """Delete one audit row (admin only).

    With ?scope=<page> the row must belong to that page's action
    prefix, else 404; after deleting, one self-log row is written
    (action "audit.delete", entity=<scope>) — its "audit.*" action
    never matches a page-scope filter.
    """
    _validate_scope(scope)
    row = db.query(AuditLog).filter(AuditLog.id == log_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail=f"Activity history entry {log_id} not found")
    if scope is not None and not row.action.startswith(SCOPE_PREFIXES[scope]):
        raise HTTPException(status_code=404, detail=f"Activity history entry {log_id} not found")
    deleted_action = row.action
    deleted_actor = row.actor_email
    db.delete(row)
    db.commit()
    if scope is not None:
        log_audit(db, current_user.email, "audit.delete", scope, None,
                  {"deleted_id": log_id, "deleted_action": deleted_action,
                   "deleted_actor": deleted_actor})
    return {"message": f"Activity history entry {log_id} deleted successfully"}


@router.delete("", response_model=dict)
def clear_audit_logs(
    scope: str | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user=Depends(require_permission("audit:delete")),
):
    """Delete audit rows (admin only, destructive).

    With ?scope=<page> only that page's rows are deleted, then one
    self-log row is written (action "audit.purge", entity=<scope>,
    details {deleted_count}). Unscoped, deletes ALL rows with no
    self-log, as before.
    """
    _validate_scope(scope)
    query = db.query(AuditLog)
    if scope is not None:
        query = query.filter(
            AuditLog.action.like(f"{SCOPE_PREFIXES[scope]}%", escape="\\")
        )
    count = query.delete()
    db.commit()
    if scope is not None:
        log_audit(db, current_user.email, "audit.purge", scope, None,
                  {"deleted_count": count})
    return {"message": f"Deleted {count} audit log(s)", "deleted": count}
