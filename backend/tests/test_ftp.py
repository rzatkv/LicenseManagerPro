"""FTP page tests: validation, config generation (TLS modes), log
parsing, categorized permission slices (each ftp:* key grants only
its slice; none = 403 everywhere; main admin full), CRUD against a
fake helper runner, password/key secrecy (responses + audit), FTPS
certificate validation, the privileged helper itself against a fake
pure-pw, and installer wiring."""
import hashlib
import json
import os
import stat
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

import ftp_helper
from database import SessionLocal
from main import app
from models import AuditLog
from routers.ftp import get_ftp_service
from services import ftp as ftp_service
from services.ftp import FtpError, FtpService
from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

REPO = Path(__file__).resolve().parents[2]
PASSWORD = "Sup3rSecret!pw"


# ---------------------------------------------------------------------------
# Certificate fixtures (generated, never real keys)
# ---------------------------------------------------------------------------

def make_cert(common_name="ftp.example.com", days=90, expired=False,
              issuer_key=None, issuer_name=None):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,
                                            common_name)])
    issuer = issuer_name or subject
    now = datetime.now(timezone.utc)
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=400 if expired else 1))
        .not_valid_after(now - timedelta(days=1) if expired
                         else now + timedelta(days=days))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName(common_name)]),
            critical=False)
    )
    cert = builder.sign(issuer_key or key, hashes.SHA256())
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode()
    key_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode()
    return cert_pem, key_pem, key, cert


# ---------------------------------------------------------------------------
# Validation + config generation (pure)
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("username", [
    "ab", "Alice", "1alice", "alice bob", "alice;rm", "../etc",
    "a" * 33, "", "root", "anonymous",
])
def test_bad_usernames_rejected(username):
    with pytest.raises(FtpError):
        ftp_service.validate_account_payload({
            "username": username, "password": PASSWORD,
            "home": "/home/alice"})


@pytest.mark.parametrize("home", [
    "/etc/passwd", "/home/../etc", "home/alice", "/home", "/root/x",
    "/var/www/../../etc", "/home/alice:evil", "/home/al ice",
    "/usr/share/x", "/home//alice", "/home/alice/",
])
def test_bad_homes_rejected(home):
    with pytest.raises(FtpError):
        ftp_service.validate_account_payload({
            "username": "alice", "password": PASSWORD, "home": home})


def test_weak_password_and_unknown_fields_rejected():
    with pytest.raises(FtpError):
        ftp_service.validate_account_payload({
            "username": "alice", "password": "short",
            "home": "/home/alice"})
    with pytest.raises(FtpError):
        ftp_service.validate_account_payload({
            "username": "alice", "password": PASSWORD,
            "home": "/home/alice", "uid": 0})


def test_debian_conf_exact_contents():
    """Every Debian conf file, byte-exact. Formats per
    pure-ftpd-wrapper(8): space-separated where the CLI/conf take
    colon forms — Umask '133 022' (colon = 'not two octal numbers',
    live bug 2026-12-15), PassivePortRange two numbers; Bind keeps
    its comma (arbitrary string to -S); booleans yes/no; one-number
    files plain; MinUID rendered (distro 1000 blocks lmpftp)."""
    base = dict(ftp_service.DEFAULT_SETTINGS)
    assert ftp_service.render_debian_conf(base) == {
        "Bind": "0.0.0.0,21\n",
        "ChrootEveryone": "yes\n",
        "NoAnonymous": "yes\n",
        "PassivePortRange": "39000 40000\n",
        "MaxClientsNumber": "50\n",
        "MaxClientsPerIP": "5\n",
        "PureDB": "/etc/pure-ftpd/pureftpd.pdb\n",
        "CreateHomeDir": "no\n",
        "AllowUserFXP": "no\n",
        "Umask": "133 022\n",
        "TLS": "0\n",
        "MinUID": "100\n",
        "PAMAuthentication": "no\n",
        "UnixAuthentication": "no\n",
    }
    # No colon-form value anywhere except Bind's ip,port comma form.
    for name, content in ftp_service.render_debian_conf(base).items():
        assert ":" not in content, (name, content)
    # RHEL pure-ftpd.conf keeps the colon Umask + MinUID line.
    rhel = ftp_service.render_rhel_conf(base)
    assert "Umask 133:022" in rhel
    assert "MinUID 100" in rhel
    assert "PassivePortRange 39000 40000" in rhel
    # A low lmpftp uid lowers MinUID; junk falls back to 100.
    assert ftp_helper.render_debian_conf(base, min_uid=42)["MinUID"] \
        == "42\n"
    assert ftp_helper.render_debian_conf(base, min_uid="x")["MinUID"] \
        == "100\n"


