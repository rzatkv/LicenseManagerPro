"""System monitor (aaPanel-style): /proc sampling + history queries.

A background daemon thread (started from main.py's lifespan) samples
the host once a minute and stores one MonitorSample row per cycle:

- load averages            /proc/loadavg
- CPU busy %               delta of the aggregate "cpu" line of
                           /proc/stat between samples
- memory / swap used %     /proc/meminfo
- disk KB/s + IOPS         delta of /proc/diskstats, whole disks only
                           (partitions and loop/ram devices skipped),
                           summed across disks
- network up/down KB/s     delta of /proc/net/dev per interface
                           (loopback excluded), stored as JSON text

/proc only, no new dependencies: the panel runs as the unprivileged
user ``lmp`` and /proc is world-readable, so no sudo is involved.

Settings (system_settings, own typed endpoint in routers/monitor.py —
never via the generic settings PUT):
- ``monitor_enabled``         "on" (default) | "off"; checked live
                              every cycle, so toggling needs no restart
- ``monitor_retention_days``  default "30", valid 1..365; rows older
                              than this are pruned every sample cycle

Counter resets / wraparound (reboot, interface recreated, ...): a
negative delta reads as a 0 rate for that cycle, never a negative or
astronomical spike. The first sample after startup (and the first
after re-enabling) has no previous counters, so its rates are 0 while
load / memory / swap are real.
"""
import json
import logging
import os
import re
import threading
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, text
from sqlalchemy.orm import Session

from models import MonitorSample
from services.settings import get_setting_default

logger = logging.getLogger(__name__)

SAMPLE_INTERVAL_SECONDS = 60
FIRST_SAMPLE_DELAY_SECONDS = 5
MAX_HISTORY_POINTS = 1500
DEFAULT_RETENTION_DAYS = 30
MIN_RETENTION_DAYS = 1
MAX_RETENTION_DAYS = 365

# Whole disks only: sd/vd/xvd[a-z]+, nvme<n>n<m>, mmcblk<n>. Anything
# with a partition suffix (sda1, nvme0n1p2, mmcblk0p1) and loop*/ram*
# devices never match, so I/O is not double-counted.
_WHOLE_DISK_RE = re.compile(
    r"^(?:sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$"
)

# Numeric sample fields, in contract order.
_VALUE_FIELDS = (
    "load1",
    "load5",
    "load15",
    "cpu_percent",
    "memory_percent",
    "swap_percent",
    "disk_read_kbps",
    "disk_write_kbps",
    "disk_read_iops",
    "disk_write_iops",
)


# ---------------------------------------------------------------------------
# /proc parsers (pure functions over file text, unit-tested directly)
# ---------------------------------------------------------------------------

def parse_loadavg(text_content: str) -> tuple[float, float, float]:
    """First three floats of /proc/loadavg: 1/5/15-minute load."""
    parts = text_content.split()
    return float(parts[0]), float(parts[1]), float(parts[2])


def parse_cpu_times(text_content: str) -> tuple[int, int]:
    """(busy, total) jiffies from the aggregate "cpu" line of /proc/stat.

    Fields: user nice system idle iowait irq softirq steal guest
    guest_nice. guest/guest_nice are already counted inside user/nice,
    so they are excluded from the total. busy = total - idle - iowait.
    """
    for line in text_content.splitlines():
        parts = line.split()
        if parts and parts[0] == "cpu":
            values = [int(v) for v in parts[1:9]]
            total = sum(values)
            idle_all = values[3] + values[4]  # idle + iowait
            return total - idle_all, total
    raise ValueError("no aggregate cpu line in /proc/stat")


