"""Threat-intelligence IP feeds for the WAF suspicious-IP challenge.

Reza's spec (2026-12-14): suspicious IPs are detected automatically
by searching IP databases. This module downloads free, no-account
reputation lists over HTTPS into ``<install>/waf/threat/`` and answers
``lookup(ip) -> source name | None`` from parsed CIDR ranges (bisect,
like services.geoip):

* ``firehol``  — FireHOL level1 (known malicious / bogon ranges)
* ``spamhaus`` — Spamhaus DROP + DROPv6 (hijacked / criminal ranges)
* ``tor``      — Tor bulk exit-node list
* ``ipsum``    — IPsum aggregated blocklists (only IPs on >= 3 lists)

The installer downloads the same files on install/repair; a systemd
timer (license-manager-feed-update, daily 08:00 server local time,
installed by install.sh) runs backend/feed_updater.py, the WAF
worker refreshes anything still stale/missing as a safety net, and
the panel offers a manual update (POST /api/waf/threat-feeds/update).
Every download is validated (not empty/HTML, parsed, sane entry
count vs the current file) before an atomic replace; any failure
keeps the previous file, records last_attempt_at/last_error in
threat/.feed-status.json for the panel UI, and only logs — a feed
problem must never break the panel or the site. A missing feed
simply never matches. Parsed caches key on file mtime/size, so the
running panel picks up replaced files without a restart.

Tor source note (2026-12-15): check.torproject.org is unreachable
from the panel's Iran server (the list showed "not downloaded" while
the GitHub/Spamhaus feeds succeeded; the same URL works from
elsewhere). dan.me.uk's exit list is therefore primary, the Tor
Project bulk list and a GitHub mirror are fallbacks, tried in order.

Non-global ranges (private, loopback, link-local, multicast,
reserved — FireHOL level1 ships bogons like 10.0.0.0/8) are dropped
at parse time so LAN/loopback visitors can never be flagged.
"""
import bisect
import ipaddress
import json
import logging
import os
import threading
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

from services import geoip

logger = logging.getLogger(__name__)

# name -> file, sources, parser kind, minimum usable entries.
# ``sources`` is a list of alternatives tried in order; each
# alternative is a list of URLs whose bodies concatenate (Spamhaus
# v4+v6). Tor has three alternatives (see module docstring).
FEEDS: dict[str, dict] = {
    "firehol": {
        "file": "firehol_level1.netset",
        "sources": [[
            "https://raw.githubusercontent.com/firehol/blocklist-ipsets"
            "/master/firehol_level1.netset",
        ]],
        "kind": "cidr",
        "min_entries": 100,
    },
    "spamhaus": {
        "file": "spamhaus_drop.txt",
        "sources": [[
            "https://www.spamhaus.org/drop/drop.txt",
            "https://www.spamhaus.org/drop/dropv6.txt",
        ]],
        "kind": "spamhaus",
        "min_entries": 100,
    },
    "tor": {
        "file": "tor_exits.txt",
        "sources": [
            ["https://www.dan.me.uk/torlist/?exit"],
            ["https://check.torproject.org/torbulkexitlist"],
            ["https://raw.githubusercontent.com/SecOps-Institute/"
             "Tor-IP-Addresses/master/tor-exit-nodes.lst"],
        ],
        "kind": "plain_ip",
        "min_entries": 100,
    },
    "ipsum": {
        "file": "ipsum.txt",
        "sources": [[
            "https://raw.githubusercontent.com/stamparm/ipsum"
            "/master/ipsum.txt",
        ]],
        "kind": "ipsum",
        "min_entries": 1000,
    },
}

IPSUM_MIN_LISTS = 3
REFRESH_AFTER_SECONDS = 24 * 3600
DOWNLOAD_TIMEOUT_SECONDS = 60
MAX_FEED_BYTES = 32 * 1024 * 1024
USER_AGENT = "LicenseManagerPro-WAF/1.0 (+threat-feed refresh)"


def threat_dir() -> Path:
    return geoip.waf_dir() / "threat"


