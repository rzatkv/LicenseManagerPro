"""Web terminal tests: gate verify (password/TOTP), single-use
tickets, terminal:use permission, blocked-command parser +
interceptor, settings guard, audit scope, and live WebSocket
sessions against a harmless /bin/sh (spawn command overridden)."""
import json
import time
from pathlib import Path

import pyotp
import pytest
from starlette.websockets import WebSocketDisconnect

from database import SessionLocal
from main import app
from models import AuditLog, User
from routers import terminal as terminal_router
from services import terminal as terminal_service
from services.terminal import (
    BLOCKED_MESSAGE,
    AltScreenTracker,
    InputInterceptor,
    find_blocked_command,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _reset_terminal_state():
    terminal_service.reset_tickets()
    terminal_service.reset_sessions()
    yield
    terminal_service.reset_tickets()
    terminal_service.reset_sessions()


@pytest.fixture()
def fake_shell():
    """Spawn /bin/sh instead of sudo bash for WS sessions."""
    app.dependency_overrides[terminal_router.get_spawn_command] = (
        lambda: ["/bin/sh"]
    )
    yield
    app.dependency_overrides.pop(terminal_router.get_spawn_command, None)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _user_with_permissions(client, auth_headers, email, permissions):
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


def _put_setting(client, headers, key, value):
    return client.put(
        f"/api/settings/{key}",
        json={"key": key, "value": value},
        headers=headers,
    )


def _verify(client, headers, **body):
    return client.post("/api/terminal/verify", json=body, headers=headers)


def _ticket(client, headers, password):
    resp = _verify(client, headers, password=password)
    assert resp.status_code == 200, resp.text
    return resp.json()["ticket"]


def _user_id(email):
    db = SessionLocal()
    try:
        return db.query(User).filter(User.email == email).first().id
    finally:
        db.close()


def _audit_rows(action=None):
    db = SessionLocal()
    try:
        query = db.query(AuditLog)
        if action:
            query = query.filter(AuditLog.action == action)
        return [
            {"action": r.action, "entity": r.entity,
             "actor": r.actor_email, "result": r.result,
             "details": json.loads(r.details) if r.details else None}
            for r in query.order_by(AuditLog.id).all()
        ]
    finally:
        db.close()


def _wait_for_audit(action, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rows = _audit_rows(action)
        if rows:
            return rows
        time.sleep(0.05)
    return _audit_rows(action)


def _recv_until(ws, needle, max_messages=100):
    """Accumulate server frame text until `needle` appears."""
    seen = ""
    for _ in range(max_messages):
        frame = ws.receive_json()
        seen += frame.get("data") or frame.get("message") or ""
        if needle in seen:
            return seen
    raise AssertionError(f"{needle!r} not seen; got {seen!r}")


# ---------------------------------------------------------------------------
# Config + permission
# ---------------------------------------------------------------------------

def test_config_default_gate_mode(client, auth_headers):
    resp = client.get("/api/terminal/config", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"gate_mode": "password"}


def test_terminal_use_permission_required(client, auth_headers):
    headers = _user_with_permissions(
        client, auth_headers, "noperm@example.com", ["dashboard:read"])
    assert client.get(
        "/api/terminal/config", headers=headers).status_code == 403
    assert _verify(
        client, headers, password="userpass123").status_code == 403


def test_terminal_use_in_all_permissions_but_no_builtin_role():
    from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

    assert "terminal:use" in ALL_PERMISSIONS
    for role, perms in ROLE_PERMISSIONS.items():
        if role == "admin":
            continue
        assert "terminal:use" not in perms, role


# ---------------------------------------------------------------------------
# Gate verify: password mode
# ---------------------------------------------------------------------------

def test_verify_password_ok_and_bad(client, auth_headers):
    bad = _verify(client, auth_headers, password="wrong-password")
    assert bad.status_code == 401, bad.text
    missing = _verify(client, auth_headers)
    assert missing.status_code == 400, missing.text
    ok = _verify(client, auth_headers, password="adminpass123")
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["ticket"]
    assert body["expires_in"] == 60
    rows = _audit_rows("terminal.gate.verify")
    assert [r["result"] for r in rows] == ["failure", "success"]


def test_verify_rate_limited(client, auth_headers):
    statuses = [
        _verify(client, auth_headers, password="wrong-password").status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [401] * 5
    assert statuses[5] == 429


# ---------------------------------------------------------------------------
# Gate verify: TOTP mode
# ---------------------------------------------------------------------------

def _enable_totp(email):
    secret = pyotp.random_base32()
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == email).first()
        user.totp_secret = secret
        user.totp_enabled = True
        db.commit()
    finally:
        db.close()
    return secret


def test_verify_totp_mode(client, auth_headers):
    resp = _put_setting(client, auth_headers, "terminal_gate_mode", "totp")
    assert resp.status_code == 200, resp.text
    assert client.get(
        "/api/terminal/config", headers=auth_headers
    ).json() == {"gate_mode": "totp"}

    # Password no longer opens the gate; TOTP not enabled -> clear 400.
    not_enabled = _verify(client, auth_headers, code="123456")
    assert not_enabled.status_code == 400, not_enabled.text
    assert "TOTP is not enabled" in not_enabled.json()["detail"]

    secret = _enable_totp("admin@example.com")
    wrong = _verify(client, auth_headers, code="000000")
    assert wrong.status_code == 401, wrong.text
    code = pyotp.TOTP(secret).now()
    ok = _verify(client, auth_headers, code=code)
    assert ok.status_code == 200, ok.text
    assert ok.json()["ticket"]
    # Replay of the same code is refused.
    replay = _verify(client, auth_headers, code=code)
    assert replay.status_code == 401, replay.text

    # Switching back to password mode restores password verify.
    resp = _put_setting(
        client, auth_headers, "terminal_gate_mode", "password")
    assert resp.status_code == 200, resp.text
    assert _verify(
        client, auth_headers, password="adminpass123").status_code == 200


# ---------------------------------------------------------------------------
# Settings: main-admin-only + validation + normalization
# ---------------------------------------------------------------------------

def test_terminal_settings_main_admin_only(client, auth_headers):
    # A manager holds settings:write but is not the main admin.
    resp = client.post(
        "/api/users",
        json={"email": "manager@example.com", "password": "userpass123",
              "role": "manager"},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": "manager@example.com", "password": "userpass123"},
    )
    manager = {"Authorization": f"Bearer {login.json()['access_token']}"}
    for key, value in (("terminal_gate_mode", "totp"),
                       ("terminal_blocked_commands", '["rm"]')):
        resp = _put_setting(client, manager, key, value)
        assert resp.status_code == 403, (key, resp.text)


def test_terminal_settings_validation_and_normalization(
        client, auth_headers):
    assert _put_setting(
        client, auth_headers, "terminal_gate_mode", "sms"
    ).status_code == 400
    for bad in ("not-json", '{"rm": true}', '["/bin/rm"]',
                '["rm -rf"]', "[123]", json.dumps(["x"] * 101)):
        resp = _put_setting(
            client, auth_headers, "terminal_blocked_commands", bad)
        assert resp.status_code == 400, (bad, resp.text)
    resp = _put_setting(
        client, auth_headers, "terminal_blocked_commands",
        '["RM", "rm", " Shutdown "]')
    assert resp.status_code == 200, resp.text
    stored = client.get(
        "/api/settings/terminal_blocked_commands", headers=auth_headers)
    assert stored.status_code == 200, stored.text
    assert json.loads(stored.json()["value"]) == ["rm", "shutdown"]


def test_terminal_settings_seeded_defaults(client, auth_headers):
    for key, expected in (("terminal_gate_mode", "password"),
                          ("terminal_blocked_commands", "[]")):
        resp = client.get(f"/api/settings/{key}", headers=auth_headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["value"] == expected


# ---------------------------------------------------------------------------
# Blocked-command parser
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("line,blocked,expected", [
    ("rm -rf /", {"rm"}, "rm"),
    ("ls -la", {"rm"}, None),
    ("ls; rm x", {"rm"}, "rm"),
    ("ls && rm x", {"rm"}, "rm"),
    ("false || rm x", {"rm"}, "rm"),
    ("cat f | rm x", {"rm"}, "rm"),
    ("sleep 1 & rm x", {"rm"}, "rm"),
    ("sudo rm x", {"rm"}, "rm"),
    ("sudo -u root rm x", {"rm"}, "rm"),
    ("/bin/rm x", {"rm"}, "rm"),
    ("/usr/bin/rm x", {"rm"}, "rm"),
    ("FOO=bar rm x", {"rm"}, "rm"),
    ("FOO=bar BAZ=qux sudo /bin/rm x", {"rm"}, "rm"),
    ("env FOO=bar rm x", {"rm"}, "rm"),
    ("echo 'rm x'", {"rm"}, None),
    ('echo "a; rm x"', {"rm"}, None),
    ("echo $(rm x)", {"rm"}, "rm"),
    ("echo `rm x`", {"rm"}, "rm"),
    ("(rm x)", {"rm"}, "rm"),
    ("RM x", {"rm"}, "rm"),
    ("shutdown now", {"rm", "shutdown"}, "shutdown"),
    ("", {"rm"}, None),
    ("# rm x", {"rm"}, None),
    ("echo hi", set(), None),
])
def test_find_blocked_command(line, blocked, expected):
    assert find_blocked_command(line, blocked) == expected


# ---------------------------------------------------------------------------
# Input interceptor
# ---------------------------------------------------------------------------

def _interceptor(blocked={"rm"}, main_admin=False):
    commands, blocked_attempts = [], []
    interceptor = InputInterceptor(
        blocked, main_admin,
        commands.append,
        lambda line, name: blocked_attempts.append((line, name)),
    )
    return interceptor, commands, blocked_attempts


def test_interceptor_blocks_and_echoes_exact_message():
    interceptor, commands, blocked_attempts = _interceptor()
    out = interceptor.process("rm -rf /\r")
    assert out.startswith(b"rm -rf /")  # typing forwarded immediately
    assert b"\x03" in out  # Ctrl-C cancels the line
    assert f"echo '{BLOCKED_MESSAGE}'\r".encode() in out
    assert commands == []
    assert blocked_attempts == [("rm -rf /", "rm")]


def test_interceptor_allows_and_logs():
    interceptor, commands, blocked_attempts = _interceptor()
    out = interceptor.process("echo hi\r")
    assert out == b"echo hi\r"
    assert commands == ["echo hi"]
    assert blocked_attempts == []
    # Empty Enter forwards but is not logged.
    assert interceptor.process("\r") == b"\r"
    assert commands == ["echo hi"]


def test_interceptor_main_admin_exempt():
    interceptor, commands, blocked_attempts = _interceptor(main_admin=True)
    out = interceptor.process("rm -rf /\r")
    assert out == b"rm -rf /\r"
    assert commands == ["rm -rf /"]
    assert blocked_attempts == []


def test_interceptor_paste_checked_per_line():
    interceptor, commands, blocked_attempts = _interceptor()
    out = interceptor.process("echo a\rrm x\recho b\r")
    assert commands == ["echo a", "echo b"]
    assert blocked_attempts == [("rm x", "rm")]
    assert BLOCKED_MESSAGE.encode() in out


def test_interceptor_backspace_and_ctrl_c():
    interceptor, commands, blocked_attempts = _interceptor()
    interceptor.process("rmx\x7f -rf\r")  # corrected to "rm -rf"
    assert blocked_attempts == [("rm -rf", "rm")]
    interceptor.process("rm\x03echo hi\r")  # Ctrl-C abandons "rm"
    assert commands == ["echo hi"]


def test_interceptor_history_recall_unverifiable():
    interceptor, commands, blocked_attempts = _interceptor()
    out = interceptor.process("\x1b[A\r")  # arrow up + Enter
    assert BLOCKED_MESSAGE.encode() in out
    assert commands == []
    assert len(blocked_attempts) == 1
    # With an empty blocklist history works normally.
    interceptor, commands, _ = _interceptor(blocked=set())
    assert interceptor.process("\x1b[A\r") == b"\x1b[A\r"


def test_interceptor_alt_screen_raw():
    interceptor, commands, blocked_attempts = _interceptor()
    interceptor.set_alt_screen(True)
    assert interceptor.process("rm -rf /\r") == b"rm -rf /\r"
    assert commands == [] and blocked_attempts == []
    interceptor.set_alt_screen(False)
    interceptor.process("echo back\r")
    assert commands == ["echo back"]


def test_alt_screen_tracker_split_chunks():
    tracker = AltScreenTracker()
    assert tracker.feed(b"\x1b[?104") is False
    assert tracker.feed(b"9hvim") is True
    assert tracker.feed(b"bye\x1b[?1049l") is False


# ---------------------------------------------------------------------------
# Tickets + WS rejection paths
# ---------------------------------------------------------------------------

def test_ws_invalid_ticket_rejected(client, auth_headers, fake_shell):
    with client.websocket_connect("/api/terminal/ws?ticket=nope") as ws:
        frame = ws.receive_json()
        assert frame["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4401


def test_ws_ticket_single_use(client, auth_headers, fake_shell):
    ticket = _ticket(client, auth_headers, "adminpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        ws.send_json({"type": "input", "data": "echo first-use\r"})
        _recv_until(ws, "first-use")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4401


def test_ws_expired_ticket_rejected(client, auth_headers, fake_shell):
    ticket = terminal_service.issue_ticket(
        _user_id("admin@example.com"), ttl=0.01)
    time.sleep(0.05)
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4401


def test_ws_rechecks_permission_and_active(client, auth_headers, fake_shell):
    # Ticket minted directly for a user without terminal:use (the
    # verify endpoint would never issue it) is still refused at WS.
    _user_with_permissions(
        client, auth_headers, "plain@example.com", ["dashboard:read"])
    ticket = terminal_service.issue_ticket(_user_id("plain@example.com"))
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4403

    # Inactive user, same story.
    db = SessionLocal()
    try:
        user = db.query(User).filter(
            User.email == "plain@example.com").first()
        user.is_active = False
        db.commit()
    finally:
        db.close()
    ticket = terminal_service.issue_ticket(_user_id("plain@example.com"))
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4403


def test_ws_session_limit(client, auth_headers, fake_shell):
    admin_id = _user_id("admin@example.com")
    for i in range(terminal_service.MAX_SESSIONS_PER_USER):
        assert terminal_service.register_session(admin_id, f"held-{i}")
    ticket = _ticket(client, auth_headers, "adminpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        assert ws.receive_json()["type"] == "error"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4429


def test_ws_spawn_failure_reports_error(client, auth_headers):
    app.dependency_overrides[terminal_router.get_spawn_command] = (
        lambda: ["/nonexistent/lmp-no-such-shell"]
    )
    try:
        ticket = _ticket(client, auth_headers, "adminpass123")
        with client.websocket_connect(
                f"/api/terminal/ws?ticket={ticket}") as ws:
            frame = ws.receive_json()
            assert frame["type"] == "output"
            assert "Failed to start the terminal shell" in frame["data"]
            with pytest.raises(WebSocketDisconnect) as excinfo:
                ws.receive_json()
            assert excinfo.value.code == 1011
    finally:
        app.dependency_overrides.pop(
            terminal_router.get_spawn_command, None)


# ---------------------------------------------------------------------------
# Live WS sessions: commands, blocking, audit
# ---------------------------------------------------------------------------

def test_ws_session_command_audit_and_resize(
        client, auth_headers, fake_shell):
    ticket = _ticket(client, auth_headers, "adminpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        ws.send_json({"type": "resize", "cols": 120, "rows": 40})
        ws.send_json({"type": "input", "data": "echo hello-terminal\r"})
        seen = _recv_until(ws, "hello-terminal")
        assert "hello-terminal" in seen
    opened = _wait_for_audit("terminal.session.open")
    assert opened and opened[0]["entity"] == "terminal"
    commands = _wait_for_audit("terminal.command")
    assert any(
        r["details"]["command"] == "echo hello-terminal" for r in commands)
    closed = _wait_for_audit("terminal.session.close")
    assert closed and closed[0]["details"]["reason"] == "disconnect"


def test_ws_blocked_command_never_executes(
        client, auth_headers, fake_shell, tmp_path):
    headers = _user_with_permissions(
        client, auth_headers, "term@example.com", ["terminal:use"])
    resp = _put_setting(
        client, auth_headers, "terminal_blocked_commands", '["rm"]')
    assert resp.status_code == 200, resp.text
    marker = tmp_path / "keep-me.txt"
    marker.write_text("keep")

    ticket = _ticket(client, headers, "userpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        ws.send_json({"type": "input", "data": f"rm {marker}\r"})
        _recv_until(ws, BLOCKED_MESSAGE)
        # The shell is still alive and usable afterwards.
        ws.send_json({"type": "input", "data": "echo still-alive\r"})
        _recv_until(ws, "still-alive")
    assert marker.exists()
    blocked = _wait_for_audit("terminal.command.blocked")
    assert blocked and blocked[0]["result"] == "failure"
    assert blocked[0]["details"]["blocked_command"] == "rm"
    assert blocked[0]["actor"] == "term@example.com"


def test_ws_main_admin_exempt_from_blocklist(
        client, auth_headers, fake_shell, tmp_path):
    resp = _put_setting(
        client, auth_headers, "terminal_blocked_commands", '["rm"]')
    assert resp.status_code == 200, resp.text
    marker = tmp_path / "delete-me.txt"
    marker.write_text("bye")
    ticket = _ticket(client, auth_headers, "adminpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        ws.send_json({"type": "input",
                      "data": f"rm {marker}; echo admin-done\r"})
        _recv_until(ws, "admin-done")
    assert not marker.exists()


def test_ws_ctrl_c_interrupts_running_command(client, auth_headers):
    # Regression: the PTY must be the shell's controlling terminal,
    # or the line discipline has no foreground process group for
    # SIGINT and Ctrl-C silently does nothing.
    app.dependency_overrides[terminal_router.get_spawn_command] = (
        lambda: ["/bin/bash", "--norc", "-i"]
    )
    try:
        ticket = _ticket(client, auth_headers, "adminpass123")
        with client.websocket_connect(
                f"/api/terminal/ws?ticket={ticket}") as ws:
            ws.send_json({"type": "input", "data": "sleep 30\r"})
            time.sleep(0.5)
            ws.send_json({"type": "input", "data": "\x03"})
            ws.send_json({"type": "input",
                          "data": "echo after-ctrl-c\r"})
            _recv_until(ws, "after-ctrl-c")
    finally:
        app.dependency_overrides.pop(
            terminal_router.get_spawn_command, None)


def test_ws_idle_timeout(client, auth_headers, fake_shell, monkeypatch):
    monkeypatch.setattr(terminal_service, "IDLE_TIMEOUT_SECONDS", 0.3)
    ticket = _ticket(client, auth_headers, "adminpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        _recv_until(ws, "inactivity")
        with pytest.raises(WebSocketDisconnect) as excinfo:
            while True:
                ws.receive_json()
        assert excinfo.value.code == 1000
    closed = _wait_for_audit("terminal.session.close")
    assert closed and closed[0]["details"]["reason"] == "idle_timeout"


# ---------------------------------------------------------------------------
# Audit scope=terminal
# ---------------------------------------------------------------------------

def test_audit_scope_terminal(client, auth_headers, fake_shell):
    headers = _user_with_permissions(
        client, auth_headers, "scoped@example.com", ["terminal:use"])
    ticket = _ticket(client, headers, "userpass123")
    with client.websocket_connect(f"/api/terminal/ws?ticket={ticket}") as ws:
        ws.send_json({"type": "input", "data": "echo scoped\r"})
        _recv_until(ws, "scoped")
    _wait_for_audit("terminal.command")

    resp = client.get(
        "/api/audit-logs?scope=terminal", headers=headers)
    assert resp.status_code == 200, resp.text
    actions = [row["action"] for row in resp.json()]
    assert actions and all(a.startswith("terminal.") for a in actions)
    assert "terminal.command" in actions

    summary = client.get(
        "/api/audit-logs/summary?scope=terminal", headers=headers)
    assert summary.status_code == 200, summary.text
    assert summary.json()["total"] >= 1

    # Without terminal:use (and without audit:read) the tab is 403.
    plain = _user_with_permissions(
        client, auth_headers, "unscoped@example.com", ["dashboard:read"])
    assert client.get(
        "/api/audit-logs?scope=terminal", headers=plain
    ).status_code == 403


# ---------------------------------------------------------------------------
# Installer: nginx WebSocket proxying
# ---------------------------------------------------------------------------

def test_installer_nginx_terminal_websocket_location():
    text = (REPO_ROOT / "installation" / "install.sh").read_text(
        encoding="utf-8")
    start = text.index("location /api/terminal/ws")
    block = text[start:text.index("location /api/ {", start)]
    assert "proxy_http_version 1.1;" in block
    assert "proxy_set_header Upgrade" in block
    assert 'proxy_set_header Connection "upgrade";' in block
    # Must outlast the backend's 30-minute idle timeout.
    assert "proxy_read_timeout 3600s;" in block
