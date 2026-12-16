"""WAF suspicious-IP challenge routes — prefix /api/waf/challenge.

Public by design (the challenged visitor has no account session):
* GET  /check          nginx auth_request verdict (secret-gated,
                       fail-open on any error)
* GET  /page           the challenge page (branded, fa/en, no
                       external assets)
* POST /stage1         checkbox + proof-of-work + signals verify
* GET  /stage2/{id}/{i}.png   image-grid tile
* POST /stage2         image-selection verify

Block rules run in nginx BEFORE the auth_request that calls /check,
so a blacklisted country/IP gets its block error and never reaches
the challenge (Reza's explicit priority, 2026-12-14).
"""
import hmac
import html
import json
import logging
import re
import secrets
from datetime import timedelta
from functools import lru_cache

from fastapi import APIRouter, Body, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from sqlalchemy.orm import Session

from database import get_db, utcnow
from models import WafListEntry
from services import waf as waf_service
from services import waf_challenge as challenge
from services.audit import log_audit
from services.settings import get_setting_default
from utils.rate_limit import (
    rate_limit_waf_challenge,
    rate_limit_waf_challenge_verify,
)

logger = logging.getLogger(__name__)
router = APIRouter()

_PAGE_CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src 'self' data:; "
    "font-src data:; connect-src 'self'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'self'"
)


@lru_cache(maxsize=1)
def _font_css() -> str:
    """Vazirmatn (OFL) subset, embedded so the challenge page is
    fully self-contained — no external font request. The subset
    fonts live base64-encoded in backend/assets/vazirmatn_fonts.py
    (see Vazirmatn-OFL.txt); if the import fails the page falls
    back to Tahoma/system."""
    try:
        from assets.vazirmatn_fonts import (
            VAZIRMATN_400_B64,
            VAZIRMATN_700_B64,
        )
    except ImportError:
        return ""
    parts = []
    for weight, encoded in ((400, VAZIRMATN_400_B64),
                            (700, VAZIRMATN_700_B64)):
        parts.append(
            "@font-face{font-family:'Vazirmatn';font-style:normal;"
            f"font-weight:{weight};font-display:swap;"
            f"src:url(data:font/woff2;base64,{encoded}) "
            "format('woff2');}")
    return "".join(parts)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else ""


def _challenge_settings(db: Session) -> tuple[dict, dict]:
    settings = waf_service.load_settings(db)
    return settings, settings.get("challenge") or {}


def _audit(db: Session, ip: str, action: str, details: dict) -> None:
    try:
        log_audit(db, f"waf-challenge:{ip}", action, "waf", None, details)
    except Exception:  # noqa: BLE001 - audit must not break challenge
        logger.exception("WAF challenge audit failed")


def _pass_response(db: Session, request: Request, ip: str, ua: str,
                   cfg: dict, next_url: str, stage: str) -> JSONResponse:
    value, max_age = challenge.make_cookie(
        ip, ua, int(cfg.get("cookie_hours", 24)))
    response = JSONResponse({"status": "passed", "next": next_url})
    proto = request.headers.get("x-forwarded-proto", "")
    response.set_cookie(
        challenge.COOKIE_NAME, value, max_age=max_age, path="/",
        httponly=True, samesite="lax",
        secure=(proto == "https" or request.url.scheme == "https"))
    challenge.record_event("passed", ip, stage)
    _audit(db, ip, "waf.challenge.passed", {"stage": stage})
    return response


# ---------------------------------------------------------------------------
# nginx auth_request verdict
# ---------------------------------------------------------------------------