def test_config_generation_tls_modes():
    base = dict(ftp_service.DEFAULT_SETTINGS)
    debian = ftp_service.render_debian_conf(base)
    assert debian["NoAnonymous"] == "yes\n"
    assert debian["ChrootEveryone"] == "yes\n"
    assert debian["TLS"] == "0\n"
    assert "CertFile" not in debian
    assert debian["PassivePortRange"] == "39000 40000\n"

    optional = {**base, "ftps_enabled": True}
    assert ftp_service.render_debian_conf(optional)["TLS"] == "1\n"
    # Debian's pure-ftpd-wrapper has NO CertFile directive: a
    # conf/CertFile file kills startup (live bug 2026-12-15). The
    # PEM goes to /etc/ssl/private/pure-ftpd.pem instead.
    assert "CertFile" not in ftp_service.render_debian_conf(optional)
    assert "CertFile" in ftp_service.render_rhel_conf(optional)
    assert "TLS 1" in ftp_service.render_rhel_conf(optional)

    forced = {**base, "ftps_enabled": True, "force_tls": True}
    assert ftp_service.render_debian_conf(forced)["TLS"] == "2\n"
    assert "TLS 2" in ftp_service.render_rhel_conf(forced)
    assert "NoAnonymous yes" in ftp_service.render_rhel_conf(forced)
    assert "ChrootEveryone yes" in ftp_service.render_rhel_conf(forced)
    # force without enabled is normalised to enabled+forced.
    assert ftp_helper.validate_settings(
        {**base, "force_tls": True})["ftps_enabled"] is True


def test_settings_validation():
    current = dict(ftp_service.DEFAULT_SETTINGS)
    with pytest.raises(FtpError):
        ftp_service.validate_settings_partial(
            {"passive_min": 5000, "passive_max": 4000}, current)
    with pytest.raises(FtpError):
        ftp_service.validate_settings_partial({"anonymous": True},
                                              current)
    merged = ftp_service.validate_settings_partial(
        {"ftps_enabled": False},
        {**current, "ftps_enabled": True, "force_tls": True})
    assert merged["force_tls"] is False


def test_log_parsing_and_last_logins():
    lines = [
        "2026-12-15T10:00:00+03:30 host pure-ftpd: (?@1.2.3.4) "
        "[INFO] alice is now logged in",
        "2026-12-15T10:01:00+03:30 host pure-ftpd: (alice@1.2.3.4) "
        "[NOTICE] /home/alice/a.txt uploaded (123 bytes, 1.00KB/sec)",
        "2026-12-15T10:02:00+03:30 host pure-ftpd: (?@5.6.7.8) "
        "[WARNING] Authentication failed for user [bob]",
        "2026-12-15T11:00:00+03:30 host pure-ftpd: (?@1.2.3.4) "
        "[INFO] alice is now logged in",
    ]
    page = ftp_service.parse_logs(lines, limit=2, offset=0)
    assert page["total"] == 4
    assert page["logs"][0]["type"] == "login"  # newest first
    assert ftp_service.parse_logs(lines, q="bob")["total"] == 1
    assert ftp_service.last_logins(lines)["alice"].startswith(
        "2026-12-15T11:00")


