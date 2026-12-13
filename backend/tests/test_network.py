"""Network backend tests: interface/route parsing, validation, the
protected-interface (default route) guard and the privilege path.

A fake runner emulates ``ip -json`` output and records mutation argv;
injected via the router's ``get_network_service`` dependency override.
"""
import json
from types import SimpleNamespace

import pytest

from main import app
from routers import network as network_router
from services.command_runner import NotPrivilegedError
from services.network import NetworkService, NetworkValidationError

ADDRESS_JSON = [
    {"ifindex": 1, "ifname": "lo", "flags": ["LOOPBACK", "UP", "LOWER_UP"],
     "mtu": 65536, "operstate": "UP", "address": "00:00:00:00:00:00",
     "addr_info": [{"family": "inet", "local": "127.0.0.1", "prefixlen": 8}]},
    {"ifindex": 2, "ifname": "eth0", "flags": ["BROADCAST", "MULTICAST",
                                              "UP", "LOWER_UP"],
     "mtu": 1500, "operstate": "UP", "address": "52:54:00:12:34:56",
     "addr_info": [{"family": "inet", "local": "192.168.0.10",
                    "prefixlen": 24},
                   {"family": "inet6", "local": "fe80::5054:ff:fe12:3456",
                    "prefixlen": 64}]},
    {"ifindex": 3, "ifname": "wlan0", "flags": ["BROADCAST", "MULTICAST"],
     "mtu": 1500, "operstate": "DOWN", "address": "52:54:00:12:34:57",
     "addr_info": []},
]

ROUTES_JSON = [
    {"dst": "default", "gateway": "192.168.0.1", "dev": "eth0",
     "protocol": "dhcp", "metric": 100, "flags": []},
    {"dst": "192.168.0.0/24", "dev": "eth0", "protocol": "kernel",
     "scope": "link", "flags": []},
    {"dst": "10.0.0.0/8", "gateway": "192.168.0.254", "dev": "eth0",
     "metric": 200},
]


class FakeIpRunner:
    """Emulates `ip -json ...` reads; records mutation argv."""

    def __init__(self):
        self.calls = []

    def __call__(self, argv, timeout=10, sudo=False):
        # Record the effective argv the real runner would execute:
        # sudo-prefixed when the service asked for a privileged run.
        self.calls.append(
            (["sudo", "-n"] + list(argv)) if sudo else list(argv))
        if argv == ["ip", "-json", "address", "show"]:
            return SimpleNamespace(stdout=json.dumps(ADDRESS_JSON))
        if argv == ["ip", "-json", "route", "show", "default"]:
            return SimpleNamespace(stdout=json.dumps(ROUTES_JSON[:1]))
        if argv == ["ip", "-json", "route", "show"]:
            return SimpleNamespace(stdout=json.dumps(ROUTES_JSON))
        if argv[0] == "ip":
            return SimpleNamespace(stdout="")
        raise AssertionError(f"unexpected ip argv: {argv}")


def _which_ip(binary):
    return "/usr/sbin/ip" if binary == "ip" else None


def _service():
    return NetworkService(runner=FakeIpRunner(), which_fn=_which_ip)


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------

def test_list_interfaces_parses_json():
    interfaces = _service().list_interfaces()["interfaces"]
    assert [i["name"] for i in interfaces] == ["lo", "eth0", "wlan0"]
    eth0 = interfaces[1]
    assert eth0["state"] == "up"
    assert eth0["mtu"] == 1500
    assert eth0["mac"] == "52:54:00:12:34:56"
    assert eth0["ipv4"] == [{"address": "192.168.0.10", "prefix": 24}]
    assert eth0["ipv6"] == [{"address": "fe80::5054:ff:fe12:3456",
                             "prefix": 64}]
    # Only the default-route interface carries the gateway.
    assert eth0["gateway"] == "192.168.0.1"
    assert interfaces[0]["gateway"] is None
    assert interfaces[2]["state"] == "down"


def test_list_routes_parses_json():
    routes = _service().list_routes()["routes"]
    assert len(routes) == 3
    assert routes[0] == {"destination": "default",
                         "gateway": "192.168.0.1",
                         "interface": "eth0", "metric": 100}
    assert routes[1]["destination"] == "192.168.0.0/24"
    assert routes[1]["gateway"] is None


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("bad_name", ["eth0; rm -rf /", "eth 0", "eth0|id",
                                     "../eth0", ""])
def test_interface_name_validation(bad_name):
    with pytest.raises(NetworkValidationError):
        _service().add_address(bad_name, "192.168.0.20", 24)


