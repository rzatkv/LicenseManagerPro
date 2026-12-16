"""WAF suspicious-IP challenge tests: threat-feed parsing/lookup,
cookie sign/verify/tamper/expiry, proof-of-work, stage1 signals,
stage2 token/attempts, settings validation, nginx config order
(block rules before challenge), and the HTTP endpoints."""
import hashlib
import json
import time
from datetime import UTC, datetime, timedelta

import pytest

from database import SessionLocal
from models import WafListEntry
from services import threat_feeds, waf_challenge
from services import waf as waf_service
from services.waf import WafValidationError


@pytest.fixture(autouse=True)
def waf_env(tmp_path, monkeypatch):
    directory = tmp_path / "waf"
    monkeypatch.setenv("LMP_WAF_DIR", str(directory))
    calls = []

    def fake_runner(argv, timeout=10, sudo=False):
        calls.append((list(argv), sudo))
        return object()

    monkeypatch.setattr(waf_service, "run_command", fake_runner)
    waf_challenge._used_nonces.clear()
    waf_challenge._stage2_store.clear()
    waf_challenge._behavior_cache.update(key=None, at=0.0, counters={})
    waf_challenge.invalidate_settings_cache()
    return {"dir": directory, "calls": calls}


def _write_feed(waf_env, name, text):
    path = threat_feeds.feed_path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def _enable_challenge(db, **overrides):
    settings = waf_service.load_settings(db)
    challenge = {**settings["challenge"], "enabled": True, **overrides}
    merged = waf_service.validate_settings_partial(
        {"challenge": challenge}, settings)
    waf_service.save_settings(db, merged)
    return merged["challenge"]


def _solve_pow(nonce, difficulty):
    counter = 0
    while True:
        digest = hashlib.sha256(f"{nonce}:{counter}".encode()).digest()
        if waf_challenge._leading_zero_bits(digest) >= difficulty:
            return counter
        counter += 1


GOOD_SIGNALS = {
    "webdriver": False, "languages": 2,
    "screen": {"w": 1920, "h": 1080},
    "pointer_events": 12, "elapsed_ms": 2500,
}


# ---------------------------------------------------------------------------
# Threat feeds
# ---------------------------------------------------------------------------

def test_feed_parsing_formats_and_bogon_exclusion(waf_env):
    _write_feed(waf_env, "firehol",
                "# comment\n45.155.204.0/24\n10.0.0.0/8\n192.168.0.0/16\n"
                "127.0.0.0/8\nnot-an-ip\n")
    _write_feed(waf_env, "spamhaus",
                "; Spamhaus DROP\n1.10.16.0/20 ; SBL256894\n"
                "2001:678:254::/48 ; SBL697648\n")
    _write_feed(waf_env, "tor", "171.25.193.25\n80.67.167.81\n")
    _write_feed(waf_env, "ipsum",
                "# IPsum\n64.62.197.62\t10\n167.94.146.48\t2\n")
    assert threat_feeds.lookup("45.155.204.9") == "firehol"
    assert threat_feeds.lookup("1.10.20.1") == "spamhaus"
    assert threat_feeds.lookup("2001:678:254::1") == "spamhaus"
    assert threat_feeds.lookup("171.25.193.25") == "tor"
    assert threat_feeds.lookup("64.62.197.62") == "ipsum"
    # Below the IPsum list-count threshold: not flagged.
    assert threat_feeds.lookup("167.94.146.48") is None
    # Bogons/private/loopback never match, even when listed.
    assert threat_feeds.lookup("10.1.2.3") is None
    assert threat_feeds.lookup("192.168.1.5") is None
    assert threat_feeds.lookup("127.0.0.1") is None
    assert threat_feeds.lookup("8.8.8.8") is None
    # Source toggles gate the lookup.
    assert threat_feeds.lookup(
        "171.25.193.25", {"tor": False, "threat_feeds": True}) is None
    assert threat_feeds.lookup(
        "45.155.204.9", {"tor": True, "threat_feeds": False}) is None


