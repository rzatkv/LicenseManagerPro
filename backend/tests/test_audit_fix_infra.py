"""Security-audit FIX regression tests (worker: data + infrastructure).

Adapted from the Phase-1 PoCs in test_audit_poc_injection.py, which
asserted the VULNERABLE behaviour — every test here asserts the SECURE
behaviour instead. Run ONLY this file:

    ~/workspace/lmp-venv/bin/pytest backend/tests/test_audit_fix_infra.py -q

Then: rm -f backend/tests/test.db-journal

Caveat (no MySQL on this VM): the SQL-runner deny-list and the
destructive gate are verified on SQLite. The rejection happens before
the driver executes anything, so the checks are driver-independent —
but a live MySQL confirmation on the server is still needed for the
MySQL-only statements (GRANT / INTO OUTFILE / LOAD_FILE).
"""
import base64
import hashlib
import os
import subprocess
import sys
from pathlib import Path

import pytest

from database import SessionLocal, engine
from models import ApiKey
from services import api_keys as api_key_service
from services import database_admin as db_admin
from services import updates as update_service

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"
UPDATE_SH = REPO_ROOT / "scripts" / "update.sh"
UPDATE_BACKUP_SH = REPO_ROOT / "scripts" / "update_backup.sh"

DB = "test"  # sqlite_db_name() of the conftest test.db


def _conn():
    return engine.connect()


def _make_fix_table(conn, name="fix_t"):
    conn.exec_driver_sql(f"DROP TABLE IF EXISTS {name}")
    conn.exec_driver_sql(
        f"CREATE TABLE {name} (id INTEGER PRIMARY KEY, label TEXT)")
    conn.exec_driver_sql(
        f"INSERT INTO {name} (id, label) VALUES (1, 'hello'), (2, 'world')")
    conn.commit()


def _count(conn, name="fix_t"):
    return conn.exec_driver_sql(f"SELECT COUNT(*) FROM {name}").scalar()


def _sql(client, auth_headers, sql, confirm=False, database=None):
    body = {"sql": sql, "confirm": confirm}
    if database is not None:
        body["database"] = database
    return client.post("/api/database/sql", headers=auth_headers, json=body)


# ===========================================================================
# C-F1 (HIGH, MySQL-only): SQL runner has no screen for privilege / file ops
# ===========================================================================

_FORBIDDEN = (
    "GRANT ALL PRIVILEGES ON *.* TO 'evil'@'%'",
    "REVOKE ALL PRIVILEGES ON *.* FROM 'evil'@'%'",
    "CREATE USER 'evil'@'%' IDENTIFIED BY 'x'",
    "ALTER USER 'evil'@'%' IDENTIFIED BY 'y'",
    "DROP USER 'evil'@'%'",
    "SET PASSWORD FOR 'evil'@'%' = 'z'",
    "SELECT 'pwned' INTO OUTFILE '/tmp/lmp_audit_fix_outfile'",
    "SELECT 'pwned' INTO DUMPFILE '/tmp/lmp_audit_fix_dumpfile'",
    "SELECT LOAD_FILE('/etc/passwd')",
    "LOAD DATA INFILE '/tmp/x' INTO TABLE fix_t",
    # Case-insensitive, and a GRANT after a comment line (the comment
    # must not hide the real operation on the next line).
    "grant all privileges on *.* to 'evil'@'%'",
    "-- just a comment\nGRANT ALL PRIVILEGES ON *.* TO 'evil'@'%'",
    "/* GRANT */ SELECT LOAD_FILE('/etc/passwd')",
)


@pytest.mark.parametrize("sql", _FORBIDDEN)
def test_sql_runner_refuses_forbidden_operations(sql):
    """Each denied keyword is caught before the driver runs anything."""
    assert db_admin.find_forbidden_operation(sql) is not None, sql
    conn = _conn()
    try:
        with pytest.raises(db_admin.DatabaseValidationError) as excinfo:
            db_admin.run_sql(conn, None, sql, confirm=True)
        assert "not allowed" in excinfo.value.detail.lower()
    finally:
        conn.close()


