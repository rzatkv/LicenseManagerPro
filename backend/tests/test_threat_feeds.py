"""Threat-feed / GeoIP daily-update tests (2026-12-15 round): Tor
fallback sources + parser, validation rejecting empty/HTML/
truncated bodies, count sanity vs the current file, atomic replace
keeping old data on failure, attempt tracking in feed_status,
next 08:00 computation, GeoIP refresh validation, manual-update
endpoint permission, and the installer timer units."""
import gzip
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from services import geoip, threat_feeds
from services import waf as waf_service

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def waf_env(tmp_path, monkeypatch):
    monkeypatch.setenv("LMP_WAF_DIR", str(tmp_path / "waf"))
    return tmp_path / "waf"


def _ips(count, base="45.155.204."):
    return "\n".join(f"{base}{i % 250 + 1}" for i in range(count)) + "\n"


def _write_feed(name, text):
    path = threat_feeds.feed_path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


# ---------------------------------------------------------------------------
# Tor sources + parser
# ---------------------------------------------------------------------------

def test_tor_sources_have_fallbacks_dan_me_uk_first():
    sources = threat_feeds.FEEDS["tor"]["sources"]
    flat = [url for alt in sources for url in alt]
    assert flat[0] == "https://www.dan.me.uk/torlist/?exit"
    assert "https://check.torproject.org/torbulkexitlist" in flat
    assert any("raw.githubusercontent.com" in url for url in flat)


def test_tor_parser_dan_me_uk_format_v4_and_v6():
    # dan.me.uk ?exit serves plain IPs, IPv4 and IPv6 mixed.
    text = "171.25.193.25\n80.67.167.81\n2001:678:254::1\n"
    ranges = threat_feeds.parse_feed("tor", text)
    assert len(ranges[4]) == 2
    assert len(ranges[6]) == 1


def test_tor_refresh_falls_back_when_first_source_fails():
    def downloader(url):
        if "dan.me.uk" in url:
            raise OSError("connection timed out")
        return _ips(600)

    result = threat_feeds.refresh_feed_result("tor", downloader=downloader)
    assert result["ok"] is True
    assert result["entries"] >= 100
    assert threat_feeds.feed_path("tor").exists()


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("body", [
    "",
    "   \n\n",
    "<html><head><title>403 Forbidden</title></head></html>",
    "<!DOCTYPE html><html>blocked</html>",
    "not an ip list at all\njust words\n",
])
def test_validation_rejects_empty_html_garbage(body):
    with pytest.raises(ValueError):
        threat_feeds.validate_feed_text("tor", body)


def test_validation_rejects_truncated_vs_current():
    # 600 usable entries passes the minimum but is a truncation of a
    # current 5000-entry file.
    with pytest.raises(ValueError, match="truncated"):
        threat_feeds.validate_feed_text(
            "tor", _ips(600), current_entries=5000)
    assert threat_feeds.validate_feed_text(
        "tor", _ips(600), current_entries=700) >= 100


def test_failed_refresh_keeps_old_file_and_records_error():
    good = _ips(600)
    path = _write_feed("tor", good)

    def downloader(url):
        return "<html>blocked by filter</html>"

    result = threat_feeds.refresh_feed_result("tor", downloader=downloader)
    assert result["ok"] is False
    assert "HTML" in result["error"]
    assert path.read_text() == good  # never downgraded/deleted

    status = {f["name"]: f for f in threat_feeds.feed_status()}
    assert status["tor"]["available"] is True
    assert status["tor"]["last_attempt_at"] is not None
    assert "HTML" in status["tor"]["last_error"]
    assert status["tor"]["updated_at"] is not None


def test_successful_refresh_atomic_and_status_clears_error():
    _write_feed("tor", _ips(600))
    result = threat_feeds.refresh_feed_result(
        "tor", downloader=lambda url: _ips(650, "193.32.126."))
    assert result["ok"] is True
    assert "193.32.126." in threat_feeds.feed_path("tor").read_text()
    status = {f["name"]: f for f in threat_feeds.feed_status()}
    assert status["tor"]["last_error"] is None
    assert status["tor"]["entries"] >= 100
    # GeoIP is part of the same status list.
    assert "geoip" in status
    assert status["geoip"]["available"] is False


def test_next_scheduled_update_is_next_0800_local():
    tz = timezone(timedelta(hours=3, minutes=30))
    before = datetime(2026, 12, 15, 7, 59, tzinfo=tz)
    nxt = datetime.fromtimestamp(
        threat_feeds.next_scheduled_update(before), tz=tz)
    assert (nxt.day, nxt.hour, nxt.minute) == (15, 8, 0)
    after = datetime(2026, 12, 15, 8, 0, 1, tzinfo=tz)
    nxt = datetime.fromtimestamp(
        threat_feeds.next_scheduled_update(after), tz=tz)
    assert (nxt.day, nxt.hour, nxt.minute) == (16, 8, 0)


