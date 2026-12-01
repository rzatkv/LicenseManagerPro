"""Per-language panel display names (v3.0.20).

The admin sets the panel's display name in Persian AND in English
(Settings -> Branding). The fa name shows only when the UI language
is Persian; the en name shows in every other language. The names are
system-wide settings (server-side, all admins, survive login) served
by the public GET /api/auth/branding endpoint. The legacy site_name
stays as the notification sender name and as the fallback for
installs that set a custom name before the per-language names
existed; a fresh install shows fa «لایسنس منیجر پرو» / en
«LicenseManagerPro» (the user's own names).
"""


def test_panel_name_keys_are_editable(client, auth_headers):
    for key, value in (
        ("site_name_fa", "پنل تست"),
        ("site_name_en", "Test Panel"),
    ):
        response = client.put(
            f"/api/settings/{key}",
            json={"key": key, "value": value},
            headers=auth_headers,
        )
        assert response.status_code == 200, (key, response.text)
        response = client.get(f"/api/settings/{key}", headers=auth_headers)
        assert response.json()["value"] == value


def test_panel_name_validation(client, auth_headers):
    """Both names are required, 1-100 characters, like site_name."""
    for key in ("site_name_fa", "site_name_en"):
        for bad in ("", "   ", "x" * 101):
            response = client.put(
                f"/api/settings/{key}",
                json={"key": key, "value": bad},
                headers=auth_headers,
            )
            assert response.status_code == 400, (key, bad[:10])


def test_branding_returns_per_language_names(client):
    """Public branding (no auth) serves both names; the defaults are
    the user's own names on a fresh install."""
    response = client.get("/api/auth/branding")
    assert response.status_code == 200
    data = response.json()
    assert data["site_name_fa"] == "لایسنس منیجر پرو"
    assert data["site_name_en"] == "LicenseManagerPro"
    # The legacy name is still served for notifications/compat.
    assert data["site_name"] == "License Manager Pro"


def test_branding_names_follow_settings(client, auth_headers):
    client.put(
        "/api/settings/site_name_fa",
        json={"key": "site_name_fa", "value": "پنل فارسی"},
        headers=auth_headers,
    )
    client.put(
        "/api/settings/site_name_en",
        json={"key": "site_name_en", "value": "Persian Panel"},
        headers=auth_headers,
    )
    data = client.get("/api/auth/branding").json()
    assert data["site_name_fa"] == "پنل فارسی"
    assert data["site_name_en"] == "Persian Panel"


def test_branding_falls_back_to_custom_legacy_name(client, auth_headers):
    """An install that set a custom legacy site_name before the
    per-language names existed keeps showing that custom name in both
    languages until the admin sets the per-language names."""
    client.put(
        "/api/settings/site_name",
        json={"key": "site_name", "value": "Acme Panel"},
        headers=auth_headers,
    )
    data = client.get("/api/auth/branding").json()
    assert data["site_name_fa"] == "Acme Panel"
    assert data["site_name_en"] == "Acme Panel"
    # Setting one language only leaves the other on the legacy name.
    client.put(
        "/api/settings/site_name_en",
        json={"key": "site_name_en", "value": "Acme EN"},
        headers=auth_headers,
    )
    data = client.get("/api/auth/branding").json()
    assert data["site_name_fa"] == "Acme Panel"
    assert data["site_name_en"] == "Acme EN"
