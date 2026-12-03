"""Per-admin calendar-system preference (v3.0.35, universal 3-system
date picker) + the backend no-conversion rule.

The setting: GET/PUT /api/users/me/preferences key "calendar_system",
values jalali | gregorian | hijri, default jalali when unset. The
header popover, the date-field picker and Settings > General all read
this ONE key so they can never disagree.

The backend rule: the backend does NO calendar conversion on any
write path — every date the panel sends arrives as Gregorian ISO and
is stored verbatim. Anchor dates (AutoDS round): 2026-12-03 Gregorian
= 1405-09-12 Jalali = 1448-06-23 Hijri.
"""
from datetime import date as date_type
from datetime import datetime, timedelta, timezone

from database import SessionLocal
from routers.users import resolve_calendar_system

BASE = "/api/users/me/preferences"


def _login_as(client, email, password):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_calendar_system_roundtrip_all_values(client, auth_headers):
    """Each of the 3 values stores and reads back."""
    for value in ("jalali", "gregorian", "hijri"):
        put = client.put(
            BASE, json={"key": "calendar_system", "value": value}, headers=auth_headers
        )
        assert put.status_code == 200, put.text
        assert put.json()["preferences"]["calendar_system"] == value
        prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
        assert prefs["calendar_system"] == value


def test_calendar_system_invalid_rejected(client, auth_headers):
    """Anything outside jalali|gregorian|hijri is a 400 — including
    near-misses, wrong case, wrong types and the old dict shape."""
    for bad in ("shamsi", "Jalali", "JALALI", "", 123, {}, ["jalali"], None):
        resp = client.put(
            BASE, json={"key": "calendar_system", "value": bad}, headers=auth_headers
        )
        assert resp.status_code == 400, (bad, resp.status_code, resp.text)
    # The legacy key is validated the same way.
    resp = client.put(
        BASE, json={"key": "calendar", "value": "shamsi"}, headers=auth_headers
    )
    assert resp.status_code == 400, resp.text
    # And a failed PUT stored nothing.
    assert "calendar_system" not in client.get(BASE, headers=auth_headers).json()["preferences"]


def test_calendar_system_default_is_jalali_when_unset(client, auth_headers):
    """A fresh admin has no calendar_system row (GET returns only
    stored rows) and the effective system resolves to jalali."""
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert "calendar_system" not in prefs
    me_id = client.get("/api/users/me", headers=auth_headers).json()["id"]
    db = SessionLocal()
    try:
        assert resolve_calendar_system(db, me_id) == "jalali"
    finally:
        db.close()


def test_calendar_system_legacy_calendar_alias(client, auth_headers):
    """The pre-v3.0.35 popover key "calendar" still reads back as
    "calendar_system" (GET synthesizes the alias), and writing the
    new key deletes the legacy row — one source of truth."""
    put = client.put(BASE, json={"key": "calendar", "value": "hijri"}, headers=auth_headers)
    assert put.status_code == 200, put.text
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["calendar"] == "hijri"
    assert prefs["calendar_system"] == "hijri"

    put = client.put(
        BASE, json={"key": "calendar_system", "value": "gregorian"}, headers=auth_headers
    )
    assert put.status_code == 200, put.text
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["calendar_system"] == "gregorian"
    assert "calendar" not in prefs


def test_calendar_system_isolated_per_user(client, auth_headers):
    """Admin A picking hijri must not change admin B's gregorian."""
    created = client.post(
        "/api/users",
        json={"email": "second@example.com", "password": "secondpass123", "role": "admin"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    second_headers = _login_as(client, "second@example.com", "secondpass123")

    assert client.put(
        BASE, json={"key": "calendar_system", "value": "hijri"}, headers=auth_headers
    ).status_code == 200
    assert client.put(
        BASE, json={"key": "calendar_system", "value": "gregorian"}, headers=second_headers
    ).status_code == 200

    prefs_a = client.get(BASE, headers=auth_headers).json()["preferences"]
    prefs_b = client.get(BASE, headers=second_headers).json()["preferences"]
    assert prefs_a["calendar_system"] == "hijri"
    assert prefs_b["calendar_system"] == "gregorian"


def test_gregorian_iso_date_stored_and_read_verbatim(client, auth_headers):
    """A calendar-event date written as Gregorian ISO comes back
    byte-identical through create, list and update."""
    created = client.post(
        "/api/calendar-events",
        json={"date": "2026-12-03", "title": "Demo day"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["date"] == "2026-12-03"

    listed = client.get("/api/calendar-events", headers=auth_headers).json()
    assert [e for e in listed if e["id"] == created.json()["id"]][0]["date"] == "2026-12-03"

    updated = client.put(
        f"/api/calendar-events/{created.json()['id']}",
        json={"date": "2027-01-15"},
        headers=auth_headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["date"] == "2027-01-15"


def test_jalali_looking_string_is_not_converted(client, auth_headers):
    """Negative proof of the no-conversion rule: "1405-09-12" is a
    Jalali date (12 Azar 1405 = 2026-12-03 Gregorian). If the backend
    converted Jalali input it would store 2026-12-03; it must instead
    store the literal string it was sent, untouched."""
    created = client.post(
        "/api/calendar-events",
        json={"date": "1405-09-12", "title": "Jalali-looking input"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["date"] == "1405-09-12"
    listed = client.get("/api/calendar-events", headers=auth_headers).json()
    assert [e for e in listed if e["id"] == created.json()["id"]][0]["date"] == "1405-09-12"


def test_license_expiry_is_gregorian_day_count(client, auth_headers):
    """Licenses take no date string at all — only expires_in_days —
    and the stored expiry is UTC-now plus that many Gregorian days."""
    resp = client.post(
        "/api/licenses",
        json={"product": "Test Product", "expires_in_days": 30},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    expected = (datetime.now(timezone.utc).date() + timedelta(days=30)).isoformat()
    assert resp.json()["expires_at"][:10] == expected
    # Sanity: the stored date is a Gregorian calendar date, not a
    # converted one — it equals today + 30 in the same system the
    # client sent the day count in.
    assert date_type.fromisoformat(resp.json()["expires_at"][:10]).isoformat() == expected
