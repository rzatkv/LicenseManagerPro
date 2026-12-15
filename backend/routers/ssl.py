"""Panel SSL routes — prefix /api/ssl (aaPanel-style SSL page for the
panel's own HTTPS certificate).

Categorized permissions, server-enforced, default none (main admin
via "*"; granted per role in Roles):

- ssl:read     GET /status
- ssl:apply    POST /letsencrypt, POST /renew, POST /custom
- ssl:settings PUT /settings (auto_renew / force_https / hsts)

The per-page audit log tab is GET /api/audit-logs?scope=ssl, gated
by ssl:read. Every mutation is audit-logged as ``ssl.*`` (failures
included); private keys are never in details or responses.
"""
from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services.audit import log_audit
from services.ssl import SslError, SslService
from utils.permissions import require_permission

router = APIRouter()


def get_ssl_service() -> SslService:
    """Dependency hook — tests override it with a fake-runner service."""
    return SslService()


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except SslError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


def _run_logged(fn, db, actor_email, action, details=None,
                *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except SslError as exc:
        merged = dict(details or {})
        merged["error"] = exc.detail
        log_audit(db, actor_email, action, "ssl", None, merged,
                  result="failure")
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


@router.get("/status")
def get_status(db: Session = Depends(get_db),
               service: SslService = Depends(get_ssl_service),
               _user: User = Depends(require_permission("ssl:read"))):
    return _run(service.status, db)


@router.post("/letsencrypt")
def apply_letsencrypt(body: dict = Body(default={}),
                      db: Session = Depends(get_db),
                      service: SslService = Depends(get_ssl_service),
                      current_user: User = Depends(
                          require_permission("ssl:apply"))):
    email = body.get("email") if isinstance(body, dict) else None
    result = _run_logged(
        service.apply_letsencrypt, db, current_user.email,
        "ssl.letsencrypt.apply", {"email": email},
        db, email, current_user.email)
    log_audit(db, current_user.email, "ssl.letsencrypt.apply", "ssl",
              None, {"domain": result.get("domain"),
                     "not_after": result.get("not_after")})
    return result


@router.post("/renew")
def renew(db: Session = Depends(get_db),
          service: SslService = Depends(get_ssl_service),
          current_user: User = Depends(require_permission("ssl:apply"))):
    result = _run_logged(service.renew, db, current_user.email,
                         "ssl.renew", {}, db)
    log_audit(db, current_user.email, "ssl.renew", "ssl", None,
              {"domain": result.get("domain"),
               "not_after": result.get("not_after")})
    return result


@router.post("/custom")
def upload_custom(body: dict = Body(...),
                  db: Session = Depends(get_db),
                  service: SslService = Depends(get_ssl_service),
                  current_user: User = Depends(
                      require_permission("ssl:apply"))):
    cert_pem = body.get("cert_pem") if isinstance(body, dict) else None
    key_pem = body.get("key_pem") if isinstance(body, dict) else None
    chain_pem = body.get("chain_pem") if isinstance(body, dict) else None
    result = _run_logged(
        service.upload_custom, db, current_user.email,
        "ssl.custom_upload", {}, db, cert_pem, key_pem, chain_pem)
    uploaded = result.pop("uploaded", {})
    log_audit(db, current_user.email, "ssl.custom_upload", "ssl", None,
              {"subject": uploaded.get("subject"),
               "issuer": uploaded.get("issuer"),
               "not_after": uploaded.get("not_after"),
               "expired": uploaded.get("expired")})
    return result


@router.put("/settings")
def update_settings(body: dict = Body(...),
                    db: Session = Depends(get_db),
                    service: SslService = Depends(get_ssl_service),
                    current_user: User = Depends(
                        require_permission("ssl:settings"))):
    result = _run_logged(
        service.update_settings, db, current_user.email,
        "ssl.settings.update",
        body if isinstance(body, dict) else {}, db, body)
    log_audit(db, current_user.email, "ssl.settings.update", "ssl",
              None, {k: result[k] for k in
                     ("auto_renew", "force_https", "hsts")})
    return result
