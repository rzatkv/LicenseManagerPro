"""Installer WAF groundwork tests (2026-12-14).

The installer lays the nginx-level WAF groundwork in Step 8/10:
$INSTALL_DIR/waf/ with initial pass-through waf-http.conf /
waf-server.conf (only when absent - backend-generated config is
never overwritten), the JSON access log + logrotate, the idempotent
http-context include in /etc/nginx/nginx.conf, the server-context
include in the vhost, post-certbot include verification (nginx -t
gated, revert + warn on failure, never die), the DB-IP GeoIP
download (warn-only), and the two sudoers grants the backend WAF
apply needs (nginx -t, systemctl reload nginx - count/grammar
locked in test_sudoers_dropin.py).

These tests exercise the installer's own logic through --dry-run
and the hidden --waf-http-include / --waf-vhost-include modes, plus
static contract assertions. Only the standard library is used,
mirroring test_installer_production_tree.py.
"""

import os
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"


def _run_installer(*args, cwd=None, env=None):
    return subprocess.run(
        ["bash", str(INSTALL_SH), *args],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )


def _dry_run(tmp_path, env=None):
    target = tmp_path / "dryrun-target"
    result = _run_installer(
        "--dry-run",
        f"--install-dir={target}",
        "--domain=example.com",
        "--admin-email=admin@example.com",
        cwd=str(tmp_path),
        env=env,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return target, result.stdout + result.stderr


def _function_body(text, name):
    start = text.index(f"{name}()")
    return text[start:text.index("\n}\n", start)]


def test_dry_run_shows_waf_setup_and_initial_config(tmp_path):
    target, output = _dry_run(tmp_path)

    # Step 8 groundwork, in order, before the vhost render.
    assert "Step 8/10 - Nginx vhost + WAF" in output
    assert f"Would create the WAF directory {target}/waf" in output
    assert f"initial {target}/waf/waf-http.conf ONLY if absent" in output
    assert f"initial {target}/waf/waf-server.conf ONLY if absent" in output

    # Initial http config: loopback whitelist, pass-through maps,
    # CC zone, and the contractual JSON log format (exact keys).
    assert "geo $lmp_waf_ip_white {" in output
    assert "127.0.0.1 1;" in output
    assert "::1 1;" in output
    assert "map $remote_addr $lmp_waf_action {" in output
    assert "map $remote_addr $lmp_waf_reason {" in output
    assert 'default "pass";' in output
    assert "map $lmp_waf_ip_white $lmp_waf_cc_key {" in output
    assert "default $binary_remote_addr;" in output
    assert (
        "limit_req_zone $lmp_waf_cc_key zone=lmp_waf_cc:10m rate=20r/s;"
        in output
    )
    assert "log_format lmp_waf escape=json" in output
    for fragment in (
        '"time":"$time_iso8601"',
        '"ip":"$remote_addr"',
        '"method":"$request_method"',
        '"uri":"$request_uri"',
        '"status":"$status"',
        '"bytes":"$body_bytes_sent"',
        '"request_time":"$request_time"',
        '"upstream_time":"$upstream_response_time"',
        '"ua":"$http_user_agent"',
        '"reason":"$lmp_waf_reason"',
        '"limit_status":"$limit_req_status"',
    ):
        assert fragment in output, f"log_format key missing: {fragment}"

    # Initial server config: access log + action if-blocks, and NO
    # limit_req enforcement yet (pass-through until the backend's
    # startup sync applies the real settings).
    assert f"access_log {target}/waf/waf-access.log lmp_waf;" in output
    for code in ("200", "444", "403", "404", "502", "503"):
        assert (
            f'if ($lmp_waf_action = "{code}") {{ return {code}; }}' in output
        )
    assert "limit_req zone=lmp_waf_cc" not in output

    # Access log ownership/mode + logrotate (group is OS-dependent).
    assert f"Would create {target}/waf/waf-access.log if absent" in output
    assert "chmod 664" in output
    assert "/etc/logrotate.d/license-manager-waf" in output
    assert "daily" in output
    assert "rotate 14" in output
    assert "copytruncate" in output
    assert "su lmp www-data" in output or "su lmp nginx" in output

    # Includes: http context into nginx.conf, server context in the
    # rendered vhost.
    assert (
        f"include {target}/waf/waf-http.conf;' after the first 'http {{' "
        "line in /etc/nginx/nginx.conf" in output
    )
    assert f"    include {target}/waf/waf-server.conf;" in output

    # nginx -t gate with backup/restore: a broken config must never
    # be reloaded over the running site.
    assert "backups are restored" in output
    assert "WITHOUT reloading" in output

    # GeoIP download (warn-only) and post-certbot verification.
    assert f"{target}/waf/geoip-country.csv.gz" in output
    assert "geolite2-country-ipv4.csv" in output
    assert "geolite2-country-ipv6.csv" in output
    assert "older than 7 days" in output
    assert "Would verify the WAF server include" in output
    assert "certbot-rewritten vhost" in output


def test_dry_run_sudoers_include_waf_entries(tmp_path):
    """With nginx/systemctl present, the rendered drop-in grants
    exactly `nginx -t` and `systemctl reload nginx`."""
    stub_bin = tmp_path / "stub-bin"
    stub_bin.mkdir()
    for name in ("nginx", "systemctl"):
        stub = stub_bin / name
        stub.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        stub.chmod(0o755)
    env = dict(os.environ)
    env["PATH"] = f"{stub_bin}:{env['PATH']}"
    _, output = _dry_run(tmp_path, env=env)
    assert f"lmp ALL=(root) NOPASSWD: {stub_bin}/nginx -t" in output
    assert (
        f"lmp ALL=(root) NOPASSWD: {stub_bin}/systemctl reload nginx"
        in output
    )


def test_http_include_insert_is_idempotent(tmp_path):
    conf = tmp_path / "nginx.conf"
    conf.write_text(
        "user www-data;\n"
        "events {\n    worker_connections 768;\n}\n"
        "http {\n"
        "    sendfile on;\n"
        "    include /etc/nginx/sites-enabled/*;\n"
        "}\n",
        encoding="utf-8",
    )
    args = ("--install-dir=/opt/license-manager-pro",
            f"--waf-http-include={conf}")
    first = _run_installer(*args)
    assert first.returncode == 0, first.stdout + first.stderr
    assert first.stdout.strip() == "inserted"
    text = conf.read_text(encoding="utf-8")
    assert text.count("waf-http.conf") == 1
    # Inside the http block, directly after the opening line.
    lines = text.splitlines()
    http_at = lines.index("http {")
    assert lines[http_at + 1] == (
        "    include /opt/license-manager-pro/waf/waf-http.conf;"
    )

    second = _run_installer(*args)
    assert second.returncode == 0, second.stdout + second.stderr
    assert second.stdout.strip() == "already-present"
    assert conf.read_text(encoding="utf-8").count("waf-http.conf") == 1


def test_http_include_corrects_stale_install_dir(tmp_path):
    conf = tmp_path / "nginx.conf"
    conf.write_text(
        "http {\n"
        "    include /srv/old-install/waf/waf-http.conf;\n"
        "    sendfile on;\n"
        "}\n",
        encoding="utf-8",
    )
    result = _run_installer(
        "--install-dir=/opt/license-manager-pro",
        f"--waf-http-include={conf}",
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == "inserted"
    text = conf.read_text(encoding="utf-8")
    # Corrected in place, never duplicated (a duplicate include
    # would redefine the maps/log_format and fail nginx -t).
    assert text.count("waf-http.conf") == 1
    assert "/opt/license-manager-pro/waf/waf-http.conf" in text
    assert "/srv/old-install" not in text


def test_http_include_refuses_unparseable_config(tmp_path):
    conf = tmp_path / "nginx.conf"
    original = "events { worker_connections 768; }\n"
    conf.write_text(original, encoding="utf-8")
    result = _run_installer(
        "--install-dir=/opt/license-manager-pro",
        f"--waf-http-include={conf}",
    )
    assert result.returncode != 0
    assert "no 'http {' line found" in result.stdout + result.stderr
    assert conf.read_text(encoding="utf-8") == original


CERTBOT_VHOST = """\
server {
    server_name example.com;
    root /opt/license-manager-pro/frontend/out;
    index index.html;
    location / {
        try_files $uri $uri.html $uri/ /index.html;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'" always;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:8000;
    }
    listen 443 ssl; # managed by Certbot
    ssl_certificate /etc/letsencrypt/live/example.com/fullchain.pem;
}
server {
    if ($host = example.com) {
        return 301 https://$host$request_uri;
    } # managed by Certbot
    listen 80;
    server_name example.com;
    return 404; # managed by Certbot
}
"""


def test_vhost_include_insert_skips_redirect_block(tmp_path):
    vhost = tmp_path / "license-manager"
    vhost.write_text(CERTBOT_VHOST, encoding="utf-8")
    args = ("--install-dir=/opt/license-manager-pro",
            f"--waf-vhost-include={vhost}")

    first = _run_installer(*args)
    assert first.returncode == 0, first.stdout + first.stderr
    assert first.stdout.strip() == "changed"
    text = vhost.read_text(encoding="utf-8")
    # Exactly one include, in the serving (443) block - the certbot
    # redirect block is skipped.
    assert text.count("waf-server.conf") == 1
    assert text.index("waf-server.conf") < text.index("listen 443")
    assert text.index("waf-server.conf") < text.index("return 301")

    second = _run_installer(*args)
    assert second.returncode == 0, second.stdout + second.stderr
    assert second.stdout.strip() == "unchanged"
    assert vhost.read_text(encoding="utf-8").count("waf-server.conf") == 1


def test_vhost_include_present_hardens_redirect_then_unchanged(tmp_path):
    # The WAF include is already in the serving block, so it must not
    # be duplicated - but the certbot redirect block is still
    # unhardened (its stock 301/404 body names the web server), so
    # the first run fingerprint-hardens that block and reports
    # "changed"; the second run is a byte-exact no-op.
    vhost = tmp_path / "license-manager"
    original = CERTBOT_VHOST.replace(
        "    index index.html;\n",
        "    index index.html;\n"
        "    include /opt/license-manager-pro/waf/waf-server.conf;\n",
    )
    vhost.write_text(original, encoding="utf-8")
    args = ("--install-dir=/opt/license-manager-pro",
            f"--waf-vhost-include={vhost}")

    first = _run_installer(*args)
    assert first.returncode == 0, first.stdout + first.stderr
    assert first.stdout.strip() == "changed"
    text = vhost.read_text(encoding="utf-8")
    # Include untouched: still exactly one, in the serving block.
    assert text.count("waf-server.conf") == 1
    assert text.index("waf-server.conf") < text.index("listen 443")
    # Redirect block hardened exactly once, after the serving block.
    assert text.count("lmp-fingerprint-redirect") == 1
    assert text.index("lmp-fingerprint-redirect") > text.index("listen 443")
    assert "error_page 301 =301 /lmp-error.html;" in text
    assert "root /opt/license-manager-pro/frontend/out;" in text

    second = _run_installer(*args)
    assert second.returncode == 0, second.stdout + second.stderr
    assert second.stdout.strip() == "unchanged"
    assert vhost.read_text(encoding="utf-8") == text


def test_vhost_include_refuses_unbalanced_braces(tmp_path):
    vhost = tmp_path / "license-manager"
    original = "server {\n    location / {\n}\n"
    vhost.write_text(original, encoding="utf-8")
    result = _run_installer(
        "--install-dir=/opt/license-manager-pro",
        f"--waf-vhost-include={vhost}",
    )
    assert result.returncode != 0
    assert "unbalanced braces" in result.stdout + result.stderr
    assert vhost.read_text(encoding="utf-8") == original


def test_production_tree_keeps_waf_runtime_files(tmp_path):
    """waf/ runtime files must not trip the production-tree verify
    or be pruned (they are live runtime state, not dev artifacts)."""
    tree = tmp_path / "tree"
    for rel in (
        "backend/main.py",
        "backend/requirements.txt",
        "frontend/package.json",
        "waf/waf-http.conf",
        "waf/waf-server.conf",
        "waf/waf-access.log",
        "waf/geoip-country.csv.gz",
    ):
        path = tree / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# placeholder\n", encoding="utf-8")

    verify = _run_installer(f"--verify-production-tree={tree}")
    assert verify.returncode == 0, verify.stdout + verify.stderr
    assert "Production-tree check passed" in verify.stdout + verify.stderr

    prune = _run_installer(f"--prune-production-tree={tree}")
    assert prune.returncode == 0, prune.stdout + prune.stderr
    for rel in (
        "waf/waf-http.conf",
        "waf/waf-server.conf",
        "waf/waf-access.log",
        "waf/geoip-country.csv.gz",
    ):
        assert (tree / rel).is_file(), f"{rel} was pruned"


def test_waf_safety_invariants_in_installer():
    text = INSTALL_SH.read_text(encoding="utf-8")

    # The vhost render carries the server-context include.
    vhost = _function_body(text, "render_nginx_vhost")
    assert "    include $INSTALL_DIR/waf/waf-server.conf;" in vhost

    # Existing (backend-generated) config is never overwritten.
    setup = _function_body(text, "setup_waf_files")
    assert '[ -f "$waf_dir/waf-http.conf" ]' in setup
    assert '[ -f "$waf_dir/waf-server.conf" ]' in setup
    assert "never overwritten" in setup

    # Post-certbot verification: backup, nginx -t gate, restore on
    # failure, and warn-only - it must never die and take the
    # install (or the site) down with it.
    certbot = _function_body(text, "ensure_waf_include_after_certbot")
    assert "die " not in certbot
    assert "nginx -t" in certbot
    assert 'cp -a "$backup" "$NGINX_VHOST_FILE"' in certbot
    assert "warn " in certbot

    # Step 8: previous nginx.conf/vhost restored, no reload of a
    # broken config.
    assert "the running nginx was NOT reloaded" in text

    # GeoIP: GeoLite2 (sapics/ip-location-db) primary - both CSVs,
    # validated (size + line shape) before the merged gzip replaces
    # the old file; repair always refreshes (replaces a legacy
    # DB-IP file); DB-IP previous-month fallback only when GeoLite2
    # fails and no usable file exists; warn-only throughout.
    geoip = _function_body(text, "download_geoip")
    assert "sapics/ip-location-db/releases/download/latest" in geoip
    assert "geolite2-country-${pair%%:*}.csv" in geoip
    assert '"ipv4:$tmp_v4" "ipv6:$tmp_v6"' in geoip
    assert "--max-time 180" in geoip
    assert "50000" in geoip
    assert '[ "$REPAIR" != "1" ]' in geoip
    assert "-le 7" in geoip
    # Fallback order: GeoLite2 first, DB-IP after, and the DB-IP
    # branch is only reached when no dest file exists.
    assert geoip.index("geolite2-country") < geoip.index("dbip-country-lite")
    assert 'keeping the existing $dest' in geoip
    assert "--max-time 120" in geoip
    assert '"1f8b"' in geoip
    assert "1048576" in geoip
    assert 'for ym in "$cur_month" "$prev_month"' in geoip
    assert "dbip-country-lite-$ym.csv.gz" in geoip
    assert "die " not in geoip


def test_challenge_wiring_and_threat_feeds(tmp_path):
    """Suspicious-IP challenge (2026-12-14): vhost auth_request +
    error_pages, initial pass-through map/locations, and the
    threat-IP database downloads (warn-only, validated)."""
    _target, output = _dry_run(tmp_path)
    # Vhost: auth_request on the eligibility variable, 401 to the
    # challenge page, backend errors fail open.
    assert "auth_request /__lmp_waf_challenge_check;" in output
    assert "error_page 401 = @lmp_waf_challenge;" in output
    assert ("error_page 500 502 503 504 = "
            "@lmp_waf_challenge_failopen;") in output
    # Initial configs define the map (skip) and locations so
    # nginx -t passes before the backend's first sync.
    assert "location = /__lmp_waf_challenge_check {" in output
    assert "location @lmp_waf_challenge {" in output
    assert "location @lmp_waf_challenge_failopen {" in output
    # Threat feeds announced in dry-run with all four sources.
    assert "threat-IP databases" in output
    for name in ("firehol", "spamhaus", "tor", "ipsum"):
        assert f"{name} ->" in output

    text = INSTALL_SH.read_text(encoding="utf-8")
    feeds = _function_body(text, "download_threat_feeds")
    assert "firehol/blocklist-ipsets" in feeds
    assert "spamhaus.org/drop/drop.txt" in feeds
    assert "spamhaus.org/drop/dropv6.txt" in feeds
    assert "check.torproject.org/torbulkexitlist" in feeds
    assert "stamparm/ipsum" in feeds
    assert "warn " in feeds
    assert "die " not in feeds
    # Called beside download_geoip in both dry-run and real paths.
    assert text.count("    download_threat_feeds\n") == 2
