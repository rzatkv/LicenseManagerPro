"""Suspicious-IP challenge (Cloudflare-style) for the WAF.

Reza's spec (2026-12-14): only suspicious IPs see a challenge before
the site loads; detection is automatic (threat-IP databases via
services.threat_feeds + behavior from our own WAF log); blacklisted
country/IP still gets the BLOCK error first (nginx runs every block
rule before the auth_request that reaches this code — see
services.waf config generation); no math captcha — stage 1 is a
Turnstile-style checkbox with invisible checks (JS proof-of-work,
timing, browser signals), stage 2 (only when stage 1 cannot verify)
is a Google-style image-selection grid; passing sets a signed cookie
so the visitor is not challenged again until it expires.

This module is the decision/crypto core; HTTP lives in
routers.waf_challenge, tile drawings in services.waf_challenge_images.

Fail-open contract: any error in the check path lets the visitor
through (and logs). The site must never go down because of this
feature. Fail-open never applies to a FAILED captcha.
"""
import base64
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import secrets
import threading
import time
from collections import Counter
from pathlib import Path

from config import SECRET_KEY
from services import geoip, threat_feeds

logger = logging.getLogger(__name__)

COOKIE_NAME = "lmp_waf_pass"
_COOKIE_DOMAIN = b"lmp-waf-challenge-cookie-v1"
_TOKEN_DOMAIN = b"lmp-waf-challenge-token-v1"
_SECRET_FILE = "challenge.secret"

STAGE1_TOKEN_TTL_SECONDS = 600
STAGE2_TOKEN_TTL_SECONDS = 300
# A human reads the page, moves to the checkbox and clicks; a bot
# script fires instantly. Below this the checkbox alone cannot pass.
MIN_HUMAN_MS = 700
MAX_NEXT_LENGTH = 512


# ---------------------------------------------------------------------------
# Signed payloads (cookie + stage tokens)
# ---------------------------------------------------------------------------

def _sign(domain: bytes, payload: dict) -> str:
    # Strip base64 padding: a cookie value containing "=" gets
    # double-quoted by Starlette/http.cookies and browsers return it
    # quoted, which made the pass cookie unverifiable (challenge
    # loop) for most IP lengths. No "=" -> never quoted.
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
    mac = hmac.new(
        hashlib.sha256(domain + b":" + SECRET_KEY.encode()).digest(),
        body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{mac}"


def _unsign(domain: bytes, token: str) -> dict | None:
    try:
        body, mac = token.rsplit(".", 1)
    except (ValueError, AttributeError):
        return None
    key = hashlib.sha256(domain + b":" + SECRET_KEY.encode()).digest()
    # Accept legacy padded bodies (stage tokens/cookies issued
    # before padding was stripped) as well as current unpadded ones.
    candidates = {body, body.rstrip("=")}
    if not any(hmac.compare_digest(
            mac, hmac.new(key, c.encode(), hashlib.sha256).hexdigest())
            for c in candidates):
        return None
    try:
        padded = body + "=" * (-len(body) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode()))
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def _ua_hash(ua: str) -> str:
    return hashlib.sha256((ua or "").encode()).hexdigest()[:16]


def make_cookie(ip: str, ua: str, hours: int,
                now: float | None = None) -> tuple[str, int]:
    """(cookie value, max-age seconds), bound to IP + UA hash."""
    now = time.time() if now is None else now
    max_age = max(1, int(hours)) * 3600
    value = _sign(_COOKIE_DOMAIN, {
        "ip": ip, "ua": _ua_hash(ua), "exp": int(now) + max_age,
    })
    return value, max_age


def verify_cookie(value: str | None, ip: str, ua: str,
                  now: float | None = None) -> bool:
    if not value:
        return False
    payload = _unsign(_COOKIE_DOMAIN, value)
    if payload is None:
        return False
    now = time.time() if now is None else now
    return (
        payload.get("ip") == ip
        and payload.get("ua") == _ua_hash(ua)
        and int(payload.get("exp", 0)) > now
    )


