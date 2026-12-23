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
import logging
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
logger = logging.getLogger(__name__)
public_router = APIRouter()
logger = logging.getLogger(__name__)


def _unexpected_diagnostic(exc: Exception) -> str:
    """Safe pinpoint for an unexpected failure: deepest frame as
    module:function:line. NEVER the exception message/args — those
    can carry secrets, tokens or URLs. Reza's GSC tab kept showing
    «500 · unexpected ValueError» with no location (2026-12-16);
    this makes the next occurrence self-locating."""
    tb = exc.__traceback__
    frame = None
    while tb is not None:
        frame = tb.tb_frame
        line = tb.tb_lineno
        tb = tb.tb_next
    if frame is None:
        return ""
    module = str(frame.f_globals.get("__name__") or "?")
    module = re.sub(r"[^A-Za-z0-9_.]", "", module)[:80]
    function = re.sub(r"[^A-Za-z0-9_<>]", "", frame.f_code.co_name)[:80]
    return f"{module}:{function}:{line}"


def _unexpected_error(exc: Exception, where: str):
    logger.exception("%s failed unexpectedly", where)
    return _ga4_error_response(analytics_service.Ga4Error(
        "upstream", http_status=500,
        google_message=f"unexpected {type(exc).__name__}",
        diagnostic=_unexpected_diagnostic(exc)))

_GSC_SITE_URL_RE = re.compile(
    r"^(https?://[^\s/]+(/[^\s]*)?|sc-domain:[^\s/]+|"
    r"(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+/?)$", re.IGNORECASE)


class CollectRequest(BaseModel):
    path: str = Field(default="/", max_length=512)
    referrer: str | None = Field(default=None, max_length=1024)
    status: int = Field(default=200, ge=100, le=599)


class AnalyticsSettingsRequest(BaseModel):
    ga_measurement_id: str | None = Field(default=None, max_length=32)
    gtm_container_id: str | None = Field(default=None, max_length=32)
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
    # OAuth alternative: client id plain, secret write-only.
    google_oauth_client_id: str | None = Field(default=None, max_length=255)
    google_oauth_client_secret: str | None = Field(default=None, max_length=255)
    # Bare ID or the full Clarity installation snippet (extracted).
    clarity_project_id: str | None = Field(default=None, max_length=4000)
    # Write-only Data Export API token; "__CLEAR__" removes it.
    clarity_api_token: str | None = Field(default=None, max_length=2000)
    matomo_url: str | None = Field(default=None, max_length=255)
    matomo_site_id: str | None = Field(default=None, max_length=16)
    matomo_token: str | None = Field(default=None, max_length=255)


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


def _validate_gsc_json(raw: str, field: str = "ga4_service_account_json") -> str:
    """Parse a pasted/uploaded service-account key. Errors carry a
    stable code + the exact field, so the UI can name what is wrong
    in fa/en instead of a generic English string."""
    try:
        parsed = json.loads(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_service_account_json", "field": field},
        ) from None
    if (
        not isinstance(parsed, dict)
        or parsed.get("type") != "service_account"
        or not parsed.get("client_email")
        or not parsed.get("private_key")
    ):
        raise HTTPException(
            status_code=400,
            detail={"code": "incomplete_service_account_json", "field": field},
        )
    return json.dumps(parsed)