@router.get("/check")
def challenge_check(request: Request, db: Session = Depends(get_db)):
    """204 = proceed, 401 = show challenge. Fail-open: any problem
    (including a wrong/absent secret) answers 204 and logs.

    nginx auth_request cannot take a variable URI, so every request
    in location / lands here; eligibility is decided here with an
    early 204 for anything that is not an HTML page navigation
    (static assets, non-GET, API/ACME paths). Block rules already
    ran in nginx before this subrequest."""
    try:
        secret = request.headers.get("x-lmp-challenge-secret", "")
        if not hmac.compare_digest(secret, challenge.check_secret()):
            logger.warning("WAF challenge check with bad secret from %s",
                           _client_ip(request))
            return Response(status_code=204)
        method = request.headers.get("x-original-method", "GET")
        accept = request.headers.get("accept", "")
        uri = request.headers.get("x-original-uri", "/")
        if method != "GET" or "text/html" not in accept:
            return Response(status_code=204)
        if uri.startswith(("/api/", "/.well-known/", "/__lmp")):
            return Response(status_code=204)
        settings, cfg = challenge.cached_settings(
            lambda: _challenge_settings(db))
        if not settings.get("enabled") or not cfg.get("enabled"):
            return Response(status_code=204)
        ip = request.headers.get("x-real-ip", "")
        ua = request.headers.get("user-agent", "")
        # Known search engines never see a captcha. Google's
        # branding-verification fetcher on public home/legal pages
        # passes only with reverse-DNS + forward confirmation.
        from services import ai_bots
        if ai_bots.is_known_search_engine(ua):
            return Response(status_code=204)
        if ai_bots.is_google_verification_request(ua, uri):
            from services import analytics as analytics_svc
            verified, _host = analytics_svc._reverse_dns_lookup(
                ip, "Googlebot")
            if verified:
                return Response(status_code=204)
        cookie = challenge.cookie_from_header(
            request.headers.get("cookie"))
        if challenge.verify_cookie(cookie, ip, ua):
            return Response(status_code=204)
        # Defense in depth (nginx map already excludes whitelists):
        if any(waf_service._ip_matches_entry(ip, entry)
               for entry in waf_service.active_list_entries(
                   db, "ip-whitelist")):
            return Response(status_code=204)
        suspicious, reasons = challenge.suspicion(ip, cfg)
        if not suspicious:
            return Response(status_code=204)
        challenge.record_event("challenged", ip, ",".join(reasons))
        return Response(status_code=401, headers={
            "X-LMP-Challenge-Reason": ",".join(reasons)})
    except Exception:  # noqa: BLE001 - fail-open by contract
        logger.exception("WAF challenge check failed; failing open")
        return Response(status_code=204)


# ---------------------------------------------------------------------------
# Challenge page
# ---------------------------------------------------------------------------

_STRINGS = {
    "fa": {
        "title": "بررسی امنیتی",
        "heading": "بررسی امنیتی",
        "body": "{domain} در حال بررسی امن بودن اتصال شماست. "
                "برای ادامه، تأیید کنید که ربات نیستید.",
        "checkbox": "من ربات نیستم",
        "checking": "در حال بررسی…",
        "success": "تأیید شد",
        "select_all": "همه عکس‌هایی که {label} دارند را انتخاب کنید",
        "verify": "تأیید",
        "attempts_left": "تلاش باقی‌مانده: {n}",
        "retry": "درست نبود؛ دوباره تلاش کنید.",
        "locked": "تلاش‌های شما تمام شد. دسترسی این آی‌پی موقتاً مسدود شد.",
        "error": "خطایی رخ داد؛ صفحه را دوباره بارگذاری کنید.",
        "footer": "این بررسی برای محافظت از سایت در برابر ربات‌ها انجام می‌شود.",
        "check_id": "شناسه بررسی",
    },
    "en": {
        "title": "Security check",
        "heading": "Security check",
        "body": "{domain} is checking that your connection is secure. "
                "Please confirm you are not a robot to continue.",
        "checkbox": "I am not a robot",
        "checking": "Checking…",
        "success": "Verified",
        "select_all": "Select all images with {label}",
        "verify": "Verify",
        "attempts_left": "Attempts left: {n}",
        "retry": "That was not correct; please try again.",
        "locked": "Too many attempts. This IP has been temporarily blocked.",
        "error": "Something went wrong; please reload the page.",
        "footer": "This check protects the site against bots.",
        "check_id": "Check ID",
    },
}


def _logo_html(db: Session) -> str:
    """Branding logo for light + dark schemes. Only data: or
    root-relative URLs — the page must make no external request
    (CSP img-src 'self' data: would block anything else anyway)."""
    def clean(key: str) -> str:
        value = (get_setting_default(db, key, "") or "").strip()
        if value.startswith("data:image/"):
            return value
        if value.startswith("/") and not value.startswith("//"):
            return value
        return ""

    light = clean("logo_url_light") or clean("logo_url") \
        or clean("logo_url_dark")
    dark = clean("logo_url_dark") or clean("logo_url") \
        or clean("logo_url_light")
    if not light:
        return ""
    if light == dark:
        return (f'<img class="logo" '
                f'src="{html.escape(light, quote=True)}" alt="">')
    return (
        f'<img class="logo logo-light" '
        f'src="{html.escape(light, quote=True)}" alt="">'
        f'<img class="logo logo-dark" '
        f'src="{html.escape(dark, quote=True)}" alt="">')