def cookie_from_header(header: str | None) -> str | None:
    for part in (header or "").split(";"):
        name, _, value = part.strip().partition("=")
        if name == COOKIE_NAME and value:
            # Legacy cookies were issued double-quoted (value held
            # "="); browsers return the quotes. Strip one pair so
            # already-issued cookies verify without re-solving.
            if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
                value = value[1:-1]
            return value
    return None


# ---------------------------------------------------------------------------
# Internal check secret (nginx auth_request -> backend)
# ---------------------------------------------------------------------------

def check_secret() -> str:
    """Shared secret embedded in the generated nginx config so only
    nginx's internal auth_request location can ask for a verdict
    (a direct caller spoofing X-Real-IP gets a meaningless 204).
    Stored in waf/challenge.secret (0600), created on first use."""
    path = geoip.waf_dir() / _SECRET_FILE
    try:
        value = path.read_text(encoding="utf-8").strip()
        if len(value) >= 32:
            return value
    except OSError:
        pass
    value = secrets.token_hex(32)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value + "\n", encoding="utf-8")
        os.chmod(path, 0o600)
    except OSError:
        logger.exception("Could not persist WAF challenge secret")
    return value


# ---------------------------------------------------------------------------
# Settings cache for the auth_request hot path (5s TTL, invalidated
# on every WAF settings save so toggles apply immediately)
# ---------------------------------------------------------------------------

_settings_cache: dict = {"at": 0.0, "value": None}


def cached_settings(loader) -> tuple[dict, dict]:
    now = time.time()
    if _settings_cache["value"] is not None and \
            now - _settings_cache["at"] < 5:
        return _settings_cache["value"]
    value = loader()
    _settings_cache.update(at=now, value=value)
    return value


def invalidate_settings_cache() -> None:
    _settings_cache.update(at=0.0, value=None)


# ---------------------------------------------------------------------------
# Suspicion scoring
# ---------------------------------------------------------------------------

_behavior_cache: dict = {"key": None, "at": 0.0, "counters": {}}
_behavior_lock = threading.Lock()
BEHAVIOR_CACHE_SECONDS = 30


def _behavior_counters(window_minutes: int, now: float) -> dict:
    """Per-IP {blocked, requests} from the WAF log tail, cached 30s
    so a burst of auth_request checks never re-parses 16MB per hit."""
    from services import waf as waf_service

    with _behavior_lock:
        if (now - _behavior_cache["at"] < BEHAVIOR_CACHE_SECONDS
                and _behavior_cache["key"] == window_minutes):
            return _behavior_cache["counters"]
    cutoff = now - window_minutes * 60
    counters: dict[str, dict] = {}
    for entry in waf_service.read_log_entries():
        if entry["ts"] < cutoff or not entry["ip"]:
            continue
        slot = counters.setdefault(
            entry["ip"], {"blocked": 0, "requests": 0})
        slot["requests"] += 1
        if waf_service.is_blocked(entry):
            slot["blocked"] += 1
    with _behavior_lock:
        _behavior_cache.update(
            key=window_minutes, at=now, counters=counters)
    return counters


def suspicion(ip: str, settings: dict,
              now: float | None = None) -> tuple[bool, list[str]]:
    """(is_suspicious, reasons). Reasons are stable codes for logs:
    feed names (firehol/spamhaus/tor/ipsum), "behavior_blocks",
    "behavior_rate". Loopback/private IPs are never suspicious."""
    now = time.time() if now is None else now
    try:
        addr = ipaddress.ip_address((ip or "").strip())
    except ValueError:
        return False, []
    if addr.version == 6 and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
        ip = str(addr)
    if not addr.is_global:
        return False, []
    sources = settings.get("sources") or {}
    reasons: list[str] = []
    feed = threat_feeds.lookup(ip, sources)
    if feed:
        reasons.append(feed)
    if sources.get("behavioral", True):
        counters = _behavior_counters(
            int(settings.get("behavioral_window_minutes", 60)), now)
        slot = counters.get(ip) or {"blocked": 0, "requests": 0}
        block_threshold = int(
            settings.get("behavioral_block_threshold", 5))
        rate_threshold = int(
            settings.get("behavioral_rate_threshold", 600))
        if block_threshold > 0 and slot["blocked"] >= block_threshold:
            reasons.append("behavior_blocks")
        if rate_threshold > 0 and slot["requests"] >= rate_threshold:
            reasons.append("behavior_rate")
    return bool(reasons), reasons