def test_sql_runner_forbidden_not_triggered_by_literals():
    """A keyword inside a string literal is data, not an operation —
    INSERT ... VALUES ('GRANT') must still work."""
    assert db_admin.find_forbidden_operation(
        "INSERT INTO t VALUES ('GRANT')") is None
    assert db_admin.find_forbidden_operation(
        "SELECT '-- GRANT'") is None
    # A GRANT that exists only inside a comment is not an operation.
    assert db_admin.find_forbidden_operation(
        "-- GRANT ALL PRIVILEGES ON *.* TO 'evil'@'%'\nSELECT 1") is None
    conn = _conn()
    try:
        _make_fix_table(conn)
        result = db_admin.run_sql(
            conn, None,
            "INSERT INTO fix_t (id, label) VALUES (3, 'GRANT')",
            confirm=False)
        assert result["affected_rows"] == 1
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


def test_sql_runner_forbidden_via_http(client, auth_headers):
    for sql in (
        "GRANT ALL PRIVILEGES ON *.* TO 'evil'@'%'",
        "SELECT 'pwned' INTO OUTFILE '/tmp/lmp_audit_fix_outfile'",
        "SELECT LOAD_FILE('/etc/passwd')",
    ):
        response = _sql(client, auth_headers, sql, confirm=True)
        assert response.status_code == 400, (sql, response.text)
        assert "not allowed" in response.json()["detail"].lower()


def test_import_refuses_forbidden_operations(client, auth_headers):
    response = client.post(
        "/api/database/import", headers=auth_headers,
        json={"database": DB,
              "sql": "CREATE USER 'evil'@'%' IDENTIFIED BY 'x'; "
                     "GRANT ALL PRIVILEGES ON *.* TO 'evil'@'%';"})
    assert response.status_code == 400, response.text
    assert "not allowed" in response.json()["detail"].lower()


def test_sql_runner_normal_statements_still_work(client, auth_headers):
    response = _sql(client, auth_headers, "SELECT 1 AS one")
    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"one": 1}]
    conn = _conn()
    try:
        _make_fix_table(conn)
        response = _sql(
            client, auth_headers,
            "INSERT INTO fix_t (id, label) VALUES (3, 'ok')")
        assert response.status_code == 200, response.text
        assert _count(conn) == 3
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


# ===========================================================================
# C-F2 (MEDIUM): destructive-confirm gate bypassed (WHERE 1=1, CTE, REPLACE)
# ===========================================================================

def test_destructive_gate_delete_where_1_eq_1(client, auth_headers):
    conn = _conn()
    try:
        _make_fix_table(conn)
        response = _sql(client, auth_headers,
                        "DELETE FROM fix_t WHERE 1=1")
        assert response.status_code == 400, response.text
        assert "confirm" in response.json()["detail"].lower()
        assert _count(conn) == 2  # nothing was deleted
        response = _sql(client, auth_headers,
                        "DELETE FROM fix_t WHERE 1=1", confirm=True)
        assert response.status_code == 200, response.text
        assert _count(conn) == 0
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


def test_destructive_gate_update_with_where(client, auth_headers):
    conn = _conn()
    try:
        _make_fix_table(conn)
        response = _sql(client, auth_headers,
                        "UPDATE fix_t SET label = 'x' WHERE id = 1")
        assert response.status_code == 400, response.text
        assert "confirm" in response.json()["detail"].lower()
        response = _sql(client, auth_headers,
                        "UPDATE fix_t SET label = 'x' WHERE id = 1",
                        confirm=True)
        assert response.status_code == 200, response.text
        assert conn.exec_driver_sql(
            "SELECT label FROM fix_t WHERE id = 1").scalar() == "x"
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