def parse_meminfo(text_content: str) -> tuple[float, float]:
    """(memory_used_percent, swap_used_percent) from /proc/meminfo.

    Memory used = (1 - MemAvailable/MemTotal) * 100 (MemAvailable is
    the kernel's own estimate of what can be allocated without
    swapping). Swap is 0 when the host has no swap.
    """
    fields = {}
    for line in text_content.splitlines():
        name, sep, rest = line.partition(":")
        if sep:
            fields[name.strip()] = int(rest.split()[0])
    mem_total = fields["MemTotal"]
    mem_available = fields.get("MemAvailable", fields.get("MemFree", 0))
    memory_percent = (1 - mem_available / mem_total) * 100 if mem_total else 0.0
    swap_total = fields.get("SwapTotal", 0)
    swap_free = fields.get("SwapFree", 0)
    swap_percent = (
        (swap_total - swap_free) / swap_total * 100 if swap_total else 0.0
    )
    return memory_percent, swap_percent


def parse_diskstats(text_content: str) -> dict:
    """Summed whole-disk counters from /proc/diskstats.

    Per line: major minor name, then reads_completed (field 4),
    reads_merged, sectors_read (6), time_reading, writes_completed
    (8), writes_merged, sectors_written (10), ... (1-based fields;
    indices 3/5/7/9 after the split). Partitions are skipped so a
    disk and its partitions are never both counted.
    """
    totals = {
        "reads": 0,
        "sectors_read": 0,
        "writes": 0,
        "sectors_written": 0,
    }
    for line in text_content.splitlines():
        parts = line.split()
        if len(parts) < 10 or not _WHOLE_DISK_RE.match(parts[2]):
            continue
        totals["reads"] += int(parts[3])
        totals["sectors_read"] += int(parts[5])
        totals["writes"] += int(parts[7])
        totals["sectors_written"] += int(parts[9])
    return totals


def parse_net_dev(text_content: str) -> dict[str, tuple[int, int]]:
    """{interface: (rx_bytes, tx_bytes)} from /proc/net/dev, sans lo.

    After the colon: rx bytes is field 1, tx bytes field 9 (indices
    0 and 8). The two header lines carry no usable counters.
    """
    interfaces = {}
    for line in text_content.splitlines():
        name, sep, rest = line.partition(":")
        if not sep:
            continue
        name = name.strip()
        fields = rest.split()
        if not name or name == "lo" or len(fields) < 9:
            continue
        try:
            interfaces[name] = (int(fields[0]), int(fields[8]))
        except ValueError:
            continue  # header line ("bytes packets ...")
    return interfaces


def _read(proc_root: str, name: str) -> str:
    with open(os.path.join(proc_root, name), encoding="utf-8") as fh:
        return fh.read()


def read_counters(proc_root: str = "/proc") -> dict:
    """One raw snapshot of every /proc source the sampler needs."""
    load1, load5, load15 = parse_loadavg(_read(proc_root, "loadavg"))
    memory_percent, swap_percent = parse_meminfo(_read(proc_root, "meminfo"))
    return {
        "load1": load1,
        "load5": load5,
        "load15": load15,
        "memory_percent": memory_percent,
        "swap_percent": swap_percent,
        "cpu": parse_cpu_times(_read(proc_root, "stat")),
        "disk": parse_diskstats(_read(proc_root, "diskstats")),
        "net": parse_net_dev(_read_net_dev(proc_root)),
    }


def _read_net_dev(proc_root: str) -> str:
    with open(os.path.join(proc_root, "net", "dev"), encoding="utf-8") as fh:
        return fh.read()


# ---------------------------------------------------------------------------
# Rate computation
# ---------------------------------------------------------------------------

def _rate(delta: float, elapsed: float) -> float:
    """Per-second rate; a counter reset (negative delta) reads as 0."""
    if elapsed <= 0 or delta < 0:
        return 0.0
    return delta / elapsed


