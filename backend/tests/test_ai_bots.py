"""Anti-AI-scraping: robots disallow, 403 enforcement, TDM
reservation, honeypot, toggle, SEO crawlers untouched."""
import pytest

from database import SessionLocal
from models import AnalyticsEvent
from services import ai_bots
from services import analytics as analytics_svc

GPTBOT = "Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.2)"
GOOGLEBOT = ("Mozilla/5.0 (compatible; Googlebot/2.1; "
             "+http://www.google.com/bot.html)")
BINGBOT = "Mozilla/5.0 (compatible; bingbot/2.0)"


@pytest.fixture(autouse=True)
def _clean_bans():
    ai_bots.reset_honeypot_bans()
    yield
    ai_bots.reset_honeypot_bans()


def test_detect_ai_bot_all_listed():
    for name in ai_bots.AI_CRAWLERS:
        assert ai_bots.detect_ai_bot(f"SomeAgent {name}/1.0") == name
    assert ai_bots.detect_ai_bot(GOOGLEBOT) is None
    assert ai_bots.detect_ai_bot(BINGBOT) is None
    # Applebot-Extended is AI; plain Applebot is search.
    assert ai_bots.detect_ai_bot("Applebot-Extended/0.1") == "Applebot-Extended"
    assert ai_bots.detect_ai_bot("Applebot/0.1") is None
    assert analytics_svc.detect_bot("Applebot-Extended/0.1") == "Applebot-Extended"
    assert analytics_svc.detect_bot("Applebot/0.1") == "Applebot"


def test_robots_disallows_ai_allows_seo(client):
    resp = client.get("/robots.txt", headers={"User-Agent": GPTBOT})
    assert resp.status_code == 200  # bots may read the rules
    for name in ai_bots.AI_CRAWLERS:
        assert f"User-agent: {name}\nDisallow: /" in resp.text
    assert "User-agent: Googlebot\nAllow: /" in resp.text
    assert "User-agent: Bingbot\nAllow: /" in resp.text
    assert f"Disallow: {ai_bots.HONEYPOT_PATH}" in resp.text
    assert "Sitemap:" in resp.text


def test_ai_bot_blocked_and_logged(client):
    resp = client.get("/api/public/products",
                      headers={"User-Agent": GPTBOT})
    assert resp.status_code == 403
    assert resp.headers["x-robots-tag"] == "noai, noimageai"
    assert resp.headers["tdm-reservation"] == "1"
    db = SessionLocal()
    try:
        event = (db.query(AnalyticsEvent)
                 .filter(AnalyticsEvent.source == "ai-block")
                 .order_by(AnalyticsEvent.id.desc()).first())
        assert event is not None
        assert event.bot_name == "GPTBot"
        assert event.status == 403
    finally:
        db.close()


def test_seo_and_human_untouched(client):
    for ua in (GOOGLEBOT, BINGBOT,
               "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36"):
        resp = client.get("/api/public/products",
                          headers={"User-Agent": ua})
        assert resp.status_code == 200, ua
        assert resp.headers["x-robots-tag"] == "noai, noimageai"


def test_tdmrep_reservation(client):
    resp = client.get("/.well-known/tdmrep.json",
                      headers={"User-Agent": GPTBOT})
    assert resp.status_code == 200
    assert resp.json() == [{"location": "/", "tdm-reservation": 1}]


def test_honeypot_bans_scraper_not_googlebot(client):
    resp = client.get(ai_bots.HONEYPOT_PATH,
                      headers={"User-Agent": "EvilScraper/1.0"})
    assert resp.status_code == 403
    # Same IP now refused on public paths.
    resp = client.get("/api/public/products",
                      headers={"User-Agent": "Mozilla/5.0 Chrome/131.0"})
    assert resp.status_code == 403
    ai_bots.reset_honeypot_bans()
    resp = client.get(ai_bots.HONEYPOT_PATH,
                      headers={"User-Agent": GOOGLEBOT})
    assert resp.status_code == 403
    resp = client.get("/api/public/products",
                      headers={"User-Agent": GOOGLEBOT})
    assert resp.status_code == 200


def test_toggle_off_opens_robots_and_block(client, admin_token):
    headers = {"Authorization": f"Bearer {admin_token}"}
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"ai_bot_block_enabled": False})
    assert resp.status_code == 200, resp.text
    assert resp.json()["ai_bot_block_enabled"] is False
    assert "GPTBot" in resp.json()["ai_crawlers_blocked"]
    resp = client.get("/robots.txt")
    assert "User-agent: GPTBot" not in resp.text
    resp = client.get("/api/public/products",
                      headers={"User-Agent": GPTBOT})
    assert resp.status_code == 200
    # Back on (default state for other tests / production).
    resp = client.put("/api/analytics/settings", headers=headers,
                      json={"ai_bot_block_enabled": True})
    assert resp.json()["ai_bot_block_enabled"] is True
    resp = client.get("/api/public/products",
                      headers={"User-Agent": GPTBOT})
    assert resp.status_code == 403


def test_waf_nginx_config_blocks_ai():
    from services import waf
    http_conf, server_conf = waf._generate(
        {"enabled": False, "threat_categories": {}, "sensitive_words": [],
         "scan_detection": False, "crawl_protection": False,
         "fake_spider": False, "static_protection": False,
         "cc_enabled": False, "waiting_room": False,
         "cc_rate_per_sec": 20, "cc_burst": 40, "cc_status": 503,
         "waiting_room_rate_per_sec": 10},
        {kind: [] for kind in waf.LIST_KINDS}, [], [], [],
        waf.waf_dir(), ai_block=True)
    assert "$lmp_ai_block" in http_conf
    assert "GPTBot" in http_conf and "ClaudeBot" in http_conf
    assert "robots" in http_conf  # rules stay readable
    assert 'if ($lmp_ai_block = "1") { return 403; }' in server_conf
    assert "zone=lmp_scraper" in http_conf
    assert "limit_req zone=lmp_scraper" in server_conf
    # Google branding-verification exemption: public home/legal GET
    # passes before country/custom/threat + rate-limit keys.
    assert "$lmp_google_public" in http_conf
    assert r"Google\-Site\-Verification" in http_conf
    assert "/privacy-policy" in http_conf
    assert '"~:1$" pass;' in http_conf


def test_google_verification_fetcher_classification():
    assert ai_bots.is_google_verification_request(
        "Google-Site-Verification/1.0", "/privacy-policy")
    assert ai_bots.is_google_verification_request(GOOGLEBOT, "/")
    assert not ai_bots.is_google_verification_request(
        "Google-Site-Verification/1.0", "/admin")
    assert not ai_bots.is_google_verification_request(
        "Google-Extended/1.0", "/")
    assert ai_bots.is_known_search_engine(GOOGLEBOT)
    assert ai_bots.is_known_search_engine("Applebot/0.1")
    assert not ai_bots.is_known_search_engine("Applebot-Extended/0.1")
    assert not ai_bots.is_suspicious_scraper(
        "Google-Site-Verification/1.0")