def _page_lang(request: Request) -> str:
    accept = (request.headers.get("accept-language") or "").lower()
    if "fa" in accept:
        return "fa"
    if accept.startswith("en"):
        return "en"
    return "fa"


@router.get("/page", dependencies=[Depends(rate_limit_waf_challenge)])
def challenge_page(request: Request, db: Session = Depends(get_db)):
    settings, cfg = _challenge_settings(db)
    ip = _client_ip(request)
    ua = request.headers.get("user-agent", "")
    next_url = challenge.validate_next(
        request.query_params.get("next")
        or request.headers.get("x-original-uri"))
    # Never trap a visitor who does not (or no longer) need this.
    if not settings.get("enabled") or not cfg.get("enabled"):
        return RedirectResponse(next_url, status_code=302)
    cookie = challenge.cookie_from_header(request.headers.get("cookie"))
    if challenge.verify_cookie(cookie, ip, ua):
        return RedirectResponse(next_url, status_code=302)
    suspicious, _reasons = challenge.suspicion(ip, cfg)
    if not suspicious:
        return RedirectResponse(next_url, status_code=302)

    lang = _page_lang(request)
    strings = _STRINGS[lang]
    site_name = (
        get_setting_default(
            db, "site_name_fa" if lang == "fa" else "site_name_en", "")
        or get_setting_default(db, "site_name", "License Manager Pro"))
    logo_html = _logo_html(db)
    host = (request.headers.get("host") or "").split(":")[0].strip()
    domain = host if re.fullmatch(r"[A-Za-z0-9.\-]{1,253}", host) \
        else site_name
    stage1 = challenge.issue_stage1_token(
        ip, ua, int(cfg.get("pow_difficulty", 17)))
    config = {
        "token": stage1["token"], "nonce": stage1["nonce"],
        "difficulty": stage1["difficulty"], "next": next_url,
        "lang": lang, "strings": strings,
    }
    direction = "rtl" if lang == "fa" else "ltr"
    page = _PAGE_TEMPLATE.format(
        lang=lang, dir=direction,
        font_css=_font_css(),
        title=html.escape(strings["title"]),
        site_name=html.escape(site_name),
        domain=html.escape(domain),
        logo_html=logo_html,
        heading=html.escape(strings["heading"]),
        body=html.escape(strings["body"].replace("{domain}", domain)),
        checkbox=html.escape(strings["checkbox"]),
        footer=html.escape(strings["footer"]),
        check_id=html.escape(strings["check_id"]),
        ray_id=secrets.token_hex(8),
        config_json=json.dumps(config).replace("</", "<\\/"),
    )
    return HTMLResponse(page, headers={
        "Content-Security-Policy": _PAGE_CSP,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    })


# ---------------------------------------------------------------------------
# Stage 1 / stage 2 verification
# ---------------------------------------------------------------------------

@router.post("/stage1",
             dependencies=[Depends(rate_limit_waf_challenge_verify)])
def stage1_verify(request: Request, body: dict = Body(...),
                  db: Session = Depends(get_db)):
    _settings, cfg = _challenge_settings(db)
    ip, ua = _client_ip(request), request.headers.get("user-agent", "")
    next_url = challenge.validate_next(body.get("next"))
    verdict, detail = challenge.verify_stage1(
        body.get("token", ""), body.get("counter"),
        body.get("signals") or {}, ip, ua)
    if verdict == "passed":
        return _pass_response(db, request, ip, ua, cfg, next_url, "stage1")
    if verdict == "stage2":
        challenge.record_event("escalated", ip, detail)
        grid = challenge.issue_stage2(
            ip, ua, int(cfg.get("stage2_attempts", 3)))
        return JSONResponse({"status": "stage2", **grid})
    challenge.record_event("failed", ip, f"stage1:{detail}")
    return JSONResponse({"status": "rejected", "detail": detail},
                        status_code=400)


@router.get("/stage2/{token_id}/{index}.png",
            dependencies=[Depends(rate_limit_waf_challenge)])
