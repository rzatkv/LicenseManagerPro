"""Cron page tests: cycle -> crontab expression, next-run
computation (incl. monthly-31 and weekly), crontab block merge
preserving foreign lines, validation incl. dangerous commands,
cron:read vs main-admin permission enforcement, crontab sync into
the right user's crontab (fake runner), sync-failure honesty,
runner execution writing a log row (real subprocess, temp DB),
keep-count pruning, backup/cut-log/url executors, script library
CRUD, and audit logging."""
import json
import os
import subprocess
import sys
import tarfile
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

import cron_runner
from database import SessionLocal
from models import AuditLog, CronLog
from services import cron as cron_service
from services.command_runner import CommandError
from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

BACKEND = Path(__file__).resolve().parents[1]
TZ = timezone(timedelta(hours=3, minutes=30))


# ---------------------------------------------------------------------------
# Cycle expression + next run (pure)
# ---------------------------------------------------------------------------

def _cycle(kind, **fields):
    cycle = {"kind": kind, "interval": None, "minute": None, "hour": None,
             "day_of_week": None, "day_of_month": None}
    cycle.update(fields)
    return cycle


@pytest.mark.parametrize("cycle,expected", [
    (_cycle("minutes", interval=5), "*/5 * * * *"),
    (_cycle("minutes", interval=1), "*/1 * * * *"),
    (_cycle("hourly", minute=30), "30 * * * *"),
    (_cycle("daily", hour=3, minute=15), "15 3 * * *"),
    (_cycle("weekly", day_of_week=0, hour=2, minute=0), "0 2 * * 0"),
    (_cycle("weekly", day_of_week=6, hour=23, minute=59), "59 23 * * 6"),
    (_cycle("monthly", day_of_month=31, hour=1, minute=5), "5 1 31 * *"),
])
def test_cycle_expression(cycle, expected):
    assert cron_service.cycle_expression(cycle) == expected


def test_next_run_minutes():
    now = datetime(2026, 12, 14, 10, 7, 30, tzinfo=TZ)
    nxt = cron_service.next_run_at(_cycle("minutes", interval=5), now)
    assert nxt == datetime(2026, 12, 14, 10, 10, tzinfo=TZ)
    # Exactly on a fire minute: strictly after now.
    now = datetime(2026, 12, 14, 10, 10, 0, tzinfo=TZ)
    nxt = cron_service.next_run_at(_cycle("minutes", interval=5), now)
    assert nxt == datetime(2026, 12, 14, 10, 15, tzinfo=TZ)
    # */7 fires at 0,7,...,56 then next hour :00.
    now = datetime(2026, 12, 14, 10, 56, 30, tzinfo=TZ)
    nxt = cron_service.next_run_at(_cycle("minutes", interval=7), now)
    assert nxt == datetime(2026, 12, 14, 11, 0, tzinfo=TZ)


def test_next_run_hourly_and_daily():
    now = datetime(2026, 12, 14, 10, 7, 30, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("hourly", minute=30), now
    ) == datetime(2026, 12, 14, 10, 30, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("hourly", minute=5), now
    ) == datetime(2026, 12, 14, 11, 5, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("daily", hour=3, minute=15), now
    ) == datetime(2026, 12, 15, 3, 15, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("daily", hour=23, minute=59), now
    ) == datetime(2026, 12, 14, 23, 59, tzinfo=TZ)


def test_next_run_weekly():
    # 2026-12-14 is a Monday; Sunday is day_of_week=0.
    now = datetime(2026, 12, 14, 10, 0, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("weekly", day_of_week=0, hour=2, minute=0), now
    ) == datetime(2026, 12, 20, 2, 0, tzinfo=TZ)
    # Later today (Monday=1) still counts; earlier today rolls a week.
    assert cron_service.next_run_at(
        _cycle("weekly", day_of_week=1, hour=12, minute=0), now
    ) == datetime(2026, 12, 14, 12, 0, tzinfo=TZ)
    assert cron_service.next_run_at(
        _cycle("weekly", day_of_week=1, hour=9, minute=0), now
    ) == datetime(2026, 12, 21, 9, 0, tzinfo=TZ)


