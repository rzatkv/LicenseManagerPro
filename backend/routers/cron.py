"""Cron routes — prefix /api/cron (aaPanel-style Cron page round).

Reads require ``cron:read`` (no built-in role holds it by default —
only admin via "*"; the main admin grants it per role in Roles).
Every mutation and Execute now is main-admin-only (require_admin)
and audit-logged as ``cron.*``. Task mutations additionally sync
the marked block in root's/lmp's system crontab; the response is
the task object plus ``crontab_synced`` / ``crontab_error`` /
``warnings`` — a sync failure never fails the mutation itself
(services/cron.py). Dangerous shell commands are warnings, never
a block, for the main admin (he already has a root web terminal);
the validator in services.cron is what a future non-main-admin
mutation path would block on with 400.
"""
from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from database import get_db
from models import CronLog, CronScript, CronTask, User
from services import cron as cron_service
from services.audit import log_audit
from services.cron import CronExecuteError, CronValidationError
from utils.auth import require_admin
from utils.permissions import require_permission

router = APIRouter()

_read = require_permission("cron:read")


def _bad(exc: CronValidationError):
    raise HTTPException(status_code=400, detail=str(exc))


def _get_task(db: Session, task_id: int) -> CronTask:
    task = db.query(CronTask).filter(CronTask.id == task_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="Cron task not found")
    return task


def _get_script(db: Session, script_id: int) -> CronScript:
    script = db.query(CronScript).filter(CronScript.id == script_id).first()
    if script is None:
        raise HTTPException(status_code=404, detail="Cron script not found")
    return script


def _task_mutation_response(db, user, action, task, cleaned, details):
    """Sync crontabs, audit-log, and shape a task mutation response."""
    sync = cron_service.sync_crontabs(db)
    log_audit(
        db,
        user.email,
        action,
        "cron",
        str(task.id),
        {**details, "crontab_synced": sync["ok"]},
    )
    return {
        **cron_service.serialize_task(task),
        "crontab_synced": sync["ok"],
        "crontab_error": sync["error"],
        "warnings": cron_service.task_warnings(cleaned),
    }


# ---------------------------------------------------------------------------
# Tasks
# ---------------------------------------------------------------------------

@router.get("/tasks")
def list_tasks(db: Session = Depends(get_db),
               _user: User = Depends(_read)):
    tasks = db.query(CronTask).order_by(CronTask.id).all()
    return {"tasks": [cron_service.serialize_task(t) for t in tasks]}