@router.put("/settings")
def put_settings(
    payload: AnalyticsSettingsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    # 1) Validate everything first; write nothing on any error.
    updates: list[tuple[str, str]] = []
    warnings: list[str] = []
    ga_id = None
    if payload.ga_measurement_id is not None:
        ga_id = payload.ga_measurement_id.strip().upper()
        if ga_id and not analytics_service.GA_MEASUREMENT_ID_RE.match(ga_id):
            # Numeric ID typed into the G- field: guide, don't lose it.
            code = ("property_id_in_measurement_field"
                    if analytics_service.normalize_ga4_property_id(ga_id)
                    else "invalid_ga_measurement_id")
            raise HTTPException(status_code=400, detail={
                "code": code, "field": "ga_measurement_id"})
    if payload.gtm_container_id is not None:
        gtm_id = payload.gtm_container_id.strip().upper()
        if gtm_id and not analytics_service.GTM_CONTAINER_ID_RE.match(gtm_id):
            raise HTTPException(status_code=400, detail={
                "code": "invalid_gtm_container_id",
                "field": "gtm_container_id"})
        updates.append(("gtm_container_id", gtm_id))
    if payload.gsc_site_url is not None:
        site_url = payload.gsc_site_url.strip()
        # Regex alone admits https://host:abc/ — normalize parses
        # the port and rejects it (was: ValueError 500 on save and
        # again on every GSC report read, 2026-12-16).
        if site_url and (not _GSC_SITE_URL_RE.match(site_url)
                         or not analytics_service.normalize_gsc_site_url(site_url)):
            raise HTTPException(status_code=400, detail={
                "code": "invalid_gsc_site_url", "field": "gsc_site_url"})
        updates.append(("gsc_site_url",
                        analytics_service.normalize_gsc_site_url(site_url)))
    property_id = None
    if payload.ga4_property_id is not None:
        raw_id = payload.ga4_property_id.strip()
        if analytics_service.GA_MEASUREMENT_ID_RE.match(raw_id.upper()):
            # Classic mix-up: G- measurement ID in the numeric property
            # field. Move it to the measurement-ID setting (when that
            # is empty) and keep the stored property ID untouched;
            # the UI warns and the wizard still shows property missing.
            if not ga_id:
                ga_id = raw_id.upper()
            warnings.append("measurement_id_moved")
        elif raw_id and not analytics_service.normalize_ga4_property_id(raw_id):
            raise HTTPException(status_code=400, detail={
                "code": "invalid_ga4_property_id",
                "field": "ga4_property_id"})
        else:
            property_id = analytics_service.normalize_ga4_property_id(raw_id)
    key_updates: list[tuple[str, str]] = []
    for field in ("gsc_service_account_json", "ga4_service_account_json"):
        raw_value = getattr(payload, field)
        if raw_value:
            raw = raw_value.strip()
            key_updates.append((field, "" if raw == "__CLEAR__" else
                                analytics_service.encrypt_secret(
                                    _validate_gsc_json(raw, field))))

    # 2) All valid: apply.
    changed: list[str] = []
    if ga_id is not None:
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
    for key, value in updates:
        update_setting(db, key, value)
        changed.append(key)
    if property_id is not None:
        update_setting(db, "ga4_property_id", property_id)
        changed.append("ga4_property_id")
    for key, value in key_updates:
        update_setting(db, key, value)
        changed.append(key)
    if payload.google_oauth_client_id is not None:
        cid = payload.google_oauth_client_id.strip()
        if cid and not cid.endswith(".apps.googleusercontent.com"):
            raise HTTPException(status_code=400, detail={
                "code": "invalid_oauth_client_id",
                "field": "google_oauth_client_id"})
        update_setting(db, "google_oauth_client_id", cid)
        changed.append("google_oauth_client_id")
    if payload.google_oauth_client_secret:
        raw_secret = payload.google_oauth_client_secret.strip()
        update_setting(db, "google_oauth_client_secret",
                       "" if raw_secret == "__CLEAR__"
                       else analytics_service.encrypt_secret(raw_secret))
        changed.append("google_oauth_client_secret")
    if payload.clarity_project_id is not None:
        cid = analytics_service.normalize_clarity_project_id(
            payload.clarity_project_id)
        if cid is None:
            raise HTTPException(status_code=400, detail={"code": "invalid_clarity_project_id", "field": "clarity_project_id"})
        update_setting(db, "clarity_project_id", cid); changed.append("clarity_project_id")
    if payload.clarity_api_token:
        raw_token = payload.clarity_api_token.strip()
        if raw_token != "__CLEAR__" and (
                len(raw_token) < 20 or any(c.isspace() for c in raw_token)):
            raise HTTPException(status_code=400, detail={"code": "invalid_clarity_token", "field": "clarity_api_token"})
        update_setting(db, "clarity_api_token",
                       "" if raw_token == "__CLEAR__"
                       else analytics_service.encrypt_secret(raw_token))
        analytics_service.clear_clarity_cache()
        changed.append("clarity_api_token")
    if payload.matomo_url is not None:
        murl = payload.matomo_url.strip().rstrip("/")
        if murl and not murl.startswith("https://"):
            raise HTTPException(status_code=400, detail={"code": "invalid_matomo_url", "field": "matomo_url"})
        update_setting(db, "matomo_url", murl); changed.append("matomo_url")
    if payload.matomo_site_id is not None:
        msid = payload.matomo_site_id.strip()
        if msid and not analytics_service.MATOMO_SITE_ID_RE.match(msid):
            raise HTTPException(status_code=400, detail={"code": "invalid_matomo_site_id", "field": "matomo_site_id"})
        update_setting(db, "matomo_site_id", msid); changed.append("matomo_site_id")
    if payload.matomo_token:
        raw_token = payload.matomo_token.strip()
        update_setting(db, "matomo_token", "" if raw_token == "__CLEAR__" else analytics_service.encrypt_secret(raw_token))
        changed.append("matomo_token")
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
    result = analytics_service.analytics_config(db)
    if warnings:
        result["warnings"] = warnings
    return result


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
                   analytics_service.encrypt_secret(_validate_gsc_json(raw, "gsc_service_account_json")))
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
    except analytics_service.Ga4Error as exc:
        # Same structured contract as GA4: exact Google
        # status/message reaches the UI in fa/en — the old plain
        # string detail rendered as generic «گزارش بارگذاری نشد».
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        # Reza 2026-12-16: tab still showed ONLY «گزارش بارگذاری
        # نشد». Any non-Ga4Error escaped to the branded handler as
        # a plain-string 500 detail, which the UI discarded. Never
        # let that shape out of this endpoint again: log the real
        # traceback server-side, return the structured contract
        # with the exception class as the diagnostic (class name
        # only — messages can carry secrets/URLs).
        raise _unexpected_error(exc, "Search Console report") from None