def test_next_run_monthly_31_skips_short_months():
    cycle = _cycle("monthly", day_of_month=31, hour=1, minute=5)
    # February has no 31st: next is Mar 31, like cron.
    assert cron_service.next_run_at(
        cycle, datetime(2026, 2, 10, 12, 0, tzinfo=TZ)
    ) == datetime(2026, 3, 31, 1, 5, tzinfo=TZ)
    # Just after Jan 31's run: Feb is skipped entirely.
    assert cron_service.next_run_at(
        cycle, datetime(2026, 1, 31, 2, 0, tzinfo=TZ)
    ) == datetime(2026, 3, 31, 1, 5, tzinfo=TZ)
    # April (30 days) -> May 31.
    assert cron_service.next_run_at(
        cycle, datetime(2026, 4, 1, 0, 0, tzinfo=TZ)
    ) == datetime(2026, 5, 31, 1, 5, tzinfo=TZ)


# ---------------------------------------------------------------------------
# Crontab block merge (pure)
# ---------------------------------------------------------------------------

FOREIGN = "# my own crontab\n0 4 * * * /usr/local/bin/backup.sh\n\n@reboot /opt/x.sh\n"


def test_merge_crontab_adds_block_preserving_foreign():
    merged = cron_service.merge_crontab(FOREIGN, ["*/5 * * * * /p /r.py 1 # lmp-cron-1"])
    assert merged.startswith(FOREIGN)
    assert merged.endswith(
        "# BEGIN LicenseManagerPro Cron\n"
        "*/5 * * * * /p /r.py 1 # lmp-cron-1\n"
        "# END LicenseManagerPro Cron\n"
    )


def test_merge_crontab_replaces_existing_block_only():
    existing = cron_service.merge_crontab(FOREIGN, ["old line"])
    merged = cron_service.merge_crontab(existing, ["new line"])
    assert "old line" not in merged
    assert merged == cron_service.merge_crontab(FOREIGN, ["new line"])


def test_merge_crontab_removal_restores_foreign_byte_for_byte():
    existing = cron_service.merge_crontab(FOREIGN, ["a", "b"])
    assert cron_service.merge_crontab(existing, []) == FOREIGN
    assert cron_service.merge_crontab("", []) == ""
    assert cron_service.merge_crontab(FOREIGN, []) == FOREIGN


def test_merge_crontab_foreign_without_trailing_newline():
    merged = cron_service.merge_crontab("0 4 * * * /x.sh", ["line"])
    assert merged.startswith("0 4 * * * /x.sh\n# BEGIN LicenseManagerPro Cron\n")


def test_merge_crontab_truncated_block_never_duplicates():
    existing = FOREIGN + "# BEGIN LicenseManagerPro Cron\nstale\n"
    merged = cron_service.merge_crontab(existing, ["fresh"])
    assert "stale" not in merged
    assert merged.count("# BEGIN LicenseManagerPro Cron") == 1


# ---------------------------------------------------------------------------
# Validation + dangerous commands (pure)
# ---------------------------------------------------------------------------

def _shell_payload(**overrides):
    payload = {
        "name": "cleanup",
        "type": "shell",
        "enabled": True,
        "cycle": {"kind": "daily", "hour": 3, "minute": 15},
        "execute_user": "lmp",
        "script": "echo hello",
    }
    payload.update(overrides)
    return payload


@pytest.mark.parametrize("script,label", [
    ("shutdown -h now", "shutdown"),
    ("init 0", "init 0/6"),
    ("telinit 6", "init 0/6"),
    ("mkfs.ext4 /dev/sda1", "mkfs"),
    ("echo x | chpasswd", "chpasswd"),
    ("passwd root", "passwd"),
    ("/sbin/reboot", "reboot"),
    ("halt", "halt"),
    ("poweroff", "poweroff"),
    ("dd if=/dev/zero of=/dev/sda bs=1M", "dd of=/dev/*"),
    ("rm -rf /", "rm -rf /"),
    ("rm -fr /*", "rm -rf /"),
    ("sudo rm -rf --no-preserve-root /", "rm -rf /"),
])
def test_dangerous_command_warnings(script, label):
    warnings = cron_service.dangerous_command_warnings(script)
    assert any(label in w for w in warnings), warnings


@pytest.mark.parametrize("script", [
    "echo hello",
    "rm -rf /tmp/cache/*",
    "systemctl restart nginx",
    "dd if=/dev/zero of=/tmp/swapfile bs=1M count=10",
    "echo shutdown-scheduled > /tmp/note",
])
def test_safe_commands_have_no_warnings(script):
    # Note: "shutdown-scheduled" still trips the word-boundary
    # shutdown pattern only if standalone; hyphenated does not.
    assert cron_service.dangerous_command_warnings(script) == []


