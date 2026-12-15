"""Security audit FIX regression tests (authorization + IDOR).

Adapted from the Phase-1 PoC (backend/tests/test_audit_poc_authz.py in
the audit worktree), which asserted the VULNERABLE behaviour — every
test here asserts the SECURE behaviour after the fix. Run ONLY this
file:

    ~/workspace/lmp-venv/bin/pytest backend/tests/test_audit_fix_authz.py -q

from ~/workspace/lmp-audit-fix2. rm -f backend/tests/test.db-journal after.
"""
from types import SimpleNamespace

from services import sms_ippanel as ippanel
from services.command_runner import CommandError, NotPrivilegedError
from services.firewall import FirewallService
from test_ippanel import API_KEY, SENDER, TO, FakeClient, FakeResp, _ok, _set_ippanel

KEY = "AUDIT-FIX-KEY-0001"


# --- helpers ---------------------------------------------------------------

def _create_user(client, auth_headers, email, role="viewer", role_id=None):
    body = {"email": email, "password": "userpass123", "role": role}
    if role_id is not None:
        body["role_id"] = role_id
    resp = client.post("/api/users", json=body, headers=auth_headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login(client, email, password="userpass123"):
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _make_role(client, auth_headers, slug, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": slug, "slug": slug, "permissions": permissions},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _ok_ids():
    return FakeResp(200, {
        "data": {"message_outbox_ids": [1123594208]},
        "meta": {"status": True, "message": "ok", "message_code": "200-1"},
    })


def _send_payload():
    return {"sending_type": "peer_to_peer", "from_number": SENDER,
            "params": [{"recipients": [TO], "message": "fix"}]}



def test_viewer_cannot_send_ippanel_sms_or_list_patterns(client, auth_headers, monkeypatch):
    _set_ippanel(client, auth_headers)
    _create_user(client, auth_headers, "view@example.com", "viewer")
    viewer = _login(client, "view@example.com")
    fake = FakeClient({
        ("POST", "/api/send"): _ok_ids(),
        ("GET", "/api/patterns"): FakeResp(200, {
            "data": [], "meta": {"status": True, "message": "ok",
                                 "message_code": "200-1"},
        }),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)

    assert client.post("/api/ippanel/send", json=_send_payload(),
                       headers=viewer).status_code == 403
    assert client.get("/api/ippanel/patterns", headers=viewer).status_code == 403
    assert len(fake.calls) == 0  # the provider was never called


def test_manager_reads_ippanel_but_sms_write_stays_with_manager(client, auth_headers, monkeypatch):
    # NOTE: ROLE_PERMISSIONS gives manager sms:write, so under the
    # prescribed gating (sends behind sms:write) a manager CAN send.
    # The audit task's "manager -> 403 on send" premise (manager lacks
    # sms:write) does not match the role map; if sends must be
    # admin-only like POST /api/sms/test, that is a follow-up decision.
    _set_ippanel(client, auth_headers)
    _create_user(client, auth_headers, "mgr@example.com", "manager")
    mgr = _login(client, "mgr@example.com")
    fake = FakeClient({
        ("POST", "/api/send"): _ok_ids(),
        ("GET", "/api/patterns"): FakeResp(200, {
            "data": [], "meta": {"status": True, "message": "ok",
                                 "message_code": "200-1"},
        }),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)

    assert client.get("/api/ippanel/patterns", headers=mgr).status_code == 200
    assert client.post("/api/ippanel/send", json=_send_payload(),
                       headers=mgr).status_code == 200


def test_admin_can_send_ippanel_sms(client, auth_headers, monkeypatch):
    _set_ippanel(client, auth_headers)
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert client.post("/api/ippanel/send", json=_send_payload(),
                       headers=auth_headers).status_code == 200
    assert len(fake.calls) == 1



def test_users_write_holder_cannot_assign_roles(client, auth_headers):
    role = _make_role(client, auth_headers, "user-admin", ["users:write"])
    user = _create_user(client, auth_headers, "uadmin@example.com",
                        role="viewer", role_id=role["id"])
    holder = _login(client, "uadmin@example.com")

    me = client.get("/api/users/me", headers=holder).json()
    assert me["permissions"] == ["users:write"]
    assert "*" not in me["permissions"]

    # Minting a manager account is forbidden.
    resp = client.post(
        "/api/users",
        json={"email": "mgr2@example.com", "password": "userpass123",
              "role": "manager"},
        headers=holder,
    )
    assert resp.status_code == 403, resp.text

    # Self-promotion (or promoting anyone) is forbidden.
    resp = client.put(
        f"/api/users/{user['id']}", json={"role": "manager"}, headers=holder
    )
    assert resp.status_code == 403, resp.text

    # Creating/editing NON-role fields still works.
    resp = client.post(
        "/api/users",
        json={"email": "plain@example.com", "password": "userpass123"},
        headers=holder,
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["role"] == "viewer"
    resp = client.put(
        f"/api/users/{user['id']}", json={"display_name": "Renamed"},
        headers=holder,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["display_name"] == "Renamed"

    # Admins are unaffected.
    resp = client.post(
        "/api/users",
        json={"email": "mgr3@example.com", "password": "userpass123",
              "role": "manager"},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    resp = client.put(
        f"/api/users/{user['id']}", json={"role": "support"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["role"] == "support"



def _which_ufw(binary):
    return "/usr/sbin/ufw" if binary == "ufw" else None


def test_firewall_probe_generic_error_not_privileged():
    def exploding(argv, timeout=10, **kwargs):
        raise CommandError("ufw status exited 1: oops")

    service = FirewallService(runner=exploding, which_fn=_which_ufw)
    status = service.get_status()
    assert status["backend"] == "ufw"
    assert status["privileged"] is False

    def denied(argv, timeout=10, **kwargs):
        raise NotPrivilegedError("permission denied")

    service = FirewallService(runner=denied, which_fn=_which_ufw)
    assert service.get_status()["privileged"] is False  # unchanged

    def ok(argv, timeout=10, **kwargs):
        return SimpleNamespace(stdout="Status: active\n")

    service = FirewallService(runner=ok, which_fn=_which_ufw)
    status = service.get_status()
    assert status["privileged"] is True
    assert status["enabled"] is True


# --- B-F7: sms:read in manager + support roles -----------------------------

def test_manager_and_support_can_read_sms_balance(client, auth_headers):
    for email, role in (("mgr@example.com", "manager"),
                        ("supp@example.com", "support")):
        _create_user(client, auth_headers, email, role)
        headers = _login(client, email)
        assert client.get("/api/sms/balance", headers=headers).status_code == 200
    _create_user(client, auth_headers, "view@example.com", "viewer")
    viewer = _login(client, "view@example.com")
    assert client.get("/api/sms/balance", headers=viewer).status_code == 403
    assert client.get("/api/sms/balance", headers=auth_headers).status_code == 200


# --- B-F8: license-security GET needs security:license-locking -------------

def test_license_security_get_requires_permission(client, auth_headers):
    _create_user(client, auth_headers, "view@example.com", "viewer")
    viewer = _login(client, "view@example.com")
    assert client.get("/api/settings/license-security",
                      headers=viewer).status_code == 403
    _create_user(client, auth_headers, "supp@example.com", "support")
    supp = _login(client, "supp@example.com")
    assert client.get("/api/settings/license-security",
                      headers=supp).status_code == 403
    _create_user(client, auth_headers, "mgr@example.com", "manager")
    mgr = _login(client, "mgr@example.com")
    assert client.get("/api/settings/license-security",
                      headers=mgr).status_code == 200
    assert client.get("/api/settings/license-security",
                      headers=auth_headers).status_code == 200


# --- C-F5: IPPanel uploads capped at 10 MB ---------------------------------

def test_ippanel_upload_size_cap(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)

    resp = client.post("/api/ippanel/send/upload",
                       data={"sending_type": "file", "from_number": SENDER,
                             "message": "hi"},
                       files={"files": ("nums.csv", b"a\n", "text/csv")},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text

    big = b"x" * (10 * 1024 * 1024 + 1)
    resp = client.post("/api/ippanel/send/upload",
                       data={"sending_type": "file", "from_number": SENDER,
                             "message": "hi"},
                       files={"files": ("big.csv", big, "text/csv")},
                       headers=auth_headers)
    assert resp.status_code == 413, resp.text
