"""Analytics + SEO round: UA detection, search-term extraction, GA
gating, GSC parsing, privacy (no raw human IP), permissions."""
import json
from datetime import timedelta

from database import SessionLocal, utcnow
from models import AnalyticsEvent
from services import analytics as svc

GOOGLEBOT_UA = (
    "Mozilla/5.0 (compatible; Googlebot/2.1; "
    "+http://www.google.com/bot.html)"
)
HUMAN_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)


def test_detect_bot_known_engines():
    assert svc.detect_bot(GOOGLEBOT_UA) == "Googlebot"
    assert svc.detect_bot("Mozilla/5.0 (compatible; bingbot/2.0)") == "Bingbot"
    assert svc.detect_bot("Mozilla/5.0 (compatible; YandexBot/3.0)") == "YandexBot"
    assert svc.detect_bot("DuckDuckBot/1.1") == "DuckDuckBot"
    assert svc.detect_bot("Mozilla/5.0 (compatible; Baiduspider/2.0)") == "Baiduspider"
    assert svc.detect_bot("Mozilla/5.0 (compatible; Applebot/0.1)") == "Applebot"
    assert svc.detect_bot("Mozilla/5.0 (compatible; GPTBot/1.2)") == "GPTBot"
    assert svc.detect_bot("ClaudeBot/1.0") == "ClaudeBot"
    assert svc.detect_bot("SomeRandomCrawler/9") == "Other bot"
    assert svc.detect_bot(HUMAN_UA) is None
    assert svc.detect_bot("") is None
    assert svc.detect_bot(None) is None


def test_extract_search_terms():
    engine, term = svc.extract_search("https://www.google.com/search?q=whmcs+module")
    assert engine == "Google" and term == "whmcs module"
    # Google normally strips the term: engine known, term honestly None.
    engine, term = svc.extract_search("https://www.google.com/")
    assert engine == "Google" and term is None
    engine, term = svc.extract_search("https://www.bing.com/search?q=licence")
    assert engine == "Bing" and term == "licence"
    engine, term = svc.extract_search("https://yandex.ru/search/?text=%D0%BB%D0%B8%D1%86")
    assert engine == "Yandex" and term
    engine, term = svc.extract_search("https://duckduckgo.com/?q=panel")
    assert engine == "DuckDuckGo" and term == "panel"
    assert svc.extract_search("https://example.com/blog") == (None, None)
    assert svc.extract_search(None) == (None, None)
    assert svc.extract_search("not a url") == (None, None)


def test_visitor_hash_daily_salt_and_no_raw_ip(client):
    db = SessionLocal()
    try:
        event = svc.record_event(
            db, path="/", referrer="https://www.google.com/search?q=x",
            user_agent=HUMAN_UA, ip="203.0.113.7",
        )
        assert event is not None
        assert event.is_bot is False
        assert event.bot_ip is None  # raw human IP never stored
        assert "203.0.113.7" not in event.visitor_hash
        assert event.search_engine == "Google" and event.search_term == "x"
        # Same visitor same day -> same hash; another day -> different.
        assert svc.visitor_hash("203.0.113.7", HUMAN_UA, "2026-12-16") == \
            svc.visitor_hash("203.0.113.7", HUMAN_UA, "2026-12-16")
        assert svc.visitor_hash("203.0.113.7", HUMAN_UA, "2026-12-16") != \
            svc.visitor_hash("203.0.113.7", HUMAN_UA, "2026-12-17")
        # Bot event keeps its IP.
        bot = svc.record_event(
            db, path="/magazine/post", user_agent=GOOGLEBOT_UA,
            ip="66.249.66.1",
        )
        assert bot.is_bot and bot.bot_name == "Googlebot"
        assert bot.bot_ip == "66.249.66.1"
        # Non-pageview paths are rejected.
        assert svc.record_event(db, path="/admin/dashboard",
                                user_agent=HUMAN_UA, ip="1.2.3.4") is None
        assert svc.record_event(db, path="/assets/app.js",
                                user_agent=HUMAN_UA, ip="1.2.3.4") is None
    finally:
        db.close()


def test_access_log_parse():
    line = (
        '66.249.66.1 - - [16/Dec/2026:10:00:00 +0330] '
        '"GET /magazine/hello HTTP/1.1" 200 1234 '
        '"https://www.google.com/" "' + GOOGLEBOT_UA + '"'
    )
    parsed = svc.parse_access_log_line(line)
    assert parsed["ip"] == "66.249.66.1"
    assert parsed["path"] == "/magazine/hello"
    assert parsed["status"] == 200
    assert svc.parse_access_log_line("garbage") is None


def test_ga_settings_gating(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    # No ID: public config carries nothing to inject.
    resp = client.get("/api/public/analytics/config")
    assert resp.status_code == 200
    assert resp.json()["ga_measurement_id"] == ""
    # Invalid ID rejected.
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"ga_measurement_id": "UA-12345"})
    assert resp.status_code == 400
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"ga_measurement_id": "g-abc123xyz",
                            "ga_consent_enabled": True,
                            "ga_ip_anonymize": True,
                            "retention_days": 30})
    assert resp.status_code == 200, resp.text
    assert resp.json()["ga_measurement_id"] == "G-ABC123XYZ"
    resp = client.get("/api/public/analytics/config")
    assert resp.json() == {
        "ga_measurement_id": "G-ABC123XYZ",
        "gtm_container_id": "",
        "consent_enabled": True,
        "ip_anonymize": True,
        "clarity_project_id": "",
        "matomo_url": "",
        "matomo_site_id": "",
    }
    # Generic settings API must not expose or accept the GSC secret.
    resp = client.put("/api/settings/gsc_service_account_json",
                      headers=headers,
                      json={"key": "gsc_service_account_json", "value": "{}"})
    assert resp.status_code == 400
    resp = client.get("/api/settings", headers=headers)
    assert "gsc_service_account_json" not in resp.json()


def test_gtm_settings_gating(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    # No container: public config carries nothing to inject.
    resp = client.get("/api/public/analytics/config")
    assert resp.json()["gtm_container_id"] == ""
    # Invalid container IDs rejected (wrong prefix / too short / junk).
    for bad in ("G-ABC123XYZ", "GTM-AB", "GTM-abc-123", "GTM_ABC1234"):
        resp = client.put("/api/analytics/settings", headers=headers,
                          json={"gtm_container_id": bad})
        assert resp.status_code == 400, bad
    # Valid ID is normalized to upper case and exposed publicly.
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"gtm_container_id": "gtm-abc1234"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["gtm_container_id"] == "GTM-ABC1234"
    resp = client.get("/api/public/analytics/config")
    assert resp.json()["gtm_container_id"] == "GTM-ABC1234"
    # Generic settings API must not accept it (typed endpoint only).
    resp = client.put("/api/settings/gtm_container_id", headers=headers,
                      json={"key": "gtm_container_id", "value": "GTM-HACK123"})
    assert resp.status_code == 400
    # Clearing works.
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"gtm_container_id": ""})
    assert resp.status_code == 200
    assert resp.json()["gtm_container_id"] == ""


def test_gsc_not_configured_and_key_never_returned(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    resp = client.get("/api/analytics/gsc", headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {"configured": False, "rows": [], "site_url": ""}

    key = {
        "type": "service_account",
        "client_email": "gsc@example.iam.gserviceaccount.com",
        "private_key": "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n",
    }
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "gsc_site_url": "https://example.com/",
        "gsc_service_account_json": json.dumps(key),
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()["gsc_configured"] is True
    assert "FAKE" not in resp.text
    resp = client.get("/api/analytics/settings", headers=headers)
    assert "private_key" not in resp.text and "FAKE" not in resp.text
    resp = client.get("/api/settings", headers=headers)
    assert "FAKE" not in resp.text
    # Bad key shape rejected.
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"gsc_service_account_json": '{"type":"user"}'})
    assert resp.status_code == 400


def test_parse_gsc_rows():
    payload = {"rows": [
        {"keys": ["whmcs module"], "clicks": 12, "impressions": 300,
         "ctr": 0.04, "position": 5.2},
        {"keys": [], "clicks": 1},
    ]}
    rows = svc.parse_gsc_rows(payload)
    assert rows[0] == {"query": "whmcs module", "clicks": 12.0,
                       "impressions": 300.0, "ctr": 0.04, "position": 5.2}
    assert rows[1]["query"] == "" and rows[1]["impressions"] == 0.0
    assert svc.parse_gsc_rows({}) == []


