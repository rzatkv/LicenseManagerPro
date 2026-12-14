"""Firewall backend tests: detection, rules CRUD, validation, the SSH
lockout guard and the privilege-unavailable path.

The service never touches a real firewall here: a fake runner emulates
``ufw`` state (rules, enabled flag, defaults) in memory, injected via
the router's ``get_firewall_service`` dependency override.
"""
import re
from types import SimpleNamespace

import pytest

from main import app
from routers import firewall as firewall_router
from services.command_runner import NotPrivilegedError
from services.firewall import FirewallService, FirewallValidationError


class FakeUfwRunner:
    """In-memory ufw emulation: argv in, canned stdout out."""

    def __init__(self, rules=None, enabled=True):
        # Each rule: dict(action, direction, protocol, port, source)
        self.rules = list(rules or [])
        self.enabled = enabled
        self.default_incoming = "deny"
        self.default_outgoing = "allow"
        self.calls = []

    def __call__(self, argv, timeout=10, sudo=False):
        # Record the effective argv the real runner would execute:
        # sudo-prefixed when the service asked for a privileged run.
        self.calls.append(
            (["sudo", "-n"] + list(argv)) if sudo else list(argv))
        if argv[:2] == ["ufw", "status"] and len(argv) == 2:
            return SimpleNamespace(
                stdout=f"Status: {'active' if self.enabled else 'inactive'}\n")
        if argv == ["ufw", "status", "verbose"]:
            return SimpleNamespace(stdout=(
                f"Status: {'active' if self.enabled else 'inactive'}\n"
                f"Default: {self.default_incoming} (incoming), "
                f"{self.default_outgoing} (outgoing), disabled (routed)\n"))
        if argv == ["ufw", "status", "numbered"]:
            lines = ["Status: active\n"]
            for i, rule in enumerate(self.rules, 1):
                port = rule["port"]
                portproto = f"{port}/{rule['protocol']}" if port else "Anywhere"
                source = rule["source"] or "Anywhere"
                comment = rule.get("comment") or ""
                suffix = f"  # {comment}" if comment else ""
                lines.append(
                    f"[ {i}] {portproto}  {rule['action'].upper()} "
                    f"{rule['direction'].upper()}  {source}{suffix}")
            return SimpleNamespace(stdout="\n".join(lines) + "\n")
        if argv[0] == "ufw" and argv[1] in ("allow", "deny", "reject"):
            self.rules.append(self._parse_add(argv))
            return SimpleNamespace(stdout="Rule added\n")
        if argv[:3] == ["ufw", "--force", "delete"]:
            idx = int(argv[3]) - 1
            del self.rules[idx]
            return SimpleNamespace(stdout="Rule deleted\n")
        if argv == ["ufw", "--force", "enable"]:
            self.enabled = True
            return SimpleNamespace(stdout="Firewall is active\n")
        if argv == ["ufw", "--force", "disable"]:
            self.enabled = False
            return SimpleNamespace(stdout="Firewall stopped\n")
        if argv[0] == "ufw" and argv[1] == "default":
            if argv[3] == "incoming":
                self.default_incoming = argv[2]
            else:
                self.default_outgoing = argv[2]
            return SimpleNamespace(stdout="Default policy updated\n")
        raise AssertionError(f"unexpected ufw argv: {argv}")

    @staticmethod
    def _parse_add(argv):
        rule = {"action": argv[1], "direction": "in", "protocol": "any",
                "port": None, "source": None}
        i = 2
        if i < len(argv) and argv[i] == "out":
            rule["direction"] = "out"
            i += 1
        while i < len(argv):
            tok = argv[i]
            if tok == "from" and i + 1 < len(argv):
                rule["source"] = argv[i + 1]
                i += 2
            elif tok == "to" and i + 1 < len(argv):
                if argv[i + 1] == "any":
                    i += 2
                else:
                    rule["source"] = argv[i + 1]
                    i += 2
            elif tok == "port" and i + 1 < len(argv):
                rule["port"] = argv[i + 1].replace(":", "-")
                i += 2
            elif tok == "proto" and i + 1 < len(argv):
                rule["protocol"] = argv[i + 1]
                i += 2
            elif tok == "comment" and i + 1 < len(argv):
                rule["comment"] = argv[i + 1]
                i += 2
            else:
                i += 1
        return rule


def _which_ufw(binary):
    return "/usr/sbin/ufw" if binary == "ufw" else None


def _which_none(binary):
    return None


def _service(rules=None, enabled=True):
    return FirewallService(runner=FakeUfwRunner(rules, enabled),
                           which_fn=_which_ufw)