def test_feed_status_and_refresh_validation(waf_env):
    status = {row["name"]: row for row in threat_feeds.feed_status()}
    assert status["firehol"]["available"] is False
    assert status["firehol"]["entries"] == 0

    def fake_download(url):
        if "torbulkexitlist" in url:
            return "\n".join(f"45.155.{i}.1" for i in range(150))
        raise AssertionError(url)

    assert threat_feeds.refresh_feed("tor", downloader=fake_download)
    assert threat_feeds.lookup("45.155.3.1") == "tor"
    # A garbage download is rejected and the old file stays.
    assert not threat_feeds.refresh_feed(
        "tor", downloader=lambda url: "<html>error</html>")
    assert threat_feeds.lookup("45.155.3.1") == "tor"
    # Fresh files are not re-downloaded by refresh_stale.
    results = threat_feeds.refresh_stale(
        downloader=lambda url: (_ for _ in ()).throw(
            AssertionError("must not download fresh tor feed"))
        if "torbulkexitlist" in url else "x")
    assert "tor" not in results


# ---------------------------------------------------------------------------
# Cookie + PoW + stages
# ---------------------------------------------------------------------------

def test_cookie_sign_verify_tamper_expiry():
    value, max_age = waf_challenge.make_cookie(
        "45.155.204.9", "Mozilla/5.0", 24, now=1000.0)
    assert max_age == 24 * 3600
    assert waf_challenge.verify_cookie(
        value, "45.155.204.9", "Mozilla/5.0", now=2000.0)
    # Bound to IP and UA.
    assert not waf_challenge.verify_cookie(
        value, "45.155.204.10", "Mozilla/5.0", now=2000.0)
    assert not waf_challenge.verify_cookie(
        value, "45.155.204.9", "curl/8.0", now=2000.0)
    # Tampered payload or MAC.
    body, mac = value.rsplit(".", 1)
    assert not waf_challenge.verify_cookie(
        body + "x." + mac, "45.155.204.9", "Mozilla/5.0", now=2000.0)
    assert not waf_challenge.verify_cookie(
        body + "." + "0" * 64, "45.155.204.9", "Mozilla/5.0", now=2000.0)
    # Expired.
    assert not waf_challenge.verify_cookie(
        value, "45.155.204.9", "Mozilla/5.0", now=1000.0 + max_age + 1)
    assert not waf_challenge.verify_cookie(None, "45.155.204.9", "UA")


def test_cookie_roundtrip_through_set_cookie_all_ip_lengths():
    """Regression: padded base64 made Starlette quote the cookie and
    browsers returned it quoted -> verify always failed -> challenge
    loop for most IP lengths. Round-trip via a real Set-Cookie."""
    from fastapi.responses import JSONResponse
    ips = ["1.2.3.4", "45.155.204.9", "171.25.193.25", "192.168.100.200",
           "2001:db8::1", "2a01:4f8:1c1c:1234::1"]
    for ip in ips:
        value, max_age = waf_challenge.make_cookie(ip, "Mozilla/5.0", 24, now=1000.0)
        assert "=" not in value
        resp = JSONResponse({})
        resp.set_cookie(waf_challenge.COOKIE_NAME, value, max_age=max_age,
                        path="/", httponly=True, samesite="lax", secure=True)
        pair = resp.headers["set-cookie"].split(";")[0]
        parsed = waf_challenge.cookie_from_header(pair)
        assert parsed == value
        assert waf_challenge.verify_cookie(parsed, ip, "Mozilla/5.0", now=2000.0)


def test_legacy_quoted_cookie_still_verifies():
    """Cookies issued before the padding fix arrive double-quoted."""
    import base64 as _b64
    import hashlib as _hl
    import hmac as _hmac
    import json as _json
    from config import SECRET_KEY
    payload = {"ip": "45.155.204.9",
               "ua": waf_challenge._ua_hash("Mozilla/5.0"),
               "exp": 1797432000}
    body = _b64.urlsafe_b64encode(
        _json.dumps(payload, separators=(",", ":")).encode()).decode()
    assert "=" in body  # the legacy padded form
    mac = _hmac.new(
        _hl.sha256(waf_challenge._COOKIE_DOMAIN + b":" + SECRET_KEY.encode()).digest(),
        body.encode(), _hl.sha256).hexdigest()
    legacy = f"{body}.{mac}"
    parsed = waf_challenge.cookie_from_header(
        f'{waf_challenge.COOKIE_NAME}="{legacy}"')
    assert waf_challenge.verify_cookie(
        parsed, "45.155.204.9", "Mozilla/5.0", now=1797345600.0)


