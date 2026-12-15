"""Jibit inquiry routes — prefix /api/jibit.

Placement (Reza, 2026-12-15): the inquiry page lives in the
«افزونه‌ها» (Addons) menu next to IPPanel; the Api Key + Secret Key
are entered in Settings -> «امنیت» (Security), main-admin only.

Permissions (server-enforced, default none, main admin via "*"):
- jibit:read   GET /balances, GET /reports/daily (page + usage view)
- jibit:query  POST /query (run one allowlisted inquiry)
Settings get/update + connection test are main-admin only (role
"admin", like the other Security tiles) and stay reachable while the
feature is switched off, so it can be re-enabled; balances/report/
query refuse with 403 feature_disabled while off.

Audit: inquiries log operation + masked inputs + track id + outcome;
settings changes log configured flags only. Keys/tokens never reach
audit, logs or responses. The inquiry history, by contrast, stores
FULL inputs + full result for later viewing (Reza, 2026-12-15:
«اطلاعات استعلام های انجام شده نباید مسک بشه») — the audit log keeps
its masking, history does not.
"""
from datetime import datetime, time

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services import jibit as jibit_service
from services.audit import log_audit
from services.features import require_feature
from utils.auth import get_current_user
from utils.permissions import require_permission

router = APIRouter()


def get_jibit_client() -> jibit_service.JibitClient:
    """Dependency hook — tests override it with a fake transport."""
    return jibit_service.JibitClient()


def require_main_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only the main admin can manage the Jibit settings",
        )
    return current_user


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except jibit_service.JibitError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail()) from exc


# --- Settings (main admin only; reachable while the feature is off) -------

@router.get("/settings")
def get_settings(db: Session = Depends(get_db),
                 _user: User = Depends(require_main_admin)):
    return jibit_service.public_config(db)


@router.put("/settings")
def update_settings(body: dict = Body(...),
                    db: Session = Depends(get_db),
                    current_user: User = Depends(require_main_admin)):
    result = _run(jibit_service.update_config, db, body)
    log_audit(db, current_user.email, "jibit.settings.update", "jibit", None,
              {"api_key_configured": result["api_key_configured"],
               "secret_key_configured": result["secret_key_configured"]})
    return result


@router.post("/settings/test")
def test_connection(db: Session = Depends(get_db),
                    client: jibit_service.JibitClient = Depends(get_jibit_client),
                    current_user: User = Depends(require_main_admin)):
    try:
        result = client.test_connection(db)
    except jibit_service.JibitError as exc:
        log_audit(db, current_user.email, "jibit.settings.test", "jibit",
                  None, {"code": exc.code, "track_id": exc.track_id},
                  result="failure")
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail()) from exc
    log_audit(db, current_user.email, "jibit.settings.test", "jibit", None,
              {"track_id": result.get("track_id")})
    return result


# --- Read views (jibit:read, feature-gated) --------------------------------

@router.get("/balances", dependencies=[Depends(require_feature("jibit"))])
def get_balances(db: Session = Depends(get_db),
                 client: jibit_service.JibitClient = Depends(get_jibit_client),
                 _user: User = Depends(require_permission("jibit:read"))):
    return _run(client.balances, db)


@router.get("/reports/daily", dependencies=[Depends(require_feature("jibit"))])
def get_daily_report(yearMonthDay: str = Query(...),
                     db: Session = Depends(get_db),
                     client: jibit_service.JibitClient = Depends(get_jibit_client),
                     _user: User = Depends(require_permission("jibit:read"))):
    return _run(client.daily_report, db, yearMonthDay)


# --- Inquiry (jibit:query, feature-gated) ----------------------------------

@router.post("/query", dependencies=[Depends(require_feature("jibit"))])
def run_query(body: dict = Body(...),
              db: Session = Depends(get_db),
              client: jibit_service.JibitClient = Depends(get_jibit_client),
              current_user: User = Depends(require_permission("jibit:query"))):
    operation = str((body or {}).get("operation") or "")
    params = (body or {}).get("params") or {}
    # Audit gets masked inputs; history gets the full validated
    # inputs (Reza: performed inquiries must not be masked, so they
    # can be viewed later in full). On a validation failure the
    # audit log carries no inputs, while history keeps the submitted
    # values for the operation's known fields only (capped), so the
    # failed attempt is still viewable later.
    masked = {}
    full_inputs = {}
    try:
        validated = jibit_service.validate_operation(operation, params)
        masked = jibit_service.mask_inputs(validated)
        full_inputs = dict(validated)
    except jibit_service.JibitError:
        masked = {}
        spec = jibit_service.OPERATIONS.get(operation)
        if spec and isinstance(params, dict):
            full_inputs = {name: str(params[name])[:64]
                           for name, _kind, _req in spec[3]
                           if name in params}
    try:
        result = client.query(db, operation, params)
    except jibit_service.JibitError as exc:
        log_audit(db, current_user.email, "jibit.query", "jibit", operation,
                  {"operation": operation, "inputs": masked,
                   "code": exc.code, "track_id": exc.track_id,
                   "jibit_message": exc.jibit_message},
                  result="failure")
        history_message = exc.message
        if exc.jibit_message and exc.jibit_message != exc.message:
            history_message = (
                f"{exc.message} (پیام جیبیت: {exc.jibit_message})")
        jibit_service.record_history(
            db, current_user.email, operation, full_inputs, "failure",
            error_code=exc.code, error_message=history_message,
            track_id=exc.track_id)
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail()) from exc
    log_audit(db, current_user.email, "jibit.query", "jibit", operation,
              {"operation": operation, "inputs": masked,
               "track_id": result.get("track_id")})
    jibit_service.record_history(
        db, current_user.email, operation, full_inputs, "success",
        result=result.get("result"), track_id=result.get("track_id"))
    return result