def test_collect_and_summary(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    resp = client.post(
        "/api/public/analytics/collect",
        json={"path": "/",
              "referrer": "https://www.bing.com/search?q=panel"},
        headers={"User-Agent": HUMAN_UA},
    )
    assert resp.status_code == 204
    resp = client.post(
        "/api/public/analytics/collect",
        json={"path": "/magazine/hello"},
        headers={"User-Agent": GOOGLEBOT_UA},
    )
    assert resp.status_code == 204
    resp = client.get("/api/analytics/summary?days=7", headers=headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["totals"]["pageviews"] == 1
    assert data["totals"]["bot_visits"] == 1
    assert data["search_terms"] == [{"label": "panel", "count": 1}]
    assert data["crawlers"][0]["name"] == "Googlebot"
    assert len(data["trend"]) == 7


def test_summary_requires_permission(client):
    # A fresh non-admin (viewer) has no analytics:read by default.
    client.post("/api/auth/register",
                json={"email": "admin@example.com", "password": "adminpass123"})
    login = client.post("/api/auth/login",
                        json={"email": "admin@example.com",
                              "password": "adminpass123"})
    admin = {"Authorization": f"Bearer {login.json()['access_token']}"}
    created = client.post("/api/users", headers=admin, json={
        "email": "viewer@example.com", "password": "viewerpass123",
        "role": "viewer",
    })
    assert created.status_code in (200, 201), created.text
    login = client.post("/api/auth/login",
                        json={"email": "viewer@example.com",
                              "password": "viewerpass123"})
    viewer = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/analytics/summary", headers=viewer).status_code == 403
    assert client.get("/api/analytics/settings", headers=viewer).status_code == 403
    assert client.get("/api/analytics/summary").status_code == 401


def test_retention_purge(client):
    db = SessionLocal()
    try:
        old = AnalyticsEvent(
            created_at=utcnow() - timedelta(days=200), path="/",
            status=200, is_bot=False, visitor_hash="x" * 64,
        )
        db.add(old)
        db.commit()
        assert svc.purge_expired(db, retention_days=90) == 1
        assert db.query(AnalyticsEvent).count() == 0
    finally:
        db.close()


def test_secret_encryption_roundtrip():
    stored = svc.encrypt_secret('{"private_key": "FAKE"}')
    assert stored.startswith("enc:v1:")
    assert "FAKE" not in stored
    assert svc.decrypt_secret(stored) == '{"private_key": "FAKE"}'
    assert svc.decrypt_secret("") == ""
    assert svc.decrypt_secret('{"legacy": true}') == '{"legacy": true}'


def test_parse_ga4_report():
    payload = {
        "dimensionHeaders": [{"name": "dateRange"}, {"name": "sessionSourceMedium"}],
        "metricHeaders": [{"name": "sessions"}, {"name": "engagementRate"}],
        "rows": [{
            "dimensionValues": [{"value": "current"}, {"value": "google / organic"}],
            "metricValues": [{"value": "42"}, {"value": "0.61"}],
        }],
    }
    rows = svc.parse_ga4_report(payload)
    assert rows == [{"dateRange": "current",
                     "sessionSourceMedium": "google / organic",
                     "sessions": 42.0, "engagementRate": 0.61}]
    assert svc.parse_ga4_report({}) == []
    assert svc.normalize_ga4_property_id("properties/123456789") == "123456789"
    assert svc.normalize_ga4_property_id("G-ABC123") == ""


def test_ga4_not_configured_and_key_encrypted(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    resp = client.get("/api/analytics/ga4/report", headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {"configured": False, "code": "missing_both",
                           "missing": ["ga4_property_id",
                                       "ga4_service_account_json"]}
    resp = client.get("/api/analytics/ga4/realtime", headers=headers)
    assert resp.json()["configured"] is False
    assert resp.json()["code"] == "missing_both"

    key = {
        "type": "service_account",
        "client_email": "ga4-reader@proj.iam.gserviceaccount.com",
        "private_key": "-----BEGIN PRIVATE KEY-----\nFAKEGA4\n-----END PRIVATE KEY-----\n",
    }
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_property_id": "properties/123456789",
        "ga4_service_account_json": json.dumps(key),
    })
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ga4_property_id"] == "123456789"
    assert body["ga4_configured"] is True
    assert body["ga4_key_masked"] == "ga4***@proj.iam.gserviceaccount.com"
    assert "FAKEGA4" not in resp.text
    # Stored encrypted, never plaintext in the DB.
    db = SessionLocal()
    try:
        from services.settings import get_setting_default
        stored = get_setting_default(db, "ga4_service_account_json", "")
        assert stored.startswith("enc:v1:") and "FAKEGA4" not in stored
    finally:
        db.close()
    resp = client.get("/api/settings", headers=headers)
    assert "FAKEGA4" not in resp.text
    assert "ga4_service_account_json" not in resp.json()


_FAKE_KEY = {
    "type": "service_account",
    "client_email": "ga4-reader@proj.iam.gserviceaccount.com",
    "private_key": "-----BEGIN PRIVATE KEY-----\nFAKEGA4\n-----END PRIVATE KEY-----\n",
}


def _reset_ga4(client, headers):
    client.put("/api/analytics/settings", headers=headers, json={
        "ga4_property_id": "", "ga4_service_account_json": "__CLEAR__",
        "ga_measurement_id": ""})


def test_ga4_test_names_exact_missing_field(client, admin_token):
    """«وارد کردم کد رو»: never a generic not-connected — the exact
    missing field is named at each stage."""
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.post("/api/analytics/ga4/test", headers=headers)
    assert resp.status_code == 409
    detail = resp.json()["detail"]
    assert detail["code"] == "missing_both"
    assert detail["missing"] == ["ga4_property_id",
                                  "ga4_service_account_json"]
    assert detail["auth_method"] == "" and detail["diagnostic"] == ""
    # Property only -> key named.
    client.put("/api/analytics/settings", headers=headers,
               json={"ga4_property_id": "123456789"})
    resp = client.post("/api/analytics/ga4/test", headers=headers)
    detail = resp.json()["detail"]
    assert detail["code"] == "missing_service_account_key"
    assert detail["missing"] == ["ga4_service_account_json"]
    assert detail["auth_method"] == ""
    # Key only -> property named; saved status shows masked email.
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_service_account_json": json.dumps(_FAKE_KEY)})
    assert resp.json()["ga4_key_masked"] == "ga4***@proj.iam.gserviceaccount.com"
    assert resp.json()["ga4_setup"]["status"] == "missing_property_id"
    resp = client.post("/api/analytics/ga4/test", headers=headers)
    detail = resp.json()["detail"]
    assert detail["code"] == "missing_property_id"
    assert detail["missing"] == ["ga4_property_id"]
    assert detail["auth_method"] == ""
    _reset_ga4(client, headers)


def test_ga4_save_then_test_reads_same_values(client, admin_token, monkeypatch):
    """Save property + pasted key, then test-connection (Google
    mocked) must read exactly those saved values."""
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_property_id": "123456789",
        "ga4_service_account_json": json.dumps(_FAKE_KEY),
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()["ga4_setup"]["status"] == "ready"

    seen = {}

    def fake_token(service_account, scope):
        seen["email"] = service_account["client_email"]
        return "fake-token"

    class FakeResponse:
        status_code = 200
        def json(self): return {"rows": []}

    class FakeClient:
        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, headers=None, json=None):
            seen["url"] = url
            seen["auth"] = headers["Authorization"]
            return FakeResponse()

    monkeypatch.setattr(svc, "_google_access_token", fake_token)
    monkeypatch.setattr("httpx.Client", FakeClient)
    resp = client.post("/api/analytics/ga4/test", headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": True, "property_id": "123456789",
                           "auth_method": "service_account"}
    assert seen["email"] == "ga4-reader@proj.iam.gserviceaccount.com"
    assert seen["url"].endswith("/properties/123456789:runReport")
    assert seen["auth"] == "Bearer fake-token"
    _reset_ga4(client, headers)


def test_measurement_id_in_property_field_is_moved(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga_measurement_id": "",
        "ga4_property_id": "G-ABC123XYZ",
        "ga4_service_account_json": json.dumps(_FAKE_KEY),
    })
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["warnings"] == ["measurement_id_moved"]
    assert body["ga_measurement_id"] == "G-ABC123XYZ"
    assert body["ga4_property_id"] == ""  # numeric ID still needed
    assert body["ga4_configured"] is True  # key saved in same request
    resp = client.post("/api/analytics/ga4/test", headers=headers)
    assert resp.json()["detail"]["code"] == "missing_property_id"
    _reset_ga4(client, headers)


def test_settings_validate_all_before_writing(client, admin_token):
    """One bad field must not half-save the rest (old bug: fields
    before the bad one saved, the key after it silently did not)."""
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga_measurement_id": "G-ABC123XYZ",
        "ga4_property_id": "not-a-number",
        "ga4_service_account_json": json.dumps(_FAKE_KEY),
    })
    assert resp.status_code == 400
    assert resp.json()["detail"] == {
        "code": "invalid_ga4_property_id", "field": "ga4_property_id"}
    resp = client.get("/api/analytics/settings", headers=headers)
    assert resp.json()["ga_measurement_id"] == ""
    assert resp.json()["ga4_configured"] is False
    # Bad key JSON names the exact field too.
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_service_account_json": "not json"})
    assert resp.status_code == 400
    assert resp.json()["detail"] == {
        "code": "invalid_service_account_json",
        "field": "ga4_service_account_json"}
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_service_account_json": json.dumps({"type": "authorized_user"})})
    assert resp.json()["detail"]["code"] == "incomplete_service_account_json"
    _reset_ga4(client, headers)


def test_bot_verification_background_and_cache(client, monkeypatch):
    """Request path never resolves: cache miss -> None + enqueue;
    background worker fills DB cache + backfills events."""
    monkeypatch.setenv("LMP_ENABLE_BOT_VERIFY_IN_TESTS", "1")
    monkeypatch.setattr(
        svc, "_reverse_dns_lookup",
        lambda ip, bot: (True, "crawl-66-249-66-1.googlebot.com"))
    db = SessionLocal()
    try:
        event = svc.record_event(db, path="/", user_agent=GOOGLEBOT_UA,
                                 ip="66.249.66.1")
        assert event.bot_verified is None  # not resolved inline
        # Wait for the background worker to cache + backfill.
        import time as _time
        for _ in range(50):
            db.expire_all()
            row = db.query(AnalyticsEvent).filter_by(id=event.id).first()
            if row.bot_verified is True:
                break
            _time.sleep(0.1)
        assert row.bot_verified is True
        # Second visit reads the DB cache synchronously.
        event2 = svc.record_event(db, path="/magazine", user_agent=GOOGLEBOT_UA,
                                  ip="66.249.66.1")
        assert event2.bot_verified is True
    finally:
        db.close()


def test_oauth_alternative_connect_and_reports(client, admin_token, monkeypatch):
    """OAuth path: no service-account email needed (GA4 UI bug)."""
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_property_id": "123456789",
        "google_oauth_client_id": "abc.apps.googleusercontent.com",
        "google_oauth_client_secret": "shh-secret",
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()["google_oauth_secret_configured"] is True
    assert "shh-secret" not in resp.text
    resp = client.post("/api/analytics/oauth/start", headers=headers,
                       json={"redirect_uri": "https://example.com/admin/analytics/"})
    assert resp.status_code == 200, resp.text
    from urllib.parse import parse_qs, urlparse
    query = parse_qs(urlparse(resp.json()["auth_url"]).query)
    assert "analytics.readonly" in query["scope"][0]
    assert "webmasters.readonly" in query["scope"][0]
    state = query["state"][0]

    class FakeResp:
        status_code = 200
        def __init__(self, payload): self._p = payload
        def json(self): return self._p

    class FakeClient:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def post(self, url, data=None, json=None, **k):
            if ":runReport" in url:
                return FakeResp({"rows": []})
            if data.get("grant_type") == "authorization_code":
                return FakeResp({"refresh_token": "refresh-xyz",
                                 "access_token": "access-1"})
            assert data.get("grant_type") == "refresh_token"
            assert data.get("refresh_token") == "refresh-xyz"
            return FakeResp({"access_token": "access-2"})
        def get(self, url, headers=None, **k):
            if "userinfo" in url:
                return FakeResp({"email": "reza@example.com"})
            return FakeResp({"name": "metadata"})

    import httpx
    monkeypatch.setattr(httpx, "Client", FakeClient)
    resp = client.post("/api/analytics/oauth/callback", headers=headers,
                       json={"code": "code-1", "state": state})
    assert resp.status_code == 200, resp.text
    assert resp.json()["connected"] is True
    assert "refresh-xyz" not in resp.text
    # State is single-use.
    resp = client.post("/api/analytics/oauth/callback", headers=headers,
                       json={"code": "code-1", "state": state})
    assert resp.status_code == 409
    # Setup ready via OAuth alone; test connection uses refresh token.
    resp = client.get("/api/analytics/settings", headers=headers)
    assert resp.json()["ga4_setup"]["status"] == "ready"
    assert resp.json()["ga4_setup"]["auth_method"] == "oauth"
    resp = client.post("/api/analytics/ga4/test", headers=headers, json={})
    assert resp.status_code == 200, resp.text
    resp = client.post("/api/analytics/oauth/disconnect", headers=headers, json={})
    assert resp.json()["connected"] is False
    _reset_ga4(client, headers)