def test_certificate_validation():
    cert_pem, key_pem, _key, _cert = make_cert()
    meta = ftp_service.validate_custom_certificate(cert_pem, key_pem)
    assert meta["expired"] is False
    assert meta["sans"] == ["ftp.example.com"]
    assert meta["days_left"] > 80

    _c2, other_key, _k, _ct = make_cert("other.example.com")
    with pytest.raises(FtpError, match="does not match"):
        ftp_service.validate_custom_certificate(cert_pem, other_key)

    expired_cert, expired_key, _k, _ct = make_cert(expired=True)
    meta = ftp_service.validate_custom_certificate(
        expired_cert, expired_key)
    assert meta["expired"] is True
    assert meta["days_left"] < 0


# ---------------------------------------------------------------------------
# Fake helper runner + API permission slices
# ---------------------------------------------------------------------------

class FakeFtpRunner:
    """In-memory stand-in for ftp_helper.py's JSON protocol."""

    def __init__(self):
        self.users = {}
        self.ssl_source = "none"
        self.cert_pem = None
        self.calls = []
        self.log_lines = [
            "2026-12-15T10:00:00+03:30 host pure-ftpd: (?@1.2.3.4) "
            "[INFO] alice is now logged in",
        ]

    def __call__(self, argv, input_text=None):
        payload = json.loads(input_text)
        self.calls.append(payload)
        command = payload["command"]
        result = {"ok": True}
        if command == "status":
            result.update({
                "installed": True, "running": True, "version": "1.0.50",
                "ssl": {"source": self.ssl_source,
                        "cert_pem": self.cert_pem,
                        "letsencrypt_available": False,
                        "letsencrypt_domain": None,
                        "custom_present": self.ssl_source == "custom"},
            })
        elif command == "apply-settings":
            settings = payload["settings"]
            if settings["ftps_enabled"] and self.ssl_source == "none":
                result = {"ok": False, "code": 400,
                          "error": "no TLS certificate available"}
            else:
                result.update({"installed": True, "restarted": True,
                               "source": self.ssl_source})
        elif command == "service":
            result["running"] = payload["action"] != "stop"
        elif command == "useradd":
            if payload["username"] in self.users:
                result = {"ok": False, "code": 409, "error": "exists"}
            else:
                self.users[payload["username"]] = payload
        elif command in ("usermod", "passwd"):
            if payload["username"] not in self.users:
                result = {"ok": False, "code": 404, "error": "not found"}
        elif command == "userdel":
            existed = self.users.pop(payload["username"], None) is not None
            result.update({"existed": existed,
                           "files_deleted": payload["delete_files"]})
        elif command == "logs":
            result["lines"] = self.log_lines
        elif command == "ssl-custom":
            self.ssl_source = "custom"
            self.cert_pem = payload["cert_pem"]
            result["source"] = "custom"
        elif command == "ssl-use-letsencrypt":
            result = {"ok": False, "code": 400,
                      "error": "no Let's Encrypt certificate found"}
        elif command == "ssl-delete-custom":
            self.ssl_source = "none"
            self.cert_pem = None
            result["source"] = "none"
        return SimpleNamespace(stdout=json.dumps(result), returncode=0,
                               stderr="")


@pytest.fixture()
def fake_ftp(client):
    runner = FakeFtpRunner()
    app.dependency_overrides[get_ftp_service] = (
        lambda: FtpService(runner=runner))
    yield runner
    app.dependency_overrides.pop(get_ftp_service, None)


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123",
              "role_id": resp.json()["id"]},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "userpass123"})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


ACCOUNT = {"username": "alice", "password": PASSWORD,
           "home": "/home/alice", "quota_mb": 1024,
           "bandwidth_kbps": 512, "enabled": True}


def test_permissions_registered_default_none():
    for perm in ("ftp:read", "ftp:create", "ftp:update", "ftp:delete",
                 "ftp:service", "ftp:logs"):
        assert perm in ALL_PERMISSIONS
        for role, perms in ROLE_PERMISSIONS.items():
            if role != "admin":
                assert perm not in perms, (perm, role)