def test_stage1_pass_escalate_reject():
    ip, ua = "45.155.204.9", "Mozilla/5.0 Chrome"
    issued = waf_challenge.issue_stage1_token(ip, ua, 12)
    counter = _solve_pow(issued["nonce"], 12)
    verdict, _ = waf_challenge.verify_stage1(
        issued["token"], counter, GOOD_SIGNALS, ip, ua)
    assert verdict == "passed"
    # Replay of the same token is rejected.
    verdict, detail = waf_challenge.verify_stage1(
        issued["token"], counter, GOOD_SIGNALS, ip, ua)
    assert (verdict, detail) == ("rejected", "replayed")
    # Webdriver / too-fast / missing signals escalate to stage 2.
    for signals in ({**GOOD_SIGNALS, "webdriver": True},
                    {**GOOD_SIGNALS, "elapsed_ms": 50},
                    {**GOOD_SIGNALS, "languages": 0},
                    {**GOOD_SIGNALS, "screen": {"w": 0, "h": 0}},
                    {**GOOD_SIGNALS, "pointer_events": 0}):
        issued = waf_challenge.issue_stage1_token(ip, ua, 12)
        verdict, _ = waf_challenge.verify_stage1(
            issued["token"], _solve_pow(issued["nonce"], 12),
            signals, ip, ua)
        assert verdict == "stage2", signals
    # Bad PoW and wrong binding reject.
    issued = waf_challenge.issue_stage1_token(ip, ua, 20)
    verdict, detail = waf_challenge.verify_stage1(
        issued["token"], 0, GOOD_SIGNALS, ip, ua)
    assert (verdict, detail) == ("rejected", "pow")
    issued = waf_challenge.issue_stage1_token(ip, ua, 12)
    verdict, detail = waf_challenge.verify_stage1(
        issued["token"], _solve_pow(issued["nonce"], 12),
        GOOD_SIGNALS, "45.155.204.99", ua)
    assert (verdict, detail) == ("rejected", "binding")


def test_stage2_attempts_lockout_and_single_use():
    ip, ua = "45.155.204.9", "Mozilla/5.0 Chrome"
    grid = waf_challenge.issue_stage2(ip, ua, attempts=2)
    assert len(grid["tiles"]) == 9
    assert grid["labels"]["fa"] and grid["labels"]["en"]
    assert waf_challenge.stage2_tile(grid["token"], 0)[:8] == \
        b"\x89PNG\r\n\x1a\n"
    # Wrong answer burns the grid, one attempt left.
    verdict, left = waf_challenge.verify_stage2(
        grid["token"], [], ip, ua)
    assert (verdict, left) == ("retry", 1)
    verdict, _ = waf_challenge.verify_stage2(grid["token"], [], ip, ua)
    assert verdict == "rejected"  # burned grid cannot be reused
    # Second wrong answer locks.
    grid = waf_challenge.issue_stage2(ip, ua, attempts=1)
    verdict, left = waf_challenge.verify_stage2(
        grid["token"], [0, 1, 2, 3, 4, 5, 6, 7, 8], ip, ua)
    assert (verdict, left) == ("locked", 0)
    # Correct answer passes exactly once.
    grid = waf_challenge.issue_stage2(ip, ua, attempts=3)
    answers = waf_challenge._stage2_store[grid["token"]]["answers"]
    verdict, _ = waf_challenge.verify_stage2(
        grid["token"], answers, ip, ua)
    assert verdict == "passed"
    verdict, _ = waf_challenge.verify_stage2(
        grid["token"], answers, ip, ua)
    assert verdict == "rejected"