def test_oauth_wins_over_stored_service_account(client, admin_token, monkeypatch):
    """Reza: OAuth connected but a stored SA key shadowed it."""
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    resp = client.put("/api/analytics/settings", headers=headers, json={
        "ga4_property_id": "123456789",
        "ga4_service_account_json": json.dumps(_FAKE_KEY),
        "google_oauth_client_id": "abc.apps.googleusercontent.com",
        "google_oauth_client_secret": "shh-secret",
    })
    assert resp.status_code == 200, resp.text

    from services import analytics as svc
    from services.settings import update_setting
    from database import SessionLocal
    db = SessionLocal()
    try:
        update_setting(db, "google_oauth_refresh_token",
                       svc.encrypt_secret("refresh-xyz"))
    finally:
        db.close()

    monkeypatch.setattr(svc, "_oauth_access_token", lambda db: "oauth-token")
    def forbidden_sa(*a, **k):
        raise AssertionError("service account must not shadow OAuth")
    monkeypatch.setattr(svc, "_google_access_token", forbidden_sa)

    class FakeResp:
        status_code = 403
        def json(self): return {}
    class FakeClient:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def post(self, url, headers=None, json=None, **k):
            assert headers["Authorization"] == "Bearer oauth-token"
            return FakeResp()
    import httpx
    monkeypatch.setattr(httpx, "Client", FakeClient)

    resp = client.get("/api/analytics/settings", headers=headers)
    assert resp.json()["ga4_setup"]["auth_method"] == "oauth"
    resp = client.post("/api/analytics/ga4/test", headers=headers, json={})
    assert resp.status_code == 502, resp.text
    assert resp.json()["detail"]["code"] == "permission"
    assert resp.json()["detail"]["auth_method"] == "oauth"
    client.post("/api/analytics/oauth/disconnect", headers=headers, json={})
    _reset_ga4(client, headers)


def test_ga4_property_picker_and_diagnostics(client, admin_token, monkeypatch):
    headers = {"Authorization": f"Bearer {admin_token}"}
    _reset_ga4(client, headers)
    client.put("/api/analytics/settings", headers=headers, json={
        "ga_measurement_id": "G-ABC123XYZ", "ga4_property_id": "111111111",
        "google_oauth_client_id": "abc.apps.googleusercontent.com",
        "google_oauth_client_secret": "shh"})
    from services.settings import update_setting
    db = SessionLocal()
    try:
        update_setting(db, "google_oauth_refresh_token", svc.encrypt_secret("r"))
    finally:
        db.close()
    monkeypatch.setattr(svc, "_oauth_access_token", lambda db: "oauth-token")

    class Resp:
        def __init__(self, code, payload): self.status_code, self._p = code, payload
        def json(self): return self._p
    class FakeClient:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, url, headers=None, params=None):
            if url.endswith("/accountSummaries"):
                return Resp(200, {"accountSummaries": [{
                    "account": "accounts/42", "displayName": "Reza",
                    "propertySummaries": [
                        {"property": "properties/111111111", "displayName": "Other"},
                        {"property": "properties/222222222", "displayName": "mrwhmcs"}]}]})
            if "/properties/222222222/dataStreams" in url:
                return Resp(200, {"dataStreams": [{"name": "properties/222222222/dataStreams/999",
                    "displayName": "Web", "type": "WEB_DATA_STREAM",
                    "webStreamData": {"measurementId": "G-ABC123XYZ",
                                      "defaultUri": "https://mrwhmcs.ir"}}]})
            if "/dataStreams" in url:
                return Resp(200, {"dataStreams": []})
            raise AssertionError(url)
        def post(self, url, headers=None, json=None):
            if ":runReport" in url:
                return Resp(403, {"error": {"code": 403, "status": "PERMISSION_DENIED",
                    "message": "Google Analytics Data API has not been used in project 1 before or it is disabled.",
                    "details": [{"reason": "SERVICE_DISABLED",
                                 "metadata": {"service": "analyticsdata.googleapis.com"}}]}})
            raise AssertionError(url)
    import httpx
    monkeypatch.setattr(httpx, "Client", FakeClient)
    resp = client.get("/api/analytics/ga4/properties", headers=headers)
    assert resp.status_code == 200, resp.text
    props = resp.json()["properties"]
    assert [p["property_id"] for p in props] == ["111111111", "222222222"]
    assert props[1]["measurement_match"] is True
    assert props[1]["streams"][0]["stream_id"] == "999"
    assert svc.classify_ga4_id("G-ABC123XYZ") == "measurement"
    assert svc.classify_ga4_id("999") == "invalid"
    assert svc.classify_ga4_id("222222222") == "property_or_stream"
    resp = client.post("/api/analytics/ga4/test", headers=headers, json={})
    assert resp.status_code == 502, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "api_not_enabled"
    assert detail["google_status"] == "PERMISSION_DENIED"
    assert detail["google_reason"] == "SERVICE_DISABLED"
    assert detail["google_service"] == "analyticsdata.googleapis.com"
    assert detail["http_status"] == 403
    client.post("/api/analytics/oauth/disconnect", headers=headers, json={})
    _reset_ga4(client, headers)


def test_ga4_report_splits_totals_over_10_metrics(monkeypatch):
    """Reza: 400 INVALID_ARGUMENT — 13 totals metrics in one request."""
    monkeypatch.setattr(svc, "_ga4_credentials", lambda db: ("123456789", None))
    monkeypatch.setattr(svc, "_google_token_with_method",
                        lambda *a, **k: ("token", "oauth"))
    svc._GA4_CACHE.clear()
    seen = []

    def fake_post(token, path, body, auth_method=""):
        assert len(body["requests"]) <= 5
        reports = []
        for req in body["requests"]:
            seen.append(req)
            assert len(req["metrics"]) <= 10
            if not req["dimensions"]:
                reports.append({
                    "dimensionHeaders": [{"name": "dateRange"}],
                    "metricHeaders": req["metrics"],
                    "rows": [
                        {"dimensionValues": [{"value": name}],
                         "metricValues": [{"value": "1"}] * len(req["metrics"])}
                        for name in ("current", "previous")],
                })
            else:
                reports.append({"dimensionHeaders": req["dimensions"],
                                "metricHeaders": req["metrics"], "rows": []})
        return {"reports": reports}

    monkeypatch.setattr(svc, "_ga4_post", fake_post)
    result = svc.ga4_report(None, days=7, compare=True)
    totals_metrics = [m for req in seen if not req["dimensions"]
                      for m in req["metrics"]]
    assert len(totals_metrics) == 13
    for name in ("totalUsers", "engagedSessions", "sessionsPerUser",
                 "screenPageViewsPerSession"):
        assert result["totals"][name] == 1
        assert result["totals_previous"][name] == 1
    svc._GA4_CACHE.clear()


# --- Google Trends realtime (4h) + picture proxy ---------------------

_TRENDING_HTML = """
<table>
<tr><th>Trends</th><th>Search volume</th><th>Started</th><th>Breakdown</th></tr>
<tr><td></td>
<td><div class="mZ3RIc">قیمت طلا</div><div>5K+ searches · trending_up Active · 3h ago</div></td>
<td><div>5K+</div><div>arrow_upward 1,000%</div></td>
<td><div>3 hours ago</div><div>trending_up Active</div></td>
<td></td><td></td></tr>
<tr><td></td>
<td><div class="mZ3RIc">حداقل دستمزد</div><div>200+ searches · trending_up Active · 50m ago</div></td>
<td><div>200+</div><div>arrow_upward 400%</div></td>
<td><div>50 minutes ago</div><div>trending_up Active</div></td>
<td></td><td></td></tr>
<tr><td></td>
<td><div class="mZ3RIc">فوتبال</div><div>500+ searches · timelapse Lasting · 2h ago</div></td>
<td><div>500+</div><div>arrow_upward 100%</div></td>
<td><div>2 hours ago</div><div>timelapse Lasting</div></td>
<td></td><td></td></tr>
</table>
"""

_TRENDS_RSS = """<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel>
<item><title>قيمت طلا</title><ht:approx_traffic>1000+</ht:approx_traffic>
<pubDate>Wed, 16 Dec 2026 06:20:00 -0800</pubDate>
<ht:picture>https://encrypted-tbn3.gstatic.com/images?q=tbn:ANd9GcExampleToken_123</ht:picture>
<ht:picture_source>خبرگزاری نمونه</ht:picture_source>
<ht:news_item><ht:news_item_title>خبر طلا</ht:news_item_title>
<ht:news_item_url>https://example.com/gold</ht:news_item_url>
<ht:news_item_source>نمونه</ht:news_item_source></ht:news_item></item>
<item><title>موضوع دیروز</title><ht:approx_traffic>9000+</ht:approx_traffic>
<ht:picture>https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcOtherToken_456</ht:picture></item>
</channel></rss>"""


def test_parse_trending_now_html_realtime_fields():
    items = svc.parse_trending_now_html(_TRENDING_HTML)
    assert [i["title"] for i in items] == ["قیمت طلا", "حداقل دستمزد", "فوتبال"]
    assert items[0]["traffic"] == "5K+" and items[0]["traffic_num"] == 5000
    assert items[0]["growth_percent"] == 1000
    assert items[0]["started_ago_minutes"] == 180 and items[0]["active"] is True
    assert items[1]["started_ago_minutes"] == 50
    assert items[2]["active"] is False  # Lasting, not Active
    assert [i["rank"] for i in items] == [1, 2, 3]
    assert svc.parse_trending_now_html("<html>no table</html>") == []


def test_merge_trends_rss_picture_news_only():
    realtime = svc.parse_trending_now_html(_TRENDING_HTML)
    merged = svc.merge_trends(realtime, svc.parse_trends_rss(_TRENDS_RSS))
    # Arabic ي in the RSS title still matches; realtime volume/age win.
    assert merged[0]["traffic"] == "5K+"
    assert merged[0]["picture"].startswith("https://encrypted-tbn3.gstatic.com/")
    assert merged[0]["news"][0]["title"] == "خبر طلا"
    # Unmatched realtime rows stay picture-less; yesterday's RSS-only
    # topic is NOT appended to the realtime list.
    assert merged[1]["picture"] == "" and merged[1]["news"] == []
    assert "موضوع دیروز" not in [i["title"] for i in merged]


def test_trends_image_url_allowlist():
    good = "https://encrypted-tbn3.gstatic.com/images?q=tbn:ANd9GcExampleToken_123"
    assert svc.validate_trends_image_url(good) == good
    assert svc.validate_trends_image_url(
        "https://encrypted-tbn.gstatic.com/images?q=tbn:ANd9GcExampleToken_123")
    for bad in (
        "http://encrypted-tbn3.gstatic.com/images?q=tbn:ANd9GcExampleToken_123",
        "https://evil.com/images?q=tbn:ANd9GcExampleToken_123",
        "https://encrypted-tbn3.gstatic.com.evil.com/images?q=tbn:ANd9GcExampleToken_123",
        "https://encrypted-tbn3.gstatic.com@evil.com/images?q=tbn:ANd9GcExampleToken_123",
        "https://127.0.0.1/images?q=tbn:ANd9GcExampleToken_123",
        "https://encrypted-tbn3.gstatic.com:8443/images?q=tbn:ANd9GcExampleToken_123",
        "https://encrypted-tbn3.gstatic.com/other?q=tbn:ANd9GcExampleToken_123",
        "https://encrypted-tbn3.gstatic.com/images?q=notatoken",
        "https://encrypted-tbn3.gstatic.com/images",
        "https://encrypted-tbn3.gstatic.com/images?q=tbn:ANd9GcExampleToken_123#x",
        "", None, "not a url",
    ):
        assert svc.validate_trends_image_url(bad) is None, bad


