"""Admin-configurable <meta name="description"> (Next.js migration, 2026-12-13).

The description tag used to be hardcoded in the frontend shell
("License Manager Pro - manage API keys, licenses, users and system
settings"). It is now a server-side setting (site_meta_description),
editable by the admin in Settings -> General, served by the public
GET /api/auth/branding endpoint, and applied at runtime by the
frontend (the static shell keeps the factory default; the app
updates the tag from the loaded setting after startup, and from a
localStorage cache before first paint so repeat visits never flash
the default).
"""

DEFAULT_META = (
    "License Manager Pro - manage API keys, licenses, users and system settings"
)


def test_meta_description_key_is_editable(client, auth_headers):
    response = client.put(
        "/api/settings/site_meta_description",
        json={"key": "site_meta_description", "value": "My panel — short and clear."},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    response = client.get("/api/settings/site_meta_description", headers=auth_headers)
    assert response.json()["value"] == "My panel — short and clear."


def test_meta_description_validation(client, auth_headers):
    """At most 160 characters (search-engine display limit); empty is
    allowed and reads back as the factory default."""
    response = client.put(
        "/api/settings/site_meta_description",
        json={"key": "site_meta_description", "value": "x" * 161},
        headers=auth_headers,
    )
    assert response.status_code == 400, response.text
    response = client.put(
        "/api/settings/site_meta_description",
        json={"key": "site_meta_description", "value": "x" * 160},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text


def test_branding_returns_default_meta_description(client):
    """Public branding serves the factory default on a fresh install."""
    data = client.get("/api/auth/branding").json()
    assert data["site_meta_description"] == DEFAULT_META


def test_branding_meta_description_follows_setting(client, auth_headers):
    client.put(
        "/api/settings/site_meta_description",
        json={"key": "site_meta_description", "value": "Custom panel description."},
        headers=auth_headers,
    )
    data = client.get("/api/auth/branding").json()
    assert data["site_meta_description"] == "Custom panel description."
    # Empty resets to the factory default (never serves a blank tag).
    client.put(
        "/api/settings/site_meta_description",
        json={"key": "site_meta_description", "value": ""},
        headers=auth_headers,
    )
    data = client.get("/api/auth/branding").json()
    assert data["site_meta_description"] == DEFAULT_META
