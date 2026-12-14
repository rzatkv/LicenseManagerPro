"""Firewall administration service (admin only).

One abstraction over ufw / firewalld / nftables / iptables. Detection runs
at request time (binary presence via shutil.which + a cheap read), and
every response names the active backend.

Privilege reality: the panel runs as user ``lmp``, NOT root, so on a real
host the firewall commands run via ``sudo -n`` under a least-privilege
sudoers drop-in granted by the server owner (the panel never installs
it and never handles a password). Detection reports ``privileged: false``
when the sudo-prefixed probe is refused and every mutating method raises
:class:`FirewallUnavailableError` (HTTP 503) — never a faked success.

Safety (SSH lockout guard): a change is refused (400) when it would leave
no inbound SSH allow rule covering the admin's current IP (or
0.0.0.0/0): disabling the firewall, setting the incoming default to deny,
deleting the last covering SSH allow rule, or adding a deny/reject rule
that would block SSH for the admin. Rules are evaluated against the live
backend state before the change is applied.

The command runner is injectable (``runner`` argument) so tests can feed
a fake runner instead of touching a real firewall.
"""
import ipaddress
import logging
import platform
import re
import shlex
import shutil

from services.command_runner import (
    CommandError,
    CommandNotFoundError,
    NotPrivilegedError,
    run_command,
    which,
)

logger = logging.getLogger(__name__)

BACKENDS = ("ufw", "firewalld", "nftables", "iptables")
BACKEND_LABELS = {
    "ufw": "UFW (Uncomplicated Firewall)",
    "firewalld": "firewalld",
    "nftables": "nftables",
    "iptables": "iptables",
    "none": "No firewall backend detected",
}

ACTIONS = ("allow", "deny", "reject")
DIRECTIONS = ("in", "out")
PROTOCOLS = ("tcp", "udp", "any")
POLICIES = ("allow", "deny")

# Common service presets offered by GET /presets.
PRESETS = [
    {"id": "ssh", "name": "SSH", "port": "22", "protocol": "tcp"},
    {"id": "http", "name": "HTTP", "port": "80", "protocol": "tcp"},
    {"id": "https", "name": "HTTPS", "port": "443", "protocol": "tcp"},
    {"id": "mysql", "name": "MySQL", "port": "3306", "protocol": "tcp"},
    {"id": "smtp", "name": "SMTP", "port": "25", "protocol": "tcp"},
    {"id": "dns", "name": "DNS", "port": "53", "protocol": "udp"},
    {"id": "panel", "name": "Panel (8000)", "port": "8000", "protocol": "tcp"},
]

_SSH_PORT = 22
_PORT_RE = re.compile(r"^(\d{1,5})(?:-(\d{1,5}))?$")
_UFW_NUMBERED_RE = re.compile(
    r"^\[\s*(\d+)\]\s+(\S+)(?:\s+\(v6\))?\s+(ALLOW|DENY|REJECT)\s+(IN|OUT)\s+(.+)$"
)
_UFW_PORT_RE = re.compile(r"^(\d+(?::\d+)?)/(tcp|udp)$")


class FirewallError(Exception):
    """Base firewall error; ``status_code`` is the HTTP status to return."""

    status_code = 400

    def __init__(self, detail: str, status_code: int | None = None):
        super().__init__(detail)
        self.detail = detail
        if status_code is not None:
            self.status_code = status_code


class FirewallValidationError(FirewallError):
    status_code = 400


class FirewallNotFoundError(FirewallError):
    status_code = 404


class FirewallUnavailableError(FirewallError):
    """Backend missing or not privileged — HTTP 503, never fake success."""
    status_code = 503


# --------------------------------------------------------------------------
# Validation helpers (pure, unit-tested)
# --------------------------------------------------------------------------

def validate_port(port: str | None) -> str | None:
    """Validate a port spec: "22" or "8000-8100". Returns it normalised."""
    if port is None or port == "":
        return None
    port = str(port).strip()
    m = _PORT_RE.match(port)
    if not m:
        raise FirewallValidationError(
            f"invalid port: {port!r} (expected e.g. '22' or '8000-8100')"
        )
    start, end = int(m.group(1)), int(m.group(2) or m.group(1))
    if not (1 <= start <= 65535 and 1 <= end <= 65535):
        raise FirewallValidationError(
            f"invalid port: {port!r} (ports must be 1-65535)"
        )
    if start > end:
        raise FirewallValidationError(
            f"invalid port range: {port!r} (start must be <= end)"
        )
    return f"{start}" if start == end else f"{start}-{end}"