def test_fetch_trends_image_rejects_disallowed_without_network(monkeypatch):
    import httpx
    def boom(*a, **k):
        raise AssertionError("network must not be touched")
    monkeypatch.setattr(httpx, "Client", boom)
    try:
        svc.fetch_trends_image("https://evil.com/images?q=tbn:ANd9GcExampleToken_123")
        raise AssertionError("expected ValueError")
    except ValueError as exc:
        assert str(exc) == "disallowed_image_url"


def test_trends_cache_ttl_is_realtime():
    assert svc._TRENDS_TTL == 60
    assert svc._TRENDS_WINDOW_HOURS == 4


def test_ga4_no_invalid_exits_metric_and_estimate():
    """Reza: 400 Field exits is not a valid metric (Data API)."""
    import inspect
    src = inspect.getsource(svc.ga4_report)
    assert '"exits"' not in src
    assert '"pageReferrer"' in src
    rows = svc.estimate_exit_pages(
        [{"pagePath": "/", "screenPageViews": 100},
         {"pagePath": "/magazine", "screenPageViews": 40}],
        [{"pageReferrer": "https://mrwhmcs.ir/", "screenPageViews": 60},
         {"pageReferrer": "https://www.mrwhmcs.ir/magazine",
          "screenPageViews": 55},
         {"pageReferrer": "https://example.com/", "screenPageViews": 999}],
        site_host="mrwhmcs.ir")
    assert rows[0] == {"pagePath": "/", "exits": 40.0,
                       "screenPageViews": 100.0, "estimated": True}
    assert rows[1]["exits"] == 0.0


def test_gsc_site_url_normalize_and_resolve_domain_property():
    assert svc.normalize_gsc_site_url("https://mrwhmcs.ir") == "https://mrwhmcs.ir/"
    assert svc.normalize_gsc_site_url("mrwhmcs.ir") == "https://mrwhmcs.ir/"
    assert svc.normalize_gsc_site_url("sc-domain:mrwhmcs.ir/") == "sc-domain:mrwhmcs.ir"
    sites = [
        {"site_url": "https://www.mrwhmcs.ir/", "permission_level": "siteOwner"},
        {"site_url": "sc-domain:mrwhmcs.ir", "permission_level": "siteOwner"},
        {"site_url": "sc-domain:other.ir", "permission_level": "siteOwner"},
    ]
    # Domain verified, URL-prefix typed: resolve to the domain property.
    assert svc.resolve_gsc_site("https://mrwhmcs.ir", sites) == "sc-domain:mrwhmcs.ir"
    assert svc.resolve_gsc_site("https://www.mrwhmcs.ir/", sites) == "https://www.mrwhmcs.ir/"
    assert svc.resolve_gsc_site("https://nope.ir/", sites) == ""


class _FakeGscResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload or {}
    def json(self):
        return self._payload


def _gsc_monkeypatch(monkeypatch, configured, query, sites):
    monkeypatch.setattr(svc, "analytics_config",
                        lambda db: {"gsc_site_url": configured})
    monkeypatch.setattr(svc, "get_setting_default", lambda db, k, d="": "")
    monkeypatch.setattr(svc, "decrypt_secret", lambda v: "")
    monkeypatch.setattr(svc, "oauth_connected", lambda db: True)
    monkeypatch.setattr(svc, "_google_token_with_method",
                        lambda db, scope, key: ("tok", "oauth"))
    monkeypatch.setattr(svc, "_gsc_query", query)
    monkeypatch.setattr(svc, "_fetch_gsc_sites",
                        lambda token, method: sites)
    saved = {}
    monkeypatch.setattr(svc, "update_setting",
                        lambda db, k, v: saved.__setitem__(k, v))
    return saved


def test_gsc_report_auto_resolves_domain_property(monkeypatch):
    """Reza: GA tab fixed, Search Console tab «گزارش بارگذاری نشد» —
    domain property verified but https:// identifier configured."""
    calls = []
    def query(token, site_url, start, end):
        calls.append(site_url)
        if site_url.startswith("sc-domain:"):
            return _FakeGscResponse(200, {"rows": [{
                "keys": ["whmcs"], "clicks": 3, "impressions": 10,
                "ctr": 0.3, "position": 2.0}]})
        return _FakeGscResponse(403, {"error": {
            "status": "PERMISSION_DENIED",
            "message": "User does not have sufficient permission for site"}})
    saved = _gsc_monkeypatch(
        monkeypatch, "https://mrwhmcs.ir", query,
        [{"site_url": "sc-domain:mrwhmcs.ir",
          "permission_level": "siteOwner"}])
    result = svc.gsc_report(None, days=28)
    assert result["configured"] is True
    assert result["site_url"] == "sc-domain:mrwhmcs.ir"
    assert result["rows"][0]["query"] == "whmcs"
    assert saved["gsc_site_url"] == "sc-domain:mrwhmcs.ir"
    assert calls == ["https://mrwhmcs.ir/", "sc-domain:mrwhmcs.ir"]


def test_gsc_report_surfaces_exact_google_error(monkeypatch):
    def query(token, site_url, start, end):
        return _FakeGscResponse(403, {"error": {
            "status": "PERMISSION_DENIED",
            "message": "User does not have sufficient permission for site"}})
    _gsc_monkeypatch(
        monkeypatch, "https://mrwhmcs.ir/", query,
        [{"site_url": "sc-domain:other.ir",
          "permission_level": "siteOwner"}])
    try:
        svc.gsc_report(None)
        raise AssertionError("expected Ga4Error")
    except svc.Ga4Error as exc:
        assert exc.code == "gsc_site_not_found"
        assert exc.http_status == 403
        assert "sufficient permission" in exc.google_message
        assert exc.available_sites == ["sc-domain:other.ir"]


def test_gsc_report_api_not_enabled_surfaces(monkeypatch):
    def query(token, site_url, start, end):
        return _FakeGscResponse(403, {"error": {"status": "PERMISSION_DENIED"}})
    _gsc_monkeypatch(monkeypatch, "sc-domain:mrwhmcs.ir", query, [])
    def fetch(token, method):
        raise svc.Ga4Error("api_not_enabled", auth_method=method,
                           google_status="PERMISSION_DENIED",
                           google_reason="SERVICE_DISABLED",
                           google_service="searchconsole.googleapis.com",
                           http_status=403)
    monkeypatch.setattr(svc, "_fetch_gsc_sites", fetch)
    try:
        svc.gsc_report(None)
        raise AssertionError("expected Ga4Error")
    except svc.Ga4Error as exc:
        assert exc.code == "api_not_enabled"
        assert exc.google_service == "searchconsole.googleapis.com"


def test_gsc_endpoint_structured_error_not_generic(client, admin_token, monkeypatch):
    def boom(db, days=28):
        raise svc.Ga4Error("gsc_site_not_found", auth_method="oauth",
                           google_status="PERMISSION_DENIED",
                           google_message="exact google detail",
                           http_status=403,
                           available_sites=["sc-domain:mrwhmcs.ir"],
                           site_url="https://mrwhmcs.ir/")
    monkeypatch.setattr(svc, "gsc_report", boom)
    resp = client.get("/api/analytics/gsc",
                      headers={"Authorization": f"Bearer {admin_token}"})
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["code"] == "gsc_site_not_found"
    assert detail["google_message"] == "exact google detail"
    assert detail["available_sites"] == ["sc-domain:mrwhmcs.ir"]


def test_gsc_endpoint_unexpected_error_is_structured_not_generic(
        client, admin_token, monkeypatch):
    """Reza 2026-12-16: tab showed ONLY «گزارش بارگذاری نشد», no
    detail. A non-Ga4Error used to escape as a plain-string 500
    detail which the UI discarded. It must now come back in the
    structured contract (exception class only, never its message)."""
    def boom(db, days=28):
        raise RuntimeError("secret-bearing message must not leak")
    monkeypatch.setattr(svc, "gsc_report", boom)
    resp = client.get("/api/analytics/gsc",
                      headers={"Authorization": f"Bearer {admin_token}"})
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert isinstance(detail, dict)
    assert detail["code"] == "upstream"
    assert detail["http_status"] == 500
    assert detail["google_message"] == "unexpected RuntimeError"
    assert "secret-bearing" not in resp.text


def test_google_error_details_oauth_token_string_shape():
    """Token endpoint errors are {"error": "invalid_grant", ...} —
    parsing used to AttributeError into the generic 500."""
    resp = _FakeGscResponse(400, {
        "error": "invalid_grant",
        "error_description": "Token has been expired or revoked."})
    detail = svc._google_error_details(resp)
    assert detail["google_status"] == "invalid_grant"
    assert "expired or revoked" in detail["google_message"]
    assert detail["http_status"] == 400
    # Non-JSON / odd shapes never raise either.
    class _Bad:
        status_code = 502
        def json(self):
            raise ValueError("not json")
    assert svc._google_error_details(_Bad())["http_status"] == 502


def test_gsc_malformed_site_url_is_structured_not_valueerror(monkeypatch):
    """Reza 2026-12-16: «500 · unexpected ValueError» in the Search
    Console tab. urlparse().port raises ValueError on a non-numeric
    or out-of-range port and urlparse itself on a broken IPv6
    literal; normalize/_gsc_host let it escape gsc_report. Now the
    identifier is rejected by name, never a bare ValueError."""
    for bad in ("https://mrwhmcs.ir:abc/", "https://mrwhmcs.ir:99999/",
                "mrwhmcs.ir:abc", "https://[::1/"):
        assert svc.normalize_gsc_site_url(bad) == ""
        assert svc._gsc_host(bad) in ("", "mrwhmcs.ir")
        monkeypatch.setattr(svc, "analytics_config",
                            lambda db, b=bad: {"gsc_site_url": b})
        try:
            svc.gsc_report(None)
            raise AssertionError("expected Ga4Error")
        except svc.Ga4Error as exc:
            assert exc.code == "invalid_gsc_site_url"
    # Valid forms unchanged.
    assert svc.normalize_gsc_site_url("https://mrwhmcs.ir:443") == \
        "https://mrwhmcs.ir:443/"
    assert svc.normalize_gsc_site_url("sc-domain:mrwhmcs.ir") == \
        "sc-domain:mrwhmcs.ir"


def test_gsc_malformed_google_payloads_never_raise_valueerror():
    # Rows with non-numeric metrics / odd shapes degrade, not raise.
    rows = svc.parse_gsc_rows({"rows": [
        {"keys": ["whmcs"], "clicks": "x", "impressions": None,
         "ctr": [1], "position": "2.5"},
        "junk", {"keys": "solo", "clicks": 3}]})
    assert rows[0] == {"query": "whmcs", "clicks": 0.0,
                       "impressions": 0.0, "ctr": 0.0, "position": 2.5}
    assert rows[1]["query"] == "solo" and rows[1]["clicks"] == 3.0
    assert svc.parse_gsc_rows(["not-a-dict"]) == []
    # Sites list with junk entries resolves instead of AttributeError.
    assert svc.resolve_gsc_site("https://mrwhmcs.ir", [
        "junk", {"site_url": "sc-domain:mrwhmcs.ir",
                 "permission_level": "siteOwner"}]) == "sc-domain:mrwhmcs.ir"
    # Error detail with a non-integer status never raises ValueError.
    class _Odd:
        status_code = "abc"
        def json(self):
            return {"error": {"status": "PERMISSION_DENIED"}}
    assert svc._google_error_details(_Odd())["http_status"] == 0


