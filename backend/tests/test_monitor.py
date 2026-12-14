"""System monitor tests: /proc parsers (fixture strings), rate
computation incl. counter resets, retention prune, history
downsampling cap, monitor:read / main-admin permission enforcement,
settings validation, and audit logging of settings + clear."""
import json
import os
from datetime import UTC, datetime, timedelta

import pytest

from database import SessionLocal
from models import AuditLog, MonitorSample
from services import monitor as monitor_service
from services.monitor import (
    compute_sample,
    parse_cpu_times,
    parse_diskstats,
    parse_loadavg,
    parse_meminfo,
    parse_net_dev,
    prune_old_samples,
    sample_once,
    start_monitor_sampler,
)
from services.settings import update_setting

# ---------------------------------------------------------------------------
# /proc parser fixtures
# ---------------------------------------------------------------------------

LOADAVG = "0.52 1.25 2.75 3/412 12345\n"

STAT = (
    "cpu  1000 20 500 8000 200 30 40 10 300 5\n"
    "cpu0 500 10 250 4000 100 15 20 5 150 2\n"
    "cpu1 500 10 250 4000 100 15 20 5 150 3\n"
    "intr 99999\n"
)

MEMINFO = (
    "MemTotal:       16000000 kB\n"
    "MemFree:         2000000 kB\n"
    "MemAvailable:    4000000 kB\n"
    "Buffers:          500000 kB\n"
    "SwapTotal:       2000000 kB\n"
    "SwapFree:         500000 kB\n"
)

MEMINFO_NO_SWAP = (
    "MemTotal:        8000000 kB\n"
    "MemAvailable:    8000000 kB\n"
    "SwapTotal:             0 kB\n"
    "SwapFree:              0 kB\n"
)

# Whole disks: sda, nvme0n1, mmcblk0, vdb. Partitions (sda1, sda2,
# nvme0n1p1, mmcblk0p1), loop0 and ram0 must all be skipped.
# Columns: major minor name reads reads_merged sectors_read time
#          writes writes_merged sectors_written ...
DISKSTATS = (
    "   8       0 sda 1000 10 80000 500 2000 20 160000 900 0 1000 1400\n"
    "   8       1 sda1 900 9 72000 450 1800 18 144000 810 0 900 1260\n"
    "   8       2 sda2 100 1 8000 50 200 2 16000 90 0 100 140\n"
    " 259       0 nvme0n1 500 0 40000 100 600 0 48000 120 0 200 220\n"
    " 259       1 nvme0n1p1 500 0 40000 100 600 0 48000 120 0 200 220\n"
    " 179       0 mmcblk0 10 0 800 5 20 0 1600 6 0 10 11\n"
    " 179       1 mmcblk0p1 10 0 800 5 20 0 1600 6 0 10 11\n"
    " 254      16 vdb 7 0 560 3 8 0 640 4 0 5 7\n"
    "   7       0 loop0 9999 0 99999 1 9999 0 99999 1 0 1 1\n"
    "   1       0 ram0 9999 0 99999 1 9999 0 99999 1 0 1 1\n"
)

NET_DEV = (
    "Inter-|   Receive                                                |  Transmit\n"
    " face |bytes    packets errs drop fifo frame compressed multicast|"
    "bytes    packets errs drop fifo colls carrier compressed\n"
    "    lo: 1000000    5000    0    0    0     0          0         0"
    "  1000000    5000    0    0    0     0       0          0\n"
    "  eth0: 2048000   10000    0    0    0     0          0         0"
    "  1024000    8000    0    0    0     0       0          0\n"
    " ens160:  512000    4000    0    0    0     0          0         0"
    "   256000    3000    0    0    0     0       0          0\n"
)


def test_parse_loadavg():
    assert parse_loadavg(LOADAVG) == (0.52, 1.25, 2.75)


def test_parse_cpu_times_aggregate_only():
    busy, total = parse_cpu_times(STAT)
    # total excludes guest/guest_nice (already inside user/nice).
    assert total == 1000 + 20 + 500 + 8000 + 200 + 30 + 40 + 10
    assert busy == total - 8000 - 200  # minus idle + iowait


