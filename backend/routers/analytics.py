"""Analytics + SEO routes (analytics round, 2026-12-16).

Mounted at /api/analytics (admin) and /api/public/analytics (public
beacon + GA config) from main.py.

- GET  /api/public/analytics/config  — GA id + consent/anonymize only.
- POST /api/public/analytics/collect — pageview beacon (rate-limited,
  fail-open: always 204, analytics never breaks a public page).
- GET  /api/analytics/summary?days=  — analytics:read.
- GET/PUT /api/analytics/settings    — analytics:settings. The GSC
  service-account JSON is write-only: accepted on PUT (or multipart
  upload), never returned; only `gsc_configured` comes back.
- POST /api/analytics/settings/gsc-key — multipart JSON upload.
- GET  /api/analytics/gsc?days=      — analytics:read; honest
  {configured: false} until site URL + key are stored.
- POST /api/analytics/purge          — analytics:settings.
"""
import json
import re

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services import analytics as analytics_service
from services.audit import log_audit
from services.settings import update_setting
from utils.permissions import require_permission
from utils.rate_limit import _check, _key

router = APIRouter()
public_router = APIRouter()

_GSC_SITE_URL_RE = re.compile(r"^(https?://[^\s/]+/?|sc-domain:[^\s/]+)$")


class CollectRequest(BaseModel):
    path: str = Field(default="/", max_length=512)
    referrer: str | None = Field(default=None, max_length=1024)
    status: int = Field(default=200, ge=100, le=599)


class AnalyticsSettingsRequest(BaseModel):
    ga_measurement_id: str | None = Field(default=None, max_length=32)
    ga_consent_enabled: bool | None = None
    ga_ip_anonymize: bool | None = None
    retention_days: int | None = Field(default=None, ge=1, le=3650)
    gsc_site_url: str | None = Field(default=None, max_length=255)
    # Write-only; empty string keeps the stored key, "__CLEAR__" removes it.
    gsc_service_account_json: str | None = Field(default=None, max_length=20000)
    # GA4 Data API: numeric property id + write-only service-account key.
    ga4_property_id: str | None = Field(default=None, max_length=32)
    ga4_service_account_json: str | None = Field(default=None, max_length=20000)
    # «مسدودسازی ربات‌های هوش مصنوعی» toggle (default ON).
    ai_bot_block_enabled: bool | None = None


def _rate_limit_collect(request: Request) -> None:
    """120/min per IP — pageviews are frequent but not unbounded."""
    _check(_key(request, "analytics_collect"), 120)


@public_router.get("/config")
def public_config(db: Session = Depends(get_db)):
    """GA config for the public pages (no auth, no secrets)."""
    return analytics_service.public_analytics_config(db)


@public_router.post("/collect", status_code=204)
def collect(
    payload: CollectRequest,
    request: Request,
    db: Session = Depends(get_db),
    _rate_limited=Depends(_rate_limit_collect),
):
    """Record one public pageview/crawler visit. Fail-open 204."""
    ip = request.client.host if request.client else ""
    analytics_service.record_event(
        db,
        path=payload.path,
        status=payload.status,
        referrer=payload.referrer or request.headers.get("referer"),
        user_agent=request.headers.get("user-agent"),
        ip=ip,
        source="beacon",
    )
    return Response(status_code=204)


@router.get("/summary")
def get_summary(
    days: int = 30,
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:read")),
):
    return analytics_service.summary(db, days=days)


@router.get("/settings")
def get_settings(
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:settings")),
):
    return analytics_service.analytics_config(db)


def _validate_gsc_json(raw: str) -> str:
    try:
        parsed = json.loads(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail="gsc_service_account_json must be valid JSON",
        ) from None
    if (
        not isinstance(parsed, dict)
        or parsed.get("type") != "service_account"
        or not parsed.get("client_email")
        or not parsed.get("private_key")
    ):
        raise HTTPException(
            status_code=400,
            detail="gsc_service_account_json must be a Google service-account key",
        )
    return json.dumps(parsed)