def test_destructive_gate_cte_delete(client, auth_headers):
    conn = _conn()
    try:
        _make_fix_table(conn)
        assert db_admin.is_destructive(
            "WITH _x AS (SELECT 1) DELETE FROM fix_t") is True
        response = _sql(client, auth_headers,
                        "WITH _x AS (SELECT 1) DELETE FROM fix_t")
        assert response.status_code == 400, response.text
        assert _count(conn) == 2
        response = _sql(client, auth_headers,
                        "WITH _x AS (SELECT 1) DELETE FROM fix_t",
                        confirm=True)
        assert response.status_code == 200, response.text
        assert _count(conn) == 0
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


def test_destructive_gate_replace_into(client, auth_headers):
    conn = _conn()
    try:
        _make_fix_table(conn)
        assert db_admin.is_destructive(
            "REPLACE INTO fix_t (id, label) VALUES (1, 'pwned')") is True
        response = _sql(
            client, auth_headers,
            "REPLACE INTO fix_t (id, label) VALUES (1, 'pwned')")
        assert response.status_code == 400, response.text
        assert conn.exec_driver_sql(
            "SELECT label FROM fix_t WHERE id = 1").scalar() == "hello"
        response = _sql(
            client, auth_headers,
            "REPLACE INTO fix_t (id, label) VALUES (1, 'pwned')",
            confirm=True)
        assert response.status_code == 200, response.text
        assert conn.exec_driver_sql(
            "SELECT label FROM fix_t WHERE id = 1").scalar() == "pwned"
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS fix_t")
        conn.commit()
        conn.close()


# ===========================================================================
# C-F3 (LOW): SVG validation gaps (smuggled script vectors)
# ===========================================================================

SVG_XSLT_PI = (b'<?xml version="1.0"?>'
               b'<?xml-stylesheet type="text/xsl" '
               b'href="data:text/xsl;base64,PHN0eWxlc2hlZXQ+"?>'
               b'<svg xmlns="http://www.w3.org/2000/svg">'
               b'<rect width="10" height="10"/></svg>')
SVG_ANIMATE_JS = (b'<svg xmlns="http://www.w3.org/2000/svg">'
                  b'<a><animate attributeName="href" '
                  b'values="javascript:alert(document.domain)"/>'
                  b'<text>click</text></a></svg>')
SVG_SET_JS = (b'<svg xmlns="http://www.w3.org/2000/svg">'
              b'<a><set attributeName="href" '
              b'to="javascript:alert(document.domain)"/>'
              b'<text>click</text></a></svg>')
SVG_DATA_HTML_LINK = (b'<svg xmlns="http://www.w3.org/2000/svg">'
                      b'<a xlink:href="data:text/html;base64,'
                      b'PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" '
                      b'xmlns:xlink="http://www.w3.org/1999/xlink">'
                      b'<text>click</text></a></svg>')
SVG_ANIMATE_HREF = (b'<svg xmlns="http://www.w3.org/2000/svg">'
                    b'<animate href="#x" attributeName="x" values="1"/>'
                    b'</svg>')
SVG_CLEAN = (b'<svg xmlns="http://www.w3.org/2000/svg" width="10" '
             b'height="10"><rect width="10" height="10" fill="red"/>'
             b'</svg>')
# 1x1 transparent PNG.
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def test_svg_validation_rejects_smuggled_vectors():
    from fastapi import HTTPException

    from services.logo_upload import validate_svg

    for payload in (SVG_XSLT_PI, SVG_ANIMATE_JS, SVG_SET_JS,
                    SVG_DATA_HTML_LINK, SVG_ANIMATE_HREF):
        with pytest.raises(HTTPException) as excinfo:
            validate_svg(payload)
        assert excinfo.value.status_code == 400, payload


def test_svg_validation_accepts_clean_svg():
    from services.logo_upload import validate_svg

    validate_svg(SVG_CLEAN)  # must not raise


def test_svg_upload_smuggled_vectors_rejected(client, auth_headers):
    for payload in (SVG_XSLT_PI, SVG_ANIMATE_JS, SVG_SET_JS,
                    SVG_DATA_HTML_LINK):
        response = client.post(
            "/api/settings/logo/logo_url", headers=auth_headers,
            files={"file": ("x.svg", payload, "image/svg+xml")})
        assert response.status_code == 400, response.text


