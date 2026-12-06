"""Animation scope mode (animation-scope round): "global" vs
"per_admin".

The setting: system setting `animation_scope` ("global" | "per_admin",
default "global") + system setting `animation_parts_global` (a JSON
object, same part keys/bools as the per-admin preference). Only the
main admin (role admin) may change either — a manager holds
settings:write but gets 403, like twofa_channel. Resolution: scope
global → the shared global parts; scope per_admin → the admin's own
stored parts merged over the all-true defaults; unset/malformed →
global, all on. Switching scope preserves BOTH stored configs.
GET /api/users/me/preferences always synthesizes "animation_scope"
and returns "animation_parts" as the EFFECTIVE resolved dict; PUT
of either scope key as a preference is a 400.
"""
import json

from database import SessionLocal
from models import SystemSetting
from routers.users import (
    ANIMATION_PART_KEYS,
    resolve_animation_parts,
    resolve_animation_parts_global,
    resolve_animation_scope,
)

BASE = "/api/users/me/preferences"
SETTINGS = "/api/settings"


def _login_as(client, email, password):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _make_user(client, auth_headers, email, role):
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role": role},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _headers_for(client, auth_headers, email, role):
    _make_user(client, auth_headers, email, role)
    return _login_as(client, email, "userpass123")


def _set_scope(client, auth_headers, scope):
    resp = client.put(
        f"{SETTINGS}/animation_scope",
        json={"key": "animation_scope", "value": scope},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


def _set_global_parts(client, auth_headers, parts):
    resp = client.put(
        f"{SETTINGS}/animation_parts_global",
        json={"key": "animation_parts_global", "value": json.dumps(parts)},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


def _me_id(client, headers):
    return client.get("/api/users/me", headers=headers).json()["id"]


def test_scope_defaults_to_global(client, auth_headers):
    """No scope row stored: GET synthesizes "global" and the
    effective parts are all on; the resolvers agree."""
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"
    assert prefs["animation_parts"] == {key: True for key in ANIMATION_PART_KEYS}
    me_id = _me_id(client, auth_headers)
    db = SessionLocal()
    try:
        assert resolve_animation_scope(db) == "global"
        assert resolve_animation_parts_global(db) == {
            key: True for key in ANIMATION_PART_KEYS
        }
        assert resolve_animation_parts(db, me_id) == {
            key: True for key in ANIMATION_PART_KEYS
        }
    finally:
        db.close()


def test_admin_can_change_scope(client, auth_headers):
    """The main admin flips the scope both ways; GET reflects it."""
    _set_scope(client, auth_headers, "per_admin")
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "per_admin"
    _set_scope(client, auth_headers, "global")
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"


def test_scope_invalid_value_rejected(client, auth_headers):
    """Anything but "global" | "per_admin" is a 400 and stores
    nothing — the scope stays "global"."""
    for bad in ("everyone", "GLOBAL", "per-admin", "", "global "):
        resp = client.put(
            f"{SETTINGS}/animation_scope",
            json={"key": "animation_scope", "value": bad},
            headers=auth_headers,
        )
        assert resp.status_code == 400, (bad, resp.status_code, resp.text)
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"


def test_manager_and_support_cannot_change_scope_or_global_parts(client, auth_headers):
    """A manager holds settings:write but the scope and the global
    parts are main-admin-only — 403, never UI-hiding alone. Support
    cannot even reach the endpoint (no settings:write) — 403 too."""
    mgr = _headers_for(client, auth_headers, "mgr@example.com", "manager")
    sup = _headers_for(client, auth_headers, "sup@example.com", "support")
    for headers in (mgr, sup):
        assert (
            client.put(
                f"{SETTINGS}/animation_scope",
                json={"key": "animation_scope", "value": "per_admin"},
                headers=headers,
            ).status_code
            == 403
        )
        assert (
            client.put(
                f"{SETTINGS}/animation_parts_global",
                json={"key": "animation_parts_global", "value": '{"snow": false}'},
                headers=headers,
            ).status_code
            == 403
        )
    # Neither failed PUT stored anything.
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"
    assert prefs["animation_parts"] == {key: True for key in ANIMATION_PART_KEYS}


def test_parts_global_validation_rejected(client, auth_headers):
    """animation_parts_global is a JSON string: a non-object, an
    unknown part, or a non-bool value is a 400 — mirroring the
    per-admin animation_parts messages."""
    bad_values = [
        "not json at all",
        '"all"',
        "123",
        "null",
        "[true]",
        '{"snow": false, "fog": true}',
        '{"snow": "off"}',
        '{"snow": 0}',
        '{"Snow": false}',
        '{"": true}',
    ]
    for bad in bad_values:
        resp = client.put(
            f"{SETTINGS}/animation_parts_global",
            json={"key": "animation_parts_global", "value": bad},
            headers=auth_headers,
        )
        assert resp.status_code == 400, (bad, resp.status_code, resp.text)
    # A failed PUT stored nothing: the global parts stay all on.
    db = SessionLocal()
    try:
        assert resolve_animation_parts_global(db) == {
            key: True for key in ANIMATION_PART_KEYS
        }
    finally:
        db.close()


def test_parts_global_roundtrip(client, auth_headers):
    """A valid global-parts object stores (as a string) and reads
    back through the settings GET and through resolution."""
    _set_global_parts(client, auth_headers, {"snow": False, "aurora": False})
    stored = client.get(
        f"{SETTINGS}/animation_parts_global", headers=auth_headers
    ).json()
    assert json.loads(stored["value"]) == {"snow": False, "aurora": False}
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_parts"]["snow"] is False
    assert prefs["animation_parts"]["aurora"] is False
    assert prefs["animation_parts"]["rain"] is True


def test_resolution_global_vs_per_admin(client, auth_headers):
    """Scope global → the effective parts follow the GLOBAL store
    (the admin's own stored parts are ignored); scope per_admin →
    they follow the ADMIN's own stored parts (the global store is
    ignored)."""
    # Admin's own parts: rain off. Global parts: snow off.
    assert (
        client.put(
            BASE,
            json={"key": "animation_parts", "value": {"rain": False}},
            headers=auth_headers,
        ).status_code
        == 200
    )
    _set_global_parts(client, auth_headers, {"snow": False})

    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"
    assert prefs["animation_parts"]["snow"] is False
    assert prefs["animation_parts"]["rain"] is True

    _set_scope(client, auth_headers, "per_admin")
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "per_admin"
    assert prefs["animation_parts"]["snow"] is True
    assert prefs["animation_parts"]["rain"] is False

    me_id = _me_id(client, auth_headers)
    db = SessionLocal()
    try:
        assert resolve_animation_parts(db, me_id)["rain"] is False
        assert resolve_animation_parts(db, me_id)["snow"] is True
    finally:
        db.close()


def test_both_configs_preserved_across_scope_flips(client, auth_headers):
    """Flipping the scope never loses either stored config: global
    parts and per-admin parts each come back exactly as stored."""
    assert (
        client.put(
            BASE,
            json={"key": "animation_parts", "value": {"rain": False, "wind": False}},
            headers=auth_headers,
        ).status_code
        == 200
    )
    _set_global_parts(client, auth_headers, {"snow": False, "clouds": False})

    def _effective():
        return client.get(BASE, headers=auth_headers).json()["preferences"][
            "animation_parts"
        ]

    # Global: the global store wins.
    assert _effective()["snow"] is False
    assert _effective()["clouds"] is False
    assert _effective()["rain"] is True
    assert _effective()["wind"] is True

    # Per-admin: the admin's own store wins.
    _set_scope(client, auth_headers, "per_admin")
    assert _effective()["snow"] is True
    assert _effective()["clouds"] is True
    assert _effective()["rain"] is False
    assert _effective()["wind"] is False

    # Back to global: the global store is intact.
    _set_scope(client, auth_headers, "global")
    assert _effective()["snow"] is False
    assert _effective()["clouds"] is False
    assert _effective()["rain"] is True
    assert _effective()["wind"] is True


def test_malformed_stored_scope_and_global_parts_fall_back(client, auth_headers):
    """A stored scope that is not a known value (e.g. hand-edited)
    resolves to "global", and a malformed stored global-parts row
    resolves to all on — the read path never breaks."""
    db = SessionLocal()
    try:
        db.add(SystemSetting(key="animation_scope", value="bogus"))
        db.add(SystemSetting(key="animation_parts_global", value='{"snow": false'))
        db.commit()
        assert resolve_animation_scope(db) == "global"
        assert resolve_animation_parts_global(db) == {
            key: True for key in ANIMATION_PART_KEYS
        }
        me_id = _me_id(client, auth_headers)
        assert resolve_animation_parts(db, me_id) == {
            key: True for key in ANIMATION_PART_KEYS
        }
    finally:
        db.close()
    # The API agrees: the scope still reads "global".
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"


def test_preferences_put_rejects_scope_keys(client, auth_headers):
    """animation_scope / animation_parts_global are system settings
    — PUTting them as user preferences is a 400, and nothing is
    stored under those preference keys."""
    for key in ("animation_scope", "animation_parts_global"):
        resp = client.put(
            BASE, json={"key": key, "value": "global"}, headers=auth_headers
        )
        assert resp.status_code == 400, (key, resp.status_code, resp.text)
    prefs = client.get(BASE, headers=auth_headers).json()["preferences"]
    assert prefs["animation_scope"] == "global"
    assert prefs["animation_parts"] == {key: True for key in ANIMATION_PART_KEYS}
    # The per-admin preference key itself still works in per_admin mode.
    _set_scope(client, auth_headers, "per_admin")
    assert (
        client.put(
            BASE,
            json={"key": "animation_parts", "value": {"snow": False}},
            headers=auth_headers,
        ).status_code
        == 200
    )


def test_scope_applies_per_user_in_per_admin_mode(client, auth_headers):
    """In per-admin mode each admin still resolves their own stored
    parts (the scope switch does not merge users together)."""
    second_headers = _headers_for(client, auth_headers, "second@example.com", "admin")
    _set_scope(client, auth_headers, "per_admin")
    assert (
        client.put(
            BASE,
            json={"key": "animation_parts", "value": {"snow": False}},
            headers=auth_headers,
        ).status_code
        == 200
    )
    assert (
        client.put(
            BASE,
            json={"key": "animation_parts", "value": {"rain": False}},
            headers=second_headers,
        ).status_code
        == 200
    )
    prefs_a = client.get(BASE, headers=auth_headers).json()["preferences"]
    prefs_b = client.get(BASE, headers=second_headers).json()["preferences"]
    assert prefs_a["animation_parts"]["snow"] is False
    assert prefs_a["animation_parts"]["rain"] is True
    assert prefs_b["animation_parts"]["snow"] is True
    assert prefs_b["animation_parts"]["rain"] is False
    assert prefs_a["animation_scope"] == prefs_b["animation_scope"] == "per_admin"
