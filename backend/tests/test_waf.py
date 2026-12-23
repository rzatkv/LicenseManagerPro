"""WAF tests: config generation + escaping/injection rejection,
priority order, threat patterns (attacks block, normal panel traffic
passes), log parsing + analytics, GeoIP lookup, apply/rollback with
a mocked runner, permission enforcement, settings/list validation,
auto-ban, and export/import/restore."""
import gzip
import json
import os
import re
from datetime import UTC, datetime, timedelta

import pytest

from database import SessionLocal
from models import AuditLog, WafCustomRule, WafListEntry, WafRegionRule
from services import geoip
from services import waf as waf_service
from services.command_runner import CommandError
from services.waf import WafValidationError


@pytest.fixture(autouse=True)
def waf_env(tmp_path, monkeypatch):
    """Isolated WAF dir + a succeeding fake command runner, so API
    mutations never touch a real nginx."""
    directory = tmp_path / "waf"
    monkeypatch.setenv("LMP_WAF_DIR", str(directory))
    calls = []

    def fake_runner(argv, timeout=10, sudo=False):
        calls.append((list(argv), sudo))
        return object()

    monkeypatch.setattr(waf_service, "run_command", fake_runner)
    return {"dir": directory, "calls": calls}


def _db():
    return SessionLocal()


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123",
              "role_id": resp.json()["id"]},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "userpass123"},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _write_log(waf_env, rows):
    waf_env["dir"].mkdir(parents=True, exist_ok=True)
    lines = []
    for row in rows:
        if isinstance(row, str):
            lines.append(row)
        else:
            lines.append(json.dumps(row))
    (waf_env["dir"] / "waf-access.log").write_text("\n".join(lines) + "\n")


def _log_row(minutes_ago=0, ip="203.0.113.5", method="GET", uri="/",
             status=200, bytes_=1000, ua="Mozilla/5.0 Chrome/131.0",
             reason="pass", limit_status=""):
    when = datetime.now().astimezone() - timedelta(minutes=minutes_ago)
    return {
        "time": when.isoformat(), "ip": ip, "method": method, "uri": uri,
        "status": str(status), "bytes": str(bytes_),
        "request_time": "0.050", "upstream_time": "0.040",
        "ua": ua, "reason": reason, "limit_status": limit_status,
    }


# ---------------------------------------------------------------------------
# Threat patterns + simulate
# ---------------------------------------------------------------------------