def test_permission_slices(client, auth_headers, fake_ftp):
    # Main admin: full flow.
    created = client.post("/api/ftp/accounts", json=ACCOUNT,
                          headers=auth_headers)
    assert created.status_code == 201, created.text
    assert PASSWORD not in created.text
    assert created.json()["home"] == "/home/alice"

    endpoints = [
        ("get", "/api/ftp/status", None, "ftp:read"),
        ("get", "/api/ftp/accounts", None, "ftp:read"),
        ("post", "/api/ftp/accounts",
         {**ACCOUNT, "username": "bob", "home": "/home/bob"},
         "ftp:create"),
        ("put", "/api/ftp/accounts/alice", {"quota_mb": 2048},
         "ftp:update"),
        ("post", "/api/ftp/accounts/alice/password",
         {"password": "An0therSecret!"}, "ftp:update"),
        ("delete", "/api/ftp/accounts/bob", None, "ftp:delete"),
        ("post", "/api/ftp/service/restart", None, "ftp:service"),
        ("get", "/api/ftp/settings", None, "ftp:service"),
        ("put", "/api/ftp/settings", {"max_clients": 60}, "ftp:service"),
        ("get", "/api/ftp/ssl", None, "ftp:service"),
        ("post", "/api/ftp/ssl/use-letsencrypt", None, "ftp:service"),
        ("delete", "/api/ftp/ssl/custom", None, "ftp:service"),
        ("get", "/api/ftp/logs", None, "ftp:logs"),
    ]
    # No permission: 403 everywhere.
    nobody = _user_with_permissions(
        client, auth_headers, "nobody@example.com", ["dashboard:read"])
    for method, path, body, _perm in endpoints:
        resp = getattr(client, method)(
            path, json=body, headers=nobody) if body is not None \
            else getattr(client, method)(path, headers=nobody)
        assert resp.status_code == 403, (method, path, resp.text)

    # Each single permission grants only its slice. (use-letsencrypt
    # reaches the service and 400s in the fake — that proves the
    # permission passed; 403 would mean it did not.)
    for perm in ("ftp:read", "ftp:create", "ftp:update", "ftp:delete",
                 "ftp:service", "ftp:logs"):
        headers = _user_with_permissions(
            client, auth_headers, f"{perm.split(':')[1]}@example.com",
            [perm])
        for method, path, body, needed in endpoints:
            resp = getattr(client, method)(
                path, json=body, headers=headers) if body is not None \
                else getattr(client, method)(path, headers=headers)
            if needed == perm:
                assert resp.status_code != 403, (perm, method, path)
            else:
                assert resp.status_code == 403, (
                    perm, method, path, resp.status_code)


def test_crud_and_secrecy(client, auth_headers, fake_ftp):
    created = client.post("/api/ftp/accounts", json=ACCOUNT,
                          headers=auth_headers)
    assert created.status_code == 201
    dup = client.post("/api/ftp/accounts", json=ACCOUNT,
                      headers=auth_headers)
    assert dup.status_code == 409

    status = client.get("/api/ftp/status", headers=auth_headers).json()
    assert status["installed"] and status["running"]
    assert status["account_count"] == 1
    assert status["anonymous"] is False and status["chroot"] is True
    assert status["ssl"]["source"] == "none"

    listed = client.get("/api/ftp/accounts",
                        headers=auth_headers).json()["accounts"]
    assert listed[0]["last_login"].startswith("2026-12-15T10:00")
    assert "password" not in json.dumps(listed).lower()

    # FTPS without a certificate is rejected and not stored.
    rejected = client.put("/api/ftp/settings",
                          json={"ftps_enabled": True},
                          headers=auth_headers)
    assert rejected.status_code == 400
    settings = client.get("/api/ftp/settings",
                          headers=auth_headers).json()
    assert settings["ftps_enabled"] is False

    # Custom cert upload: key never comes back, never audit-logged.
    cert_pem, key_pem, _k, _c = make_cert()
    uploaded = client.post(
        "/api/ftp/ssl/custom",
        json={"cert_pem": cert_pem, "key_pem": key_pem},
        headers=auth_headers)
    assert uploaded.status_code == 200, uploaded.text
    assert key_pem not in uploaded.text
    assert "PRIVATE KEY" not in uploaded.text
    assert uploaded.json()["source"] == "custom"
    assert uploaded.json()["issuer"]

    mismatch = client.post(
        "/api/ftp/ssl/custom",
        json={"cert_pem": cert_pem,
              "key_pem": make_cert("x.example.com")[1]},
        headers=auth_headers)
    assert mismatch.status_code == 400

    enabled = client.put(
        "/api/ftp/settings",
        json={"ftps_enabled": True, "force_tls": True},
        headers=auth_headers)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["ssl"]["force_tls"] is True

    deleted = client.delete("/api/ftp/accounts/alice",
                            headers=auth_headers)
    assert deleted.status_code == 200
    assert deleted.json()["files_deleted"] is False  # keep by default

    db = SessionLocal()
    try:
        rows = db.query(AuditLog).filter(
            AuditLog.action.like("ftp.%")).all()
        assert rows, "ftp mutations must be audit-logged"
        blob = json.dumps([r.details for r in rows])
        assert PASSWORD not in blob
        assert "PRIVATE KEY" not in blob
        assert key_pem not in blob
    finally:
        db.close()

    # Per-page audit scope follows ftp:read.
    reader = _user_with_permissions(
        client, auth_headers, "auditreader@example.com", ["ftp:read"])
    scoped = client.get("/api/audit-logs?scope=ftp", headers=reader)
    assert scoped.status_code == 200
    assert all(r["action"].startswith("ftp.") for r in scoped.json())