def test_validate_next_open_redirect_guard():
    assert waf_challenge.validate_next("/dashboard?x=1") == "/dashboard?x=1"
    for bad in ("https://evil.example/", "//evil.example/", "/\\evil",
                "/api/auth/login", "", None, "dashboard"):
        assert waf_challenge.validate_next(bad) == "/", bad


# ---------------------------------------------------------------------------
# Settings validation + suspicion scoring
# ---------------------------------------------------------------------------

def test_challenge_settings_validation(client):
    settings = waf_service.load_settings(SessionLocal())
    assert settings["challenge"]["enabled"] is False  # default OFF
    merged = waf_service.validate_settings_partial(
        {"challenge": {"enabled": True, "cookie_hours": 48}}, settings)
    assert merged["challenge"]["enabled"] is True
    assert merged["challenge"]["cookie_hours"] == 48
    # Untouched fields keep defaults/current values.
    assert merged["challenge"]["stage2_attempts"] == 3
    assert merged["challenge"]["sources"]["tor"] is True
    for bad in ({"challenge": {"cookie_hours": 0}},
                {"challenge": {"cookie_hours": 721}},
                {"challenge": {"enabled": "yes"}},
                {"challenge": {"nope": 1}},
                {"challenge": {"sources": {"nope": True}}},
                {"challenge": {"pow_difficulty": 99}}):
        with pytest.raises(WafValidationError):
            waf_service.validate_settings_partial(bad, settings)


def test_suspicion_behavioral_and_feeds(waf_env):
    _write_feed(waf_env, "tor", "171.25.193.25\n")
    cfg = waf_service.DEFAULT_SETTINGS["challenge"]
    suspicious, reasons = waf_challenge.suspicion("171.25.193.25", cfg)
    assert suspicious and reasons == ["tor"]
    assert waf_challenge.suspicion("127.0.0.1", cfg) == (False, [])
    assert waf_challenge.suspicion("192.168.1.9", cfg) == (False, [])
    assert waf_challenge.suspicion("8.8.8.8", cfg) == (False, [])
    # Behavioral: 5 blocks in the window from one IP.
    waf_env["dir"].mkdir(parents=True, exist_ok=True)
    rows = []
    for i in range(5):
        when = datetime.now().astimezone() - timedelta(minutes=i)
        rows.append(json.dumps({
            "time": when.isoformat(), "ip": "45.155.204.9",
            "method": "GET", "uri": "/wp-admin", "status": "403",
            "bytes": "0", "request_time": "0.01",
            "upstream_time": "", "ua": "scanner",
            "reason": "scanner", "limit_status": "",
        }))
    (waf_env["dir"] / "waf-access.log").write_text("\n".join(rows) + "\n")
    waf_challenge._behavior_cache.update(key=None, at=0.0, counters={})
    suspicious, reasons = waf_challenge.suspicion("45.155.204.9", cfg)
    assert suspicious and "behavior_blocks" in reasons
    # Behavioral source off -> not suspicious.
    cfg_off = {**cfg, "sources": {**cfg["sources"], "behavioral": False}}
    waf_challenge._behavior_cache.update(key=None, at=0.0, counters={})
    assert waf_challenge.suspicion("45.155.204.9", cfg_off) == (False, [])


# ---------------------------------------------------------------------------
# nginx config generation order
# ---------------------------------------------------------------------------

def test_generated_config_block_before_challenge(waf_env, client):
    db = SessionLocal()
    _enable_challenge(db)
    http_conf, server_conf = waf_service.generate_configs(db)
    # Fixed check location (auth_request cannot take a variable
    # URI); eligibility is decided by the backend.
    assert "location = /__lmp_waf_challenge_check" in server_conf
    assert "X-Original-Method" in server_conf
    # Server conf: block if-returns come before challenge locations.
    assert server_conf.index('if ($lmp_waf_action = "403")') < \
        server_conf.index("location = /__lmp_waf_challenge_check")
    assert "location @lmp_waf_challenge {" in server_conf
    assert "location @lmp_waf_challenge_failopen {" in server_conf
    assert "X-LMP-Challenge-Secret" in server_conf
    # Disabled: map always skips, locations still defined (vhost
    # auth_request must always resolve).
    settings = waf_service.load_settings(db)
    settings["challenge"]["enabled"] = False
    waf_service.save_settings(db, settings)
    http_conf, server_conf = waf_service.generate_configs(db)
    # Locations stay defined so the vhost auth_request resolves;
    # the backend 204s everything while disabled.
    assert "location = /__lmp_waf_challenge_check" in server_conf