def test_parse_meminfo():
    memory_percent, swap_percent = parse_meminfo(MEMINFO)
    assert memory_percent == pytest.approx(75.0)  # 1 - 4M/16M
    assert swap_percent == pytest.approx(75.0)  # (2M - 0.5M) / 2M


def test_parse_meminfo_no_swap():
    memory_percent, swap_percent = parse_meminfo(MEMINFO_NO_SWAP)
    assert memory_percent == pytest.approx(0.0)
    assert swap_percent == 0.0


def test_parse_diskstats_whole_disks_only():
    totals = parse_diskstats(DISKSTATS)
    assert totals["reads"] == 1000 + 500 + 10 + 7
    assert totals["sectors_read"] == 80000 + 40000 + 800 + 560
    assert totals["writes"] == 2000 + 600 + 20 + 8
    assert totals["sectors_written"] == 160000 + 48000 + 1600 + 640


def test_parse_net_dev_skips_loopback_and_headers():
    interfaces = parse_net_dev(NET_DEV)
    assert interfaces == {
        "eth0": (2048000, 1024000),
        "ens160": (512000, 256000),
    }


# ---------------------------------------------------------------------------
# Rate computation
# ---------------------------------------------------------------------------

def _counters(**overrides):
    counters = {
        "load1": 0.5,
        "load5": 1.0,
        "load15": 1.5,
        "memory_percent": 40.0,
        "swap_percent": 10.0,
        "cpu": (2000, 10000),  # busy, total
        "disk": {
            "reads": 1000,
            "sectors_read": 80000,
            "writes": 2000,
            "sectors_written": 160000,
        },
        "net": {"eth0": (2048000, 1024000)},
    }
    counters.update(overrides)
    return counters


def _prev(counters, epoch=1000.0):
    return {
        "epoch": epoch,
        "cpu": counters["cpu"],
        "disk": counters["disk"],
        "net": counters["net"],
    }


def test_first_sample_rates_zero_but_load_and_memory_real():
    values = compute_sample(_counters(), None, epoch=1000.0)
    assert values["load1"] == 0.5
    assert values["memory_percent"] == 40.0
    assert values["cpu_percent"] == 0.0
    assert values["disk_read_kbps"] == 0.0
    assert values["disk_write_iops"] == 0.0
    assert values["network"] == {"eth0": {"up_kbps": 0.0, "down_kbps": 0.0}}


def test_rates_over_sixty_seconds():
    prev = _prev(_counters())
    current = _counters(
        cpu=(2600, 16000),  # busy +600 of total +6000 -> 10%
        disk={
            "reads": 1000 + 600,               # 10 IOPS
            "sectors_read": 80000 + 120000,    # 120000*512/1024/60 = 1000 KB/s
            "writes": 2000 + 120,              # 2 IOPS
            "sectors_written": 160000 + 60000,  # 500 KB/s
        },
        net={"eth0": (2048000 + 60 * 102400, 1024000 + 60 * 51200)},
    )
    values = compute_sample(current, prev, epoch=1060.0)
    assert values["cpu_percent"] == pytest.approx(10.0)
    assert values["disk_read_kbps"] == pytest.approx(1000.0)
    assert values["disk_write_kbps"] == pytest.approx(500.0)
    assert values["disk_read_iops"] == pytest.approx(10.0)
    assert values["disk_write_iops"] == pytest.approx(2.0)
    assert values["network"]["eth0"]["down_kbps"] == pytest.approx(100.0)
    assert values["network"]["eth0"]["up_kbps"] == pytest.approx(50.0)


def test_counter_reset_reads_as_zero():
    prev = _prev(_counters())
    # Every counter went backwards (reboot / interface recreated).
    current = _counters(
        cpu=(10, 100),
        disk={"reads": 1, "sectors_read": 8, "writes": 2,
              "sectors_written": 16},
        net={"eth0": (100, 50)},
    )
    values = compute_sample(current, prev, epoch=1060.0)
    assert values["cpu_percent"] == 0.0
    assert values["disk_read_kbps"] == 0.0
    assert values["disk_write_kbps"] == 0.0
    assert values["disk_read_iops"] == 0.0
    assert values["disk_write_iops"] == 0.0
    assert values["network"]["eth0"] == {"up_kbps": 0.0, "down_kbps": 0.0}