def stage2_tile(token_id: str, index: int):
    png = challenge.stage2_tile(token_id, index)
    if png is None:
        return Response(status_code=404)
    return Response(png, media_type="image/png", headers={
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


@router.post("/stage2",
             dependencies=[Depends(rate_limit_waf_challenge_verify)])
def stage2_verify(request: Request, body: dict = Body(...),
                  db: Session = Depends(get_db)):
    _settings, cfg = _challenge_settings(db)
    ip, ua = _client_ip(request), request.headers.get("user-agent", "")
    next_url = challenge.validate_next(body.get("next"))
    verdict, attempts_left = challenge.verify_stage2(
        body.get("token", ""), body.get("selected"), ip, ua)
    if verdict == "passed":
        return _pass_response(db, request, ip, ua, cfg, next_url, "stage2")
    if verdict == "retry":
        challenge.record_event("failed", ip, "stage2:wrong")
        grid = challenge.issue_stage2(ip, ua, attempts_left)
        return JSONResponse({"status": "retry", **grid})
    if verdict == "locked":
        challenge.record_event("failed", ip, "stage2:locked")
        challenge.record_event("locked", ip, "stage2")
        _audit(db, ip, "waf.challenge.locked", {})
        _temp_ban(db, ip)
        return JSONResponse({"status": "locked"}, status_code=403)
    challenge.record_event("failed", ip, "stage2:rejected")
    return JSONResponse({"status": "rejected"}, status_code=400)


def _temp_ban(db: Session, ip: str) -> None:
    """Feed the existing request-defence mechanism: a 1-hour temp
    blacklist entry + config apply. Never bans loopback/whitelisted."""
    try:
        if ip in ("127.0.0.1", "::1", ""):
            return
        if any(waf_service._ip_matches_entry(ip, entry)
               for entry in waf_service.active_list_entries(
                   db, "ip-whitelist")):
            return
        if any(waf_service._ip_matches_entry(ip, entry)
               for entry in waf_service.active_list_entries(
                   db, "ip-blacklist")):
            return
        normalized, _ = waf_service.validate_ip_entry(ip, None)
        db.add(WafListEntry(
            kind="ip-blacklist", value=normalized,
            remarks="auto: challenge failed",
            expires_at=utcnow() + timedelta(hours=1)))
        db.commit()
        waf_service.apply_config(db)
    except Exception:  # noqa: BLE001 - ban is best-effort
        logger.exception("WAF challenge temp-ban failed for %s", ip)
        db.rollback()


_PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="{lang}" dir="{dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>{title} — {site_name}</title>
<style>
{font_css}
  * {{ box-sizing: border-box; }}
  :root {{
    --bg: #f7f7f8; --card: #ffffff; --text: #1a1a1a;
    --muted: #5f6368; --border: #e3e3e6; --widget: #fafafa;
    --widget-border: #d9d9de; --box-border: #8a8a93;
    --accent: #f6821f; --accent-hover: #e06f10;
    --ok: #1a9e54; --err: #c5221f; --ring: #1a73e8;
    --shadow: 0 1px 2px rgba(0,0,0,.05), 0 8px 32px rgba(0,0,0,.07);
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --bg: #111113; --card: #1c1c1f; --text: #f2f2f3;
      --muted: #a7a7ad; --border: #2e2e33; --widget: #232327;
      --widget-border: #3a3a41; --box-border: #7c7c86;
      --err: #f28b82; --shadow: 0 8px 32px rgba(0,0,0,.45);
    }}
  }}
  body {{
    margin: 0; min-height: 100vh; display: flex; flex-direction: column;
    align-items: center; justify-content: center; padding: 24px 16px;
    font-family: Vazirmatn, Tahoma, "Segoe UI", system-ui, sans-serif;
    background: var(--bg); color: var(--text);
    -webkit-font-smoothing: antialiased;
  }}
  .wrap {{ width: 100%; max-width: 520px; }}
  .brand {{
    display: flex; align-items: center; gap: 12px; margin-bottom: 28px;
  }}
  .logo {{ width: 52px; height: 52px; object-fit: contain; }}
  .logo-dark {{ display: none; }}
  @media (prefers-color-scheme: dark) {{
    .logo-light {{ display: none; }}
    .logo-dark {{ display: block; }}
  }}
  .site {{ font-size: 20px; font-weight: 700; line-height: 1.4; }}
  .domain {{ font-size: 14px; color: var(--muted); direction: ltr;
    text-align: start; unicode-bidi: embed; }}
  .card {{
    background: var(--card); border: 1px solid var(--border);
    border-radius: 12px; box-shadow: var(--shadow);
    padding: 32px 32px 26px;
  }}
  h1 {{ font-size: 26px; font-weight: 700; margin: 0 0 10px; }}
  p.lead {{ margin: 0 0 24px; color: var(--muted);
    line-height: 2; font-size: 15.5px; }}
  .widget {{
    display: flex; align-items: center; gap: 14px; cursor: pointer;
    background: var(--widget); border: 1px solid var(--widget-border);
    border-radius: 8px; padding: 18px 18px; user-select: none;
    transition: border-color .15s, box-shadow .15s;
  }}
  .widget:hover {{ border-color: var(--box-border); }}
  .widget:focus-visible {{ outline: 2px solid var(--ring);
    outline-offset: 2px; }}
  .widget.done {{ cursor: default; }}
  .box {{
    width: 28px; height: 28px; flex: 0 0 28px; border-radius: 4px;
    border: 2px solid var(--box-border); background: var(--card);
    display: flex; align-items: center; justify-content: center;
    transition: border-color .15s, background .15s;
  }}
  .widget:hover .box {{ border-color: var(--accent); }}
  .box svg {{ width: 20px; height: 20px; display: block; }}
  .box .tick {{ stroke: var(--ok); stroke-width: 3.2; fill: none;
    stroke-linecap: round; stroke-linejoin: round;
    stroke-dasharray: 24; stroke-dashoffset: 24;
    animation: draw .45s ease forwards; }}
  @keyframes draw {{ to {{ stroke-dashoffset: 0; }} }}
  .spinner {{
    width: 20px; height: 20px; border-radius: 50%;
    border: 3px solid var(--border); border-top-color: var(--accent);
    animation: spin .7s linear infinite;
  }}
  @keyframes spin {{ to {{ transform: rotate(360deg); }} }}
  .check-label {{ font-size: 16.5px; }}
  .widget-brand {{ margin-inline-start: auto; text-align: center;
    color: var(--muted); font-size: 11px; line-height: 1.5;
    flex: 0 0 auto; }}
  .widget-brand svg {{ width: 26px; height: 26px; display: block;
    margin: 0 auto 2px; }}
  .msg {{ min-height: 26px; margin-top: 14px; font-size: 14.5px;
    line-height: 1.9; }}
  .msg.error {{ color: var(--err); }}
  .grid {{
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;
    margin: 4px 0 16px;
  }}
  .tile {{
    position: relative; padding: 0; border: 0; border-radius: 8px;
    overflow: hidden; cursor: pointer; background: var(--widget);
    line-height: 0; outline: 3px solid transparent;
    outline-offset: -3px; transition: outline-color .12s;
  }}
  .tile img {{ width: 100%; height: auto; display: block;
    transition: transform .15s, opacity .15s; }}
  .tile:hover img {{ opacity: .88; }}
  .tile.selected {{ outline-color: var(--ring); }}
  .tile.selected img {{ transform: scale(.92); border-radius: 6px; }}
  .tile .badge {{
    position: absolute; top: 6px; inset-inline-start: 6px;
    width: 24px; height: 24px; border-radius: 50%;
    background: var(--ring); color: #fff; display: none;
    align-items: center; justify-content: center;
    font-size: 14px; line-height: 1; font-weight: 700;
  }}
  .tile.selected .badge {{ display: flex; }}
  .verify {{
    width: 100%; padding: 13px; border: 0; border-radius: 8px;
    background: var(--accent); color: #fff; font-size: 16px;
    font-weight: 700; font-family: inherit; cursor: pointer;
    transition: background .15s, opacity .15s;
  }}
  .verify:hover:not(:disabled) {{ background: var(--accent-hover); }}
  .verify:disabled {{ opacity: .45; cursor: default; }}
  .attempts {{ margin-top: 10px; font-size: 13.5px;
    color: var(--muted); text-align: center; }}
  .shake {{ animation: shake .4s ease; }}
  @keyframes shake {{
    0%, 100% {{ transform: translateX(0); }}
    25% {{ transform: translateX(-7px); }}
    50% {{ transform: translateX(7px); }}
    75% {{ transform: translateX(-4px); }}
  }}
  .footer {{ margin-top: 26px; text-align: center; font-size: 12.5px;
    color: var(--muted); line-height: 2; }}
  .footer .ray {{ direction: ltr; unicode-bidi: embed;
    font-variant-numeric: tabular-nums; }}
  .hidden {{ display: none !important; }}
  @media (max-width: 480px) {{
    .card {{ padding: 24px 18px 20px; }}
    h1 {{ font-size: 22px; }}
    .brand {{ margin-bottom: 20px; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <div class="brand">
    {logo_html}
    <div>
      <div class="site">{site_name}</div>
      <div class="domain">{domain}</div>
    </div>
  </div>

  <main class="card">
    <h1>{heading}</h1>
    <p class="lead" id="body-text">{body}</p>

    <div id="stage1">
      <div class="widget" id="check" role="checkbox"
           aria-checked="false" tabindex="0">
        <span class="box" id="box"></span>
        <span class="check-label" id="check-label">{checkbox}</span>
        <span class="widget-brand" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M12 2.5 4.5 5v6c0 4.9 3.2 8.4 7.5 10.5C16.3 19.4 19.5 15.9 19.5 11V5L12 2.5Z"
                  fill="#f6821f" opacity=".92"/>
            <path d="m8.8 11.8 2.2 2.2 4.2-4.4" stroke="#fff"
                  stroke-width="2" stroke-linecap="round"
                  stroke-linejoin="round"/>
          </svg>
          {site_name}
        </span>
      </div>
    </div>

    <div id="stage2" class="hidden">
      <div class="grid" id="grid"></div>
      <button class="verify" id="verify" type="button"></button>
      <div class="attempts" id="attempts"></div>
    </div>

    <div class="msg" id="msg" role="status"></div>
  </main>

  <div class="footer">
    {footer}<br>
    <span class="ray">{check_id}: {ray_id} &middot; {domain}</span>
  </div>
</div>
<script>
(function () {{
  var CFG = {config_json};
  var S = CFG.strings;
  var startedAt = Date.now();
  var pointerEvents = 0;
  var busy = false;
  var stage2 = null;
  var selected = {{}};

  ["pointermove", "pointerdown", "touchstart", "keydown"].forEach(function (name) {{
    window.addEventListener(name, function () {{ pointerEvents++; }}, {{passive: true}});
  }});

  var box = document.getElementById("box");
  var label = document.getElementById("check-label");
  var msg = document.getElementById("msg");
  var check = document.getElementById("check");

  function setMsg(text, isError) {{
    msg.textContent = text || "";
    msg.className = "msg" + (isError ? " error" : "");
  }}

  function leadingZeroBits(bytes) {{
    var bits = 0;
    for (var i = 0; i < bytes.length; i++) {{
      var b = bytes[i];
      if (b === 0) {{ bits += 8; continue; }}
      var mask = 128;
      while (mask && !(b & mask)) {{ bits++; mask >>= 1; }}
      break;
    }}
    return bits;
  }}

  function solvePow() {{
    var encoder = new TextEncoder();
    var counter = 0;
    function step() {{
      var batch = [];
      for (var i = 0; i < 256; i++) {{
        batch.push(crypto.subtle.digest(
          "SHA-256", encoder.encode(CFG.nonce + ":" + (counter + i))));
      }}
      return Promise.all(batch).then(function (digests) {{
        for (var i = 0; i < digests.length; i++) {{
          if (leadingZeroBits(new Uint8Array(digests[i])) >= CFG.difficulty) {{
            return counter + i;
          }}
        }}
        counter += digests.length;
        return step();
      }});
    }}
    return step();
  }}

  function signals() {{
    return {{
      webdriver: !!navigator.webdriver,
      languages: (navigator.languages || []).length,
      screen: {{w: screen.width || 0, h: screen.height || 0}},
      pointer_events: pointerEvents,
      elapsed_ms: Date.now() - startedAt,
      hardware_concurrency: navigator.hardwareConcurrency || 0,
      timezone: (Intl.DateTimeFormat().resolvedOptions().timeZone || "")
    }};
  }}

  function postJson(url, payload) {{
    return fetch(url, {{
      method: "POST",
      headers: {{"Content-Type": "application/json"}},
      body: JSON.stringify(payload),
      credentials: "same-origin"
    }}).then(function (res) {{
      return res.json().then(function (data) {{
        return {{ok: res.ok, data: data}};
      }});
    }});
  }}

  function passed(next) {{
    box.innerHTML =
      '<svg viewBox="0 0 24 24"><path class="tick" d="m4.5 12.5 5 5 10-11"/></svg>';
    label.textContent = S.success;
    document.getElementById("body-text").classList.add("hidden");
    check.classList.add("done");
    check.setAttribute("aria-checked", "true");
    setMsg("");
    setTimeout(function () {{ window.location.replace(next || CFG.next); }}, 650);
  }}

  function resetCheck() {{
    busy = false;
    box.innerHTML = "";
    label.textContent = S.checkbox;
    check.setAttribute("aria-checked", "false");
  }}

  function showStage2(data) {{
    stage2 = data;
    selected = {{}};
    document.getElementById("stage1").classList.add("hidden");
    document.getElementById("stage2").classList.remove("hidden");
    var labelText = (data.labels && (data.labels[CFG.lang] || data.labels.en)) || data.target;
    document.getElementById("body-text").textContent =
      S.select_all.replace("{{label}}", labelText);
    var verify = document.getElementById("verify");
    verify.textContent = S.verify;
    verify.disabled = true;
    document.getElementById("attempts").textContent =
      S.attempts_left.replace("{{n}}",
        Number(data.attempts_left || 0).toLocaleString(
          CFG.lang === "fa" ? "fa-IR" : "en-US"));
    var grid = document.getElementById("grid");
    grid.innerHTML = "";
    data.tiles.forEach(function (url, index) {{
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tile";
      btn.setAttribute("aria-pressed", "false");
      var img = document.createElement("img");
      img.src = url;
      img.alt = "";
      var badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "✓";
      btn.appendChild(img);
      btn.appendChild(badge);
      btn.addEventListener("click", function () {{
        if (selected[index]) {{
          delete selected[index];
          btn.classList.remove("selected");
          btn.setAttribute("aria-pressed", "false");
        }} else {{
          selected[index] = true;
          btn.classList.add("selected");
          btn.setAttribute("aria-pressed", "true");
        }}
        verify.disabled = Object.keys(selected).length === 0;
      }});
      grid.appendChild(btn);
    }});
  }}

  function onCheck() {{
    if (busy) return;
    busy = true;
    box.innerHTML = '<span class="spinner"></span>';
    label.textContent = S.checking;
    check.setAttribute("aria-checked", "true");
    solvePow().then(function (counter) {{
      return postJson("/api/waf/challenge/stage1", {{
        token: CFG.token, counter: counter,
        signals: signals(), next: CFG.next
      }});
    }}).then(function (res) {{
      if (res.data.status === "passed") {{
        passed(res.data.next);
      }} else if (res.data.status === "stage2") {{
        setMsg("");
        showStage2(res.data);
      }} else {{
        setMsg(S.error, true);
        resetCheck();
      }}
    }}).catch(function () {{
      setMsg(S.error, true);
      resetCheck();
    }});
  }}

  check.addEventListener("click", onCheck);
  check.addEventListener("keydown", function (e) {{
    if (e.key === " " || e.key === "Enter") {{ e.preventDefault(); onCheck(); }}
  }});

  document.getElementById("verify").addEventListener("click", function () {{
    if (!stage2) return;
    var verify = document.getElementById("verify");
    verify.disabled = true;
    setMsg(S.checking, false);
    postJson("/api/waf/challenge/stage2", {{
      token: stage2.token,
      selected: Object.keys(selected).map(Number),
      next: CFG.next
    }}).then(function (res) {{
      if (res.data.status === "passed") {{
        document.getElementById("stage2").classList.add("hidden");
        document.getElementById("stage1").classList.remove("hidden");
        passed(res.data.next);
      }} else if (res.data.status === "retry") {{
        setMsg(S.retry, true);
        showStage2(res.data);
        var grid = document.getElementById("grid");
        grid.classList.remove("shake");
        void grid.offsetWidth;
        grid.classList.add("shake");
      }} else if (res.data.status === "locked") {{
        document.getElementById("stage2").classList.add("hidden");
        setMsg(S.locked, true);
      }} else {{
        setMsg(S.error, true);
        verify.disabled = false;
      }}
    }}).catch(function () {{
      setMsg(S.error, true);
      verify.disabled = false;
    }});
  }});
}})();
</script>
</body>
</html>
"""