def test_svg_upload_clean_served_as_attachment(client, auth_headers):
    from services import logo_upload as lu

    response = client.post(
        "/api/settings/logo/logo_url", headers=auth_headers,
        files={"file": ("clean.svg", SVG_CLEAN, "image/svg+xml")})
    assert response.status_code == 200, response.text
    url = response.json()["url"]
    try:
        got = client.get(url)
        assert got.status_code == 200
        assert got.headers["content-type"].startswith("image/svg+xml")
        assert got.content == SVG_CLEAN
        # Served as a download, never inline: a browser navigating to
        # the URL must not execute the document.
        assert "attachment" in got.headers.get("content-disposition", "")
    finally:
        name = url.rsplit("/", 1)[-1]
        os.unlink(os.path.join(lu.LOGO_DIR, name))


def test_raster_logo_still_served_inline(client, auth_headers):
    """The attachment disposition is SVG-only; raster logos stay inline."""
    from services import logo_upload as lu

    response = client.post(
        "/api/settings/logo/logo_url", headers=auth_headers,
        files={"file": ("dot.png", PNG_1X1, "image/png")})
    assert response.status_code == 200, response.text
    url = response.json()["url"]
    try:
        got = client.get(url)
        assert got.status_code == 200
        assert "attachment" not in got.headers.get("content-disposition", "")
    finally:
        name = url.rsplit("/", 1)[-1]
        os.unlink(os.path.join(lu.LOGO_DIR, name))


# ===========================================================================
# D#1 (HIGH per worker D — VERIFY FIRST): audit log stores secrets verbatim
# ===========================================================================

def test_audit_log_redacts_row_secrets(client, auth_headers):
    """D#1 PoC: insert a row with password / totp_secret columns, then
    check GET /api/audit-logs does NOT return the values. The e3b926f
    sanitizer already covers this — this test pins that behaviour."""
    conn = _conn()
    try:
        _sql(client, auth_headers,
             "CREATE TABLE secret_probe (id INTEGER PRIMARY KEY, "
             "username TEXT, password TEXT, totp_secret TEXT)")
        response = client.post(
            f"/api/database/{DB}/tables/secret_probe/rows",
            headers=auth_headers,
            json={"values": {"username": "alice",
                             "password": "s3cr3t-value-123",
                             "totp_secret": "TOTPSEED-VALUE-456"}})
        assert response.status_code == 201, response.text
        listed = client.get("/api/audit-logs", headers=auth_headers)
        assert listed.status_code == 200, listed.text
        assert "s3cr3t-value-123" not in listed.text
        assert "TOTPSEED-VALUE-456" not in listed.text
        assert "[redacted]" in listed.text
    finally:
        conn.exec_driver_sql("DROP TABLE IF EXISTS secret_probe")
        conn.commit()
        conn.close()


# ===========================================================================
# D#7 (LOW): /docs + /openapi.json public unauthenticated
# ===========================================================================