def test_gsc_unexpected_valueerror_diagnostic_pinpoints_frame(
        client, admin_token, monkeypatch):
    """Reza 2026-12-16 (again): «500 · unexpected ValueError» with no
    location. The structured error must now carry a safe pinpoint —
    module:function:line of the deepest frame — and still never the
    exception message (secrets/URLs)."""
    def boom(db, days=28):
        raise ValueError("secret-bearing https://example.invalid/?k=1")
    monkeypatch.setattr(svc, "gsc_report", boom)
    resp = client.get("/api/analytics/gsc",
                      headers={"Authorization": f"Bearer {admin_token}"})
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["google_message"] == "unexpected ValueError"
    assert detail["http_status"] == 500
    module, function, line = detail["diagnostic"].rsplit(":", 2)
    assert module.endswith("test_analytics")
    assert function == "boom"
    assert line.isdigit() and int(line) > 0
    assert "secret-bearing" not in resp.text
    assert "example.invalid" not in resp.text


def test_analytics_valueerror_sources_never_raise():
    """Audit 2026-12-16: every reproduced ValueError source in the
    analytics service degrades safely — decrypt (binascii/nonce are
    ValueErrors), surrogate/bytes/int setting values (quote raised
    UnicodeEncodeError), junk Google payload shapes, float-string
    days/minutes."""
    for bad in ("enc:v1:!!!notb64!!!", "enc:v1:aGk=", "enc:v1:"):
        try:
            svc.decrypt_secret(bad)
            raise AssertionError("expected named ValueError")
        except ValueError as exc:
            assert str(exc) == "bad_encrypted_secret"
    assert svc.decrypt_secret(None) == ""
    assert svc.decrypt_secret(b"legacy") == "legacy"
    # Surrogates cleaned so quote() in _gsc_query cannot raise.
    cleaned = svc.normalize_gsc_site_url("https://mrwhmcs.ir/\ud800")
    cleaned.encode("utf-8")  # must not raise
    assert svc.normalize_gsc_site_url(b"https://mrwhmcs.ir/") == \
        "https://mrwhmcs.ir/"
    assert svc.normalize_gsc_site_url(123) == "https://123/"
    assert svc.normalize_gsc_site_url(None) == ""
    assert svc._gsc_host(b"sc-domain:mrwhmcs.ir") == "mrwhmcs.ir"
    assert svc._clean_str(b"\xff\xfe")  # invalid utf-8 -> replacement
    assert svc._safe_days("28.5") == 28
    assert svc._safe_days("junk") == 28
    assert svc._safe_days(None) == 28
    assert svc._safe_int("1.0") == 1
    assert svc.parse_ga4_report({"rows": ["junk"],
                                 "dimensionHeaders": ["x"],
                                 "metricHeaders": [None]}) == []
    assert svc.parse_ga4_report(["junk"]) == []
    assert svc.parse_account_summaries({"accountSummaries": ["junk"]}) == []
    assert svc.parse_account_summaries(None) == []
    # Non-str service-account fields -> bad_key, not TypeError in dumps.
    try:
        svc._google_access_token({"client_email": b"a@b", "private_key": 1},
                                 svc.GSC_SCOPE)
        raise AssertionError("expected Ga4Error")
    except svc.Ga4Error as exc:
        assert exc.code == "bad_key"


# --- Trends filters (4h/24h, active, category, sort) + export --------

_EMBEDDED_HTML = """<script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[
["فوتبال ایران",null,"IR",[1797470000],null,null,10000,null,1000,["فوتبال"],[17],[],"فوتبال ایران"],
["قیمت طلا",null,"IR",[1797460000],[1797475000],null,50000,null,200,["طلا"],[3],[],"قیمت طلا"],
["هواشناسی",null,"IR",[1797479000],null,null,2000,null,500,["آب و هوا"],[20],[],"هواشناسی"]
]], sideChannel: {}});</script>"""


def test_parse_trending_embedded_categories_active_start():
    items = svc.parse_trending_embedded(_EMBEDDED_HTML, now_ts=1797480000)
    assert [i["title"] for i in items] == ["فوتبال ایران", "قیمت طلا", "هواشناسی"]
    assert items[0]["category_ids"] == [17] and items[0]["active"] is True
    assert items[0]["traffic"] == "10K+" and items[0]["growth_percent"] == 1000
    assert items[1]["active"] is False and items[1]["ended_at"]
    assert items[2]["started_ago_minutes"] == 16
    assert svc.parse_trending_embedded("<html>no data</html>") == []
    assert svc.parse_trending_embedded(
        "key: 'ds:0' data:[null,[[broken") == []


def test_apply_trends_filters_active_category_sorts():
    items = svc.parse_trending_embedded(_EMBEDDED_HTML, now_ts=1797480000)
    assert [i["title"] for i in svc.apply_trends_filters(items, True)] == \
        ["فوتبال ایران", "هواشناسی"]
    assert [i["title"] for i in svc.apply_trends_filters(items, False, 17)] == \
        ["فوتبال ایران"]
    assert [i["title"] for i in svc.apply_trends_filters(items, sort="volume")] == \
        ["قیمت طلا", "فوتبال ایران", "هواشناسی"]
    assert [i["title"] for i in svc.apply_trends_filters(items, sort="growth")] == \
        ["فوتبال ایران", "هواشناسی", "قیمت طلا"]
    assert [i["title"] for i in svc.apply_trends_filters(items, sort="start")] == \
        ["هواشناسی", "فوتبال ایران", "قیمت طلا"]
    ranked = svc.apply_trends_filters(items, sort="volume")
    assert [i["rank"] for i in ranked] == [1, 2, 3]
    assert ranked[0]["relevance_rank"] == 2  # Google order preserved
    assert svc.normalize_trends_params(48, 1, 999, "junk") == (4, True, 0, "relevance")
    assert svc.normalize_trends_params(24, 0, 17, "growth") == (24, False, 17, "growth")


def test_trends_cache_per_params_and_separate_windows(monkeypatch):
    svc._TRENDS_CACHE.clear(); svc._TRENDS_POOL_CACHE.clear()
    calls = []
    def fake_pool(hours, now, geo="IR"):
        calls.append((geo, hours))
        items = svc.parse_trending_embedded(_EMBEDDED_HTML, now_ts=1797480000)
        if hours == 24:
            items = items + [dict(items[0], title="ترند ۲۴ ساعته", rank=4,
                                  relevance_rank=4)]
        return {"items": items, "geo": geo,
                "source": f"google-trends-realtime-{hours}h-"
                          f"{svc.trends_geo_slug(geo)}",
                "category_supported": True,
                "fetched_at": "2026-12-17T00:00:00+00:00"}, True
    monkeypatch.setattr(svc, "_fetch_trends_pool", fake_pool)
    a = svc.google_trends_iran(hours=4)
    b = svc.google_trends_iran(hours=4, category=17)
    c = svc.google_trends_iran(hours=24)
    d = svc.google_trends_iran(hours=4)  # exact params -> cache
    e = svc.google_trends_iran(hours=4, geo="US")  # geo is its own pool
    f = svc.google_trends_iran(hours=4, geo="")  # worldwide: unsupported
    # Category switch did not refetch Google; geo/window switches
    # did — worldwide never fetches (no such Trending-now list).
    assert calls == [("IR", 4), ("IR", 24), ("US", 4)]
    assert a["total"] == 3 and b["total"] == 1 and c["total"] == 4
    assert a["geo"] == "IR" and e["geo"] == "US" and f["geo"] == ""
    assert e["source"].endswith("-us")
    assert f["items"] == [] and f["total"] == 0 and f["pool_total"] == 0
    assert f["error"] == "worldwide_trending_unsupported"
    assert f["source"] == \
        "google-trends-trending-now-worldwide-unsupported"
    assert b["category_counts"]["17"] == 1 and b["window_hours"] == 4
    assert d["cached"] is True and d["items"] == a["items"]
    svc._TRENDS_CACHE.clear(); svc._TRENDS_POOL_CACHE.clear()


def _export_fixture(rows=30):
    from services import trends_export as te
    items = [{
        "rank": i + 1, "relevance_rank": i + 1, "title": f"ترند {i + 1}",
        "traffic": "5K+", "traffic_num": 5000, "growth_percent": 100 + i,
        "active": i % 2 == 0, "started_at": "2026-12-17T00:00:00+00:00",
        "started_ago_minutes": i * 10, "ended_at": None,
        "category_ids": [17], "breakdown": ["فوتبال"],
        "news": [{"title": "خبر", "source": "نمونه",
                  "url": "https://example.com"}],
        "picture": ""} for i in range(rows)]
    return te, {"lang": "fa", "keyword": "فوتبال", "range": "1d",
                "trends": {"window_hours": 24, "active_only": False,
                           "category": 17, "sort": "volume",
                           "total": rows, "pool_total": 113,
                           "source": "google-trends-realtime-24h+rss",
                           "fetched_at": "2026-12-17T00:00:00+00:00",
                           "category_counts": {"17": rows}, "items": items},
                "explore": {
                    "timeline": [{"time": 1797400000 + i * 3600,
                                  "label": str(i), "full": f"ساعت {i}",
                                  "value": i} for i in range(40)],
                    "regions": [{"name": "تهران", "value": 100}],
                    "related": [{"query": "فوتبال ایران", "value": 100,
                                 "formatted": "۱۰۰"}],
                    "rising": [{"query": "فوتبال زنده", "value": 900,
                                "formatted": "افزایش"}],
                    "topics": []}}


def test_trends_export_xlsx_complete_rtl_vazirmatn_pagination():
    import io, zipfile
    te, data = _export_fixture()
    z = zipfile.ZipFile(io.BytesIO(te.build_xlsx(data)))
    assert z.testzip() is None
    styles = z.read("xl/styles.xml").decode()
    assert "Vazirmatn" in styles
    sheets = [z.read(n).decode() for n in z.namelist()
              if n.startswith("xl/worksheets/")]
    assert len(sheets) == 8  # overview+trends+4 chart tables+topics+cats
    assert all('rightToLeft="1"' in s for s in sheets)
    trends_sheet = sheets[1]
    assert "ترند 30" in trends_sheet and "ترند 1" in trends_sheet  # all rows
    assert "<rowBreaks" in trends_sheet  # exact print pagination
    assert 'state="frozen"' in trends_sheet and "<autoFilter" in trends_sheet
    assert "ساعت 39" in sheets[2]  # complete timeline data table
    workbook = z.read("xl/workbook.xml").decode()
    assert "Print_Titles" in workbook