def feed_path(name: str) -> Path:
    return threat_dir() / FEEDS[name]["file"]


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------

def _add_network(ranges: dict, network) -> None:
    """Append a network's bounds unless it is not globally routable
    (private/loopback/reserved bogons must never flag a visitor)."""
    if not network.is_global:
        return
    ranges[network.version].append(
        (int(network.network_address), int(network.broadcast_address)))


def parse_feed(name: str, text: str) -> dict[int, list[tuple[int, int]]]:
    """Parse one feed's text into {4: [(start, end)], 6: [...]}.

    Tolerant by design: comment lines and unparseable lines are
    skipped, never fatal — feed formats gain headers over time.
    """
    kind = FEEDS[name]["kind"]
    ranges: dict[int, list[tuple[int, int]]] = {4: [], 6: []}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line[0] in "#;":
            continue
        try:
            if kind == "ipsum":
                parts = line.split()
                if len(parts) < 2 or int(parts[1]) < IPSUM_MIN_LISTS:
                    continue
                token = parts[0]
            elif kind == "spamhaus":
                token = line.split(";")[0].strip()
            else:  # cidr / plain_ip: first whitespace token
                token = line.split()[0]
            if "/" in token:
                _add_network(ranges, ipaddress.ip_network(token, strict=False))
            else:
                addr = ipaddress.ip_address(token)
                _add_network(ranges, ipaddress.ip_network(addr))
        except ValueError:
            continue
    return ranges


class _FeedData:
    """Parsed ranges per feed: version -> (starts, ends) sorted."""

    def __init__(self):
        self.by_feed: dict[str, dict[int, tuple[list[int], list[int]]]] = {}
        self.counts: dict[str, int] = {}


_cache_lock = threading.Lock()
_cache: dict = {"key": None, "data": None}


def _load() -> _FeedData:
    data = _FeedData()
    for name in FEEDS:
        path = feed_path(name)
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        ranges = parse_feed(name, text)
        total = sum(len(v) for v in ranges.values())
        if not total:
            logger.warning("Threat feed %s has no usable entries: %s",
                           name, path)
            continue
        by_version = {}
        for version in (4, 6):
            ordered = sorted(ranges[version])
            # Merge overlaps so bisect on starts is exact.
            merged: list[tuple[int, int]] = []
            for start, end in ordered:
                if merged and start <= merged[-1][1] + 1:
                    if end > merged[-1][1]:
                        merged[-1] = (merged[-1][0], end)
                else:
                    merged.append((start, end))
            by_version[version] = (
                [s for s, _ in merged], [e for _, e in merged])
        data.by_feed[name] = by_version
        data.counts[name] = total
    return data


def _data() -> _FeedData:
    """Cached parsed data; reloads when any feed file changes."""
    key_parts = []
    for name in FEEDS:
        try:
            stat = feed_path(name).stat()
            key_parts.append((name, stat.st_mtime_ns, stat.st_size))
        except OSError:
            key_parts.append((name, None, None))
    key = tuple(key_parts)
    with _cache_lock:
        if _cache["key"] == key:
            return _cache["data"]
        data = _load()
        _cache["key"] = key
        _cache["data"] = data
        return data


def lookup(ip: str, sources: dict | None = None) -> str | None:
    """Feed name listing ``ip``, or None. ``sources`` is the challenge
    settings sources dict: ``threat_feeds`` gates firehol/spamhaus/
    ipsum, ``tor`` gates the Tor list. Private/loopback never match.
    """
    if not ip:
        return None
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        return None
    if addr.version == 6 and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if not addr.is_global:
        return None
    sources = sources or {}
    data = _data()
    value = int(addr)
    for name in FEEDS:
        gate = "tor" if name == "tor" else "threat_feeds"
        if sources.get(gate, True) is False:
            continue
        by_version = data.by_feed.get(name)
        if not by_version:
            continue
        starts, ends = by_version[addr.version]
        idx = bisect.bisect_right(starts, value) - 1
        if idx >= 0 and value <= ends[idx]:
            return name
    return None