@router.get("/gsc/sites")
def get_gsc_sites(
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:settings")),
):
    """Properties the connected account can read — settings picker,
    so the exact sc-domain:/https:// identifier is chosen, never
    guessed."""
    try:
        return analytics_service.list_gsc_sites(db)
    except analytics_service.Ga4Error as exc:
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "Search Console sites list") from None


class ClaritySettingsRequest(BaseModel):
    # Bare ID or the full Clarity installation snippet (extracted).
    clarity_project_id: str | None = Field(default=None, max_length=4000)
    # Write-only Data Export API token; empty keeps the stored
    # token, "__CLEAR__" removes it. Never returned.
    clarity_api_token: str | None = Field(default=None, max_length=2000)


def _clarity_settings_out(db: Session) -> dict:
    cfg = analytics_service.analytics_config(db)
    return {"clarity_project_id": cfg["clarity_project_id"],
            "clarity_token_configured": cfg["clarity_token_configured"]}


@router.get("/clarity/settings")
def get_clarity_settings(db: Session = Depends(get_db),
                         _u: User = Depends(require_permission("analytics:settings"))):
    return _clarity_settings_out(db)


@router.put("/clarity/settings")
def put_clarity_settings(payload: ClaritySettingsRequest, db: Session = Depends(get_db),
                         current_user: User = Depends(require_permission("analytics:settings"))):
    cid = analytics_service.normalize_clarity_project_id(
        payload.clarity_project_id)
    if cid is None:
        raise HTTPException(status_code=400, detail={"code": "invalid_clarity_project_id", "field": "clarity_project_id"})
    changed = ["clarity_project_id"]
    if payload.clarity_api_token:
        raw_token = payload.clarity_api_token.strip()
        if raw_token != "__CLEAR__" and (
                len(raw_token) < 20 or any(c.isspace() for c in raw_token)):
            raise HTTPException(status_code=400, detail={"code": "invalid_clarity_token", "field": "clarity_api_token"})
        update_setting(db, "clarity_api_token",
                       "" if raw_token == "__CLEAR__"
                       else analytics_service.encrypt_secret(raw_token))
        analytics_service.clear_clarity_cache()
        changed.append("clarity_api_token")
    update_setting(db, "clarity_project_id", cid)
    # Audit the KEYS only — never the token value.
    log_audit(db, current_user.email, "setting.update", "setting", "clarity", {"changed": changed})
    return _clarity_settings_out(db)


