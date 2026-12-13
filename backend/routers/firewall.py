"""Firewall admin routes (admin only) — prefix /api/firewall.

The service layer (services/firewall.py) owns detection, the SSH lockout
guard and the privilege reality (503 when the panel user cannot run
firewall commands); this router only validates the wire shape, passes
the admin's client IP for the SSH guard, maps service errors to HTTP
statuses and audit-logs every mutation.
"""
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services.audit import log_audit
from services.firewall import FirewallError, FirewallService
from utils.auth import get_current_user, require_admin
from utils.permissions import require_permission

router = APIRouter()


def get_firewall_service() -> FirewallService:
    """Dependency hook — tests override it with a fake-runner service."""
    return FirewallService()


class RuleCreate(BaseModel):
    action: str
    direction: str
    protocol: str
    port: str | None = None
    source: str | None = None
    comment: str | None = None


class RuleUpdate(RuleCreate):
    pass


class DefaultsUpdate(BaseModel):
    incoming: str
    outgoing: str


def _client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except FirewallError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


def _run_logged(fn, db, actor_email, action, entity, entity_id=None,
                details=None, *args, **kwargs):
    """Like _run, but a rejected mutation attempt is audit-logged as a
    failure row first (details carry the service error), then the
    mapped HTTP error is raised unchanged."""
    try:
        return fn(*args, **kwargs)
    except FirewallError as exc:
        merged = dict(details or {})
        merged["error"] = exc.detail
        log_audit(db, actor_email, action, entity, entity_id, merged,
                  result="failure")
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


@router.get("/status")
def get_status(
    service: FirewallService = Depends(get_firewall_service),
    _user: User = Depends(require_permission("firewall:read")),
):
    return _run(service.get_status)


@router.get("/rules")
def list_rules(
    service: FirewallService = Depends(get_firewall_service),
    _user: User = Depends(require_permission("firewall:read")),
):
    return _run(service.list_rules)


@router.post("/rules", status_code=201)
def create_rule(
    body: RuleCreate,
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    rule = _run_logged(service.add_rule, db, current_user.email,
                       "firewall.rule.create", "firewall_rule", None,
                       body.model_dump(), body.model_dump(),
                       _client_ip(request))
    log_audit(db, current_user.email, "firewall.rule.create",
              "firewall_rule", str(rule.get("id")), body.model_dump())
    return rule


@router.put("/rules/{rule_id}")
def update_rule(
    rule_id: str,
    body: RuleUpdate,
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    rule = _run_logged(service.update_rule, db, current_user.email,
                       "firewall.rule.update", "firewall_rule", rule_id,
                       body.model_dump(), rule_id, body.model_dump(),
                       _client_ip(request))
    log_audit(db, current_user.email, "firewall.rule.update",
              "firewall_rule", str(rule.get("id")), body.model_dump())
    return rule


@router.delete("/rules/{rule_id}", status_code=204)
def delete_rule(
    rule_id: str,
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    _run_logged(service.delete_rule, db, current_user.email,
                "firewall.rule.delete", "firewall_rule", rule_id, None,
                rule_id, _client_ip(request))
    log_audit(db, current_user.email, "firewall.rule.delete",
              "firewall_rule", rule_id)
    return Response(status_code=204)


@router.post("/enable")
def enable_firewall(
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    result = _run_logged(service.set_enabled, db, current_user.email,
                         "firewall.enable", "firewall", None, None,
                         True, _client_ip(request))
    log_audit(db, current_user.email, "firewall.enable", "firewall", None)
    return result


@router.post("/disable")
def disable_firewall(
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    result = _run_logged(service.set_enabled, db, current_user.email,
                         "firewall.disable", "firewall", None, None,
                         False, _client_ip(request))
    log_audit(db, current_user.email, "firewall.disable", "firewall", None)
    return result


@router.put("/defaults")
def set_defaults(
    body: DefaultsUpdate,
    request: Request,
    db: Session = Depends(get_db),
    service: FirewallService = Depends(get_firewall_service),
    current_user: User = Depends(require_admin),
):
    result = _run_logged(service.set_defaults, db, current_user.email,
                         "firewall.defaults.update", "firewall", None,
                         body.model_dump(), body.incoming, body.outgoing,
                         _client_ip(request))
    log_audit(db, current_user.email, "firewall.defaults.update",
              "firewall", None, body.model_dump())
    return result


@router.get("/presets")
def list_presets(
    service: FirewallService = Depends(get_firewall_service),
    _user: User = Depends(require_permission("firewall:read")),
):
    return _run(service.list_presets)
