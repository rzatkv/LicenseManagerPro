"""Global search: GET /api/search?q=... (products + users only;
licenses were removed from search with the Licenses menu, 2026-12-15)."""

import pytest

from conftest import create_license_record


@pytest.fixture()
def seeded(client, auth_headers):
    product = client.post(
        "/api/products",
        json={"name": "SearchWidget", "billing_cycles": ["monthly"]},
        headers=auth_headers,
    ).json()
    create_license_record(
        product="SearchWidget", key="SRCH-KEY-0001", owner_email="buyer@example.com"
    )
    user = client.post(
        "/api/users",
        json={"email": "searchuser@example.com", "password": "password123", "role": "viewer"},
        headers=auth_headers,
    ).json()
    return {"product": product, "user": user}


def test_search_never_returns_licenses(client, auth_headers, seeded):
    for q in ("SRCH-KEY", "buyer@example", "Search"):
        body = client.get(f"/api/search?q={q}", headers=auth_headers).json()
        assert "licenses" not in body
        assert "SRCH-KEY-0001" not in str(body)


def test_search_finds_product_and_user(client, auth_headers, seeded):
    body = client.get("/api/search?q=Search", headers=auth_headers).json()
    assert any(p["title"] == "SearchWidget" for p in body["products"])
    assert any(u["title"] == "searchuser@example.com" for u in body["users"])


def test_search_empty_query_returns_empty(client, auth_headers, seeded):
    response = client.get("/api/search?q=", headers=auth_headers)
    assert response.json() == {"products": [], "users": []}


def test_search_requires_auth(client):
    assert client.get("/api/search?q=x").status_code == 401


def test_search_hides_users_from_support(client, auth_headers, seeded):
    """Support users may search products but not users."""
    client.post(
        "/api/users",
        json={"email": "support@example.com", "password": "password123", "role": "support"},
        headers=auth_headers,
    )
    login = client.post(
        "/api/auth/login",
        json={"email": "support@example.com", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    response = client.get("/api/search?q=searchuser", headers=headers)
    assert response.json()["users"] == []
    assert any(
        p["title"] == "SearchWidget"
        for p in client.get("/api/search?q=Search", headers=headers).json()["products"]
    )