def test_docs_disabled_by_default(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        response = client.get(path)
        assert response.status_code == 404, path


def test_docs_enabled_with_flag(tmp_path):
    """With LMP_ENABLE_DOCS=1 the docs come back (fresh process: the
    flag is read when the FastAPI app is constructed at import)."""
    db_path = tmp_path / "docs_flag.db"
    code = (
        "import os, sys\n"
        "os.environ['DATABASE_URL'] = 'sqlite:///%s'\n"
        "os.environ['SECRET_KEY'] = 'test-secret-key-for-pytest-only-32'\n"
        "os.environ['LMP_ENABLE_DOCS'] = '1'\n"
        "sys.path.insert(0, %r)\n"
        "from fastapi.testclient import TestClient\n"
        "from main import app\n"
        "with TestClient(app) as c:\n"
        "    assert c.get('/docs').status_code == 200\n"
        "    assert c.get('/openapi.json').status_code == 200\n"
        % (db_path, str(Path(__file__).resolve().parent.parent))
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr


# ===========================================================================
# D#10 (LOW): API-key secrets unsalted fast SHA-256
# ===========================================================================

def test_api_key_hash_is_hmac_not_plain_sha256():
    secret = "lmp_test_secret_123"
    assert api_key_service.hash_api_key(secret) != hashlib.sha256(
        secret.encode("utf-8")).hexdigest()
    # Deterministic for the same pepper.
    assert (api_key_service.hash_api_key(secret)
            == api_key_service.hash_api_key(secret))


def test_new_api_key_verifies_via_hmac(client, auth_headers):
    created = client.post(
        "/api/api-keys", headers=auth_headers,
        json={"access_rights": ["get_license_info"],
              "expires_in_days": 30})
    assert created.status_code == 201, created.text
    plain = created.json()["plain_key"]
    response = client.get("/api/api-keys/check-access",
                          headers={"api-key": plain})
    assert response.status_code == 200, response.text


def test_legacy_sha256_key_verifies_and_upgrades(client, auth_headers):
    """A pre-HMAC row (plain SHA-256) still validates, and the stored
    hash is upgraded to HMAC on first use. Existing keys keep working."""
    secret = "lmp_legacy_key_456"
    legacy_hash = hashlib.sha256(secret.encode("utf-8")).hexdigest()
    db = SessionLocal()
    try:
        db.add(ApiKey(key=api_key_service.key_prefix(secret),
                      key_hash=legacy_hash, scopes="[]",
                      access_rights="get_license_info"))
        db.commit()
    finally:
        db.close()
    response = client.get("/api/api-keys/check-access",
                          headers={"api-key": secret})
    assert response.status_code == 200, response.text
    db = SessionLocal()
    try:
        row = db.query(ApiKey).filter(
            ApiKey.key == api_key_service.key_prefix(secret)).first()
        assert row is not None
        assert row.key_hash == api_key_service.hash_api_key(secret)
        assert row.key_hash != legacy_hash
    finally:
        db.close()
    # Still valid after the upgrade (HMAC path now).
    response = client.get("/api/api-keys/check-access",
                          headers={"api-key": secret})
    assert response.status_code == 200, response.text


def test_duplicate_of_legacy_key_rejected(client, auth_headers):
    secret = "lmp_legacy_key_789"
    legacy_hash = hashlib.sha256(secret.encode("utf-8")).hexdigest()
    db = SessionLocal()
    try:
        db.add(ApiKey(key=api_key_service.key_prefix(secret),
                      key_hash=legacy_hash, scopes="[]",
                      access_rights="get_license_info"))
        db.commit()
    finally:
        db.close()
    response = client.post(
        "/api/api-keys", headers=auth_headers,
        json={"key": secret, "access_rights": ["get_license_info"],
              "expires_in_days": 30})
    assert response.status_code == 400, response.text


# ===========================================================================
# D#12 (LOW): no size cap on tarball download
# ===========================================================================

def test_tarball_size_cap_constant():
    assert update_service.MAX_TARBALL_BYTES == 512 * 1024 * 1024


def test_tarball_download_over_cap_aborted(monkeypatch, tmp_path):
    """A download past the cap aborts with an error and leaves no
    partial file — both when Content-Length already says so and when
    the size is only discovered while streaming (no Content-Length).
    The cap is shrunk for the test (the mechanism, not the 512 MB
    constant, is what is exercised)."""
    import io
    import tarfile

    import httpx

    monkeypatch.setattr(update_service, "MAX_TARBALL_BYTES", 1024)
    monkeypatch.setattr(update_service, "UPDATES_DIR", tmp_path)
    # Random bytes: gzip cannot compress them, so the payload stays
    # over the 1024-byte test cap.
    big = os.urandom(2048)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tf:
        info = tarfile.TarInfo("hello.txt")
        info.size = len(big)
        tf.addfile(info, io.BytesIO(big))
    payload = buffer.getvalue()
    assert len(payload) > 1024

    def handler(request):
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(200, json={
                "tag_name": "v3.1.0",
                "tarball_url": "https://codeload.github.com/o/r/tar.gz/refs/tags/v3.1.0",
            })
        return httpx.Response(200, content=payload)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        update_service, "create_github_client",
        lambda timeout=10.0: httpx.Client(
            transport=transport, timeout=timeout, trust_env=False))
    with pytest.raises(ValueError, match="too large"):
        update_service.stage_update()
    assert list(tmp_path.iterdir()) == []  # no partial file left

    # Same, but with no Content-Length: the per-chunk counter fires.
    def streaming_handler(request):
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(200, json={
                "tag_name": "v3.1.0",
                "tarball_url": "https://codeload.github.com/o/r/tar.gz/refs/tags/v3.1.0",
            })
        return httpx.Response(200, stream=httpx.ByteStream(payload))

    transport = httpx.MockTransport(streaming_handler)
    monkeypatch.setattr(
        update_service, "create_github_client",
        lambda timeout=10.0: httpx.Client(
            transport=transport, timeout=timeout, trust_env=False))
    with pytest.raises(ValueError, match="too large"):
        update_service.stage_update()
    assert list(tmp_path.iterdir()) == []


def test_tarball_download_under_cap_ok(monkeypatch, tmp_path):
    """A download under the cap still stages normally."""
    import io
    import tarfile

    import httpx

    monkeypatch.setattr(update_service, "MAX_TARBALL_BYTES", 1024)
    monkeypatch.setattr(update_service, "UPDATES_DIR", tmp_path)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tf:
        info = tarfile.TarInfo("hello.txt")
        info.size = 5
        tf.addfile(info, io.BytesIO(b"hello"))
    payload = buffer.getvalue()
    assert len(payload) <= 1024

    def handler(request):
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(200, json={
                "tag_name": "v3.1.0",
                "tarball_url": "https://codeload.github.com/o/r/tar.gz/refs/tags/v3.1.0",
            })
        return httpx.Response(200, content=payload)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        update_service, "create_github_client",
        lambda timeout=10.0: httpx.Client(
            transport=transport, timeout=timeout, trust_env=False))
    staged = update_service.stage_update()
    assert staged["staged"] is True
    assert staged["version"] == "3.1.0"


