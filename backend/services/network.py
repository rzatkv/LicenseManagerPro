"""Network administration service (admin only).

Reads interfaces / routes from iproute2 (``ip -json ...`` with a plain
``ip`` fallback) and mutates them with allowlisted ``ip`` argv only.
Same privilege reality as the firewall service: the panel runs as user
``lmp``, NOT root, so commands run via ``sudo -n`` under a
least-privilege sudoers drop-in granted by the server owner. Detection
reports ``privileged: false`` when the sudo-prefixed probe is refused
and mutations raise :class:`NetworkUnavailableError` (HTTP 503) — never
a faked success.

Safety: bringing down the interface that carries the panel's own
connection (the default-route interface) is refused unless the request
carries ``confirm=true``. Interface names, IPs/CIDR and MTU are validated
server-side before any command runs.

The command runner is injectable (``runner`` argument) so tests can feed
a fake runner instead of touching real interfaces.
"""
import ipaddress
import json
import logging
import re

from services.command_runner import (
    CommandError,
    NotPrivilegedError,
    run_command,
    which,
)

logger = logging.getLogger(__name__)

_INTERFACE_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")
_MTU_MIN = 576
_MTU_MAX = 9000


class NetworkError(Exception):
    """Base network error; ``status_code`` is the HTTP status to return."""

    status_code = 400

    def __init__(self, detail: str, status_code: int | None = None):
        super().__init__(detail)
        self.detail = detail
        if status_code is not None:
            self.status_code = status_code


class NetworkValidationError(NetworkError):
    status_code = 400


class NetworkNotFoundError(NetworkError):
    status_code = 404


class NetworkUnavailableError(NetworkError):
    """``ip`` missing or not privileged — HTTP 503, never fake success."""
    status_code = 503


# --------------------------------------------------------------------------
# Validation helpers (pure, unit-tested)
# --------------------------------------------------------------------------

def validate_interface_name(name: str | None) -> str:
    """Interface names: letters, digits, ``_`` ``.`` ``-`` only."""
    if not name or not _INTERFACE_RE.match(str(name)):
        raise NetworkValidationError(
            f"invalid interface name: {name!r}"
        )
    return str(name)


def validate_ip(address: str | None) -> str:
    """Validate a plain IP address (no prefix)."""
    if not address:
        raise NetworkValidationError("address is required")
    try:
        return str(ipaddress.ip_address(str(address).strip()))
    except ValueError:
        raise NetworkValidationError(
            f"invalid IP address: {address!r}"
        ) from None


def validate_prefix(prefix) -> int:
    """Validate a CIDR prefix length (0-32 for v4, 0-128 for v6)."""
    try:
        value = int(prefix)
    except (TypeError, ValueError):
        raise NetworkValidationError(
            f"invalid prefix: {prefix!r} (expected an integer)"
        ) from None
    if not 0 <= value <= 128:
        raise NetworkValidationError(
            f"invalid prefix: {value} (expected 0-128)"
        )
    return value


def validate_address_prefix(address: str, prefix) -> tuple[str, int]:
    """Validate an address + prefix pair as a usable interface address."""
    addr = validate_ip(address)
    pfx = validate_prefix(prefix)
    max_prefix = 32 if "." in addr else 128
    if pfx > max_prefix:
        raise NetworkValidationError(
            f"invalid prefix: {pfx} for {'IPv4' if max_prefix == 32 else 'IPv6'} "
            f"(max {max_prefix})"
        )
    return addr, pfx


def validate_mtu(mtu) -> int:
    try:
        value = int(mtu)
    except (TypeError, ValueError):
        raise NetworkValidationError(
            f"invalid MTU: {mtu!r} (expected an integer)"
        ) from None
    if not _MTU_MIN <= value <= _MTU_MAX:
        raise NetworkValidationError(
            f"invalid MTU: {value} (expected {_MTU_MIN}-{_MTU_MAX})"
        )
    return value