def test_trends_export_docx_complete_rtl_vazirmatn_pagination():
    import io, zipfile
    te, data = _export_fixture()
    z = zipfile.ZipFile(io.BytesIO(te.build_docx(data)))
    assert z.testzip() is None
    doc = z.read("word/document.xml").decode()
    styles = z.read("word/styles.xml").decode()
    footer = z.read("word/footer1.xml").decode()
    assert "Vazirmatn" in doc and "Vazirmatn" in styles
    assert "<w:bidiVisual/>" in doc and "<w:rtl/>" in doc
    assert "ترند 30" in doc and "ساعت 39" in doc  # complete data
    assert doc.count('w:type="page"') >= 2  # fixed rows per page
    assert "<w:tblHeader" in doc and "<w:cantSplit/>" in doc
    assert "PAGE" in footer and "NUMPAGES" in footer
    assert 'w:orient="landscape"' in doc  # A4 landscape


def test_trends_export_rss_valid_complete():
    import xml.etree.ElementTree as ET
    te, data = _export_fixture(rows=30)
    body = te.build_rss(data)
    root = ET.fromstring(body)  # must be well-formed XML
    assert root.tag == "rss" and root.get("version") == "2.0"
    channel = root.find("channel")
    assert channel.findtext("language") == "fa-IR"
    assert channel.findtext("ttl") == "60"
    items = channel.findall("item")
    assert len(items) == 30  # complete, not the visible page
    ns = {"ht": "https://trends.google.com/trending/rss"}
    assert items[0].findtext("ht:approx_traffic", namespaces=ns) == "5K+"
    assert items[0].findtext("category") == "ورزش"
    assert items[-1].findtext("title") == "ترند 30"
    assert items[0].find("ht:news_item", ns) is not None
    assert "geo=IR" in items[0].findtext("link")


# --- Trends country (geo) + Explore compare contract ------------------

def test_trends_geo_normalization_contract():
    assert svc.normalize_trends_geo() == "IR"  # default
    assert svc.normalize_trends_geo(None) == "IR"  # not supplied
    assert svc.normalize_trends_geo("") == ""  # worldwide
    assert svc.normalize_trends_geo(" us ") == "US"
    assert svc.normalize_trends_geo("XK") == "XK"  # Kosovo (Google list)
    assert svc.normalize_trends_geo("IR") == "IR"
    for bad in ("XX", "IRN", "US-CA", "I1", "IR ", "🇮🇷", 123, ["IR"]):
        # "IR " is padded-valid; everything else must be rejected.
        if bad == "IR ":
            assert svc.normalize_trends_geo(bad) == "IR"
        else:
            assert svc.normalize_trends_geo(bad) is None, bad
    # Full ISO table + XK + worldwide, nothing else.
    from services.geoip import COUNTRIES
    assert svc.TRENDS_GEOS == frozenset(COUNTRIES) | {"XK", ""}
    for fn in (lambda: svc.google_trends_iran(geo="XX"),
               lambda: svc.google_trends_explore("x", geo="XX")):
        try:
            fn()
            raise AssertionError("expected invalid_trends_geo")
        except ValueError as exc:
            assert str(exc) == "invalid_trends_geo"


def test_fetch_trends_pool_geo_params_and_worldwide_no_fetch(monkeypatch):
    import httpx
    calls = []
    class _Resp:
        def __init__(self, text):
            self.text = text
        def raise_for_status(self):
            pass
    class _Client:
        def __init__(self, **kwargs):
            pass
        def __enter__(self):
            return self
        def __exit__(self, *exc):
            return False
        def get(self, url, params=None, headers=None):
            calls.append((url, dict(params or {})))
            if url.endswith("/rss"):
                return _Resp(_TRENDS_RSS)
            return _Resp(_EMBEDDED_HTML)
    monkeypatch.setattr(httpx, "Client", _Client)
    pool, ok = svc._fetch_trends_pool(4, 1797480000, "US")
    assert ok and pool["geo"] == "US"
    assert pool["source"] == "google-trends-realtime-4h-us+rss"
    assert calls[0][1]["geo"] == "US" and calls[1][1]["geo"] == "US"
    assert calls[1][0].endswith("/trending/rss")
    calls.clear()
    pool, ok = svc._fetch_trends_pool(4, 1797480000, "")
    # Worldwide Trending-now does not exist (geo="" page = US pool):
    # nothing is fetched at all, neither page nor RSS.
    assert pool is None and ok is False
    assert calls == []


def test_google_trends_worldwide_unsupported_no_fetch(monkeypatch):
    # Even force=True and a stale fake worldwide cache must not
    # fetch or serve items: Google has no worldwide Trending-now.
    svc._TRENDS_CACHE.clear(); svc._TRENDS_POOL_CACHE.clear()
    import time as _time
    fake = {"items": [{"title": "US pool title"}], "geo": "",
            "source": "google-trends-realtime-4h-worldwide",
            "category_supported": True,
            "fetched_at": "2026-12-17T00:00:00+00:00"}
    svc._TRENDS_POOL_CACHE[("", 4)] = (_time.time(), fake)
    svc._TRENDS_CACHE[("", 4, False, 0, "relevance")] = (
        _time.time(), {**fake, "total": 1, "pool_total": 1,
                       "error": None})
    def boom(*a, **kw):
        raise AssertionError("worldwide Trending-now must not fetch")
    monkeypatch.setattr(svc, "_fetch_trends_pool", boom)
    for kwargs in ({"geo": ""}, {"geo": "", "force": True},
                   {"geo": "  ", "hours": 24, "active_only": True,
                    "category": 17, "sort": "volume"}):
        data = svc.google_trends_iran(**kwargs)
        assert data["geo"] == "" and data["items"] == []
        assert data["total"] == 0 and data["pool_total"] == 0
        assert data["error"] == "worldwide_trending_unsupported"
        assert data["fetched_at"] is None and data["cached"] is False
        assert data["category_supported"] is False
        assert data["category_counts"] == {}
    data = svc.google_trends_iran(geo="", hours=24, active_only=True,
                                  category=17, sort="volume")
    assert (data["window_hours"], data["active_only"],
            data["category"], data["sort"]) == (24, True, 17, "volume")
    svc._TRENDS_CACHE.clear(); svc._TRENDS_POOL_CACHE.clear()


def test_trends_keywords_parse_dedupe_legacy_and_cap():
    assert svc.parse_trends_keywords("legacy", "") == ["legacy"]
    assert svc.parse_trends_keywords("legacy", None) == ["legacy"]
    # Pipe separator: commas inside a term survive; trim + dedupe.
    assert svc.parse_trends_keywords(
        "legacy", " قیمت طلا, دلار | WHMCS | whmcs |  ") == \
        ["قیمت طلا, دلار", "WHMCS"]
    assert svc.parse_trends_keywords("", ["a|b", " c "]) == ["a", "b", "c"]
    assert svc.parse_trends_keywords("", "  ") == []
    try:
        svc.parse_trends_keywords("", "a|b|c|d|e|f")
        raise AssertionError("expected invalid_trends_keywords")
    except ValueError as exc:
        assert str(exc) == "invalid_trends_keywords"


def test_explore_ranges_categories_property_validation():
    assert svc.TRENDS_EXPLORE_RANGES == {
        "1h": "now 1-H", "4h": "now 4-H", "1d": "now 1-d",
        "7d": "now 7-d", "30d": "today 1-m", "90d": "today 3-m",
        "12m": "today 12-m", "5y": "today 5-y", "all": "all"}
    # Curated top-level Google category ids offered by the frontend.
    assert svc.TRENDS_EXPLORE_CATEGORIES[0] == "All categories"
    assert svc.TRENDS_EXPLORE_CATEGORIES[958] == "Jobs & Education"
    assert svc.TRENDS_EXPLORE_CATEGORIES[274] == "Online Communities"
    assert svc.TRENDS_EXPLORE_CATEGORIES[533] == "Reference"
    assert len(svc.TRENDS_EXPLORE_CATEGORIES) == 26
    assert svc.normalize_explore_category(0) == 0
    assert svc.normalize_explore_category("958") == 958
    assert svc.normalize_explore_category(1234) == 1234  # sub-category
    for bad in (-1, 10001, 1.5, True, "x", None):
        assert svc.normalize_explore_category(bad) is None, bad
    assert svc.normalize_trends_property("") == ""
    assert svc.normalize_trends_property(None) == ""
    for good in ("images", "news", "youtube", "froogle"):
        assert svc.normalize_trends_property(good) == good
    for bad in ("web", "shopping", "google", 0):
        assert svc.normalize_trends_property(bad) is None, bad
    for kwargs, code in (
            ({"range_key": "2d"}, "invalid_trends_range"),
            ({"category": -1}, "invalid_trends_explore_category"),
            ({"property": "web"}, "invalid_trends_property")):
        try:
            svc.google_trends_explore("x", **kwargs)
            raise AssertionError(f"expected {code}")
        except ValueError as exc:
            assert str(exc) == code


def _fake_explore_google(monkeypatch, captured):
    """Stub the Explore widget flow: 2 compared terms, per-term
    related/topics widgets named via complexKeywordsRestriction."""
    import urllib.request
    svc._TRENDS_EXPLORE_CACHE.clear()
    def widget(wid, token, keyword=None):
        w = {"id": wid, "token": token, "request": {"restriction": {}}}
        if keyword:
            w["request"]["restriction"]["complexKeywordsRestriction"] = \
                [{"keyword": keyword}]
        return w
    widgets = [
        widget("TIMESERIES", "t-time"), widget("GEO_MAP", "t-geo"),
        widget("RELATED_QUERIES", "t-rel-a", "alpha"),
        widget("RELATED_QUERIES", "t-rel-b", "beta"),
        widget("RELATED_TOPICS", "t-top-a", "alpha"),
        widget("RELATED_TOPICS", "t-top-b", "beta"),
    ]
    payloads = {
        "t-time": {"default": {
            "averages": [40, 60],
            "timelineData": [
                {"time": 1000, "formattedAxisTime": "10:00",
                 "formattedTime": "today 10:00", "value": [10, 90],
                 "formattedValue": ["10", "90"]},
                {"time": 2000, "formattedAxisTime": "11:00",
                 "formattedTime": "today 11:00", "value": [70],
                 "formattedValue": ["70"]},
            ]}},
        "t-geo": {"default": {"geoMapData": [
            {"geoName": "Tehran", "geoCode": "IR-07", "value": [100, 20],
             "hasData": [True, True], "maxValueIndex": 0,
             "formattedValue": ["100", "20"]},
            {"geoName": "Fars", "geoCode": "IR-14", "value": [0, 80],
             "hasData": [False, True], "maxValueIndex": 1},
            {"geoName": "Nowhere", "geoCode": "IR-99", "value": [0, 0],
             "hasData": [False, False]},
        ]}},
        "t-rel-a": {"default": {"rankedList": [
            {"rankedKeyword": [{"query": "alpha top", "value": 100,
                                "formattedValue": "100"}]},
            {"rankedKeyword": [{"query": "alpha rising", "value": 900,
                                "formattedValue": "Breakout"}]}]}},
        "t-rel-b": {"default": {"rankedList": [
            {"rankedKeyword": [{"query": "beta top", "value": 80,
                                "formattedValue": "80"}]},
            {"rankedKeyword": [{"query": "beta rising", "value": 300,
                                "formattedValue": "300%"}]}]}},
        "t-top-a": {"default": {"rankedList": [
            {"rankedKeyword": [{"topic": {"title": "Alpha topic",
                                          "mid": "/m/alpha",
                                          "type": "Topic"},
                                "value": 100, "formattedValue": "100"}]}]}},
        "t-top-b": {"default": {"rankedList": [
            {"rankedKeyword": [{"topic": {"title": "Beta topic"},
                                "value": 50, "formattedValue": "50"}]}]}},
    }
    def fake_json(opener, headers, path, params):
        if path == "/trends/api/explore":
            captured["explore_req"] = json.loads(params["req"])
            return {"widgets": widgets}
        captured.setdefault("widget_paths", []).append(path)
        return payloads[params["token"]]
    class _Opener:
        def open(self, request, timeout=None):
            captured["warmup"] = request.full_url
            class _R:
                def read(self):
                    return b"ok"
            return _R()
    monkeypatch.setattr(svc, "_trends_json", fake_json)
    monkeypatch.setattr(urllib.request, "build_opener",
                        lambda *a, **k: _Opener())


