"""System monitor routes — prefix /api/monitor.

- GET  /api/monitor/status    (monitor:read)  enabled / retention /
                              data size / sample count / interfaces /
                              latest sample (or null)
- PUT  /api/monitor/settings  (main admin)    {"enabled"?, "retention_days"?}
                              -> same shape as status; audit-logged
- POST /api/monitor/clear     (main admin)    delete all samples;
                              audit-logged
- GET  /api/monitor/history?from=<unix>&to=<unix>  (monitor:read)
                              points downsampled to <= 1500; default
                              range is the last 24 hours

monitor:read is held by NO built-in role by default (same pattern as
terminal:use) — only the admin role holds it via "*"; the main admin
grants it per role in Roles. Changing settings or clearing data is
main-admin-only regardless of monitor:read.
"""
import time

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services import monitor as monitor_service
from services.audit import log_audit
from services.settings import update_setting
from utils.auth import require_admin
from utils.permissions import require_permission

router = APIRouter()


class MonitorSettingsRequest(BaseModel):
    enabled: bool | None = None
    retention_days: int | None = None


@router.get("/status")
def monitor_status(
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("monitor:read")),
):
    return monitor_service.monitor_status(db)


@router.put("/settings")
def update_monitor_settings(
    body: MonitorSettingsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    if body.enabled is None and body.retention_days is None:
        raise HTTPException(
            status_code=400,
            detail="Nothing to update: send enabled and/or retention_days",
        )
    if body.retention_days is not None and not (
        monitor_service.MIN_RETENTION_DAYS
        <= body.retention_days
        <= monitor_service.MAX_RETENTION_DAYS
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "retention_days must be between "
                f"{monitor_service.MIN_RETENTION_DAYS} and "
                f"{monitor_service.MAX_RETENTION_DAYS}"
            ),
        )
    if body.enabled is not None:
        update_setting(db, "monitor_enabled", "on" if body.enabled else "off")
    if body.retention_days is not None:
        update_setting(db, "monitor_retention_days", str(body.retention_days))
    status = monitor_service.monitor_status(db)
    log_audit(
        db,
        current_user.email,
        "monitor.settings",
        "monitor",
        None,
        {
            "enabled": status["enabled"],
            "retention_days": status["retention_days"],
        },
    )
    return status


@router.post("/clear")
def clear_monitor_data(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    cleared = monitor_service.clear_samples(db)
    log_audit(
        db,
        current_user.email,
        "monitor.clear",
        "monitor",
        None,
        {"cleared": cleared},
    )
    return {"cleared": cleared}


@router.get("/history")
def monitor_history(
    from_ts: int | None = Query(default=None, alias="from"),
    to_ts: int | None = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("monitor:read")),
):
    now = int(time.time())
    if to_ts is None:
        to_ts = now
    if from_ts is None:
        from_ts = to_ts - 24 * 3600
    if from_ts >= to_ts:
        raise HTTPException(
            status_code=400, detail="from must be before to"
        )
    # Nothing older than the retention window can exist; cap the span
    # at retention + 1 days (and never more than 366) so a bogus range
    # cannot make the endpoint scan unbounded history.
    max_span_days = min(
        366, monitor_service.retention_days(db) + 1
    )
    if to_ts - from_ts > max_span_days * 86400:
        raise HTTPException(
            status_code=400,
            detail=f"Range too large: at most {max_span_days} days",
        )
    return monitor_service.monitor_history(db, from_ts, to_ts)