# ---------------------------------------------------------------------------
# The privileged helper against a fake pure-pw
# ---------------------------------------------------------------------------

FAKE_PURE_PW = """#!/usr/bin/env python3
import hashlib, sys
args = sys.argv[1:]
command, rest = args[0], args[1:]
passwd = rest[rest.index("-f") + 1] if "-f" in rest else None
def lines():
    try:
        return open(passwd).read().splitlines()
    except OSError:
        return []
def save(rows):
    open(passwd, "w").write("\\n".join(rows) + ("\\n" if rows else ""))
if command == "mkdb":
    open(rest[0], "w").write("pdb")
elif command in ("useradd", "usermod", "passwd"):
    user = rest[0]
    rows = [r for r in lines() if r.split(":")[0] != user]
    old = [r for r in lines() if r.split(":")[0] == user]
    if command == "passwd":
        pw = sys.stdin.readline().strip()
        fields = old[0].split(":")
        fields[1] = "$6$" + hashlib.sha256(pw.encode()).hexdigest()
        rows.append(":".join(fields))
    else:
        home = rest[rest.index("-d") + 1]
        pw_hash = old[0].split(":")[1] if old else None
        if command == "useradd":
            pw = sys.stdin.readline().strip()
            pw_hash = "$6$" + hashlib.sha256(pw.encode()).hexdigest()
        rows.append(f"{user}:{pw_hash}:1001:1001::{home}:::::::::::")
    save(rows)
elif command == "userdel":
    save([r for r in lines() if r.split(":")[0] != rest[0]])
"""


@pytest.fixture()
def helper_env(tmp_path, monkeypatch):
    etc = tmp_path / "pure-ftpd"
    (etc / "conf").mkdir(parents=True)
    (etc / "auth").mkdir()
    (etc / "auth" / "65unix").symlink_to("../conf/UnixAuthentication")
    fake_pw = tmp_path / "pure-pw"
    fake_pw.write_text(FAKE_PURE_PW)
    fake_pw.chmod(0o755)
    fake_systemctl = tmp_path / "systemctl"
    fake_systemctl.write_text(
        "#!/bin/sh\n"
        "if [ \"$1\" = is-active ]; then echo active; exit 0; fi\n"
        "exit 0\n")
    fake_systemctl.chmod(0o755)
    monkeypatch.setenv("LMP_FTP_ETC_DIR", str(etc))
    monkeypatch.setenv("LMP_FTP_PURE_PW", str(fake_pw))
    monkeypatch.setenv("LMP_FTP_SYSTEMCTL", str(fake_systemctl))
    monkeypatch.setenv("LMP_FTP_UID", str(os.getuid()))
    monkeypatch.setenv("LMP_FTP_GID", str(os.getgid()))
    monkeypatch.setenv("LMP_FTP_LE_DIR", str(tmp_path / "le"))
    monkeypatch.setenv("LMP_FTP_SSL_PRIVATE_PEM",
                       str(tmp_path / "ssl-private.pem"))
    monkeypatch.setattr(ftp_helper, "ALLOWED_HOME_ROOTS",
                        (str(tmp_path),))
    return tmp_path, etc


