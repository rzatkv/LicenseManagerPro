#!/usr/bin/env python3
"""Privileged panel-SSL helper — invoked ONLY via the pinned sudoers line:

    sudo -n <venv python> <install>/backend/ssl_helper.py

Same pattern as ftp_helper.py / cron_runner.py: the panel user (``lmp``)
is not root, so certbot runs, certificate placement, nginx vhost
patching, ``nginx -t``/reload and the auto-renew timer/cron toggle run
here as root, behind strict validation. One pinned script instead of
granting ``certbot *`` / ``systemctl *`` (root-equivalent grants).

Protocol: one JSON object on stdin, one JSON object on stdout. Private
keys travel ONLY on stdin and are written 0600 root-owned; they are
never returned, never in argv, never in the panel DB or audit log.

What it manages (reusing the installer's layout):
- nginx vhost: /etc/nginx/sites-available/license-manager (Debian) or
  /etc/nginx/conf.d/license-manager.conf (RHEL), as written by
  install.sh Step 8 and rewritten by certbot --nginx in Step 10.
- Let's Encrypt: certbot (the installer's tool), certs under
  /etc/letsencrypt/live/<domain>/.
- Custom certs: /etc/license-manager/ssl/custom-cert.pem (0644) +
  custom-key.pem (0600), source/settings markers beside them so a
  repair run can re-apply them after Step 8 rewrites the vhost.
- Auto-renew: certbot.timer when the unit exists, else a managed
  /etc/cron.d/license-manager-ssl entry.

Apply safety (never lock the admin out): every mutation backs up the
vhost byte-for-byte first, stages new files, patches, gates on
``nginx -t``, reloads, then verifies by completing a real TLS
handshake to 127.0.0.1:443 (SNI = panel domain) and comparing the
served certificate fingerprint with the expected one. Any failure
restores the backup, re-tests, reloads, and reports the error — the
old certificate keeps serving until the new one is verified.
"""
import hashlib
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import time
from pathlib import Path

HSTS_LINE = ('add_header Strict-Transport-Security '
             '"max-age=31536000; includeSubDomains" always;')
