"""Fingerprinting (2026-12-13): no panel response may name a technology,
version or OS — no `Server: uvicorn`, no `X-Powered-By`, no OS string.

Two layers are tested here:
  * the app-level middleware (fingerprint_headers_middleware), which
    strips any such header the app or a dependency sets — tested
    directly against a probe app that deliberately sets both headers;
  * the real app's own endpoints, which must carry neither header (the
    `Server: uvicorn` header uvicorn itself adds is removed by the
    --no-server-header flag in the systemd unit, not by the middleware —
    see installation/install.sh render_systemd_unit — and is verified by
    curl against a local uvicorn run, not by these tests).
Security headers (CSP etc.) must survive the stripping untouched.
"""
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from main import fingerprint_headers_middleware

# Paths the detector-visible surface exposes without auth.
# Audit fix D#7: /docs and /openapi.json are disabled by default, so
# they are 404s (checked separately below) — not 200s.
PUBLIC_PATHS = ("/", "/api/system/ready")
DISABLED_DOC_PATHS = ("/docs", "/openapi.json", "/redoc")

FORBIDDEN = ("server", "x-powered-by")
FORBIDDEN_VALUES = ("uvicorn", "nginx", "ubuntu", "fastapi", "starlette")


def test_middleware_strips_technology_headers_set_by_a_handler():
    """A handler that sets Server/X-Powered-By must not leak them."""
    probe = FastAPI()

    @probe.get("/probe")
    def _probe():
        return JSONResponse(
            content={"ok": True},
            headers={"Server": "uvicorn", "X-Powered-By": "FastAPI"},
        )

    probe.middleware("http")(fingerprint_headers_middleware)
    with TestClient(probe) as client:
        response = client.get("/probe")
    assert response.status_code == 200
    for name in FORBIDDEN:
        assert name not in response.headers, response.headers


def test_middleware_strips_headers_on_error_responses_too():
    """Error responses (e.g. 404) go through the middleware as well."""
    probe = FastAPI()
    probe.middleware("http")(fingerprint_headers_middleware)
    with TestClient(probe, raise_server_exceptions=False) as client:
        response = client.get("/no-such-path")
    assert response.status_code == 404
    for name in FORBIDDEN:
        assert name not in response.headers, response.headers


def test_real_endpoints_carry_no_technology_headers(client):
    """Every public endpoint of the real app: no Server, no X-Powered-By."""
    for path in PUBLIC_PATHS:
        response = client.get(path)
        assert response.status_code == 200, (path, response.text)
        for name in FORBIDDEN:
            assert name not in response.headers, (path, dict(response.headers))
        for value in FORBIDDEN_VALUES:
            assert value not in " ".join(response.headers.values()).lower(), (
                path,
                dict(response.headers),
            )


def test_disabled_docs_paths_404_without_technology_headers(client):
    """Audit fix D#7: /docs, /redoc and /openapi.json are disabled by
    default — they 404, and the 404 carries no technology headers."""
    for path in DISABLED_DOC_PATHS:
        response = client.get(path)
        assert response.status_code == 404, (path, response.text)
        for name in FORBIDDEN:
            assert name not in response.headers, (path, dict(response.headers))
        for value in FORBIDDEN_VALUES:
            assert value not in " ".join(response.headers.values()).lower(), (
                path,
                dict(response.headers),
            )


def test_security_headers_survive_fingerprint_stripping(client):
    """Stripping must not touch the security headers (CSP etc.)."""
    response = client.get("/api/system/ready")
    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert "content-security-policy" in response.headers
    assert response.headers["strict-transport-security"].startswith(
        "max-age=31536000"
    )
    assert "x-request-id" in response.headers