def compute_sample(counters: dict, prev: dict | None, epoch: float) -> dict:
    """Turn raw counters + the previous snapshot into sample values.

    ``prev`` is the state dict returned alongside the last sample
    ({"epoch", "cpu", "disk", "net"}), or None for the first sample —
    rates are then all 0. Returns the value dict for MonitorSample
    (network as a plain dict; the caller JSON-encodes it).
    """
    values = {
        "load1": counters["load1"],
        "load5": counters["load5"],
        "load15": counters["load15"],
        "cpu_percent": 0.0,
        "memory_percent": counters["memory_percent"],
        "swap_percent": counters["swap_percent"],
        "disk_read_kbps": 0.0,
        "disk_write_kbps": 0.0,
        "disk_read_iops": 0.0,
        "disk_write_iops": 0.0,
        "network": {
            iface: {"up_kbps": 0.0, "down_kbps": 0.0}
            for iface in counters["net"]
        },
    }
    if prev is None:
        return values
    elapsed = epoch - prev["epoch"]
    if elapsed <= 0:
        return values

    busy, total = counters["cpu"]
    prev_busy, prev_total = prev["cpu"]
    total_delta = total - prev_total
    if total_delta > 0:
        cpu_percent = (busy - prev_busy) / total_delta * 100
        values["cpu_percent"] = min(100.0, max(0.0, cpu_percent))

    disk, prev_disk = counters["disk"], prev["disk"]
    # Sectors are always 512 bytes in /proc/diskstats, whatever the
    # device's real block size: KB/s = sectors * 512 / 1024 / elapsed.
    values["disk_read_kbps"] = _rate(
        (disk["sectors_read"] - prev_disk["sectors_read"]) * 512 / 1024,
        elapsed,
    )
    values["disk_write_kbps"] = _rate(
        (disk["sectors_written"] - prev_disk["sectors_written"]) * 512 / 1024,
        elapsed,
    )
    values["disk_read_iops"] = _rate(disk["reads"] - prev_disk["reads"], elapsed)
    values["disk_write_iops"] = _rate(
        disk["writes"] - prev_disk["writes"], elapsed
    )

    for iface, (rx, tx) in counters["net"].items():
        prev_rx_tx = prev["net"].get(iface)
        if prev_rx_tx is None:
            continue  # interface appeared since last sample: rates 0
        prev_rx, prev_tx = prev_rx_tx
        values["network"][iface] = {
            "up_kbps": _rate((tx - prev_tx) / 1024, elapsed),
            "down_kbps": _rate((rx - prev_rx) / 1024, elapsed),
        }
    return values


def _state(counters: dict, epoch: float) -> dict:
    return {
        "epoch": epoch,
        "cpu": counters["cpu"],
        "disk": counters["disk"],
        "net": counters["net"],
    }


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

def monitor_enabled(db: Session) -> bool:
    return get_setting_default(db, "monitor_enabled", "on") == "on"


def retention_days(db: Session) -> int:
    """Configured retention, clamped to the validated 1..365 range
    (default 30 when unset or unparsable)."""
    try:
        value = int(
            get_setting_default(
                db, "monitor_retention_days", str(DEFAULT_RETENTION_DAYS)
            )
        )
    except (TypeError, ValueError):
        value = DEFAULT_RETENTION_DAYS
    return min(MAX_RETENTION_DAYS, max(MIN_RETENTION_DAYS, value))


# ---------------------------------------------------------------------------
# Sampling + retention
# ---------------------------------------------------------------------------

def prune_old_samples(db: Session, days: int, now: datetime | None = None) -> int:
    """Delete samples older than ``days``; returns the deleted count.
    Caller commits."""
    cutoff = (now or _utcnow()) - timedelta(days=days)
    return (
        db.query(MonitorSample)
        .filter(MonitorSample.ts < cutoff)
        .delete(synchronize_session=False)
    )


def sample_once(
    db: Session,
    prev: dict | None,
    proc_root: str = "/proc",
    now: datetime | None = None,
) -> dict:
    """Take one sample, store it, prune by retention; return new state.

    Assumes the caller already checked monitor_enabled. Commits.
    """
    now = now or _utcnow()
    epoch = now.replace(tzinfo=UTC).timestamp()
    counters = read_counters(proc_root)
    values = compute_sample(counters, prev, epoch)
    row = MonitorSample(
        ts=now,
        network_json=json.dumps(values.pop("network")),
        **values,
    )
    db.add(row)
    prune_old_samples(db, retention_days(db), now=now)
    db.commit()
    return _state(counters, epoch)