FORCE_BEGIN = "# BEGIN LicenseManagerPro SSL force-https"
FORCE_END = "# END LicenseManagerPro SSL force-https"
FORCE_BLOCK = (
    f"    {FORCE_BEGIN}\n"
    "    if ($request_uri !~ ^/\\.well-known/acme-challenge/) {\n"
    "        return 301 https://$host$request_uri;\n"
    "    }\n"
    f"    {FORCE_END}\n"
)
CRON_CONTENT = (
    "# LicenseManagerPro SSL auto-renew (managed by the SSL page).\n"
    "17 3 * * * root certbot renew --quiet "
    "&& systemctl reload nginx\n"
)
_DOMAIN_RE = re.compile(
    r"^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class HelperError(Exception):
    def __init__(self, detail, code=400):
        super().__init__(detail)
        self.detail = detail
        self.code = code


# ---------------------------------------------------------------------------
# Paths / binaries (env-overridable for tests; sudo env_reset makes
# them unreachable for the panel user on a real host)
# ---------------------------------------------------------------------------

def vhost_path():
    override = os.environ.get("LMP_SSL_VHOST")
    if override:
        return Path(override)
    debian = Path("/etc/nginx/sites-available/license-manager")
    rhel = Path("/etc/nginx/conf.d/license-manager.conf")
    if debian.exists():
        return debian
    if rhel.exists():
        return rhel
    return debian


def etc_dir():
    return Path(os.environ.get("LMP_SSL_ETC_DIR",
                               "/etc/license-manager/ssl"))


def le_live_dir():
    return Path(os.environ.get("LMP_SSL_LE_DIR", "/etc/letsencrypt/live"))


def cron_file():
    return Path(os.environ.get("LMP_SSL_CRON_FILE",
                               "/etc/cron.d/license-manager-ssl"))


def ftp_etc_dir():
    return Path(os.environ.get("LMP_SSL_FTP_ETC_DIR", "/etc/pure-ftpd"))


def install_dir():
    override = os.environ.get("LMP_SSL_INSTALL_DIR")
    if override:
        return override
    return str(Path(__file__).resolve().parents[1])


def _binary(env_name, name):
    return os.environ.get(env_name) or shutil.which(name)


def nginx_bin():
    return _binary("LMP_SSL_NGINX", "nginx")


def certbot_bin():
    return _binary("LMP_SSL_CERTBOT", "certbot")


def systemctl_bin():
    return _binary("LMP_SSL_SYSTEMCTL", "systemctl")


def custom_cert_file():
    return etc_dir() / "custom-cert.pem"


def custom_key_file():
    return etc_dir() / "custom-key.pem"


def source_file():
    return etc_dir() / "source"


def settings_file():
    return etc_dir() / "settings.json"


def _run(argv, timeout=60):
    try:
        return subprocess.run(argv, capture_output=True, text=True,
                              timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HelperError(f"could not run {argv[0]}: {exc}",
                          code=503) from exc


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


# ---------------------------------------------------------------------------
# Vhost parsing / patching (pure functions — unit-tested)
# ---------------------------------------------------------------------------

def split_server_blocks(text):
    """[(start, end)] spans of top-level ``server { ... }`` blocks.
    Brace matching that skips comments and quoted strings."""
    blocks = []
    index = 0
    while True:
        match = re.search(r"(?m)^[ \t]*server[ \t]*\{", text[index:])
        if not match:
            return blocks
        start = index + match.start()
        depth = 0
        i = text.index("{", start)
        in_comment = in_single = in_double = False
        while i < len(text):
            char = text[i]
            if in_comment:
                if char == "\n":
                    in_comment = False
            elif in_single:
                if char == "'":
                    in_single = False
            elif in_double:
                if char == '"':
                    in_double = False
            elif char == "#":
                in_comment = True
            elif char == "'":
                in_single = True
            elif char == '"':
                in_double = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    blocks.append((start, i + 1))
                    index = i + 1
                    break
            i += 1
        else:
            return blocks


def _block_listens(block, port):
    return re.search(rf"(?m)^[ \t]*listen[ \t]+(?:\[::\]:)?{port}\b",
                     block) is not None


def _server_names(block):
    match = re.search(r"(?m)^[ \t]*server_name[ \t]+([^;]+);", block)
    return match.group(1).split() if match else []


def _is_serving(block):
    return "location /" in block or re.search(
        r"(?m)^[ \t]*root[ \t]", block) is not None


def _insert_after_server_name(block, lines):
    match = re.search(r"(?m)^([ \t]*server_name[ \t]+[^;]+;\n)", block)
    if match:
        return block[:match.end()] + lines + block[match.end():]
    brace = block.index("{") + 1
    return block[:brace] + "\n" + lines + block[brace:]


def _set_cert_lines(block, cert_path, key_path):
    block = re.sub(r"(?m)^[ \t]*ssl_certificate[ \t]+[^;]+;\n", "",
                   block)
    block = re.sub(r"(?m)^[ \t]*ssl_certificate_key[ \t]+[^;]+;\n",
                   "", block)
    lines = (f"    ssl_certificate {cert_path};\n"
             f"    ssl_certificate_key {key_path};\n")
    return _insert_after_server_name(block, lines)


def _set_hsts(block, enabled):
    # .* not [^;]*: the quoted value itself contains a semicolon
    # ("max-age=31536000; includeSubDomains").
    block = re.sub(
        r"(?m)^[ \t]*add_header[ \t]+Strict-Transport-Security.*;\n",
        "", block)
    if enabled:
        block = _insert_after_server_name(block, f"    {HSTS_LINE}\n")
    return block


def _set_force_https(block, enabled):
    block = re.sub(
        rf"(?ms)^[ \t]*{re.escape(FORCE_BEGIN)}\n.*?^[ \t]*"
        rf"{re.escape(FORCE_END)}\n", "", block)
    if enabled:
        block = _insert_after_server_name(block, FORCE_BLOCK)
    return block


def patch_vhost(text, cert_path=None, key_path=None, force_https=None,
                hsts=None):
    """Return the vhost with the requested SSL state applied.

    cert_path/key_path: ensure a 443 server block serving that cert
    (clone the port-80 block when certbot has not created one yet).
    force_https / hsts: True/False to set, None to leave as-is.
    The WAF server include is preserved in every serving block."""
    blocks = split_server_blocks(text)
    if not blocks:
        raise HelperError("no server block found in the nginx vhost",
                          code=503)
    waf_include = None
    for start, end in blocks:
        match = re.search(r"(?m)^[ \t]*(include[ \t]+\S*waf-server\.conf;)",
                          text[start:end])
        if match:
            waf_include = match.group(1)
            break

    pieces = []
    cursor = 0
    has_443 = any(_block_listens(text[s:e], 443) for s, e in blocks)
    first_http_clone = None
    for start, end in blocks:
        block = text[start:end]
        is_443 = _block_listens(block, 443)
        is_80 = _block_listens(block, 80)
        if force_https is False and is_80 and not _is_serving(block) \
                and re.search(r"return[ \t]+301[ \t]+https://", block):
            # certbot --redirect block: dropping it is how force-HTTPS
            # is turned off when certbot created the redirect.
            pieces.append(text[cursor:start])
            cursor = end
            continue
        pieces.append(text[cursor:start])
        if cert_path and is_443:
            block = _set_cert_lines(block, cert_path, key_path)
        if hsts is not None and (is_443 or not hsts):
            block = _set_hsts(block, hsts)
        if force_https is not None and is_80 and _is_serving(block):
            block = _set_force_https(block, force_https)
        if waf_include and _is_serving(block) \
                and "waf-server.conf" not in block:
            block = _insert_after_server_name(
                block, f"    {waf_include}\n")
        if cert_path and not has_443 and is_80 and _is_serving(block) \
                and first_http_clone is None:
            clone = re.sub(r"(?m)^([ \t]*listen[ \t]+)(?:\[::\]:)?80\b"
                           r"[^;]*;",
                           r"\g<1>443 ssl;", block, count=1)
            clone = _set_force_https(clone, False)
            clone = _set_cert_lines(clone, cert_path, key_path)
            if hsts:
                clone = _set_hsts(clone, True)
            first_http_clone = clone
        pieces.append(block)
        cursor = end
    pieces.append(text[cursor:])
    result = "".join(pieces)
    if force_https is False:
        result_blocks = [result[s:e]
                         for s, e in split_server_blocks(result)]
        has_serving_80 = any(
            _block_listens(b, 80) and _is_serving(b)
            for b in result_blocks)
        serving_443 = next(
            (b for b in result_blocks
             if _block_listens(b, 443) and _is_serving(b)), None)
        if not has_serving_80 and serving_443 is not None:
            # certbot --redirect replaced the port-80 serving block;
            # clone the 443 block back to plain HTTP (no cert lines)
            # so turning force-HTTPS off really serves HTTP again.
            clone = re.sub(r"(?m)^([ \t]*listen[ \t]+)(?:\[::\]:)?443\b"
                           r"[^;]*;", r"\g<1>80;", serving_443, count=1)
            clone = re.sub(
                r"(?m)^[ \t]*ssl_certificate(?:_key)?[ \t]+[^;]+;\n",
                "", clone)
            clone = _set_force_https(clone, False)
            if not result.endswith("\n"):
                result += "\n"
            result += "\n" + clone + "\n"
    if first_http_clone is not None:
        if not result.endswith("\n"):
            result += "\n"
        result += "\n" + first_http_clone + "\n"
    return result


def detect_vhost_state(text):
    blocks = [text[s:e] for s, e in split_server_blocks(text)]
    domain = None
    cert_path = None
    force = False
    hsts = False
    for block in blocks:
        names = [n for n in _server_names(block) if n != "_"]
        if names and domain is None:
            domain = names[0]
        match = re.search(r"(?m)^[ \t]*ssl_certificate[ \t]+([^;]+);",
                          block)
        if match and _block_listens(block, 443):
            cert_path = match.group(1).strip()
        if FORCE_BEGIN in block:
            force = True
        if _block_listens(block, 80) and re.search(
                r"return[ \t]+301[ \t]+https://", block) \
                and not _is_serving(block):
            force = True  # certbot --redirect block
        if "Strict-Transport-Security" in block:
            hsts = True
    return {"domain": domain, "cert_path": cert_path,
            "has_443": any(_block_listens(b, 443) for b in blocks),
            "force_https": force, "hsts": hsts}


# ---------------------------------------------------------------------------
# State files / detection
# ---------------------------------------------------------------------------

def read_source():
    try:
        value = source_file().read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value if value in ("letsencrypt", "custom") else None


def read_settings_marker():
    try:
        data = json.loads(settings_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def write_markers(source=None, settings=None):
    etc_dir().mkdir(parents=True, exist_ok=True)
    if source is not None:
        _write_file(source_file(), source + "\n")
    if settings is not None:
        merged = read_settings_marker()
        merged.update(settings)
        _write_file(settings_file(), json.dumps(merged) + "\n")


def find_letsencrypt(domain=None):
    live = le_live_dir()
    if not live.is_dir():
        return None
    names = []
    if domain:
        names.append(domain)
    try:
        names.extend(sorted(p.name for p in live.iterdir()))
    except OSError:
        return None
    seen = set()
    for name in names:
        if name in seen:
            continue
        seen.add(name)
        cert = live / name / "fullchain.pem"
        key = live / name / "privkey.pem"
        if cert.is_file() and key.is_file():
            return {"domain": name, "cert_path": str(cert),
                    "key_path": str(key)}
    return None


def auto_renew_state():
    """(enabled, mechanism) from the real OS mechanism."""
    systemctl = systemctl_bin()
    if systemctl:
        proc = _run([systemctl, "is-enabled", "certbot.timer"])
        if proc.stdout.strip() in ("enabled", "static"):
            return True, "systemd-timer"
        if proc.stdout.strip() in ("disabled", "masked"):
            # Timer exists but is off; the managed cron entry may
            # still be the active mechanism (set_auto_renew falls
            # back to it when the timer cannot be enabled).
            if cron_file().exists():
                return True, "cron"
            return False, "systemd-timer"
    if cron_file().exists():
        return True, "cron"
    return False, "cron"


def set_auto_renew(enabled):
    systemctl = systemctl_bin()
    if systemctl:
        probe = _run([systemctl, "cat", "certbot.timer"])
        if probe.returncode == 0:
            action = "enable" if enabled else "disable"
            proc = _run([systemctl, action, "--now", "certbot.timer"])
            if proc.returncode == 0:
                return "systemd-timer"
            raise HelperError(
                f"systemctl {action} certbot.timer failed: "
                f"{proc.stderr.strip()[:200]}", code=503)
    if enabled:
        _write_file(cron_file(), CRON_CONTENT, mode=0o644)
    else:
        try:
            cron_file().unlink()
        except OSError:
            pass
    return "cron"


def status(domain_hint=None):
    path = vhost_path()
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        text = ""
    state = detect_vhost_state(text) if text else {
        "domain": None, "cert_path": None, "has_443": False,
        "force_https": False, "hsts": False}
    domain = domain_hint or state["domain"]
    cert_pem = None
    source = read_source()
    cert_path = state["cert_path"]
    if cert_path:
        try:
            cert_pem = Path(cert_path).read_text(encoding="utf-8")
        except OSError:
            cert_pem = None
        if source is None:
            if "/letsencrypt/" in cert_path:
                source = "letsencrypt"
            elif str(etc_dir()) in cert_path:
                source = "custom"
    if cert_pem is None:
        source = "none"
    auto_renew, mechanism = auto_renew_state()
    return {
        "domain": domain,
        "cert_pem": cert_pem,
        "source": source or "none",
        "has_443": state["has_443"],
        "force_https": state["force_https"],
        "hsts": state["hsts"],
        "auto_renew": auto_renew,
        "auto_renew_mechanism": mechanism,
        "certbot_available": bool(certbot_bin()),
        "custom_present": custom_cert_file().is_file()
        and custom_key_file().is_file(),
        "letsencrypt": find_letsencrypt(domain),
    }


# ---------------------------------------------------------------------------
# Apply with rollback + verification
# ---------------------------------------------------------------------------

def _nginx_test_and_reload():
    nginx = nginx_bin()
    if not nginx:
        raise HelperError("nginx is not installed on this host",
                          code=503)
    proc = _run([nginx, "-t"])
    if proc.returncode != 0:
        raise HelperError(
            "nginx -t rejected the configuration: "
            + (proc.stderr or proc.stdout).strip()[:400], code=400)
    systemctl = systemctl_bin()
    if systemctl:
        proc = _run([systemctl, "reload", "nginx"])
        if proc.returncode != 0:
            raise HelperError(
                "systemctl reload nginx failed: "
                + proc.stderr.strip()[:200], code=503)


def _verify_tls(domain, cert_path):
    """Real handshake to 127.0.0.1:443; served cert must match the
    expected file's fingerprint. Skipped only via the test env flag."""
    if os.environ.get("LMP_SSL_SKIP_VERIFY") == "1" or not cert_path:
        return
    try:
        expected_pem = Path(cert_path).read_text(encoding="utf-8")
        first = re.search(
            r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
            expected_pem, re.DOTALL)
        expected = hashlib.sha256(
            ssl.PEM_cert_to_DER_cert(first.group(0))).hexdigest()
    except (OSError, AttributeError, ValueError) as exc:
        raise HelperError(
            f"could not read the expected certificate: {exc}",
            code=503) from exc
    last_error = None
    for _attempt in range(5):
        try:
            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            with socket.create_connection(("127.0.0.1", 443),
                                          timeout=5) as sock:
                with context.wrap_socket(
                        sock, server_hostname=domain or "localhost"
                ) as tls:
                    served = hashlib.sha256(
                        tls.getpeercert(binary_form=True)).hexdigest()
            if served == expected:
                return
            last_error = "nginx serves a different certificate than " \
                         "the one just applied"
        except OSError as exc:
            last_error = f"TLS handshake to 127.0.0.1:443 failed: {exc}"
        time.sleep(1)
    raise HelperError(f"verification failed: {last_error}", code=503)


def apply_vhost(new_text, domain, cert_path):
    """Write vhost, gate on nginx -t, reload, verify; byte-exact
    rollback of the vhost on any failure."""
    path = vhost_path()
    try:
        backup = path.read_bytes()
    except OSError as exc:
        raise HelperError(f"could not read the nginx vhost: {exc}",
                          code=503) from exc
    try:
        _write_file(path, new_text)
        _nginx_test_and_reload()
        _verify_tls(domain, cert_path)
    except HelperError:
        try:
            tmp = path.with_name(path.name + ".lmp-tmp")
            tmp.write_bytes(backup)
            os.replace(tmp, path)
            _nginx_test_and_reload()
        except (OSError, HelperError):
            pass  # original error is the one to report
        raise


def _refresh_ftps_pem():
    """After an LE renew/apply, refresh Pure-FTPd's combined PEM when
    FTPS uses the Let's Encrypt cert (best effort, never fatal)."""
    try:
        ftp_source = (ftp_etc_dir() / ".lmp-ssl-source").read_text(
            encoding="utf-8").strip()
    except OSError:
        return
    if ftp_source != "letsencrypt":
        return
    le = find_letsencrypt()
    if not le:
        return
    try:
        cert = Path(le["cert_path"]).read_text(encoding="utf-8")
        key = Path(le["key_path"]).read_text(encoding="utf-8")
        combined = cert.rstrip() + "\n" + key.rstrip() + "\n"
        _write_file(ftp_etc_dir() / "pure-ftpd.pem", combined,
                    mode=0o600)
        # Debian's pure-ftpd-wrapper reads only the compiled-in
        # default /etc/ssl/private/pure-ftpd.pem (no CertFile).
        _write_file(Path(os.environ.get(
            "LMP_FTP_SSL_PRIVATE_PEM",
            "/etc/ssl/private/pure-ftpd.pem")), combined, mode=0o600)
        systemctl = systemctl_bin()
        if systemctl and _run(
                [systemctl, "is-active", "pure-ftpd"]
        ).stdout.strip() == "active":
            _run([systemctl, "restart", "pure-ftpd"])
    except OSError:
        pass


def _current_settings(data):
    marker = read_settings_marker()
    return {
        "auto_renew": data.get("auto_renew",
                               marker.get("auto_renew", True)),
        "force_https": data.get("force_https",
                                marker.get("force_https", False)),
        "hsts": data.get("hsts", marker.get("hsts", True)),
    }


def _validate_settings(settings):
    for key, value in settings.items():
        if not isinstance(value, bool):
            raise HelperError(f"{key} must be a boolean")
    return settings


# ---------------------------------------------------------------------------
# Command dispatch
# ---------------------------------------------------------------------------

def handle(data):
    if not isinstance(data, dict):
        raise HelperError("request must be a JSON object")
    command = data.get("command")
    domain_hint = data.get("domain_hint")

    if command == "status":
        return status(domain_hint)

    if command == "apply-custom":
        cert_pem = data.get("cert_pem")
        key_pem = data.get("key_pem")
        if not isinstance(cert_pem, str) \
                or "BEGIN CERTIFICATE" not in cert_pem:
            raise HelperError("cert_pem is not a PEM certificate")
        if not isinstance(key_pem, str) or "PRIVATE KEY" not in key_pem:
            raise HelperError("key_pem is not a PEM private key")
        if len(cert_pem) > 131072 or len(key_pem) > 65536:
            raise HelperError("certificate/key PEM is too large")
        settings = _validate_settings(_current_settings(data))
        # Stage first; the previous custom files are backed up so a
        # failed apply restores them byte-for-byte too.
        etc_dir().mkdir(parents=True, exist_ok=True)
        backups = {}
        for path in (custom_cert_file(), custom_key_file()):
            backups[path] = path.read_bytes() if path.exists() else None
        _write_file(custom_cert_file(), cert_pem.rstrip() + "\n",
                    mode=0o644)
        _write_file(custom_key_file(), key_pem.rstrip() + "\n",
                    mode=0o600)
        text = vhost_path().read_text(encoding="utf-8")
        state = detect_vhost_state(text)
        domain = domain_hint or state["domain"]
        new_text = patch_vhost(
            text, str(custom_cert_file()), str(custom_key_file()),
            force_https=settings["force_https"], hsts=settings["hsts"])
        try:
            apply_vhost(new_text, domain, str(custom_cert_file()))
        except HelperError:
            for path, content in backups.items():
                if content is None:
                    try:
                        path.unlink()
                    except OSError:
                        pass
                else:
                    tmp = path.with_name(path.name + ".lmp-tmp")
                    tmp.write_bytes(content)
                    os.replace(tmp, path)
            raise
        write_markers(source="custom", settings=settings)
        return status(domain)

    if command == "apply-letsencrypt":
        domain = data.get("domain") or domain_hint
        email = data.get("email")
        if not domain or not _DOMAIN_RE.match(domain):
            raise HelperError(
                "a valid panel domain is required for Let's Encrypt")
        if not email or not _EMAIL_RE.match(email):
            raise HelperError("a valid email is required for Let's Encrypt")
        certbot = certbot_bin()
        if not certbot:
            raise HelperError(
                "certbot is not installed; re-run the installer with "
                "--repair", code=503)
        settings = _validate_settings(_current_settings(data))
        path = vhost_path()
        backup = path.read_bytes()
        argv = [certbot, "--nginx", "-d", domain, "--non-interactive",
                "--agree-tos", "--email", email,
                "--redirect" if settings["force_https"]
                else "--no-redirect"]
        proc = _run(argv, timeout=300)
        if proc.returncode != 0:
            # certbot may have half-edited the vhost; restore it.
            tmp = path.with_name(path.name + ".lmp-tmp")
            tmp.write_bytes(backup)
            os.replace(tmp, path)
            try:
                _nginx_test_and_reload()
            except HelperError:
                pass
            raise HelperError(
                "certbot failed: "
                + (proc.stderr or proc.stdout).strip()[-400:], code=400)
        le = find_letsencrypt(domain)
        if not le:
            raise HelperError(
                "certbot reported success but no certificate was found",
                code=503)
        text = path.read_text(encoding="utf-8")
        new_text = patch_vhost(
            text, le["cert_path"], le["key_path"],
            force_https=settings["force_https"]
            if "--redirect" not in argv else None,
            hsts=settings["hsts"])
        try:
            apply_vhost(new_text, domain, le["cert_path"])
        except HelperError:
            # apply_vhost already rolled back to the certbot-written
            # vhost; roll further back to the pre-certbot bytes.
            tmp = path.with_name(path.name + ".lmp-tmp")
            tmp.write_bytes(backup)
            os.replace(tmp, path)
            try:
                _nginx_test_and_reload()
            except HelperError:
                pass
            raise
        write_markers(source="letsencrypt", settings=settings)
        _refresh_ftps_pem()
        return status(domain)

    if command == "renew":
        if read_source() == "custom":
            raise HelperError(
                "the panel uses a custom certificate, which cannot be "
                "renewed automatically; upload a new certificate")
        certbot = certbot_bin()
        if not certbot:
            raise HelperError("certbot is not installed", code=503)
        domain = data.get("domain") or domain_hint \
            or status(domain_hint)["domain"]
        argv = [certbot, "renew", "--non-interactive"]
        if domain and _DOMAIN_RE.match(domain):
            argv += ["--cert-name", domain]
        proc = _run(argv, timeout=300)
        if proc.returncode != 0:
            raise HelperError(
                "certbot renew failed: "
                + (proc.stderr or proc.stdout).strip()[-400:], code=400)
        le = find_letsencrypt(domain)
        _nginx_test_and_reload()
        if le:
            _verify_tls(domain, le["cert_path"])
        _refresh_ftps_pem()
        return status(domain)

    if command == "apply-settings":
        settings = _validate_settings(_current_settings(data))
        current = status(domain_hint)
        if settings["force_https"] and not current["has_443"]:
            raise HelperError(
                "force HTTPS needs an HTTPS certificate first "
                "(apply Let's Encrypt or upload a custom certificate)")
        text = vhost_path().read_text(encoding="utf-8")
        new_text = patch_vhost(
            text, force_https=settings["force_https"],
            hsts=settings["hsts"])
        cert_path = detect_vhost_state(new_text)["cert_path"]
        apply_vhost(new_text, current["domain"], cert_path)
        mechanism = set_auto_renew(settings["auto_renew"])
        write_markers(settings=settings)
        result = status(domain_hint)
        result["auto_renew_mechanism"] = mechanism
        return result

    if command == "reapply":
        """Installer repair hook: Step 8 rewrote the vhost (plain
        HTTP) and Step 10 ran certbot or was skipped. Re-apply the
        recorded source/settings so a custom cert or the force/HSTS
        choices survive repair. Warn-only at the installer level."""
        settings = _validate_settings(_current_settings({}))
        source = read_source()
        text = vhost_path().read_text(encoding="utf-8")
        state = detect_vhost_state(text)
        domain = domain_hint or state["domain"]
        if source == "custom" and custom_cert_file().is_file() \
                and custom_key_file().is_file():
            new_text = patch_vhost(
                text, str(custom_cert_file()), str(custom_key_file()),
                force_https=settings["force_https"],
                hsts=settings["hsts"])
            apply_vhost(new_text, domain, str(custom_cert_file()))
        elif source == "letsencrypt":
            le = find_letsencrypt(domain)
            if le and not state["has_443"]:
                new_text = patch_vhost(
                    text, le["cert_path"], le["key_path"],
                    force_https=settings["force_https"],
                    hsts=settings["hsts"])
                apply_vhost(new_text, domain, le["cert_path"])
            elif state["has_443"]:
                new_text = patch_vhost(
                    text, force_https=settings["force_https"],
                    hsts=settings["hsts"])
                apply_vhost(new_text, domain, state["cert_path"])
        return status(domain)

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
                          "code": exc.code}))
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
