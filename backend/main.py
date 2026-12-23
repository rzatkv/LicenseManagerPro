"""LicenseManagerPro API — FastAPI backend.

All routes live under /api (see README.md for the endpoint table).
"""
import json
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from config import APP_VERSION, CORS_ORIGINS, LMP_ENABLE_DOCS, SECRET_KEY
from database import SessionLocal, create_tables, ensure_schema, seed_roles, seed_settings
from models import User
from services.settings import get_setting_default
from services.strip4 import strip_4byte_deep
from utils.auth import verify_access_token
from utils.permissions import user_has_permission
from routers import (
    analytics,
    audit_logs,
    auth,
    blacklist,
    calendar_events,
    captcha,
    customers,
    dashboard,
    database_admin,
    firewall,
    languages,
    landing_content,
    legal,
    licenses,
    magazine,
    network,
    news,
    notifications,
    product_groups,
    products,
    public,
    roles,
    search,
    settings,
    sms,
    ippanel,
    jibit,
    monitor,
    system,
    waf,
    waf_challenge,
    cron,
    ftp,
    files,
    ssl,
    terminal,
    tickets,
    finance,
    users,
    webhooks,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)
# Per-request access log ("lmp"): method, path, status, duration.
request_logger = logging.getLogger("lmp")

# The SECRET_KEY shipped in config.py as the default; running with it in
# production would let anyone forge JWTs (the default is in the public
# repo). v3.0.6 (security, H3): the app REFUSES to boot with it, unless
# local development explicitly opts in with LMP_ALLOW_DEFAULT_SECRET=1.
DEFAULT_SECRET_KEY = "change-me-in-production"
# Audit fix D#11: a JWT secret needs at least 32 characters (256
# bits of entropy for an HS256 key); anything shorter is brute-forceable.
MIN_SECRET_KEY_LENGTH = 32


def _require_real_secret_key() -> None:
    """Refuse to boot with the publicly known default JWT secret, or
    with a secret too short to be a safe HS256 key. The documented
    local-dev opt-in (LMP_ALLOW_DEFAULT_SECRET=1) still bypasses
    both checks, exactly as before."""
    import os

    if os.getenv("LMP_ALLOW_DEFAULT_SECRET") == "1":
        return
    if SECRET_KEY == DEFAULT_SECRET_KEY:
        raise RuntimeError(
            "SECRET_KEY is still the shipped default (change-me-in-production). "
            "Set a long random SECRET_KEY in .env before starting the server — "
            "anyone who knows the default can forge JWTs. For local development "
            "only, set LMP_ALLOW_DEFAULT_SECRET=1 to allow it."
        )
    if len((SECRET_KEY or "").strip()) < MIN_SECRET_KEY_LENGTH:
        raise RuntimeError(
            f"SECRET_KEY is too short ({len((SECRET_KEY or '').strip())} characters). "
            f"Set a random SECRET_KEY of at least {MIN_SECRET_KEY_LENGTH} characters "
            "in .env before starting the server — a short secret can be "
            "brute-forced and JWTs forged. For local development only, "
            "set LMP_ALLOW_DEFAULT_SECRET=1 to allow it."
        )

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    # v3.0.6 (security, L1): browsers only honour HSTS over HTTPS, so
    # sending it on plain HTTP is harmless; the nginx vhost in
    # install.sh sets the same header for the TLS termination.
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
}
# Conservative CSP for API responses only; never on /docs (Swagger UI
# needs its own inline scripts/styles).
API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting up the application...")
    _require_real_secret_key()
    create_tables()
    ensure_schema()
    db = SessionLocal()
    try:
        seed_settings(db)
        seed_roles(db)
        if db.query(User).count() == 0:
            logger.info(
                "No users exist yet. Create the first admin with: "
                "POST /api/auth/register {\"email\": ..., \"password\": ...} "
                "(no token needed for this first user only)."
            )
    finally:
        db.close()
    logger.info("Database tables are initialized.")
    # System monitor sampler (daemon thread, one /proc sample a
    # minute). It guards itself off under pytest and via
    # LMP_DISABLE_MONITOR_SAMPLER=1, and must never block startup.
    try:
        from services.monitor import start_monitor_sampler

        start_monitor_sampler()
    except Exception:  # noqa: BLE001 - monitor must never crash the app
        logger.exception("Could not start the monitor sampler")
    # WAF worker (daemon thread): best-effort startup config sync
    # (regenerate + nginx -t + reload) then the request-defence
    # auto-ban cycle. It guards itself off under pytest and via
    # LMP_DISABLE_WAF_WORKER=1, and must never block startup.
    try:
        from services.waf import start_waf_worker

        start_waf_worker()
    except Exception:  # noqa: BLE001 - WAF must never crash the app
        logger.exception("Could not start the WAF worker")
    # Cron crontab re-sync (best effort): heals a stale/missing
    # marked crontab block after a repair. Guards itself off under
    # pytest and via LMP_DISABLE_CRON_SYNC=1; never blocks startup.
    try:
        from services.cron import sync_crontabs_on_startup

        sync_crontabs_on_startup()
    except Exception:  # noqa: BLE001 - cron must never crash the app
        logger.exception("Could not sync cron crontabs on startup")
    yield
    logger.info("Shutting down the application...")