SSH_RULE = {"action": "allow", "direction": "in", "protocol": "tcp",
            "port": "22", "source": None}
SSH_RULE_NARROW = {"action": "allow", "direction": "in", "protocol": "tcp",
                   "port": "22", "source": "10.0.0.0/8"}


# ---------------------------------------------------------------------------
# Detection
# ---------------------------------------------------------------------------

def test_detect_ufw_active():
    status = _service([SSH_RULE]).get_status()
    assert status["backend"] == "ufw"
    assert status["backend_label"].startswith("UFW")
    assert status["enabled"] is True
    assert status["default_incoming"] == "deny"
    assert status["default_outgoing"] == "allow"
    assert status["available_backends"] == ["ufw"]
    assert status["privileged"] is True
    assert status["os_name"]


def test_detect_no_backend():
    service = FirewallService(runner=FakeUfwRunner(),
                              which_fn=_which_none)
    status = service.get_status()
    assert status["backend"] == "none"
    assert status["enabled"] is False
    assert status["privileged"] is False
    assert "No firewall backend" in status["message"]


def test_detect_not_privileged():
    def denied(argv, timeout=10, sudo=False):
        raise NotPrivilegedError("permission denied")

    service = FirewallService(runner=denied, which_fn=_which_ufw)
    status = service.get_status()
    assert status["backend"] == "ufw"
    assert status["privileged"] is False
    assert "permission denied" in status["message"].lower()


def test_list_rules_no_backend_is_503():
    service = FirewallService(runner=FakeUfwRunner(),
                              which_fn=_which_none)
    with pytest.raises(Exception) as excinfo:
        service.list_rules()
    assert excinfo.value.status_code == 503


# ---------------------------------------------------------------------------
# Rules CRUD (service level, fake ufw)
# ---------------------------------------------------------------------------

def test_list_rules_parses_ufw():
    rules = _service([SSH_RULE, {"action": "allow", "direction": "in",
                                 "protocol": "tcp", "port": "80",
                                 "source": None}]).list_rules()["rules"]
    assert len(rules) == 2
    assert rules[0]["id"] == "1"
    assert rules[0]["action"] == "allow"
    assert rules[0]["direction"] == "in"
    assert rules[0]["protocol"] == "tcp"
    assert rules[0]["port"] == "22"
    assert rules[0]["source"] is None
    assert rules[1]["port"] == "80"


def test_add_rule_returns_created_rule():
    service = _service([SSH_RULE])
    rule = service.add_rule(
        {"action": "allow", "direction": "in", "protocol": "tcp",
         "port": "443", "source": None, "comment": "https"}, "1.2.3.4")
    assert rule["port"] == "443"
    assert rule["action"] == "allow"
    assert len(service.list_rules()["rules"]) == 2


def test_rule_comment_round_trips():
    """Descriptions must survive add -> list (live report 2026-12-14:
    the comment was written to ufw but _ufw_list hardcoded "")."""
    service = _service([SSH_RULE])
    rule = service.add_rule(
        {"action": "allow", "direction": "in", "protocol": "tcp",
         "port": "443", "source": "203.0.113.0/24",
         "comment": "web panel # main"}, "1.2.3.4")
    assert rule["comment"] == "web panel # main"
    listed = service.list_rules()["rules"]
    assert listed[-1]["comment"] == "web panel # main"
    assert listed[-1]["source"] == "203.0.113.0/24"
    assert listed[0]["comment"] == ""


def test_add_rule_with_source_and_range():
    service = _service([SSH_RULE])
    rule = service.add_rule(
        {"action": "allow", "direction": "in", "protocol": "tcp",
         "port": "8000-8100", "source": "203.0.113.0/24"}, "1.2.3.4")
    assert rule["port"] == "8000-8100"
    assert rule["source"] == "203.0.113.0/24"


def test_delete_rule():
    service = _service([SSH_RULE, {"action": "allow", "direction": "in",
                                   "protocol": "tcp", "port": "80",
                                   "source": None}])
    service.delete_rule("2", "1.2.3.4")
    rules = service.list_rules()["rules"]
    assert [r["port"] for r in rules] == ["22"]


def test_delete_missing_rule_is_404():
    with pytest.raises(Exception) as excinfo:
        _service([SSH_RULE]).delete_rule("99", "1.2.3.4")
    assert excinfo.value.status_code == 404