# ---------------------------------------------------------------------------
# Attempt tracking (threat/.feed-status.json) + status for the panel
# ---------------------------------------------------------------------------

def _status_path() -> Path:
    return threat_dir() / ".feed-status.json"


def _read_attempts() -> dict:
    try:
        data = json.loads(_status_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _record_attempt(name: str, ok: bool, error: str | None,
                    entries: int | None = None) -> None:
    """Persist last_attempt_at/last_error per feed (atomic replace).
    Best effort: a status-file failure never fails the refresh."""
    try:
        attempts = _read_attempts()
        now = int(time.time())
        entry = dict(attempts.get(name) or {})
        entry["last_attempt_at"] = now
        entry["last_error"] = None if ok else (error or "unknown error")[:200]
        if ok:
            entry["last_success_at"] = now
            if entries is not None:
                entry["entries"] = entries
        attempts[name] = entry
        directory = threat_dir()
        directory.mkdir(parents=True, exist_ok=True)
        tmp = _status_path().with_suffix(".json.tmp")
        tmp.write_text(json.dumps(attempts), encoding="utf-8")
        os.replace(tmp, _status_path())
    except OSError as exc:
        logger.warning("Could not record feed attempt for %s: %s",
                       name, exc)


def next_scheduled_update(now: datetime | None = None) -> int:
    """Epoch of the next daily 08:00 (server local time) timer run."""
    local_now = now or datetime.now().astimezone()
    candidate = local_now.replace(hour=8, minute=0, second=0,
                                  microsecond=0)
    if candidate <= local_now:
        candidate += timedelta(days=1)
    return int(candidate.timestamp())


def feed_status() -> list[dict]:
    """[{name, available, entries, updated_at, last_attempt_at,
    last_error}] for the panel UI, GeoIP included. ``updated_at`` is
    the data file's mtime (last successful download)."""
    data = _data()
    attempts = _read_attempts()
    out = []
    for name in FEEDS:
        try:
            updated = int(feed_path(name).stat().st_mtime)
        except OSError:
            updated = None
        attempt = attempts.get(name) or {}
        out.append({
            "name": name,
            "available": name in data.by_feed,
            "entries": data.counts.get(name, 0),
            "updated_at": updated,
            "last_attempt_at": attempt.get("last_attempt_at"),
            "last_error": attempt.get("last_error"),
        })
    attempt = attempts.get("geoip") or {}
    out.append({
        "name": "geoip",
        "available": geoip.available(),
        "entries": geoip.entry_count(),
        "updated_at": geoip.updated_at(),
        "last_attempt_at": attempt.get("last_attempt_at"),
        "last_error": attempt.get("last_error"),
    })
    return out


# ---------------------------------------------------------------------------
# Download / refresh (timer CLI + manual endpoint + worker safety net)
# ---------------------------------------------------------------------------

def _download(url: str) -> str:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(
            request, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
        body = response.read(MAX_FEED_BYTES + 1)
    if len(body) > MAX_FEED_BYTES:
        raise ValueError(f"feed too large: {url}")
    return body.decode("utf-8", errors="replace")


def validate_feed_text(name: str, text: str,
                       current_entries: int = 0) -> int:
    """Validate a downloaded feed body; returns usable entry count.
    Raises ValueError with a short reason for empty/HTML/truncated
    bodies — an error page or a cut-off download must never replace
    good data."""
    if not text or not text.strip():
        raise ValueError("empty response")
    head = text[:512].lstrip().lower()
    if head.startswith("<") or "<html" in head or "<!doctype" in head:
        raise ValueError("HTML error page instead of feed data")
    ranges = parse_feed(name, text)
    total = sum(len(v) for v in ranges.values())
    minimum = FEEDS[name]["min_entries"]
    if total < minimum:
        raise ValueError(
            f"only {total} usable entries (need >= {minimum})")
    if current_entries and total < current_entries * 0.5:
        raise ValueError(
            f"entry count dropped from {current_entries} to {total} "
            "(truncated download?)")
    return total


def _current_entries(name: str) -> int:
    return _data().counts.get(name, 0)


def refresh_feed_result(name: str, downloader=None) -> dict:
    """Download (trying each source alternative in order) + validate
    + atomically replace one feed file. Returns {ok, entries, error};
    on any failure the old file stays untouched."""
    fetch = downloader or _download
    spec = FEEDS[name]
    current = _current_entries(name)
    last_error = "no source configured"
    for urls in spec["sources"]:
        try:
            text = "\n".join(fetch(url) for url in urls)
            total = validate_feed_text(name, text, current)
        except Exception as exc:  # noqa: BLE001 - try next source
            last_error = f"{urls[0]}: {exc}"
            logger.warning("Threat feed %s source failed: %s",
                           name, last_error)
            continue
        try:
            directory = threat_dir()
            directory.mkdir(parents=True, exist_ok=True)
            path = feed_path(name)
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(text, encoding="utf-8")
            os.chmod(tmp, 0o644)
            os.replace(tmp, path)
        except OSError as exc:
            last_error = f"write failed: {exc}"
            logger.warning("Threat feed %s %s", name, last_error)
            break
        _record_attempt(name, True, None, total)
        logger.info("Threat feed %s refreshed: %d entries", name, total)
        return {"ok": True, "entries": total, "error": None}
    _record_attempt(name, False, last_error)
    return {"ok": False, "entries": current, "error": last_error[:200]}


def refresh_feed(name: str, downloader=None) -> bool:
    """Boolean wrapper (pre-existing callers/tests); details via
    refresh_feed_result / refresh_all."""
    return refresh_feed_result(name, downloader=downloader)["ok"]


def refresh_geoip(downloader=None) -> dict:
    """GeoIP country DB refresh with the same attempt tracking."""
    result = geoip.refresh(downloader=downloader)
    _record_attempt("geoip", result["ok"], result.get("error"),
                    result.get("entries"))
    return result


def refresh_all(downloader=None, geoip_downloader=None) -> dict:
    """Refresh every feed + GeoIP now (08:00 timer / manual update).
    Never raises; per-feed {ok, entries, error} results."""
    results = {}
    for name in FEEDS:
        try:
            results[name] = refresh_feed_result(name, downloader=downloader)
        except Exception as exc:  # noqa: BLE001 - never break caller
            logger.exception("Threat feed %s refresh crashed", name)
            results[name] = {"ok": False, "entries": 0,
                             "error": str(exc)[:200]}
    try:
        results["geoip"] = refresh_geoip(downloader=geoip_downloader)
    except Exception as exc:  # noqa: BLE001
        logger.exception("GeoIP refresh crashed")
        results["geoip"] = {"ok": False, "entries": 0,
                            "error": str(exc)[:200]}
    return results


# Worker safety net: do not hammer a failing source every minute.
RETRY_AFTER_SECONDS = 3600


def refresh_stale(now: float | None = None, downloader=None,
                  geoip_downloader=None) -> dict:
    """Refresh every feed (GeoIP included) that is missing or older
    than a day, at most one attempt per hour per feed. The 08:00
    systemd timer is the primary mechanism; this only covers a
    missing timer / long downtime. Never raises."""
    now = time.time() if now is None else now
    attempts = _read_attempts()
    results = {}
    targets = [(name, feed_path(name)) for name in FEEDS]
    targets.append(("geoip", geoip.geoip_path()))
    for name, path in targets:
        try:
            age = now - path.stat().st_mtime
        except OSError:
            age = None
        if age is not None and age < REFRESH_AFTER_SECONDS:
            continue
        last_attempt = (attempts.get(name) or {}).get("last_attempt_at")
        if last_attempt and now - last_attempt < RETRY_AFTER_SECONDS:
            continue
        try:
            if name == "geoip":
                results[name] = refresh_geoip(
                    downloader=geoip_downloader or downloader)
            else:
                results[name] = refresh_feed_result(name, downloader=downloader)
        except Exception:  # noqa: BLE001 - worker must never die
            logger.exception("Threat feed %s refresh crashed", name)
            results[name] = {"ok": False, "entries": 0,
                             "error": "refresh crashed"}
    return results
