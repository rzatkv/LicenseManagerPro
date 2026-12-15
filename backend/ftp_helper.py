#!/usr/bin/env python3
"""Privileged Pure-FTPd helper — invoked ONLY via the pinned sudoers line:

    sudo -n <venv python> <install>/backend/ftp_helper.py

The panel runs as user ``lmp`` (not root); every host operation the FTP
page needs (pure-pw virtual users, /etc/pure-ftpd config writes, the
combined FTPS PEM, systemctl start/stop/restart, journal reads) runs
here as root. This mirrors backend/cron_runner.py: one pinned script in
the sudoers drop-in instead of granting ``pure-pw *`` / ``systemctl *``
(which would be a root-equivalent grant — pure-pw can create a virtual
user with any uid/home).

Protocol: one JSON object on stdin, one JSON object on stdout.
Passwords and TLS private keys travel ONLY on stdin — never argv (ps),
never the panel database, never audit logs. Every field is re-validated
here independently of the service layer (defense in depth): usernames,
home directories (allowlisted roots, no traversal, no symlinks out),
numeric ranges, settings. Commands are exec-list form only; no shell.

Environment overrides exist for tests (LMP_FTP_ETC_DIR etc.). They are
safe on a real host because sudo's env_reset strips the caller's
environment and the drop-in grants no SETENV.

Pure-FTPd layout handled:
- Debian/Ubuntu: /etc/pure-ftpd/conf/<Option> value files + auth/
  symlinks; PureDB auth via auth/50pure -> ../conf/PureDB. Unix/PAM
  auth symlinks are removed on apply so only panel-managed virtual
  users can log in (system accounts never get FTP access).
- RHEL family: /etc/pure-ftpd/pure-ftpd.conf key/value file.
Both: virtual users in pureftpd.passwd / pureftpd.pdb (pure-pw -m
rebuilds the .pdb), combined cert+key PEM at pure-ftpd.pem (0600,
also mirrored to /etc/ssl/private/pure-ftpd.pem, pure-ftpd's compiled
default path).
"""
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Shared validation + config rendering (services/ftp.py imports these so
# the renderer the tests cover is byte-identical to what root writes).
# ---------------------------------------------------------------------------

USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{2,31}$")
RESERVED_USERNAMES = {
    "root", "ftp", "anonymous", "nobody", "lmp", "lmpftp", "www-data",
    "admin", "pure-ftpd", "systemd-network",
}
# Home directories must live at least one level below one of these
# roots. /opt is allowed for app data but the panel install dir itself
# is excluded in validate_home (an FTP account must never reach the
# panel code/.env).
ALLOWED_HOME_ROOTS = ("/home", "/var/www", "/srv", "/opt")
_HOME_RE = re.compile(r"^/[A-Za-z0-9._/-]+$")

DEFAULT_SETTINGS = {
    "port": 21,
    "passive_min": 39000,
    "passive_max": 40000,
    "max_clients": 50,
    "ftps_enabled": False,
    "force_tls": False,
}
MAX_CLIENTS_PER_IP = 5


class HelperError(Exception):
    def __init__(self, detail, code=400, error_key=None, journal=None,
                 rolled_back=False):
        super().__init__(detail)
        self.detail = detail
        self.code = code
        # Machine-readable key the UI translates (Persian/English);
        # journal carries the real pure-ftpd log tail on service
        # failures so the admin sees the actual cause, not raw
        # systemctl text.
        self.error_key = error_key
        self.journal = journal
        self.rolled_back = rolled_back


def validate_username(username):
    if not isinstance(username, str) or not USERNAME_RE.match(username):
        raise HelperError(
            "invalid username (3-32 chars: lowercase letters, digits, "
            "'_' or '-', starting with a letter or '_')"
        )
    if username in RESERVED_USERNAMES:
        raise HelperError(f"username {username!r} is reserved")
    return username


def validate_password(password):
    if not isinstance(password, str) or len(password) < 8:
        raise HelperError("password must be at least 8 characters")
    if len(password) > 256 or "\n" in password or "\r" in password \
            or "\x00" in password:
        raise HelperError("password contains unsupported characters")
    return password


def validate_home(home, install_dir=None):
    """Validate an FTP home directory; returns it normalised.

    Absolute, restricted charset (no ':' — the pureftpd.passwd field
    separator — no spaces/newlines), no '.'/'..' components, at least
    one level below an allowed root, never inside the panel install
    dir. Symlink escapes are checked again at apply time in
    _ensure_home (realpath of the existing ancestor)."""
    if not isinstance(home, str) or not _HOME_RE.match(home):
        raise HelperError(
            "invalid home directory (absolute path, letters/digits/"
            "'.'/'_'/'-'/'/' only)"
        )
    if "//" in home or home.endswith("/"):
        raise HelperError("invalid home directory (no '//' or trailing '/')")
    parts = [p for p in home.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise HelperError("invalid home directory (no '.' or '..' components)")
    if not any(home.startswith(root + "/") for root in ALLOWED_HOME_ROOTS):
        raise HelperError(
            "home directory must be under one of: "
            + ", ".join(ALLOWED_HOME_ROOTS)
        )
    if install_dir:
        inst = str(install_dir).rstrip("/")
        if home == inst or home.startswith(inst + "/"):
            raise HelperError(
                "home directory must not be inside the panel install "
                "directory"
            )
    return home


def validate_non_negative_int(value, name, maximum):
    if isinstance(value, bool) or not isinstance(value, int):
        raise HelperError(f"{name} must be an integer")
    if value < 0 or value > maximum:
        raise HelperError(f"{name} must be between 0 and {maximum}")
    return value


def validate_settings(data):
    """Validate a full settings dict; returns the cleaned dict."""
    if not isinstance(data, dict):
        raise HelperError("settings must be an object")
    out = dict(DEFAULT_SETTINGS)
    for key in DEFAULT_SETTINGS:
        if key in data:
            out[key] = data[key]
    for key in ("port", "passive_min", "passive_max", "max_clients"):
        value = out[key]
        if isinstance(value, bool) or not isinstance(value, int):
            raise HelperError(f"{key} must be an integer")
    if not 1 <= out["port"] <= 65535:
        raise HelperError("port must be between 1 and 65535")
    if not (1024 <= out["passive_min"] <= 65535
            and 1024 <= out["passive_max"] <= 65535):
        raise HelperError("passive ports must be between 1024 and 65535")
    if out["passive_min"] > out["passive_max"]:
        raise HelperError("passive_min must be <= passive_max")
    if out["passive_max"] - out["passive_min"] > 10000:
        raise HelperError("passive port range is too large (max 10001 ports)")
    if out["passive_min"] <= out["port"] <= out["passive_max"]:
        raise HelperError("port must not be inside the passive port range")
    if not 1 <= out["max_clients"] <= 10000:
        raise HelperError("max_clients must be between 1 and 10000")
    for key in ("ftps_enabled", "force_tls"):
        if not isinstance(out[key], bool):
            raise HelperError(f"{key} must be a boolean")
    if out["force_tls"]:
        # Forcing TLS implies FTPS is on (-Y 2); never store the
        # contradictory force-without-enabled state.
        out["ftps_enabled"] = True
    return out


def tls_mode(settings):
    """pure-ftpd -Y value: 0 off, 1 optional AUTH TLS, 2 required."""
    if not settings.get("ftps_enabled"):
        return 0
    return 2 if settings.get("force_tls") else 1


def _clean_min_uid(min_uid):
    if isinstance(min_uid, bool) or not isinstance(min_uid, int) \
            or not 1 <= min_uid <= 60000:
        return 100
    return min_uid


def render_debian_conf(settings, etc_dir="/etc/pure-ftpd", min_uid=100):
    """{filename: content} for /etc/pure-ftpd/conf/ (Debian layout).

    Anonymous is always off and chroot always on — they are not
    settings, by design.

    Formats audited against pure-ftpd-wrapper(8) (2026-12-15): the
    wrapper's conf files take SPACE-separated values where the CLI /
    pure-ftpd.conf take colon forms. Umask is "two octal numbers"
    (``133 022`` — the colon form ``133:022`` is rejected with
    'not two octal numbers' and kills startup; live bug), and
    PassivePortRange is "two numbers" (space). Bind is an arbitrary
    string passed through to ``-S``, so ``ip,port`` keeps its comma.
    Booleans are yes/no, MaxClientsNumber/MaxClientsPerIP/TLS/MinUID
    are one number, PureDB is a file path. MinUID is rendered
    explicitly because the distro default (1000) would refuse login
    for virtual users mapped to the ``lmpftp`` system uid (<1000).
    PAM/UnixAuthentication are pinned to "no" so a recreated auth
    symlink can never re-enable system-account logins."""
    files = {
        "Bind": f"0.0.0.0,{settings['port']}\n",
        "ChrootEveryone": "yes\n",
        "NoAnonymous": "yes\n",
        "PassivePortRange":
            f"{settings['passive_min']} {settings['passive_max']}\n",
        "MaxClientsNumber": f"{settings['max_clients']}\n",
        "MaxClientsPerIP": f"{MAX_CLIENTS_PER_IP}\n",
        "PureDB": f"{etc_dir}/pureftpd.pdb\n",
        "CreateHomeDir": "no\n",
        "AllowUserFXP": "no\n",
        "Umask": "133 022\n",
        "TLS": f"{tls_mode(settings)}\n",
        "MinUID": f"{_clean_min_uid(min_uid)}\n",
        "PAMAuthentication": "no\n",
        "UnixAuthentication": "no\n",
    }
    # NO CertFile file here: Debian's pure-ftpd-wrapper has no
    # CertFile directive and dies on startup with "Invalid
    # configuration file /etc/pure-ftpd/conf/CertFile: No
    # corresponding directive" (live bug 2026-12-15 — enabling FTPS
    # killed the service). On Debian the combined PEM must live at
    # pure-ftpd's compiled-in default /etc/ssl/private/pure-ftpd.pem
    # (see _rebuild_combined_pem).
    return files


def render_rhel_conf(settings, etc_dir="/etc/pure-ftpd", min_uid=100):
    """pure-ftpd.conf content (RHEL layout). Same invariants.
    NB pure-ftpd.conf (pure-config.pl) DOES take the colon form
    ``Umask 133:022`` — only Debian's wrapper conf files want the
    space form."""
    lines = [
        "# Generated by LicenseManagerPro (FTP page). Do not edit by",
        "# hand; changes are overwritten on the next settings apply.",
        f"Bind 0.0.0.0,{settings['port']}",
        "ChrootEveryone yes",
        "NoAnonymous yes",
        "PAMAuthentication no",
        "UnixAuthentication no",
        f"PureDB {etc_dir}/pureftpd.pdb",
        f"PassivePortRange {settings['passive_min']} "
        f"{settings['passive_max']}",
        f"MaxClientsNumber {settings['max_clients']}",
        f"MaxClientsPerIP {MAX_CLIENTS_PER_IP}",
        "CreateHomeDir no",
        "AllowUserFXP no",
        "Umask 133:022",
        f"MinUID {_clean_min_uid(min_uid)}",
        f"TLS {tls_mode(settings)}",
    ]
    if tls_mode(settings):
        lines.append(f"CertFile {etc_dir}/pure-ftpd.pem")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Host paths / binaries (env-overridable for tests; see module docstring)
# ---------------------------------------------------------------------------

def etc_dir():
    return Path(os.environ.get("LMP_FTP_ETC_DIR", "/etc/pure-ftpd"))


def le_live_dir():
    return Path(os.environ.get(
        "LMP_FTP_LE_DIR", "/etc/letsencrypt/live"))


def ssl_private_pem():
    return Path(os.environ.get(
        "LMP_FTP_SSL_PRIVATE_PEM", "/etc/ssl/private/pure-ftpd.pem"))


def install_dir():
    override = os.environ.get("LMP_FTP_INSTALL_DIR")
    if override:
        return override
    return str(Path(__file__).resolve().parents[1])


def _binary(env_name, name):
    override = os.environ.get(env_name)
    if override:
        return override
    return shutil.which(name)


def pure_pw_bin():
    return _binary("LMP_FTP_PURE_PW", "pure-pw")


def pure_ftpd_bin():
    return _binary("LMP_FTP_PURE_FTPD", "pure-ftpd")


def systemctl_bin():
    return _binary("LMP_FTP_SYSTEMCTL", "systemctl")


def journalctl_bin():
    return _binary("LMP_FTP_JOURNALCTL", "journalctl")


def passwd_file():
    return etc_dir() / "pureftpd.passwd"


def pdb_file():
    return etc_dir() / "pureftpd.pdb"


def combined_pem():
    return etc_dir() / "pure-ftpd.pem"


def custom_cert_file():
    return etc_dir() / "custom-cert.pem"


def custom_key_file():
    return etc_dir() / "custom-key.pem"


def ssl_source_file():
    return etc_dir() / ".lmp-ssl-source"


def managed_marker():
    return etc_dir() / ".lmp-managed"


def ftp_uid_gid():
    uid = os.environ.get("LMP_FTP_UID")
    gid = os.environ.get("LMP_FTP_GID")
    if uid is not None and gid is not None:
        return int(uid), int(gid)
    try:
        entry = pwd.getpwnam("lmpftp")
    except KeyError:
        raise HelperError(
            "the 'lmpftp' system user does not exist; re-run the "
            "installer with --repair to create it",
            code=503,
        ) from None
    return entry.pw_uid, entry.pw_gid


def _run(argv, input_text=None, timeout=30):
    try:
        proc = subprocess.run(
            argv, capture_output=True, text=True, timeout=timeout,
            input=input_text,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HelperError(f"could not run {argv[0]}: {exc}", code=503) from exc
    return proc


def _run_checked(argv, input_text=None, what="command"):
    proc = _run(argv, input_text=input_text)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()[:300]
        raise HelperError(
            f"{what} failed ({proc.returncode}): {detail}", code=503)
    return proc


def _require_installed():
    if not pure_pw_bin() and not pure_ftpd_bin():
        raise HelperError(
            "Pure-FTPd is not installed on this host; re-run the "
            "installer with --repair", code=503)


def _is_running():
    systemctl = systemctl_bin()
    if not systemctl:
        return False
    proc = _run([systemctl, "is-active", "pure-ftpd"])
    return proc.stdout.strip() == "active"


def _version():
    binary = pure_ftpd_bin() or pure_pw_bin()
    if not binary:
        return None
    proc = _run([binary, "--help"])
    match = re.search(r"(\d+\.\d+\.\d+)", proc.stdout + proc.stderr)
    return match.group(1) if match else None


# ---------------------------------------------------------------------------
# Certificates (public cert PEM may be returned; keys NEVER leave here)
# ---------------------------------------------------------------------------

def find_letsencrypt(domain_hint=None):
    """Locate the panel's Let's Encrypt cert (certbot layout:
    /etc/letsencrypt/live/<domain>/fullchain.pem + privkey.pem).
    Prefers ``domain_hint`` (the panel domain), else the first live
    dir holding both files. Returns {domain, cert_path, key_path}."""
    live = le_live_dir()
    if not live.is_dir():
        return None
    candidates = []
    if domain_hint and re.fullmatch(r"[A-Za-z0-9.-]+", domain_hint):
        candidates.append(domain_hint)
    try:
        candidates.extend(sorted(p.name for p in live.iterdir()))
    except OSError:
        return None
    seen = set()
    for name in candidates:
        if name in seen:
            continue
        seen.add(name)
        cert = live / name / "fullchain.pem"
        key = live / name / "privkey.pem"
        if cert.is_file() and key.is_file():
            return {"domain": name, "cert_path": str(cert),
                    "key_path": str(key)}
    return None


def ssl_source():
    try:
        value = ssl_source_file().read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value if value in ("letsencrypt", "custom") else None


def _read_public_cert(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError:
        return None


def cert_status(domain_hint=None):
    """Certificate state for the status/SSL endpoints. Carries the
    PUBLIC cert PEM of the active source (the service parses issuer /
    expiry from it); never any key material."""
    le = find_letsencrypt(domain_hint)
    source = ssl_source()
    custom_present = custom_cert_file().is_file() \
        and custom_key_file().is_file()
    if source == "custom" and not custom_present:
        source = None
    if source is None:
        # No explicit choice recorded: default to Let's Encrypt when
        # the panel already has one (the common case after install).
        source = "letsencrypt" if le else ("custom" if custom_present
                                           else "none")
    cert_pem = None
    if source == "custom":
        cert_pem = _read_public_cert(custom_cert_file())
    elif source == "letsencrypt" and le:
        cert_pem = _read_public_cert(le["cert_path"])
    if cert_pem is None:
        source = "none"
    return {
        "source": source,
        "cert_pem": cert_pem,
        "letsencrypt_available": le is not None,
        "letsencrypt_domain": le["domain"] if le else None,
        "custom_present": custom_present,
    }


def _write_file(path, content, mode=0o644):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".lmp-tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.write(fd, content.encode("utf-8"))
    finally:
        os.close(fd)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def _rebuild_combined_pem(domain_hint=None):
    """Write the combined cert+key PEM pure-ftpd needs (0600), from
    the active source. Returns the source; raises when FTPS is wanted
    but no certificate exists."""
    status = cert_status(domain_hint)
    source = status["source"]
    if source == "none":
        raise HelperError(
            "no TLS certificate available: the panel has no Let's "
            "Encrypt certificate and no custom certificate was uploaded",
            code=400)
    if source == "custom":
        cert = _read_public_cert(custom_cert_file())
        key = _read_public_cert(custom_key_file())
    else:
        le = find_letsencrypt(domain_hint)
        cert = _read_public_cert(le["cert_path"])
        key = _read_public_cert(le["key_path"])
    if not cert or not key or "PRIVATE KEY" not in key:
        raise HelperError(
            "the TLS certificate/key files could not be read", code=503)
    combined = cert.rstrip() + "\n" + key.rstrip() + "\n"
    _write_file(combined_pem(), combined, mode=0o600)
    # /etc/ssl/private/pure-ftpd.pem is pure-ftpd's compiled-in
    # default cert path and the ONLY place Debian's wrapper layout
    # reads it from (no CertFile directive there) — this write is
    # required, not best effort: if it fails, FTPS would fail to
    # start, so fail here before touching the running service.
    try:
        _write_file(ssl_private_pem(), combined, mode=0o600)
    except OSError as exc:
        raise HelperError(
            "could not write the FTPS certificate to "
            f"{ssl_private_pem()}: {exc}", code=503) from exc
    return source


# ---------------------------------------------------------------------------
# Config apply + service control
# ---------------------------------------------------------------------------

def _journal_tail(limit=15):
    """Last pure-ftpd journal lines (the real startup error)."""
    journalctl = journalctl_bin()
    if not journalctl:
        return None
    try:
        proc = _run([journalctl, "-u", "pure-ftpd", "-n", str(limit),
                     "--no-pager", "-o", "short-iso"])
    except HelperError:
        return None
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    return lines[-limit:] or None


def _managed_paths():
    """Every file apply_settings may create/modify/delete."""
    etc = etc_dir()
    paths = [etc / "pure-ftpd.conf", combined_pem(), ssl_private_pem(),
             managed_marker()]
    conf_dir = etc / "conf"
    if conf_dir.is_dir():
        # conf/CertFile is deliberately NOT managed/snapshotted: it
        # must never exist on Debian (wrapper rejects it), so a
        # rollback must never restore one.
        paths.extend(conf_dir / name for name in
                     render_debian_conf(DEFAULT_SETTINGS, str(etc)))
    return paths


def _snapshot_config():
    """{path: (bytes, mode) | None} for rollback."""
    snap = {}
    for path in _managed_paths():
        try:
            snap[path] = (path.read_bytes(),
                          path.stat().st_mode & 0o777)
        except OSError:
            snap[path] = None
    return snap


def _restore_config(snap):
    (etc_dir() / "conf" / "CertFile").unlink(missing_ok=True)
    for path, saved in snap.items():
        if saved is not None and path.name == "Umask" \
                and path.parent.name == "conf":
            # Never restore the poison colon form a previous build
            # wrote (wrapper: 'not two octal numbers', service cannot
            # start) — sanitise it to the space form so the rollback
            # restart can actually succeed.
            data, mode = saved
            match = re.fullmatch(rb"([0-7]{3}):([0-7]{3})\n?", data)
            if match:
                saved = (match.group(1) + b" " + match.group(2) + b"\n",
                         mode)
        try:
            if saved is None:
                path.unlink(missing_ok=True)
            else:
                data, mode = saved
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_name(path.name + ".lmp-tmp")
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC,
                             mode)
                try:
                    os.write(fd, data)
                finally:
                    os.close(fd)
                os.chmod(tmp, mode)
                os.replace(tmp, path)
        except OSError:
            pass


def _service_failed(action, rolled_back=False):
    return HelperError(
        f"the FTP service failed to {action}; "
        + ("the previous configuration was restored and the service "
           "restarted with it" if rolled_back else
           "see the service log for the cause"),
        code=503, error_key="ftp_service_failed",
        journal=_journal_tail(), rolled_back=rolled_back)


def apply_settings(settings, domain_hint=None, restart_if_running=True):
    """Write the pure-ftpd config from validated settings, rebuild the
    combined PEM when FTPS is on, restart the service if it is running
    so the change takes effect. Returns {installed, restarted, source}.

    If the restart fails, the previous config is restored byte-exact
    and the service restarted with it — a bad FTPS enable must never
    leave FTP dead (live bug 2026-12-15)."""
    settings = validate_settings(settings)
    if not pure_pw_bin() and not pure_ftpd_bin():
        return {"installed": False, "restarted": False,
                "source": cert_status(domain_hint)["source"]}
    was_running = _is_running()
    snapshot = _snapshot_config()
    try:
        return _apply_settings_inner(settings, domain_hint,
                                     restart_if_running, was_running)
    except HelperError as exc:
        if exc.error_key != "ftp_service_failed":
            raise
        _restore_config(snapshot)
        rolled_back = False
        if was_running:
            try:
                _service_action("restart")
                rolled_back = _is_running()
            except HelperError:
                rolled_back = False
        raise _service_failed("restart", rolled_back=rolled_back) \
            from exc


def _apply_settings_inner(settings, domain_hint, restart_if_running,
                          was_running):
    etc = etc_dir()
    etc.mkdir(parents=True, exist_ok=True)
    # The userdb files must exist before pure-ftpd starts with PureDB.
    if not passwd_file().exists():
        _write_file(passwd_file(), "", mode=0o600)
    if not pdb_file().exists():
        _mkdb()
    source = cert_status(domain_hint)["source"]
    if tls_mode(settings):
        source = _rebuild_combined_pem(domain_hint)
    # Virtual users map to the lmpftp system uid; MinUID must not
    # exceed it (distro default 1000 would refuse every login).
    try:
        min_uid = min(100, ftp_uid_gid()[0])
    except HelperError:
        min_uid = 100
    conf_dir = etc / "conf"
    if conf_dir.is_dir():
        # Debian layout. Writing every rendered file also self-heals
        # stale invalid files from previous builds (e.g. a colon-form
        # conf/Umask) on the next apply/start after repair.
        for name, content in render_debian_conf(
                settings, str(etc), min_uid=min_uid).items():
            _write_file(conf_dir / name, content)
        # Always remove a stale conf/CertFile (written by the buggy
        # first FTP build): the Debian wrapper rejects it and the
        # service cannot start at all while it exists.
        (conf_dir / "CertFile").unlink(missing_ok=True)
        auth_dir = etc / "auth"
        auth_dir.mkdir(parents=True, exist_ok=True)
        pure_link = auth_dir / "50pure"
        if not pure_link.is_symlink() and not pure_link.exists():
            pure_link.symlink_to("../conf/PureDB")
        # Only panel-managed virtual users may log in: drop the
        # system-account auth methods Debian enables by default.
        for entry in auth_dir.iterdir():
            if entry.is_symlink():
                target = os.readlink(entry)
                if "UnixAuthentication" in target \
                        or "PAMAuthentication" in target:
                    entry.unlink()
    else:
        _write_file(etc / "pure-ftpd.conf",
                    render_rhel_conf(settings, str(etc),
                                     min_uid=min_uid))
    _write_file(managed_marker(), "managed by LicenseManagerPro\n")
    restarted = False
    if restart_if_running and was_running:
        _service_action("restart")
        restarted = True
    return {"installed": True, "restarted": restarted, "source": source}


def _service_action(action):
    systemctl = systemctl_bin()
    if not systemctl:
        raise HelperError("systemctl is not available on this host",
                          code=503)
    proc = _run([systemctl, action, "pure-ftpd"])
    if proc.returncode != 0 or (
            action in ("start", "restart") and not _is_running()):
        raise _service_failed(action)


# ---------------------------------------------------------------------------
# Virtual users (pure-pw)
# ---------------------------------------------------------------------------

def _passwd_lines():
    try:
        return passwd_file().read_text(encoding="utf-8").splitlines()
    except OSError:
        return []


def _user_exists(username):
    return any(line.split(":", 1)[0] == username
               for line in _passwd_lines() if line.strip())


def _mkdb():
    pure_pw = pure_pw_bin()
    if not pure_pw:
        raise HelperError("pure-pw is not installed", code=503)
    _run_checked(
        [pure_pw, "mkdb", str(pdb_file()), "-f", str(passwd_file())],
        what="pure-pw mkdb")


def _set_enabled(username, enabled):
    """Enable/disable by toggling the '!' lock prefix on the stored
    password hash in pureftpd.passwd, then rebuilding the .pdb.
    pure-pw has no disable flag; a '!'-prefixed hash can never match
    a login attempt, and re-enabling restores the exact hash (the
    password itself is untouched)."""
    lines = _passwd_lines()
    changed = False
    out = []
    for line in lines:
        if line.split(":", 1)[0] == username and ":" in line:
            name, rest = line.split(":", 1)
            hash_value, _, tail = rest.partition(":")
            if enabled and hash_value.startswith("!"):
                hash_value = hash_value[1:]
                changed = True
            elif not enabled and not hash_value.startswith("!"):
                hash_value = "!" + hash_value
                changed = True
            line = f"{name}:{hash_value}:{tail}" if tail or ":" in rest \
                else f"{name}:{hash_value}"
        out.append(line)
    if changed:
        _write_file(passwd_file(), "\n".join(out) + "\n", mode=0o600)
        _mkdb()


def _ensure_home(home):
    """Create the home dir (owned by lmpftp) with symlink-escape
    protection: the real path of the deepest existing ancestor — and
    of the home itself when it exists — must stay under an allowed
    root."""
    path = Path(home)
    if path.is_symlink():
        raise HelperError("home directory must not be a symbolic link")
    ancestor = path
    while not ancestor.exists() and ancestor != ancestor.parent:
        ancestor = ancestor.parent
    real_ancestor = os.path.realpath(ancestor)
    if not any(real_ancestor == root
               or real_ancestor.startswith(root + "/")
               for root in ALLOWED_HOME_ROOTS):
        raise HelperError(
            "home directory resolves outside the allowed roots "
            "(symbolic link?)")
    if path.exists():
        if not path.is_dir():
            raise HelperError("home path exists and is not a directory")
        real = os.path.realpath(path)
        if not any(real.startswith(root + "/")
                   for root in ALLOWED_HOME_ROOTS):
            raise HelperError(
                "home directory resolves outside the allowed roots")
    else:
        path.mkdir(parents=True)
    uid, gid = ftp_uid_gid()
    try:
        os.chown(path, uid, gid)
    except OSError:
        pass  # non-root test runs; on the host we are root
    os.chmod(path, 0o755)


def _pure_pw_user(command, username, password=None, home=None,
                  quota_mb=0, bandwidth_kbps=0):
    pure_pw = pure_pw_bin()
    if not pure_pw:
        raise HelperError("pure-pw is not installed", code=503)
    etc_dir().mkdir(parents=True, exist_ok=True)
    if not passwd_file().exists():
        _write_file(passwd_file(), "", mode=0o600)
    argv = [pure_pw, command, username, "-f", str(passwd_file())]
    if command in ("useradd", "usermod"):
        uid, gid = ftp_uid_gid()
        argv += ["-u", str(uid), "-g", str(gid), "-d", home,
                 "-t", str(bandwidth_kbps), "-T", str(bandwidth_kbps),
                 "-N", str(quota_mb)]
    argv.append("-m")  # rebuild the .pdb immediately
    input_text = None
    if password is not None:
        # pure-pw prompts twice; the password goes on stdin only.
        input_text = f"{password}\n{password}\n"
    _run_checked(argv, input_text=input_text, what=f"pure-pw {command}")


def _account_fields(data, partial=False):
    fields = {}
    if not partial or "home" in data:
        fields["home"] = validate_home(data.get("home"), install_dir())
    if not partial or "quota_mb" in data:
        fields["quota_mb"] = validate_non_negative_int(
            data.get("quota_mb", 0), "quota_mb", 10_000_000)
    if not partial or "bandwidth_kbps" in data:
        fields["bandwidth_kbps"] = validate_non_negative_int(
            data.get("bandwidth_kbps", 0), "bandwidth_kbps", 10_000_000)
    if not partial or "enabled" in data:
        enabled = data.get("enabled", True)
        if not isinstance(enabled, bool):
            raise HelperError("enabled must be a boolean")
        fields["enabled"] = enabled
    return fields


# ---------------------------------------------------------------------------
# Command dispatch
# ---------------------------------------------------------------------------

def handle(data):
    if not isinstance(data, dict):
        raise HelperError("request must be a JSON object")
    command = data.get("command")
    domain_hint = data.get("domain_hint")

    if command == "status":
        installed = bool(pure_pw_bin() or pure_ftpd_bin())
        return {
            "installed": installed,
            "running": _is_running() if installed else False,
            "version": _version() if installed else None,
            "ssl": cert_status(domain_hint),
        }

    if command == "apply-settings":
        return apply_settings(data.get("settings") or {}, domain_hint)

    if command == "service":
        action = data.get("action")
        if action not in ("start", "stop", "restart"):
            raise HelperError("action must be start, stop or restart")
        _require_installed()
        if action in ("start", "restart"):
            # Always (re)apply the hardened config before starting, so
            # the service never runs with distro defaults (anonymous /
            # system-account auth) even on first start. On failure,
            # restore the previous config and bring the service back
            # with it when it was running before.
            was_running = _is_running()
            snapshot = _snapshot_config()
            try:
                apply_settings(data.get("settings") or {}, domain_hint,
                               restart_if_running=False)
                _service_action(action)
            except HelperError as exc:
                if exc.error_key != "ftp_service_failed":
                    raise
                _restore_config(snapshot)
                rolled_back = False
                if was_running:
                    try:
                        _service_action("restart")
                        rolled_back = _is_running()
                    except HelperError:
                        rolled_back = False
                raise _service_failed(action,
                                      rolled_back=rolled_back) from exc
        else:
            _service_action(action)
        return {"running": _is_running()}

    if command == "useradd":
        _require_installed()
        username = validate_username(data.get("username"))
        password = validate_password(data.get("password"))
        fields = _account_fields(data)
        if _user_exists(username):
            raise HelperError(
                f"FTP account {username!r} already exists", code=409)
        _ensure_home(fields["home"])
        _pure_pw_user("useradd", username, password=password,
                      home=fields["home"], quota_mb=fields["quota_mb"],
                      bandwidth_kbps=fields["bandwidth_kbps"])
        if not fields["enabled"]:
            _set_enabled(username, False)
        return {"username": username}

    if command == "usermod":
        _require_installed()
        username = validate_username(data.get("username"))
        fields = _account_fields(data)
        if not _user_exists(username):
            raise HelperError(
                f"FTP account {username!r} not found", code=404)
        _ensure_home(fields["home"])
        _pure_pw_user("usermod", username, home=fields["home"],
                      quota_mb=fields["quota_mb"],
                      bandwidth_kbps=fields["bandwidth_kbps"])
        _set_enabled(username, fields["enabled"])
        return {"username": username}

    if command == "passwd":
        _require_installed()
        username = validate_username(data.get("username"))
        password = validate_password(data.get("password"))
        enabled = data.get("enabled", True)
        if not isinstance(enabled, bool):
            raise HelperError("enabled must be a boolean")
        if not _user_exists(username):
            raise HelperError(
                f"FTP account {username!r} not found", code=404)
        _pure_pw_user("passwd", username, password=password)
        # pure-pw passwd replaces the hash, which would silently
        # re-enable a disabled account; re-apply the lock.
        _set_enabled(username, enabled)
        return {"username": username}

    if command == "userdel":
        _require_installed()
        username = validate_username(data.get("username"))
        home = validate_home(data.get("home"), install_dir()) \
            if data.get("home") else None
        delete_files = data.get("delete_files", False)
        if not isinstance(delete_files, bool):
            raise HelperError("delete_files must be a boolean")
        existed = _user_exists(username)
        if existed:
            _pure_pw_user("userdel", username)
        files_deleted = False
        if delete_files and home:
            path = Path(home)
            real = os.path.realpath(path)
            if path.is_dir() and not path.is_symlink() and any(
                    real.startswith(root + "/")
                    for root in ALLOWED_HOME_ROOTS):
                shutil.rmtree(path)
                files_deleted = True
        return {"username": username, "existed": existed,
                "files_deleted": files_deleted}

    if command == "ssl-custom":
        cert_pem = data.get("cert_pem")
        key_pem = data.get("key_pem")
        if not isinstance(cert_pem, str) \
                or "BEGIN CERTIFICATE" not in cert_pem:
            raise HelperError("cert_pem is not a PEM certificate")
        if not isinstance(key_pem, str) or "PRIVATE KEY" not in key_pem:
            raise HelperError("key_pem is not a PEM private key")
        if len(cert_pem) > 65536 or len(key_pem) > 65536:
            raise HelperError("certificate/key PEM is too large")
        etc_dir().mkdir(parents=True, exist_ok=True)
        _write_file(custom_cert_file(), cert_pem.rstrip() + "\n",
                    mode=0o644)
        _write_file(custom_key_file(), key_pem.rstrip() + "\n",
                    mode=0o600)
        _write_file(ssl_source_file(), "custom\n", mode=0o644)
        _rebuild_combined_pem(domain_hint)
        return {"source": "custom"}

    if command == "ssl-use-letsencrypt":
        le = find_letsencrypt(domain_hint)
        if not le:
            raise HelperError(
                "no Let's Encrypt certificate found for this panel",
                code=400)
        etc_dir().mkdir(parents=True, exist_ok=True)
        _write_file(ssl_source_file(), "letsencrypt\n", mode=0o644)
        _rebuild_combined_pem(domain_hint)
        return {"source": "letsencrypt", "domain": le["domain"]}

    if command == "ssl-delete-custom":
        for path in (custom_cert_file(), custom_key_file()):
            try:
                path.unlink()
            except OSError:
                pass
        le = find_letsencrypt(domain_hint)
        if le:
            _write_file(ssl_source_file(), "letsencrypt\n", mode=0o644)
            _rebuild_combined_pem(domain_hint)
            return {"source": "letsencrypt"}
        try:
            ssl_source_file().unlink()
        except OSError:
            pass
        for path in (combined_pem(), ssl_private_pem()):
            try:
                path.unlink()
            except OSError:
                pass
        return {"source": "none"}

    if command == "logs":
        limit = data.get("limit", 2000)
        if isinstance(limit, bool) or not isinstance(limit, int):
            raise HelperError("limit must be an integer")
        limit = max(1, min(limit, 5000))
        journalctl = journalctl_bin()
        lines = []
        if journalctl:
            proc = _run([journalctl, "-u", "pure-ftpd", "-n",
                         str(limit), "--no-pager", "-o", "short-iso"])
            if proc.returncode == 0:
                lines = proc.stdout.splitlines()
        if not lines:
            log_files = os.environ.get(
                "LMP_FTP_LOG_FILES",
                "/var/log/pure-ftpd.log:/var/log/auth.log:"
                "/var/log/secure")
            for name in log_files.split(":"):
                try:
                    with open(name, encoding="utf-8",
                              errors="replace") as handle_file:
                        lines = handle_file.read().splitlines()[-limit:]
                    if lines:
                        break
                except OSError:
                    continue
        return {"lines": lines[-limit:]}

    raise HelperError(f"unknown command: {command!r}")


def main():
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        print(json.dumps({"ok": False, "error": "invalid JSON request",
                          "code": 400}))
        return 1
    try:
        result = handle(data)
    except HelperError as exc:
        print(json.dumps({"ok": False, "error": exc.detail,
                          "code": exc.code,
                          "error_key": exc.error_key,
                          "journal": exc.journal,
                          "rolled_back": exc.rolled_back}))
        return 0
    except OSError as exc:
        print(json.dumps({"ok": False,
                          "error": f"host operation failed: {exc}",
                          "code": 503}))
        return 0
    print(json.dumps({"ok": True, **result}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