@pytest.mark.parametrize("address,prefix", [
    ("999.1.1.1", 24),
    ("192.168.0.1", 33),
    ("192.168.0.1", -1),
    ("not-an-ip", 24),
    ("2001:db8::1", 129),
])
def test_address_validation(address, prefix):
    with pytest.raises(NetworkValidationError):
        _service().add_address("eth0", address, prefix)


@pytest.mark.parametrize("mtu", [100, 575, 9001, "big"])
def test_mtu_validation(mtu):
    with pytest.raises(NetworkValidationError):
        _service().set_mtu("eth0", mtu)


def test_route_destination_validation():
    with pytest.raises(NetworkValidationError):
        _service().add_route("not-a-route", "192.168.0.1", "eth0")
    with pytest.raises(NetworkValidationError):
        _service().add_route("10.0.0.0/8", "999.1.1.1", "eth0")


def test_missing_interface_is_404():
    with pytest.raises(Exception) as excinfo:
        _service().add_address("eth99", "192.168.0.20", 24)
    assert excinfo.value.status_code == 404


# ---------------------------------------------------------------------------
# Protected interface (default route) guard
# ---------------------------------------------------------------------------

def test_down_default_interface_without_confirm_refused():
    with pytest.raises(NetworkValidationError) as excinfo:
        _service().set_interface_state("eth0", False, confirm=False)
    assert "confirm=true" in str(excinfo.value)


def test_down_default_interface_with_confirm_ok():
    service = _service()
    result = service.set_interface_state("eth0", False, confirm=True)
    assert result == {"name": "eth0", "state": "down"}
    assert ["sudo", "-n", "ip", "link", "set", "dev", "eth0", "down"] \
        in service._run.calls


def test_down_non_default_interface_ok_without_confirm():
    service = _service()
    result = service.set_interface_state("wlan0", False)
    assert result == {"name": "wlan0", "state": "down"}


def test_up_interface_ok():
    service = _service()
    assert service.set_interface_state("wlan0", True) == {
        "name": "wlan0", "state": "up"}


# ---------------------------------------------------------------------------
# Mutations record the exact argv
# ---------------------------------------------------------------------------

def test_add_address_argv():
    service = _service()
    assert service.add_address("eth0", "192.168.0.20", 24) == {
        "address": "192.168.0.20", "prefix": 24}
    assert ["sudo", "-n", "ip", "addr", "add", "192.168.0.20/24",
            "dev", "eth0"] in service._run.calls


def test_delete_address_argv():
    service = _service()
    service.delete_address("eth0", "192.168.0.20", 24)
    assert ["sudo", "-n", "ip", "addr", "del", "192.168.0.20/24",
            "dev", "eth0"] in service._run.calls


def test_set_mtu_argv():
    service = _service()
    assert service.set_mtu("eth0", 9000) == {"name": "eth0", "mtu": 9000}
    assert ["sudo", "-n", "ip", "link", "set", "dev", "eth0", "mtu",
            "9000"] in service._run.calls


def test_add_route_argv():
    service = _service()
    result = service.add_route("10.1.0.0/16", "192.168.0.254", "eth0", 200)
    assert result == {"destination": "10.1.0.0/16",
                      "gateway": "192.168.0.254",
                      "interface": "eth0", "metric": 200}
    assert ["sudo", "-n", "ip", "route", "add", "10.1.0.0/16",
            "via", "192.168.0.254", "dev", "eth0", "metric", "200"] \
        in service._run.calls


def test_delete_route_argv():
    service = _service()
    service.delete_route("10.0.0.0/8", "192.168.0.254", "eth0")
    assert ["sudo", "-n", "ip", "route", "del", "10.0.0.0/8",
            "via", "192.168.0.254", "dev", "eth0"] in service._run.calls


def test_set_gateway_argv():
    service = _service()
    assert service.set_gateway("192.168.0.1", "eth0") == {
        "gateway": "192.168.0.1", "interface": "eth0"}
    assert ["sudo", "-n", "ip", "route", "replace", "default",
            "via", "192.168.0.1", "dev", "eth0"] in service._run.calls


# ---------------------------------------------------------------------------
# Privilege-unavailable path
# ---------------------------------------------------------------------------

def test_privilege_refusal_is_503():
    def denied(argv, timeout=10, sudo=False):
        raise NotPrivilegedError("permission denied")

    service = NetworkService(runner=denied, which_fn=_which_ip)
    with pytest.raises(Exception) as excinfo:
        service.list_interfaces()
    assert excinfo.value.status_code == 503
    with pytest.raises(Exception) as excinfo:
        service.set_mtu("eth0", 1500)
    assert excinfo.value.status_code == 503


def test_missing_ip_binary_is_503():
    service = NetworkService(runner=FakeIpRunner(),
                             which_fn=lambda binary: None)
    with pytest.raises(Exception) as excinfo:
        service.list_interfaces()
    assert excinfo.value.status_code == 503


