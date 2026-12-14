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

The installer downloads the same files on install/repair; the WAF
worker refreshes them daily from here. Every download is validated
(parsed, sane entry count) before an atomic replace; any failure
keeps the previous file and only logs — a feed problem must never
break the panel or the site. A missing feed simply never matches.

Non-global ranges (private, loopback, link-local, multicast,
reserved — FireHOL level1 ships bogons like 10.0.0.0/8) are dropped
at parse time so LAN/loopback visitors can never be flagged.
"""
import bisect
import ipaddress
import logging
import os
import threading
import time
import urllib.request
from pathlib import Path

from services import geoip

logger = logging.getLogger(__name__)

# name -> (filename, url, parser kind). Spamhaus v4+v6 land in one
# file (installer concatenates; the refresher below does the same).
FEEDS: dict[str, dict] = {
    "firehol": {
        "file": "firehol_level1.netset",
        "urls": [
            "https://raw.githubusercontent.com/firehol/blocklist-ipsets"
            "/master/firehol_level1.netset",
        ],
        "kind": "cidr",
        "min_entries": 100,
    },
    "spamhaus": {
        "file": "spamhaus_drop.txt",
        "urls": [
            "https://www.spamhaus.org/drop/drop.txt",
            "https://www.spamhaus.org/drop/dropv6.txt",
        ],
        "kind": "spamhaus",
        "min_entries": 100,
    },
    "tor": {
        "file": "tor_exits.txt",
        "urls": ["https://check.torproject.org/torbulkexitlist"],
        "kind": "plain_ip",
        "min_entries": 100,
    },
    "ipsum": {
        "file": "ipsum.txt",
        "urls": [
            "https://raw.githubusercontent.com/stamparm/ipsum"
            "/master/ipsum.txt",
        ],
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


def feed_status() -> list[dict]:
    """[{name, available, entries, updated_at}] for the panel UI."""
    data = _data()
    out = []
    for name in FEEDS:
        try:
            updated = int(feed_path(name).stat().st_mtime)
        except OSError:
            updated = None
        out.append({
            "name": name,
            "available": name in data.by_feed,
            "entries": data.counts.get(name, 0),
            "updated_at": updated,
        })
    return out


# ---------------------------------------------------------------------------
# Download / refresh (worker + repair share the same files)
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


def refresh_feed(name: str, downloader=None) -> bool:
    """Download + validate + atomically replace one feed file.
    Returns True on success; on any failure the old file stays."""
    fetch = downloader or _download
    spec = FEEDS[name]
    try:
        text = "\n".join(fetch(url) for url in spec["urls"])
    except Exception as exc:  # noqa: BLE001 - warn-only by contract
        logger.warning("Threat feed %s download failed: %s", name, exc)
        return False
    ranges = parse_feed(name, text)
    total = sum(len(v) for v in ranges.values())
    if total < spec["min_entries"]:
        logger.warning(
            "Threat feed %s rejected: only %d usable entries", name, total)
        return False
    try:
        directory = threat_dir()
        directory.mkdir(parents=True, exist_ok=True)
        path = feed_path(name)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except OSError as exc:
        logger.warning("Threat feed %s write failed: %s", name, exc)
        return False
    logger.info("Threat feed %s refreshed: %d entries", name, total)
    return True


def refresh_stale(now: float | None = None, downloader=None) -> dict:
    """Refresh every feed that is missing or older than a day.
    Called from the WAF worker loop; never raises."""
    now = time.time() if now is None else now
    results = {}
    for name in FEEDS:
        try:
            age = now - feed_path(name).stat().st_mtime
        except OSError:
            age = None
        if age is not None and age < REFRESH_AFTER_SECONDS:
            continue
        try:
            results[name] = refresh_feed(name, downloader=downloader)
        except Exception:  # noqa: BLE001 - worker must never die
            logger.exception("Threat feed %s refresh crashed", name)
            results[name] = False
    return results