def validate_destination(destination: str | None) -> str:
    """Validate a route destination: 'default' or an IP/CIDR."""
    if destination is None or str(destination).strip() == "":
        raise NetworkValidationError("destination is required")
    destination = str(destination).strip()
    if destination.lower() == "default":
        return "default"
    try:
        return str(ipaddress.ip_network(destination, strict=False))
    except ValueError:
        raise NetworkValidationError(
            f"invalid destination: {destination!r} (expected 'default' or a CIDR)"
        ) from None


# --------------------------------------------------------------------------
# Service
# --------------------------------------------------------------------------

class NetworkService:
    """Network operations via iproute2."""

    def __init__(self, runner=None, which_fn=None):
        self._run = runner or run_command
        self._which = which_fn or which

    # -- privilege / availability ------------------------------------------

    def _require_ip(self) -> None:
        if self._which("ip") is None:
            raise NetworkUnavailableError(
                "the 'ip' command (iproute2) is not installed on this host"
            )

    def is_privileged(self) -> bool:
        """True when a read-only ``ip`` call succeeds via ``sudo -n``.

        A sudo refusal means the panel cannot manage the network (the
        sudoers drop-in is missing or does not cover this command); a
        missing binary or any other failure is also reported as not
        privileged here, with the detail carried in the raised error
        instead.
        """
        self._require_ip()
        try:
            self._run(["ip", "-json", "address", "show"], sudo=True)
            return True
        except NotPrivilegedError:
            return False
        except CommandError as exc:
            logger.debug("network privilege probe failed: %s", exc)
            return False

    def _require_privileged(self) -> None:
        self._require_ip()
        if not self.is_privileged():
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission "
                "denied): the panel runs as an unprivileged user. Grant "
                "the privilege on the host to manage interfaces/routes."
            )

    # -- reads -----------------------------------------------------------------

    def _default_route(self) -> dict | None:
        """The default route (gateway + interface), or None."""
        try:
            proc = self._run(["ip", "-json", "route", "show", "default"], sudo=True)
            data = json.loads(proc.stdout or "[]")
            if data:
                return {
                    "gateway": data[0].get("gateway"),
                    "interface": data[0].get("dev"),
                    "metric": data[0].get("metric"),
                }
        except (CommandError, ValueError):
            pass
        # Plain-text fallback: `default via 1.2.3.4 dev eth0 proto ...`
        try:
            out = self._run(["ip", "route", "show", "default"], sudo=True).stdout
            m = re.search(
                r"default\s+via\s+(\S+)\s+dev\s+(\S+)", out or "")
            if m:
                metric_m = re.search(r"metric\s+(\d+)", out)
                return {
                    "gateway": m.group(1),
                    "interface": m.group(2),
                    "metric": int(metric_m.group(1)) if metric_m else None,
                }
        except CommandError:
            pass
        return None

    def list_interfaces(self) -> dict:
        self._require_ip()
        try:
            proc = self._run(["ip", "-json", "address", "show"], sudo=True)
            raw = json.loads(proc.stdout or "[]")
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except (CommandError, ValueError):
            # Plain-text fallback already returns final shapes.
            return {"interfaces": self._parse_ip_addr_plain()}
        default = self._default_route()
        default_iface = (default or {}).get("interface")
        default_gw = (default or {}).get("gateway")
        interfaces = [
            self._interface_from_json(item, default_iface, default_gw)
            for item in raw
            if isinstance(item, dict)
        ]
        return {"interfaces": interfaces}

    @staticmethod
    def _interface_from_json(item: dict, default_iface, default_gw) -> dict:
        ipv4, ipv6 = [], []
        for addr in item.get("addr_info", []):
            entry = {"address": addr.get("local"),
                     "prefix": addr.get("prefixlen")}
            if addr.get("family") == "inet":
                ipv4.append(entry)
            elif addr.get("family") == "inet6":
                ipv6.append(entry)
        name = item.get("ifname", "")
        return {
            "name": name,
            "mac": item.get("address"),
            "state": "up" if item.get("operstate") == "UP" else "down",
            "mtu": item.get("mtu"),
            "ipv4": ipv4,
            "ipv6": ipv6,
            "gateway": default_gw if name == default_iface else None,
        }

    def _parse_ip_addr_plain(self) -> list[dict]:
        """Fallback parser for plain `ip addr` output (no -json)."""
        try:
            out = self._run(["ip", "address", "show"], sudo=True).stdout
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not list interfaces: {exc}") from exc
        default = self._default_route()
        default_iface = (default or {}).get("interface")
        default_gw = (default or {}).get("gateway")
        interfaces: list[dict] = []
        current: dict | None = None
        for line in (out or "").splitlines():
            m = re.match(r"^\d+:\s+(\S+):\s+<([^>]*)>.*mtu\s+(\d+).*state\s+(\S+)",
                         line)
            if m:
                name = m.group(1).rstrip(":")
                flags = m.group(2)
                current = {
                    "name": name,
                    "mac": None,
                    "state": "up" if "UP" in flags.split(",") else "down",
                    "mtu": int(m.group(3)),
                    "ipv4": [],
                    "ipv6": [],
                    "gateway": default_gw if name == default_iface else None,
                }
                interfaces.append(current)
                continue
            if current is None:
                continue
            m = re.match(r"\s+link/\S+\s+([0-9a-f:]{17})", line)
            if m:
                current["mac"] = m.group(1)
                continue
            m = re.match(r"\s+inet\s+(\S+)/(\d+)", line)
            if m:
                current["ipv4"].append(
                    {"address": m.group(1), "prefix": int(m.group(2))})
                continue
            m = re.match(r"\s+inet6\s+(\S+)/(\d+)", line)
            if m:
                current["ipv6"].append(
                    {"address": m.group(1), "prefix": int(m.group(2))})
        return interfaces

    def list_routes(self) -> dict:
        self._require_ip()
        try:
            proc = self._run(["ip", "-json", "route", "show"], sudo=True)
            raw = json.loads(proc.stdout or "[]")
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except (CommandError, ValueError):
            raw = self._parse_ip_route_plain()
            return {"routes": raw}
        routes = []
        for item in raw:
            routes.append({
                "destination": item.get("dst") or "default",
                "gateway": item.get("gateway"),
                "interface": item.get("dev"),
                "metric": item.get("metric"),
            })
        return {"routes": routes}

    def _parse_ip_route_plain(self) -> list[dict]:
        try:
            out = self._run(["ip", "route", "show"], sudo=True).stdout
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not list routes: {exc}") from exc
        routes = []
        for line in (out or "").splitlines():
            parts = line.split()
            if not parts:
                continue
            dest = parts[0]
            gateway = interface = None
            metric = None
            i = 1
            while i < len(parts):
                if parts[i] == "via" and i + 1 < len(parts):
                    gateway = parts[i + 1]
                    i += 2
                elif parts[i] == "dev" and i + 1 < len(parts):
                    interface = parts[i + 1]
                    i += 2
                elif parts[i] == "metric" and i + 1 < len(parts):
                    try:
                        metric = int(parts[i + 1])
                    except ValueError:
                        metric = None
                    i += 2
                else:
                    i += 1
            routes.append({
                "destination": dest,
                "gateway": gateway,
                "interface": interface,
                "metric": metric,
            })
        return routes

    # -- mutations ---------------------------------------------------------------

    def _interface_exists(self, name: str) -> bool:
        interfaces = self.list_interfaces()["interfaces"]
        return any(i["name"] == name for i in interfaces)

    def add_address(self, name: str, address: str, prefix) -> dict:
        name = validate_interface_name(name)
        addr, pfx = validate_address_prefix(address, prefix)
        self._require_privileged()
        if not self._interface_exists(name):
            raise NetworkNotFoundError(f"no interface named {name!r}")
        try:
            self._run(["ip", "addr", "add", f"{addr}/{pfx}", "dev", name], sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(f"could not add address: {exc}") from exc
        return {"address": addr, "prefix": pfx}

    def delete_address(self, name: str, address: str, prefix) -> None:
        name = validate_interface_name(name)
        addr, pfx = validate_address_prefix(address, prefix)
        self._require_privileged()
        if not self._interface_exists(name):
            raise NetworkNotFoundError(f"no interface named {name!r}")
        try:
            self._run(["ip", "addr", "del", f"{addr}/{pfx}", "dev", name], sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not delete address: {exc}") from exc

    def set_interface_state(self, name: str, up: bool,
                            confirm: bool = False) -> dict:
        """Bring an interface up/down.

        Taking down the default-route interface (the panel's own
        connection) needs ``confirm=true`` — otherwise 400.
        """
        name = validate_interface_name(name)
        self._require_privileged()
        if not self._interface_exists(name):
            raise NetworkNotFoundError(f"no interface named {name!r}")
        if not up:
            default = self._default_route()
            if default and default.get("interface") == name and not confirm:
                raise NetworkValidationError(
                    f"refused: {name} carries the default route (the "
                    "panel's own connection). Pass confirm=true to bring "
                    "it down anyway."
                )
        try:
            self._run(["ip", "link", "set", "dev", name,
                       "up" if up else "down"], sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not bring interface {'up' if up else 'down'}: {exc}"
            ) from exc
        return {"name": name, "state": "up" if up else "down"}

    def set_mtu(self, name: str, mtu) -> dict:
        name = validate_interface_name(name)
        value = validate_mtu(mtu)
        self._require_privileged()
        if not self._interface_exists(name):
            raise NetworkNotFoundError(f"no interface named {name!r}")
        try:
            self._run(["ip", "link", "set", "dev", name, "mtu", str(value)], sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(f"could not set MTU: {exc}") from exc
        return {"name": name, "mtu": value}

    def add_route(self, destination: str, gateway: str | None,
                  interface: str | None, metric=None) -> dict:
        dest = validate_destination(destination)
        gw = validate_ip(gateway) if gateway else None
        iface = validate_interface_name(interface) if interface else None
        metric_value = None
        if metric is not None:
            try:
                metric_value = int(metric)
            except (TypeError, ValueError):
                raise NetworkValidationError(
                    f"invalid metric: {metric!r} (expected an integer)"
                ) from None
            if metric_value < 0:
                raise NetworkValidationError("metric must be >= 0")
        self._require_privileged()
        argv = ["ip", "route", "add", dest]
        if gw:
            argv += ["via", gw]
        if iface:
            argv += ["dev", iface]
        if metric_value is not None:
            argv += ["metric", str(metric_value)]
        try:
            self._run(argv, sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(f"could not add route: {exc}") from exc
        return {"destination": dest, "gateway": gw,
                "interface": iface, "metric": metric_value}

    def delete_route(self, destination: str, gateway: str | None,
                     interface: str | None) -> None:
        dest = validate_destination(destination)
        gw = validate_ip(gateway) if gateway else None
        iface = validate_interface_name(interface) if interface else None
        self._require_privileged()
        argv = ["ip", "route", "del", dest]
        if gw:
            argv += ["via", gw]
        if iface:
            argv += ["dev", iface]
        try:
            self._run(argv, sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not delete route: {exc}") from exc

    def set_gateway(self, gateway: str, interface: str | None) -> dict:
        """Replace the default route's gateway (optionally via an interface)."""
        gw = validate_ip(gateway)
        iface = validate_interface_name(interface) if interface else None
        self._require_privileged()
        argv = ["ip", "route", "replace", "default", "via", gw]
        if iface:
            argv += ["dev", iface]
        try:
            self._run(argv, sudo=True)
        except NotPrivilegedError:
            raise NetworkUnavailableError(
                "network commands are refused on this host (permission denied)."
            ) from None
        except CommandError as exc:
            raise NetworkUnavailableError(
                f"could not set default gateway: {exc}") from exc
        return {"gateway": gw, "interface": iface}
