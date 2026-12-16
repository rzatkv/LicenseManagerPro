"""2026-12-15: the only public/external API is product license
verification. Licenses/Downloads/API-keys menus and endpoints are gone;
license records and verification remain."""

from conftest import create_license_record


def test_validate_is_the_only_license_route(client, auth_headers):
    lic = create_license_record(product="Widget", key="LIC-ONLY-0001")
    response = client.post("/api/licenses/validate", json={"key": lic["key"]})
    assert response.status_code == 200, response.text
    assert response.json()["valid"] is True
    # License CRUD is gone, with or without a JWT.
    for method, path in [
        ("get", "/api/licenses"),
        ("post", "/api/licenses"),
        ("get", f"/api/licenses/{lic['id']}"),
        ("put", f"/api/licenses/{lic['id']}"),
        ("delete", f"/api/licenses/{lic['id']}"),
        ("post", f"/api/licenses/{lic['id']}/renew"),
        ("post", f"/api/licenses/{lic['id']}/reissue"),
        ("get", f"/api/licenses/{lic['id']}/activations"),
    ]:
        for headers in (None, auth_headers):
            resp = client.request(method.upper(), path, headers=headers, json={})
            assert resp.status_code in (404, 405), (method, path, resp.status_code)


def test_api_keys_and_downloads_are_gone(client, auth_headers):
    for method, path in [
        ("get", "/api/api-keys"),
        ("post", "/api/api-keys"),
        ("get", "/api/api-keys/check-access"),
        ("get", "/api/downloads"),
        ("get", "/api/downloads/versions"),
        ("get", "/api/downloads/whmcs"),
        ("get", "/api/dashboard/license-trend"),
        ("get", "/api/dashboard/activations-trend"),
    ]:
        resp = getattr(client, method)(path, headers=auth_headers)
        assert resp.status_code == 404, (method, path, resp.status_code)


def test_module_key_header_grants_nothing(client, auth_headers):
    """A leftover X-API-Key / api-key header must not authenticate."""
    headers = {"X-API-Key": "lmp_whatever", "api-key": "lmp_whatever"}
    assert client.get("/api/products", headers=headers).status_code == 401
    assert client.get("/api/system/info", headers=headers).status_code == 401
    # Product reads still work for the admin panel (JWT).
    assert client.get("/api/products", headers=auth_headers).status_code == 200


def test_dashboard_summary_shape(client, auth_headers):
    client.post(
        "/api/products",
        json={"name": "Widget", "billing_cycles": ["monthly"]},
        headers=auth_headers,
    )
    body = client.get("/api/dashboard/summary", headers=auth_headers).json()
    assert body == {"usersCount": 1, "productsCount": 1, "customersCount": 0, "ordersCount": 0, "activeServicesCount": 0, "pendingTicketsCount": 0, "billingToday": 0, "billingMonth": 0, "billingYear": 0, "billingTotal": 0, "currency": "toman", "ticketsAwaitingReply": 0, "ticketsAssignedToMe": 0, "activeCustomersCount": 0, "onlineCustomersLastHour": None, "invoicesCreatedCount": 0, "recentTickets": [], "recentCustomers": []}


def test_search_has_no_licenses(client, auth_headers):
    create_license_record(product="Widget", key="LIC-SRCH-0001")
    body = client.get("/api/search?q=LIC-SRCH", headers=auth_headers).json()
    assert body == {"products": [], "users": []}