app = FastAPI(
    title="License Manager Pro",
    description="Admin panel API. Public endpoints: product license verification (POST /api/licenses/validate) and the client-landing product list (GET /api/public/products).",
    version=APP_VERSION,
    lifespan=lifespan,
    # Audit fix D#7: the auto-generated docs (/docs, /redoc,
    # /openapi.json) are disabled unless LMP_ENABLE_DOCS=1 — they
    # enumerate the whole API surface to anyone unauthenticated.
    docs_url="/docs" if LMP_ENABLE_DOCS else None,
    redoc_url="/redoc" if LMP_ENABLE_DOCS else None,
    openapi_url="/openapi.json" if LMP_ENABLE_DOCS else None,
)


# Branded error pages (Reza 2026-12-16): browser-facing backend errors
# serve the same themed static page nginx uses; API clients keep JSON.
# No response ever names the server software, framework or OS.
_ERROR_PAGE_CODES = {400, 401, 403, 404, 405, 408, 410, 413, 414, 429,
                     500, 502, 503, 504}


def _branded_error(request: Request, status: int, detail=None):
    wants_html = "text/html" in request.headers.get("accept", "")
    if wants_html and not request.url.path.startswith("/api/"):
        import os
        code = status if status in _ERROR_PAGE_CODES else 500
        page = os.path.join(os.path.dirname(__file__), "..", "frontend",
                            "public", "errors", f"{code}.html")
        try:
            with open(page, encoding="utf-8") as fh:
                return HTMLResponse(fh.read(), status_code=status)
        except OSError:
            pass
    return JSONResponse({"detail": detail or "Error"}, status_code=status)


@app.exception_handler(StarletteHTTPException)
async def branded_http_exception(request: Request, exc):
    return _branded_error(request, exc.status_code, exc.detail)


@app.exception_handler(Exception)
async def branded_unhandled_exception(request: Request, exc):
    logger.exception("Unhandled error on %s", request.url.path)
    return _branded_error(request, 500, "Internal server error")


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    """Set security headers on every response; CSP only for /api/*."""
    response = await call_next(request)
    for name, value in SECURITY_HEADERS.items():
        response.headers[name] = value
    if request.url.path.startswith("/api/"):
        # A route may set a stricter CSP (SVG logos: sandbox) —
        # never weaken it back to the API default.
        if "content-security-policy" not in response.headers:
            response.headers["Content-Security-Policy"] = API_CSP
        # v3.0: the response charset follows the `system_encoding`
        # setting (read by the maintenance middleware into request.state;
        # utf-8 when unset). This never touches the database charset.
        encoding = getattr(request.state, "system_encoding", "utf-8") or "utf-8"
        content_type = response.headers.get("content-type", "")
        if content_type.startswith("application/json"):
            response.headers["content-type"] = f"application/json; charset={encoding}"
    return response


# Headers that must never identify the stack (fingerprinting, 2026-12-13):
# uvicorn advertises "Server: uvicorn" and any dependency could add an
# "X-Powered-By". No panel response may name a technology, version or OS.
_FINGERPRINT_HEADERS = ("server", "x-powered-by")


@app.middleware("http")
async def fingerprint_headers_middleware(request: Request, call_next):
    """Strip technology-identifying headers from every app response.

    NOTE: uvicorn adds its own `Server` header at the protocol layer,
    after the ASGI app returns, so this middleware alone cannot remove
    it — the systemd unit (installation/install.sh, render_systemd_unit)
    also runs uvicorn with --no-server-header. This middleware is the
    second layer: it strips any such header the app or a dependency sets.
    """
    response = await call_next(request)
    for name in _FINGERPRINT_HEADERS:
        if name in response.headers:
            del response.headers[name]
    return response