@router.get("/clarity/insights")
def get_clarity_insights(days: int = 3, refresh: bool = False,
                         db: Session = Depends(get_db),
                         _u: User = Depends(require_permission("analytics:read"))):
    """Native dashboard cards from the Data Export API (cached,
    quota-guarded in the service). Recordings/heatmaps are not in
    this API — they stay in the Clarity dashboard (new tab)."""
    if days not in (1, 2, 3):
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_clarity_days"})
    return analytics_service.clarity_insights(db, days=days,
                                              refresh=refresh)


class MatomoSettingsRequest(BaseModel):
    matomo_url: str | None = Field(default=None, max_length=255)
    matomo_site_id: str | None = Field(default=None, max_length=16)
    matomo_token: str | None = Field(default=None, max_length=255)


@router.get("/matomo/settings")
def get_matomo_settings(db: Session = Depends(get_db),
                        _u: User = Depends(require_permission("analytics:settings"))):
    cfg = analytics_service.analytics_config(db)
    return {"matomo_url": cfg["matomo_url"], "matomo_site_id": cfg["matomo_site_id"],
            "matomo_token_configured": cfg["matomo_token_configured"]}


@router.put("/matomo/settings")
def put_matomo_settings(payload: MatomoSettingsRequest, db: Session = Depends(get_db),
                        current_user: User = Depends(require_permission("analytics:settings"))):
    changed = []
    if payload.matomo_url is not None:
        murl = payload.matomo_url.strip().rstrip("/")
        if murl and not murl.startswith("https://"):
            raise HTTPException(status_code=400, detail={"code": "invalid_matomo_url", "field": "matomo_url"})
        update_setting(db, "matomo_url", murl); changed.append("matomo_url")
    if payload.matomo_site_id is not None:
        msid = payload.matomo_site_id.strip()
        if msid and not analytics_service.MATOMO_SITE_ID_RE.match(msid):
            raise HTTPException(status_code=400, detail={"code": "invalid_matomo_site_id", "field": "matomo_site_id"})
        update_setting(db, "matomo_site_id", msid); changed.append("matomo_site_id")
    if payload.matomo_token:
        raw = payload.matomo_token.strip()
        update_setting(db, "matomo_token", "" if raw == "__CLEAR__" else analytics_service.encrypt_secret(raw))
        changed.append("matomo_token")
    log_audit(db, current_user.email, "setting.update", "setting", "matomo", {"changed": changed})
    return get_matomo_settings(db, current_user)


def _trends_geo_or_400(geo: str) -> str:
    """geo contract: default IR, "" worldwide (Explore only;
    Trending-now geo="" returns worldwide_trending_unsupported
    with no fetch), else ISO alpha-2 (+XK). Anything else is a
    stable 400, never a silent remap."""
    normalized = analytics_service.normalize_trends_geo(geo)
    if normalized is None:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_geo"})
    return normalized


def _trends_explore_params_or_400(keyword, keywords, range_key,
                                  category, property):
    """Validate Explore compare params; returns normalized
    (terms, category, property). `keywords` is "|"-separated (up to
    5 terms, commas allowed inside a term); legacy `keyword` is the
    single-term fallback. Category is a Google Explore category id
    (0 = all); property is Google's property string ("" = Web)."""
    if range_key not in analytics_service.TRENDS_EXPLORE_RANGES:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_range"})
    category = analytics_service.normalize_explore_category(category)
    if category is None:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_trends_explore_category"})
    property = analytics_service.normalize_trends_property(property)
    if property is None:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_property"})
    try:
        terms = analytics_service.parse_trends_keywords(keyword, keywords)
    except ValueError:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_keywords"}) \
            from None
    return terms, category, property


