"""Branded error pages: every code has a self-contained themed page
with no server/OS traces, and nginx maps each code to its own page."""
import os
import re

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
CODES = [400, 401, 403, 404, 405, 408, 410, 413, 414, 429,
         500, 502, 503, 504]


def test_every_code_has_branded_page():
    for code in CODES:
        path = os.path.join(ROOT, "frontend", "public", "errors",
                            f"{code}.html")
        html = open(path, encoding="utf-8").read()
        assert "WHMCS" in html
        assert 'href="/"' in html and "/#contact" in html
        # Self-contained: no external requests, works backend-down.
        assert "http://" not in html and "https://" not in html
        assert not re.search(r"nginx|ubuntu|uvicorn|fastapi",
                             html, re.I)
        # Light/dark/auto like the rest of the system (Reza 2026-12-16):
        # panel preference key + OS scheme + toggle, Vazirmatn embedded.
        assert "lmp-theme" in html and "prefers-color-scheme" in html
        assert 'data-theme="light"' in html and "setTheme('auto')" in html
        assert "Vazirmatn" in html


def test_nginx_maps_every_code():
    install = open(os.path.join(ROOT, "installation", "install.sh"),
                   encoding="utf-8").read()
    for code in CODES:
        assert f"error_page {code} /errors/{code}.html;" in install
    assert "server_tokens off;" in install
    assert "etag off;" in install
    # Global http-context drop-in: redirect/sibling vhosts leaked
    # `Server: nginx/x.y (Ubuntu)` live (2026-12-16).
    assert "license-manager-fingerprint.conf" in install
    assert "more_clear_headers Server X-Powered-By;" in install
    assert "lmp-fingerprint-redirect" in install
    # Stock nginx.conf may already set server_tokens in http context;
    # repeating it in conf.d is an emerg duplicate (live 2026-12-16).
    assert "_fp_existing" in install


def test_unknown_routes_return_404_not_spa_fallback():
    # Static export: every known route has its own .html, so an
    # SPA fallback to /index.html only masks unknown URLs as 200.
    install = open(os.path.join(ROOT, "installation", "install.sh"),
                   encoding="utf-8").read()
    waf = open(os.path.join(ROOT, "backend", "services", "waf.py"),
               encoding="utf-8").read()
    assert install.count("=404;") >= 2
    assert "=404" in waf
    assert r"try_files \$uri \$uri.html /index.html;" not in install
    assert "try_files $uri $uri.html /index.html;" not in waf