# ---------------------------------------------------------------------------
# HTTP endpoints
# ---------------------------------------------------------------------------

def _check_headers(ip, secret=None, cookie=None):
    headers = {"X-Real-IP": ip, "User-Agent": "Mozilla/5.0 Chrome",
               "X-Original-Method": "GET", "X-Original-URI": "/",
               "Accept": "text/html"}
    if secret is not None:
        headers["X-LMP-Challenge-Secret"] = secret
    if cookie:
        headers["Cookie"] = cookie
    return headers


def test_check_endpoint_verdicts(waf_env, client):
    db = SessionLocal()
    _write_feed(waf_env, "tor", "171.25.193.25\n")
    secret = waf_challenge.check_secret()
    # Disabled by default: everyone passes.
    resp = client.get("/api/waf/challenge/check",
                      headers=_check_headers("171.25.193.25", secret))
    assert resp.status_code == 204
    _enable_challenge(db)
    # Suspicious IP: challenged. Normal IP: passes.
    resp = client.get("/api/waf/challenge/check",
                      headers=_check_headers("171.25.193.25", secret))
    assert resp.status_code == 401
    assert resp.headers["x-lmp-challenge-reason"] == "tor"
    resp = client.get("/api/waf/challenge/check",
                      headers=_check_headers("8.8.8.8", secret))
    assert resp.status_code == 204
    # Bad secret: fail-open, no verdict leaked.
    resp = client.get("/api/waf/challenge/check",
                      headers=_check_headers("171.25.193.25", "wrong"))
    assert resp.status_code == 204
    # Valid pass cookie: proceeds. Tampered cookie: challenged again.
    value, _ = waf_challenge.make_cookie(
        "171.25.193.25", "Mozilla/5.0 Chrome", 24)
    resp = client.get(
        "/api/waf/challenge/check",
        headers=_check_headers(
            "171.25.193.25", secret,
            cookie=f"{waf_challenge.COOKIE_NAME}={value}"))
    assert resp.status_code == 204
    resp = client.get(
        "/api/waf/challenge/check",
        headers=_check_headers(
            "171.25.193.25", secret,
            cookie=f"{waf_challenge.COOKIE_NAME}={value}x"))
    assert resp.status_code == 401
    # Whitelisted IP never challenged.
    db.add(WafListEntry(kind="ip-whitelist", value="171.25.193.25"))
    db.commit()
    resp = client.get("/api/waf/challenge/check",
                      headers=_check_headers("171.25.193.25", secret))
    assert resp.status_code == 204


def test_check_never_captchas_search_engines(waf_env, client, monkeypatch):
    db = SessionLocal()
    _write_feed(waf_env, "tor", "171.25.193.25\n")
    _enable_challenge(db)
    secret = waf_challenge.check_secret()
    for ua in ("Mozilla/5.0 (compatible; Googlebot/2.1; "
               "+http://www.google.com/bot.html)",
               "Mozilla/5.0 (compatible; bingbot/2.0; "
               "+http://www.bing.com/bingbot.htm)"):
        headers = _check_headers("171.25.193.25", secret)
        headers["User-Agent"] = ua
        resp = client.get("/api/waf/challenge/check", headers=headers)
        assert resp.status_code == 204, ua
    # Google verification fetcher: only with rDNS verification.
    from services import analytics as analytics_svc
    headers = _check_headers("171.25.193.25", secret)
    headers["User-Agent"] = "Google-Site-Verification/1.0"
    headers["X-Original-URI"] = "/privacy-policy"
    monkeypatch.setattr(analytics_svc, "_reverse_dns_lookup",
                        lambda ip, bot: (True, "x.google.com"))
    resp = client.get("/api/waf/challenge/check", headers=headers)
    assert resp.status_code == 204
    monkeypatch.setattr(analytics_svc, "_reverse_dns_lookup",
                        lambda ip, bot: (False, "evil.example"))
    resp = client.get("/api/waf/challenge/check", headers=headers)
    assert resp.status_code == 401