def test_simulate_attacks_block_normal_panel_traffic_passes(
        client, auth_headers):
    resp = client.post("/api/waf/simulate", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    results = {r["name"]: r for r in resp.json()["results"]}
    expected_blocked = {
        "sqli_union_select": "sqli",
        "sqli_tautology": "sqli",
        "sqli_sleep": "sqli",
        "xss_script_tag": "xss",
        "xss_img_onerror": "xss",
        "xss_javascript_uri": "xss",
        "cmdexec_semicolon": "cmdexec",
        "cmdexec_subshell": "cmdexec",
        "traversal_dotdot": "traversal",
        "traversal_encoded": "traversal",
        "scanner_env_probe": "scanner",
        "scanner_wp_probe": "scanner",
        "scanner_ua_sqlmap": "scanner",
        "crawl_seo_bot": "crawl",
        "fake_spider_googlebot": "fake_spider",
    }
    for name, reason in expected_blocked.items():
        assert results[name]["blocked"] is True, name
        assert results[name]["reason"] == reason, name
    for name, result in results.items():
        if name.startswith("normal_"):
            assert result["blocked"] is False, name
            assert result["reason"] == "pass", name


def test_patterns_are_valid_in_python_and_nginx_dialect():
    """Every pattern compiles in Python re and carries no character
    that would break a quoted nginx map key."""
    from services import waf_patterns

    all_patterns = []
    for patterns in waf_patterns.THREAT_PATTERNS.values():
        all_patterns += patterns
    all_patterns += waf_patterns.SCANNER_UA_PATTERNS
    all_patterns += waf_patterns.CRAWL_UA_PATTERNS
    all_patterns.append(waf_patterns.FAKE_SPIDER_PATTERN)
    for pattern in all_patterns:
        re.compile(pattern, re.IGNORECASE)
        assert '"' not in pattern, pattern
        assert ";" not in pattern, pattern  # spelled \x3b
        assert not re.search(r"\$[A-Za-z_]", pattern), pattern


def test_keyword_exempt_on_auth_paths_but_threats_are_not(
        client, auth_headers):
    resp = client.put(
        "/api/waf/settings",
        json={"sensitive_words": ["admin"]},
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    db = _db()
    try:
        # Sensitive word in an auth URL: passes (admin chose the word,
        # it legitimately appears there).
        outcome = waf_service.evaluate(
            db, "198.51.100.1", "POST", "/api/auth/admin-login", "Mozilla")
        assert outcome["blocked"] is False
        # Admin move (2026-12-15): the panel lives under /admin, so
        # the leading /admin segment alone never keyword-blocks —
        # every panel page passes with the word "admin" configured.
        for uri in ("/admin", "/admin/login", "/admin/dashboard",
                    "/admin/settings?tab=languages"):
            outcome = waf_service.evaluate(
                db, "198.51.100.1", "GET", uri, "Mozilla")
            assert outcome["blocked"] is False, uri
        # The word elsewhere in the URI still blocks (rest of path,
        # query, and non-segment /administrator).
        for uri in ("/admin/settings?next=admin", "/administrator"):
            outcome = waf_service.evaluate(
                db, "198.51.100.1", "GET", uri, "Mozilla")
            assert outcome == {"blocked": True, "reason": "keyword",
                               "action": "403"}, uri
        # A real attack pattern on an auth path still blocks.
        outcome = waf_service.evaluate(
            db, "198.51.100.1", "GET",
            "/api/auth/login?id=1%20UNION%20SELECT%20x%20FROM%20users",
            "Mozilla")
        assert outcome["reason"] == "sqli"
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Priority order
# ---------------------------------------------------------------------------

def _walk(enabled=1, flags="000000", region="none", custom="none",
          threats="00000000"):
    """Run the generated composite-map regex walk in Python, exactly
    as nginx map would (first match wins)."""
    key = f"{enabled}{flags}:{region}:{custom}:{threats}"
    for regex, action, reason in waf_service._PRIORITY_WALK:
        match = re.search(regex, key)
        if match:
            if action == "$1":
                action = match.group(1)
            return action, reason
    return "pass", "pass"


def test_priority_walk_order():
    # IP whitelist beats IP blacklist beats everything.
    assert _walk(flags="110000", region="444", threats="10000000") == \
        ("pass", "pass")
    assert _walk(flags="010000", region="444") == ("403", "ip_blacklist")
    # UA whitelist beats UA blacklist + URL blacklist.
    assert _walk(flags="001011") == ("pass", "pass")
    assert _walk(flags="000110") == ("403", "ua_blacklist")
    # URL whitelist beats URL blacklist + region + threats.
    assert _walk(flags="000011", region="444", threats="10000000") == \
        ("pass", "pass")
    assert _walk(flags="000001", region="pass") == ("403", "url_blacklist")
    # Region pass beats custom + threats; region intercept beats custom.
    assert _walk(region="pass", custom="403", threats="10000000") == \
        ("pass", "pass")
    assert _walk(region="444", custom="403") == ("444", "region")
    # Custom beats threats; sqli beats xss.
    assert _walk(custom="404", threats="11000000") == ("404", "custom")
    assert _walk(threats="11000000") == ("403", "sqli")
    assert _walk(threats="00001000") == ("403", "scanner")
    assert _walk(threats="00000001") == ("403", "fake_spider")
    # Disabled beats everything; empty key passes.
    assert _walk(enabled=0, flags="010000") == ("pass", "pass")
    assert _walk() == ("pass", "pass")


def test_priority_evaluate_end_to_end(client, auth_headers):
    db = _db()
    try:
        db.add_all([
            WafListEntry(kind="ip-whitelist", value="203.0.113.9"),
            WafListEntry(kind="ip-blacklist", value="203.0.113.0/24"),
            WafRegionRule(country_code="ZZ", status_code=444,
                          action="intercept"),
            WafCustomRule(
                name="block-admin",
                conditions=json.dumps([{
                    "field": "uri", "operator": "contains",
                    "value": "/admin"}]),
                action_status=404),
        ])
        db.commit()
        attack = "/admin?id=1%20UNION%20SELECT%20x%20FROM%20users"
        # Whitelisted IP: pass despite blacklist range + custom + sqli.
        assert waf_service.evaluate(
            db, "203.0.113.9", "GET", attack, "Mozilla")["blocked"] is False
        # Blacklisted range: ip_blacklist beats custom + sqli.
        assert waf_service.evaluate(
            db, "203.0.113.10", "GET", attack, "Mozilla")["reason"] == \
            "ip_blacklist"
        # Clean IP: custom beats sqli.
        assert waf_service.evaluate(
            db, "198.51.100.7", "GET", attack, "Mozilla")["reason"] == \
            "custom"
        # Loopback always passes.
        assert waf_service.evaluate(
            db, "127.0.0.1", "GET", attack, "sqlmap")["blocked"] is False
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Config generation: contract shape + escaping + injection rejection
# ---------------------------------------------------------------------------

def test_generated_config_contract_shape(client, auth_headers, waf_env):
    resp = client.post(
        "/api/waf/lists/ua-blacklist",
        json={"value": "Bad Bot/1.0 (evil) [test]"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["apply"] == {"ok": True, "error": None}
    http_conf = (waf_env["dir"] / "waf-http.conf").read_text()
    server_conf = (waf_env["dir"] / "waf-server.conf").read_text()
    # Log format contract.
    assert "log_format lmp_waf escape=json" in http_conf
    for key in ('"time":"$time_iso8601"', '"ip":"$remote_addr"',
                '"uri":"$request_uri"', '"reason":"$lmp_waf_reason"',
                '"limit_status":"$limit_req_status"'):
        assert key in http_conf, key
    # Loopback always whitelisted; composite vars; CC zone.
    # geo blocks use ranges mode (start-end entries only; nginx
    # rejects range entries without `ranges;` and CIDR with it).
    assert "127.0.0.1-127.0.0.1 1;" in http_conf
    # IPv6 loopback lives in the CIDR-mode companion block (ranges
    # mode rejects IPv6 ranges in nginx — proven against 1.28).
    assert "    ::1 1;" in http_conf
    assert http_conf.count("    ranges;") >= 3
    assert "$lmp_waf_action" in http_conf
    assert "$lmp_waf_cc_key" in http_conf
    assert "limit_req_zone $lmp_waf_cc_key zone=lmp_waf_cc:10m rate=20r/s;" \
        in http_conf
    # UA literal is regex-escaped, not raw.
    assert r"Bad\ Bot/1\.0\ \(evil\)\ \[test\]" in http_conf
    assert "Bad Bot/1.0 (evil) [test]" not in http_conf
    # Server context: absolute access_log + if-returns + limit_req.
    assert f"access_log {waf_env['dir']}/waf-access.log lmp_waf;" \
        in server_conf
    assert 'if ($lmp_waf_action = "403") { return 403; }' in server_conf
    assert 'if ($lmp_waf_action = "444") { return 444; }' in server_conf
    assert "limit_req zone=lmp_waf_cc burst=40 nodelay;" in server_conf
    assert "limit_req_status 503;" in server_conf
    # Apply ran nginx -t then reload, via sudo.
    assert waf_env["calls"][-2][1] is True
    assert waf_env["calls"][-2][0][1:] == ["-t"]
    assert waf_env["calls"][-1][0] == ["systemctl", "reload", "nginx"]


@pytest.mark.parametrize("evil", [
    "Bot\nreturn 200;",
    'Bot" } evil {',
    "Bot; return 200",
    "Bot { }",
    "Bot $remote_addr",
    "Bot\\evil",
    "Bot # comment",
    "Bot\tTab",
    "x" * 301,
])
def test_ua_injection_attempts_rejected(client, auth_headers, evil):
    resp = client.post("/api/waf/lists/ua-blacklist",
                       json={"value": evil}, headers=auth_headers)
    assert resp.status_code == 400, resp.text


@pytest.mark.parametrize("evil", [
    "/path with space",
    '/path"quote',
    "/path;semicolon",
    "/path$var",
    "/path\nnewline",
])
def test_url_injection_attempts_rejected(client, auth_headers, evil):
    resp = client.post("/api/waf/lists/url-blacklist",
                       json={"value": evil}, headers=auth_headers)
    assert resp.status_code == 400, resp.text


def test_keyword_and_custom_injection_rejected(client, auth_headers):
    resp = client.put("/api/waf/settings",
                      json={"sensitive_words": ['a"; } evil']},
                      headers=auth_headers)
    assert resp.status_code == 400
    resp = client.post("/api/waf/custom", json={
        "name": "x",
        "conditions": [{"field": "header", "operator": "contains",
                        "header_name": "X-Evil; }", "value": "y"}],
    }, headers=auth_headers)
    assert resp.status_code == 400
    resp = client.post("/api/waf/custom", json={
        "name": "x",
        "conditions": [{"field": "ua", "operator": "contains",
                        "value": 'a"b'}],
    }, headers=auth_headers)
    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# Apply / rollback
# ---------------------------------------------------------------------------

def test_apply_rollback_on_nginx_t_failure(client, auth_headers, waf_env):
    waf_env["dir"].mkdir(parents=True, exist_ok=True)
    (waf_env["dir"] / "waf-http.conf").write_bytes(b"OLD HTTP\n")
    (waf_env["dir"] / "waf-server.conf").write_bytes(b"OLD SERVER\n")

    def failing_runner(argv, timeout=10, sudo=False):
        raise CommandError("nginx exited 1", returncode=1,
                           stderr="nginx: [emerg] bad config")

    db = _db()
    try:
        result = waf_service.apply_config(db, runner=failing_runner)
    finally:
        db.close()
    assert result["ok"] is False
    assert "bad config" in result["error"]
    assert (waf_env["dir"] / "waf-http.conf").read_bytes() == b"OLD HTTP\n"
    assert (waf_env["dir"] / "waf-server.conf").read_bytes() == b"OLD SERVER\n"
    # last_apply persisted and visible in status.
    status = client.get("/api/waf/status", headers=auth_headers).json()
    assert status["last_apply"]["ok"] is False
    assert "bad config" in status["last_apply"]["error"]


def test_apply_rollback_on_reload_failure_and_no_previous(
        client, auth_headers, waf_env):
    calls = []

    def reload_fails(argv, timeout=10, sudo=False):
        calls.append(argv)
        if argv[0] == "systemctl":
            raise CommandError("systemctl exited 1", returncode=1,
                               stderr="Job failed")
        return object()

    db = _db()
    try:
        result = waf_service.apply_config(db, runner=reload_fails)
    finally:
        db.close()
    assert result["ok"] is False
    # No previous files existed: rollback removes the candidates.
    assert not (waf_env["dir"] / "waf-http.conf").exists()
    assert not (waf_env["dir"] / "waf-server.conf").exists()
    assert len(calls) == 2  # nginx -t passed, reload failed


def test_mutation_keeps_db_change_when_apply_fails(
        client, auth_headers, waf_env, monkeypatch):
    def failing_runner(argv, timeout=10, sudo=False):
        raise CommandError("nginx exited 1", returncode=1, stderr="emerg")

    monkeypatch.setattr(waf_service, "run_command", failing_runner)
    resp = client.post("/api/waf/lists/ip-blacklist",
                       json={"value": "203.0.113.99"}, headers=auth_headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["apply"]["ok"] is False
    items = client.get("/api/waf/lists/ip-blacklist",
                       headers=auth_headers).json()["items"]
    assert [i["value"] for i in items] == ["203.0.113.99"]


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------

def test_waf_read_permission_and_main_admin_mutations(
        client, auth_headers):
    no_perm = _user_with_permissions(
        client, auth_headers, "noperm@example.com", ["dashboard:read"])
    assert client.get("/api/waf/status", headers=no_perm).status_code == 403
    assert client.get("/api/waf/settings", headers=no_perm).status_code == 403
    assert client.post("/api/waf/simulate", headers=no_perm).status_code == 403

    reader = _user_with_permissions(
        client, auth_headers, "reader@example.com", ["waf:read"])
    assert client.get("/api/waf/status", headers=reader).status_code == 200
    assert client.get("/api/waf/settings", headers=reader).status_code == 200
    assert client.get("/api/waf/lists/ip-blacklist",
                      headers=reader).status_code == 200
    assert client.get("/api/waf/countries", headers=reader).status_code == 200
    assert client.post("/api/waf/simulate", headers=reader).status_code == 200
    # Mutations stay main-admin-only even with waf:read.
    assert client.put("/api/waf/settings", json={"enabled": False},
                      headers=reader).status_code == 403
    assert client.post("/api/waf/lists/ip-blacklist",
                       json={"value": "203.0.113.1"},
                       headers=reader).status_code == 403
    assert client.post("/api/waf/restore-defaults",
                       headers=reader).status_code == 403


def test_status_shape_and_defaults(client, auth_headers):
    status = client.get("/api/waf/status", headers=auth_headers).json()
    assert status["enabled"] is True
    assert status["geoip_available"] is False
    assert status["geoip_updated_at"] is None
    assert status["log_available"] is False
    assert status["interceptions_total"] == 0
    assert status["last_apply"] is None
    settings = status["settings"]
    assert settings["cc_enabled"] is True
    assert settings["cc_rate_per_sec"] == 20
    assert settings["cc_burst"] == 40
    assert settings["cc_status"] == 503
    assert settings["request_defense_threshold"] == 20
    assert settings["static_protection"] is False
    assert settings["crawl_protection"] is True
    assert settings["fake_spider"] is True
    assert settings["waiting_room"] is False
    assert settings["sensitive_words"] == []
    assert all(settings["threat_categories"].values())


# ---------------------------------------------------------------------------
# Settings + list validation / CRUD
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("body", [
    {"cc_status": 200},
    {"cc_rate_per_sec": 0},
    {"cc_rate_per_sec": "20"},
    {"cc_burst": -1},
    {"request_defense_threshold": -1},
    {"enabled": "yes"},
    {"unknown_setting": True},
    {"threat_categories": {"nope": True}},
    {"threat_categories": {"sqli": "yes"}},
    {"sensitive_words": "admin"},
    {"waiting_room_rate_per_sec": 0},
])
def test_settings_validation(client, auth_headers, body):
    resp = client.put("/api/waf/settings", json=body, headers=auth_headers)
    assert resp.status_code == 400, resp.text


def test_settings_partial_update_and_audit(client, auth_headers):
    resp = client.put("/api/waf/settings",
                      json={"cc_rate_per_sec": 5,
                            "threat_categories": {"xss": False}},
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    settings = resp.json()["settings"]
    assert settings["cc_rate_per_sec"] == 5
    assert settings["cc_burst"] == 40  # untouched
    assert settings["threat_categories"]["xss"] is False
    assert settings["threat_categories"]["sqli"] is True
    db = _db()
    try:
        rows = db.query(AuditLog).filter(
            AuditLog.action == "waf.settings").all()
        assert len(rows) == 1
        assert rows[0].actor_email == "admin@example.com"
    finally:
        db.close()


@pytest.mark.parametrize("body", [
    {"value": "999.1.1.1"},
    {"value": "not-an-ip"},
    {"value": "10.0.0.0/33"},
    {"value": "10.0.0.9", "end_value": "10.0.0.1"},
    {"value": "10.0.0.1", "end_value": "::1"},
    {"value": "10.0.0.0/24", "end_value": "10.0.0.9"},
    {"value": ""},
])
def test_ip_list_validation(client, auth_headers, body):
    resp = client.post("/api/waf/lists/ip-blacklist", json=body,
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text


def test_list_crud_import_export_clear(client, auth_headers):
    # CIDR host bits normalized; IPv6 accepted; duplicate rejected.
    resp = client.post("/api/waf/lists/ip-whitelist",
                       json={"value": "198.51.100.7/24", "remarks": "office"},
                       headers=auth_headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["item"]["value"] == "198.51.100.0/24"
    resp = client.post("/api/waf/lists/ip-whitelist",
                       json={"value": "198.51.100.0/24"},
                       headers=auth_headers)
    assert resp.status_code == 400
    resp = client.post("/api/waf/lists/ip-blacklist",
                       json={"value": "2001:db8::1"}, headers=auth_headers)
    assert resp.status_code == 201, resp.text

    resp = client.post("/api/waf/lists/ip-blacklist/import", json={
        "text": "203.0.113.1\n203.0.113.10-203.0.113.20\nbogus\n"
                "203.0.113.1\n192.0.2.0/24\n",
    }, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == 3
    assert resp.json()["skipped"] == 2

    exported = client.get("/api/waf/lists/ip-blacklist/export",
                          headers=auth_headers).json()["text"]
    assert "203.0.113.10-203.0.113.20" in exported
    assert "192.0.2.0/24" in exported

    items = client.get("/api/waf/lists/ip-blacklist",
                       headers=auth_headers).json()["items"]
    entry_id = items[0]["id"]
    resp = client.delete(f"/api/waf/lists/ip-blacklist/{entry_id}",
                         headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["ok"] is True
    resp = client.delete(f"/api/waf/lists/ip-blacklist/{entry_id}",
                         headers=auth_headers)
    assert resp.status_code == 404

    resp = client.post("/api/waf/lists/ip-blacklist/clear",
                       headers=auth_headers)
    assert resp.json()["ok"] is True
    assert client.get("/api/waf/lists/ip-blacklist",
                      headers=auth_headers).json()["items"] == []
    assert client.get("/api/waf/lists/nope",
                      headers=auth_headers).status_code == 404


def test_region_traffic_custom_crud(client, auth_headers, waf_env):
    resp = client.post("/api/waf/region", json={
        "country_code": "br", "status_code": 444, "action": "intercept"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    region_id = resp.json()["item"]["id"]
    assert resp.json()["item"]["country_code"] == "BR"
    # Duplicate country + bad code + bad status rejected.
    assert client.post("/api/waf/region", json={"country_code": "BR"},
                       headers=auth_headers).status_code == 400
    assert client.post("/api/waf/region", json={"country_code": "XX"},
                       headers=auth_headers).status_code == 400
    assert client.post("/api/waf/region",
                       json={"country_code": "FR", "status_code": 418},
                       headers=auth_headers).status_code == 400
    resp = client.put(f"/api/waf/region/{region_id}",
                      json={"action": "pass"}, headers=auth_headers)
    assert resp.json()["item"]["action"] == "pass"
    assert resp.json()["item"]["status_code"] == 444

    resp = client.post("/api/waf/traffic", json={
        "name": "login", "url_pattern": "/api/auth/login",
        "rate_per_sec": 5, "action_status": 503}, headers=auth_headers)
    assert resp.status_code == 201, resp.text
    traffic_id = resp.json()["item"]["id"]
    assert resp.json()["item"]["hits"] == 0
    assert client.post("/api/waf/traffic", json={
        "name": "bad", "url_pattern": "no-slash"}, headers=auth_headers
    ).status_code == 400
    http_conf = (waf_env["dir"] / "waf-http.conf").read_text()
    assert f"zone=lmp_waf_traffic_{traffic_id}:10m rate=5r/s;" in http_conf

    resp = client.post("/api/waf/custom", json={
        "name": "block-post-admin",
        "conditions": [
            {"field": "method", "operator": "equals", "value": "POST"},
            {"field": "uri", "operator": "contains", "value": "/admin"},
        ],
        "action_status": 403}, headers=auth_headers)
    assert resp.status_code == 201, resp.text
    custom_id = resp.json()["item"]["id"]
    resp = client.post(f"/api/waf/custom/{custom_id}/copy",
                       headers=auth_headers)
    assert resp.status_code == 201
    assert resp.json()["item"]["name"] == "block-post-admin (copy)"
    assert client.post("/api/waf/custom", json={
        "name": "bad", "conditions": []}, headers=auth_headers
    ).status_code == 400
    assert client.post("/api/waf/custom", json={
        "name": "bad",
        "conditions": [{"field": "ip_range", "operator": "equals",
                        "value": "10.0.0.9-10.0.0.1"}]},
        headers=auth_headers).status_code == 400

    for url in (f"/api/waf/region/{region_id}",
                f"/api/waf/traffic/{traffic_id}",
                f"/api/waf/custom/{custom_id}"):
        assert client.delete(url, headers=auth_headers).status_code == 200


# ---------------------------------------------------------------------------
# GeoIP
# ---------------------------------------------------------------------------

def _write_geoip(waf_env):
    waf_env["dir"].mkdir(parents=True, exist_ok=True)
    rows = (
        "1.0.0.0,1.0.0.255,AU\n"
        "1.0.1.0,1.0.3.255,CN\n"
        "2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,IR\n"
        "bad,row,here\n"
        "5.0.0.0,4.0.0.0,ZZ\n"
    )
    with gzip.open(waf_env["dir"] / "geoip-country.csv.gz", "wt") as fh:
        fh.write(rows)


def test_geoip_lookup_and_ranges(client, auth_headers, waf_env):
    # Missing file: graceful unknown.
    assert geoip.available() is False
    assert geoip.lookup("1.0.0.7") is None
    assert geoip.ranges_for_country("AU") == []
    _write_geoip(waf_env)
    assert geoip.available() is True
    assert geoip.updated_at() is not None
    assert geoip.lookup("1.0.0.7") == "AU"
    assert geoip.lookup("1.0.2.9") == "CN"
    assert geoip.lookup("9.9.9.9") is None
    assert geoip.lookup("2001:db8::1234") == "IR"
    assert geoip.lookup("::ffff:1.0.0.7") == "AU"
    assert geoip.lookup("not-an-ip") is None
    assert geoip.ranges_for_country("AU") == [("1.0.0.0", "1.0.0.255")]
    countries = client.get("/api/waf/countries",
                           headers=auth_headers).json()["items"]
    assert {"code": "IR", "name": "Iran"} in countries
    assert len(countries) > 240
    # Region rule now generates country geo ranges.
    client.post("/api/waf/region", json={"country_code": "AU",
                                         "status_code": 403},
                headers=auth_headers)
    http_conf = (waf_env["dir"] / "waf-http.conf").read_text()
    assert "1.0.0.0-1.0.0.255 AU;" in http_conf
    status = client.get("/api/waf/status", headers=auth_headers).json()
    assert status["geoip_available"] is True


def test_geoip_geolite2_format_datacenter_range(waf_env):
    # Regression (2026-12-14): DB-IP country lite mapped the London
    # OVH range 51.89.35.64-51.89.35.255 to FR, so a GB region block
    # never matched 51.89.35.128. GeoLite2 (sapics/ip-location-db)
    # rows below are the real published ranges around that address.
    waf_env["dir"].mkdir(parents=True, exist_ok=True)
    rows = (
        "51.89.32.224,51.89.32.239,DE\n"
        "51.89.32.240,51.89.35.143,GB\n"
        "51.89.35.144,51.89.35.147,DE\n"
        "51.89.35.148,51.89.36.255,GB\n"
        "2001:200::,2001:200:ffff:ffff:ffff:ffff:ffff:ffff,JP\n"
    )
    with gzip.open(waf_env["dir"] / "geoip-country.csv.gz", "wt") as fh:
        fh.write(rows)
    assert geoip.lookup("51.89.35.128") == "GB"
    assert geoip.lookup("51.89.35.145") == "DE"
    assert ("51.89.32.240", "51.89.35.143") in geoip.ranges_for_country("GB")


def test_waf_startup_sync_regenerates_config(client, auth_headers, waf_env):
    # Existing region rules must pick up refreshed GeoIP data after a
    # repair without being re-saved: startup_sync always regenerates
    # + applies the config from current DB rules + current GeoIP file.
    _write_geoip(waf_env)
    client.post("/api/waf/region", json={"country_code": "AU",
                                         "status_code": 403},
                headers=auth_headers)
    http_conf_path = waf_env["dir"] / "waf-http.conf"
    assert "1.0.0.0-1.0.0.255 AU;" in http_conf_path.read_text()
    # Simulate refreshed GeoIP data (AU range moved) + stale config.
    rows = "1.0.0.0,1.0.0.127,AU\n"
    with gzip.open(waf_env["dir"] / "geoip-country.csv.gz", "wt") as fh:
        fh.write(rows)
    result = waf_service.startup_sync()
    assert result is not None
    assert "1.0.0.0-1.0.0.127 AU;" in http_conf_path.read_text()


# ---------------------------------------------------------------------------
# Log parsing + analytics
# ---------------------------------------------------------------------------

def test_log_parser_skips_malformed():
    entries = waf_service.parse_log_text(
        '{"time":"2026-12-14T10:00:00+03:30","ip":"1.2.3.4",'
        '"method":"GET","uri":"/","status":"200","bytes":"123",'
        '"request_time":"0.01","upstream_time":"-",'
        '"ua":"Mozilla","reason":"pass","limit_status":""}\n'
        "not json at all\n"
        '{"no_time": true}\n'
        "\n"
        '{"time":"garbage","ip":"1.2.3.4"}\n')
    assert len(entries) == 1
    assert entries[0]["status"] == 200
    assert entries[0]["bytes"] == 123
    assert entries[0]["upstream_time"] == 0.0


def test_blockade_overview_realtime_attack_report(
        client, auth_headers, waf_env):
    _write_geoip(waf_env)
    _write_log(waf_env, [
        _log_row(1, ip="1.0.0.7", uri="/", status=200),
        _log_row(2, ip="1.0.0.7", uri="/api/licenses/validate", status=200),
        _log_row(3, ip="1.0.2.9", uri="/.env", status=403,
                 reason="scanner", ua="sqlmap/1.8"),
        _log_row(4, ip="1.0.2.9", uri="/wp-login.php", status=403,
                 reason="ip_blacklist"),
        _log_row(5, ip="198.51.100.3", uri="/api/auth/login", status=503,
                 reason="pass", limit_status="REJECTED"),
        "malformed line",
    ])
    blockade = client.get("/api/waf/blockade", headers=auth_headers).json()
    assert blockade["total"] == 3
    assert blockade["items"][0]["reason"] == "scanner"  # newest first
    assert blockade["items"][0]["country_code"] == "CN"
    ip_block = client.get("/api/waf/blockade?type=ip_block",
                          headers=auth_headers).json()
    assert ip_block["total"] == 1
    rule_hit = client.get("/api/waf/blockade?type=rule_hit",
                          headers=auth_headers).json()
    assert rule_hit["total"] == 1
    assert rule_hit["items"][0]["reason"] == "cc"
    searched = client.get("/api/waf/blockade?search=wp-login",
                          headers=auth_headers).json()
    assert searched["total"] == 1
    assert client.get("/api/waf/blockade?type=nope",
                      headers=auth_headers).status_code == 400

    overview = client.get("/api/waf/overview?date=today",
                          headers=auth_headers).json()
    assert overview["requests"] == 5
    assert overview["malicious"] == 3
    assert len(overview["trend"]) == 24
    assert len(overview["hourly_traffic"]) == 24
    assert overview["blocked_ranking"][0]["ip"] == "1.0.2.9"
    assert overview["blocked_ranking"][0]["blocks"] == 2
    assert {c["name"] for c in overview["clients"]} >= {"Chrome", "Bot"}

    realtime = client.get("/api/waf/realtime", headers=auth_headers).json()
    assert len(realtime["qps"]) == 30
    assert len(realtime["traffic_kbps"]) == 30
    assert len(realtime["latency_ms"]) == 30

    attack = client.get("/api/waf/attack-map", headers=auth_headers).json()
    assert attack["totals"]["requests_today"] == 5
    assert attack["totals"]["total_blocks"] == 3
    assert attack["top_attackers"][0]["ip"] == "1.0.2.9"
    assert attack["top_attackers"][0]["hits"] == 2
    assert len(attack["blocked_7d"]) == 7
    cn = [c for c in attack["countries"] if c["code"] == "CN"]
    assert cn and cn[0]["blocks"] == 2

    report = client.get("/api/waf/report?date=today",
                        headers=auth_headers).json()
    assert report["ip_report"][0]["ip"] == "1.0.2.9"
    assert report["ip_report"][0]["attacks"] == 2
    assert report["leaderboard"][0]["country_code"] == "CN"
    assert {t["reason"] for t in report["types"]} == \
        {"scanner", "ip_blacklist", "cc"}

    status = client.get("/api/waf/status", headers=auth_headers).json()
    assert status["log_available"] is True
    assert status["requests_today"] == 5
    assert status["interceptions_today"] == 3


def test_blockade_actions_and_clear_log(client, auth_headers, waf_env):
    _write_log(waf_env, [_log_row(1, reason="scanner", status=403)])
    resp = client.post("/api/waf/blockade/block-ip",
                       json={"ip": "203.0.113.77"}, headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["ok"] is True
    # Idempotent.
    resp = client.post("/api/waf/blockade/block-ip",
                       json={"ip": "203.0.113.77"}, headers=auth_headers)
    assert resp.status_code == 200
    items = client.get("/api/waf/lists/ip-blacklist",
                       headers=auth_headers).json()["items"]
    assert len(items) == 1
    resp = client.post("/api/waf/blockade/white-url",
                       json={"url": "/api/health"}, headers=auth_headers)
    assert resp.status_code == 200
    assert client.post("/api/waf/blockade/block-ip",
                       json={"ip": "bogus"},
                       headers=auth_headers).status_code == 400
    resp = client.post("/api/waf/blockade/clear-log", headers=auth_headers)
    assert resp.json()["ok"] is True
    assert (waf_env["dir"] / "waf-access.log").read_text() == ""


def test_custom_and_traffic_hits_derived_from_log(
        client, auth_headers, waf_env):
    client.post("/api/waf/custom", json={
        "name": "admin-uri",
        "conditions": [{"field": "uri", "operator": "contains",
                        "value": "/admin"}],
        "action_status": 403}, headers=auth_headers)
    client.post("/api/waf/traffic", json={
        "name": "login", "url_pattern": "/api/auth/login",
        "rate_per_sec": 5}, headers=auth_headers)
    _write_log(waf_env, [
        _log_row(1, uri="/admin/panel", status=403, reason="custom"),
        _log_row(2, uri="/admin/users", status=403, reason="custom"),
        _log_row(3, uri="/other", status=403, reason="custom"),
        _log_row(4, uri="/api/auth/login", status=503,
                 limit_status="REJECTED"),
        _log_row(5, uri="/api/auth/login", status=200,
                 limit_status="PASSED"),
    ])
    custom = client.get("/api/waf/custom", headers=auth_headers).json()
    assert custom["items"][0]["hits"] == 2
    traffic = client.get("/api/waf/traffic", headers=auth_headers).json()
    assert traffic["items"][0]["hits"] == 1


# ---------------------------------------------------------------------------
# Auto-ban, export/import/restore, worker guard
# ---------------------------------------------------------------------------

def test_auto_ban_threshold_whitelist_and_prune(
        client, auth_headers, waf_env):
    client.put("/api/waf/settings",
               json={"request_defense_threshold": 3},
               headers=auth_headers)
    client.post("/api/waf/lists/ip-whitelist",
                json={"value": "198.51.100.50"}, headers=auth_headers)
    _write_log(waf_env, [
        _log_row(1, ip="203.0.113.66", reason="scanner", status=403),
        _log_row(2, ip="203.0.113.66", reason="sqli", status=403),
        _log_row(3, ip="203.0.113.66", reason="xss", status=403),
        _log_row(1, ip="198.51.100.50", reason="scanner", status=403),
        _log_row(2, ip="198.51.100.50", reason="scanner", status=403),
        _log_row(3, ip="198.51.100.50", reason="scanner", status=403),
        _log_row(30, ip="192.0.2.9", reason="scanner", status=403),
        _log_row(31, ip="192.0.2.9", reason="scanner", status=403),
        _log_row(32, ip="192.0.2.9", reason="scanner", status=403),
    ])
    db = _db()
    try:
        result = waf_service.auto_ban_once(
            db, runner=lambda *a, **k: object())
        assert result["banned"] == ["203.0.113.66"]
        assert result["apply"]["ok"] is True
        # Second cycle: already banned, no duplicate.
        result = waf_service.auto_ban_once(
            db, runner=lambda *a, **k: object())
        assert result["banned"] == []
        entries = waf_service.list_entries(db, "ip-blacklist")
        assert len(entries) == 1
        assert entries[0].expires_at is not None
        # Expire it: prune removes it and re-applies.
        entries[0].expires_at = datetime.now(UTC).replace(tzinfo=None) \
            - timedelta(minutes=1)
        db.commit()
        result = waf_service.auto_ban_once(
            db, runner=lambda *a, **k: object())
        assert result["pruned"] == 1
        # The still-recent blocks re-ban it in the same cycle.
        assert result["banned"] == ["203.0.113.66"]
    finally:
        db.close()


def test_export_import_restore_roundtrip(client, auth_headers):
    client.post("/api/waf/lists/ip-blacklist",
                json={"value": "203.0.113.1", "remarks": "bad"},
                headers=auth_headers)
    client.post("/api/waf/region", json={"country_code": "BR"},
                headers=auth_headers)
    client.put("/api/waf/settings", json={"cc_rate_per_sec": 7},
               headers=auth_headers)
    exported = client.get("/api/waf/export-config",
                          headers=auth_headers).json()["config"]
    assert exported["settings"]["cc_rate_per_sec"] == 7
    assert exported["lists"]["ip-blacklist"][0]["value"] == "203.0.113.1"
    assert exported["region"][0]["country_code"] == "BR"

    resp = client.post("/api/waf/restore-defaults", headers=auth_headers)
    assert resp.json()["ok"] is True
    assert client.get("/api/waf/settings",
                      headers=auth_headers).json()["cc_rate_per_sec"] == 20
    assert client.get("/api/waf/lists/ip-blacklist",
                      headers=auth_headers).json()["items"] == []

    resp = client.post("/api/waf/import-config",
                       json={"config": exported}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert client.get("/api/waf/settings",
                      headers=auth_headers).json()["cc_rate_per_sec"] == 7
    items = client.get("/api/waf/lists/ip-blacklist",
                       headers=auth_headers).json()["items"]
    assert items[0]["remarks"] == "bad"

    # Invalid import: 400 and the existing config is untouched.
    bad = json.loads(json.dumps(exported))
    bad["lists"]["ip-blacklist"] = [{"value": "not-an-ip"}]
    resp = client.post("/api/waf/import-config", json={"config": bad},
                       headers=auth_headers)
    assert resp.status_code == 400
    items = client.get("/api/waf/lists/ip-blacklist",
                      headers=auth_headers).json()["items"]
    assert items[0]["value"] == "203.0.113.1"


def test_worker_never_starts_under_pytest():
    assert "PYTEST_CURRENT_TEST" in os.environ
    assert waf_service.start_waf_worker() is None


def test_validate_helpers_raise_clear_errors():
    with pytest.raises(WafValidationError):
        waf_service.validate_list_entry("ip-blacklist", "bogus", None, None)
    with pytest.raises(WafValidationError):
        waf_service.validate_settings_partial(
            {"cc_status": 418}, waf_service.DEFAULT_SETTINGS)


# ---------------------------------------------------------------------------
# Branding sub_filter (branding-flash fix, 2026-12-23): the served
# static HTML must carry the CONFIGURED name/meta/logo for crawlers
# and first visits, never break nginx, and stay absent for factory
# branding or an nginx without ngx_http_sub_module.
# ---------------------------------------------------------------------------

def _set_branding(**values):
    from services.settings import update_setting

    db = _db()
    try:
        for key, value in values.items():
            update_setting(db, key, value)
    finally:
        db.close()


def _branding_lines(monkeypatch, supported=True):
    monkeypatch.setattr(
        waf_service, "_sub_module_supported", lambda: supported)
    db = _db()
    try:
        return waf_service.branding_sub_filter_lines(db)
    finally:
        db.close()


def test_branding_sub_filter_custom_fa_name_meta_and_logo(
        client, monkeypatch):
    _set_branding(
        site_name_fa="شرکت نمونه",
        site_meta_description="توضیح نمونه برای موتور جستجو",
        logo_url_light="/api/settings/logo/file/abc123.png",
    )
    lines = _branding_lines(monkeypatch)
    joined = "\n".join(lines)
    # Byte-exact factory patterns from the real build output.
    assert ("sub_filter '<title>License Manager Pro</title>' "
            "'<title>شرکت نمونه</title>';") in joined
    assert ('<div class="lmp-boot-name" id="lmp-boot-name">'
            "LicenseManagerPro</div>") in joined
    assert "شرکت نمونه</div>" in joined
    assert ('<meta name="description" content="License Manager Pro - '
            'product license verification and admin panel"/>') in joined
    assert ('<meta name="description" '
            'content="توضیح نمونه برای موتور جستجو"/>') in joined
    assert '<meta property="og:title" content="شرکت نمونه"/>' in joined
    assert ('<meta property="og:description" '
            'content="توضیح نمونه برای موتور جستجو"/>') in joined
    assert '<meta name="twitter:card" content="summary"/>' in joined
    assert "og:url" not in joined and "og:image" not in joined
    assert ('<link rel="icon" type="image/svg+xml" href="/logo.svg"/>'
            in joined)
    assert ('<link rel="icon" '
            'href="/api/settings/logo/file/abc123.png"/>') in joined
    assert ('<img id="lmp-boot-logo" '
            'src="/api/settings/logo/file/abc123.png" alt=""/>') in joined
    # Defaults stay defaults: no sub_filter_once/types overrides.
    assert "sub_filter_once" not in joined
    assert "sub_filter_types" not in joined


def test_branding_sub_filter_factory_branding_emits_nothing(
        client, monkeypatch):
    # Fresh install seeds only factory values.
    assert _branding_lines(monkeypatch) == []
    _set_branding(site_name_fa="لایسنس منیجر پرو",
                  site_name_en="LicenseManagerPro",
                  site_name="License Manager Pro",
                  logo_url="./logo.svg")
    assert _branding_lines(monkeypatch) == []


def test_branding_sub_filter_name_precedence(client, monkeypatch):
    # Custom legacy beats a factory fa name and a custom en name.
    _set_branding(site_name_fa="لایسنس منیجر پرو",
                  site_name="Legacy Custom",
                  site_name_en="English Custom")
    joined = "\n".join(_branding_lines(monkeypatch))
    assert "<title>Legacy Custom</title>" in joined
    # A custom fa name wins over both.
    _set_branding(site_name_fa="نام فارسی")
    joined = "\n".join(_branding_lines(monkeypatch))
    assert "<title>نام فارسی</title>" in joined
    # Meta unset -> falls back to the custom name.
    assert '<meta property="og:description" content="نام فارسی"/>' in joined


def test_branding_sub_filter_meta_only_custom(client, monkeypatch):
    _set_branding(site_meta_description="Only the meta is custom")
    joined = "\n".join(_branding_lines(monkeypatch))
    assert "sub_filter '<title>" not in joined
    assert ('<meta name="description" '
            'content="Only the meta is custom"/>') in joined
    assert ('<meta property="og:title" '
            'content="License Manager Pro"/>') in joined


def test_branding_sub_filter_hostile_name_is_escaped(client, monkeypatch):
    hostile = '"><script>alert(1)</script>$x;{}\\#\'`'
    _set_branding(site_name_fa=hostile,
                  site_meta_description=hostile)
    lines = _branding_lines(monkeypatch)
    joined = "\n".join(lines)
    # Nothing raw that could break the quoted nginx string, start a
    # variable/comment, or inject markup.
    assert "<script>" not in joined
    assert "$x" not in joined
    for line in lines:
        # Exactly the two quoted strings + terminating semicolon:
        # the replacement carries no raw single quote or $.
        assert line.count("'") == 4, line
        assert "$" not in line, line
    assert ("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"
            "&#36;x&#59;&#123;&#125;&#92;&#35;&#x27;&#96;") in joined


def test_branding_sub_filter_logo_rules(client, monkeypatch):
    # data: logo (legacy stored) is never baked into served HTML.
    _set_branding(logo_url_light="data:image/png;base64,iVBORw0KGgo=")
    assert _branding_lines(monkeypatch) == []
    # http: and protocol-relative are refused too.
    _set_branding(logo_url_light="http://cdn.example.com/logo.png")
    assert _branding_lines(monkeypatch) == []
    _set_branding(logo_url_light="//cdn.example.com/logo.png")
    assert _branding_lines(monkeypatch) == []
    # https is accepted; & is HTML-escaped in the attribute.
    _set_branding(logo_url_light="https://cdn.example.com/l.png?a=1&b=2")
    joined = "\n".join(_branding_lines(monkeypatch))
    assert ('<link rel="icon" '
            'href="https://cdn.example.com/l.png?a=1&amp;b=2"/>') in joined
    # Light unset -> legacy shared logo (frontend resolve order).
    _set_branding(logo_url_light="",
                  logo_url="/api/settings/logo/file/legacy.png")
    joined = "\n".join(_branding_lines(monkeypatch))
    assert "legacy.png" in joined


def test_branding_sub_filter_omitted_without_sub_module(
        client, monkeypatch):
    _set_branding(site_name_fa="شرکت نمونه")
    assert _branding_lines(monkeypatch, supported=False) == []


def test_sub_module_probe_parses_nginx_v_and_fails_open(monkeypatch):
    import types

    monkeypatch.setattr(waf_service, "_sub_probe_cache", None)
    monkeypatch.setattr(
        waf_service, "run_command",
        lambda argv, timeout=10, sudo=False: types.SimpleNamespace(
            stdout="",
            stderr="nginx version: nginx/1.28.0\nconfigure arguments: "
                   "--with-http_sub_module --with-http_ssl_module"))
    assert waf_service._sub_module_supported() is True
    # Positive result is cached: a later failing probe is not run.
    def boom(argv, timeout=10, sudo=False):
        raise AssertionError("probe must be cached")
    monkeypatch.setattr(waf_service, "run_command", boom)
    assert waf_service._sub_module_supported() is True

    monkeypatch.setattr(waf_service, "_sub_probe_cache", None)
    monkeypatch.setattr(
        waf_service, "run_command",
        lambda argv, timeout=10, sudo=False: types.SimpleNamespace(
            stdout="", stderr="configure arguments: --with-http_ssl_module"))
    assert waf_service._sub_module_supported() is False

    monkeypatch.setattr(waf_service, "_sub_probe_cache", None)
    def missing(argv, timeout=10, sudo=False):
        raise CommandError("command not found: nginx")
    monkeypatch.setattr(waf_service, "run_command", missing)
    assert waf_service._sub_module_supported() is False
    monkeypatch.setattr(waf_service, "_sub_probe_cache", None)


def test_apply_retries_without_branding_when_nginx_t_refuses(
        client, waf_env, monkeypatch):
    _set_branding(site_name_fa="شرکت نمونه")
    monkeypatch.setattr(
        waf_service, "_sub_module_supported", lambda: True)
    calls = []

    def runner(argv, timeout=10, sudo=False):
        calls.append(list(argv))
        if argv[1:] == ["-t"] and calls.count(argv) == 1:
            raise CommandError(
                "nginx exited 1", returncode=1,
                stderr='unknown directive "sub_filter"')
        return object()

    db = _db()
    try:
        result = waf_service.apply_config(db, runner=runner)
    finally:
        db.close()
    assert result == {"ok": True, "error": None}
    server_conf = (waf_env["dir"] / "waf-server.conf").read_text()
    assert "sub_filter" not in server_conf
    # -t (refused) -> -t (without branding) -> reload.
    assert [c[1:] for c in calls] == [["-t"], ["-t"], ["reload", "nginx"]]


def test_startup_sync_includes_branding_lines(client, waf_env, monkeypatch):
    _set_branding(site_name_fa="شرکت نمونه")
    monkeypatch.setattr(
        waf_service, "_sub_module_supported", lambda: True)
    result = waf_service.startup_sync()
    assert result is not None and result["ok"] is True
    server_conf = (waf_env["dir"] / "waf-server.conf").read_text()
    assert "sub_filter '<title>License Manager Pro</title>'" in server_conf
    assert "شرکت نمونه" in server_conf


def test_settings_put_branding_key_schedules_regeneration(
        client, auth_headers, monkeypatch):
    scheduled = []
    monkeypatch.setattr(
        waf_service, "schedule_branding_apply",
        lambda: scheduled.append(True))
    resp = client.put("/api/settings/site_name_fa",
                      json={"key": "site_name_fa", "value": "شرکت نمونه"},
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert scheduled == [True]
    # A non-branding key does not schedule anything.
    resp = client.put("/api/settings/panel_domain",
                      json={"key": "panel_domain", "value": ""},
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert scheduled == [True]


def test_branding_apply_debounce_coalesces(monkeypatch):
    import time as time_module

    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    applied = []
    monkeypatch.setattr(
        waf_service, "_apply_branding_config",
        lambda: applied.append(True))
    monkeypatch.setattr(waf_service, "_branding_apply_timer", None)
    for _ in range(3):
        assert waf_service.schedule_branding_apply(delay=0.05) is True
    time_module.sleep(0.3)
    assert applied == [True]
