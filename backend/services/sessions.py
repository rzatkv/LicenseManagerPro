"""Active-session tracking (v3.0.39, Telegram-style Active Sessions).

One UserSession row per issued JWT access token. Only the SHA-256 hex
of the token is stored — never the raw token, so a database leak
cannot be replayed as a login. ``location`` is always NULL: no geo
source exists, and a location must never be faked.
"""
import hashlib
import logging
from datetime import timedelta

from fastapi import Request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from config import ACCESS_TOKEN_EXPIRE_MINUTES
from database import utcnow
from models import User, UserSession
from utils.rate_limit import client_ip

logger = logging.getLogger(__name__)


def hash_token(token: str) -> str:
    """SHA-256 hex of the full access-token string."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def prune_expired_sessions(db: Session) -> int:
    """Delete rows whose token lifetime has passed.

    Best-effort: a failure here must never break the login that
    triggered it. Returns how many rows were removed.
    """
    cutoff = utcnow() - timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    try:
        count = (
            db.query(UserSession)
            .filter(UserSession.created_at < cutoff)
            .delete(synchronize_session=False)
        )
        db.commit()
        return count
    except Exception as exc:  # noqa: BLE001 - prune must never break login
        db.rollback()
        logger.warning("Could not prune expired sessions: %s", exc)
        return 0


def _refresh_session(
    db: Session, row: UserSession, user_agent: str | None, ip: str | None
) -> UserSession:
    """Refresh the row for a token string that already has one.

    Tokens carry a unique ``jti`` (v3.0.39), so this only happens
    for a token minted outside create_access_token, or a same-second
    race between two logins. The fresh login re-granted this exact
    credential, so a prior revocation is cleared and the client
    info/activity is refreshed; the row stays one-per-token.
    """
    row.revoked_at = None
    row.last_active_at = utcnow()
    if user_agent is not None:
        row.user_agent = user_agent
    if ip is not None:
        row.ip = ip
    db.commit()
    db.refresh(row)
    return row


def create_session(
    db: Session, user: User, token: str, request: Request | None = None
) -> UserSession:
    """Record one issued access token as an active session.

    Opportunistically prunes obviously-expired rows first. The
    caller has already committed anything it needed to (e.g. the
    last_login_at update); this commits the new row itself.
    """
    prune_expired_sessions(db)
    user_agent = None
    ip = None
    if request is not None:
        raw_agent = request.headers.get("user-agent") or ""
        user_agent = raw_agent[:1024] or None
        raw_ip = client_ip(request)
        ip = None if raw_ip in (None, "", "unknown") else raw_ip
    token_hash = hash_token(token)
    existing = get_session_by_hash(db, token_hash)
    if existing is not None:
        return _refresh_session(db, existing, user_agent, ip)
    now = utcnow()
    row = UserSession(
        user_id=user.id,
        token_hash=token_hash,
        user_agent=user_agent,
        ip=ip,
        # No geo source exists — always NULL, never faked.
        location=None,
        created_at=now,
        last_active_at=now,
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        # Same-second race: another login inserted this hash first.
        db.rollback()
        existing = get_session_by_hash(db, token_hash)
        if existing is None:
            raise
        return _refresh_session(db, existing, user_agent, ip)
    db.refresh(row)
    return row


def get_session_by_hash(db: Session, token_hash: str) -> UserSession | None:
    """The session row for a token hash, live or revoked."""
    return (
        db.query(UserSession)
        .filter(UserSession.token_hash == token_hash)
        .first()
    )


def get_active_session(db: Session, token: str) -> UserSession | None:
    """The live (non-revoked) session row for a raw token, or None."""
    row = get_session_by_hash(db, hash_token(token))
    if row is None or row.revoked_at is not None:
        return None
    return row


def touch_session(db: Session, session: UserSession) -> None:
    """Refresh last_active_at at most once per minute per session.

    Best-effort: a DB hiccup here must never break authentication,
    so every failure is swallowed after a rollback.
    """
    try:
        now = utcnow()
        last = session.last_active_at or session.created_at
        if (now - last).total_seconds() > 60:
            session.last_active_at = now
            db.commit()
    except Exception as exc:  # noqa: BLE001 - auth must never break here
        db.rollback()
        logger.warning("Could not refresh session activity: %s", exc)


def revoke_session(db: Session, session: UserSession) -> UserSession:
    """Mark one session revoked (idempotent)."""
    if session.revoked_at is None:
        session.revoked_at = utcnow()
        db.commit()
    return session
