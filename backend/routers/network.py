"""Network admin routes (admin only) — prefix /api/network.

Thin HTTP layer over services/network.py: validates the wire shape,
maps service errors to HTTP statuses and audit-logs every mutation.
Bringing down the default-route interface needs ``confirm=true`` (the
service enforces it); all mutations return 503 when the panel user
cannot run ``ip`` commands.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services.audit import log_audit
from services.network import NetworkError, NetworkService
from utils.auth import require_admin

router = APIRouter()


def get_network_service() -> NetworkService:
    """Dependency hook — tests override it with a fake-runner service."""
    return NetworkService()


class AddressCreate(BaseModel):
    address: str
    prefix: int


class ConfirmBody(BaseModel):
    confirm: bool = False


class MtuUpdate(BaseModel):
    mtu: int


class RouteCreate(BaseModel):
    destination: str
    gateway: str | None = None
    interface: str | None = None
    metric: int | None = None


class GatewayUpdate(BaseModel):
    gateway: str
    interface: str | None = None


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except NetworkError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc


@router.get("/interfaces")
def list_interfaces(
    service: NetworkService = Depends(get_network_service),
    _admin: User = Depends(require_admin),
):
    return _run(service.list_interfaces)


@router.post("/interfaces/{name}/addresses", status_code=201)
def add_address(
    name: str,
    body: AddressCreate,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.add_address, name, body.address, body.prefix)
    log_audit(db, current_user.email, "network.address.create",
              "network_interface", name, body.model_dump())
    return result


@router.delete("/interfaces/{name}/addresses", status_code=204)
def delete_address(
    name: str,
    address: str = Query(...),
    prefix: int = Query(...),
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    _run(service.delete_address, name, address, prefix)
    log_audit(db, current_user.email, "network.address.delete",
              "network_interface", name,
              {"address": address, "prefix": prefix})
    return Response(status_code=204)


@router.post("/interfaces/{name}/up")
def interface_up(
    name: str,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.set_interface_state, name, True)
    log_audit(db, current_user.email, "network.interface.up",
              "network_interface", name)
    return result


@router.post("/interfaces/{name}/down")
def interface_down(
    name: str,
    body: ConfirmBody | None = None,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.set_interface_state, name, False,
                  bool(body.confirm) if body else False)
    log_audit(db, current_user.email, "network.interface.down",
              "network_interface", name,
              {"confirm": bool(body.confirm) if body else False})
    return result


@router.put("/interfaces/{name}/mtu")
def set_mtu(
    name: str,
    body: MtuUpdate,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.set_mtu, name, body.mtu)
    log_audit(db, current_user.email, "network.interface.mtu",
              "network_interface", name, body.model_dump())
    return result


@router.get("/routes")
def list_routes(
    service: NetworkService = Depends(get_network_service),
    _admin: User = Depends(require_admin),
):
    return _run(service.list_routes)


@router.post("/routes", status_code=201)
def add_route(
    body: RouteCreate,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.add_route, body.destination, body.gateway,
                  body.interface, body.metric)
    log_audit(db, current_user.email, "network.route.create",
              "network_route", body.destination, body.model_dump())
    return result


@router.delete("/routes", status_code=204)
def delete_route(
    destination: str = Query(...),
    gateway: str | None = Query(None),
    interface: str | None = Query(None),
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    _run(service.delete_route, destination, gateway, interface)
    log_audit(db, current_user.email, "network.route.delete",
              "network_route", destination,
              {"gateway": gateway, "interface": interface})
    return Response(status_code=204)


@router.put("/gateway")
def set_gateway(
    body: GatewayUpdate,
    db: Session = Depends(get_db),
    service: NetworkService = Depends(get_network_service),
    current_user: User = Depends(require_admin),
):
    result = _run(service.set_gateway, body.gateway, body.interface)
    log_audit(db, current_user.email, "network.gateway.update",
              "network_gateway", None, body.model_dump())
    return result