def clear_samples(db: Session) -> int:
    """Delete every stored sample; returns the deleted count. Commits."""
    deleted = db.query(MonitorSample).delete(synchronize_session=False)
    db.commit()
    return deleted


def _utcnow() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


# ---------------------------------------------------------------------------
# Sampler thread
# ---------------------------------------------------------------------------

_sampler_thread: threading.Thread | None = None
_sampler_lock = threading.Lock()


def _sampler_loop() -> None:
    from database import SessionLocal

    prev = None
    delay = FIRST_SAMPLE_DELAY_SECONDS
    while True:
        time.sleep(delay)
        delay = SAMPLE_INTERVAL_SECONDS
        db = SessionLocal()
        try:
            if not monitor_enabled(db):
                # Disabled: skip sampling but keep the thread, and drop
                # the previous counters so the first sample after
                # re-enabling does not average rates over the whole
                # disabled period (its rates read 0, like a restart).
                prev = None
                continue
            prev = sample_once(db, prev)
        except Exception:  # noqa: BLE001 - the sampler must never crash the app
            logger.exception("Monitor sampler cycle failed; will retry next cycle")
            try:
                db.rollback()
            except Exception:  # noqa: BLE001
                pass
            prev = None
        finally:
            db.close()


def start_monitor_sampler() -> threading.Thread | None:
    """Start the sampler daemon thread (once). Returns the thread, or
    None when it must not run: under pytest (PYTEST_CURRENT_TEST is
    set while a test executes; the lifespan runs inside TestClient
    within a test) or when LMP_DISABLE_MONITOR_SAMPLER=1."""
    global _sampler_thread
    if os.environ.get("LMP_DISABLE_MONITOR_SAMPLER") == "1":
        logger.info("Monitor sampler disabled via LMP_DISABLE_MONITOR_SAMPLER")
        return None
    if "PYTEST_CURRENT_TEST" in os.environ:
        return None
    with _sampler_lock:
        if _sampler_thread is not None and _sampler_thread.is_alive():
            return _sampler_thread
        _sampler_thread = threading.Thread(
            target=_sampler_loop, name="lmp-monitor-sampler", daemon=True
        )
        _sampler_thread.start()
        logger.info("Monitor sampler started (every %ds)", SAMPLE_INTERVAL_SECONDS)
        return _sampler_thread


# ---------------------------------------------------------------------------
# Status + history (the router's contract shapes)
# ---------------------------------------------------------------------------

def _epoch(ts: datetime) -> int:
    return int(ts.replace(tzinfo=UTC).timestamp())


def _serialize(ts_epoch: int, values: dict, network: dict) -> dict:
    point = {"ts": ts_epoch}
    for field in _VALUE_FIELDS:
        point[field] = round(float(values[field]), 2)
    point["network"] = {
        iface: {
            "up_kbps": round(float(rates.get("up_kbps", 0.0)), 2),
            "down_kbps": round(float(rates.get("down_kbps", 0.0)), 2),
        }
        for iface, rates in sorted(network.items())
    }
    return point


def _row_network(row: MonitorSample) -> dict:
    try:
        network = json.loads(row.network_json or "{}")
    except (ValueError, TypeError):
        return {}
    return network if isinstance(network, dict) else {}


def _data_size_bytes(db: Session, sample_count: int) -> int:
    """Honest size of the stored samples; never raises.

    MySQL: the table's real data_length + index_length from
    information_schema. Anything else (SQLite in tests/dev — where
    page_count*page_size would be the WHOLE database, not this
    table): estimate sample_count * (220 + average network_json
    length) bytes per row.
    """
    try:
        if db.bind is not None and db.bind.dialect.name == "mysql":
            size = db.execute(
                text(
                    "SELECT COALESCE(SUM(data_length + index_length), 0) "
                    "FROM information_schema.TABLES "
                    "WHERE table_schema = DATABASE() "
                    "AND table_name = 'monitor_samples'"
                )
            ).scalar()
            return int(size or 0)
        avg_network_len = db.query(
            func.avg(func.length(MonitorSample.network_json))
        ).scalar()
        per_row = 220 + int(avg_network_len or 0)
        return int(sample_count * per_row)
    except Exception:  # noqa: BLE001 - size must never break status
        logger.warning("Could not compute monitor data size", exc_info=True)
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return int(sample_count * 256)