def test_page_and_stage_flow(waf_env, client, monkeypatch):
    db = SessionLocal()
    _enable_challenge(db, pow_difficulty=12)
    # TestClient IP is not global: pretend the visitor is suspicious
    # by stubbing suspicion for the page/stage flow only.
    monkeypatch.setattr(
        waf_challenge, "suspicion",
        lambda ip, cfg, now=None: (True, ["tor"]))
    resp = client.get("/api/waf/challenge/page?next=/dashboard",
                      headers={"Accept-Language": "fa"})
    assert resp.status_code == 200
    assert "من ربات نیستم" in resp.text
    assert "بررسی امنیتی" in resp.text
    # Vazirmatn embedded self-contained (no external font request).
    assert "@font-face" in resp.text
    assert "font-family:'Vazirmatn'" in resp.text
    assert "url(data:font/woff2;base64," in resp.text
    assert "fonts.googleapis" not in resp.text
    assert "شناسه بررسی" in resp.text
    csp = resp.headers["content-security-policy"]
    assert "default-src 'none'" in csp
    assert "font-src data:" in csp
    config = json.loads(resp.text.split("var CFG = ")[1].split(";\n")[0])
    assert config["next"] == "/dashboard"
    # Stage 1 with good signals passes and sets the cookie.
    counter = _solve_pow(config["nonce"], config["difficulty"])
    resp = client.post("/api/waf/challenge/stage1", json={
        "token": config["token"], "counter": counter,
        "signals": GOOD_SIGNALS, "next": "/dashboard",
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "passed"
    assert waf_challenge.COOKIE_NAME in resp.headers.get("set-cookie", "")
    assert "HttpOnly" in resp.headers["set-cookie"]


def test_stage2_flow_and_lockout_ban(waf_env, client, monkeypatch):
    db = SessionLocal()
    _enable_challenge(db, pow_difficulty=12, stage2_attempts=1)
    monkeypatch.setattr(
        waf_challenge, "suspicion",
        lambda ip, cfg, now=None: (True, ["tor"]))
    resp = client.get("/api/waf/challenge/page")
    config = json.loads(resp.text.split("var CFG = ")[1].split(";\n")[0])
    # Webdriver signal escalates to the image grid.
    resp = client.post("/api/waf/challenge/stage1", json={
        "token": config["token"],
        "counter": _solve_pow(config["nonce"], config["difficulty"]),
        "signals": {**GOOD_SIGNALS, "webdriver": True},
        "next": "/",
    })
    assert resp.json()["status"] == "stage2"
    grid = resp.json()
    tile = client.get(grid["tiles"][0])
    assert tile.status_code == 200
    assert tile.headers["content-type"] == "image/png"
    # Wrong selection with one attempt: locked + temp ban recorded
    # (TestClient IP is not a valid ban target, so no entry; the
    # lockout verdict itself is what matters here).
    resp = client.post("/api/waf/challenge/stage2", json={
        "token": grid["token"], "selected": [], "next": "/",
    })
    assert resp.status_code == 403
    assert resp.json()["status"] == "locked"
    # Stats recorded the events.
    stats = waf_challenge.stats()
    assert stats["failed_total"] >= 1


def test_status_includes_challenge(waf_env, client, auth_headers):
    resp = client.get("/api/waf/status", headers=auth_headers)
    assert resp.status_code == 200
    challenge = resp.json()["challenge"]
    assert set(challenge["stats"]) == {
        "challenged_today", "passed_today", "failed_today",
        "challenged_total", "passed_total", "failed_total"}
    assert {f["name"] for f in challenge["feeds"]} == {
        "firehol", "spamhaus", "tor", "ipsum", "geoip"}
    assert challenge["next_update_at"] > 0
    assert all("last_attempt_at" in f and "last_error" in f
               for f in challenge["feeds"])
    assert resp.json()["settings"]["challenge"]["enabled"] is False