# ===========================================================================
# D#5 (MEDIUM): no security headers on nginx-served static files
# ===========================================================================

def test_installer_parses():
    result = subprocess.run(
        ["bash", "-n", str(INSTALL_SH)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_rendered_vhost_has_security_headers(tmp_path):
    """Render render_nginx_vhost() with stubbed helpers and check the
    header block is present in the rendered vhost."""
    script = tmp_path / "render_vhost.sh"
    lines = INSTALL_SH.read_text().splitlines()
    start = next(i for i, line in enumerate(lines)
                 if line.startswith("render_nginx_vhost() {"))
    # The function ends at the heredoc terminator + its closing brace;
    # the first bare "}" inside the heredoc is nginx syntax, not the
    # end of the function, so it cannot be used as the cut point.
    end_eof = next(i for i in range(start + 1, len(lines))
                   if lines[i] == "EOF")
    end = end_eof + 1
    assert lines[end] == "}"
    script.write_text("\n".join([
        "#!/usr/bin/env bash",
        "headers_more_available() { return 0; }",
        "DRY_RUN=0",
        "OS_FAMILY=debian",
        "INSTALL_DIR=/opt/license-manager-pro",
        *lines[start:end + 1],
        "render_nginx_vhost example.com 80",
    ]))
    result = subprocess.run(
        ["bash", str(script)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    vhost = result.stdout
    for header in (
        'add_header X-Frame-Options "DENY" always;',
        'add_header X-Content-Type-Options "nosniff" always;',
        'add_header Referrer-Policy "no-referrer" always;',
        'add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;',
        'add_header Content-Security-Policy "default-src \'self\';',
        "connect-src 'self' https: wss:;",
        "frame-ancestors 'none'",
    ):
        assert header in vhost, header


# ===========================================================================
# D#6 (LOW): no update rollback/backup
# ===========================================================================

def test_update_scripts_parse():
    for script in (UPDATE_SH, UPDATE_BACKUP_SH):
        result = subprocess.run(
            ["bash", "-n", str(script)], capture_output=True, text=True)
        assert result.returncode == 0, (script, result.stderr)


def test_update_backup_snapshot_restore_prune(tmp_path):
    """Unit-test the snapshot/restore/prune functions (no real update
    ever runs here): snapshot a fake install tree, corrupt it, restore
    it, then prune down to the newest 3 of 5 snapshots."""
    script = tmp_path / "backup_test.sh"
    script.write_text("\n".join([
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "INSTALL_DIR=%r" % str(tmp_path / "install"),
        "mkdir -p \"$INSTALL_DIR/backend\" \"$INSTALL_DIR/frontend/build\" "
        "\"$INSTALL_DIR/updates\" \"$INSTALL_DIR/backend/venv\"",
        "printf 'v1' > \"$INSTALL_DIR/backend/app.py\"",
        "printf '<html>v1</html>' > \"$INSTALL_DIR/frontend/build/index.html\"",
        "printf 'SECRET=x' > \"$INSTALL_DIR/.env\"",
        "printf 'tarball' > \"$INSTALL_DIR/updates/staged.tar.gz\"",
        "printf 'venv' > \"$INSTALL_DIR/backend/venv/placeholder\"",
        "source %r" % str(UPDATE_BACKUP_SH),
        "SNAP=\"$(create_update_backup)\"",
        "[ -d \"$SNAP\" ] || { echo 'no snapshot dir'; exit 1; }",
        # Snapshot contents: code yes, venv/updates no.
        "[ -f \"$SNAP/backend/app.py\" ] || { echo 'app.py missing'; exit 1; }",
        "[ -f \"$SNAP/frontend/build/index.html\" ] || { echo 'build missing'; exit 1; }",
        "[ ! -e \"$SNAP/backend/venv\" ] || { echo 'venv must be excluded'; exit 1; }",
        "[ ! -e \"$SNAP/updates\" ] || { echo 'updates must be excluded'; exit 1; }",
        # Corrupt the live tree like a failed update, then restore.
        "printf 'pwned' > \"$INSTALL_DIR/backend/app.py\"",
        "rm \"$INSTALL_DIR/frontend/build/index.html\"",
        "printf 'new-file' > \"$INSTALL_DIR/backend/added_by_update.py\"",
        "restore_update_backup \"$SNAP\"",
        "[ \"$(cat \"$INSTALL_DIR/backend/app.py\")\" = 'v1' ] || { echo 'app.py not restored'; exit 1; }",
        "[ -f \"$INSTALL_DIR/frontend/build/index.html\" ] || { echo 'build not restored'; exit 1; }",
        "[ ! -e \"$INSTALL_DIR/backend/added_by_update.py\" ] || { echo 'added file not removed'; exit 1; }",
        # Prune: fabricate 5 snapshots, keep the newest 3.
        "for i in 1 2 3 4 5; do mkdir -p \"$INSTALL_DIR/backups/2026010${i}-000000-1\"; "
        "touch -d \"2026-01-0${i} 00:00\" \"$INSTALL_DIR/backups/2026010${i}-000000-1\"; done",
        "prune_update_backups",
        "COUNT=\"$(ls -d \"$INSTALL_DIR/backups\"/*/ | wc -l)\"",
        "[ \"$COUNT\" = '3' ] || { echo \"expected 3 dirs (live snap + 2 newest), got $COUNT\"; exit 1; }",
        "echo BACKUP_FUNCTIONS_OK",
    ]))
    result = subprocess.run(
        ["bash", str(script)], capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_FUNCTIONS_OK" in result.stdout