@pytest.mark.parametrize("payload", [
    _shell_payload(name=""),
    _shell_payload(name="x" * 121),
    _shell_payload(type="nope"),
    _shell_payload(execute_user="www-data"),
    _shell_payload(script="  "),
    _shell_payload(cycle={"kind": "minutes", "interval": 0}),
    _shell_payload(cycle={"kind": "minutes", "interval": 60}),
    _shell_payload(cycle={"kind": "hourly", "minute": 60}),
    _shell_payload(cycle={"kind": "daily", "hour": 24, "minute": 0}),
    _shell_payload(cycle={"kind": "weekly", "day_of_week": 7,
                          "hour": 1, "minute": 0}),
    _shell_payload(cycle={"kind": "monthly", "day_of_month": 32,
                          "hour": 1, "minute": 0}),
    _shell_payload(cycle={"kind": "daily", "hour": 1}),  # minute missing
    {"name": "u", "type": "access_url",
     "cycle": {"kind": "hourly", "minute": 0}, "url": "ftp://x.test/"},
    {"name": "u", "type": "access_url",
     "cycle": {"kind": "hourly", "minute": 0}, "url": "not a url"},
    {"name": "b", "type": "backup_directory",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "source_path": "relative/path"},
    {"name": "b", "type": "backup_directory",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0}},
    {"name": "b", "type": "backup_database",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "keep_count": 0},
    {"name": "b", "type": "backup_database",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "keep_count": 366},
    {"name": "b", "type": "backup_database",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "backup_dir": "relative"},
    {"name": "c", "type": "cut_log",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "source_path": "/var/log/x.log", "exclusions": 123},
    {"name": "b", "type": "backup_directory",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "source_path": "/srv", "exclusions": ["/etc/passwd"]},
    {"name": "b", "type": "backup_directory",
     "cycle": {"kind": "daily", "hour": 1, "minute": 0},
     "source_path": "/srv", "exclusions": ["../escape"]},
])
def test_validate_task_payload_rejects(payload):
    with pytest.raises(cron_service.CronValidationError):
        cron_service.validate_task_payload(payload)


def test_validate_defaults_and_nulling():
    cleaned = cron_service.validate_task_payload({
        "name": "db", "type": "backup_database",
        "cycle": {"kind": "weekly", "day_of_week": 0, "hour": 2,
                  "minute": 30},
        "script": "ignored", "url": "https://ignored.test/",
    })
    assert cleaned["execute_user"] == "lmp"
    assert cleaned["enabled"] is True
    assert cleaned["keep_count"] == cron_service.DEFAULT_KEEP_COUNT
    assert cleaned["backup_dir"].endswith("backups/cron")
    assert os.path.isabs(cleaned["backup_dir"])
    assert cleaned["script"] is None and cleaned["url"] is None
    assert cleaned["cycle_interval"] is None
    assert cleaned["cycle_day_of_month"] is None


# ---------------------------------------------------------------------------
# HTTP contract with a fake system crontab
# ---------------------------------------------------------------------------

class FakeCrontab:
    """In-memory root/lmp crontabs behind the command_runner shape."""

    def __init__(self, initial=None, fail=False):
        self.crontabs = dict(initial or {})
        self.fail = fail
        self.calls = []

    def __call__(self, argv, sudo=False, input_text=None):
        assert sudo is True
        self.calls.append((list(argv), input_text))
        if self.fail:
            raise CommandError(
                "crontab refused: permission denied", returncode=1,
                stderr="sudo: a password is required",
            )
        user = argv[2]
        if argv[3] == "-l":
            if user not in self.crontabs:
                raise CommandError(
                    f"crontab exited 1: no crontab for {user}",
                    returncode=1, stderr=f"no crontab for {user}",
                )
            return SimpleNamespace(stdout=self.crontabs[user])
        assert argv[3] == "-"
        self.crontabs[user] = input_text
        return SimpleNamespace(stdout="")


@pytest.fixture()
def fake_crontab(monkeypatch):
    fake = FakeCrontab(initial={"root": FOREIGN})
    monkeypatch.setattr(cron_service, "run_command", fake)
    return fake