def test_helper_user_lifecycle_and_disable(helper_env):
    tmp_path, etc = helper_env
    home = str(tmp_path / "alice")
    result = ftp_helper.handle({
        "command": "useradd", "username": "alice",
        "password": PASSWORD, "home": home, "quota_mb": 100,
        "bandwidth_kbps": 0, "enabled": False})
    assert result["username"] == "alice"
    assert Path(home).is_dir()
    passwd_text = (etc / "pureftpd.passwd").read_text()
    assert PASSWORD not in passwd_text
    assert ":!$6$" in passwd_text  # disabled = locked hash

    # Password reset on a disabled account stays disabled.
    ftp_helper.handle({"command": "passwd", "username": "alice",
                       "password": "An0therSecret!", "enabled": False})
    assert ":!$6$" in (etc / "pureftpd.passwd").read_text()

    ftp_helper.handle({
        "command": "usermod", "username": "alice", "home": home,
        "quota_mb": 0, "bandwidth_kbps": 0, "enabled": True})
    assert ":!$6$" not in (etc / "pureftpd.passwd").read_text()

    with pytest.raises(ftp_helper.HelperError):
        ftp_helper.handle({
            "command": "useradd", "username": "alice",
            "password": PASSWORD, "home": home, "quota_mb": 0,
            "bandwidth_kbps": 0, "enabled": True})

    Path(home, "file.txt").write_text("data")
    result = ftp_helper.handle({
        "command": "userdel", "username": "alice", "home": home,
        "delete_files": True})
    assert result["files_deleted"] is True
    assert not Path(home).exists()


def test_helper_apply_settings_and_ftps_pem(helper_env):
    tmp_path, etc = helper_env
    cert_pem, key_pem, _k, _c = make_cert()
    ftp_helper.handle({"command": "ssl-custom", "cert_pem": cert_pem,
                       "key_pem": key_pem})
    combined = etc / "pure-ftpd.pem"
    assert combined.exists()
    assert stat.S_IMODE(combined.stat().st_mode) == 0o600
    assert stat.S_IMODE((etc / "custom-key.pem").stat().st_mode) == 0o600
    assert "BEGIN CERTIFICATE" in combined.read_text()
    assert "PRIVATE KEY" in combined.read_text()

    settings = {**ftp_helper.DEFAULT_SETTINGS, "ftps_enabled": True,
                "force_tls": True}
    result = ftp_helper.handle({"command": "apply-settings",
                                "settings": settings})
    assert result["installed"] is True
    assert (etc / "conf" / "TLS").read_text() == "2\n"
    assert (etc / "conf" / "NoAnonymous").read_text() == "yes\n"
    assert (etc / "auth" / "50pure").is_symlink()
    assert not (etc / "auth" / "65unix").exists()  # unix auth removed

    status = ftp_helper.handle({"command": "status"})
    assert status["ssl"]["source"] == "custom"
    assert "PRIVATE KEY" not in json.dumps(status)


def test_installer_ftp_wiring():
    text = (REPO / "installation" / "install.sh").read_text()
    assert "ensure_ftp_runtime" in text
    assert "apt-get install -y pure-ftpd" in text
    assert "dnf install -y pure-ftpd" in text
    assert "backend/ftp_helper.py" in text
    # Warn-only: the package install must not die.
    ftp_block = text[text.index("ensure_ftp_runtime()"):]
    ftp_block = ftp_block[:ftp_block.index("\n}\n")]
    assert "die " not in ftp_block
    assert "warn " in ftp_block


