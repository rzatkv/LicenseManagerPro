"""Per-admin animation-parts preference (v3.0.36, animation-settings
round).

The setting: GET/PUT /api/users/me/preferences key "animation_parts",
a flat dict with one boolean per animation part — scene, sway,
aurora, clouds, sunMoon, snow, rain, leaves, petals, wind, accents,
accentCycle, loginOrbs, loginHero — ALL default ON (true) when unset.
Partial dicts are accepted; missing keys merge to true on read (see
resolve_animation_parts). Anything else is a 400: a non-dict, an
unknown key, or a non-bool value.
"""
from database import SessionLocal
from routers.users import (
    ANIMATION_PART_KEYS,
    DEFAULT_ANIMATION_PARTS,
    resolve_animation_parts,
)

BASE = "/api/users/me/preferences"


def _set_scope_per_admin(client, auth_headers):
    """Switch to per_admin scope: in the default global scope GET
    returns the shared global parts, so per-admin storage tests
    must flip the scope first (see test_animation_scope.py)."""
    resp = client.put(
        "/api/settings/animation_scope",
        json={"key": "animation_scope", "value": "per_admin"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


def _login_as(client, email, password):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_animation_parts_roundtrip_full_object(client, auth_headers):
    """A full all-false object stores and reads back verbatim, and a
    second PUT with everything on stores that too (per_admin scope,
    so GET returns this admin's own stored parts)."""
    _set_scope_per_admin(client, auth_headers)
    all_off = {key: False for key in ANIMATION_PART_KEYS}
    put = client.put(
        BASE, json={"key": "animation_parts", "value": all_off}, headers=auth_headers
    )
    assert put.status_code == 200, put.text
    assert put.json()["preferences"]["animation_parts"] == all_off
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_parts"] == all_off

    all_on = {key: True for key in ANIMATION_PART_KEYS}
    put = client.put(
        BASE, json={"key": "animation_parts", "value": all_on}, headers=auth_headers
    )
    assert put.status_code == 200, put.text
    assert put.json()["preferences"]["animation_parts"] == all_on


def test_animation_parts_invalid_rejected(client, auth_headers):
    """Non-dicts, unknown keys and non-bool values are all 400 —
    including near-misses (1/0 are not bools) and an empty-string key."""
    bad_values = [
        "all",
        True,
        123,
        None,
        ["snow"],
        {"snow": False, "fog": True},
        {"snow": "off"},
        {"snow": 0},
        {"snow": 1},
        {"": True},
        {"Snow": False},
    ]
    for bad in bad_values:
        resp = client.put(
            BASE, json={"key": "animation_parts", "value": bad}, headers=auth_headers
        )
        assert resp.status_code == 400, (bad, resp.status_code, resp.text)
    # A failed PUT stored nothing: GET returns the effective parts
    # (all on — the default global scope with no global parts set).
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_parts"] == {key: True for key in ANIMATION_PART_KEYS}
    assert prefs["animation_scope"] == "global"


def test_animation_parts_default_all_on_when_unset(client, auth_headers):
    """A fresh admin has no animation_parts row, but GET always
    synthesizes the effective parts (all on) and the scope
    ("global"); the resolver agrees."""
    assert set(ANIMATION_PART_KEYS) == {
        "scene", "sway", "aurora", "clouds", "sunMoon",
        "snow", "rain", "leaves", "petals", "wind",
        "accents", "accentCycle", "loginOrbs", "loginHero",
    }
    assert DEFAULT_ANIMATION_PARTS == {key: True for key in ANIMATION_PART_KEYS}
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_parts"] == {key: True for key in ANIMATION_PART_KEYS}
    assert prefs["animation_scope"] == "global"
    me_id = client.get("/api/users/me", headers=auth_headers).json()["id"]
    db = SessionLocal()
    try:
        assert resolve_animation_parts(db, me_id) == {key: True for key in ANIMATION_PART_KEYS}
    finally:
        db.close()


def test_animation_parts_partial_dict_merges_with_defaults(client, auth_headers):
    """A partial dict stores verbatim but GET returns the EFFECTIVE
    dict — the missing keys merged on: only the parts the admin
    turned off are off (per_admin scope, so GET returns this
    admin's own stored parts)."""
    _set_scope_per_admin(client, auth_headers)
    put = client.put(
        BASE,
        json={"key": "animation_parts", "value": {"snow": False, "aurora": False}},
        headers=auth_headers,
    )
    assert put.status_code == 200, put.text
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_parts"] == {
        **{key: True for key in ANIMATION_PART_KEYS},
        "snow": False,
        "aurora": False,
    }

    me_id = client.get("/api/users/me", headers=auth_headers).json()["id"]
    db = SessionLocal()
    try:
        resolved = resolve_animation_parts(db, me_id)
    finally:
        db.close()
    assert resolved["snow"] is False
    assert resolved["aurora"] is False
    assert resolved["rain"] is True
    assert resolved["scene"] is True
    assert resolved["loginHero"] is True
    assert set(resolved) == set(ANIMATION_PART_KEYS)


def test_animation_parts_isolated_per_user(client, auth_headers):
    """Admin A turning the snow off must not change admin B's parts
    (per_admin scope, so each admin's GET returns their own stored
    parts merged over the defaults)."""
    _set_scope_per_admin(client, auth_headers)
    created = client.post(
        "/api/users",
        json={"email": "second@example.com", "password": "secondpass123", "role": "admin"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    second_headers = _login_as(client, "second@example.com", "secondpass123")

    assert client.put(
        BASE,
        json={"key": "animation_parts", "value": {"snow": False}},
        headers=auth_headers,
    ).status_code == 200
    assert client.put(
        BASE,
        json={"key": "animation_parts", "value": {"rain": False, "wind": False}},
        headers=second_headers,
    ).status_code == 200

    prefs_a = client.get(BASE, headers=auth_headers).json()["preferences"]
    prefs_b = client.get(BASE, headers=second_headers).json()["preferences"]
    assert prefs_a["animation_parts"] == {
        **{key: True for key in ANIMATION_PART_KEYS}, "snow": False
    }
    assert prefs_b["animation_parts"] == {
        **{key: True for key in ANIMATION_PART_KEYS},
        "rain": False,
        "wind": False,
    }