@router.get("/trends")
def get_trends(refresh: bool = False, hours: int = 4,
               active_only: bool = False, category: int = 0,
               sort: str = "relevance", geo: str = "IR",
               _current_user: User = Depends(require_permission("analytics:read"))):
    """Trending now like Google's page for `geo` (default IR):
    past 4h / 24h pools, active-only, category,
    relevance/volume/growth/start sorting. geo="" (worldwide)
    returns items=[] + error="worldwide_trending_unsupported"
    with no fetch — Google Trending-now has no worldwide list
    (its geo="" page defaults to the US pool); worldwide is
    Explore-only."""
    geo = _trends_geo_or_400(geo)
    if hours not in analytics_service.TRENDS_WINDOWS:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_hours"})
    if category and category not in analytics_service.TRENDS_CATEGORIES:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_category"})
    if sort not in analytics_service.TRENDS_SORTS:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_sort"})
    return analytics_service.google_trends_iran(
        force=refresh, hours=hours, active_only=active_only,
        category=category, sort=sort, geo=geo)


@router.get("/trends/export")
def get_trends_export(format: str = "xlsx", hours: int = 4,
                      active_only: bool = False, category: int = 0,
                      sort: str = "relevance", keyword: str = "",
                      keywords: str = "", range: str = "1d",
                      lang: str = "fa", geo: str = "IR",
                      explore_category: int = 0, property: str = "",
                      _current_user: User = Depends(require_permission("analytics:read"))):
    """Comprehensive export (Excel / Word / Google-Sheets xlsx / RSS):
    every filtered row plus the explore chart data tables, Persian
    RTL, Vazirmatn, exact print pagination. Google Sheets has no
    write path without the admin's Google account, so `sheets`
    returns the same import-ready workbook for Sheets upload.
    `category` is the Trending-now category; `explore_category`,
    `keywords` ("|"-separated, up to 5), `property` and `geo`
    scope the Explore compare data exactly as /trends/explore.
    Worldwide (geo="") exports keep the worldwide Explore data
    with an overview note and an empty trends section; RSS then
    has no trending items, only the unsupported channel note +
    Explore metadata."""
    from services import trends_export
    geo = _trends_geo_or_400(geo)
    _terms, explore_category, property = _trends_explore_params_or_400(
        keyword, keywords, range, explore_category, property)
    if format not in trends_export.EXPORT_FORMATS:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_export_format"})
    if hours not in analytics_service.TRENDS_WINDOWS:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_hours"})
    if category and category not in analytics_service.TRENDS_CATEGORIES:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_category"})
    if sort not in analytics_service.TRENDS_SORTS:
        raise HTTPException(status_code=400,
                            detail={"code": "invalid_trends_sort"})
    body, media_type, filename = trends_export.build_trends_export(
        format, hours=hours, active_only=active_only, category=category,
        sort=sort, keyword=keyword, keywords=keywords, range_key=range,
        lang=lang, geo=geo, explore_category=explore_category,
        property=property)
    return Response(content=body, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    })

@router.get("/trends/image")
def get_trends_image(request: Request, url: str = "",
                     _current_user: User = Depends(require_permission("analytics:read"))):
    """Same-origin proxy for Trends pictures: the panel CSP blocks
    encrypted-tbn*.gstatic.com directly, and an <img> cannot send the
    Bearer token, so the frontend fetches this authenticated endpoint
    as a blob. The service enforces the host allowlist (SSRF-safe)."""
    _check(_key(request, "trends_image"), 240)
    try:
        body, content_type = analytics_service.fetch_trends_image(url)
    except ValueError as exc:
        code = str(exc)
        status = 400 if code == "disallowed_image_url" else 502
        raise HTTPException(status_code=status, detail={"code": code}) from None
    except Exception:  # noqa: BLE001 - upstream network failure
        raise HTTPException(status_code=502,
                            detail={"code": "image_fetch_failed"}) from None
    import hashlib
    return Response(content=body, media_type=content_type, headers={
        "Cache-Control": "private, max-age=86400, immutable",
        "ETag": f'"{hashlib.sha256(body).hexdigest()}"',
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    })

@router.get("/trends/explore")
def get_trends_explore(keyword: str = "", keywords: str = "",
                       range: str = "1d", lang: str = "fa",
                       geo: str = "IR", category: int = 0,
                       property: str = "",
                       _current_user: User = Depends(require_permission("analytics:read"))):
    """Explore compare: `keywords` "|"-separated up to 5 terms
    (legacy single `keyword` still works), geo default IR / ""
    worldwide, range 1h|4h|1d|7d|30d|90d|12m|5y|all, category =
    Google Explore category id (0 = all), property = Google
    property string ("" Web, images, news, youtube, froogle)."""
    geo = _trends_geo_or_400(geo)
    _terms, category, property = _trends_explore_params_or_400(
        keyword, keywords, range, category, property)
    return analytics_service.google_trends_explore(
        keyword, range, lang, geo=geo, keywords=keywords,
        category=category, property=property)