def test_update_rule():
    service = _service([SSH_RULE, {"action": "allow", "direction": "in",
                                   "protocol": "tcp", "port": "80",
                                   "source": None}])
    rule = service.update_rule(
        "2", {"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "8080", "source": None}, "1.2.3.4")
    assert rule["port"] == "8080"
    assert len(service.list_rules()["rules"]) == 2
    assert service.list_rules()["rules"][0]["port"] == "22"


# ---------------------------------------------------------------------------
# Validation rejections
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("bad", [
    {"action": "allow", "direction": "in", "protocol": "tcp", "port": "0"},
    {"action": "allow", "direction": "in", "protocol": "tcp", "port": "65536"},
    {"action": "allow", "direction": "in", "protocol": "tcp", "port": "abc"},
    {"action": "allow", "direction": "in", "protocol": "tcp", "port": "80-20"},
    {"action": "allow", "direction": "in", "protocol": "tcp",
     "port": "22", "source": "999.1.1.1"},
    {"action": "allow", "direction": "in", "protocol": "tcp",
     "port": "22", "source": "not-an-ip"},
    {"action": "allow", "direction": "in", "protocol": "icmp", "port": "22"},
    {"action": "block", "direction": "in", "protocol": "tcp", "port": "22"},
    {"action": "allow", "direction": "sideways", "protocol": "tcp",
     "port": "22"},
    {"action": "allow", "direction": "in", "protocol": "tcp"},
])
def test_rule_validation_rejections(bad):
    with pytest.raises(FirewallValidationError):
        _service([SSH_RULE]).add_rule(bad, "1.2.3.4")


def test_defaults_validation():
    with pytest.raises(FirewallValidationError):
        _service([SSH_RULE]).set_defaults("maybe", "allow", "1.2.3.4")


# ---------------------------------------------------------------------------
# SSH lockout guard
# ---------------------------------------------------------------------------

def test_delete_last_ssh_rule_refused():
    with pytest.raises(FirewallValidationError) as excinfo:
        _service([SSH_RULE]).delete_rule("1", "1.2.3.4")
    assert "SSH" in str(excinfo.value)


def test_delete_ssh_rule_ok_when_another_covers():
    service = _service([SSH_RULE, dict(SSH_RULE)])
    service.delete_rule("1", "1.2.3.4")
    assert len(service.list_rules()["rules"]) == 1


def test_delete_ssh_rule_refused_when_remaining_does_not_cover_client():
    # The remaining SSH rule only covers 10.0.0.0/8; the admin at
    # 1.2.3.4 would be locked out.
    service = _service([SSH_RULE, SSH_RULE_NARROW])
    with pytest.raises(FirewallValidationError):
        service.delete_rule("1", "1.2.3.4")


def test_disable_refused_without_ssh_cover():
    service = _service([{"action": "allow", "direction": "in",
                         "protocol": "tcp", "port": "80", "source": None}])
    with pytest.raises(FirewallValidationError):
        service.set_enabled(False, "1.2.3.4")


def test_disable_ok_with_ssh_cover():
    service = _service([SSH_RULE])
    assert service.set_enabled(False, "1.2.3.4") == {"enabled": False}
    assert service.get_status()["enabled"] is False


def test_defaults_deny_refused_without_ssh_cover():
    service = _service([{"action": "allow", "direction": "in",
                         "protocol": "tcp", "port": "80", "source": None}])
    with pytest.raises(FirewallValidationError):
        service.set_defaults("deny", "allow", "1.2.3.4")


def test_defaults_deny_ok_with_ssh_cover():
    service = _service([SSH_RULE])
    status = service.set_defaults("deny", "allow", "1.2.3.4")
    assert status["default_incoming"] == "deny"


def test_add_deny_rule_blocking_admin_ssh_refused():
    service = _service([SSH_RULE])
    with pytest.raises(FirewallValidationError):
        service.add_rule(
            {"action": "deny", "direction": "in", "protocol": "tcp",
             "port": "22", "source": None}, "1.2.3.4")


def test_add_deny_rule_for_other_source_ok():
    service = _service([SSH_RULE])
    rule = service.add_rule(
        {"action": "deny", "direction": "in", "protocol": "tcp",
         "port": "22", "source": "203.0.113.9"}, "1.2.3.4")
    assert rule["action"] == "deny"


def test_update_ssh_rule_to_non_ssh_refused():
    service = _service([SSH_RULE])
    with pytest.raises(FirewallValidationError):
        service.update_rule(
            "1", {"action": "allow", "direction": "in", "protocol": "tcp",
                  "port": "80", "source": None}, "1.2.3.4")


# ---------------------------------------------------------------------------
# HTTP layer (dependency override with the fake service)
# ---------------------------------------------------------------------------

@pytest.fixture()
def fake_service():
    service = _service([SSH_RULE])
    app.dependency_overrides[
        firewall_router.get_firewall_service] = lambda: service
    yield service
    app.dependency_overrides.pop(
        firewall_router.get_firewall_service, None)


def test_http_status_and_rules(client, auth_headers, fake_service):
    response = client.get("/api/firewall/status", headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["backend"] == "ufw"
    response = client.get("/api/firewall/rules", headers=auth_headers)
    assert response.status_code == 200
    assert len(response.json()["rules"]) == 1


def test_http_create_rule_201(client, auth_headers, fake_service):
    response = client.post(
        "/api/firewall/rules",
        headers=auth_headers,
        json={"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "443"})
    assert response.status_code == 201, response.text
    assert response.json()["port"] == "443"


def test_http_bad_rule_400(client, auth_headers, fake_service):
    response = client.post(
        "/api/firewall/rules",
        headers=auth_headers,
        json={"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "70000"})
    assert response.status_code == 400


def test_http_ssh_delete_refused_400(client, auth_headers, fake_service):
    response = client.delete("/api/firewall/rules/1", headers=auth_headers)
    assert response.status_code == 400
    assert "SSH" in response.json()["detail"]


def test_http_delete_other_rule_204(client, auth_headers, fake_service):
    fake_service.add_rule(
        {"action": "allow", "direction": "in", "protocol": "tcp",
         "port": "80", "source": None}, "1.2.3.4")
    response = client.delete("/api/firewall/rules/2", headers=auth_headers)
    assert response.status_code == 204


def test_http_presets(client, auth_headers, fake_service):
    response = client.get("/api/firewall/presets", headers=auth_headers)
    assert response.status_code == 200
    presets = {p["id"]: p for p in response.json()["presets"]}
    assert presets["ssh"]["port"] == "22"
    assert presets["http"]["port"] == "80"
    assert presets["https"]["port"] == "443"


def test_http_enable_disable(client, auth_headers, fake_service):
    response = client.post("/api/firewall/disable", headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == {"enabled": False}
    response = client.post("/api/firewall/enable", headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == {"enabled": True}


def test_http_requires_auth(client, fake_service):
    assert client.get("/api/firewall/status").status_code == 401
    assert client.get("/api/firewall/rules").status_code == 401


def test_http_requires_admin(client, auth_headers, fake_service):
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
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/firewall/status",
                      headers=headers).status_code == 403
    assert client.post("/api/firewall/rules", headers=headers,
                       json={"action": "allow", "direction": "in",
                             "protocol": "tcp", "port": "443"}
                       ).status_code == 403


# ---------------------------------------------------------------------------
# sudo-prefixed execution (sudoers drop-in round, 2026-12-13)
# ---------------------------------------------------------------------------

def test_all_firewall_calls_are_sudo_prefixed():
    runner = FakeUfwRunner([SSH_RULE])
    service = FirewallService(runner=runner, which_fn=_which_ufw)
    service.get_status()
    service.list_rules()
    service.add_rule(
        {"action": "allow", "direction": "in", "protocol": "tcp",
         "port": "443", "source": None}, "1.2.3.4")
    service.set_enabled(False, "1.2.3.4")
    service.set_enabled(True, "1.2.3.4")
    service.set_defaults("deny", "allow", "1.2.3.4")
    service.delete_rule("2", "1.2.3.4")
    assert runner.calls, "no commands recorded"
    for call in runner.calls:
        assert call[:2] == ["sudo", "-n"], call
        assert call[2] == "ufw", call


class _SudoOnlyUfwRunner:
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


def test_probe_privileged_only_when_sudo_succeeds():
    service = FirewallService(
        runner=_SudoOnlyUfwRunner(FakeUfwRunner([SSH_RULE])),
        which_fn=_which_ufw)
    assert service.get_status()["privileged"] is True
    assert len(service.list_rules()["rules"]) == 1


def test_sudo_refusal_is_unprivileged_and_mutations_503():
    def refused(argv, timeout=10, sudo=False):
        raise NotPrivilegedError("sudo: a password is required")

    service = FirewallService(runner=refused, which_fn=_which_ufw)
    assert service.get_status()["privileged"] is False
    with pytest.raises(Exception) as excinfo:
        service.list_rules()
    assert excinfo.value.status_code == 503
    with pytest.raises(Exception) as excinfo:
        service.add_rule(
            {"action": "allow", "direction": "in", "protocol": "tcp",
             "port": "443", "source": None}, "1.2.3.4")
    assert excinfo.value.status_code == 503