@app.middleware("http")
async def request_id_logging_middleware(request: Request, call_next):
    """Assign an X-Request-ID to every response and log one line per request."""
    request_id = uuid.uuid4().hex
    started = time.monotonic()
    response = await call_next(request)
    duration_ms = (time.monotonic() - started) * 1000
    response.headers["X-Request-ID"] = request_id
    request_logger.info(
        "%s %s %s %.1fms request_id=%s",
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
        request_id,
    )
    return response


# Paths that stay reachable while maintenance mode is on: the login flow
# itself (auth + captcha), the public maintenance status, and readiness.
_MAINTENANCE_EXEMPT = (
    "/api/auth",
    "/api/captcha",
    "/api/system/ready",
    "/api/system/maintenance",
)


def _is_admin_request(request: Request, db) -> bool:
    """True when the request carries a valid JWT for an admin user."""
    try:
        auth_header = request.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            return False
        payload = verify_access_token(auth_header[7:])
        # v3.0.6 (security, H1): a 2FA temp token (purpose="2fa") is NOT
        # an access token and must never count as admin here either —
        # otherwise a temp token bypasses maintenance mode.
        if payload.get("purpose") is not None:
            return False
        user_id = payload.get("sub")
        if user_id is None:
            return False
        user = db.query(User).filter(User.id == int(user_id)).first()
        # v3.0.6 (security, L12): the bypass used to check the role
        # STRING ("admin"), while every endpoint checks the permission
        # ("*") — a custom role holding "*" was locked out of its own
        # panel during maintenance. Same rule as everywhere else now.
        return (
            user is not None
            and user.is_active
            and user_has_permission(user, "*")
        )
    except Exception:  # noqa: BLE001 - any token problem means "not admin"
        return False


@app.middleware("http")
async def maintenance_middleware(request: Request, call_next):
    """Maintenance mode (v3.0, server-side): when the `maintenance_mode`
    setting is "on", every /api call except the exempt paths above is
    answered 503 with the admin's custom message — unless the caller is
    an admin (admin bypass: admins can still log in and use the panel).
    The frontend login page shows the maintenance screen from the
    public /api/system/maintenance status. Also stashes the
    `system_encoding` setting on request.state for the security-headers
    middleware (response charset)."""
    path = request.url.path
    if path.startswith("/api/"):
        db = SessionLocal()
        try:
            request.state.system_encoding = get_setting_default(
                db, "system_encoding", "utf-8"
            )
            if not path.startswith(_MAINTENANCE_EXEMPT):
                if get_setting_default(db, "maintenance_mode", "off") == "on":
                    if not _is_admin_request(request, db):
                        message = get_setting_default(db, "maintenance_message", "")
                        return JSONResponse(
                            status_code=503,
                            content={"detail": "maintenance", "message": message},
                        )
        finally:
            db.close()
    return await call_next(request)


@app.middleware("http")
async def strip_4byte_middleware(request: Request, call_next):
    """Auto-strip 4-byte characters (v3.0): when the `strip_4byte`
    setting is "on" (default), every JSON request body's string values
    are stripped of characters outside the Basic Multilingual Plane
    (emoji, etc.) before any handler sees them — server-side, so no
    client can sneak one past. Multipart bodies are left untouched."""
    if (
        request.method in ("POST", "PUT", "PATCH")
        and request.url.path.startswith("/api/")
        and "application/json" in request.headers.get("content-type", "")
    ):
        db = SessionLocal()
        try:
            enabled = get_setting_default(db, "strip_4byte", "on") == "on"
        finally:
            db.close()
        if enabled:
            raw = await request.body()
            if raw:
                try:
                    data = json.loads(raw)
                except ValueError:
                    data = None
                if data is not None:
                    cleaned = strip_4byte_deep(data)
                    if cleaned != data:
                        request._body = json.dumps(cleaned).encode("utf-8")
    return await call_next(request)


# Analytics crawler ingest (2026-12-16): the static HTML is served by
# nginx, but crawlers DO reach the backend for /sitemap.xml,
# /robots.txt and the public API — record those bot visits (path,
# status, referrer, verified flag) for the آمار و سئو page. Human
# pageviews arrive via the public beacon instead. Fail-open: any
# analytics error is swallowed, the response is never touched.
_ANALYTICS_CRAWLER_PATHS = ("/sitemap.xml", "/robots.txt")