# --- Inquiry history (jibit:read, feature-gated) ---------------------------
# «استعلام‌های انجام‌شده» tab (Reza, 2026-12-15), placed before the
# «لاگ‌ها» tab. Every inquiry attempt is persisted with FULL inputs
# and the full result snapshot (no masking — Reza, 2026-12-15);
# see services.jibit.record_history.

def _parse_history_date(value: str | None, end_of_day: bool = False):
    if not value:
        return None
    text = value.strip().replace("Z", "")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise HTTPException(status_code=400,
                            detail="Invalid date filter") from None
    if len(text) == 10:  # date only
        if end_of_day:
            parsed = datetime.combine(parsed.date(), time.max)
    return parsed


@router.get("/history", dependencies=[Depends(require_feature("jibit"))])
def get_history(page: int = Query(1, ge=1),
                per_page: int = Query(20, ge=1, le=100),
                operation: str | None = Query(None),
                status: str | None = Query(None),
                admin: str | None = Query(None),
                date_from: str | None = Query(None),
                date_to: str | None = Query(None),
                search: str | None = Query(None),
                db: Session = Depends(get_db),
                _user: User = Depends(require_permission("jibit:read"))):
    if status is not None and status not in ("success", "failure"):
        raise HTTPException(status_code=400, detail="Invalid status filter")
    return jibit_service.list_history(
        db, page=page, per_page=per_page, operation=operation,
        status=status, admin=admin,
        date_from=_parse_history_date(date_from),
        date_to=_parse_history_date(date_to, end_of_day=True),
        search=search)


@router.get("/history/{history_id}",
            dependencies=[Depends(require_feature("jibit"))])
def get_history_detail(history_id: int,
                       db: Session = Depends(get_db),
                       _user: User = Depends(require_permission("jibit:read"))):
    row = jibit_service.get_history(db, history_id)
    if row is None:
        raise HTTPException(status_code=404, detail="History entry not found")
    return row


# --- History edit/delete (Reza, 2026-12-15) --------------------------------
# Explicit per-row actions instead of row-click only. Editing means
# the admin note («یادداشت») only — the inquiry record itself is
# immutable. Edit + single delete need jibit:query (the admins who
# run inquiries manage their history); bulk clear is main-admin.
# All audit-logged; note content itself never reaches the audit log.

@router.patch("/history/{history_id}",
              dependencies=[Depends(require_feature("jibit"))])
def update_history_note(history_id: int,
                        body: dict = Body(...),
                        db: Session = Depends(get_db),
                        current_user: User = Depends(
                            require_permission("jibit:query"))):
    body = body or {}
    if set(body) - {"note"}:
        raise HTTPException(
            status_code=400,
            detail="Only the note of a history entry can be edited")
    try:
        row = jibit_service.update_history_note(
            db, history_id, body.get("note"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="History entry not found")
    log_audit(db, current_user.email, "jibit.history.update", "jibit",
              row["operation"],
              {"history_id": history_id,
               "note_length": len(row.get("note") or "")})
    return row


@router.delete("/history/{history_id}",
               dependencies=[Depends(require_feature("jibit"))])
def delete_history(history_id: int,
                   db: Session = Depends(get_db),
                   current_user: User = Depends(
                       require_permission("jibit:query"))):
    summary = jibit_service.delete_history(db, history_id)
    if summary is None:
        raise HTTPException(status_code=404, detail="History entry not found")
    log_audit(db, current_user.email, "jibit.history.delete", "jibit",
              summary["operation"],
              {"history_id": history_id, "status": summary["status"],
               "actor_email": summary["actor_email"]})
    return {"ok": True, "deleted": 1, "id": history_id}


@router.delete("/history",
               dependencies=[Depends(require_feature("jibit"))])
def delete_all_history(db: Session = Depends(get_db),
                       current_user: User = Depends(require_main_admin)):
    deleted = jibit_service.delete_all_history(db)
    log_audit(db, current_user.email, "jibit.history.delete_all",
              "jibit", None, {"deleted": deleted})
    return {"ok": True, "deleted": deleted}