def validate_source(source: str | None) -> str | None:
    """Validate a source address/CIDR. Returns it normalised, or None."""
    if source is None or source == "":
        return None
    source = str(source).strip()
    try:
        network = ipaddress.ip_network(source, strict=False)
    except ValueError:
        raise FirewallValidationError(
            f"invalid source: {source!r} (expected an IP or CIDR)"
        ) from None
    return str(network)


def validate_rule_input(data: dict) -> dict:
    """Validate a rule payload; returns the normalised fields."""
    action = str(data.get("action", "")).lower()
    direction = str(data.get("direction", "")).lower()
    protocol = str(data.get("protocol", "")).lower()
    if action not in ACTIONS:
        raise FirewallValidationError(
            f"invalid action: {action!r} (expected one of {', '.join(ACTIONS)})"
        )
    if direction not in DIRECTIONS:
        raise FirewallValidationError(
            f"invalid direction: {direction!r} (expected one of {', '.join(DIRECTIONS)})"
        )
    if protocol not in PROTOCOLS:
        raise FirewallValidationError(
            f"invalid protocol: {protocol!r} (expected one of {', '.join(PROTOCOLS)})"
        )
    port = validate_port(data.get("port"))
    source = validate_source(data.get("source"))
    if port is None and source is None:
        raise FirewallValidationError(
            "a rule needs a port or a source (or both)"
        )
    return {
        "action": action,
        "direction": direction,
        "protocol": protocol,
        "port": port,
        "source": source,
        "comment": (str(data.get("comment") or "")[:200]),
    }


def _port_covers(port: str | None, wanted: int) -> bool:
    """True when a rule port spec covers ``wanted`` (None = any port)."""
    if port is None:
        return True
    if "-" in port:
        start, end = port.split("-", 1)
        return int(start) <= wanted <= int(end)
    return int(port) == wanted


def _source_covers(source: str | None, client_ip: str | None) -> bool:
    """True when a rule source covers the admin's IP (None = anywhere)."""
    if source is None:
        return True
    try:
        network = ipaddress.ip_network(source, strict=False)
    except ValueError:
        return False
    if client_ip is None:
        return False
    try:
        addr = ipaddress.ip_address(client_ip)
    except ValueError:
        # Non-IP client identifiers (e.g. the test client hostname) are
        # only covered by an anywhere rule.
        return network.prefixlen == 0
    return addr in network


def ssh_allow_covers(rules: list[dict], client_ip: str | None) -> bool:
    """True when some rule lets the admin reach SSH (port 22, inbound)."""
    for rule in rules:
        if (
            rule.get("action") == "allow"
            and rule.get("direction") == "in"
            and rule.get("protocol") in ("tcp", "any")
            and _port_covers(rule.get("port"), _SSH_PORT)
            and _source_covers(rule.get("source"), client_ip)
        ):
            return True
    return False


def _ssh_blocked_by(rule: dict, client_ip: str | None) -> bool:
    """True when ``rule`` (deny/reject, inbound) would block the admin's SSH."""
    return (
        rule.get("action") in ("deny", "reject")
        and rule.get("direction") == "in"
        and rule.get("protocol") in ("tcp", "any")
        and _port_covers(rule.get("port"), _SSH_PORT)
        and _source_covers(rule.get("source"), client_ip)
    )


# --------------------------------------------------------------------------
# Service
# --------------------------------------------------------------------------