def monitor_status(db: Session) -> dict:
    latest_row = (
        db.query(MonitorSample).order_by(MonitorSample.ts.desc()).first()
    )
    sample_count = db.query(func.count(MonitorSample.id)).scalar() or 0
    latest = None
    interfaces: list[str] = []
    if latest_row is not None:
        network = _row_network(latest_row)
        interfaces = sorted(network)
        latest = _serialize(
            _epoch(latest_row.ts),
            {field: getattr(latest_row, field) for field in _VALUE_FIELDS},
            network,
        )
    else:
        # No samples yet (fresh install / just cleared): still tell
        # the page which interfaces exist, straight from /proc.
        try:
            interfaces = sorted(parse_net_dev(_read_net_dev("/proc")))
        except Exception:  # noqa: BLE001
            interfaces = []
    return {
        "enabled": monitor_enabled(db),
        "retention_days": retention_days(db),
        "data_size_bytes": _data_size_bytes(db, sample_count),
        "sample_count": int(sample_count),
        "interfaces": interfaces,
        "latest": latest,
    }


def monitor_history(db: Session, from_epoch: int, to_epoch: int) -> dict:
    """Points in [from, to], downsampled to <= MAX_HISTORY_POINTS by
    averaging equal time buckets when the range holds more samples.
    Network rates average over the samples in the bucket that carry
    that interface."""
    from_dt = datetime.fromtimestamp(from_epoch, tz=UTC).replace(tzinfo=None)
    to_dt = datetime.fromtimestamp(to_epoch, tz=UTC).replace(tzinfo=None)
    rows = (
        db.query(MonitorSample)
        .filter(MonitorSample.ts >= from_dt, MonitorSample.ts <= to_dt)
        .order_by(MonitorSample.ts.asc())
        .all()
    )
    interfaces = sorted({iface for row in rows for iface in _row_network(row)})
    if len(rows) <= MAX_HISTORY_POINTS:
        points = [
            _serialize(
                _epoch(row.ts),
                {field: getattr(row, field) for field in _VALUE_FIELDS},
                _row_network(row),
            )
            for row in rows
        ]
        return {"interfaces": interfaces, "points": points}

    bucket_width = (to_epoch - from_epoch) / MAX_HISTORY_POINTS
    buckets: dict[int, list[MonitorSample]] = {}
    for row in rows:
        index = int((_epoch(row.ts) - from_epoch) / bucket_width)
        index = min(MAX_HISTORY_POINTS - 1, max(0, index))
        buckets.setdefault(index, []).append(row)

    points = []
    for index in sorted(buckets):
        bucket = buckets[index]
        values = {
            field: sum(getattr(row, field) for row in bucket) / len(bucket)
            for field in _VALUE_FIELDS
        }
        network_totals: dict[str, dict[str, float]] = {}
        network_counts: dict[str, int] = {}
        for row in bucket:
            for iface, rates in _row_network(row).items():
                totals = network_totals.setdefault(
                    iface, {"up_kbps": 0.0, "down_kbps": 0.0}
                )
                totals["up_kbps"] += float(rates.get("up_kbps", 0.0))
                totals["down_kbps"] += float(rates.get("down_kbps", 0.0))
                network_counts[iface] = network_counts.get(iface, 0) + 1
        network = {
            iface: {
                key: totals[key] / network_counts[iface] for key in totals
            }
            for iface, totals in network_totals.items()
        }
        mean_ts = int(sum(_epoch(row.ts) for row in bucket) / len(bucket))
        points.append(_serialize(mean_ts, values, network))
    return {"interfaces": interfaces, "points": points}