@router.get("/matomo")
def get_matomo(days: int = 28, db: Session = Depends(get_db),
               _u: User = Depends(require_permission("analytics:read"))):
    try:
        return analytics_service.matomo_report(db, days=days)
    except analytics_service.Ga4Error as exc:
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "Matomo report") from None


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
    setup_codes = {"missing_property_id", "missing_service_account_key",
                   "missing_both", "measurement_id_in_property_field"}
    status = 409 if exc.code in setup_codes else 502
    return HTTPException(status_code=status, detail={
        "code": exc.code, "missing": exc.missing,
        "auth_method": getattr(exc, "auth_method", ""),
        "google_status": getattr(exc, "google_status", ""),
        "google_message": getattr(exc, "google_message", ""),
        "google_reason": getattr(exc, "google_reason", ""),
        "google_service": getattr(exc, "google_service", ""),
        "http_status": getattr(exc, "http_status", 0),
        "available_sites": getattr(exc, "available_sites", []),
        "site_url": getattr(exc, "site_url", ""),
        "diagnostic": getattr(exc, "diagnostic", "")})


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
        if exc.missing:
            return {"configured": False, "code": exc.code,
                    "missing": exc.missing}
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "GA4 report") from None


@router.get("/ga4/realtime")
def get_ga4_realtime(
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:read")),
):
    try:
        return analytics_service.ga4_realtime(db)
    except analytics_service.Ga4Error as exc:
        if exc.missing:
            return {"configured": False, "code": exc.code,
                    "missing": exc.missing}
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "GA4 realtime") from None


@router.get("/ga4/properties")
def list_ga4_properties(
    db: Session = Depends(get_db),
    _current_user: User = Depends(require_permission("analytics:settings")),
):
    try:
        return analytics_service.list_ga4_properties(db)
    except analytics_service.Ga4Error as exc:
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "GA4 properties") from None


@router.post("/ga4/test")
def test_ga4_connection(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("analytics:settings")),
):
    try:
        result = analytics_service.ga4_test_connection(db)
    except analytics_service.Ga4Error as exc:
        raise _ga4_error_response(exc) from None
    except Exception as exc:
        raise _unexpected_error(exc, "GA4 test") from None
    log_audit(db, current_user.email, "analytics.ga4_test", "setting",
              "analytics", {"ok": True})
    return result


class OAuthStartRequest(BaseModel):
    redirect_uri: str = Field(max_length=512)


class OAuthCallbackRequest(BaseModel):
    code: str = Field(max_length=2048)
    state: str = Field(max_length=512)


def _oauth_error(exc: analytics_service.Ga4Error):
    return HTTPException(status_code=409, detail={"code": exc.code})


@router.post("/oauth/start")
def oauth_start(payload: OAuthStartRequest,
                db: Session = Depends(get_db),
                _u: User = Depends(require_permission("analytics:settings"))):
    try:
        return analytics_service.oauth_start(db, payload.redirect_uri)
    except analytics_service.Ga4Error as exc:
        raise _oauth_error(exc) from None


@router.post("/oauth/callback")
def oauth_callback(payload: OAuthCallbackRequest,
                   db: Session = Depends(get_db),
                   current_user: User = Depends(require_permission("analytics:settings"))):
    try:
        result = analytics_service.oauth_callback(db, payload.code, payload.state)
    except analytics_service.Ga4Error as exc:
        raise _oauth_error(exc) from None
    log_audit(db, current_user.email, "analytics.oauth_connect", "setting",
              "analytics", {"connected": True})
    return result


@router.post("/oauth/disconnect")
def oauth_disconnect(db: Session = Depends(get_db),
                     current_user: User = Depends(require_permission("analytics:settings"))):
    result = analytics_service.oauth_disconnect(db)
    log_audit(db, current_user.email, "analytics.oauth_disconnect", "setting",
              "analytics", {"connected": False})
    return result