def test_new_interface_rates_zero_existing_keeps_rates():
    prev = _prev(_counters())
    current = _counters(
        net={"eth0": (2048000 + 61440, 1024000), "eth1": (999999, 888888)}
    )
    values = compute_sample(current, prev, epoch=1060.0)
    assert values["network"]["eth0"]["down_kbps"] == pytest.approx(1.0)
    assert values["network"]["eth1"] == {"up_kbps": 0.0, "down_kbps": 0.0}


# ---------------------------------------------------------------------------
# Sampling against a fixture /proc + retention prune
# ---------------------------------------------------------------------------

def _write_proc(root, diskstats=DISKSTATS, net_dev=NET_DEV):
    (root / "net").mkdir(parents=True, exist_ok=True)
    (root / "loadavg").write_text(LOADAVG)
    (root / "stat").write_text(STAT)
    (root / "meminfo").write_text(MEMINFO)
    (root / "diskstats").write_text(diskstats)
    (root / "net" / "dev").write_text(net_dev)


def _samples():
    db = SessionLocal()
    try:
        return db.query(MonitorSample).order_by(MonitorSample.ts).all()
    finally:
        db.close()


def test_sample_once_stores_row_and_computes_second_rates(client, tmp_path):
    proc = tmp_path / "proc"
    _write_proc(proc)
    t0 = datetime(2026, 12, 14, 12, 0, 0)
    db = SessionLocal()
    try:
        state = sample_once(db, None, proc_root=str(proc), now=t0)
        # Second sample 60s later: eth0 rx +6144000 bytes (100 KB/s),
        # tx +3072000 (50 KB/s); sda sectors_read +120000 (1000 KB/s).
        _write_proc(
            proc,
            diskstats=DISKSTATS.replace(
                "sda 1000 10 80000", "sda 1600 10 200000"
            ),
            net_dev=NET_DEV.replace(
                "eth0: 2048000", "eth0: 8192000"
            ).replace("1024000    8000", "4096000    8000"),
        )
        sample_once(db, state, proc_root=str(proc),
                    now=t0 + timedelta(seconds=60))
    finally:
        db.close()
    rows = _samples()
    assert len(rows) == 2
    first, second = rows
    assert first.load1 == pytest.approx(0.52)
    assert first.memory_percent == pytest.approx(75.0)
    assert first.disk_read_kbps == 0.0  # first sample: no previous counters
    assert second.disk_read_kbps == pytest.approx(1000.0)
    assert second.disk_read_iops == pytest.approx(10.0)
    network = json.loads(second.network_json)
    assert network["eth0"]["down_kbps"] == pytest.approx(100.0)
    assert network["eth0"]["up_kbps"] == pytest.approx(50.0)
    assert "lo" not in network


def test_retention_prune(client):
    now = datetime(2026, 12, 14, 12, 0, 0)
    db = SessionLocal()
    try:
        for days_ago in (40, 31, 30, 29, 0):
            db.add(MonitorSample(ts=now - timedelta(days=days_ago),
                                 network_json="{}"))
        db.commit()
        deleted = prune_old_samples(db, 30, now=now)
        db.commit()
        remaining = db.query(MonitorSample).count()
    finally:
        db.close()
    assert deleted == 2  # 40d and 31d old; exactly-30d stays
    assert remaining == 3


def test_sample_once_prunes_by_retention_setting(client, tmp_path):
    proc = tmp_path / "proc"
    _write_proc(proc)
    now = datetime(2026, 12, 14, 12, 0, 0)
    db = SessionLocal()
    try:
        update_setting(db, "monitor_retention_days", "7")
        db.add(MonitorSample(ts=now - timedelta(days=8), network_json="{}"))
        db.add(MonitorSample(ts=now - timedelta(days=6), network_json="{}"))
        db.commit()
        sample_once(db, None, proc_root=str(proc), now=now)
        remaining = db.query(MonitorSample).count()
    finally:
        db.close()
    assert remaining == 2  # 6-day-old row + the fresh sample