def test_helper_ftps_failure_rolls_back(helper_env, monkeypatch):
    """Enabling FTPS when the restart fails must restore the previous
    config and restart with it — FTP never stays dead — and surface
    the journal tail with a translatable error_key."""
    tmp_path, etc = helper_env
    cert_pem, key_pem, _k, _c = make_cert()
    ftp_helper.handle({"command": "ssl-custom", "cert_pem": cert_pem,
                       "key_pem": key_pem})
    # Plain FTP config in place, plus the stale conf/CertFile the
    # buggy first build wrote (must be removed by any apply) and a
    # poison colon-form conf/Umask (live bug 2026-12-15: wrapper
    # 'not two octal numbers'). The snapshot therefore contains the
    # poison Umask; rollback must sanitise, never restore it.
    ftp_helper.handle({"command": "apply-settings",
                       "settings": dict(ftp_helper.DEFAULT_SETTINGS)})
    assert (etc / "conf" / "TLS").read_text() == "0\n"
    assert (etc / "conf" / "Umask").read_text() == "133 022\n"
    (etc / "conf" / "CertFile").write_text("/etc/pure-ftpd/pure-ftpd.pem\n")
    (etc / "conf" / "Umask").write_text("133:022\n")

    # Fake systemctl: is-active ok, restart fails while TLS != 0
    # (simulating the wrapper rejecting the FTPS config), succeeds
    # once rolled back to TLS 0. Fake journalctl gives the cause.
    fake_systemctl = tmp_path / "systemctl"
    fake_systemctl.write_text(
        "#!/bin/sh\n"
        "if [ \"$1\" = is-active ]; then echo active; exit 0; fi\n"
        "if [ \"$1\" = restart ] && grep -qv '^0$' "
        + str(etc / "conf" / "TLS") + "; then exit 1; fi\n"
        "exit 0\n")
    fake_systemctl.chmod(0o755)
    fake_journal = tmp_path / "journalctl"
    fake_journal.write_text(
        "#!/bin/sh\necho 'pure-ftpd: Invalid configuration file "
        "/etc/pure-ftpd/conf/CertFile'\n")
    fake_journal.chmod(0o755)
    monkeypatch.setenv("LMP_FTP_JOURNALCTL", str(fake_journal))

    with pytest.raises(ftp_helper.HelperError) as raised:
        ftp_helper.handle({
            "command": "apply-settings",
            "settings": {**ftp_helper.DEFAULT_SETTINGS,
                         "ftps_enabled": True}})
    exc = raised.value
    assert exc.error_key == "ftp_service_failed"
    assert exc.rolled_back is True
    assert exc.journal and "CertFile" in exc.journal[-1]
    # Previous (plain FTP) config restored; stale CertFile gone;
    # poison colon Umask sanitised to the space form, not restored.
    assert (etc / "conf" / "TLS").read_text() == "0\n"
    assert not (etc / "conf" / "CertFile").exists()
    assert (etc / "conf" / "Umask").read_text() == "133 022\n"


def test_helper_apply_self_heals_stale_conf(helper_env):
    """Reza's server after repair: stale colon Umask + CertFile +
    distro MinUID 1000 on disk; one apply/start rewrites them all."""
    tmp_path, etc = helper_env
    (etc / "conf" / "Umask").write_text("133:022\n")
    (etc / "conf" / "CertFile").write_text("/etc/pure-ftpd/pure-ftpd.pem\n")
    (etc / "conf" / "MinUID").write_text("1000\n")
    (etc / "conf" / "PAMAuthentication").write_text("yes\n")
    ftp_helper.handle({"command": "service", "action": "start",
                       "settings": dict(ftp_helper.DEFAULT_SETTINGS)})
    assert (etc / "conf" / "Umask").read_text() == "133 022\n"
    assert not (etc / "conf" / "CertFile").exists()
    assert int((etc / "conf" / "MinUID").read_text()) <= 100
    assert (etc / "conf" / "PAMAuthentication").read_text() == "no\n"
    assert (etc / "conf" / "UnixAuthentication").read_text() == "no\n"
