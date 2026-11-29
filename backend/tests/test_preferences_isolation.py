"""Per-admin preferences isolation (diagnostic): dashboard layout and
theme must be stored and read back separately for each admin."""
import json


def _login_as(client, email, password):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_preferences_are_isolated_per_admin(client, auth_headers):
    # Second admin.
    resp = client.post(
        "/api/users",
        json={"email": "admin2@example.com", "password": "admin2pass123", "role": "admin"},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    headers2 = _login_as(client, "admin2@example.com", "admin2pass123")

    layout_a = {"order": ["summary", "trend", "status"], "sizes": {"trend": "L"}, "collapsed": {}, "ranges": {"trend": 14}}
    layout_b = {"order": ["summary", "status", "trend"], "sizes": {"trend": "S"}, "collapsed": {"status": True}, "ranges": {"trend": 7}}

    # Admin A saves a layout + theme.
    resp = client.put("/api/users/me/preferences", json={"key": "dashboard", "value": layout_a}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    resp = client.put("/api/users/me/preferences", json={"key": "theme", "value": {"mode": "dark", "preset": "ocean", "custom": {}}}, headers=auth_headers)
    assert resp.status_code == 200, resp.text

    # Admin B saves a DIFFERENT layout + theme.
    resp = client.put("/api/users/me/preferences", json={"key": "dashboard", "value": layout_b}, headers=headers2)
    assert resp.status_code == 200, resp.text
    resp = client.put("/api/users/me/preferences", json={"key": "theme", "value": {"mode": "light", "preset": "default", "custom": {}}}, headers=headers2)
    assert resp.status_code == 200, resp.text

    # Each admin reads back ONLY their own.
    resp = client.get("/api/users/me/preferences", headers=auth_headers)
    prefs_a = resp.json()["preferences"]
    assert prefs_a["dashboard"]["order"] == layout_a["order"], prefs_a
    assert prefs_a["dashboard"]["sizes"] == layout_a["sizes"], prefs_a
    assert prefs_a["theme"]["preset"] == "ocean", prefs_a

    resp = client.get("/api/users/me/preferences", headers=headers2)
    prefs_b = resp.json()["preferences"]
    assert prefs_b["dashboard"]["order"] == layout_b["order"], prefs_b
    assert prefs_b["dashboard"]["sizes"] == layout_b["sizes"], prefs_b
    assert prefs_b["dashboard"]["collapsed"] == {"status": True}, prefs_b
    assert prefs_b["theme"]["preset"] == "default", prefs_b