def test_sampler_never_starts_under_pytest():
    assert "PYTEST_CURRENT_TEST" in os.environ
    assert start_monitor_sampler() is None


# ---------------------------------------------------------------------------
# HTTP contract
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


def _insert_sample(ts, **values):
    row = MonitorSample(
        ts=ts,
        load1=values.pop("load1", 0.5),
        load5=values.pop("load5", 1.0),
        load15=values.pop("load15", 1.5),
        cpu_percent=values.pop("cpu_percent", 25.0),
        memory_percent=values.pop("memory_percent", 60.0),
        swap_percent=values.pop("swap_percent", 5.0),
        disk_read_kbps=values.pop("disk_read_kbps", 100.0),
        disk_write_kbps=values.pop("disk_write_kbps", 50.0),
        disk_read_iops=values.pop("disk_read_iops", 10.0),
        disk_write_iops=values.pop("disk_write_iops", 4.0),
        network_json=json.dumps(values.pop(
            "network", {"eth0": {"up_kbps": 12.5, "down_kbps": 25.0}})),
    )
    db = SessionLocal()
    try:
        db.add(row)
        db.commit()
    finally:
        db.close()
    return row


def _audit_rows(action):
    db = SessionLocal()
    try:
        return [
            {"entity": r.entity, "actor": r.actor_email,
             "details": json.loads(r.details) if r.details else None}
            for r in db.query(AuditLog)
            .filter(AuditLog.action == action)
            .order_by(AuditLog.id)
            .all()
        ]
    finally:
        db.close()