def test_explore_compare_multi_term_contract(monkeypatch):
    captured = {}
    _fake_explore_google(monkeypatch, captured)
    data = svc.google_trends_explore(
        "", "all", "en", geo="", keywords="alpha|beta",
        category=958, property="youtube")
    # Request sent to Google: worldwide, all-time, category, property.
    req = captured["explore_req"]
    assert req["category"] == 958 and req["property"] == "youtube"
    assert req["comparisonItem"] == [
        {"keyword": "alpha", "geo": "", "time": "all"},
        {"keyword": "beta", "geo": "", "time": "all"}]
    assert captured["warmup"] == "https://trends.google.com/trending"
    # Backward-compatible first-term fields plus compare fields.
    assert data["keyword"] == "alpha"
    assert data["keywords"] == ["alpha", "beta"]
    assert data["geo"] == "" and data["range"] == "all"
    assert data["category"] == 958 and data["property"] == "youtube"
    assert data["timeline"][0]["value"] == 10
    assert data["timeline"][0]["values"] == [10, 90]
    assert data["timeline"][1]["values"] == [70, 0]  # padded aligned
    assert data["averages"] == [{"keyword": "alpha", "average": 40},
                                {"keyword": "beta", "average": 60}]
    assert [s["keyword"] for s in data["series"]] == ["alpha", "beta"]
    assert data["series"][1]["values"] == [90, 0]
    assert data["series"][1]["points"][0]["value"] == 90
    assert data["series"][0]["average"] == 40
    # Regions: values aligned, no-data row dropped, leading-term sort.
    assert [r["name"] for r in data["regions"]] == ["Tehran", "Fars"]
    assert data["regions"][0]["value"] == 100
    assert data["regions"][0]["values"] == [100, 20]
    assert data["regions"][1]["values"] == [0, 80]
    assert data["regions"][1]["has_data"] == [False, True]
    assert data["regions"][1]["max_value_index"] == 1
    # Related/rising/topics per keyword; legacy = first term.
    assert data["related"][0]["query"] == "alpha top"
    assert data["rising"][0]["query"] == "alpha rising"
    assert data["topics"][0]["query"] == "Alpha topic"
    assert data["topics"][0]["topic_id"] == "/m/alpha"
    assert data["related_by_keyword"][1] == {
        "keyword": "beta",
        "items": [{"query": "beta top", "value": 80, "formatted": "80"}]}
    assert data["rising_by_keyword"][1]["items"][0]["query"] == \
        "beta rising"
    assert data["topics_by_keyword"][1]["items"][0]["query"] == \
        "Beta topic"
    # Exact-params cache: same call is cached, other geo is not.
    again = svc.google_trends_explore(
        "", "all", "en", geo="", keywords="alpha|beta",
        category=958, property="youtube")
    assert again["cached"] is True
    svc._TRENDS_EXPLORE_CACHE.clear()


def test_explore_legacy_single_keyword_defaults(monkeypatch):
    captured = {}
    _fake_explore_google(monkeypatch, captured)
    data = svc.google_trends_explore("alpha")
    req = captured["explore_req"]
    assert req["comparisonItem"] == [
        {"keyword": "alpha", "geo": "IR", "time": "now 1-d"}]
    assert req["category"] == 0 and req["property"] == ""
    assert data["geo"] == "IR" and data["keywords"] == ["alpha"]
    assert "geo=IR" in captured["warmup"]
    empty = svc.google_trends_explore("", geo="US", category=7,
                                      property="news")
    assert empty["error"] == "empty_keyword"
    assert empty["geo"] == "US" and empty["category"] == 7
    assert empty["property"] == "news" and empty["keywords"] == []
    assert empty["series"] == [] and empty["related_by_keyword"] == []
    svc._TRENDS_EXPLORE_CACHE.clear()


def test_trends_router_geo_and_explore_validation(
        client, admin_token, monkeypatch):
    headers = {"Authorization": f"Bearer {admin_token}"}
    for url in ("/api/analytics/trends?geo=XX",
                "/api/analytics/trends?geo=US-CA",
                "/api/analytics/trends/explore?keyword=x&geo=XX",
                "/api/analytics/trends/export?geo=XX"):
        resp = client.get(url, headers=headers)
        assert resp.status_code == 400, url
        assert resp.json()["detail"]["code"] == "invalid_trends_geo"
    seen = {}
    monkeypatch.setattr(
        svc, "google_trends_iran",
        lambda **kw: seen.update(kw) or {"geo": kw["geo"], "items": []})
    resp = client.get("/api/analytics/trends?geo=us", headers=headers)
    assert resp.status_code == 200 and seen["geo"] == "US"
    resp = client.get("/api/analytics/trends?geo=", headers=headers)
    assert resp.status_code == 200 and seen["geo"] == ""
    monkeypatch.setattr(
        svc, "google_trends_explore",
        lambda *a, **kw: seen.update(kw) or {"keywords": []})
    resp = client.get(
        "/api/analytics/trends/explore?keywords=a%7Cb&geo=XK&range=1h"
        "&category=958&property=froogle", headers=headers)
    assert resp.status_code == 200
    assert seen["geo"] == "XK" and seen["keywords"] == "a|b"
    assert seen["category"] == 958 and seen["property"] == "froogle"
    for url, code in (
            ("/api/analytics/trends/explore?keyword=x&range=2d",
             "invalid_trends_range"),
            ("/api/analytics/trends/explore?keyword=x&category=-1",
             "invalid_trends_explore_category"),
            ("/api/analytics/trends/explore?keyword=x&property=web",
             "invalid_trends_property"),
            ("/api/analytics/trends/explore?keywords=a%7Cb%7Cc%7Cd%7Ce%7Cf",
             "invalid_trends_keywords"),
            ("/api/analytics/trends/export?explore_category=-1",
             "invalid_trends_explore_category"),
            ("/api/analytics/trends/export?property=shopping",
             "invalid_trends_property")):
        resp = client.get(url, headers=headers)
        assert resp.status_code == 400, url
        assert resp.json()["detail"]["code"] == code, url


def test_trends_export_geo_keywords_category_property(monkeypatch):
    from services import trends_export as te
    seen = {}
    def fake_trends(**kw):
        seen["trends"] = kw
        if not kw["geo"]:  # real service: worldwide unsupported
            return {"geo": "", "window_hours": 4, "active_only": False,
                    "category": 0, "sort": "relevance", "total": 0,
                    "pool_total": 0,
                    "source": "google-trends-trending-now-worldwide-"
                              "unsupported",
                    "fetched_at": None, "category_counts": {},
                    "items": [],
                    "error": "worldwide_trending_unsupported"}
        return {"geo": kw["geo"], "window_hours": 4, "active_only": False,
                "category": 0, "sort": "relevance", "total": 1,
                "pool_total": 1, "source": "google-trends-realtime-4h-us",
                "fetched_at": "2026-12-17T00:00:00+00:00",
                "category_counts": {},
                "items": [{"rank": 1, "relevance_rank": 1,
                           "title": "alpha trend", "traffic": "5K+",
                           "traffic_num": 5000, "growth_percent": 100,
                           "active": True,
                           "started_at": "2026-12-17T00:00:00+00:00",
                           "started_ago_minutes": 5, "ended_at": None,
                           "category_ids": [17], "breakdown": ["alpha"],
                           "news": [], "picture": ""}]}
    def fake_explore(keyword, range_key, lang, **kw):
        seen["explore"] = {"keyword": keyword, "range": range_key, **kw}
        return {"keyword": "alpha", "keywords": ["alpha", "beta"],
                "geo": kw["geo"], "range": range_key,
                "category": kw["category"], "property": kw["property"],
                "timeline": [{"time": 1797400000, "label": "10:00",
                              "full": "today 10:00", "value": 10,
                              "values": [10, 90]}],
                "averages": [{"keyword": "alpha", "average": 40},
                             {"keyword": "beta", "average": 60}],
                "regions": [{"name": "California", "value": 100,
                             "values": [100, 20]}],
                "related": [{"query": "alpha top", "value": 100,
                             "formatted": "100"}],
                "rising": [], "topics": [],
                "related_by_keyword": [
                    {"keyword": "alpha", "items": [
                        {"query": "alpha top", "value": 100,
                         "formatted": "100"}]},
                    {"keyword": "beta", "items": [
                        {"query": "beta top", "value": 80,
                         "formatted": "80"}]}],
                "rising_by_keyword": [], "topics_by_keyword": []}
    monkeypatch.setattr(svc, "google_trends_iran", fake_trends)
    monkeypatch.setattr(svc, "google_trends_explore", fake_explore)
    body, _media, filename = te.build_trends_export(
        "xlsx", geo="US", keywords="alpha|beta", range_key="5y",
        explore_category=20, property="images", lang="en")
    assert filename.startswith("google-trends-us-4h-")
    assert seen["trends"]["geo"] == "US"
    assert seen["explore"]["geo"] == "US"
    assert seen["explore"]["keywords"] == ["alpha", "beta"]
    assert seen["explore"]["category"] == 20
    assert seen["explore"]["property"] == "images"
    import io, zipfile
    z = zipfile.ZipFile(io.BytesIO(body))
    sheets = [z.read(n).decode() for n in z.namelist()
              if n.startswith("xl/worksheets/")]
    overview, timeline = sheets[0], sheets[2]
    assert "Google Trends — United States" in overview
    assert "United States (US)" in overview
    assert "alpha | beta" in overview
    assert "Sports (20)" in overview and "Images" in overview
    assert "alpha: 40" in overview and "beta: 60" in overview
    # Timeline/region/related tables carry every compare term.
    assert "alpha" in timeline and "beta" in timeline
    assert "<v>10</v>" in timeline and "<v>90</v>" in timeline
    assert "beta top" in sheets[4]
    # Worldwide RSS: NO trending items (none exist), channel states
    # unsupported + worldwide Explore metadata, link is Explore.
    body, _media, filename = te.build_trends_export(
        "rss", geo="", keywords="alpha|beta", range_key="5y",
        explore_category=20, property="images", lang="en")
    assert filename.startswith("google-trends-worldwide-4h-")
    assert seen["trends"]["geo"] == "" and seen["explore"]["geo"] == ""
    import xml.etree.ElementTree as ET
    channel = ET.fromstring(body).find("channel")
    assert "Worldwide" in channel.findtext("title")
    assert "Worldwide Trending now unsupported" in \
        channel.findtext("title")
    assert channel.findall("item") == []
    link = channel.findtext("link")
    assert link.startswith("https://trends.google.com/trends/explore?")
    assert "geo=" not in link and "cat=20" in link
    assert "gprop=images" in link and "date=today+5-y" in link
    assert "q=alpha%2Cbeta" in link
    description = channel.findtext("description")
    assert "no worldwide Trending-now list" in description
    assert "alpha | beta" in description and "Sports (20)" in description
    assert "alpha: 40" in description and "beta: 60" in description
    # IR default filename preserved.
    _body, _media, filename = te.build_trends_export("rss", lang="en")
    assert filename.startswith("google-trends-iran-4h-")


