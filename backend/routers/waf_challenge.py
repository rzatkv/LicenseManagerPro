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
from datetime import timedelta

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
    "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; "
    "form-action 'self'"
)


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
        "heading": "یک لحظه صبر کنید…",
        "body": "برای ادامه، لطفاً تأیید کنید که ربات نیستید.",
        "checkbox": "من ربات نیستم",
        "checking": "در حال بررسی…",
        "success": "تأیید شد",
        "stage2_hint": "برای اطمینان بیشتر، یک بررسی تصویری هم لازم است.",
        "select_all": "همه عکس‌هایی که {label} دارند را انتخاب کنید",
        "verify": "تأیید",
        "retry": "درست نبود؛ دوباره تلاش کنید.",
        "locked": "تلاش‌های شما تمام شد. دسترسی این آی‌پی موقتاً مسدود شد.",
        "error": "خطایی رخ داد؛ صفحه را دوباره بارگذاری کنید.",
        "footer": "این بررسی برای محافظت از سایت در برابر ربات‌ها انجام می‌شود.",
    },
    "en": {
        "title": "Security check",
        "heading": "Just a moment…",
        "body": "Please confirm you are not a robot to continue.",
        "checkbox": "I am not a robot",
        "checking": "Checking…",
        "success": "Verified",
        "stage2_hint": "One more visual check is needed to be sure.",
        "select_all": "Select all images with {label}",
        "verify": "Verify",
        "retry": "That was not correct; please try again.",
        "locked": "Too many attempts. This IP has been temporarily blocked.",
        "error": "Something went wrong; please reload the page.",
        "footer": "This check protects the site against bots.",
    },
}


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
    logo = ""
    for key in ("logo_url_light", "logo_url", "logo_url_dark"):
        logo = (get_setting_default(db, key, "") or "").strip()
        if logo and logo != "./logo.svg":
            break
        logo = ""
    stage1 = challenge.issue_stage1_token(
        ip, ua, int(cfg.get("pow_difficulty", 17)))
    config = {
        "token": stage1["token"], "nonce": stage1["nonce"],
        "difficulty": stage1["difficulty"], "next": next_url,
        "lang": lang, "strings": strings,
    }
    logo_html = (
        f'<img class="logo" src="{html.escape(logo, quote=True)}" alt="">'
        if logo else "")
    direction = "rtl" if lang == "fa" else "ltr"
    page = _PAGE_TEMPLATE.format(
        lang=lang, dir=direction,
        title=html.escape(strings["title"]),
        site_name=html.escape(site_name),
        logo_html=logo_html,
        heading=html.escape(strings["heading"]),
        body=html.escape(strings["body"]),
        checkbox=html.escape(strings["checkbox"]),
        footer=html.escape(strings["footer"]),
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
<title>{title} — {site_name}</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; min-height: 100vh; display: flex; align-items: center;
    justify-content: center; padding: 20px;
    font-family: Vazirmatn, Tahoma, "Segoe UI", system-ui, sans-serif;
    background: linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #312e81 100%);
    color: #f1f5f9;
  }}
  .card {{
    width: 100%; max-width: 420px; padding: 32px 28px; text-align: center;
    background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.18);
    border-radius: 20px; backdrop-filter: blur(14px);
    box-shadow: 0 24px 60px rgba(0,0,0,.45);
  }}
  .logo {{ width: 72px; height: 72px; object-fit: contain; margin-bottom: 8px; }}
  .site {{ font-size: 15px; opacity: .85; margin-bottom: 18px; }}
  h1 {{ font-size: 24px; margin: 0 0 8px; }}
  p {{ margin: 0 0 22px; opacity: .9; line-height: 1.9; font-size: 15px; }}
  .check {{
    display: flex; align-items: center; gap: 14px; cursor: pointer;
    background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.25);
    border-radius: 14px; padding: 16px 18px; font-size: 17px;
    user-select: none; transition: background .2s;
  }}
  .check:hover {{ background: rgba(255,255,255,.16); }}
  .box {{
    width: 30px; height: 30px; flex: 0 0 30px; border-radius: 8px;
    border: 2px solid rgba(255,255,255,.6); display: flex;
    align-items: center; justify-content: center; font-size: 20px;
    color: #4ade80; background: rgba(0,0,0,.2);
  }}
  .spinner {{
    width: 22px; height: 22px; border-radius: 50%;
    border: 3px solid rgba(255,255,255,.25); border-top-color: #fff;
    animation: spin .8s linear infinite;
  }}
  @keyframes spin {{ to {{ transform: rotate(360deg); }} }}
  .msg {{ min-height: 24px; margin-top: 16px; font-size: 14px; }}
  .msg.error {{ color: #fca5a5; }}
  .grid {{
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
    margin: 6px 0 16px;
  }}
  .tile {{
    padding: 0; border: 3px solid transparent; border-radius: 12px;
    overflow: hidden; cursor: pointer; background: none; line-height: 0;
  }}
  .tile img {{ width: 100%; height: auto; display: block; }}
  .tile.selected {{ border-color: #38bdf8; }}
  .tile.selected img {{ opacity: .75; }}
  .verify {{
    width: 100%; padding: 14px; border: 0; border-radius: 14px;
    background: linear-gradient(135deg, #0ea5e9, #6366f1); color: #fff;
    font-size: 16px; font-family: inherit; cursor: pointer;
  }}
  .verify:disabled {{ opacity: .5; cursor: default; }}
  .footer {{ margin-top: 22px; font-size: 12px; opacity: .65; line-height: 1.8; }}
  .hidden {{ display: none; }}
</style>
</head>
<body>
<main class="card">
  {logo_html}
  <div class="site">{site_name}</div>
  <h1>{heading}</h1>
  <p id="body-text">{body}</p>

  <div id="stage1">
    <div class="check" id="check" role="checkbox" aria-checked="false" tabindex="0">
      <span class="box" id="box"></span>
      <span id="check-label">{checkbox}</span>
    </div>
  </div>

  <div id="stage2" class="hidden">
    <div class="grid" id="grid"></div>
    <button class="verify" id="verify" type="button"></button>
  </div>

  <div class="msg" id="msg" role="status"></div>
  <div class="footer">{footer}</div>
</main>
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
    box.innerHTML = "&#10003;";
    label.textContent = S.success;
    setMsg("");
    setTimeout(function () {{ window.location.replace(next || CFG.next); }}, 450);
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
    verify.disabled = false;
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
      btn.appendChild(img);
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
      }});
      grid.appendChild(btn);
    }});
  }}

  function onCheck() {{
    if (busy) return;
    busy = true;
    box.innerHTML = '<span class="spinner"></span>';
    label.textContent = S.checking;
    solvePow().then(function (counter) {{
      return postJson("/api/waf/challenge/stage1", {{
        token: CFG.token, counter: counter,
        signals: signals(), next: CFG.next
      }});
    }}).then(function (res) {{
      if (res.data.status === "passed") {{
        passed(res.data.next);
      }} else if (res.data.status === "stage2") {{
        setMsg(S.stage2_hint, false);
        showStage2(res.data);
      }} else {{
        setMsg(S.error, true);
        busy = false;
        box.innerHTML = "";
        label.textContent = S.checkbox;
      }}
    }}).catch(function () {{
      setMsg(S.error, true);
      busy = false;
      box.innerHTML = "";
      label.textContent = S.checkbox;
    }});
  }}

  var check = document.getElementById("check");
  check.addEventListener("click", onCheck);
  check.addEventListener("keydown", function (e) {{
    if (e.key === " " || e.key === "Enter") {{ e.preventDefault(); onCheck(); }}
  }});

  document.getElementById("verify").addEventListener("click", function () {{
    if (!stage2 || busy && false) return;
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