def test_status_shape_empty_then_with_sample(client, auth_headers):
    resp = client.get("/api/monitor/status", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["enabled"] is True
    assert body["retention_days"] == 30
    assert body["sample_count"] == 0
    assert body["data_size_bytes"] == 0
    assert body["latest"] is None
    assert isinstance(body["interfaces"], list)

    ts = datetime(2026, 12, 14, 12, 0, 0)
    _insert_sample(ts)
    body = client.get("/api/monitor/status", headers=auth_headers).json()
    assert body["sample_count"] == 1
    assert body["data_size_bytes"] > 0
    assert body["interfaces"] == ["eth0"]
    latest = body["latest"]
    assert latest["ts"] == int(ts.replace(tzinfo=UTC).timestamp())
    assert latest["load1"] == 0.5
    assert latest["cpu_percent"] == 25.0
    assert latest["disk_read_kbps"] == 100.0
    assert latest["network"] == {"eth0": {"up_kbps": 12.5, "down_kbps": 25.0}}


def test_monitor_read_permission_required(client, auth_headers):
    headers = _user_with_permissions(
        client, auth_headers, "noperm@example.com", ["dashboard:read"])
    assert client.get("/api/monitor/status", headers=headers).status_code == 403
    assert client.get("/api/monitor/history", headers=headers).status_code == 403

    headers = _user_with_permissions(
        client, auth_headers, "reader@example.com", ["monitor:read"])
    assert client.get("/api/monitor/status", headers=headers).status_code == 200
    assert client.get("/api/monitor/history", headers=headers).status_code == 200


def test_settings_and_clear_are_main_admin_only(client, auth_headers):
    headers = _user_with_permissions(
        client, auth_headers, "reader2@example.com", ["monitor:read"])
    resp = client.put("/api/monitor/settings",
                      json={"enabled": False}, headers=headers)
    assert resp.status_code == 403
    resp = client.post("/api/monitor/clear", headers=headers)
    assert resp.status_code == 403


def test_settings_update_validation_and_audit(client, auth_headers):
    for bad in (0, 366, -1):
        resp = client.put("/api/monitor/settings",
                          json={"retention_days": bad}, headers=auth_headers)
        assert resp.status_code == 400, resp.text
    resp = client.put("/api/monitor/settings", json={}, headers=auth_headers)
    assert resp.status_code == 400

    resp = client.put(
        "/api/monitor/settings",
        json={"enabled": False, "retention_days": 7},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["enabled"] is False
    assert body["retention_days"] == 7

    # Partial update keeps the other value.
    resp = client.put("/api/monitor/settings",
                      json={"enabled": True}, headers=auth_headers)
    assert resp.json()["enabled"] is True
    assert resp.json()["retention_days"] == 7

    rows = _audit_rows("monitor.settings")
    assert len(rows) == 2
    assert rows[0]["entity"] == "monitor"
    assert rows[0]["actor"] == "admin@example.com"
    assert rows[0]["details"] == {"enabled": False, "retention_days": 7}


def test_clear_deletes_all_and_is_audit_logged(client, auth_headers):
    _insert_sample(datetime(2026, 12, 14, 12, 0, 0))
    _insert_sample(datetime(2026, 12, 14, 12, 1, 0))
    resp = client.post("/api/monitor/clear", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"cleared": 2}
    status = client.get("/api/monitor/status", headers=auth_headers).json()
    assert status["sample_count"] == 0
    assert status["latest"] is None
    rows = _audit_rows("monitor.clear")
    assert len(rows) == 1
    assert rows[0]["entity"] == "monitor"
    assert rows[0]["details"] == {"cleared": 2}


def test_history_points_and_range_validation(client, auth_headers):
    base = datetime(2026, 12, 1, 12, 0, 0)
    for i in range(3):
        _insert_sample(base + timedelta(minutes=i), cpu_percent=10.0 * (i + 1))
    from_ts = int(base.replace(tzinfo=UTC).timestamp())
    to_ts = from_ts + 3600
    resp = client.get(
        f"/api/monitor/history?from={from_ts}&to={to_ts}",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["interfaces"] == ["eth0"]
    assert [p["cpu_percent"] for p in body["points"]] == [10.0, 20.0, 30.0]
    assert body["points"][0]["ts"] == from_ts
    assert body["points"][0]["network"]["eth0"]["down_kbps"] == 25.0

    # from >= to is rejected; an over-retention span is rejected.
    resp = client.get(
        f"/api/monitor/history?from={to_ts}&to={from_ts}",
        headers=auth_headers,
    )
    assert resp.status_code == 400
    resp = client.get(
        f"/api/monitor/history?from={from_ts}&to={from_ts + 40 * 86400}",
        headers=auth_headers,
    )
    assert resp.status_code == 400

    # Default range (last 24h) answers without params.
    resp = client.get("/api/monitor/history", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["points"] == []  # fixture samples are not "now"


def test_history_downsamples_to_cap(client, auth_headers):
    base = datetime(2026, 12, 1, 0, 0, 0)
    total = 3000  # one sample a minute for 50 hours
    db = SessionLocal()
    try:
        db.add_all(
            MonitorSample(
                ts=base + timedelta(minutes=i),
                cpu_percent=float(i % 100),
                network_json=json.dumps(
                    {"eth0": {"up_kbps": 2.0, "down_kbps": 4.0}}),
            )
            for i in range(total)
        )
        db.commit()
    finally:
        db.close()
    from_ts = int(base.replace(tzinfo=UTC).timestamp())
    to_ts = from_ts + total * 60
    resp = client.get(
        f"/api/monitor/history?from={from_ts}&to={to_ts}",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["interfaces"] == ["eth0"]
    assert 0 < len(body["points"]) <= monitor_service.MAX_HISTORY_POINTS
    # Buckets average: constant network rates survive averaging, and
    # point timestamps stay inside the requested range, ascending.
    assert all(
        p["network"]["eth0"] == {"up_kbps": 2.0, "down_kbps": 4.0}
        for p in body["points"]
    )
    timestamps = [p["ts"] for p in body["points"]]
    assert timestamps == sorted(timestamps)
    assert from_ts <= timestamps[0] and timestamps[-1] <= to_ts