def test_trends_export_worldwide_explore_note_empty_trends(monkeypatch):
    # Real google_trends_iran (geo="" must not fetch) + fake Explore:
    # xlsx/docx keep worldwide Explore tables, overview carries the
    # unsupported note, trends section is empty.
    from services import trends_export as te
    seen = {}
    def boom(*a, **kw):
        raise AssertionError("worldwide Trending-now must not fetch")
    monkeypatch.setattr(svc, "_fetch_trends_pool", boom)
    def fake_explore(keyword, range_key, lang, **kw):
        seen["explore"] = {"keyword": keyword, "range": range_key, **kw}
        return {"keyword": "alpha", "keywords": ["alpha", "beta"],
                "geo": kw["geo"], "range": range_key,
                "category": kw["category"], "property": kw["property"],
                "timeline": [{"time": 1797400000, "label": "10:00",
                              "full": "today 10:00", "value": 10,
                              "values": [10, 90]}],
                "averages": [{"keyword": "alpha", "average": 40},
                             {"keyword": "beta", "average": 60}],
                "regions": [{"name": "United States", "value": 100,
                             "values": [100, 20]}],
                "related": [{"query": "alpha top", "value": 100,
                             "formatted": "100"}],
                "rising": [], "topics": [],
                "related_by_keyword": [], "rising_by_keyword": [],
                "topics_by_keyword": []}
    monkeypatch.setattr(svc, "google_trends_explore", fake_explore)
    import io, zipfile
    body, _media, filename = te.build_trends_export(
        "xlsx", geo="", keywords="alpha|beta", range_key="5y",
        explore_category=20, property="images", lang="en")
    assert filename.startswith("google-trends-worldwide-4h-")
    assert seen["explore"]["geo"] == ""
    assert seen["explore"]["keywords"] == ["alpha", "beta"]
    z = zipfile.ZipFile(io.BytesIO(body))
    sheets = [z.read(n).decode() for n in z.namelist()
              if n.startswith("xl/worksheets/")]
    overview, trends_sheet, timeline = sheets[0], sheets[1], sheets[2]
    assert "Worldwide" in overview
    assert "no worldwide Trending-now list" in overview
    assert "alpha | beta" in overview and "alpha: 40" in overview
    assert "alpha trend" not in trends_sheet
    assert "<v>10</v>" in timeline and "<v>90</v>" in timeline
    assert "United States" in sheets[3]  # worldwide Explore regions
    body, _media, filename = te.build_trends_export(
        "docx", geo="", keywords="alpha|beta", range_key="5y",
        explore_category=20, property="images", lang="en")
    assert filename.startswith("google-trends-worldwide-4h-")
    z = zipfile.ZipFile(io.BytesIO(body))
    doc = z.read("word/document.xml").decode()
    assert "no worldwide Trending-now list" in doc
    assert "No data." in doc  # empty trends section
    assert "today 10:00" in doc and "United States" in doc


def test_trends_export_worldwide_suppresses_fake_items():
    # Defence in depth: even a stale/mocked payload carrying items
    # under geo="" must not export them as worldwide trending.
    import io, zipfile
    import xml.etree.ElementTree as ET
    te, data = _export_fixture(rows=3)
    data["geo"] = ""
    data["trends"]["geo"] = ""
    data["trends"]["error"] = "worldwide_trending_unsupported"
    channel = ET.fromstring(te.build_rss(data)).find("channel")
    assert channel.findall("item") == []
    assert "فهرست سراسری ندارد" in channel.findtext("description")
    assert "ترند هم‌اکنون سراسری پشتیبانی نمی‌شود" in \
        channel.findtext("title")
    assert "/trends/explore" in channel.findtext("link")
    z = zipfile.ZipFile(io.BytesIO(te.build_xlsx(data)))
    sheets = [z.read(n).decode() for n in z.namelist()
              if n.startswith("xl/worksheets/")]
    assert "فهرست سراسری ندارد" in sheets[0]  # overview note (fa)
    assert "ترند 1" not in sheets[1]  # trends sheet empty
    assert "ساعت 39" in sheets[2]  # Explore timeline still exported


CLARITY_SNIPPET = (
    '<script type="text/javascript">'
    "(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){"
    "(c[a].q=c[a].q||[]).push(arguments)};"
    't=l.createElement(r);t.async=1;'
    't.src="https://www.clarity.ms/tag/"+i;'
    "y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})"
    '(window, document, "clarity", "script", "abcd1234ef");</script>'
)


def test_clarity_normalize_extracts_snippet():
    n = svc.normalize_clarity_project_id
    assert n("abcd1234ef") == "abcd1234ef"
    assert n(" ABCD1234EF ") == "abcd1234ef"
    assert n(CLARITY_SNIPPET) == "abcd1234ef"
    assert n("https://www.clarity.ms/tag/xyz98765ab") == "xyz98765ab"
    assert n("https://clarity.microsoft.com/projects/view/"
             "qwer1234ty/dashboard") == "qwer1234ty"
    assert n("") == ""
    assert n(None) == ""
    assert n("not a clarity id!") is None
    assert n("ab") is None


def test_clarity_settings_snippet_and_gating(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    # Not configured: public config carries nothing to inject.
    resp = client.get("/api/public/analytics/config")
    assert resp.json()["clarity_project_id"] == ""
    # Full snippet (what clarity.microsoft.com gives) is accepted
    # and only the bare ID is stored/exposed.
    resp = client.put("/api/analytics/clarity/settings", headers=headers,
                      json={"clarity_project_id": CLARITY_SNIPPET})
    assert resp.status_code == 200, resp.text
    assert resp.json()["clarity_project_id"] == "abcd1234ef"
    resp = client.get("/api/public/analytics/config")
    assert resp.json()["clarity_project_id"] == "abcd1234ef"
    # Junk rejected on both endpoints; stored value untouched.
    for url in ("/api/analytics/clarity/settings", "/api/analytics/settings"):
        resp = client.put(url, headers=headers,
                          json={"clarity_project_id": "not a clarity id!"})
        assert resp.status_code == 400, url
    resp = client.get("/api/analytics/clarity/settings", headers=headers)
    assert resp.json()["clarity_project_id"] == "abcd1234ef"
    # Bare ID via the general settings endpoint, then clearing.
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"clarity_project_id": "xyz98765ab"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["clarity_project_id"] == "xyz98765ab"
    resp = client.put("/api/analytics/clarity/settings", headers=headers,
                      json={"clarity_project_id": ""})
    assert resp.status_code == 200
    assert resp.json()["clarity_project_id"] == ""


def test_clarity_token_write_only_and_insights(client, admin_token,
                                               monkeypatch):
    headers = {"Authorization": f"Bearer {admin_token}"}
    # No token: honest missing state, no upstream call.
    resp = client.get("/api/analytics/clarity/insights", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["configured"] is False
    assert resp.json()["code"] == "missing_token"
    # Short/junk token rejected.
    resp = client.put("/api/analytics/clarity/settings", headers=headers,
                      json={"clarity_project_id": "abcd1234ef",
                            "clarity_api_token": "short"})
    assert resp.status_code == 400
    # Valid token: stored encrypted, only the flag comes back.
    fake_token = "eyJhbGciOiJIUzI1NiJ9.fake-token-for-tests-only.0123456789"
    resp = client.put("/api/analytics/clarity/settings", headers=headers,
                      json={"clarity_project_id": "abcd1234ef",
                            "clarity_api_token": fake_token})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"clarity_project_id": "abcd1234ef",
                           "clarity_token_configured": True}
    assert fake_token not in resp.text
    resp = client.get("/api/settings", headers=headers)
    assert "clarity_api_token" not in resp.json()
    resp = client.put("/api/settings/clarity_api_token", headers=headers,
                      json={"key": "clarity_api_token", "value": "x"})
    assert resp.status_code == 400
    # Mocked upstream: metrics normalized, second call cached
    # (quota guard — upstream hit exactly once).
    calls = []

    def fake_fetch(token, days):
        calls.append((token, days))
        assert token == fake_token
        return 200, [
            {"metricName": "Traffic", "information": [
                {"totalSessionCount": "120", "totalBotSessionCount": "10",
                 "distantUserCount": "90",
                 "PagesPerSessionPercentage": 2.5}]},
            {"metricName": "PopularPages", "information": [
                {"url": "https://example.com/", "visitsCount": "80"}]},
            {"metricName": "Junk", "information": "nope"},
        ]

    monkeypatch.setattr(svc, "_fetch_clarity_insights", fake_fetch)
    svc.clear_clarity_cache()
    resp = client.get("/api/analytics/clarity/insights?days=3",
                      headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["code"] == "ok" and body["cached"] is False
    assert [m["metricName"] for m in body["metrics"]] == [
        "Traffic", "PopularPages"]
    resp = client.get("/api/analytics/clarity/insights?days=3&refresh=true",
                      headers=headers)
    assert resp.json()["cached"] is True
    assert len(calls) == 1  # refresh floor + cache protect quota
    # Invalid days rejected before any upstream call.
    resp = client.get("/api/analytics/clarity/insights?days=7",
                      headers=headers)
    assert resp.status_code == 400
    assert len(calls) == 1
    # Clearing the token returns to the missing state.
    resp = client.put("/api/analytics/clarity/settings", headers=headers,
                      json={"clarity_project_id": "abcd1234ef",
                            "clarity_api_token": "__CLEAR__"})
    assert resp.json()["clarity_token_configured"] is False
    resp = client.get("/api/analytics/clarity/insights", headers=headers)
    assert resp.json()["code"] == "missing_token"


def test_clarity_insights_error_codes(client, admin_token, monkeypatch):
    headers = {"Authorization": f"Bearer {admin_token}"}
    fake_token = "eyJhbGciOiJIUzI1NiJ9.fake-token-for-tests-only.0123456789"
    client.put("/api/analytics/clarity/settings", headers=headers,
               json={"clarity_project_id": "abcd1234ef",
                     "clarity_api_token": fake_token})
    for status, code in ((401, "invalid_token"), (403, "invalid_token"),
                         (429, "quota_exceeded"), (500, "upstream")):
        svc.clear_clarity_cache()
        monkeypatch.setattr(
            svc, "_fetch_clarity_insights",
            lambda token, days, s=status: (s, None))
        resp = client.get("/api/analytics/clarity/insights",
                          headers=headers)
        assert resp.status_code == 200
        assert resp.json()["code"] == code, status
        assert resp.json()["metrics"] == []