class FirewallService:
    """Firewall operations against the detected backend."""

    def __init__(self, runner=None, which_fn=None):
        self._run = runner or run_command
        self._which = which_fn or which

    # -- detection ------------------------------------------------------

    def _os_name(self) -> str:
        try:
            with open("/etc/os-release", encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("PRETTY_NAME="):
                        return line.split("=", 1)[1].strip().strip('"')
        except OSError:
            pass
        return f"{platform.system()} {platform.release()}".strip()

    def _available_backends(self) -> list[str]:
        found = []
        for backend, binary in (
            ("ufw", "ufw"),
            ("firewalld", "firewall-cmd"),
            ("nftables", "nft"),
            ("iptables", "iptables"),
        ):
            if self._which(binary) is not None:
                found.append(backend)
        return found

    def _probe(self, backend: str) -> tuple[bool | None, bool, str]:
        """Probe one backend.

        Returns (enabled, privileged, detail). ``enabled`` is None when
        the probe could not determine it (e.g. not privileged).
        """
        try:
            if backend == "ufw":
                out = self._run(["ufw", "status"], sudo=True).stdout
                enabled = "Status: active" in out
                return enabled, True, out.strip().splitlines()[0] if out else ""
            if backend == "firewalld":
                out = self._run(["firewall-cmd", "--state"], sudo=True).stdout.strip()
                return out == "running", True, out
            if backend == "nftables":
                proc = self._run(["nft", "-j", "list", "ruleset"], sudo=True)
                enabled = '"table"' in proc.stdout
                return enabled, True, ""
            if backend == "iptables":
                proc = self._run(["iptables", "-S"], sudo=True)
                enabled = bool(proc.stdout.strip())
                return enabled, True, ""
        except NotPrivilegedError:
            return None, False, "permission denied"
        except (CommandError, CommandNotFoundError) as exc:
            # Security audit B-F6: a probe that FAILS (missing binary,
            # nonzero exit, …) proves nothing about privilege — it used
            # to report privileged=True, so the panel went on to run
            # privileged commands. Only a successful run proves it.
            logger.debug("firewall probe %s failed: %s", backend, exc)
            return None, False, str(exc)
        return None, False, "unknown backend"

    def detect(self) -> dict:
        """Detect the active backend and report status + privilege."""
        available = self._available_backends()
        os_name = self._os_name()
        if not available:
            return {
                "backend": "none",
                "backend_label": BACKEND_LABELS["none"],
                "os_name": os_name,
                "enabled": False,
                "default_incoming": None,
                "default_outgoing": None,
                "available_backends": [],
                "privileged": False,
                "message": (
                    "No firewall backend detected on this host "
                    "(looked for ufw, firewalld, nftables, iptables)."
                ),
            }
        active = None
        enabled: bool | None = None
        privileged = True
        for backend in available:
            en, priv, _detail = self._probe(backend)
            if en:
                active, enabled, privileged = backend, True, priv
                break
            if active is None:
                active, enabled, privileged = backend, False, priv
        # If the first backend's probe was a permission refusal, the
        # others are almost certainly refused too; report honestly.
        incoming, outgoing = self._defaults(active) if active else (None, None)
        if not privileged:
            message = (
                f"Backend {active} detected but the panel runs as an "
                "unprivileged user: firewall commands are refused "
                "(permission denied). Grant the privilege on the host "
                "(e.g. a sudoers drop-in for the panel user) to manage "
                "the firewall from here."
            )
        elif enabled:
            message = f"{BACKEND_LABELS[active]} is active."
        else:
            message = f"{BACKEND_LABELS[active]} is installed but not enabled."
        return {
            "backend": active,
            "backend_label": BACKEND_LABELS[active],
            "os_name": os_name,
            "enabled": bool(enabled),
            "default_incoming": incoming,
            "default_outgoing": outgoing,
            "available_backends": available,
            "privileged": privileged,
            "message": message,
        }

    def _require_backend(self) -> tuple[str, bool]:
        """Return (active backend, privileged); raise 503 when unusable."""
        status = self.detect()
        if status["backend"] == "none":
            raise FirewallUnavailableError(status["message"])
        if not status["privileged"]:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission "
                "denied): the panel runs as an unprivileged user. Grant "
                "the privilege on the host to manage the firewall."
            )
        return status["backend"], status["privileged"]

    def _defaults(self, backend: str) -> tuple[str | None, str | None]:
        """Read (default_incoming, default_outgoing) for a backend."""
        try:
            if backend == "ufw":
                out = self._run(["ufw", "status", "verbose"], sudo=True).stdout
                incoming = outgoing = None
                for line in out.splitlines():
                    if line.startswith("Default:"):
                        # Default: deny (incoming), allow (outgoing), ...
                        parts = line.split(":", 1)[1].split(",")
                        for part in parts:
                            part = part.strip()
                            if part.endswith("(incoming)"):
                                incoming = part.split()[0]
                            elif part.endswith("(outgoing)"):
                                outgoing = part.split()[0]
                        break
                return incoming, outgoing
            if backend == "firewalld":
                out = self._run(
                    ["firewall-cmd", "--permanent", "--zone=public", "--get-target"],
                    sudo=True).stdout.strip().lower()
                target = {"drop": "deny", "reject": "deny",
                          "accept": "allow", "default": "allow"}.get(out)
                return target, "allow"
            if backend == "iptables":
                out = self._run(["iptables", "-S"], sudo=True).stdout
                incoming = outgoing = None
                for line in out.splitlines():
                    if line.startswith("-P INPUT"):
                        incoming = {"DROP": "deny", "ACCEPT": "allow",
                                    "REJECT": "deny"}.get(line.split()[2])
                    elif line.startswith("-P OUTPUT"):
                        outgoing = {"DROP": "deny", "ACCEPT": "allow",
                                    "REJECT": "deny"}.get(line.split()[2])
                return incoming, outgoing
            if backend == "nftables":
                return self._nft_defaults()
        except (CommandError, NotPrivilegedError) as exc:
            logger.debug("firewall defaults read failed: %s", exc)
        return None, None

    def _nft_defaults(self) -> tuple[str | None, str | None]:
        import json as _json

        try:
            proc = self._run(["nft", "-j", "list", "ruleset"], sudo=True)
            data = _json.loads(proc.stdout or "{}")
        except (CommandError, ValueError):
            return None, None
        incoming = outgoing = None
        for entry in data.get("nftables", []):
            chain = entry.get("chain")
            if not chain or chain.get("table") != "filter":
                continue
            policy = chain.get("policy")
            mapped = {"drop": "deny", "accept": "allow"}.get(str(policy or "").lower())
            if chain.get("name") == "input":
                incoming = mapped
            elif chain.get("name") == "output":
                outgoing = mapped
        return incoming, outgoing

    # -- status / presets ------------------------------------------------

    def get_status(self) -> dict:
        return self.detect()

    def list_presets(self) -> dict:
        return {"presets": [dict(p) for p in PRESETS]}

    # -- rules ------------------------------------------------------------

    def list_rules(self) -> dict:
        backend, _ = self._require_backend()
        try:
            if backend == "ufw":
                return {"rules": self._ufw_list()}
            if backend == "iptables":
                return {"rules": self._iptables_list()}
            if backend == "nftables":
                return {"rules": self._nft_list()}
            if backend == "firewalld":
                return {"rules": self._firewalld_list()}
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(f"could not list firewall rules: {exc}") from exc
        return {"rules": []}

    def add_rule(self, data: dict, client_ip: str | None) -> dict:
        fields = validate_rule_input(data)
        backend, _ = self._require_backend()
        if _ssh_blocked_by(fields, client_ip):
            raise FirewallValidationError(
                "refused: this deny/reject rule would block SSH access "
                "for your current IP"
            )
        try:
            if backend == "ufw":
                return self._ufw_add(fields)
            if backend == "iptables":
                return self._iptables_add(fields)
            if backend == "nftables":
                return self._nft_add(fields)
            if backend == "firewalld":
                return self._firewalld_add(fields)
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(f"could not add firewall rule: {exc}") from exc
        raise FirewallUnavailableError(f"backend {backend} cannot add rules")

    def update_rule(self, rule_id: str, data: dict, client_ip: str | None) -> dict:
        """Update = delete the old rule, then add the new one.

        The SSH guard runs on the rule set *without* the old rule, so an
        SSH allow rule can be narrowed but never removed outright.
        """
        fields = validate_rule_input(data)
        backend, _ = self._require_backend()
        rules = self.list_rules()["rules"]
        old = next((r for r in rules if str(r["id"]) == str(rule_id)), None)
        if old is None:
            raise FirewallNotFoundError(f"no firewall rule with id {rule_id!r}")
        remaining = [r for r in rules if str(r["id"]) != str(rule_id)]
        if _ssh_blocked_by(fields, client_ip):
            raise FirewallValidationError(
                "refused: this deny/reject rule would block SSH access "
                "for your current IP"
            )
        if old.get("action") == "allow" and _port_covers(old.get("port"), _SSH_PORT):
            if not ssh_allow_covers(remaining + [fields], client_ip):
                raise FirewallValidationError(
                    "refused: updating this rule would leave no SSH allow "
                    "rule for your current IP"
                )
        self.delete_rule(rule_id, client_ip, _skip_ssh_check=True)
        try:
            if backend == "ufw":
                return self._ufw_add(fields)
            if backend == "iptables":
                return self._iptables_add(fields)
            if backend == "nftables":
                return self._nft_add(fields)
            if backend == "firewalld":
                return self._firewalld_add(fields)
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(f"could not update firewall rule: {exc}") from exc
        raise FirewallUnavailableError(f"backend {backend} cannot add rules")

    def delete_rule(self, rule_id: str, client_ip: str | None,
                    _skip_ssh_check: bool = False) -> None:
        backend, _ = self._require_backend()
        rules = self.list_rules()["rules"]
        target = next((r for r in rules if str(r["id"]) == str(rule_id)), None)
        if target is None:
            raise FirewallNotFoundError(f"no firewall rule with id {rule_id!r}")
        if not _skip_ssh_check and target.get("action") == "allow":
            remaining = [r for r in rules if str(r["id"]) != str(rule_id)]
            if _port_covers(target.get("port"), _SSH_PORT) and not ssh_allow_covers(
                remaining, client_ip
            ):
                raise FirewallValidationError(
                    "refused: deleting this rule would leave no SSH allow "
                    "rule for your current IP"
                )
        try:
            if backend == "ufw":
                self._run(["ufw", "--force", "delete", str(rule_id)], sudo=True)
            elif backend == "iptables":
                chain, _, num = str(rule_id).partition(":")
                self._run(["iptables", "-D", chain, num], sudo=True)
            elif backend == "nftables":
                chain, _, handle = str(rule_id).partition(":")
                self._run(["nft", "delete", "rule", "ip", "filter", chain,
                           "handle", handle], sudo=True)
            elif backend == "firewalld":
                self._firewalld_delete(target)
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(f"could not delete firewall rule: {exc}") from exc

    # -- enable / defaults --------------------------------------------------

    def set_enabled(self, enabled: bool, client_ip: str | None) -> dict:
        backend, _ = self._require_backend()
        if not enabled:
            if backend in ("iptables", "nftables"):
                raise FirewallValidationError(
                    f"backend {backend} has no enable/disable switch; "
                    "use default policies instead"
                )
            rules = self.list_rules()["rules"]
            if not ssh_allow_covers(rules, client_ip):
                raise FirewallValidationError(
                    "refused: disabling the firewall with no SSH allow "
                    "rule for your current IP"
                )
        try:
            if backend == "ufw":
                self._run(["ufw", "--force", "enable" if enabled else "disable"], sudo=True)
            elif backend == "firewalld":
                self._run(["systemctl", "start" if enabled else "stop", "firewalld"], sudo=True)
            else:
                raise FirewallValidationError(
                    f"backend {backend} has no enable/disable switch"
                )
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(
                f"could not {'enable' if enabled else 'disable'} firewall: {exc}"
            ) from exc
        return {"enabled": enabled}

    def set_defaults(self, incoming: str, outgoing: str,
                     client_ip: str | None) -> dict:
        incoming = str(incoming or "").lower()
        outgoing = str(outgoing or "").lower()
        if incoming not in POLICIES or outgoing not in POLICIES:
            raise FirewallValidationError(
                "incoming/outgoing must each be 'allow' or 'deny'"
            )
        backend, _ = self._require_backend()
        if incoming == "deny":
            rules = self.list_rules()["rules"]
            if not ssh_allow_covers(rules, client_ip):
                raise FirewallValidationError(
                    "refused: setting the incoming default to deny with "
                    "no SSH allow rule for your current IP"
                )
        try:
            if backend == "ufw":
                self._run(["ufw", "default", incoming, "incoming"], sudo=True)
                self._run(["ufw", "default", outgoing, "outgoing"], sudo=True)
            elif backend == "iptables":
                self._run(["iptables", "-P", "INPUT",
                           "DROP" if incoming == "deny" else "ACCEPT"], sudo=True)
                self._run(["iptables", "-P", "OUTPUT",
                           "DROP" if outgoing == "deny" else "ACCEPT"], sudo=True)
            elif backend == "firewalld":
                target = "DROP" if incoming == "deny" else "ACCEPT"
                self._run(["firewall-cmd", "--permanent", "--zone=public",
                           f"--set-target={target}"], sudo=True)
                self._run(["firewall-cmd", "--reload"], sudo=True)
            elif backend == "nftables":
                raise FirewallValidationError(
                    "nftables default policies are set on the chain and "
                    "cannot be changed safely from here"
                )
        except NotPrivilegedError:
            raise FirewallUnavailableError(
                "Firewall commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise FirewallUnavailableError(
                f"could not set firewall defaults: {exc}"
            ) from exc
        return self.get_status()

    # -- ufw ------------------------------------------------------------------

    def _ufw_list(self) -> list[dict]:
        out = self._run(["ufw", "status", "numbered"], sudo=True).stdout
        rules = []
        for line in out.splitlines():
            m = _UFW_NUMBERED_RE.match(line.strip())
            if not m:
                continue
            number, portproto, action, direction, rest = m.groups()
            port = protocol = None
            pm = _UFW_PORT_RE.match(portproto)
            if pm:
                port = pm.group(1).replace(":", "-")
                protocol = pm.group(2)
            elif portproto.lower() == "anywhere":
                port, protocol = None, "any"
            else:
                continue
            source = rest.strip()
            # ufw appends the rule comment after " # " in numbered
            # output ("Anywhere                   # SSH access"); it was
            # written on add but never read back, so descriptions
            # looked unsaved (live report 2026-12-14).
            comment = ""
            if " #" in source:
                source, _, comment = source.partition(" #")
                source = source.strip()
                comment = comment.strip()
            if source.lower().startswith("anywhere"):
                source = None
            rules.append({
                "id": number,
                "action": action.lower(),
                "direction": direction.lower(),
                "protocol": protocol or "any",
                "port": port,
                "source": source,
                "comment": comment,
                "enabled": True,
            })
        return rules

    def _ufw_add(self, fields: dict) -> dict:
        argv = ["ufw", fields["action"]]
        if fields["direction"] == "out":
            argv.append("out")
        if fields["source"]:
            argv += ["from" if fields["direction"] == "in" else "to",
                     fields["source"]]
        if fields["port"]:
            if fields["direction"] == "in" or not fields["source"]:
                argv += ["to", "any", "port", fields["port"]]
            else:
                # Outbound to a specific destination: `ufw allow out to
                # <dest> port <port>`.
                argv += ["port", fields["port"]]
        if fields["protocol"] != "any":
            argv += ["proto", fields["protocol"]]
        if fields["comment"]:
            argv += ["comment", fields["comment"]]
        self._run(argv, sudo=True)
        rules = self._ufw_list()
        # The new rule is the one matching the fields (ufw appends).
        for rule in reversed(rules):
            if (
                rule["action"] == fields["action"]
                and rule["direction"] == fields["direction"]
                and rule["protocol"] == fields["protocol"]
                and rule["port"] == fields["port"]
                and (rule["source"] or None) == (fields["source"] or None)
            ):
                return rule
        return {
            "id": rules[-1]["id"] if rules else "?",
            "action": fields["action"],
            "direction": fields["direction"],
            "protocol": fields["protocol"],
            "port": fields["port"],
            "source": fields["source"],
            "comment": fields["comment"],
            "enabled": True,
        }

    # -- iptables ---------------------------------------------------------------

    def _iptables_list(self) -> list[dict]:
        rules = []
        for chain, direction in (("INPUT", "in"), ("OUTPUT", "out")):
            out = self._run(["iptables", "-S", chain], sudo=True).stdout
            index = 0
            for line in out.splitlines():
                line = line.strip()
                if not line.startswith("-A "):
                    continue
                index += 1
                parsed = self._parse_iptables_rule(line)
                if parsed is None:
                    continue
                parsed["id"] = f"{chain}:{index}"
                parsed["direction"] = direction
                rules.append(parsed)
        return rules

    @staticmethod
    def _parse_iptables_rule(line: str) -> dict | None:
        # shlex: --comment values are quoted and may contain spaces.
        try:
            tokens = shlex.split(line)
        except ValueError:
            tokens = line.split()
        target = protocol = source = port = None
        comment = ""
        i = 0
        while i < len(tokens):
            tok = tokens[i]
            if tok == "-j" and i + 1 < len(tokens):
                target = tokens[i + 1]
                i += 2
            elif tok == "-p" and i + 1 < len(tokens):
                protocol = tokens[i + 1]
                i += 2
            elif tok == "-s" and i + 1 < len(tokens):
                source = tokens[i + 1]
                i += 2
            elif tok == "--dport" and i + 1 < len(tokens):
                port = tokens[i + 1].replace(":", "-")
                i += 2
            elif tok == "--comment" and i + 1 < len(tokens):
                comment = tokens[i + 1]
                i += 2
            else:
                i += 1
        action = {"ACCEPT": "allow", "DROP": "deny",
                  "REJECT": "reject"}.get(str(target or "").upper())
        if action is None:
            return None
        return {
            "id": "?",
            "action": action,
            "direction": "in",
            "protocol": protocol or "any",
            "port": port,
            "source": source,
            "comment": comment,
            "enabled": True,
        }

    def _iptables_add(self, fields: dict) -> dict:
        chain = "INPUT" if fields["direction"] == "in" else "OUTPUT"
        target = {"allow": "ACCEPT", "deny": "DROP",
                  "reject": "REJECT"}[fields["action"]]
        argv = ["iptables", "-A", chain]
        if fields["source"]:
            argv += ["-s", fields["source"]]
        if fields["protocol"] != "any":
            argv += ["-p", fields["protocol"]]
        if fields["port"]:
            argv += ["--dport", fields["port"].replace("-", ":")]
        argv += ["-j", target]
        if fields["comment"]:
            argv += ["-m", "comment", "--comment", fields["comment"]]
        self._run(argv, sudo=True)
        rules = self._iptables_list()
        for rule in reversed(rules):
            if (
                rule["action"] == fields["action"]
                and rule["direction"] == fields["direction"]
                and rule["protocol"] == fields["protocol"]
                and rule["port"] == fields["port"]
            ):
                return rule
        return {"id": "?", **{k: fields[k] for k in
                              ("action", "direction", "protocol", "port",
                               "source", "comment")}, "enabled": True}

    # -- nftables -----------------------------------------------------------------

    def _nft_list(self) -> list[dict]:
        import json as _json

        proc = self._run(["nft", "-j", "list", "ruleset"], sudo=True)
        try:
            data = _json.loads(proc.stdout or "{}")
        except ValueError:
            return []
        rules = []
        for entry in data.get("nftables", []):
            rule = entry.get("rule")
            if not rule or rule.get("table") != "filter":
                continue
            chain = rule.get("chain")
            direction = {"input": "in", "output": "out"}.get(chain)
            if direction is None:
                continue
            parsed = self._parse_nft_rule(rule, direction)
            if parsed is not None:
                rules.append(parsed)
        return rules

    @staticmethod
    def _parse_nft_rule(rule: dict, direction: str) -> dict | None:
        expr = rule.get("expr", [])
        protocol = "any"
        port = source = None
        action = None
        for item in expr:
            if "match" in item:
                match = item["match"]
                left = match.get("left", {})
                if isinstance(left, dict) and left.get("payload", {}).get("field") == "dport":
                    port = str(match.get("right"))
                    proto = left.get("payload", {}).get("protocol")
                    if proto:
                        protocol = proto
                if isinstance(left, dict) and left.get("payload", {}).get("field") == "saddr":
                    right = match.get("right", {})
                    if isinstance(right, dict):
                        source = right.get("prefix", {}).get("addr")
                    else:
                        source = str(right)
            elif "accept" in item:
                action = "allow"
            elif "drop" in item:
                action = "deny"
            elif "reject" in item:
                action = "reject"
        if action is None:
            return None
        return {
            "id": f"{rule.get('chain')}:{rule.get('handle')}",
            "action": action,
            "direction": direction,
            "protocol": protocol,
            "port": port,
            "source": source,
            # nft -j puts the rule comment at the rule level.
            "comment": str(rule.get("comment") or ""),
            "enabled": True,
        }

    def _nft_add(self, fields: dict) -> dict:
        chain = "input" if fields["direction"] == "in" else "output"
        target = {"allow": "accept", "deny": "drop",
                  "reject": "reject"}[fields["action"]]
        argv = ["nft", "add", "rule", "ip", "filter", chain]
        if fields["source"]:
            argv += ["ip", "saddr", fields["source"]]
        if fields["protocol"] != "any":
            argv += [fields["protocol"]]
        if fields["port"]:
            argv += ["dport", fields["port"].replace("-", "-")]
        argv.append(target)
        if fields["comment"]:
            argv += ["comment", fields["comment"]]
        self._run(argv, sudo=True)
        rules = self._nft_list()
        for rule in reversed(rules):
            if (
                rule["action"] == fields["action"]
                and rule["direction"] == fields["direction"]
                and rule["protocol"] == fields["protocol"]
                and rule["port"] == fields["port"]
            ):
                return rule
        return {"id": "?", **{k: fields[k] for k in
                              ("action", "direction", "protocol", "port",
                               "source", "comment")}, "enabled": True}

    # -- firewalld ------------------------------------------------------------------

    def _firewalld_list(self) -> list[dict]:
        rules = []
        idx = 0
        try:
            ports = self._run(
                ["firewall-cmd", "--list-ports"], sudo=True).stdout.split()
        except CommandError:
            ports = []
        for spec in ports:
            if "/" not in spec:
                continue
            port, proto = spec.split("/", 1)
            idx += 1
            rules.append({
                "id": f"port:{spec}",
                "action": "allow",
                "direction": "in",
                "protocol": proto,
                "port": port,
                "source": None,
                "comment": "",
                "enabled": True,
            })
        try:
            rich = self._run(
                ["firewall-cmd", "--list-rich-rules"], sudo=True).stdout.splitlines()
        except CommandError:
            rich = []
        for line in rich:
            parsed = self._parse_firewalld_rich(line)
            if parsed is not None:
                idx += 1
                parsed["id"] = f"rich:{idx}"
                rules.append(parsed)
        return rules

    @staticmethod
    def _parse_firewalld_rich(line: str) -> dict | None:
        source_m = re.search(r'source address="([^"]+)"', line)
        port_m = re.search(r'port port="([^"]+)" protocol="([^"]+)"', line)
        action = None
        if " accept" in line:
            action = "allow"
        elif " reject" in line:
            action = "reject"
        elif " drop" in line:
            action = "deny"
        if action is None or port_m is None:
            return None
        return {
            "id": "?",
            "action": action,
            "direction": "in",
            "protocol": port_m.group(2),
            "port": port_m.group(1),
            "source": source_m.group(1) if source_m else None,
            "comment": "",
            "enabled": True,
        }

    def _firewalld_add(self, fields: dict) -> dict:
        if fields["direction"] != "in":
            raise FirewallValidationError(
                "firewalld rules are inbound only from this page"
            )
        if fields["comment"]:
            # Neither port rules nor rich rules can store a comment;
            # refuse loudly instead of silently dropping it.
            raise FirewallValidationError(
                "firewalld rules cannot store a description"
            )
        target = {"allow": "accept", "deny": "drop",
                  "reject": "reject"}[fields["action"]]
        if fields["source"]:
            rule = (
                f'rule family="ipv4" source address="{fields["source"]}" '
                + (
                    f'port port="{fields["port"]}" protocol="{fields["protocol"]}" '
                    if fields["port"] else ""
                )
                + target
            )
            # Value as a separate argument, not equals-attached:
            # sudo-rs only allows a wildcard as a standalone final
            # sudoers argument, so the drop-in entry is
            # "--permanent --add-rich-rule *". firewall-cmd's argparse
            # accepts the space form. Same for the other three
            # variable-value firewall-cmd calls below.
            self._run(["firewall-cmd", "--permanent",
                       "--add-rich-rule", rule], sudo=True)
            self._run(["firewall-cmd", "--reload"], sudo=True)
            return {"id": f"rich:{fields['port']}", **fields, "enabled": True}
        if not fields["port"]:
            raise FirewallValidationError(
                "firewalld port rules need a port (or a source for a rich rule)"
            )
        self._run(["firewall-cmd", "--permanent",
                   "--add-port", f"{fields['port']}/{fields['protocol']}"],
                  sudo=True)
        self._run(["firewall-cmd", "--reload"], sudo=True)
        return {"id": f"port:{fields['port']}/{fields['protocol']}",
                **fields, "enabled": True}

    def _firewalld_delete(self, target: dict) -> None:
        rule_id = str(target["id"])
        if rule_id.startswith("port:"):
            spec = rule_id.split(":", 1)[1]
            self._run(["firewall-cmd", "--permanent",
                       "--remove-port", spec], sudo=True)
            self._run(["firewall-cmd", "--reload"], sudo=True)
            return
        # Rich rule: rebuild its text from the parsed fields and remove it.
        action = {"allow": "accept", "deny": "drop",
                  "reject": "reject"}[target["action"]]
        rule = f'rule family="ipv4" '
        if target.get("source"):
            rule += f'source address="{target["source"]}" '
        if target.get("port"):
            rule += (f'port port="{target["port"]}" '
                     f'protocol="{target["protocol"]}" ')
        rule += action
        self._run(["firewall-cmd", "--permanent",
                   "--remove-rich-rule", rule], sudo=True)
        self._run(["firewall-cmd", "--reload"], sudo=True)
