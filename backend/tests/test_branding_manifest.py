"""Dynamic PWA manifest + favicon logo serving (2026-12-14).

Reza's bugs on mrwhmcs.ir: the browser tab kept the factory
License Manager Pro logo although a new logo was configured, and
the installed PWA saved as "License Manager Pro" instead of the
configured site name. Root causes: uploaded SVG logos were served
with Content-Disposition: attachment, which browsers refuse as a
favicon; and the manifest was a static file with factory
name/icons. The manifest is now generated from branding settings
(public, like /auth/branding) and SVG logos are served inline
under a sandbox CSP.
"""


def _set(client, auth_headers, key, value):
    resp = client.put(
        f"/api/settings/{key}",
        json={"key": key, "value": value},
        headers=auth_headers,
    )
    assert resp.status_code == 200, (key, resp.text)


def test_manifest_defaults(client):
    resp = client.get("/api/auth/manifest.webmanifest")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/manifest+json")
    assert resp.headers["cache-control"] == "no-cache"
    data = resp.json()
    assert data["name"] == "License Manager Pro"
    assert data["short_name"] == "License Manager Pro"
    assert data["start_url"] == "/admin"
    assert data["scope"] == "/admin/"
    assert data["display"] == "standalone"
    assert any(i["src"] == "/icons/icon-512.png" for i in data["icons"])


def test_manifest_name_follows_settings(client, auth_headers):
    _set(client, auth_headers, "site_name_fa", "آقای WHMCS")
    data = client.get("/api/auth/manifest.webmanifest").json()
    assert data["name"] == "آقای WHMCS"
    assert data["short_name"] == "آقای WHMCS"


def test_manifest_legacy_custom_name_wins(client, auth_headers):
    _set(client, auth_headers, "site_name", "Acme Panel")
    _set(client, auth_headers, "site_name_fa", "پنل فارسی")
    data = client.get("/api/auth/manifest.webmanifest").json()
    assert data["name"] == "Acme Panel"


def test_manifest_icon_follows_logo(client, auth_headers):
    _set(
        client, auth_headers, "logo_url_light",
        "/api/settings/logo/file/abc123.svg",
    )
    data = client.get("/api/auth/manifest.webmanifest").json()
    first = data["icons"][0]
    assert first["src"] == "/api/settings/logo/file/abc123.svg"
    assert first["type"] == "image/svg+xml"
    assert first["sizes"] == "any"
    # Factory PNGs remain for installability.
    assert any(i["sizes"] == "512x512" for i in data["icons"])


def test_manifest_raster_logo_icon(client, auth_headers):
    _set(
        client, auth_headers, "logo_url_light",
        "/api/settings/logo/file/abc123.png",
    )
    data = client.get("/api/auth/manifest.webmanifest").json()
    assert data["icons"][0]["type"] == "image/png"
    assert data["icons"][0]["sizes"] == "192x192"


def test_manifest_data_url_logo_not_an_icon(client, auth_headers):
    _set(
        client, auth_headers, "logo_url_light",
        "data:image/png;base64,iVBORw0KGgo=",
    )
    data = client.get("/api/auth/manifest.webmanifest").json()
    assert all(not i["src"].startswith("data:") for i in data["icons"])


def test_svg_logo_served_inline_with_sandbox_csp(client, auth_headers, tmp_path, monkeypatch):
    from services import logo_upload

    monkeypatch.setattr(logo_upload, "LOGO_DIR", str(tmp_path / "logos"))
    svg = (
        b"<svg xmlns='http://www.w3.org/2000/svg' width='120' height='40'>"
        b"<rect width='120' height='40' fill='red'/></svg>"
    )
    resp = client.post(
        "/api/settings/logo/logo_url_light",
        files={"file": ("light.svg", svg, "image/svg+xml")},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    url = resp.json()["url"]
    got = client.get(url)  # public, like the favicon fetch
    assert got.status_code == 200
    assert got.headers["content-type"] == "image/svg+xml"
    # Inline (no attachment) so browsers accept it as the favicon;
    # sandbox CSP keeps direct navigation script-free.
    assert "attachment" not in got.headers.get("content-disposition", "")
    assert "sandbox" in got.headers.get("content-security-policy", "")