# ---------------------------------------------------------------------------
# Stage 1: proof-of-work + invisible signals
# ---------------------------------------------------------------------------

_used_nonces: dict[str, float] = {}
_stage2_store: dict[str, dict] = {}
_store_lock = threading.Lock()


def _prune_store(now: float) -> None:
    for nonce, exp in list(_used_nonces.items()):
        if exp <= now:
            del _used_nonces[nonce]
    for token_id, record in list(_stage2_store.items()):
        if record["exp"] <= now:
            del _stage2_store[token_id]


def issue_stage1_token(ip: str, ua: str, difficulty: int,
                       now: float | None = None) -> dict:
    now = time.time() if now is None else now
    nonce = secrets.token_hex(16)
    token = _sign(_TOKEN_DOMAIN, {
        "kind": "stage1", "nonce": nonce, "ip": ip, "ua": _ua_hash(ua),
        "diff": int(difficulty), "iat": int(now),
        "exp": int(now) + STAGE1_TOKEN_TTL_SECONDS,
    })
    return {"token": token, "nonce": nonce, "difficulty": int(difficulty)}


def _leading_zero_bits(digest: bytes) -> int:
    bits = 0
    for byte in digest:
        if byte == 0:
            bits += 8
            continue
        bits += 8 - byte.bit_length()
        break
    return bits


def verify_pow(nonce: str, counter, difficulty: int) -> bool:
    try:
        counter = int(counter)
    except (TypeError, ValueError):
        return False
    if counter < 0 or counter > 2**31:
        return False
    digest = hashlib.sha256(f"{nonce}:{counter}".encode()).digest()
    return _leading_zero_bits(digest) >= difficulty


def verify_stage1(token: str, counter, signals: dict, ip: str, ua: str,
                  now: float | None = None) -> tuple[str, str]:
    """Returns (verdict, detail): verdict is "passed", "stage2"
    (cannot verify invisibly — escalate to image challenge) or
    "rejected" (invalid/expired/replayed token or bad PoW)."""
    now = time.time() if now is None else now
    payload = _unsign(_TOKEN_DOMAIN, token or "")
    if payload is None or payload.get("kind") != "stage1":
        return "rejected", "bad_token"
    if int(payload.get("exp", 0)) <= now:
        return "rejected", "expired"
    if payload.get("ip") != ip or payload.get("ua") != _ua_hash(ua):
        return "rejected", "binding"
    with _store_lock:
        _prune_store(now)
        if payload["nonce"] in _used_nonces:
            return "rejected", "replayed"
        _used_nonces[payload["nonce"]] = float(payload["exp"])
    if not verify_pow(payload["nonce"], counter, int(payload["diff"])):
        return "rejected", "pow"
    signals = signals if isinstance(signals, dict) else {}
    # Invisible checks. Any hard bot signal or missing browser
    # evidence escalates to the image challenge instead of passing.
    if signals.get("webdriver") is True:
        return "stage2", "webdriver"
    elapsed = signals.get("elapsed_ms")
    if not isinstance(elapsed, (int, float)) or elapsed < MIN_HUMAN_MS:
        return "stage2", "too_fast"
    if not signals.get("languages"):
        return "stage2", "no_languages"
    screen = signals.get("screen") or {}
    if not (isinstance(screen, dict)
            and int(screen.get("w") or 0) > 0
            and int(screen.get("h") or 0) > 0):
        return "stage2", "no_screen"
    if signals.get("pointer_events", 0) is not None and \
            int(signals.get("pointer_events") or 0) < 1:
        return "stage2", "no_pointer"
    return "passed", "ok"


# ---------------------------------------------------------------------------
# Stage 2: image-selection grid
# ---------------------------------------------------------------------------

