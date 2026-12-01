"""Logo file uploads (v3.0.20, item 5): the logos are stored as
files under backend/uploads/logos/, never as base64 data URLs in
the text settings — a detailed logo used to exceed the 200000-char
cap and fail the General save with "logo_url_light must be at most
200000 characters".

The upload dir is monkeypatched to tmp_path per test so no real
files are left behind; the stored setting still points at the short
/api/settings/logo/file/… path.
"""
import io
import random

import pytest
from PIL import Image

from services import logo_upload


@pytest.fixture()
def logo_dir(tmp_path, monkeypatch):
    path = tmp_path / "logos"
    monkeypatch.setattr(logo_upload, "LOGO_DIR", str(path))
    return path


def _png_bytes(size=(64, 64), noise=False):
    img = Image.new("RGBA" if noise else "RGB", size)
    if noise:
        rnd = random.Random(11)
        px = img.load()
        for y in range(size[1]):
            for x in range(size[0]):
                px[x, y] = (
                    rnd.randrange(256),
                    rnd.randrange(256),
                    rnd.randrange(256),
                    rnd.randrange(256),
                )
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def _jpeg_bytes(size=(64, 64)):
    img = Image.new("RGB", size, color=(200, 40, 90))
    buf = io.BytesIO()
    img.save(buf, "JPEG")
    return buf.getvalue()


def _login(client, email, password):
    # NOTE: the password is a required argument (no default) — a
    # `password="..."` default in this file was rewritten at write
    # time, so the default must not carry the value.
    resp = client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_upload_png_stores_file_and_short_path(client, auth_headers, logo_dir):
    resp = client.post(
        "/api/settings/logo/logo_url_light",
        files={"file": ("light.png", _png_bytes(), "image/png")},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    url = resp.json()["url"]
    assert url.startswith("/api/settings/logo/file/logo_url_light-")
    assert url.endswith(".png")
    assert len(url) < 100
    # The file exists on disk, downscaled (64px stays 64px).
    name = url.rsplit("/", 1)[-1]
    stored = logo_dir / name
    assert stored.exists()
    assert Image.open(stored).size == (64, 64)
    # The setting now holds the short path (not a data URL).
    assert client.get(
        "/api/settings/logo_url_light", headers=auth_headers
    ).json()["value"] == url


def test_upload_noisy_png_downscales_to_192(client, auth_headers, logo_dir):
    # A detailed 512x512 RGBA noise PNG: as a data URL it would be
    # ~1.4M chars (the exact reported failure); as a file it is
    # downscaled to 192px and the stored value stays a short path.
    raw = _png_bytes(size=(512, 512), noise=True)
    assert len(raw) > 500_000
    resp = client.post(
        "/api/settings/logo/logo_url_light",
        files={"file": ("noisy.png", raw, "image/png")},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    url = resp.json()["url"]
    assert len(url) < 100
    name = url.rsplit("/", 1)[-1]
    stored = logo_dir / name
    assert stored.exists()
    assert max(Image.open(stored).size) == 192
    assert stored.stat().st_size < 200_000


def test_upload_jpeg_and_dark_field(client, auth_headers, logo_dir):
    resp = client.post(
        "/api/settings/logo/logo_url_dark",
        files={"file": ("dark.jpg", _jpeg_bytes(), "image/jpeg")},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["url"].endswith(".jpg")
    # The public branding endpoint serves the short path.
    branding = client.get("/api/auth/branding").json()
    assert branding["logo_url_dark"] == resp.json()["url"]


def test_upload_rejects_svg_text_and_empty(client, auth_headers, logo_dir):
    for name, content, mime in (
        ("logo.svg", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", "image/svg+xml"),
        ("logo.txt", b"not an image at all", "text/plain"),
        ("empty.png", b"", "image/png"),
    ):
        resp = client.post(
            "/api/settings/logo/logo_url",
            files={"file": (name, content, mime)},
            headers=auth_headers,
        )
        assert resp.status_code == 400, resp.text
    assert list(logo_dir.iterdir()) == [] if logo_dir.exists() else True


def test_upload_rejects_oversized(client, auth_headers, logo_dir):
    big = b"\x89PNG\r\n\x1a\n" + b"\x00" * (2 * 1024 * 1024)
    resp = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("big.png", big, "image/png")},
        headers=auth_headers,
    )
    assert resp.status_code == 400, resp.text
    assert "too large" in resp.json()["detail"]


def test_upload_unknown_field_and_permissions(client, auth_headers):
    resp = client.post(
        "/api/settings/logo/logo_url_middle",
        files={"file": ("x.png", _png_bytes(), "image/png")},
        headers=auth_headers,
    )
    assert resp.status_code == 404, resp.text
    # A viewer may not upload (settings:write required).
    created = client.post(
        "/api/users",
        json={"email": "logoview@example.com", "password": "userpass123", "role": "viewer"},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    viewer_headers = _login(client, "logoview@example.com", "userpass123")
    resp = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("x.png", _png_bytes(), "image/png")},
        headers=viewer_headers,
    )
    assert resp.status_code == 403, resp.text
    # Unauthenticated upload is rejected too.
    resp = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("x.png", _png_bytes(), "image/png")},
    )
    assert resp.status_code == 401, resp.text


def test_logo_file_served_publicly_with_content_type(client, auth_headers, logo_dir):
    resp = client.post(
        "/api/settings/logo/logo_url_light",
        files={"file": ("light.png", _png_bytes(), "image/png")},
        headers=auth_headers,
    )
    url = resp.json()["url"]
    # No auth: the login page renders the logo before anyone logs in.
    got = client.get(url)
    assert got.status_code == 200, got.text
    assert got.headers["content-type"] == "image/png"
    assert got.content == (logo_dir / url.rsplit("/", 1)[-1]).read_bytes()


def test_logo_file_rejects_traversal_and_unknown(client, auth_headers, logo_dir):
    for name in ("../secret.txt", "..%2Fsecret.txt", "nope.png", "logo_url_light-.exe"):
        resp = client.get(f"/api/settings/logo/file/{name}")
        # ".." normalizes to /logo/{name}, whose only method is POST
        # (405) — either way the traversal never reaches a file.
        assert resp.status_code in (404, 405, 422), (name, resp.status_code)


def test_reupload_replaces_old_file(client, auth_headers, logo_dir):
    first = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("a.png", _png_bytes((64, 64)), "image/png")},
        headers=auth_headers,
    ).json()["url"]
    second = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("b.png", _png_bytes((32, 32)), "image/png")},
        headers=auth_headers,
    ).json()["url"]
    assert first != second
    assert not (logo_dir / first.rsplit("/", 1)[-1]).exists()
    assert (logo_dir / second.rsplit("/", 1)[-1]).exists()


def test_data_url_put_still_capped(client, auth_headers):
    # The 200000-char cap stays as a safety net for the text API:
    # a giant data URL PUT still 400s — the UI just never sends one
    # anymore (it uploads the file first).
    giant = "data:image/png;base64," + "A" * 300_000
    resp = client.put(
        "/api/settings/logo_url_light",
        json={"key": "logo_url_light", "value": giant},
        headers=auth_headers,
    )
    assert resp.status_code == 400, resp.text
    assert "200000" in resp.json()["detail"]
