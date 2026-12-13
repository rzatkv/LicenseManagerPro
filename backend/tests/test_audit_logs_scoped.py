"""Audit-logs round: per-page scopes, extended list filters, summary,
view permissions for the firewall/network/database pages, failure rows
and scoped delete/purge."""
import json
from datetime import datetime
from types import SimpleNamespace

import pytest

from database import SessionLocal
from main import app
from models import AuditLog
from routers import firewall as firewall_router
from routers import network as network_router
from services.firewall import FirewallError
from services.network import NetworkError


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _seed(rows):
    """rows: list of dicts passed to AuditLog(**row)."""
    db = SessionLocal()
    try:
        for row in rows:
            db.add(AuditLog(**row))
        db.commit()
    finally:
        db.close()


def _list(client, headers, query=""):
    resp = client.get(f"/api/audit-logs{query}", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _actions(client, headers, query=""):
    return [r["action"] for r in _list(client, headers, query)]


def _user_with_permissions(client, auth_headers, email, permissions):
    """Create a custom role holding `permissions`, a user on it, and
    return that user's auth headers."""
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    role_id = resp.json()["id"]
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123",
              "role_id": role_id},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "userpass123"},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


@pytest.fixture()
def fake_firewall():
    service = SimpleNamespace(
        get_status=lambda: {"backend": "ufw", "enabled": True},
        list_rules=lambda: {"rules": [
            {"id": "1", "action": "allow", "direction": "in",
             "protocol": "tcp", "port": "22", "source": None}]},
        add_rule=lambda body, client_ip: (_ for _ in ()).throw(
            FirewallError("bad port")) if body.get("port") == "70000" else
        {"id": "2", "action": body["action"], "direction": body["direction"],
         "protocol": body["protocol"], "port": body.get("port"),
         "source": body.get("source")},
        update_rule=lambda *a, **k: {"id": "1"},
        delete_rule=lambda *a, **k: None,
        set_enabled=lambda *a, **k: {"enabled": True},
        set_defaults=lambda *a, **k: {"default_incoming": "deny"},
        list_presets=lambda: {"presets": []},
    )
    app.dependency_overrides[
        firewall_router.get_firewall_service] = lambda: service
    yield service
    app.dependency_overrides.pop(
        firewall_router.get_firewall_service, None)


@pytest.fixture()
def fake_network():
    service = SimpleNamespace(
        list_interfaces=lambda: {"interfaces": [
            {"name": "eth0", "state": "up"}]},
        list_routes=lambda: {"routes": []},
        add_address=lambda *a, **k: {"address": a[1], "prefix": a[2]},
        delete_address=lambda *a, **k: None,
        set_interface_state=lambda *a, **k: {"state": "up"},
        set_mtu=lambda name, mtu: (_ for _ in ()).throw(
            NetworkError("bad mtu")) if mtu < 576 else {"mtu": mtu},
        add_route=lambda *a, **k: {"destination": a[0]},
        delete_route=lambda *a, **k: None,
        set_gateway=lambda *a, **k: {"gateway": a[0]},
    )
    app.dependency_overrides[
        network_router.get_network_service] = lambda: service
    yield service
    app.dependency_overrides.pop(
        network_router.get_network_service, None)


SEEDED = [
    {"actor_email": "admin@example.com", "action": "firewall.rule.create",
     "entity": "firewall_rule", "entity_id": "rule-42",
     "details": '{"port": "443"}',
     "created_at": datetime(2026, 12, 10, 10, 0, 0)},
    {"actor_email": "admin@example.com", "action": "firewall.rule.delete",
     "entity": "firewall_rule", "entity_id": "rule-7",
     "created_at": datetime(2026, 12, 11, 10, 0, 0)},
    {"actor_email": "ops@example.com", "action": "network.route.create",
     "entity": "network_route", "entity_id": "10.0.0.0/8",
     "created_at": datetime(2026, 12, 12, 10, 0, 0)},
    {"actor_email": "ops@example.com", "action": "database.sql.run",
     "entity": "database", "entity_id": "test",
     "details": '{"sql": "SELECT 1"}',
     "created_at": datetime(2026, 12, 12, 15, 0, 0)},
    {"actor_email": "admin@example.com", "action": "firewall.rule.create",
     "entity": "firewall_rule", "entity_id": "rule-42",
     "details": '{"port": "80"}', "result": "failure",
     "created_at": datetime(2026, 12, 13, 10, 0, 0)},
]


