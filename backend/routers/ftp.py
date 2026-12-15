"""FTP (Pure-FTPd) routes — prefix /api/ftp (aaPanel-style FTP page).

Categorized permissions, server-enforced on every endpoint, no
built-in role holds any of them by default (main admin via "*"; the
main admin grants per role in Roles):

- ftp:read     GET /status, GET /accounts (incl. connection info)
- ftp:create   POST /accounts
- ftp:update   PUT/PATCH /accounts/{username},
               POST /accounts/{username}/password
- ftp:delete   DELETE /accounts/{username}
- ftp:service  POST /service/{start|stop|restart},
               GET/PUT /settings, GET/POST/DELETE /ssl*
- ftp:logs     GET /logs (the per-page audit log tab is
               GET /api/audit-logs?scope=ftp, gated by ftp:read)

Every mutation is audit-logged as ``ftp.*`` (failures included);
passwords and TLS private keys are never in details, responses, or
the panel DB.
"""
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services.audit import log_audit
from services.ftp import FtpError, FtpService
from utils.permissions import require_permission

router = APIRouter()


def get_ftp_service() -> FtpService:
    """Dependency hook — tests override it with a fake-runner service."""
    return FtpService()


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except FtpError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


def _run_logged(fn, db, actor_email, action, entity, entity_id=None,
                details=None, *args, **kwargs):
    """Like _run, but a rejected mutation is audit-logged as a failure
    row first (firewall pattern). ``details`` must never carry a
    password/key — callers pass explicit safe fields only."""
    try:
        return fn(*args, **kwargs)
    except FtpError as exc:
        merged = dict(details or {})
        merged["error"] = exc.detail
        log_audit(db, actor_email, action, entity, entity_id, merged,
                  result="failure")
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


# ---------------------------------------------------------------------------
# Status + accounts (ftp:read)
# ---------------------------------------------------------------------------

@router.get("/status")
def get_status(db: Session = Depends(get_db),
               service: FtpService = Depends(get_ftp_service),
               _user: User = Depends(require_permission("ftp:read"))):
    return _run(service.status, db)


@router.get("/accounts")
def list_accounts(db: Session = Depends(get_db),
                  service: FtpService = Depends(get_ftp_service),
                  _user: User = Depends(require_permission("ftp:read"))):
    return _run(service.list_accounts, db)


@router.post("/accounts", status_code=201)
def create_account(body: dict = Body(...),
                   db: Session = Depends(get_db),
                   service: FtpService = Depends(get_ftp_service),
                   current_user: User = Depends(
                       require_permission("ftp:create"))):
    safe = {k: body.get(k) for k in
            ("username", "home", "home_directory", "home_dir", "quota_mb",
             "bandwidth_kbps", "enabled") if isinstance(body, dict)}
    account = _run_logged(
        service.create_account, db, current_user.email,
        "ftp.account.create", "ftp_account",
        safe.get("username"), safe, db, body, current_user.email)
    log_audit(db, current_user.email, "ftp.account.create",
              "ftp_account", account["username"],
              {"home": account["home"], "quota_mb": account["quota_mb"],
               "bandwidth_kbps": account["bandwidth_kbps"],
               "enabled": account["enabled"]})
    return account


@router.put("/accounts/{username}")
@router.patch("/accounts/{username}")
def update_account(username: str, body: dict = Body(...),
                   db: Session = Depends(get_db),
                   service: FtpService = Depends(get_ftp_service),
                   current_user: User = Depends(
                       require_permission("ftp:update"))):
    safe = {k: body.get(k) for k in
            ("home", "home_directory", "home_dir", "quota_mb", "bandwidth_kbps",
             "enabled") if isinstance(body, dict) and k in body}
    account = _run_logged(
        service.update_account, db, current_user.email,
        "ftp.account.update", "ftp_account", username, safe,
        db, username, body)
    log_audit(db, current_user.email, "ftp.account.update",
              "ftp_account", username,
              {"home": account["home"], "quota_mb": account["quota_mb"],
               "bandwidth_kbps": account["bandwidth_kbps"],
               "enabled": account["enabled"]})
    return account


@router.post("/accounts/{username}/password")
def reset_password(username: str, body: dict = Body(...),
                   db: Session = Depends(get_db),
                   service: FtpService = Depends(get_ftp_service),
                   current_user: User = Depends(
                       require_permission("ftp:update"))):
    password = body.get("password") if isinstance(body, dict) else None
    result = _run_logged(
        service.reset_password, db, current_user.email,
        "ftp.account.password_reset", "ftp_account", username, {},
        db, username, password)
    log_audit(db, current_user.email, "ftp.account.password_reset",
              "ftp_account", username, {})
    return result