@router.post("/tasks", status_code=201)
def create_task(body: dict = Body(...), db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    try:
        cleaned = cron_service.validate_task_payload(body)
    except CronValidationError as exc:
        _bad(exc)
    task = CronTask(**cleaned)
    db.add(task)
    db.commit()
    db.refresh(task)
    return _task_mutation_response(
        db, current_user, "cron.create", task, cleaned,
        {"name": task.name, "type": task.type,
         "execute_user": task.execute_user},
    )


@router.put("/tasks/{task_id}")
def update_task(task_id: int, body: dict = Body(...),
                db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    task = _get_task(db, task_id)
    try:
        cleaned = cron_service.validate_task_payload(
            body, base=cron_service.task_input_shape(task)
        )
    except CronValidationError as exc:
        _bad(exc)
    for key, value in cleaned.items():
        setattr(task, key, value)
    db.commit()
    db.refresh(task)
    return _task_mutation_response(
        db, current_user, "cron.update", task, cleaned,
        {"name": task.name, "type": task.type,
         "execute_user": task.execute_user},
    )


@router.delete("/tasks/{task_id}")
def delete_task(task_id: int, db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    task = _get_task(db, task_id)
    name, task_type = task.name, task.type
    # Explicit log cleanup (SQLite FK cascade is not enforced).
    db.query(CronLog).filter(CronLog.task_id == task_id).delete()
    db.delete(task)
    db.commit()
    sync = cron_service.sync_crontabs(db)
    log_audit(
        db, current_user.email, "cron.delete", "cron", str(task_id),
        {"name": name, "type": task_type, "crontab_synced": sync["ok"]},
    )
    return {
        "ok": True,
        "crontab_synced": sync["ok"],
        "crontab_error": sync["error"],
        "warnings": [],
    }


@router.post("/tasks/{task_id}/toggle")
def toggle_task(task_id: int, body: dict = Body(...),
                db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    task = _get_task(db, task_id)
    enabled = body.get("enabled") if isinstance(body, dict) else None
    if not isinstance(enabled, bool):
        raise HTTPException(
            status_code=400, detail="enabled must be a boolean"
        )
    task.enabled = enabled
    db.commit()
    db.refresh(task)
    cleaned = {"type": task.type, "script": task.script,
               "source_path": task.source_path}
    return _task_mutation_response(
        db, current_user, "cron.toggle", task, cleaned,
        {"name": task.name, "enabled": enabled},
    )


@router.post("/tasks/{task_id}/execute")
def execute_task(task_id: int, db: Session = Depends(get_db),
                 current_user: User = Depends(require_admin)):
    task = _get_task(db, task_id)
    try:
        cron_service.execute_task(task)
    except CronExecuteError as exc:
        log_audit(
            db, current_user.email, "cron.execute", "cron", str(task_id),
            {"name": task.name, "error": str(exc)}, result="failure",
        )
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    log_audit(
        db, current_user.email, "cron.execute", "cron", str(task_id),
        {"name": task.name, "type": task.type,
         "execute_user": task.execute_user},
    )
    return {"ok": True, "started": True}


# ---------------------------------------------------------------------------
# Logs + schedule
# ---------------------------------------------------------------------------

@router.get("/tasks/{task_id}/logs")
def list_task_logs(task_id: int, db: Session = Depends(get_db),
                   _user: User = Depends(_read)):
    _get_task(db, task_id)
    logs = (
        db.query(CronLog)
        .filter(CronLog.task_id == task_id)
        .order_by(CronLog.id.desc())
        .limit(cron_service.MAX_LOG_ROWS)
        .all()
    )
    return {"logs": [cron_service.serialize_log(log) for log in logs]}


@router.delete("/tasks/{task_id}/logs")
def clear_task_logs(task_id: int, db: Session = Depends(get_db),
                    current_user: User = Depends(require_admin)):
    task = _get_task(db, task_id)
    cleared = (
        db.query(CronLog).filter(CronLog.task_id == task_id).delete()
    )
    db.commit()
    log_audit(
        db, current_user.email, "cron.logs.clear", "cron", str(task_id),
        {"name": task.name, "cleared": cleared},
    )
    return {"ok": True}


@router.get("/schedule")
def get_schedule(db: Session = Depends(get_db),
                 _user: User = Depends(_read)):
    upcoming = []
    for task in db.query(CronTask).filter(CronTask.enabled.is_(True)).all():
        upcoming.append(
            {
                "task_id": task.id,
                "name": task.name,
                "type": task.type,
                "next_run_at": cron_service.next_run_at(
                    cron_service.cycle_of(task)
                ).isoformat(),
            }
        )
    upcoming.sort(key=lambda item: item["next_run_at"])
    return {"upcoming": upcoming}


# ---------------------------------------------------------------------------
# Script library
# ---------------------------------------------------------------------------

@router.get("/scripts")
def list_scripts(db: Session = Depends(get_db),
                 _user: User = Depends(_read)):
    scripts = db.query(CronScript).order_by(CronScript.id).all()
    return {"scripts": [cron_service.serialize_script(s) for s in scripts]}


@router.post("/scripts", status_code=201)
def create_script(body: dict = Body(...), db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    try:
        cleaned = cron_service.validate_script_payload(body)
    except CronValidationError as exc:
        _bad(exc)
    script = CronScript(**cleaned)
    db.add(script)
    db.commit()
    db.refresh(script)
    log_audit(
        db, current_user.email, "cron.script.create", "cron",
        str(script.id), {"name": script.name},
    )
    return {
        **cron_service.serialize_script(script),
        "warnings": cron_service.dangerous_command_warnings(
            cleaned["content"]
        ),
    }


@router.put("/scripts/{script_id}")
def update_script(script_id: int, body: dict = Body(...),
                  db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    script = _get_script(db, script_id)
    base = {
        "name": script.name,
        "description": script.description,
        "content": script.content,
    }
    try:
        cleaned = cron_service.validate_script_payload(body, base=base)
    except CronValidationError as exc:
        _bad(exc)
    for key, value in cleaned.items():
        setattr(script, key, value)
    db.commit()
    db.refresh(script)
    log_audit(
        db, current_user.email, "cron.script.update", "cron",
        str(script.id), {"name": script.name},
    )
    return {
        **cron_service.serialize_script(script),
        "warnings": cron_service.dangerous_command_warnings(
            cleaned["content"]
        ),
    }


@router.delete("/scripts/{script_id}")
def delete_script(script_id: int, db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    script = _get_script(db, script_id)
    name = script.name
    db.delete(script)
    db.commit()
    log_audit(
        db, current_user.email, "cron.script.delete", "cron",
        str(script_id), {"name": name},
    )
    return {"ok": True}