@router.put("/settings")
def put_settings(
    payload: AnalyticsSettingsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    changed: list[str] = []
    if payload.ga_measurement_id is not None:
        ga_id = payload.ga_measurement_id.strip().upper()
        if ga_id and not analytics_service.GA_MEASUREMENT_ID_RE.match(ga_id):
            raise HTTPException(
                status_code=400,
                detail="ga_measurement_id must look like G-XXXXXXXXXX",
            )
        update_setting(db, "ga_measurement_id", ga_id)
        changed.append("ga_measurement_id")
    if payload.ga_consent_enabled is not None:
        update_setting(db, "ga_consent_enabled",
                       "on" if payload.ga_consent_enabled else "off")
        changed.append("ga_consent_enabled")
    if payload.ga_ip_anonymize is not None:
        update_setting(db, "ga_ip_anonymize",
                       "on" if payload.ga_ip_anonymize else "off")
        changed.append("ga_ip_anonymize")
    if payload.retention_days is not None:
        update_setting(db, "analytics_retention_days", str(payload.retention_days))
        changed.append("analytics_retention_days")
    if payload.gsc_site_url is not None:
        site_url = payload.gsc_site_url.strip()
        if site_url and not _GSC_SITE_URL_RE.match(site_url):
            raise HTTPException(
                status_code=400,
                detail="gsc_site_url must be https://example.com/ or sc-domain:example.com",
            )
        update_setting(db, "gsc_site_url", site_url)
        changed.append("gsc_site_url")
    if payload.gsc_service_account_json:
        raw = payload.gsc_service_account_json.strip()
        if raw == "__CLEAR__":
            update_setting(db, "gsc_service_account_json", "")
        else:
            update_setting(db, "gsc_service_account_json",
                           analytics_service.encrypt_secret(_validate_gsc_json(raw)))
        changed.append("gsc_service_account_json")
    if payload.ga4_property_id is not None:
        raw_id = payload.ga4_property_id.strip()
        normalized = analytics_service.normalize_ga4_property_id(raw_id)
        if raw_id and not normalized:
            raise HTTPException(
                status_code=400,
                detail="ga4_property_id must be the numeric GA4 property ID",
            )
        update_setting(db, "ga4_property_id", normalized)
        changed.append("ga4_property_id")
    if payload.ga4_service_account_json:
        raw = payload.ga4_service_account_json.strip()
        if raw == "__CLEAR__":
            update_setting(db, "ga4_service_account_json", "")
        else:
            update_setting(db, "ga4_service_account_json",
                           analytics_service.encrypt_secret(_validate_gsc_json(raw)))
        changed.append("ga4_service_account_json")
    if payload.ai_bot_block_enabled is not None:
        update_setting(db, "ai_bot_block_enabled",
                       "on" if payload.ai_bot_block_enabled else "off")
        changed.append("ai_bot_block_enabled")
        # The nginx half (static HTML) lives in the WAF-generated
        # config; regenerate it so the toggle bites immediately.
        # Fail-open: the app-layer block already follows the setting,
        # and the next WAF apply / repair regenerates nginx anyway.
        try:
            from services import waf as waf_service
            waf_service.apply_config(db)
        except Exception:  # noqa: BLE001
            pass
    # Audit the KEYS only — never the secret value.
    log_audit(db, current_user.email, "setting.update", "setting",
              "analytics", {"changed": changed})
    return analytics_service.analytics_config(db)


@router.post("/settings/gsc-key")
async def upload_gsc_key(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    """Upload the service-account JSON file; stored server-side only."""
    raw_bytes = await file.read()
    if len(raw_bytes) > 20000:
        raise HTTPException(status_code=400, detail="key file is too large")
    try:
        raw = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(
            status_code=400, detail="key file must be UTF-8 JSON"
        ) from None
    update_setting(db, "gsc_service_account_json",
                   analytics_service.encrypt_secret(_validate_gsc_json(raw)))
    log_audit(db, current_user.email, "setting.update", "setting",
              "analytics", {"changed": ["gsc_service_account_json"]})
    return analytics_service.analytics_config(db)


@router.post("/settings/ga4-key")
async def upload_ga4_key(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    """Upload the GA4 service-account JSON; encrypted at rest, never returned."""
    raw_bytes = await file.read()
    if len(raw_bytes) > 20000:
        raise HTTPException(status_code=400, detail="key file is too large")
    try:
        raw = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(
            status_code=400, detail="key file must be UTF-8 JSON"
        ) from None
    update_setting(db, "ga4_service_account_json",
                   analytics_service.encrypt_secret(_validate_gsc_json(raw)))
    log_audit(db, current_user.email, "setting.update", "setting",
              "analytics", {"changed": ["ga4_service_account_json"]})
    return analytics_service.analytics_config(db)


@router.get("/gsc")
def get_gsc(
    days: int = 28,
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:read")),
):
    try:
        return analytics_service.gsc_report(db, days=days)
    except ValueError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    except Exception:  # noqa: BLE001 - network/token failures, no detail leak
        raise HTTPException(
            status_code=502,
            detail="Search Console request failed (check the stored key and site access)",
        ) from None


@router.post("/purge")
def purge(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    deleted = analytics_service.purge_expired(db)
    log_audit(db, current_user.email, "analytics.purge", "setting",
              "analytics", {"deleted": deleted})
    return {"deleted": deleted}


def _ga4_error_response(exc: analytics_service.Ga4Error):
    """Stable code the UI renders in fa/en; no Google body echoed."""
    status = 409 if exc.code == "not_configured" else 502
    return HTTPException(status_code=status, detail={"code": exc.code})


@router.get("/ga4/report")
def get_ga4_report(
    days: int = 28,
    compare: bool = True,
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:read")),
):
    try:
        return analytics_service.ga4_report(db, days=days, compare=compare)
    except analytics_service.Ga4Error as exc:
        if exc.code == "not_configured":
            return {"configured": False}
        raise _ga4_error_response(exc) from None


@router.get("/ga4/realtime")
def get_ga4_realtime(
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:read")),
):
    try:
        return analytics_service.ga4_realtime(db)
    except analytics_service.Ga4Error as exc:
        if exc.code == "not_configured":
            return {"configured": False}
        raise _ga4_error_response(exc) from None


@router.post("/ga4/test")
def test_ga4_connection(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    try:
        result = analytics_service.ga4_test_connection(db)
    except analytics_service.Ga4Error as exc:
        raise _ga4_error_response(exc) from None
    log_audit(db, current_user.email, "analytics.ga4_test", "setting",
              "analytics", {"ok": True})
    return result
