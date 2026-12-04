"""M8 (v3.0.37): license keys are visible to admin/manager/support but
never to the viewer role — not in the list, not in the detail, not in
global search. The key must be absent from the raw response body for
viewer accounts (key=None server-side), not merely hidden in the UI."""

KEY = "M8-TEST-KEY-0001"


def _create_user(client, auth_headers, email, role):
    response = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role": role},
        headers=auth_headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _login(client, email, password="userpass123"):
    response = client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _setup(client, auth_headers):
    """One license + viewer/support/manager headers."""
    response = client.post(
        "/api/licenses",
        json={"key": KEY, "product": "M8 Product", "expires_in_days": 30},
        headers=auth_headers,
    )
    assert response.status_code == 201, response.text
    lic = response.json()
    assert lic["key"] == KEY  # admin sees the full key on create
    _create_user(client, auth_headers, "view@example.com", "viewer")
    _create_user(client, auth_headers, "supp@example.com", "support")
    _create_user(client, auth_headers, "mgr@example.com", "manager")
    return lic["id"], {
        "viewer": _login(client, "view@example.com"),
        "support": _login(client, "supp@example.com"),
        "manager": _login(client, "mgr@example.com"),
    }


def test_viewer_list_has_no_keys(client, auth_headers):
    lic_id, headers = _setup(client, auth_headers)
    response = client.get("/api/licenses", headers=headers["viewer"])
    assert response.status_code == 200
    assert KEY not in response.text
    rows = response.json()
    assert len(rows) == 1
    assert rows[0]["id"] == lic_id
    assert rows[0]["key"] is None
    # Everything else still visible to the viewer.
    assert rows[0]["product"] == "M8 Product"


def test_viewer_detail_has_no_key(client, auth_headers):
    lic_id, headers = _setup(client, auth_headers)
    response = client.get(f"/api/licenses/{lic_id}", headers=headers["viewer"])
    assert response.status_code == 200
    assert KEY not in response.text
    assert response.json()["key"] is None


def test_support_list_and_detail_show_keys(client, auth_headers):
    lic_id, headers = _setup(client, auth_headers)
    response = client.get("/api/licenses", headers=headers["support"])
    assert response.status_code == 200
    assert [lic["key"] for lic in response.json()] == [KEY]
    response = client.get(f"/api/licenses/{lic_id}", headers=headers["support"])
    assert response.status_code == 200
    assert response.json()["key"] == KEY


def test_manager_and_admin_show_keys(client, auth_headers):
    lic_id, headers = _setup(client, auth_headers)
    response = client.get(f"/api/licenses/{lic_id}", headers=headers["manager"])
    assert response.json()["key"] == KEY
    response = client.get(f"/api/licenses/{lic_id}", headers=auth_headers)
    assert response.json()["key"] == KEY


def test_viewer_search_does_not_reveal_key(client, auth_headers):
    lic_id, headers = _setup(client, auth_headers)
    response = client.get("/api/search?q=M8", headers=headers["viewer"])
    assert response.status_code == 200
    assert KEY not in response.text
    assert response.json()["licenses"][0]["title"] == "M8 Product"
    response = client.get("/api/search?q=M8", headers=headers["support"])
    assert response.json()["licenses"][0]["title"] == KEY
