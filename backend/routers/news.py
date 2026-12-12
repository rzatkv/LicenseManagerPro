"""Panel news (v3.0.5; public).

GET /api/news reads news.json — raw.githubusercontent.com FIRST
(quota-free, cached 15 minutes), falling back to the repo-root file
(the panel operator publishes news by editing that one file in
GitHub — see README, "Publishing news"). The file is cached by mtime,
and the endpoint can never break the app: a missing file, invalid
JSON or a wrong shape all return an empty list instead of an error.

Item shape (both languages, so the panel renders news in the admin's
language without a translation round-trip):
  {"id": str, "title": {"en": str, "fa": str}, "body": {"en": str, "fa": str},
   "date": "YYYY-MM-DD", "link": optional str}
A plain-string title/body is accepted too and used for both languages.
"""

import json
import time
from pathlib import Path

import httpx
from fastapi import APIRouter

from config import GITHUB_RAW_BASE_URL, GITHUB_REPO

router = APIRouter()

NEWS_FILE = Path(__file__).resolve().parent.parent.parent / "news.json"

_cache = {"mtime": None, "items": []}

# Raw-fetch cache (403 root fix, 2026-12-12): the panel news is also
# published on GitHub, so the endpoint tries raw.githubusercontent.com
# FIRST (quota-free, no API call at all) and falls back to the local
# repo file when raw is unreachable or invalid. The raw copy is
# cached for 15 minutes (a news publish is a rare event); a failed
# fetch is cached for 60 seconds so a dashboard refresh storm never
# hammers the raw host. The endpoint can never break the app: any
# failure degrades to the local file, then to an empty list.
_RAW_NEWS_URL = f"{GITHUB_RAW_BASE_URL}/{GITHUB_REPO}/main/news.json"
_RAW_CACHE_TTL_SECONDS = 900
_RAW_CACHE_ERROR_TTL_SECONDS = 60
_RAW_CACHE = {"expires_at": 0.0, "items": None}
_RAW_TIMEOUT_SECONDS = 5.0


def _normalize_text(value):
    """Accept {"en": .., "fa": ..} or a plain string; always return both."""
    if isinstance(value, dict):
        en = str(value.get("en") or value.get("fa") or "")
        fa = str(value.get("fa") or value.get("en") or "")
        return {"en": en, "fa": fa}
    text = str(value or "")
    return {"en": text, "fa": text}


def _items_from_data(data):
    """Normalise a parsed news.json dict to the item list; [] when the
    shape is wrong. Shared by the local-file and raw-fetch paths so
    both serve identical items."""
    raw = data.get("items") if isinstance(data, dict) else None
    items = []
    if isinstance(raw, list):
        for entry in raw:
            if not isinstance(entry, dict):
                continue
            title = _normalize_text(entry.get("title"))
            body = _normalize_text(entry.get("body"))
            if not title["en"] and not title["fa"]:
                continue
            items.append({
                "id": str(entry.get("id") or len(items)),
                "title": title,
                "body": body,
                "date": str(entry.get("date") or ""),
                "link": str(entry.get("link") or "") or None,
            })
    return items


def _load_items():
    try:
        mtime = NEWS_FILE.stat().st_mtime
    except OSError:
        return []
    if _cache["mtime"] == mtime:
        return _cache["items"]
    try:
        data = json.loads(NEWS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        _cache["mtime"] = mtime
        _cache["items"] = []
        return []
    items = _items_from_data(data)
    _cache["mtime"] = mtime
    _cache["items"] = items
    return items


def _fetch_raw_items():
    """Fetch news.json from the raw host (quota-free). Returns the item
    list, or None when raw is unreachable/invalid (the caller then
    falls back to the local file). Results — including failures — are
    cached, so a burst of dashboard loads costs at most one raw fetch
    per 15 minutes (one per minute while raw is down)."""
    now = time.time()
    if now < _RAW_CACHE["expires_at"]:
        return _RAW_CACHE["items"]
    items = None
    try:
        response = httpx.get(
            _RAW_NEWS_URL, timeout=_RAW_TIMEOUT_SECONDS, trust_env=False
        )
        if response.status_code == 200:
            data = response.json()
            if isinstance(data, dict) and isinstance(data.get("items"), list):
                items = _items_from_data(data)
    except Exception:
        items = None
    ttl = _RAW_CACHE_TTL_SECONDS if items is not None else _RAW_CACHE_ERROR_TTL_SECONDS
    _RAW_CACHE.update({"expires_at": now + ttl, "items": items})
    return items


@router.get("")
def list_news():
    """Panel news, newest first. PUBLIC (v3.0.5): news is meant to be
    read by every panel user, and the same file is public on GitHub.
    Raw first (fresh from GitHub, no API quota used), local repo file
    as fallback, empty list when both are missing."""
    raw_items = _fetch_raw_items()
    return {"items": raw_items if raw_items is not None else _load_items()}