def test_refresh_stale_throttles_failed_attempts():
    calls = []

    def downloader(url):
        calls.append(url)
        raise OSError("down")

    def geoip_downloader(url):
        calls.append(url)
        raise OSError("down")

    first = threat_feeds.refresh_stale(
        downloader=downloader, geoip_downloader=geoip_downloader)
    assert first and all(not r["ok"] for r in first.values())
    calls.clear()
    # Immediately again: last attempt < 1h ago, no hammering.
    second = threat_feeds.refresh_stale(
        downloader=downloader, geoip_downloader=geoip_downloader)
    assert second == {}
    assert calls == []


# ---------------------------------------------------------------------------
# GeoIP refresh
# ---------------------------------------------------------------------------

def _country_csv(rows, version=4):
    lines = []
    for i in range(rows):
        if version == 4:
            lines.append(
                f"45.{i // 250 % 250}.{i % 250}.0,"
                f"45.{i // 250 % 250}.{i % 250}.255,DE")
        else:
            lines.append(f"2001:{i:x}::,2001:{i:x}:ffff::,DE")
    return "\n".join(lines) + "\n"


def test_geoip_refresh_validates_and_replaces_atomically(
        monkeypatch):
    monkeypatch.setattr(geoip, "GEOIP_MIN_ROWS", 10)
    result = geoip.refresh(
        downloader=lambda url: _country_csv(
            20, 6 if "ipv6" in url else 4).encode())
    assert result["ok"] is True
    assert result["entries"] == 40
    assert geoip.available() is True
    assert geoip.entry_count() == 40
    with gzip.open(geoip.geoip_path(), "rt") as fh:
        assert "DE" in fh.read()

    # HTML error page: rejected, old file kept.
    before = geoip.geoip_path().read_bytes()
    result = geoip.refresh(
        downloader=lambda url: b"<html>blocked</html>")
    assert result["ok"] is False
    assert geoip.geoip_path().read_bytes() == before


def test_geoip_csv_validation():
    with pytest.raises(ValueError):
        geoip._validate_country_csv("", "ipv4")
    with pytest.raises(ValueError):
        geoip._validate_country_csv("<html>x</html>", "ipv4")
    with pytest.raises(ValueError):
        geoip._validate_country_csv("1.2.3.0,1.2.3.255,DEU\n", "ipv4")


# ---------------------------------------------------------------------------
# Manual update endpoint + status shape
# ---------------------------------------------------------------------------

def test_manual_update_endpoint_main_admin_only(
        client, auth_headers, monkeypatch):
    monkeypatch.setattr(
        threat_feeds, "refresh_all",
        lambda **kw: {"tor": {"ok": True, "entries": 1363,
                              "error": None},
                      "geoip": {"ok": False, "entries": 0,
                                "error": "down"}})
    monkeypatch.setattr(
        waf_service, "apply_config",
        lambda db, runner=None: {"ok": True, "error": None})

    resp = client.post("/api/waf/threat-feeds/update",
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["results"]["tor"]["ok"] is True
    assert body["next_update_at"] > 0
    assert any(f["name"] == "geoip" for f in body["feeds"])
    assert all("last_attempt_at" in f and "last_error" in f
               for f in body["feeds"])

    # waf:read is not enough: mutations are main-admin-only.
    role = client.post(
        "/api/roles",
        json={"name": "WAF reader", "permissions": ["waf:read"]},
        headers=auth_headers)
    assert role.status_code == 201, role.text
    user = client.post(
        "/api/users",
        json={"email": "wafreader@example.com",
              "password": "userpass123",
              "role_id": role.json()["id"]},
        headers=auth_headers)
    assert user.status_code == 201, user.text
    login = client.post(
        "/api/auth/login",
        json={"email": "wafreader@example.com",
              "password": "userpass123"})
    reader = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.post("/api/waf/threat-feeds/update",
                       headers=reader).status_code == 403
    # Status carries the new fields for the reader too.
    status = client.get("/api/waf/status", headers=reader)
    assert status.status_code == 200
    challenge = status.json()["challenge"]
    assert challenge["next_update_at"] > 0
    assert all("last_attempt_at" in f for f in challenge["feeds"])


# ---------------------------------------------------------------------------
# Installer wiring
# ---------------------------------------------------------------------------

def test_installer_timer_units_and_tor_fallbacks():
    text = (REPO / "installation" / "install.sh").read_text()
    assert "OnCalendar=*-*-* 08:00:00" in text
    assert "Persistent=true" in text
    assert "license-manager-feed-update.timer" in text
    assert "backend/feed_updater.py" in text
    assert "ensure_feed_update_timer" in text
    timer_block = text[text.index("ensure_feed_update_timer()"):]
    timer_block = timer_block[:timer_block.index("\n}\n")]
    assert "die " not in timer_block  # warn-only
    assert "cmp -s" in timer_block  # idempotent on repair
    # Tor fallbacks in the installer download too, dan.me.uk first.
    tor_line = next(line for line in text.splitlines()
                    if line.startswith("tor|tor_exits.txt"))
    assert tor_line.index("dan.me.uk") < tor_line.index("torproject")
    assert "SecOps-Institute" in tor_line
