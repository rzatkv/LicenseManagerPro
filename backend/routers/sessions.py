"""Telegram-style Active Sessions (v3.0.39).

GET /me lists the caller's own live sessions (current first);
DELETE /me/... terminates them. /admin/* is admin-only and covers
every user's sessions. Every termination is audit-logged; tokens
and token hashes are NEVER logged.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Security
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import or_
from sqlalchemy.orm import Session

from database import escape_like, get_db, utcnow
from models import User, UserSession
from services.audit import log_audit
from services.sessions import get_session_by_hash, hash_token, revoke_session
from utils.auth import get_current_user, require_admin, security

router = APIRouter()


def _current_session(
    credentials: HTTPAuthorizationCredentials | None = Security(security),
    db: Session = Depends(get_db),
) -> UserSession | None:
    """The session row behind the presented Bearer token.

    get_current_user has already verified the token belongs to a
    live session, so this normally always finds the row.
    """
    if credentials is None:
        return None
    return get_session_by_hash(db, hash_token(credentials.credentials))


def _session_out(row: UserSession, is_current: bool = False) -> dict:
    return {
        "id": row.id,
        "user_agent": row.user_agent,
        "ip": row.ip,
        "location": row.location,
        "created_at": row.created_at,
        "last_active_at": row.last_active_at,
        "is_current": is_current,
    }


def _admin_session_out(row: UserSession) -> dict:
    return {
        "id": row.id,
        "user_id": row.user_id,
        "user_email": row.user.email if row.user is not None else None,
        "user_name": row.user.display_name if row.user is not None else None,
        "user_agent": row.user_agent,
        "ip": row.ip,
        "location": row.location,
        "created_at": row.created_at,
        "last_active_at": row.last_active_at,
    }


def _terminate(db: Session, row: UserSession, actor: User) -> None:
    """Revoke one session and audit-log it (never the token/hash)."""
    revoke_session(db, row)
    log_audit(
        db,
        actor.email,
        "session.terminated",
        "user_session",
        row.id,
        {"user_id": row.user_id},
    )


@router.get("/me")
def list_my_sessions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    current: UserSession | None = Depends(_current_session),
):
    """The caller's own live sessions, current session first."""
    rows = (
        db.query(UserSession)
        .filter(
            UserSession.user_id == current_user.id,
            UserSession.revoked_at.is_(None),
        )
        .order_by(UserSession.created_at.desc())
        .all()
    )
    current_id = current.id if current is not None else None
    # Stable sort: the current session first, the rest keep their
    # newest-first order.
    rows.sort(key=lambda r: r.id != current_id)
    return {
        "sessions": [_session_out(r, r.id == current_id) for r in rows]
    }


# NOTE: /me/others must be registered BEFORE /me/{session_id}, or
# "others" would match the {session_id} parameter.
@router.delete("/me/others")
def terminate_my_other_sessions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    current: UserSession | None = Depends(_current_session),
):
    """Terminate all of the caller's sessions except the current one."""
    query = db.query(UserSession).filter(
        UserSession.user_id == current_user.id,
        UserSession.revoked_at.is_(None),
    )
    if current is not None:
        query = query.filter(UserSession.id != current.id)
    others = query.all()
    for row in others:
        _terminate(db, row, current_user)
    return {"terminated": len(others)}


@router.delete("/me/{session_id}")
def terminate_my_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Terminate one of the caller's own sessions.

    Terminating the current session is allowed — the next call with
    that token then 401s. A session that is not the caller's (or does
    not exist) is 404, so no other user's sessions leak.
    """
    row = (
        db.query(UserSession)
        .filter(
            UserSession.id == session_id,
            UserSession.user_id == current_user.id,
            UserSession.revoked_at.is_(None),
        )
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Session not found")
    _terminate(db, row, current_user)
    return {"message": "Session terminated"}


@router.get("/admin")
def list_all_sessions(
    search: str | None = Query(default=None),
    user_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """All live sessions, newest first (admin only).

    ?search= matches user email/name; ?user_id= filters to one user.
    """
    query = (
        db.query(UserSession)
        .join(User, UserSession.user_id == User.id)
        .filter(UserSession.revoked_at.is_(None))
    )
    if user_id is not None:
        query = query.filter(UserSession.user_id == user_id)
    if search:
        term = f"%{escape_like(search)}%"
        query = query.filter(
            or_(
                User.email.like(term, escape="\\"),
                User.display_name.like(term, escape="\\"),
            )
        )
    rows = query.order_by(UserSession.created_at.desc()).all()
    return {"sessions": [_admin_session_out(r) for r in rows]}


# NOTE: /admin/user/{user_id} must be registered BEFORE
# /admin/{session_id}.
@router.delete("/admin/user/{user_id}")
def terminate_user_sessions(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """Terminate ALL live sessions of one user (admin only), including
    their current one."""
    rows = (
        db.query(UserSession)
        .filter(
            UserSession.user_id == user_id,
            UserSession.revoked_at.is_(None),
        )
        .all()
    )
    for row in rows:
        _terminate(db, row, admin)
    return {"terminated": len(rows)}


@router.delete("/admin/{session_id}")
def terminate_session(
    session_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """Terminate any one session (admin only)."""
    row = (
        db.query(UserSession)
        .filter(
            UserSession.id == session_id,
            UserSession.revoked_at.is_(None),
        )
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Session not found")
    _terminate(db, row, admin)
    return {"message": "Session terminated"}