@app.middleware("http")
async def analytics_crawler_middleware(request: Request, call_next):
    response = await call_next(request)
    try:
        path = request.url.path
        if request.method == "GET" and (
            path in _ANALYTICS_CRAWLER_PATHS
            or (
                path.startswith("/api/public/")
                and not path.startswith("/api/public/analytics")
            )
        ):
            from services import analytics as analytics_service

            user_agent = request.headers.get("user-agent", "")
            if analytics_service.detect_bot(user_agent):
                db = SessionLocal()
                try:
                    analytics_service.record_event(
                        db,
                        path=path,
                        status=response.status_code,
                        referrer=request.headers.get("referer"),
                        user_agent=user_agent,
                        ip=request.client.host if request.client else "",
                        source="middleware",
                        force=True,
                    )
                finally:
                    db.close()
    except Exception:  # noqa: BLE001 - analytics must never break a page
        logger.exception("analytics crawler ingest failed (ignored)")
    return response


# Anti-AI-scraping (Reza, 2026-12-16): known AI crawler UAs get 403
# at the app layer (nginx covers the static HTML — services/waf.py),
# blocked hits are logged to the crawler report, suspicious generic
# scrapers are rate-limited on public reads, honeypot-banned IPs are
# refused on public paths, and every response carries the TDM /
# noai rights-reservation headers. /robots.txt and the TDM file stay
# readable by AI bots so they can read the rules. Toggle:
# «مسدودسازی ربات‌های هوش مصنوعی» in the SEO panel, default ON.
# Registered after the analytics middleware so it runs FIRST
# (Starlette: last registered = outermost) and a blocked hit is
# logged once, here, not again by the analytics ingest.
@app.middleware("http")
async def ai_bot_block_middleware(request: Request, call_next):
    from services import ai_bots

    path = request.url.path
    ua = request.headers.get("user-agent", "")
    ip = request.client.host if request.client else ""
    ai_name = ai_bots.detect_ai_bot(ua)
    banned = ai_bots.honeypot_banned(ip) and not path.startswith(
        ("/admin", "/api/auth")) and not (
            request.method == "GET"
            and ai_bots.is_google_verification_request(ua, path))
    if (ai_name or banned) and path not in ai_bots.ALLOWED_PATHS:
        db = SessionLocal()
        try:
            enabled = ai_bots.block_enabled(db)
            if enabled:
                try:
                    from services import analytics as analytics_service
                    analytics_service.record_event(
                        db, path=path, status=403,
                        referrer=request.headers.get("referer"),
                        user_agent=ua, ip=ip,
                        source="ai-block" if ai_name else "honeypot",
                        force=True)
                except Exception:  # noqa: BLE001 - logging is fail-open
                    logger.exception("ai-block log failed (ignored)")
        finally:
            db.close()
        if enabled:
            response = JSONResponse(
                {"detail": "AI crawlers are not permitted on this site"},
                status_code=403)
            for key, value in ai_bots.RESERVATION_HEADERS.items():
                response.headers[key] = value
            return response
    if (
        request.method == "GET"
        and path.startswith("/api/public/")
        and ai_bots.is_suspicious_scraper(ua)
    ):
        from fastapi import HTTPException as _HTTPException
        from utils.rate_limit import _check, _key
        try:
            _check(_key(request, "scraper"), 30)
        except _HTTPException:
            return JSONResponse(
                {"detail": "Too many requests, please try again later"},
                status_code=429)
    response = await call_next(request)
    for key, value in ai_bots.RESERVATION_HEADERS.items():
        response.headers.setdefault(key, value)
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# All routes are mounted under /api to match the frontend and README.
app.include_router(auth.router, prefix="/api/auth", tags=["Auth"])
app.include_router(captcha.router, prefix="/api/captcha", tags=["Captcha"])
app.include_router(licenses.router, prefix="/api/licenses", tags=["Licenses"])
app.include_router(public.router, prefix="/api/public", tags=["Public"])
# Analytics + SEO (2026-12-16): admin reports under /api/analytics,
# the public GA config + pageview beacon under /api/public/analytics.
app.include_router(analytics.router, prefix="/api/analytics", tags=["Analytics"])
app.include_router(
    analytics.public_router, prefix="/api/public/analytics",
    tags=["Analytics Public"],
)
# Magazine (مجله, 2026-12-16): admin CRUD/moderation, public read +
# engagement, and the SEO files at the site root (nginx proxies
# /sitemap.xml and /robots.txt to the backend — see install.sh).
app.include_router(magazine.router, prefix="/api/magazine", tags=["Magazine"])
app.include_router(magazine.public_router, prefix="/api/public/magazine", tags=["Magazine Public"])
app.include_router(magazine.seo_router, tags=["SEO"])
# Legal pages editor (2026-12-17): admin draft/publish under
# /api/magazine/legal, published page under /api/public/magazine/legal.
app.include_router(legal.router, prefix="/api/magazine/legal", tags=["Legal"])
app.include_router(legal.public_router, prefix="/api/public/magazine/legal", tags=["Legal Public"])
# Landing section editors (2026-12-17): header/slider/trust/solutions/
# stage/quality/testimonials/FAQ/footer under مجله.
app.include_router(landing_content.router, prefix="/api/magazine/landing", tags=["Landing Content"])
app.include_router(landing_content.public_router, prefix="/api/public/magazine/landing", tags=["Landing Content Public"])
app.include_router(products.router, prefix="/api/products", tags=["Products"])
app.include_router(product_groups.router, prefix="/api/product-groups", tags=["Product Groups"])
app.include_router(blacklist.router, prefix="/api/blacklist", tags=["Blacklist"])
app.include_router(notifications.router, prefix="/api/notifications", tags=["Notifications"])
app.include_router(calendar_events.router, prefix="/api/calendar-events", tags=["Calendar Events"])
app.include_router(news.router, prefix="/api/news", tags=["News"])
app.include_router(webhooks.router, prefix="/api/webhooks", tags=["Webhooks"])
app.include_router(languages.router, prefix="/api/languages", tags=["Languages"])
app.include_router(users.router, prefix="/api/users", tags=["Users"])
app.include_router(customers.router, prefix="/api/customers", tags=["Customers"])
app.include_router(dashboard.router, prefix="/api/dashboard", tags=["Dashboard"])
app.include_router(roles.router, prefix="/api/roles", tags=["Roles"])
app.include_router(search.router, prefix="/api/search", tags=["Search"])
app.include_router(settings.router, prefix="/api/settings", tags=["Settings"])
app.include_router(sms.router, prefix="/api/sms", tags=["SMS"])
app.include_router(ippanel.router, prefix="/api/ippanel", tags=["IPPanel"])
app.include_router(jibit.router, prefix="/api/jibit", tags=["Jibit"])
app.include_router(system.router, prefix="/api/system", tags=["System"])
app.include_router(audit_logs.router, prefix="/api/audit-logs", tags=["Audit Logs"])
app.include_router(firewall.router, prefix="/api/firewall", tags=["Firewall"])
app.include_router(network.router, prefix="/api/network", tags=["Network"])
app.include_router(database_admin.router, prefix="/api/database", tags=["Database"])
app.include_router(terminal.router, prefix="/api/terminal", tags=["Terminal"])
app.include_router(monitor.router, prefix="/api/monitor", tags=["Monitor"])
app.include_router(waf.router, prefix="/api/waf", tags=["WAF"])
app.include_router(waf_challenge.router, prefix="/api/waf/challenge",
                   tags=["WAF Challenge"])
app.include_router(cron.router, prefix="/api/cron", tags=["Cron"])
app.include_router(ftp.router, prefix="/api/ftp", tags=["FTP"])
app.include_router(files.router, prefix="/api/files", tags=["Files"])
app.include_router(ssl.router, prefix="/api/ssl", tags=["SSL"])
app.include_router(tickets.router, prefix="/api/tickets", tags=["Tickets"])
app.include_router(
    tickets.departments_router, prefix="/api/departments", tags=["Departments"]
)
app.include_router(finance.orders_router, prefix="/api/orders", tags=["Orders"])
app.include_router(finance.invoices_router, prefix="/api/invoices", tags=["Invoices"])
app.include_router(finance.transactions_router, prefix="/api/transactions", tags=["Transactions"])
app.include_router(finance.reports_router, prefix="/api/financial-reports", tags=["Financial Reports"])
app.include_router(finance.services_router, prefix="/api/customer-services", tags=["Customer Services"])
app.include_router(finance.email_logs_router, prefix="/api/email-logs", tags=["Email Logs"])


@app.get("/", tags=["Health Check"])
def health_check():
    """Health check."""
    return {"message": "API is running successfully!"}