def _create_task(client, auth_headers, **overrides):
    resp = client.post(
        "/api/cron/tasks", json=_shell_payload(**overrides),
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_task_crud_contract_and_crontab_sync(client, auth_headers,
                                            fake_crontab):
    task = _create_task(client, auth_headers, execute_user="root")
    assert set(task) == {
        "id", "name", "type", "enabled", "cycle", "execute_user",
        "script", "url", "user_agent", "backup_dir", "keep_count",
        "source_path", "exclusions", "last_run_at", "last_status",
        "next_run_at", "created_at",
        "crontab_synced", "crontab_error", "warnings",
    }
    assert task["crontab_synced"] is True
    assert task["crontab_error"] is None
    assert task["warnings"] == []
    assert task["cycle"] == {"kind": "daily", "interval": None,
                             "minute": 15, "hour": 3,
                             "day_of_week": None, "day_of_month": None}
    assert task["last_run_at"] is None and task["last_status"] is None
    assert task["next_run_at"] is not None
    # Root task lands in root's crontab only; foreign lines intact.
    root_crontab = fake_crontab.crontabs["root"]
    assert root_crontab.startswith(FOREIGN)
    assert f"15 3 * * * " in root_crontab
    assert f"cron_runner.py {task['id']} # lmp-cron-{task['id']}" in root_crontab
    assert "lmp" not in fake_crontab.crontabs

    listed = client.get("/api/cron/tasks", headers=auth_headers).json()
    assert [t["id"] for t in listed["tasks"]] == [task["id"]]

    # Toggle off removes the line (block gone, foreign preserved).
    resp = client.post(
        f"/api/cron/tasks/{task['id']}/toggle",
        json={"enabled": False}, headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["enabled"] is False
    assert resp.json()["next_run_at"] is None
    assert fake_crontab.crontabs["root"] == FOREIGN

    # Update to an lmp task: moves to lmp's crontab.
    resp = client.put(
        f"/api/cron/tasks/{task['id']}",
        json=_shell_payload(execute_user="lmp", enabled=True,
                            cycle={"kind": "minutes", "interval": 10}),
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert fake_crontab.crontabs["root"] == FOREIGN
    assert "*/10 * * * * " in fake_crontab.crontabs["lmp"]

    resp = client.delete(
        f"/api/cron/tasks/{task['id']}", headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["ok"] is True
    assert resp.json()["crontab_synced"] is True
    assert fake_crontab.crontabs["lmp"] == ""
    assert client.get("/api/cron/tasks", headers=auth_headers).json() == {
        "tasks": []
    }


def test_sync_failure_does_not_break_crud(client, auth_headers, monkeypatch):
    monkeypatch.setattr(
        cron_service, "run_command", FakeCrontab(fail=True)
    )
    task = _create_task(client, auth_headers)
    assert task["crontab_synced"] is False
    assert "permission denied" in task["crontab_error"]
    # The task itself is stored and readable.
    listed = client.get("/api/cron/tasks", headers=auth_headers).json()
    assert len(listed["tasks"]) == 1


def test_dangerous_shell_task_warns_but_is_created(client, auth_headers,
                                                   fake_crontab):
    task = _create_task(client, auth_headers, script="reboot")
    assert any("reboot" in w for w in task["warnings"])


def test_schedule_sorted_by_next_run(client, auth_headers, fake_crontab):
    _create_task(client, auth_headers, name="daily",
                 cycle={"kind": "daily", "hour": 3, "minute": 15})
    _create_task(client, auth_headers, name="often",
                 cycle={"kind": "minutes", "interval": 5})
    _create_task(client, auth_headers, name="off", enabled=False)
    body = client.get("/api/cron/schedule", headers=auth_headers).json()
    names = [item["name"] for item in body["upcoming"]]
    assert names == ["often", "daily"]  # disabled excluded, soonest first
    assert set(body["upcoming"][0]) == {
        "task_id", "name", "type", "next_run_at"
    }


def test_execute_endpoint(client, auth_headers, fake_crontab, monkeypatch):
    task = _create_task(client, auth_headers)
    seen = []
    monkeypatch.setattr(
        cron_service, "execute_task", lambda t: seen.append(t.id)
    )
    resp = client.post(
        f"/api/cron/tasks/{task['id']}/execute", headers=auth_headers
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": True, "started": True}
    assert seen == [task["id"]]

    def _refuse(t):
        raise cron_service.CronExecuteError("sudo refused")

    monkeypatch.setattr(cron_service, "execute_task", _refuse)
    resp = client.post(
        f"/api/cron/tasks/{task['id']}/execute", headers=auth_headers
    )
    assert resp.status_code == 503
    assert "sudo refused" in resp.json()["detail"]


def test_execute_spawn_argv(monkeypatch):
    calls = []

    class FakeProc:
        returncode = 0

        def poll(self):
            return 0

    def fake_popen(argv, **kwargs):
        calls.append(argv)
        return FakeProc()

    monkeypatch.setattr(cron_service, "_popen", fake_popen)
    cron_service.execute_task(SimpleNamespace(id=7, execute_user="lmp"))
    assert calls[0][1].endswith("cron_runner.py")
    assert calls[0][2:] == ["7", "manual"]
    cron_service.execute_task(SimpleNamespace(id=8, execute_user="root"))
    assert calls[1][:2] == ["sudo", "-n"]
    assert calls[1][-2:] == ["8", "manual"]


def test_logs_list_and_clear(client, auth_headers, fake_crontab):
    task = _create_task(client, auth_headers)
    db = SessionLocal()
    try:
        for i in range(3):
            db.add(CronLog(
                task_id=task["id"], status="success", exit_code=0,
                trigger="cron", output_tail=f"run {i}",
                duration_seconds=0.5,
            ))
        db.commit()
    finally:
        db.close()
    body = client.get(
        f"/api/cron/tasks/{task['id']}/logs", headers=auth_headers
    ).json()
    assert [log["output_tail"] for log in body["logs"]] == [
        "run 2", "run 1", "run 0"
    ]  # newest first
    assert set(body["logs"][0]) == {
        "id", "started_at", "finished_at", "duration_seconds",
        "exit_code", "status", "trigger", "output_tail",
    }
    resp = client.delete(
        f"/api/cron/tasks/{task['id']}/logs", headers=auth_headers
    )
    assert resp.json() == {"ok": True}
    body = client.get(
        f"/api/cron/tasks/{task['id']}/logs", headers=auth_headers
    ).json()
    assert body == {"logs": []}
    assert client.get(
        "/api/cron/tasks/9999/logs", headers=auth_headers
    ).status_code == 404


def test_script_library_crud(client, auth_headers, fake_crontab):
    resp = client.post(
        "/api/cron/scripts",
        json={"name": "deploy", "description": "ship it",
              "content": "echo deploy"},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    script = resp.json()
    assert script["name"] == "deploy"
    assert script["warnings"] == []
    listed = client.get("/api/cron/scripts", headers=auth_headers).json()
    assert [s["id"] for s in listed["scripts"]] == [script["id"]]

    resp = client.put(
        f"/api/cron/scripts/{script['id']}",
        json={"content": "shutdown -h now"}, headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == "deploy"  # partial PUT keeps name
    assert any("shutdown" in w for w in resp.json()["warnings"])

    resp = client.delete(
        f"/api/cron/scripts/{script['id']}", headers=auth_headers
    )
    assert resp.json() == {"ok": True}
    assert client.get(
        "/api/cron/scripts", headers=auth_headers
    ).json() == {"scripts": []}
    resp = client.post(
        "/api/cron/scripts", json={"name": "x", "content": " "},
        headers=auth_headers,
    )
    assert resp.status_code == 400


def test_audit_logging(client, auth_headers, fake_crontab, monkeypatch):
    task = _create_task(client, auth_headers)
    monkeypatch.setattr(cron_service, "execute_task", lambda t: None)
    client.post(f"/api/cron/tasks/{task['id']}/execute",
                headers=auth_headers)
    client.post(f"/api/cron/tasks/{task['id']}/toggle",
                json={"enabled": False}, headers=auth_headers)
    client.post("/api/cron/scripts",
                json={"name": "s", "content": "echo"},
                headers=auth_headers)
    client.delete(f"/api/cron/tasks/{task['id']}", headers=auth_headers)
    db = SessionLocal()
    try:
        actions = [
            row.action
            for row in db.query(AuditLog)
            .filter(AuditLog.entity == "cron")
            .order_by(AuditLog.id)
            .all()
        ]
    finally:
        db.close()
    assert actions == [
        "cron.create", "cron.execute", "cron.toggle",
        "cron.script.create", "cron.delete",
    ]


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------

def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123",
              "role_id": resp.json()["id"]},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "userpass123"},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_cron_read_permission_and_main_admin_mutations(
        client, auth_headers, fake_crontab):
    assert "cron:read" in ALL_PERMISSIONS
    for role, perms in ROLE_PERMISSIONS.items():
        if role != "admin":
            assert "cron:read" not in perms, role

    task = _create_task(client, auth_headers)

    no_perm = _user_with_permissions(
        client, auth_headers, "noperm@example.com", ["dashboard:read"])
    for path in ("/api/cron/tasks", "/api/cron/schedule",
                 "/api/cron/scripts", f"/api/cron/tasks/{task['id']}/logs"):
        assert client.get(path, headers=no_perm).status_code == 403, path

    reader = _user_with_permissions(
        client, auth_headers, "reader@example.com", ["cron:read"])
    for path in ("/api/cron/tasks", "/api/cron/schedule",
                 "/api/cron/scripts", f"/api/cron/tasks/{task['id']}/logs"):
        assert client.get(path, headers=reader).status_code == 200, path
    # Every mutation + execute is main-admin-only, cron:read or not.
    assert client.post("/api/cron/tasks", json=_shell_payload(),
                       headers=reader).status_code == 403
    assert client.put(f"/api/cron/tasks/{task['id']}",
                      json=_shell_payload(),
                      headers=reader).status_code == 403
    assert client.delete(f"/api/cron/tasks/{task['id']}",
                         headers=reader).status_code == 403
    assert client.post(f"/api/cron/tasks/{task['id']}/toggle",
                       json={"enabled": False},
                       headers=reader).status_code == 403
    assert client.post(f"/api/cron/tasks/{task['id']}/execute",
                       headers=reader).status_code == 403
    assert client.delete(f"/api/cron/tasks/{task['id']}/logs",
                         headers=reader).status_code == 403
    assert client.post("/api/cron/scripts",
                       json={"name": "s", "content": "echo"},
                       headers=reader).status_code == 403


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

def test_runner_shell_task_writes_log_row(client, auth_headers,
                                          fake_crontab, tmp_path):
    task = _create_task(
        client, auth_headers, script="echo hello-from-cron; exit 0"
    )
    env = dict(os.environ)
    env["DATABASE_URL"] = f"sqlite:///{BACKEND / 'tests' / 'test.db'}"
    env["LMP_CRON_LOG_DIR"] = str(tmp_path / "logs")
    proc = subprocess.run(
        [sys.executable, str(BACKEND / "cron_runner.py"),
         str(task["id"]), "manual"],
        capture_output=True, text=True, env=env, timeout=60,
    )
    assert proc.returncode == 0, proc.stderr
    body = client.get(
        f"/api/cron/tasks/{task['id']}/logs", headers=auth_headers
    ).json()
    assert len(body["logs"]) == 1
    log = body["logs"][0]
    assert log["status"] == "success"
    assert log["exit_code"] == 0
    assert log["trigger"] == "manual"
    assert "hello-from-cron" in log["output_tail"]
    assert log["duration_seconds"] is not None
    listed = client.get("/api/cron/tasks", headers=auth_headers).json()
    assert listed["tasks"][0]["last_status"] == "success"
    assert listed["tasks"][0]["last_run_at"] is not None
    log_file = tmp_path / "logs" / f"task-{task['id']}.log"
    assert "hello-from-cron" in log_file.read_text()


def test_runner_failed_shell_task(client, auth_headers, fake_crontab,
                                  tmp_path, monkeypatch):
    task = _create_task(client, auth_headers, script="echo oops; exit 3")
    monkeypatch.setenv("LMP_CRON_LOG_DIR", str(tmp_path / "logs"))
    assert cron_runner.run_task(task["id"], "cron") == 0
    body = client.get(
        f"/api/cron/tasks/{task['id']}/logs", headers=auth_headers
    ).json()
    assert body["logs"][0]["status"] == "failed"
    assert body["logs"][0]["exit_code"] == 3
    assert body["logs"][0]["trigger"] == "cron"


def test_prune_keep_count(tmp_path):
    for i in range(5):
        path = tmp_path / f"task-1-database-2026010{i}.sql.gz"
        path.write_text("x")
        os.utime(path, (1000 + i, 1000 + i))
    (tmp_path / "task-2-database-20260101.sql.gz").write_text("keep me")
    (tmp_path / "foreign.txt").write_text("keep me too")
    deleted = cron_runner.prune_keep_count(
        tmp_path, "task-1-database-", 2
    )
    assert deleted == [
        "task-1-database-20260100.sql.gz",
        "task-1-database-20260101.sql.gz",
        "task-1-database-20260102.sql.gz",
    ]
    remaining = sorted(p.name for p in tmp_path.iterdir())
    assert remaining == [
        "foreign.txt",
        "task-1-database-20260103.sql.gz",
        "task-1-database-20260104.sql.gz",
        "task-2-database-20260101.sql.gz",
    ]
    # At/under the cap nothing is deleted.
    assert cron_runner.prune_keep_count(tmp_path, "task-1-database-", 2) == []


def test_runner_backup_directory_with_exclusions(tmp_path):
    source = tmp_path / "site"
    (source / "cache").mkdir(parents=True)
    (source / "index.html").write_text("hi")
    (source / "cache" / "junk.tmp").write_text("junk")
    (source / "debug.log").write_text("log")
    task = SimpleNamespace(
        id=9, type="backup_directory", source_path=str(source),
        backup_dir=str(tmp_path / "backups"), keep_count=3,
        exclusions=json.dumps(["cache", "*.log"]),
    )
    exit_code, output = cron_runner.run_backup_directory(task)
    assert exit_code == 0, output
    archives = list((tmp_path / "backups").glob("task-9-directory-*.tar.gz"))
    assert len(archives) == 1
    with tarfile.open(archives[0]) as archive:
        names = archive.getnames()
    assert "site/index.html" in names
    assert not any("cache" in name for name in names)
    assert not any(name.endswith(".log") for name in names)


def test_runner_cut_log_rotates_and_truncates(tmp_path):
    log = tmp_path / "app.log"
    log.write_text("line1\nline2\n")
    task = SimpleNamespace(
        id=4, type="cut_log", source_path=str(log),
        backup_dir=None, keep_count=2,
    )
    exit_code, output = cron_runner.run_cut_log(task)
    assert exit_code == 0, output
    assert log.read_text() == ""
    rotated = list(tmp_path.glob("task-4-app.log-*"))
    assert len(rotated) == 1
    assert rotated[0].read_text() == "line1\nline2\n"


def test_runner_access_url_status(monkeypatch):
    class FakeResponse:
        status = 200

        def read(self, n):
            return b"ok-body"

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    seen = {}

    def fake_urlopen(request, timeout):
        seen["ua"] = request.headers.get("User-agent")
        return FakeResponse()

    monkeypatch.setattr(
        cron_runner.urllib.request, "urlopen", fake_urlopen
    )
    task = SimpleNamespace(
        id=1, type="access_url", url="https://example.test/ping",
        user_agent="MyAgent/2.0",
    )
    exit_code, output = cron_runner.run_access_url(task)
    assert exit_code == 0
    assert "HTTP 200" in output and "ok-body" in output
    assert seen["ua"] == "MyAgent/2.0"

    def fake_500(request, timeout):
        raise urllib.error.HTTPError(
            request.full_url, 500, "err", {}, None
        )

    monkeypatch.setattr(cron_runner.urllib.request, "urlopen", fake_500)
    exit_code, output = cron_runner.run_access_url(task)
    assert exit_code == 1
    assert "HTTP 500" in output


def test_runner_output_tail_cap():
    text = "a" * 100 + "b" * (cron_runner.OUTPUT_TAIL_BYTES + 10)
    tail = cron_runner.tail_text(text)
    assert len(tail.encode()) <= cron_runner.OUTPUT_TAIL_BYTES
    assert tail.endswith("b")
    assert "a" not in tail


def test_exclusions_string_and_list_round_trip(client, auth_headers,
                                               fake_crontab):
    # The panel sends one comma/newline-separated string.
    resp = client.post(
        "/api/cron/tasks",
        json={
            "name": "site backup", "type": "backup_directory",
            "cycle": {"kind": "daily", "hour": 2, "minute": 0},
            "execute_user": "root", "source_path": "/www/wwwroot",
            "backup_dir": "/www/backup", "keep_count": 3,
            "exclusions": "*/cache\n*.log, tmp",
        },
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["exclusions"] == "*/cache\n*.log\ntmp"
    # A JSON list is accepted too and serialized the same way.
    resp = client.put(
        f"/api/cron/tasks/{resp.json()['id']}",
        json={"exclusions": ["cache", "*.log"]},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["exclusions"] == "cache\n*.log"


def test_startup_sync_guarded_off_under_pytest():
    assert "PYTEST_CURRENT_TEST" in os.environ
    assert cron_service.sync_crontabs_on_startup() is None