def issue_stage2(ip: str, ua: str, attempts: int,
                 now: float | None = None) -> dict:
    """Create a grid; answers stay server-side. Returns the public
    payload {token, target, labels, tiles: [image urls]}."""
    from services import waf_challenge_images as images

    now = time.time() if now is None else now
    grid = images.generate_grid()
    token_id = secrets.token_urlsafe(24)
    with _store_lock:
        _prune_store(now)
        _stage2_store[token_id] = {
            "ip": ip, "ua": _ua_hash(ua),
            "answers": grid["answers"],
            "tiles": [tile["png"] for tile in grid["tiles"]],
            "attempts_left": max(1, int(attempts)),
            "exp": now + STAGE2_TOKEN_TTL_SECONDS,
        }
    return {
        "token": token_id,
        "target": grid["target"],
        "labels": images.CATEGORY_LABELS[grid["target"]],
        "tiles": [f"/api/waf/challenge/stage2/{token_id}/{i}.png"
                  for i in range(len(grid["tiles"]))],
        "attempts_left": max(1, int(attempts)),
    }


def stage2_tile(token_id: str, index: int) -> bytes | None:
    with _store_lock:
        record = _stage2_store.get(token_id)
        if record is None or record["exp"] <= time.time():
            return None
        if index < 0 or index >= len(record["tiles"]):
            return None
        return record["tiles"][index]


def verify_stage2(token_id: str, selected, ip: str, ua: str,
                  now: float | None = None) -> tuple[str, int]:
    """Returns (verdict, attempts_left): "passed", "retry" (wrong,
    attempts remain — caller issues a fresh grid), "locked" (attempts
    exhausted), "rejected" (unknown/expired/mismatched token)."""
    now = time.time() if now is None else now
    with _store_lock:
        _prune_store(now)
        record = _stage2_store.get(token_id)
        if record is None:
            return "rejected", 0
        if record["ip"] != ip or record["ua"] != _ua_hash(ua):
            return "rejected", 0
        try:
            chosen = sorted({int(i) for i in (selected or [])})
        except (TypeError, ValueError):
            chosen = []
        if chosen == record["answers"]:
            del _stage2_store[token_id]
            return "passed", record["attempts_left"]
        record["attempts_left"] -= 1
        left = record["attempts_left"]
        if left <= 0:
            del _stage2_store[token_id]
            return "locked", 0
        # One grid, one guess: a wrong answer burns the grid so
        # elimination across retries is impossible.
        del _stage2_store[token_id]
        return "retry", left


# ---------------------------------------------------------------------------
# Redirect target validation
# ---------------------------------------------------------------------------

def validate_next(value: str | None) -> str:
    """Same-site path only; anything else becomes "/"."""
    if not value or len(value) > MAX_NEXT_LENGTH:
        return "/"
    if not value.startswith("/") or value.startswith("//"):
        return "/"
    if "\\" in value or "\n" in value or "\r" in value:
        return "/"
    if value.startswith(("/api/", "/__lmp")):
        return "/"
    return value


# ---------------------------------------------------------------------------
# Challenge event log + stats (real numbers, from disk)
# ---------------------------------------------------------------------------

def _event_log_path() -> Path:
    return geoip.waf_dir() / "challenge.log"


def record_event(event: str, ip: str, detail: str = "") -> None:
    """Append one JSON line: challenged/passed/failed/escalated/
    locked. Best-effort — logging must never break the challenge."""
    try:
        path = _event_log_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps({
            "ts": int(time.time()), "event": event,
            "ip": ip, "detail": detail[:200],
        })
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        logger.exception("Could not append WAF challenge event")


def stats(now: float | None = None) -> dict:
    now = time.time() if now is None else now
    from datetime import datetime

    local = datetime.fromtimestamp(now).astimezone()
    day_start = local.replace(
        hour=0, minute=0, second=0, microsecond=0).timestamp()
    total: Counter = Counter()
    today: Counter = Counter()
    try:
        text = _event_log_path().read_text(
            encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    for line in text.splitlines()[-20000:]:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        event = row.get("event")
        if event not in ("challenged", "passed", "failed"):
            continue
        total[event] += 1
        if int(row.get("ts", 0)) >= day_start:
            today[event] += 1
    return {
        "challenged_today": today["challenged"],
        "passed_today": today["passed"],
        "failed_today": today["failed"],
        "challenged_total": total["challenged"],
        "passed_total": total["passed"],
        "failed_total": total["failed"],
    }