@router.delete("/accounts/{username}")
def delete_account(username: str,
                   delete_files: bool = Query(default=False),
                   db: Session = Depends(get_db),
                   service: FtpService = Depends(get_ftp_service),
                   current_user: User = Depends(
                       require_permission("ftp:delete"))):
    result = _run_logged(
        service.delete_account, db, current_user.email,
        "ftp.account.delete", "ftp_account", username,
        {"delete_files": delete_files},
        db, username, delete_files)
    log_audit(db, current_user.email, "ftp.account.delete",
              "ftp_account", username,
              {"delete_files": delete_files,
               "files_deleted": result.get("files_deleted", False)})
    return result


# ---------------------------------------------------------------------------
# Service + settings + FTPS certificate (ftp:service)
# ---------------------------------------------------------------------------

@router.post("/service/{action}")
def service_action(action: str, db: Session = Depends(get_db),
                   service: FtpService = Depends(get_ftp_service),
                   current_user: User = Depends(
                       require_permission("ftp:service"))):
    result = _run_logged(
        service.service_action, db, current_user.email,
        f"ftp.service.{action}", "ftp", None, {"action": action},
        db, action)
    log_audit(db, current_user.email, f"ftp.service.{action}", "ftp",
              None, {"action": action, "running": result["running"]})
    return result


@router.get("/settings")
def get_settings(db: Session = Depends(get_db),
                 service: FtpService = Depends(get_ftp_service),
                 _user: User = Depends(require_permission("ftp:service"))):
    return _run(service.get_settings, db)


@router.put("/settings")
def update_settings(body: dict = Body(...),
                    db: Session = Depends(get_db),
                    service: FtpService = Depends(get_ftp_service),
                    current_user: User = Depends(
                        require_permission("ftp:service"))):
    result = _run_logged(
        service.update_settings, db, current_user.email,
        "ftp.settings.update", "ftp", None,
        body if isinstance(body, dict) else {}, db, body)
    log_audit(db, current_user.email, "ftp.settings.update", "ftp",
              None, {k: result[k] for k in
                     ("port", "passive_min", "passive_max",
                      "max_clients", "ftps_enabled", "force_tls")})
    return result


@router.get("/ssl")
def get_ssl(db: Session = Depends(get_db),
            service: FtpService = Depends(get_ftp_service),
            _user: User = Depends(require_permission("ftp:service"))):
    return _run(service.get_ssl, db)


@router.post("/ssl/custom")
def upload_custom_certificate(body: dict = Body(...),
                              db: Session = Depends(get_db),
                              service: FtpService = Depends(get_ftp_service),
                              current_user: User = Depends(
                                  require_permission("ftp:service"))):
    cert_pem = body.get("cert_pem") if isinstance(body, dict) else None
    key_pem = body.get("key_pem") if isinstance(body, dict) else None
    result = _run_logged(
        service.upload_custom_certificate, db, current_user.email,
        "ftp.ssl.custom_upload", "ftp", None, {}, db, cert_pem, key_pem)
    uploaded = result.pop("uploaded", {})
    log_audit(db, current_user.email, "ftp.ssl.custom_upload", "ftp",
              None, {"subject": uploaded.get("subject"),
                     "issuer": uploaded.get("issuer"),
                     "not_after": uploaded.get("not_after"),
                     "expired": uploaded.get("expired")})
    return result


@router.post("/ssl/use-letsencrypt")
def use_letsencrypt(db: Session = Depends(get_db),
                    service: FtpService = Depends(get_ftp_service),
                    current_user: User = Depends(
                        require_permission("ftp:service"))):
    result = _run_logged(
        service.use_letsencrypt_certificate, db, current_user.email,
        "ftp.ssl.use_letsencrypt", "ftp", None, {}, db)
    log_audit(db, current_user.email, "ftp.ssl.use_letsencrypt", "ftp",
              None, {"domain": result.get("letsencrypt_domain")})
    return result


@router.delete("/ssl/custom")
def delete_custom_certificate(db: Session = Depends(get_db),
                              service: FtpService = Depends(get_ftp_service),
                              current_user: User = Depends(
                                  require_permission("ftp:service"))):
    result = _run_logged(
        service.delete_custom_certificate, db, current_user.email,
        "ftp.ssl.custom_delete", "ftp", None, {}, db)
    log_audit(db, current_user.email, "ftp.ssl.custom_delete", "ftp",
              None, {"source": result.get("source")})
    return result


# ---------------------------------------------------------------------------
# Logs (ftp:logs)
# ---------------------------------------------------------------------------

@router.get("/logs")
def get_logs(q: str | None = Query(default=None),
             limit: int = Query(default=100),
             offset: int = Query(default=0),
             page: int | None = Query(default=None),
             per_page: int | None = Query(default=None),
             search: str | None = Query(default=None),
             service: FtpService = Depends(get_ftp_service),
             _user: User = Depends(require_permission("ftp:logs"))):
    if per_page is not None:
        limit = per_page
    if page is not None:
        offset = max(0, (page - 1) * limit)
    return _run(service.logs, q=q or search, limit=limit, offset=offset)