# ---------------------------------------------------------------------------
# Scope filtering
# ---------------------------------------------------------------------------

def test_scope_filters_by_action_prefix(client, auth_headers):
    _seed(SEEDED)
    assert set(_actions(client, auth_headers, "?scope=firewall")) == {
        "firewall.rule.create", "firewall.rule.delete"}
    assert _actions(client, auth_headers, "?scope=network") == [
        "network.route.create"]
    assert _actions(client, auth_headers, "?scope=database") == [
        "database.sql.run"]
    # The failure row is a firewall row too.
    assert len(_list(client, auth_headers, "?scope=firewall")) == 3


def test_scope_rejects_unknown(client, auth_headers):
    resp = client.get("/api/audit-logs?scope=pigeon", headers=auth_headers)
    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# Extended list filters
# ---------------------------------------------------------------------------

def test_q_searches_actor_action_entity_entity_id_details(client, auth_headers):
    _seed(SEEDED)
    assert len(_list(client, auth_headers, "?q=ops@example.com")) == 2
    assert _actions(client, auth_headers, "?q=rule-42") == [
        "firewall.rule.create", "firewall.rule.create"]
    assert _actions(client, auth_headers, "?q=SELECT 1") == [
        "database.sql.run"]
    assert _actions(client, auth_headers, "?q=network_route") == [
        "network.route.create"]
    assert _list(client, auth_headers, "?q=zzz-no-such-term") == []


def test_action_exact_match(client, auth_headers):
    _seed(SEEDED)
    assert len(_list(client, auth_headers,
                      "?action=firewall.rule.create")) == 2
    assert _list(client, auth_headers,
                 "?action=firewall.rule") == []


def test_date_range_filters(client, auth_headers):
    _seed(SEEDED)
    # Isolate the seeded firewall.rule.create rows (two dates).
    base = "?action=firewall.rule.create"
    assert len(_list(client, auth_headers,
                      f"{base}&from_date=2026-12-13")) == 1
    assert len(_list(client, auth_headers,
                      f"{base}&to_date=2026-12-10")) == 1
    assert len(_list(client, auth_headers,
                      f"{base}&from_date=2026-12-10&to_date=2026-12-10")) == 1
    assert len(_list(client, auth_headers,
                      f"{base}&from_date=2026-12-11&to_date=2026-12-12")) == 0
    # Datetime form works too (the 10:00 row is inside this window).
    assert len(_list(client, auth_headers,
                      f"{base}&from_date=2026-12-10T09:00:00"
                      "&to_date=2026-12-10T11:00:00")) == 1
    resp = client.get("/api/audit-logs?from_date=not-a-date",
                      headers=auth_headers)
    assert resp.status_code == 400


def test_result_filter(client, auth_headers):
    _seed(SEEDED)
    failures = _list(client, auth_headers, "?result=failure")
    assert len(failures) == 1
    assert failures[0]["action"] == "firewall.rule.create"
    assert failures[0]["result"] == "failure"
    # Every seeded success row (and the fixture's own rows) read success.
    successes = _list(client, auth_headers,
                      "?scope=firewall&result=success")
    assert len(successes) == 2
    assert all(r["result"] == "success" for r in successes)
    resp = client.get("/api/audit-logs?result=maybe", headers=auth_headers)
    assert resp.status_code == 400


def test_entity_id_substring_filter(client, auth_headers):
    _seed(SEEDED)
    assert len(_list(client, auth_headers, "?entity_id=rule-4")) == 2
    assert len(_list(client, auth_headers, "?entity_id=10.0.0")) == 1
    assert _list(client, auth_headers, "?entity_id=nope") == []


def test_filters_combine(client, auth_headers):
    _seed(SEEDED)
    rows = _list(client, auth_headers,
                 "?scope=firewall&actor=admin@example.com&result=failure")
    assert len(rows) == 1
    assert rows[0]["entity_id"] == "rule-42"


# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------

def test_summary_counts(client, auth_headers):
    _seed(SEEDED)
    resp = client.get("/api/audit-logs/summary?scope=firewall",
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["total"] == 3
    assert data["by_admin"] == [{"actor": "admin@example.com", "count": 3}]
    assert data["by_action"] == [
        {"action": "firewall.rule.create", "count": 2},
        {"action": "firewall.rule.delete", "count": 1},
    ]
    assert data["by_day"] == [
        {"date": "2026-12-10", "count": 1},
        {"date": "2026-12-11", "count": 1},
        {"date": "2026-12-13", "count": 1},
    ]


def test_summary_honours_filters(client, auth_headers):
    _seed(SEEDED)
    resp = client.get(
        "/api/audit-logs/summary?scope=firewall&result=failure",
        headers=auth_headers)
    assert resp.json()["total"] == 1
    assert resp.json()["by_action"] == [
        {"action": "firewall.rule.create", "count": 1}]
    resp = client.get("/api/audit-logs/summary?scope=pigeon",
                      headers=auth_headers)
    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# Failure rows from rejected mutations
# ---------------------------------------------------------------------------

def test_failed_firewall_mutation_logs_failure_row(
        client, auth_headers, fake_firewall):
    resp = client.post(
        "/api/firewall/rules", headers=auth_headers,
        json={"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "70000"})
    assert resp.status_code == 400
    rows = _list(client, auth_headers,
                 "?scope=firewall&result=failure&action=firewall.rule.create")
    assert len(rows) == 1
    assert rows[0]["details"]["error"] == "bad port"
    assert rows[0]["details"]["port"] == "70000"


def test_failed_network_mutation_logs_failure_row(
        client, auth_headers, fake_network):
    resp = client.put("/api/network/interfaces/eth0/mtu",
                      headers=auth_headers, json={"mtu": 100})
    assert resp.status_code == 400
    rows = _list(client, auth_headers,
                 "?scope=network&result=failure&action=network.interface.mtu")
    assert len(rows) == 1
    assert rows[0]["details"]["error"] == "bad mtu"


def test_failed_database_mutation_logs_failure_row(client, auth_headers):
    resp = client.post(
        "/api/database/sql", headers=auth_headers,
        json={"database": "test",
              "sql": "DROP TABLE users", "confirm": False})
    assert resp.status_code == 400, resp.text
    rows = _list(client, auth_headers,
                 "?scope=database&result=failure&action=database.sql.run")
    assert len(rows) == 1
    assert "error" in rows[0]["details"]


def test_successful_mutation_still_logs_success(
        client, auth_headers, fake_firewall):
    resp = client.post(
        "/api/firewall/rules", headers=auth_headers,
        json={"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "443"})
    assert resp.status_code == 201, resp.text
    rows = _list(client, auth_headers,
                 "?scope=firewall&result=success&action=firewall.rule.create")
    assert len(rows) == 1
    assert rows[0]["result"] == "success"


# ---------------------------------------------------------------------------
# View permissions per page
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("perm,url,expected", [
    ("firewall:read", "/api/firewall/status", 200),
    ("firewall:read", "/api/firewall/rules", 200),
    ("firewall:read", "/api/firewall/presets", 200),
    ("network:read", "/api/network/interfaces", 200),
    ("network:read", "/api/network/routes", 200),
    ("database:read", "/api/database/databases", 200),
    ("database:read", "/api/database/test/tables", 200),
    # Listing MySQL users is a MySQL-only path: on the SQLite test
    # database the service answers 503 (see test_users_on_sqlite_is_503
    # in test_database.py). The permission check itself passes — the
    # reader is NOT 403 — which is what this test proves here.
    ("database:read", "/api/database/users", 503),
])
def test_page_read_needs_its_key(client, auth_headers, fake_firewall,
                                 fake_network, perm, url, expected):
    # A plain viewer (no page key) is denied.
    tag = perm.replace(":", "-") + "-" + url.split("/")[-1]
    viewer = _user_with_permissions(
        client, auth_headers, f"viewer-{tag}@example.com",
        ["dashboard:read"])
    assert client.get(url, headers=viewer).status_code == 403
    # A user holding exactly that page's key can read.
    reader = _user_with_permissions(
        client, auth_headers, f"reader-{tag}@example.com",
        [perm])
    resp = client.get(url, headers=reader)
    assert resp.status_code == expected, resp.text


def test_page_keys_do_not_cross_pages(client, auth_headers, fake_firewall,
                                      fake_network):
    reader = _user_with_permissions(
        client, auth_headers, "fw-only@example.com", ["firewall:read"])
    assert client.get("/api/firewall/status", headers=reader).status_code == 200
    assert client.get("/api/network/interfaces", headers=reader).status_code == 403
    assert client.get("/api/database/databases", headers=reader).status_code == 403


def test_page_read_does_not_grant_mutations(client, auth_headers,
                                            fake_firewall, fake_network):
    reader = _user_with_permissions(
        client, auth_headers, "fw-reader@example.com", ["firewall:read"])
    # Mutations stay admin-only even with the read key.
    assert client.post(
        "/api/firewall/rules", headers=reader,
        json={"action": "allow", "direction": "in", "protocol": "tcp",
              "port": "443"}).status_code == 403
    net_reader = _user_with_permissions(
        client, auth_headers, "net-reader@example.com", ["network:read"])
    assert client.put("/api/network/interfaces/eth0/mtu", headers=net_reader,
                      json={"mtu": 1500}).status_code == 403
    db_reader = _user_with_permissions(
        client, auth_headers, "db-reader@example.com", ["database:read"])
    assert client.post("/api/database/sql", headers=db_reader,
                       json={"sql": "SELECT 1"}).status_code == 403


def test_new_keys_appear_in_roles_permissions(client, auth_headers):
    resp = client.get("/api/roles/permissions", headers=auth_headers)
    assert resp.status_code == 200
    for key in ("firewall:read", "network:read", "database:read"):
        assert key in resp.json()


# ---------------------------------------------------------------------------
# Audit details never store secrets
# ---------------------------------------------------------------------------

def test_sanitize_audit_details_unit():
    from services.audit import sanitize_audit_details

    cleaned = sanitize_audit_details({
        "password": "hunter2",
        "hashed_password": "abc123",
        "totp_secret": "JBSW",
        "api_key": "lmp_secret",
        "nested": {"access_token": "tok", "port": "443"},
        "tags": ["a", {"session": "sess-id"}],
        "key": "LMP-XXXX-YYYY",  # license keys stay (M8, intentional)
        "license_key": "LMP-XXXX-YYYY",
        "sql": "CREATE USER 'x'@'%' IDENTIFIED BY 's3cret'",
        "other": "plain text",
    })
    assert cleaned["password"] == "[redacted]"
    assert cleaned["hashed_password"] == "[redacted]"
    assert cleaned["totp_secret"] == "[redacted]"
    assert cleaned["api_key"] == "[redacted]"
    assert cleaned["nested"]["access_token"] == "[redacted]"
    assert cleaned["nested"]["port"] == "443"
    assert cleaned["tags"][1]["session"] == "[redacted]"
    assert cleaned["key"] == "LMP-XXXX-YYYY"
    assert cleaned["license_key"] == "LMP-XXXX-YYYY"
    assert "s3cret" not in cleaned["sql"]
    assert "IDENTIFIED BY '[redacted]'" in cleaned["sql"]
    assert cleaned["other"] == "plain text"


def test_row_values_with_password_are_redacted_in_audit(client, auth_headers):
    # "password" is not a column of users -> the insert is rejected 400,
    # and the failure audit row must not carry the plaintext value.
    resp = client.post(
        "/api/database/test/tables/users/rows", headers=auth_headers,
        json={"values": {"email": "a@b.c", "password": "plainsecret"}})
    assert resp.status_code == 400, resp.text
    rows = _list(client, auth_headers,
                 "?scope=database&result=failure&action=database.row.create")
    assert len(rows) == 1
    assert rows[0]["details"]["password"] == "[redacted]"
    assert "plainsecret" not in json.dumps(rows[0]["details"])


def test_sql_password_literal_is_redacted_in_audit(client, auth_headers):
    # Two statements -> rejected 400; the stored SQL text must not
    # contain the IDENTIFIED BY literal.
    resp = client.post(
        "/api/database/sql", headers=auth_headers,
        json={"database": "test",
              "sql": "SELECT 1; CREATE USER 'x'@'%' IDENTIFIED BY 's3cret'",
              "confirm": False})
    assert resp.status_code == 400, resp.text
    rows = _list(client, auth_headers,
                 "?scope=database&result=failure&action=database.sql.run")
    assert len(rows) == 1
    assert "s3cret" not in rows[0]["details"]["sql"]
    assert "IDENTIFIED BY '[redacted]'" in rows[0]["details"]["sql"]


def test_database_user_create_logs_no_password(client, auth_headers):
    # MySQL-only path on SQLite -> 503; the failure row logs user@host
    # only, never the password.
    resp = client.post(
        "/api/database/users", headers=auth_headers,
        json={"user": "appuser", "host": "%", "password": "dbpass123"})
    assert resp.status_code == 503, resp.text
    rows = _list(client, auth_headers,
                 "?scope=database&result=failure&action=database.user.create")
    assert len(rows) == 1
    assert rows[0]["entity_id"] == "appuser@%"
    assert "dbpass123" not in json.dumps(rows[0]["details"] or {})


# ---------------------------------------------------------------------------
# GET /users/me exposes the effective permission list
# ---------------------------------------------------------------------------

def test_users_me_returns_permissions(client, auth_headers):
    resp = client.get("/api/users/me", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    # The bootstrap admin holds "*".
    assert resp.json()["permissions"] == ["*"]


def test_users_me_returns_custom_role_permissions(client, auth_headers):
    reader = _user_with_permissions(
        client, auth_headers, "me-fw-reader@example.com", ["firewall:read"])
    resp = client.get("/api/users/me", headers=reader)
    assert resp.status_code == 200, resp.text
    assert resp.json()["permissions"] == ["firewall:read"]
    # PUT /me carries the same list.
    resp = client.put("/api/users/me", headers=reader,
                      json={"display_name": "FW Reader"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["permissions"] == ["firewall:read"]


def test_users_me_returns_builtin_viewer_permissions(client, auth_headers):
    resp = client.post(
        "/api/auth/register",
        headers=auth_headers,
        json={"email": "me-viewer@example.com",
              "password": "viewerpass123", "role": "viewer"})
    assert resp.status_code == 201, resp.text
    login = client.post("/api/auth/login",
                        json={"email": "me-viewer@example.com",
                              "password": "viewerpass123"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    resp = client.get("/api/users/me", headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["permissions"] == ["dashboard:read", "downloads:read"]


# ---------------------------------------------------------------------------
# Scoped audit list/summary inherit the page view permission
# ---------------------------------------------------------------------------

def test_scoped_audit_list_needs_only_page_key(client, auth_headers):
    _seed(SEEDED)
    reader = _user_with_permissions(
        client, auth_headers, "log-fw-reader@example.com", ["firewall:read"])
    # The page's own log tab: allowed with the page key alone.
    resp = client.get("/api/audit-logs?scope=firewall", headers=reader)
    assert resp.status_code == 200, resp.text
    assert all(r["action"].startswith("firewall.")
               for r in resp.json())
    resp = client.get("/api/audit-logs/summary?scope=firewall",
                      headers=reader)
    assert resp.status_code == 200, resp.text
    assert resp.json()["total"] == 3
    # Other pages' scopes and the unscoped global list stay denied.
    assert client.get("/api/audit-logs?scope=network",
                      headers=reader).status_code == 403
    assert client.get("/api/audit-logs?scope=database",
                      headers=reader).status_code == 403
    assert client.get("/api/audit-logs/summary?scope=network",
                      headers=reader).status_code == 403
    assert client.get("/api/audit-logs", headers=reader).status_code == 403
    assert client.get("/api/audit-logs/summary",
                      headers=reader).status_code == 403


@pytest.mark.parametrize("perm,scope", [
    ("network:read", "network"),
    ("database:read", "database"),
])
def test_scoped_audit_list_per_page_key(client, auth_headers, perm, scope):
    _seed(SEEDED)
    reader = _user_with_permissions(
        client, auth_headers, f"log-{scope}-reader@example.com", [perm])
    assert client.get(f"/api/audit-logs?scope={scope}",
                      headers=reader).status_code == 200
    assert client.get(f"/api/audit-logs/summary?scope={scope}",
                      headers=reader).status_code == 200


# ---------------------------------------------------------------------------
# Scoped delete / purge
# ---------------------------------------------------------------------------

def _manager_headers(client, auth_headers):
    client.post(
        "/api/users",
        json={"email": "manager@example.com", "password": "managerpass123",
              "role": "manager"},
        headers=auth_headers,
    )
    resp = client.post(
        "/api/auth/login",
        json={"email": "manager@example.com", "password": "managerpass123"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_scoped_single_delete_self_logs(client, auth_headers):
    _seed(SEEDED)
    target = next(r for r in _list(client, auth_headers, "?scope=firewall")
                  if r["action"] == "firewall.rule.delete")
    resp = client.delete(f"/api/audit-logs/{target['id']}?scope=firewall",
                         headers=auth_headers)
    assert resp.status_code == 200, resp.text
    remaining = _list(client, auth_headers, "?scope=firewall")
    assert all(r["id"] != target["id"] for r in remaining)
    # The self-log row exists, is unscoped-visible and out of scope.
    self_logs = _list(client, auth_headers, "?action=audit.delete")
    assert len(self_logs) == 1
    assert self_logs[0]["entity"] == "firewall"
    assert self_logs[0]["details"]["deleted_id"] == target["id"]
    assert self_logs[0]["details"]["deleted_action"] == "firewall.rule.delete"
    assert self_logs[0]["details"]["deleted_actor"] == "admin@example.com"
    assert self_logs[0]["result"] == "success"
    # The self-log row does not leak into the page scope.
    assert all(r["action"] != "audit.delete"
               for r in _list(client, auth_headers, "?scope=firewall"))


def test_scoped_single_delete_wrong_scope_404(client, auth_headers):
    _seed(SEEDED)
    target = next(r for r in _list(client, auth_headers, "?scope=network"))
    resp = client.delete(f"/api/audit-logs/{target['id']}?scope=firewall",
                         headers=auth_headers)
    assert resp.status_code == 404
    # Nothing was deleted.
    assert len(_list(client, auth_headers, "?scope=network")) == 1


def test_scoped_delete_forbidden_for_manager(client, auth_headers):
    _seed(SEEDED)
    mgr = _manager_headers(client, auth_headers)
    target = _list(client, auth_headers, "?scope=firewall")[0]
    assert client.delete(f"/api/audit-logs/{target['id']}?scope=firewall",
                         headers=mgr).status_code == 403
    assert client.delete("/api/audit-logs?scope=firewall",
                         headers=mgr).status_code == 403
    assert len(_list(client, auth_headers, "?scope=firewall")) == 3


def test_scoped_purge_removes_only_that_scope(client, auth_headers):
    _seed(SEEDED)
    resp = client.delete("/api/audit-logs?scope=network",
                         headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["deleted"] == 1
    assert _list(client, auth_headers, "?scope=network") == []
    assert len(_list(client, auth_headers, "?scope=firewall")) == 3
    assert len(_list(client, auth_headers, "?scope=database")) == 1
    # Self-log row: one audit.purge row, entity=network.
    purges = _list(client, auth_headers, "?action=audit.purge")
    assert len(purges) == 1
    assert purges[0]["entity"] == "network"
    assert purges[0]["details"]["deleted_count"] == 1
    # The purge self-log is not itself in the purged scope.
    assert all(r["action"] != "audit.purge"
               for r in _list(client, auth_headers, "?scope=network"))


def test_unscoped_delete_has_no_self_log(client, auth_headers):
    _seed(SEEDED)
    target = _list(client, auth_headers)[0]
    resp = client.delete(f"/api/audit-logs/{target['id']}",
                         headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert _list(client, auth_headers, "?action=audit.delete") == []
    resp = client.delete("/api/audit-logs", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert _list(client, auth_headers) == []
    assert _list(client, auth_headers, "?action=audit.purge") == []