# ---------------------------------------------------------------------------
# HTTP layer
# ---------------------------------------------------------------------------

@pytest.fixture()
def fake_service():
    service = _service()
    app.dependency_overrides[
        network_router.get_network_service] = lambda: service
    yield service
    app.dependency_overrides.pop(
        network_router.get_network_service, None)


def test_http_interfaces(client, auth_headers, fake_service):
    response = client.get("/api/network/interfaces", headers=auth_headers)
    assert response.status_code == 200
    names = [i["name"] for i in response.json()["interfaces"]]
    assert names == ["lo", "eth0", "wlan0"]


def test_http_routes(client, auth_headers, fake_service):
    response = client.get("/api/network/routes", headers=auth_headers)
    assert response.status_code == 200
    assert len(response.json()["routes"]) == 3


def test_http_down_protected_needs_confirm(client, auth_headers, fake_service):
    response = client.post("/api/network/interfaces/eth0/down",
                           headers=auth_headers, json={})
    assert response.status_code == 400
    response = client.post("/api/network/interfaces/eth0/down",
                           headers=auth_headers, json={"confirm": True})
    assert response.status_code == 200
    assert response.json()["state"] == "down"


def test_http_add_address_201(client, auth_headers, fake_service):
    response = client.post(
        "/api/network/interfaces/eth0/addresses",
        headers=auth_headers,
        json={"address": "192.168.0.20", "prefix": 24})
    assert response.status_code == 201, response.text
    assert response.json() == {"address": "192.168.0.20", "prefix": 24}


def test_http_bad_mtu_400(client, auth_headers, fake_service):
    response = client.put("/api/network/interfaces/eth0/mtu",
                          headers=auth_headers, json={"mtu": 100})
    assert response.status_code == 400


def test_http_requires_auth_and_admin(client, auth_headers, fake_service):
    assert client.get("/api/network/interfaces").status_code == 401
    # The admin already exists (auth_headers fixture); register a viewer
    # with the admin token — a bare register would bootstrap an admin.
    response = client.post(
        "/api/auth/register",
        headers=auth_headers,
        json={"email": "viewer@example.com",
              "password": "viewerpass123", "role": "viewer"})
    assert response.status_code == 201, response.text
    login = client.post("/api/auth/login",
                        json={"email": "viewer@example.com",
                              "password": "viewerpass123"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/network/interfaces",
                      headers=headers).status_code == 403


# ---------------------------------------------------------------------------
# sudo-prefixed execution (sudoers drop-in round, 2026-12-13)
# ---------------------------------------------------------------------------

def test_all_network_calls_are_sudo_prefixed():
    runner = FakeIpRunner()
    service = NetworkService(runner=runner, which_fn=_which_ip)
    service.list_interfaces()
    service.list_routes()
    service.add_address("eth0", "192.168.0.20", 24)
    service.delete_address("eth0", "192.168.0.20", 24)
    service.set_mtu("eth0", 1500)
    service.add_route("10.1.0.0/16", "192.168.0.254", "eth0", 200)
    service.delete_route("10.1.0.0/16", "192.168.0.254", "eth0")
    service.set_gateway("192.168.0.1", "eth0")
    service.set_interface_state("wlan0", True)
    assert runner.calls, "no commands recorded"
    for call in runner.calls:
        assert call[:2] == ["sudo", "-n"], call
        assert call[2] == "ip", call


class _SudoOnlyIpRunner:
    """Refuses unprivileged calls (no drop-in), delegates sudo ones."""

    def __init__(self, inner):
        self.inner = inner
        self.calls = []

    def __call__(self, argv, timeout=10, sudo=False):
        self.calls.append(
            (["sudo", "-n"] + list(argv)) if sudo else list(argv))
        if not sudo:
            raise NotPrivilegedError("sudo: a password is required")
        return self.inner(argv, timeout)


def test_is_privileged_only_when_sudo_probe_succeeds():
    service = NetworkService(
        runner=_SudoOnlyIpRunner(FakeIpRunner()), which_fn=_which_ip)
    assert service.is_privileged() is True
    assert len(service.list_interfaces()["interfaces"]) == 3


def test_sudo_refusal_is_unprivileged_and_mutations_503():
    def refused(argv, timeout=10, sudo=False):
        raise NotPrivilegedError(
            "sudo: user lmp is not allowed to execute '/usr/sbin/ip'")

    service = NetworkService(runner=refused, which_fn=_which_ip)
    assert service.is_privileged() is False
    with pytest.raises(Exception) as excinfo:
        service.list_interfaces()
    assert excinfo.value.status_code == 503
    with pytest.raises(Exception) as excinfo:
        service.set_mtu("eth0", 1500)
    assert excinfo.value.status_code == 503
