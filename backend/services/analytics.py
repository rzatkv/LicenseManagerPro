"""Own analytics + SEO reporting (analytics round, 2026-12-16).

What this records, and the honest limits:

- Public pageviews arrive two ways: (1) the public pages' beacon
  (POST /api/public/analytics/collect, fired by the landing/magazine
  frontend) and (2) an optional nginx access-log ingest
  (LMP_ANALYTICS_ACCESS_LOG env path) parsed opportunistically. The
  static HTML itself is served by nginx, so a crawler that never runs
  JavaScript and never touches the API is only visible through the
  access log — the admin page says so plainly.
- Bot detection is user-agent based (Googlebot, Bingbot, Yandex,
  DuckDuckBot, Baiduspider, Applebot, GPTBot, ClaudeBot, CCBot,
  Bytespider, AhrefsBot, SemrushBot, MJ12bot, DotBot, PetalBot,
  facebookexternalhit, Twitterbot, TelegramBot, generic bot/crawler/
  spider fallback). A UA can be spoofed, so known engines also get a
  reverse-DNS verification flag (cached, timeout-safe, fail-open:
  True = rDNS under the engine's domain AND forward-resolves back to
  the IP, False = rDNS answered but does not match, None = unknown /
  lookup failed / no published rDNS rule for that bot).
- Privacy: humans are stored as a daily-salted hash of IP+UA only —
  the raw IP is NEVER stored for a human. Crawler IPs are stored
  (they are infrastructure, and verification needs them).
- Search terms: extracted from the referrer query (q=/query=/text=/
  p=/wd=) when a search engine still sends one. Google/Bing strip
  the term from the referrer in practice, so the real keyword source
  is Google Search Console (see gsc_report below); the UI states
  this instead of pretending otherwise.
- Retention: analytics_retention_days setting (default 90); expired
  rows are purged opportunistically on ingest/summary (throttled).
  Everything here is fail-open: analytics must never break a page.
"""
import hashlib
import hmac
import json
import logging
import os
import re
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, unquote, urlparse

from sqlalchemy import func
from sqlalchemy.orm import Session

from config import SECRET_KEY
from database import utcnow
from models import AnalyticsEvent
from services import ai_bots
from services.geoip import COUNTRIES as _ISO_COUNTRIES
from services.settings import get_setting_default, update_setting

logger = logging.getLogger(__name__)


def _clean_str(value, default: str = "") -> str:
    """Coerce a stored/setting/Google value to a clean str.

    Settings are Text in MySQL but a legacy/seeded row can hand back
    None/bytes/int, and a value round-tripped through a broken
    encoding can carry lone surrogates — .strip() then AttributeErrors
    and quote()/header encoding raises UnicodeEncodeError (a
    ValueError subclass), which surfaced as «500 · unexpected
    ValueError» in the Search Console tab (2026-12-16). Never raise."""
    if value is None:
        return default
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    elif not isinstance(value, str):
        value = str(value)
    # Drop lone surrogates / NULs so URL quoting and headers encode.
    return value.encode("utf-8", "replace").decode("utf-8").replace("\x00", "")


def _setting_str(db: Session, key: str, default: str = "") -> str:
    return _clean_str(get_setting_default(db, key, default), default)  # raw read


def _safe_days(days, default: int = 28) -> int:
    """days query value -> clamped int; "28.5"/junk/None never raise
    ValueError out of a report (router types it int, direct callers
    and future routes may not)."""
    try:
        value = int(float(days))
    except (TypeError, ValueError, OverflowError):
        value = default
    return min(365, max(1, value or default))


def _safe_int(value, default: int = 0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        return default

GA_MEASUREMENT_ID_RE = re.compile(r"^G-[A-Z0-9]{4,20}$")
GTM_CONTAINER_ID_RE = re.compile(r"^GTM-[A-Z0-9]{4,20}$")
CLARITY_PROJECT_ID_RE = re.compile(r"^[a-z0-9]{6,20}$")
# clarity.microsoft.com hands out a full <script> snippet, not the
# bare ID — accept both and extract the ID (2026-12-24: pasting the
# snippet failed validation, so Clarity looked "impossible" while it
# was simply never configured).
_CLARITY_TAG_RE = re.compile(
    r"clarity\.ms/tag/([a-z0-9]{6,20})", re.IGNORECASE)
_CLARITY_SNIPPET_RE = re.compile(
    r"""["']clarity["']\s*,\s*["']script["']\s*,\s*["']([a-z0-9]{6,20})["']""",
    re.IGNORECASE)
_CLARITY_VIEW_RE = re.compile(
    r"clarity\.microsoft\.com/projects/view/([a-z0-9]{6,20})",
    re.IGNORECASE)


def normalize_clarity_project_id(raw) -> str | None:
    """Bare ID, full installation snippet, tag URL or dashboard URL
    -> bare lowercase ID. "" stays "" (turns Clarity off); anything
    else unrecognisable returns None (caller rejects with 400)."""
    text = str(raw or "").strip()
    if not text:
        return ""
    lowered = text.lower()
    if CLARITY_PROJECT_ID_RE.match(lowered):
        return lowered
    for pattern in (_CLARITY_TAG_RE, _CLARITY_SNIPPET_RE,
                    _CLARITY_VIEW_RE):
        match = pattern.search(text)
        if match:
            return match.group(1).lower()
    return None


MATOMO_SITE_ID_RE = re.compile(r"^\d{1,10}$")

# (UA substring lowercased, display name). Order matters: specific
# engines before the generic fallback at the end of detect_bot().
BOT_SIGNATURES: tuple[tuple[str, str], ...] = (
    ("googlebot", "Googlebot"),
    ("google-inspectiontool", "Google Inspection Tool"),
    ("adsbot-google", "AdsBot-Google"),
    ("bingbot", "Bingbot"),
    ("bingpreview", "BingPreview"),
    ("yandexbot", "YandexBot"),
    ("yandex", "Yandex"),
    ("duckduckbot", "DuckDuckBot"),
    ("baiduspider", "Baiduspider"),
    ("applebot", "Applebot"),
    ("gptbot", "GPTBot"),
    ("oai-searchbot", "OAI-SearchBot"),
    ("chatgpt-user", "ChatGPT-User"),
    ("claudebot", "ClaudeBot"),
    ("anthropic-ai", "Anthropic-AI"),
    ("ccbot", "CCBot"),
    ("bytespider", "Bytespider"),
    ("ahrefsbot", "AhrefsBot"),
    ("semrushbot", "SemrushBot"),
    ("mj12bot", "MJ12bot"),
    ("dotbot", "DotBot"),
    ("petalbot", "PetalBot"),
    ("facebookexternalhit", "facebookexternalhit"),
    ("twitterbot", "Twitterbot"),
    ("telegrambot", "TelegramBot"),
    ("linkedinbot", "LinkedInBot"),
    ("whatsapp", "WhatsApp"),
    ("slackbot", "Slackbot"),
    ("discordbot", "Discordbot"),
    ("sogou", "Sogou"),
    ("exabot", "Exabot"),
    ("ia_archiver", "ia_archiver"),
    ("archive.org_bot", "Archive.org Bot"),
    ("uptimerobot", "UptimeRobot"),
    ("pingdom", "Pingdom"),
    ("headlesschrome", "HeadlessChrome"),
    ("lighthouse", "Lighthouse"),
)

# Reverse-DNS suffixes each engine publishes for verification. Bots
# without an entry stay "unknown" (None) — never guessed.
BOT_RDNS_SUFFIXES: dict[str, tuple[str, ...]] = {
    "Googlebot": (".googlebot.com", ".google.com"),
    "Google Inspection Tool": (".googlebot.com", ".google.com"),
    "AdsBot-Google": (".googlebot.com", ".google.com"),
    "Bingbot": (".search.msn.com",),
    "BingPreview": (".search.msn.com",),
    "YandexBot": (".yandex.ru", ".yandex.net", ".yandex.com"),
    "Yandex": (".yandex.ru", ".yandex.net", ".yandex.com"),
    "DuckDuckBot": (".duckduckgo.com",),
    "Baiduspider": (".baidu.com", ".baidu.jp"),
    "Applebot": (".applebot.apple.com",),
}

# Referrer host fragment -> (engine name, query params carrying the term)
SEARCH_ENGINES: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("google.", "Google", ("q",)),
    ("bing.com", "Bing", ("q",)),
    ("duckduckgo.com", "DuckDuckGo", ("q",)),
    ("yandex.", "Yandex", ("text", "q")),
    ("baidu.com", "Baidu", ("wd", "word", "q")),
    ("search.yahoo.", "Yahoo", ("p", "q")),
    ("ecosia.org", "Ecosia", ("q",)),
    ("startpage.com", "Startpage", ("query", "q")),
    ("brave.com", "Brave", ("q",)),
    ("search.naver.com", "Naver", ("query", "q")),
    ("sogou.com", "Sogou", ("query", "q")),
    ("qwant.com", "Qwant", ("q",)),
    ("mojeek.com", "Mojeek", ("q",)),
    ("yep.com", "Yep", ("q",)),
)

PUBLIC_PATH_PREFIXES = ("/", "/magazine")
# Paths that are never pageviews (assets, API, admin) even if a
# beacon or a log line claims them.
_NON_PAGEVIEW_PREFIXES = (
    "/api/", "/admin", "/_next/", "/assets/", "/icons/",
    "/favicon", "/robots.txt", "/sitemap", "/manifest",
)
_ASSET_SUFFIXES = (
    ".js", ".css", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp",
    ".ico", ".woff", ".woff2", ".ttf", ".mp4", ".webm", ".json",
    ".xml", ".txt", ".map",
)


def detect_bot(user_agent: str | None) -> str | None:
    """Bot display name for a UA, or None for a (presumed) human."""
    ua = (user_agent or "").lower()
    if not ua:
        return None
    # AI crawlers first: Applebot-Extended (AI, blocked) must not be
    # reported as Applebot (search, allowed), likewise FacebookBot.
    ai_name = ai_bots.detect_ai_bot(ua)
    if ai_name:
        return ai_name
    for needle, name in BOT_SIGNATURES:
        if needle in ua:
            return name
    if any(word in ua for word in ("bot", "crawler", "spider", "crawl")):
        return "Other bot"
    return None


def extract_search(referrer: str | None) -> tuple[str | None, str | None]:
    """(search engine, search term) from a referrer URL.

    The engine is reported whenever the referrer host is a known
    search engine; the term only when the query still carries one
    (Google/Bing normally strip it — that is exactly why Search
    Console exists)."""
    if not referrer:
        return None, None
    try:
        parsed = urlparse(referrer)
    except ValueError:
        return None, None
    host = (parsed.hostname or "").lower()
    if not host:
        return None, None
    for fragment, engine, params in SEARCH_ENGINES:
        if fragment in host:
            query = parse_qs(parsed.query or "")
            term = None
            for param in params:
                values = query.get(param)
                if values and values[0].strip():
                    term = unquote(values[0]).strip()[:255]
                    break
            return engine, term
    return None, None


def referrer_host(referrer: str | None) -> str | None:
    if not referrer:
        return None
    try:
        host = (urlparse(referrer).hostname or "").lower()
    except ValueError:
        return None
    return host[:255] or None


def visitor_hash(ip: str, user_agent: str, day: str | None = None) -> str:
    """Daily-salted HMAC of IP+UA. The salt rotates every UTC day, so
    the same visitor is unlinkable across days; the raw IP is never
    stored for humans."""
    day = day or utcnow().strftime("%Y-%m-%d")
    salt = hmac.new(
        (SECRET_KEY or "lmp").encode(), f"analytics:{day}".encode(),
        hashlib.sha256,
    ).digest()
    return hmac.new(
        salt, f"{ip or ''}|{user_agent or ''}".encode(), hashlib.sha256
    ).hexdigest()


# --- Light crawler verification (Reza, 2026-12-16) -------------------
# NO local DNS server and no heavy deps: the SYSTEM resolver
# (resolv.conf) does socket.gethostbyaddr + forward confirm
# (gethostbyname/getaddrinfo must return the same IP), in a
# BACKGROUND thread only — the request path just reads the DB cache
# and enqueues a check on a miss, so it never blocks. Results are
# cached in analytics_bot_verifications (TTL below); unknown stays
# None = «تأییدنشده» (UA-only). If the system resolver fails, an
# optional DoH fallback (dns.google JSON) is tried, short timeout.
_VERIFY_TTL = timedelta(hours=24)
_verify_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="lmp-botverify")
_verify_inflight: set[str] = set()
_verify_lock = threading.Lock()


def _doh_query(name: str, record_type: str) -> list[str]:
    """dns.google JSON DoH; [] on any failure. Short timeout."""
    try:
        import httpx

        with httpx.Client(timeout=3, trust_env=False) as client:
            resp = client.get(
                "https://dns.google/resolve",
                params={"name": name, "type": record_type},
                headers={"Accept": "application/dns-json"},
            )
        if resp.status_code != 200:
            return []
        answers = resp.json().get("Answer") or []
        return [str(a.get("data", "")).rstrip(".") for a in answers if a.get("data")]
    except Exception:  # noqa: BLE001 - fallback only, fail-open
        return []


def _ptr_name(ip: str) -> str:
    parts = ip.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        return ".".join(reversed(parts)) + ".in-addr.arpa"
    return ip  # IPv6 PTR via DoH is skipped; system resolver covers it


def _reverse_dns_lookup(ip: str, bot_name: str) -> tuple[bool | None, str | None]:
    """(verified, hostname). System resolver first, DoH fallback."""
    suffixes = BOT_RDNS_SUFFIXES.get(bot_name)
    if not suffixes or not ip:
        return None, None
    hostname = None
    try:
        hostname = socket.gethostbyaddr(ip)[0].lower().rstrip(".")
    except (OSError, UnicodeError):
        hostname = None
    if not hostname:
        ptr = _doh_query(_ptr_name(ip), "PTR")
        hostname = ptr[0].lower() if ptr else None
    if not hostname:
        return None, None
    if not any(hostname.endswith(suffix) for suffix in suffixes):
        return False, hostname
    # Forward-confirm: hostname must resolve back to the same IP,
    # otherwise anyone can set a PTR claiming to be Googlebot.
    resolved: set[str] = set()
    try:
        resolved = {info[4][0] for info in socket.getaddrinfo(hostname, None)}
    except (OSError, UnicodeError):
        resolved = set()
    if not resolved:
        resolved = set(_doh_query(hostname, "A")) | set(_doh_query(hostname, "AAAA"))
    if not resolved:
        return None, hostname
    return ip in resolved, hostname


def _run_verification(bot_name: str, ip: str) -> None:
    """Background worker: resolve, cache in DB, backfill events."""
    from database import SessionLocal
    from models import AnalyticsBotVerification

    try:
        verified, hostname = _reverse_dns_lookup(ip, bot_name)
        db = SessionLocal()
        try:
            row = (
                db.query(AnalyticsBotVerification)
                .filter_by(bot_name=bot_name, ip=ip)
                .first()
            )
            if row is None:
                row = AnalyticsBotVerification(bot_name=bot_name, ip=ip)
                db.add(row)
            row.hostname = hostname
            row.verified = verified
            row.checked_at = utcnow()
            # Backfill this bot/IP's events that were recorded as
            # unknown while verification was still in flight.
            (
                db.query(AnalyticsEvent)
                .filter(
                    AnalyticsEvent.bot_name == bot_name,
                    AnalyticsEvent.bot_ip == ip,
                    AnalyticsEvent.bot_verified.is_(None),
                )
                .update({"bot_verified": verified}, synchronize_session=False)
            )
            db.commit()
        finally:
            db.close()
    except Exception:  # noqa: BLE001 - background, fail-open
        logger.exception("bot verification failed (ignored)")
    finally:
        with _verify_lock:
            _verify_inflight.discard(f"{bot_name}|{ip}")


def cached_bot_verification(db: Session, ip: str, bot_name: str) -> bool | None:
    """Request-path lookup: DB cache only, NEVER resolves inline.
    On a miss/stale entry it enqueues the background check and
    returns None («تأییدنشده» for now)."""
    if bot_name not in BOT_RDNS_SUFFIXES or not ip:
        return None
    from models import AnalyticsBotVerification

    try:
        row = (
            db.query(AnalyticsBotVerification)
            .filter_by(bot_name=bot_name, ip=ip)
            .first()
        )
    except Exception:  # noqa: BLE001 - table may predate migration
        return None
    if row is not None and utcnow() - row.checked_at < _VERIFY_TTL:
        return row.verified
    # Under pytest the background resolver stays off (like the
    # monitor/WAF workers) unless a test opts in explicitly.
    import sys
    if "pytest" in sys.modules and not os.getenv("LMP_ENABLE_BOT_VERIFY_IN_TESTS"):
        return row.verified if row is not None else None
    key = f"{bot_name}|{ip}"
    with _verify_lock:
        if key in _verify_inflight:
            return row.verified if row is not None else None
        _verify_inflight.add(key)
    try:
        _verify_pool.submit(_run_verification, bot_name, ip)
    except Exception:  # noqa: BLE001
        with _verify_lock:
            _verify_inflight.discard(key)
    return row.verified if row is not None else None


# --- Settings ---------------------------------------------------------

# --- Service-account secret storage (encrypted at rest) ---------------
# GA4/GSC service-account JSON is stored AES-256-GCM encrypted with a
# key derived from SECRET_KEY (enc:v1:<b64 nonce+ciphertext>). It is
# never returned by any endpoint — only configured/masked status.
# Legacy plaintext values (pre-encryption) still read, and are
# re-encrypted on the next save. Rotating SECRET_KEY makes stored
# keys undecryptable: that surfaces as a clear error state, and the
# admin re-uploads the key.

def encrypt_secret(plaintext: str) -> str:
    import base64

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not plaintext:
        return ""
    key = hashlib.sha256(f"lmp-analytics-secret:{SECRET_KEY}".encode()).digest()
    nonce = os.urandom(12)
    ciphertext = AESGCM(key).encrypt(nonce, plaintext.encode(), None)
    return "enc:v1:" + base64.b64encode(nonce + ciphertext).decode()


def decrypt_secret(stored: str) -> str:
    import base64

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    stored = _clean_str(stored).strip()
    if not stored:
        return ""
    if not stored.startswith("enc:v1:"):
        return stored  # legacy plaintext, re-encrypted on next save
    key = hashlib.sha256(f"lmp-analytics-secret:{SECRET_KEY}".encode()).digest()
    try:
        raw = base64.b64decode(stored[len("enc:v1:"):], validate=True)
    except Exception:
        # binascii.Error is a ValueError subclass; name it so callers
        # map it to bad_key instead of an anonymous unexpected 500.
        raise ValueError("bad_encrypted_secret") from None
    if len(raw) <= 12:
        raise ValueError("bad_encrypted_secret")
    return AESGCM(key).decrypt(raw[:12], raw[12:], None).decode(
        "utf-8", "replace")


def _masked_service_account_email(db: Session, setting_key: str) -> str:
    """Masked status only, e.g. "gsc***@project.iam.gserviceaccount.com"."""
    try:
        raw = decrypt_secret(_setting_str(db, setting_key, ""))
        email = json.loads(raw).get("client_email", "") if raw else ""
    except Exception:  # noqa: BLE001 - undecryptable/invalid = no mask
        return ""
    if "@" not in email:
        return ""
    local, domain = email.split("@", 1)
    return f"{local[:3]}***@{domain}"



def normalize_ga4_property_id(value: str) -> str:
    """Accept "123456789" or "properties/123456789"; "" when invalid."""
    raw = _clean_str(value).strip()
    if raw.startswith("properties/"):
        raw = raw[len("properties/"):]
    return raw if raw.isdigit() and 4 <= len(raw) <= 20 else ""


def analytics_config(db: Session) -> dict:
    """Admin-facing config. The GSC service-account JSON is NEVER
    included — only whether one is stored."""
    ga_id = _setting_str(db, "ga_measurement_id", "").strip().upper()
    gtm_id = _setting_str(db, "gtm_container_id", "").strip().upper()
    try:
        retention = int(_setting_str(db, "analytics_retention_days", "90"))
    except (TypeError, ValueError):
        retention = 90
    return {
        "ga_measurement_id": ga_id if GA_MEASUREMENT_ID_RE.match(ga_id) else "",
        "gtm_container_id": gtm_id if GTM_CONTAINER_ID_RE.match(gtm_id) else "",
        "ga_consent_enabled": _setting_str(db, "ga_consent_enabled", "on") == "on",
        "ga_ip_anonymize": _setting_str(db, "ga_ip_anonymize", "on") == "on",
        "retention_days": min(3650, max(1, retention)),
        "gsc_site_url": _setting_str(db, "gsc_site_url", "").strip(),
        "gsc_configured": bool(
            _setting_str(db, "gsc_service_account_json", "").strip()
        ),
        "gsc_key_masked": _masked_service_account_email(
            db, "gsc_service_account_json"),
        # GA4 Data API (2026-12-16): numeric property id + its own
        # service-account key (may be the same Google Cloud key as
        # GSC, uploaded separately so scopes stay least-privilege).
        "ga4_property_id": normalize_ga4_property_id(
            _setting_str(db, "ga4_property_id", "")),
        "ga4_configured": bool(
            _setting_str(db, "ga4_service_account_json", "").strip()
        ),
        "ga4_key_masked": _masked_service_account_email(
            db, "ga4_service_account_json"),
        # Wizard state: exactly what is still missing (never generic).
        "ga4_setup": ga4_setup_status(db),
        # OAuth alternative (service-account email sometimes rejected
        # by GA4 UI): client id shown, secret/refresh never returned.
        "google_oauth_client_id": _setting_str(db, "google_oauth_client_id", "").strip(),
        "google_oauth_secret_configured": bool(_setting_str(db, "google_oauth_client_secret", "").strip()),
        "google_oauth_connected": oauth_connected(db),
        "google_oauth_email_masked": _masked_email(_setting_str(db, "google_oauth_email", "")),
        # Anti-AI-scraping toggle (2026-12-16), default ON.
        "clarity_project_id": (normalize_clarity_project_id(
            _setting_str(db, "clarity_project_id", "")) or ""),
        # Data Export API token: write-only, encrypted at rest,
        # only this flag ever leaves the server.
        "clarity_token_configured": bool(
            _setting_str(db, "clarity_api_token", "").strip()),
        "matomo_url": _setting_str(db, "matomo_url", "").strip().rstrip("/"),
        "matomo_site_id": (_setting_str(db, "matomo_site_id", "").strip()
                           if MATOMO_SITE_ID_RE.match(_setting_str(db, "matomo_site_id", "").strip()) else ""),
        "matomo_token_configured": bool(_setting_str(db, "matomo_token", "").strip()),
        "ai_bot_block_enabled": ai_bots.block_enabled(db),
        "ai_crawlers_blocked": list(ai_bots.AI_CRAWLERS),
    }


def public_analytics_config(db: Session) -> dict:
    """What the public pages may know: the GA/GTM ids + consent/
    anonymize switches. Nothing else (no GSC, no retention)."""
    cfg = analytics_config(db)
    return {
        "ga_measurement_id": cfg["ga_measurement_id"],
        "gtm_container_id": cfg["gtm_container_id"],
        "consent_enabled": cfg["ga_consent_enabled"],
        "ip_anonymize": cfg["ga_ip_anonymize"],
        "clarity_project_id": cfg["clarity_project_id"],
        "matomo_url": cfg["matomo_url"],
        "matomo_site_id": cfg["matomo_site_id"],
    }


# --- Ingest -----------------------------------------------------------

def is_pageview_path(path: str) -> bool:
    clean = (path or "/").split("?", 1)[0]
    if not clean.startswith("/"):
        return False
    lowered = clean.lower()
    if any(lowered.startswith(p) for p in _NON_PAGEVIEW_PREFIXES):
        return False
    if lowered.endswith(_ASSET_SUFFIXES):
        return False
    return True


def record_event(
    db: Session,
    *,
    path: str,
    status: int = 200,
    referrer: str | None = None,
    user_agent: str | None = None,
    ip: str = "",
    created_at: datetime | None = None,
    source: str = "beacon",
    force: bool = False,
) -> AnalyticsEvent | None:
    """Store one pageview/crawler visit. Fail-open: returns None on
    any problem instead of raising into the request path. ``force``
    is for the middleware's crawler-infra paths (/sitemap.xml,
    /robots.txt, public API reads) that is_pageview_path rejects."""
    try:
        clean_path = (path or "/").split("?", 1)[0][:512] or "/"
        if not force and not is_pageview_path(clean_path):
            return None
        ua = (user_agent or "")[:512]
        bot_name = detect_bot(ua)
        engine, term = extract_search(referrer)
        event = AnalyticsEvent(
            created_at=created_at or utcnow(),
            path=clean_path,
            status=int(status or 200),
            referrer=(referrer or "")[:1024] or None,
            referrer_host=referrer_host(referrer),
            search_engine=engine,
            search_term=term,
            is_bot=bot_name is not None,
            bot_name=bot_name,
            bot_verified=(
                cached_bot_verification(db, ip, bot_name) if bot_name else None
            ),
            # Raw IP only for crawlers; humans are hash-only.
            bot_ip=(ip[:64] or None) if bot_name else None,
            visitor_hash=visitor_hash(ip, ua),
            user_agent=ua or None,
            source=source[:20],
        )
        db.add(event)
        db.commit()
        maybe_purge(db)
        return event
    except Exception:  # noqa: BLE001 - analytics must never break a page
        logger.exception("analytics record_event failed (ignored)")
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass
        return None


_last_purge = 0.0
_purge_lock = threading.Lock()


def purge_expired(db: Session, retention_days: int | None = None) -> int:
    """Delete events older than the retention window; returns count."""
    if retention_days is None:
        retention_days = analytics_config(db)["retention_days"]
    cutoff = utcnow() - timedelta(days=retention_days)
    deleted = (
        db.query(AnalyticsEvent)
        .filter(AnalyticsEvent.created_at < cutoff)
        .delete(synchronize_session=False)
    )
    db.commit()
    return int(deleted or 0)


def maybe_purge(db: Session) -> None:
    """Throttled purge (at most hourly per process), fail-open."""
    global _last_purge
    now = time.monotonic()
    with _purge_lock:
        if now - _last_purge < 3600:
            return
        _last_purge = now
    try:
        purge_expired(db)
    except Exception:  # noqa: BLE001
        logger.exception("analytics purge failed (ignored)")
        try:
            db.rollback()
        except Exception:  # noqa: BLE001
            pass


# --- nginx access-log ingest (optional, env-configured) ---------------
# Combined log format:
#   ip - user [10/Oct/2000:13:55:36 +0000] "GET /path HTTP/1.1" 200 123 "ref" "ua"
_ACCESS_LOG_RE = re.compile(
    r'^(?P<ip>\S+) \S+ \S+ \[(?P<time>[^\]]+)\] '
    r'"(?P<method>[A-Z]+) (?P<path>\S+)[^"]*" (?P<status>\d{3}) \S+ '
    r'"(?P<referrer>[^"]*)" "(?P<ua>[^"]*)"'
)
_log_offsets: dict[str, int] = {}
_log_lock = threading.Lock()


def parse_access_log_line(line: str) -> dict | None:
    match = _ACCESS_LOG_RE.match(line or "")
    if not match:
        return None
    try:
        created = datetime.strptime(
            match.group("time"), "%d/%b/%Y:%H:%M:%S %z"
        ).astimezone(timezone.utc).replace(tzinfo=None)
    except ValueError:
        created = utcnow()
    referrer = match.group("referrer")
    return {
        "ip": match.group("ip"),
        "path": unquote(match.group("path")),
        "status": int(match.group("status")),
        "referrer": None if referrer in ("-", "") else referrer,
        "user_agent": match.group("ua"),
        "created_at": created,
        "method": match.group("method"),
    }


def ingest_access_log(db: Session, max_lines: int = 5000) -> int:
    """Ingest new lines from LMP_ANALYTICS_ACCESS_LOG when configured.

    Offset is kept in-process (a restart re-reads from the end, never
    duplicates the whole file: first sight seeks to EOF minus a small
    tail window only when the file is small). Fail-open, bounded."""
    log_path = os.getenv("LMP_ANALYTICS_ACCESS_LOG", "").strip()
    if not log_path or not os.path.isfile(log_path):
        return 0
    ingested = 0
    try:
        with _log_lock:
            size = os.path.getsize(log_path)
            offset = _log_offsets.get(log_path)
            if offset is None or offset > size:
                # First sight (or rotation): start at EOF so a restart
                # never replays history into the stats.
                _log_offsets[log_path] = size
                return 0
            with open(log_path, "r", encoding="utf-8", errors="replace") as fh:
                fh.seek(offset)
                lines = []
                for _ in range(max_lines):
                    line = fh.readline()
                    if not line:
                        break
                    lines.append(line)
                _log_offsets[log_path] = fh.tell()
        for line in lines:
            parsed = parse_access_log_line(line)
            if not parsed or parsed["method"] != "GET":
                continue
            if record_event(
                db,
                path=parsed["path"],
                status=parsed["status"],
                referrer=parsed["referrer"],
                user_agent=parsed["user_agent"],
                ip=parsed["ip"],
                created_at=parsed["created_at"],
                source="access_log",
            ):
                ingested += 1
    except Exception:  # noqa: BLE001 - fail-open
        logger.exception("analytics access-log ingest failed (ignored)")
    return ingested


# --- Reporting --------------------------------------------------------

def summary(db: Session, days: int = 30) -> dict:
    """Everything the «آمار و سئو» page renders, for the last `days`."""
    days = _safe_days(days, 30)
    ingest_access_log(db)
    maybe_purge(db)
    since = utcnow() - timedelta(days=days)
    base = db.query(AnalyticsEvent).filter(AnalyticsEvent.created_at >= since)
    humans = base.filter(AnalyticsEvent.is_bot.is_(False))
    bots = base.filter(AnalyticsEvent.is_bot.is_(True))

    total_views = humans.count()
    unique_visitors = (
        humans.with_entities(func.count(func.distinct(AnalyticsEvent.visitor_hash)))
        .scalar()
        or 0
    )
    bot_visits = bots.count()

    # Daily trend (human pageviews + crawler visits), zero-filled.
    trend_rows = (
        base.with_entities(
            func.date(AnalyticsEvent.created_at).label("day"),
            AnalyticsEvent.is_bot,
            func.count(AnalyticsEvent.id),
        )
        .group_by("day", AnalyticsEvent.is_bot)
        .all()
    )
    by_day: dict[str, dict] = {}
    today = utcnow().date()
    for offset in range(days - 1, -1, -1):
        day = (today - timedelta(days=offset)).isoformat()
        by_day[day] = {"date": day, "pageviews": 0, "bots": 0}
    for day, is_bot, count in trend_rows:
        key = str(day)[:10]
        if key in by_day:
            by_day[key]["bots" if is_bot else "pageviews"] = int(count)

    def top(query, limit=15):
        return [
            {"label": label, "count": int(count)}
            for label, count in query.limit(limit).all()
            if label
        ]

    top_pages = top(
        humans.with_entities(AnalyticsEvent.path, func.count(AnalyticsEvent.id))
        .group_by(AnalyticsEvent.path)
        .order_by(func.count(AnalyticsEvent.id).desc())
    )
    top_referrers = top(
        humans.filter(AnalyticsEvent.referrer_host.isnot(None))
        .with_entities(AnalyticsEvent.referrer_host, func.count(AnalyticsEvent.id))
        .group_by(AnalyticsEvent.referrer_host)
        .order_by(func.count(AnalyticsEvent.id).desc())
    )
    search_referrers = top(
        humans.filter(AnalyticsEvent.search_engine.isnot(None))
        .with_entities(AnalyticsEvent.search_engine, func.count(AnalyticsEvent.id))
        .group_by(AnalyticsEvent.search_engine)
        .order_by(func.count(AnalyticsEvent.id).desc())
    )
    search_terms = top(
        base.filter(AnalyticsEvent.search_term.isnot(None))
        .with_entities(AnalyticsEvent.search_term, func.count(AnalyticsEvent.id))
        .group_by(AnalyticsEvent.search_term)
        .order_by(func.count(AnalyticsEvent.id).desc())
    )

    # Crawlers grouped by engine: visits, last seen, verified share,
    # distinct pages + status breakdown.
    crawler_rows = (
        bots.with_entities(
            AnalyticsEvent.bot_name,
            func.count(AnalyticsEvent.id),
            func.max(AnalyticsEvent.created_at),
            func.count(func.distinct(AnalyticsEvent.path)),
        )
        .group_by(AnalyticsEvent.bot_name)
        .order_by(func.count(AnalyticsEvent.id).desc())
        .all()
    )
    crawlers = []
    for name, count, last_seen, pages in crawler_rows:
        verified = (
            bots.filter(
                AnalyticsEvent.bot_name == name,
                AnalyticsEvent.bot_verified.is_(True),
            ).count()
        )
        unverified = (
            bots.filter(
                AnalyticsEvent.bot_name == name,
                AnalyticsEvent.bot_verified.is_(False),
            ).count()
        )
        statuses = [
            {"status": int(status), "count": int(n)}
            for status, n in bots.filter(AnalyticsEvent.bot_name == name)
            .with_entities(AnalyticsEvent.status, func.count(AnalyticsEvent.id))
            .group_by(AnalyticsEvent.status)
            .order_by(func.count(AnalyticsEvent.id).desc())
            .limit(6)
            .all()
        ]
        top_bot_pages = top(
            bots.filter(AnalyticsEvent.bot_name == name)
            .with_entities(AnalyticsEvent.path, func.count(AnalyticsEvent.id))
            .group_by(AnalyticsEvent.path)
            .order_by(func.count(AnalyticsEvent.id).desc()),
            limit=5,
        )
        crawlers.append({
            "name": name,
            "visits": int(count),
            "last_seen": last_seen.isoformat() if last_seen else None,
            "pages": int(pages or 0),
            "verified": int(verified),
            "unverified": int(unverified),
            "unknown": int(count) - int(verified) - int(unverified),
            "statuses": statuses,
            "top_pages": top_bot_pages,
        })

    recent_crawlers = [
        {
            "bot_name": e.bot_name,
            "path": e.path,
            "status": e.status,
            "verified": e.bot_verified,
            "ip": e.bot_ip,
            "created_at": e.created_at.isoformat() if e.created_at else None,
        }
        for e in bots.order_by(AnalyticsEvent.created_at.desc()).limit(30).all()
    ]

    return {
        "days": days,
        "totals": {
            "pageviews": int(total_views),
            "unique_visitors": int(unique_visitors),
            "bot_visits": int(bot_visits),
            "search_visits": int(sum(r["count"] for r in search_referrers)),
        },
        "trend": list(by_day.values()),
        "top_pages": top_pages,
        "top_referrers": top_referrers,
        "search_referrers": search_referrers,
        "search_terms": search_terms,
        "crawlers": crawlers,
        "recent_crawlers": recent_crawlers,
        "access_log_configured": bool(
            os.getenv("LMP_ANALYTICS_ACCESS_LOG", "").strip()
        ),
    }



# --- Google OAuth alternative -------------------------------------------
# GA4 UI sometimes rejects a fresh service-account email with
# "This email doesn't match a Google Account" (propagation/UI bug).
# OAuth with the admin's own Google account bypasses that entirely:
# analytics.readonly + webmasters.readonly, refresh token encrypted.
GOOGLE_OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_OAUTH_SCOPES = (
    "openid email "
    "https://www.googleapis.com/auth/analytics.readonly "
    "https://www.googleapis.com/auth/webmasters.readonly"
)


def _masked_email(email: str) -> str:
    email = _clean_str(email).strip()
    if "@" not in email:
        return ""
    local, domain = email.split("@", 1)
    return f"{local[:3]}***@{domain}"


def oauth_connected(db: Session) -> bool:
    return bool(_setting_str(db, "google_oauth_refresh_token", "").strip())


def _oauth_client(db: Session) -> tuple[str, str]:
    client_id = _setting_str(db, "google_oauth_client_id", "").strip()
    try:
        secret = decrypt_secret(_setting_str(db, "google_oauth_client_secret", ""))
    except Exception:
        secret = ""
    return client_id, secret


def oauth_start(db: Session, redirect_uri: str) -> dict:
    """Build consent URL; state is single-use, hashed, 10-min expiry."""
    import secrets as _secrets
    from urllib.parse import urlencode

    client_id, secret = _oauth_client(db)
    if not client_id or not secret:
        raise Ga4Error("oauth_not_configured")
    try:
        parsed = urlparse(redirect_uri or "")
        redirect_host = parsed.hostname
    except ValueError:
        raise Ga4Error("oauth_bad_redirect") from None
    if parsed.scheme != "https" and redirect_host not in ("localhost", "127.0.0.1"):
        raise Ga4Error("oauth_bad_redirect")
    state = _secrets.token_urlsafe(32)
    update_setting(db, "google_oauth_state", json.dumps({
        "hash": hashlib.sha256(state.encode()).hexdigest(),
        "redirect_uri": redirect_uri,
        "exp": int(time.time()) + 600,
    }))
    query = urlencode({
        "client_id": client_id, "redirect_uri": redirect_uri,
        "response_type": "code", "scope": GOOGLE_OAUTH_SCOPES,
        "access_type": "offline", "prompt": "consent", "state": state,
    })
    return {"auth_url": f"{GOOGLE_OAUTH_AUTH_URL}?{query}"}


def oauth_callback(db: Session, code: str, state: str) -> dict:
    """Exchange code, store refresh token encrypted. Never echoes it."""
    import httpx

    try:
        stored = json.loads(_setting_str(db, "google_oauth_state", "") or "{}")
    except ValueError:
        stored = {}
    if not isinstance(stored, dict):
        stored = {}
    update_setting(db, "google_oauth_state", "")  # single use, always
    if (not stored.get("hash")
            or _safe_int(stored.get("exp"), 0) < time.time()
            or not hmac.compare_digest(
                stored["hash"], hashlib.sha256((state or "").encode()).hexdigest())):
        raise Ga4Error("oauth_bad_state")
    client_id, secret = _oauth_client(db)
    if not client_id or not secret:
        raise Ga4Error("oauth_not_configured")
    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            response = client.post(GSC_TOKEN_URL, data={
                "code": code, "client_id": client_id, "client_secret": secret,
                "redirect_uri": stored["redirect_uri"],
                "grant_type": "authorization_code",
            })
            if response.status_code != 200:
                raise Ga4Error("oauth_exchange_failed")
            payload = response.json()
            if not isinstance(payload, dict):
                raise Ga4Error("oauth_exchange_failed")
            refresh = _clean_str(payload.get("refresh_token"))
            if not refresh:
                raise Ga4Error("oauth_no_refresh")
            email = ""
            access = _clean_str(payload.get("access_token"))
            if access:
                info = client.get(
                    "https://openidconnect.googleapis.com/v1/userinfo",
                    headers={"Authorization": f"Bearer {access}"})
                if info.status_code == 200:
                    info_payload = info.json()
                    email = _clean_str(info_payload.get("email")) \
                        if isinstance(info_payload, dict) else ""
    except Ga4Error:
        raise
    except Exception:
        raise Ga4Error("upstream") from None
    update_setting(db, "google_oauth_refresh_token", encrypt_secret(refresh))
    update_setting(db, "google_oauth_email", email)
    return {"connected": True, "email_masked": _masked_email(email)}


def oauth_disconnect(db: Session) -> dict:
    update_setting(db, "google_oauth_refresh_token", "")
    update_setting(db, "google_oauth_email", "")
    return {"connected": False}


def _oauth_access_token(db: Session) -> str:
    import httpx

    client_id, secret = _oauth_client(db)
    try:
        refresh = decrypt_secret(
            _setting_str(db, "google_oauth_refresh_token", ""))
    except Exception:
        refresh = ""
    if not client_id or not secret or not refresh:
        raise Ga4Error("oauth_not_configured")
    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            response = client.post(GSC_TOKEN_URL, data={
                "client_id": client_id, "client_secret": secret,
                "refresh_token": refresh, "grant_type": "refresh_token",
            })
    except Exception:
        raise Ga4Error("upstream") from None
    if response.status_code != 200:
        raise Ga4Error("oauth_refresh_failed",
                       **_google_error_details(response))
    try:
        payload = response.json()
        token = _clean_str(payload.get("access_token")) \
            if isinstance(payload, dict) else ""
        if not token:
            raise Ga4Error("oauth_refresh_failed",
                           http_status=response.status_code)
    except Exception:
        raise Ga4Error("oauth_refresh_failed",
                       http_status=response.status_code) from None
    return token


def _google_token_with_method(db: Session, scope: str, sa_setting_key: str) -> tuple[str, str]:
    """Connected OAuth wins over a stored service account.

    Reza connected his Google account after GA4 rejected the service
    account email, but the old stored key still shadowed OAuth and
    produced a misleading "give the service account Viewer" error.
    """
    if oauth_connected(db):
        return _oauth_access_token(db), "oauth"
    try:
        raw = decrypt_secret(_setting_str(db, sa_setting_key, ""))
    except Exception:
        raw = ""
    if raw:
        try:
            sa = json.loads(raw)
        except ValueError:
            raise Ga4Error("bad_key", auth_method="service_account") from None
        if not isinstance(sa, dict) or not sa.get("client_email") \
                or not sa.get("private_key"):
            raise Ga4Error("bad_key", auth_method="service_account")
        return _google_access_token(sa, scope), "service_account"
    return _oauth_access_token(db), "oauth"


def _google_token(db: Session, scope: str, sa_setting_key: str) -> str:
    return _google_token_with_method(db, scope, sa_setting_key)[0]

# --- Google Search Console ---------------------------------------------
# Service-account flow without google-api-python-client: mint an RS256
# JWT (cryptography is already a dependency), exchange it at Google's
# token endpoint, then POST the searchAnalytics query. The stored JSON
# never leaves the server; only parsed rows are returned.

GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
GSC_TOKEN_URL = "https://oauth2.googleapis.com/token"
GSC_API_BASE = "https://searchconsole.googleapis.com/webmasters/v3/sites"


def parse_gsc_rows(payload: dict) -> list[dict]:
    """Normalize a searchAnalytics response into report rows.
    Malformed shapes degrade to empty/zero instead of raising
    ValueError/TypeError out of the report (2026-12-16)."""
    if not isinstance(payload, dict):
        return []
    rows = []
    for row in payload.get("rows") or []:
        if not isinstance(row, dict):
            continue
        keys = row.get("keys") or []
        if not isinstance(keys, list):
            keys = [keys]

        def num(name):
            try:
                return float(row.get(name) or 0)
            except (TypeError, ValueError):
                return 0.0

        rows.append({
            "query": str(keys[0]) if keys else "",
            "clicks": num("clicks"),
            "impressions": num("impressions"),
            "ctr": num("ctr"),
            "position": num("position"),
        })
    return rows


def _google_access_token(service_account: dict, scope: str) -> str:
    import base64

    import httpx
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    def b64url(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

    if not isinstance(service_account, dict) \
            or not isinstance(service_account.get("client_email"), str) \
            or not isinstance(service_account.get("private_key"), str):
        raise Ga4Error("bad_key", auth_method="service_account")
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    claims = {
        "iss": service_account["client_email"],
        "scope": scope,
        "aud": GSC_TOKEN_URL,
        "iat": now,
        "exp": now + 3600,
    }
    signing_input = (
        f"{b64url(json.dumps(header).encode())}."
        f"{b64url(json.dumps(claims).encode())}"
    ).encode()
    try:
        private_key = serialization.load_pem_private_key(
            service_account["private_key"].encode(), password=None
        )
        signature = private_key.sign(
            signing_input, padding.PKCS1v15(), hashes.SHA256()
        )
    except Exception:
        raise Ga4Error("bad_key", auth_method="service_account") from None
    assertion = f"{signing_input.decode()}.{b64url(signature)}"
    try:
        with httpx.Client(timeout=15, trust_env=False) as client:
            response = client.post(GSC_TOKEN_URL, data={
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "assertion": assertion,
            })
    except Exception:
        raise Ga4Error("upstream", auth_method="service_account") from None
    if response.status_code != 200:
        # Exact Google token error (invalid_grant etc.), sanitized.
        raise Ga4Error("bad_key", auth_method="service_account",
                       **_google_error_details(response))
    try:
        payload = response.json()
        token = _clean_str(payload.get("access_token")) \
            if isinstance(payload, dict) else ""
        if not token:
            raise Ga4Error("upstream", auth_method="service_account",
                           http_status=response.status_code)
        return token
    except Exception:
        raise Ga4Error("upstream", auth_method="service_account",
                       http_status=response.status_code) from None


def normalize_gsc_site_url(value: str) -> str:
    """Canonical Search Console property identifier.

    Domain properties are `sc-domain:example.com` (no scheme, no
    trailing slash); URL-prefix properties are `https://example.com/`
    (trailing slash required by the API). A bare domain typed by the
    admin becomes the URL-prefix form; auto-resolution against the
    account's real property list (below) corrects it to the domain
    form when that is what was actually verified — the exact
    mismatch behind «گزارش بارگذاری نشد» (domain verified, URL
    entered, Google answered 403 and the UI hid it)."""
    raw = _clean_str(value).strip()
    if not raw:
        return ""
    if raw.lower().startswith("sc-domain:"):
        host = raw.split(":", 1)[1].strip().strip("/").lower()
        return f"sc-domain:{host}" if host else ""
    if "://" not in raw:
        raw = f"https://{raw.strip('/')}"
    try:
        parsed = urlparse(raw)
        host = (parsed.hostname or "").lower()
        # .port raises ValueError on a non-numeric / out-of-range
        # port (https://host:abc/) and urlparse itself on a broken
        # IPv6 literal — Reza's GSC tab surfaced exactly that as
        # «500 · unexpected ValueError». Malformed identifier = ""
        # here; callers turn a non-empty-but-unusable stored value
        # into the structured invalid_gsc_site_url error.
        port = f":{parsed.port}" if parsed.port else ""
    except ValueError:
        return ""
    if not host:
        return ""
    scheme = (parsed.scheme or "https").lower()
    path = parsed.path or "/"
    if not path.endswith("/"):
        path += "/"
    return f"{scheme}://{host}{port}{path}"


def _gsc_host(site_url: str) -> str:
    raw = _clean_str(site_url).strip().lower()
    if raw.startswith("sc-domain:"):
        host = raw.split(":", 1)[1].strip("/")
    else:
        try:
            host = (urlparse(raw).hostname or "").lower()
        except ValueError:  # broken IPv6 literal etc.
            return ""
    return host[4:] if host.startswith("www.") else host


def resolve_gsc_site(configured: str, sites: list[dict]) -> str:
    """Pick the account's real property matching what was configured:
    exact identifier first, then same host (www-insensitive),
    preferring the domain property over URL-prefix ones."""
    usable = [s for s in sites or []
              if isinstance(s, dict) and _clean_str(s.get("site_url"))
              and s.get("permission_level") != "siteUnverifiedUser"]
    wanted = normalize_gsc_site_url(configured)
    for site in usable:
        if normalize_gsc_site_url(site["site_url"]) == wanted and wanted:
            return _clean_str(site["site_url"])
    host = _gsc_host(configured)
    if not host:
        return ""
    matches = [s for s in usable if _gsc_host(s["site_url"]) == host]
    for prefix in ("sc-domain:", "https://", "http://"):
        for site in matches:
            if _clean_str(site["site_url"]).lower().startswith(prefix):
                return _clean_str(site["site_url"])
    return _clean_str(matches[0]["site_url"]) if matches else ""


def _fetch_gsc_sites(token: str, auth_method: str) -> list[dict]:
    """Properties the connected account can actually read
    (GET /webmasters/v3/sites) — the authoritative list, like the
    GA4 property picker. Exact Google error surfaces on failure
    (e.g. Search Console API not enabled -> api_not_enabled)."""
    import httpx

    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            response = client.get(
                GSC_API_BASE,
                headers={"Authorization": f"Bearer {token}"})
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method) from None
    if response.status_code != 200:
        _raise_google_error(response, auth_method,
                            invalid_code="gsc_site_not_found")
    try:
        payload = response.json() or {}
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method,
                       http_status=response.status_code) from None
    if not isinstance(payload, dict):
        raise Ga4Error("upstream", auth_method=auth_method,
                       http_status=response.status_code)
    sites = []
    for entry in payload.get("siteEntry") or []:
        if not isinstance(entry, dict):
            continue
        site_url = str(entry.get("siteUrl") or "")
        if site_url:
            sites.append({
                "site_url": site_url,
                "permission_level": str(entry.get("permissionLevel") or ""),
            })
    return sites


def list_gsc_sites(db: Session) -> dict:
    """Picker source for the settings form."""
    if not oauth_connected(db) and not _setting_str(
            db, "gsc_service_account_json", "").strip():
        raise Ga4Error("missing_service_account_key",
                       missing=["gsc_service_account_json"])
    token, auth_method = _google_token_with_method(
        db, GSC_SCOPE, "gsc_service_account_json")
    return {"sites": _fetch_gsc_sites(token, auth_method),
            "auth_method": auth_method,
            "configured_site_url": normalize_gsc_site_url(
                analytics_config(db)["gsc_site_url"])}


def _gsc_query(token: str, site_url: str, start, end):
    import httpx
    from urllib.parse import quote

    url = (f"{GSC_API_BASE}/{quote(_clean_str(site_url), safe='')}"
           "/searchAnalytics/query")
    with httpx.Client(timeout=20, trust_env=False) as client:
        return client.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={
                "startDate": start.isoformat(),
                "endDate": end.isoformat(),
                "dimensions": ["query"],
                "rowLimit": 100,
            },
        )



def _parse_gsc_response(response, auth_method: str) -> list[dict]:
    try:
        return parse_gsc_rows(response.json())
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method,
                       http_status=getattr(response, "status_code", 0)) from None

def gsc_report(db: Session, days: int = 28) -> dict:
    """Keyword report from Search Console. Failures raise Ga4Error
    with the exact sanitized Google status/message (same contract
    as the GA4 tab) — never a generic string the UI cannot render.
    A configured identifier that does not match the verified
    property (https://… entered, sc-domain:… verified) is
    auto-resolved from the account's property list and persisted."""
    cfg = analytics_config(db)
    site_url = normalize_gsc_site_url(cfg["gsc_site_url"])
    if cfg["gsc_site_url"].strip() and not site_url:
        # Stored identifier is malformed (bad port / broken IPv6 /
        # no host): name it exactly instead of crashing in urlparse
        # («500 · unexpected ValueError», 2026-12-16) or silently
        # auto-discovering a different property.
        raise Ga4Error("invalid_gsc_site_url",
                       site_url=cfg["gsc_site_url"].strip()[:255])
    try:
        raw_json = decrypt_secret(
            _setting_str(db, "gsc_service_account_json", ""))
    except Exception:
        raise Ga4Error("bad_key", auth_method="service_account") from None
    if not raw_json and not oauth_connected(db):
        return {"configured": False, "rows": [], "site_url": site_url}

    days = _safe_days(days, 28)
    end = utcnow().date() - timedelta(days=2)  # GSC data lags ~2 days
    start = end - timedelta(days=days - 1)

    token, auth_method = _google_token_with_method(
        db, GSC_SCOPE, "gsc_service_account_json")

    if not site_url:
        # Auth connected but no site typed: discover it. One usable
        # property -> use + persist it; several -> ask via picker.
        sites = _fetch_gsc_sites(token, auth_method)
        usable = [s["site_url"] for s in sites
                  if s["permission_level"] != "siteUnverifiedUser"]
        if not usable:
            raise Ga4Error("gsc_no_sites", auth_method=auth_method)
        if len(usable) > 1:
            raise Ga4Error("gsc_site_not_selected",
                           auth_method=auth_method,
                           available_sites=usable)
        site_url = usable[0]
        update_setting(db, "gsc_site_url", site_url)

    try:
        response = _gsc_query(token, site_url, start, end)
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method) from None

    if response.status_code in (400, 403, 404):
        # Most likely identifier mismatch (domain vs URL-prefix) or
        # API-not-enabled. The sites list distinguishes them: if it
        # also fails, ITS exact error (api_not_enabled / permission)
        # is the one to show.
        sites = _fetch_gsc_sites(token, auth_method)
        resolved = resolve_gsc_site(site_url, sites)
        if resolved and normalize_gsc_site_url(resolved) != site_url:
            try:
                retry = _gsc_query(token, resolved, start, end)
            except Exception:
                raise Ga4Error("upstream",
                               auth_method=auth_method) from None
            if retry.status_code == 200:
                update_setting(db, "gsc_site_url", resolved)
                response, site_url = retry, resolved
            else:
                _raise_google_error(retry, auth_method,
                                    invalid_code="gsc_site_not_found")
        elif not resolved:
            detail = _google_error_details(response)
            raise Ga4Error(
                "gsc_site_not_found", auth_method=auth_method,
                site_url=site_url,
                available_sites=[s["site_url"] for s in sites
                                 if s["permission_level"]
                                 != "siteUnverifiedUser"],
                **detail)

    if response.status_code != 200:
        _raise_google_error(response, auth_method,
                            invalid_code="gsc_site_not_found")
    return {
        "configured": True,
        "site_url": site_url,
        "auth_method": auth_method,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "rows": _parse_gsc_response(response, auth_method),
    }


# --- GA4 Data API (Reza, 2026-12-16: «هر چیزی که گوگل آنالیتیکس از
# طریق API میده رو روی سایتم میخوام») ----------------------------------
# runReport / batchRunReports / runRealtimeReport with a service
# account (analytics.readonly). The service account must be added as
# a Viewer on the GA4 property; the property ID is the numeric one
# from GA4 Admin > Property settings (NOT the G- measurement ID).
# Short in-process cache (report 5 min, realtime 30 s) keeps quota
# use sane; quota/permission failures map to stable error codes the
# UI renders in fa/en — Google's raw body is never echoed.

GA4_SCOPE = "https://www.googleapis.com/auth/analytics.readonly"
GA4_API_BASE = "https://analyticsdata.googleapis.com/v1beta"
_GA4_CACHE: dict[str, tuple[float, dict]] = {}
_GA4_CACHE_LOCK = threading.Lock()
GA4_ADMIN_API_BASE = "https://analyticsadmin.googleapis.com/v1beta"


def _google_error_details(response) -> dict:
    """Sanitized Google error detail for diagnostics (no secrets)."""
    try:
        payload = response.json() or {}
        error = payload.get("error") or {}
    except Exception:
        payload, error = {}, {}
    if isinstance(error, str):
        # OAuth token endpoint shape: {"error": "invalid_grant",
        # "error_description": "..."} — error is a string, and
        # error.get(...) below used to AttributeError out of the
        # handler into a plain-string 500 the UI rendered as bare
        # «گزارش بارگذاری نشد» (2026-12-16).
        error = {"status": error,
                 "message": str(payload.get("error_description") or "")}
    elif not isinstance(error, dict):
        error = {}
    reason = service = ""
    for detail in error.get("details") or []:
        if isinstance(detail, dict):
            reason = reason or str(detail.get("reason") or "")
            metadata = detail.get("metadata") or {}
            if isinstance(metadata, dict):
                service = service or str(metadata.get("service") or "")
    message = re.sub(r"\s+", " ", str(error.get("message") or "")).strip()[:500]
    try:
        http_status = int(getattr(response, "status_code", 0) or 0)
    except (TypeError, ValueError):
        http_status = 0
    return {"google_status": str(error.get("status") or "")[:80],
            "google_message": message, "google_reason": reason[:120],
            "google_service": service[:160],
            "http_status": http_status}


def _raise_google_error(response, auth_method: str = "",
                        invalid_code: str = "invalid_property"):
    detail = _google_error_details(response)
    text = (f"{detail['google_status']} {detail['google_reason']} "
            f"{detail['google_message']}").lower()
    if "service_disabled" in text or "has not been used" in text or "is disabled" in text:
        code = "api_not_enabled"
    elif response.status_code == 429:
        code = "quota"
    elif response.status_code in (401, 403):
        code = "permission"
    elif response.status_code in (400, 404):
        code = invalid_code
    else:
        code = "upstream"
    raise Ga4Error(code, auth_method=auth_method, **detail)


def classify_ga4_id(value: str) -> str:
    """measurement | property_or_stream | invalid. A bare numeric
    stream ID is indistinguishable from a property ID by shape —
    the picker/stream check is the authoritative validation."""
    raw = _clean_str(value).strip()
    if GA_MEASUREMENT_ID_RE.match(raw.upper()):
        return "measurement"
    if normalize_ga4_property_id(raw):
        return "property_or_stream"
    return "invalid"


def parse_account_summaries(payload: dict) -> list[dict]:
    properties = []
    if not isinstance(payload, dict):
        return properties
    for account in payload.get("accountSummaries") or []:
        if not isinstance(account, dict):
            continue
        for prop in account.get("propertySummaries") or []:
            if not isinstance(prop, dict):
                continue
            property_id = normalize_ga4_property_id(str(prop.get("property") or ""))
            if not property_id:
                continue
            properties.append({
                "property_id": property_id,
                "display_name": str(prop.get("displayName") or property_id),
                "property_type": str(prop.get("propertyType") or ""),
                "parent": str(prop.get("parent") or ""),
                "account_id": str(account.get("account") or "").replace("accounts/", ""),
                "account_display_name": str(account.get("displayName") or ""),
            })
    return properties


def _admin_get(token: str, path: str, auth_method: str, params=None) -> dict:
    import httpx
    try:
        with httpx.Client(timeout=25, trust_env=False) as client:
            response = client.get(f"{GA4_ADMIN_API_BASE}/{path}",
                                  headers={"Authorization": f"Bearer {token}"},
                                  params=params or {})
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method) from None
    if response.status_code != 200:
        _raise_google_error(response, auth_method)
    try:
        payload = response.json()
    except Exception:
        raise Ga4Error("upstream", auth_method=auth_method,
                       http_status=response.status_code) from None
    return payload if isinstance(payload, dict) else {}


def _property_streams(token: str, property_id: str, auth_method: str) -> list[dict]:
    payload = _admin_get(token, f"properties/{property_id}/dataStreams", auth_method)
    streams = []
    for stream in payload.get("dataStreams") or []:
        if not isinstance(stream, dict):
            continue
        web = stream.get("webStreamData") or {}
        if not isinstance(web, dict):
            web = {}
        streams.append({
            "stream_id": str(stream.get("name") or "").rsplit("/", 1)[-1],
            "display_name": str(stream.get("displayName") or ""),
            "type": str(stream.get("type") or ""),
            "measurement_id": str(web.get("measurementId") or ""),
            "default_uri": str(web.get("defaultUri") or ""),
        })
    return streams


def list_ga4_properties(db: Session) -> dict:
    """Accessible properties via Admin API accountSummaries — the
    picker replaces manual ID typing after OAuth/service-account."""
    if not oauth_connected(db) and not _setting_str(
            db, "ga4_service_account_json", "").strip():
        raise Ga4Error("missing_service_account_key",
                       missing=["ga4_service_account_json"])
    token, auth_method = _google_token_with_method(
        db, GA4_SCOPE, "ga4_service_account_json")
    properties, page_token = [], ""
    for _ in range(10):
        params = {"pageSize": 200}
        if page_token:
            params["pageToken"] = page_token
        payload = _admin_get(token, "accountSummaries", auth_method, params)
        properties.extend(parse_account_summaries(payload))
        page_token = str(payload.get("nextPageToken") or "")
        if not page_token:
            break
    configured_measurement = analytics_config(db)["ga_measurement_id"]
    selected = normalize_ga4_property_id(
        _setting_str(db, "ga4_property_id", ""))
    for prop in properties[:50]:
        try:
            prop["streams"] = _property_streams(token, prop["property_id"], auth_method)
            prop["measurement_match"] = bool(configured_measurement) and any(
                s["measurement_id"] == configured_measurement
                for s in prop["streams"])
        except Ga4Error as exc:
            prop["streams"] = []
            prop["measurement_match"] = False
            prop["streams_error"] = exc.code
    return {"properties": properties, "auth_method": auth_method,
            "selected_property_id": selected,
            "configured_measurement_id": configured_measurement}


class Ga4Error(Exception):
    """Stable error code for the UI: missing_property_id |
    missing_service_account_key | missing_both |
    measurement_id_in_property_field | bad_key | permission |
    quota | invalid_property | upstream. `missing` names the exact
    settings still empty, so the UI never shows a generic
    "not connected" when the admin did enter something."""

    def __init__(self, code: str, missing: list[str] | None = None,
                 auth_method: str = "", google_status: str = "",
                 google_message: str = "", google_reason: str = "",
                 google_service: str = "", http_status: int = 0,
                 available_sites: list[str] | None = None,
                 site_url: str = "", diagnostic: str = ""):
        super().__init__(code)
        self.code = code
        self.missing = missing or []
        self.auth_method = auth_method
        self.google_status = google_status
        self.google_message = google_message
        self.google_reason = google_reason
        self.google_service = google_service
        self.http_status = http_status
        self.available_sites = available_sites or []
        self.site_url = site_url
        # Safe pinpoint for unexpected failures: module:function:line
        # of the deepest frame only — never the exception message,
        # which can carry secrets/URLs (2026-12-16 GSC ValueError).
        self.diagnostic = diagnostic


def ga4_setup_status(db: Session) -> dict:
    """Exact setup state for the settings wizard: which of the two
    required pieces (numeric property ID, service-account key) is
    present, missing, or the classic G- measurement ID typed into
    the numeric property field."""
    raw_property = _setting_str(db, "ga4_property_id", "").strip()
    property_id = normalize_ga4_property_id(raw_property)
    key_stored = bool(
        _setting_str(db, "ga4_service_account_json", "").strip())
    oauth = oauth_connected(db)
    missing = []
    if not property_id:
        missing.append("ga4_property_id")
    if not key_stored and not oauth:
        missing.append("ga4_service_account_json")
    if GA_MEASUREMENT_ID_RE.match(raw_property.upper()):
        status = "measurement_id_in_property_field"
    elif len(missing) == 2:
        status = "missing_both"
    elif missing == ["ga4_property_id"]:
        status = "missing_property_id"
    elif missing:
        status = "missing_service_account_key"
    else:
        status = "ready"
    return {"status": status, "missing": missing,
            "property_id": property_id, "key_stored": key_stored,
            "oauth_connected": oauth,
            "auth_method": "oauth" if oauth else ("service_account" if key_stored else "")}


def _ga4_credentials(db: Session) -> tuple[str, dict | None]:
    setup = ga4_setup_status(db)
    if setup["missing"]:
        raise Ga4Error(setup["status"], missing=setup["missing"])
    return setup["property_id"], None


def parse_ga4_report(payload: dict) -> list[dict]:
    """Rows as {dimension values by name, metric values as floats}."""
    if not isinstance(payload, dict):
        return []
    def _headers(key):
        return [h.get("name") if isinstance(h, dict) else None
                for h in payload.get(key) or []]
    dim_headers = _headers("dimensionHeaders")
    metric_headers = _headers("metricHeaders")
    rows = []
    for row in payload.get("rows") or []:
        if not isinstance(row, dict):
            continue
        out: dict = {}
        for name, value in zip(dim_headers, row.get("dimensionValues") or []):
            out[name] = value.get("value", "") if isinstance(value, dict) else ""
        for name, value in zip(metric_headers, row.get("metricValues") or []):
            try:
                out[name] = float(value.get("value") or 0) \
                    if isinstance(value, dict) else 0.0
            except (TypeError, ValueError, OverflowError):
                out[name] = 0.0
        rows.append(out)
    return rows


def _ga4_post(token: str, path: str, body: dict, auth_method: str = "") -> dict:
    import httpx

    try:
        with httpx.Client(timeout=25, trust_env=False) as client:
            response = client.post(
                f"{GA4_API_BASE}/{path}",
                headers={"Authorization": f"Bearer {token}"},
                json=body,
            )
    except Exception:
        raise Ga4Error("upstream") from None
    if response.status_code == 200:
        try:
            payload = response.json()
        except Exception:
            raise Ga4Error("upstream", auth_method=auth_method,
                           http_status=response.status_code) from None
        return payload if isinstance(payload, dict) else {}
    _raise_google_error(response, auth_method)


def _report(dimensions, metrics, date_ranges, limit=25, order_metric=None):
    # GA4 Data API: at most 10 metrics in one (nested) request —
    # Reza hit 400 INVALID_ARGUMENT with 13 totals metrics.
    if len(metrics) > 10:
        raise ValueError("GA4 report requests are limited to 10 metrics")
    body = {
        "dimensions": [{"name": d} for d in dimensions],
        "metrics": [{"name": m} for m in metrics],
        "dateRanges": date_ranges,
        "limit": str(limit),
    }
    if order_metric:
        body["orderBys"] = [{
            "metric": {"metricName": order_metric}, "desc": True,
        }]
    return body


def estimate_exit_pages(top_pages: list, referrer_rows: list,
                        site_host: str = "") -> list:
    """Estimated exits per page (Data API has no exits metric).

    exits(page) ~= views(page) - views whose pageReferrer is page.
    Referrer is a full URL; when the site host is known, only
    same-host (or www-variant) referrers count as onward views.
    """
    host = (site_host or "").lower().removeprefix("www.")
    onward: dict = {}
    for row in referrer_rows or []:
        ref = str(row.get("pageReferrer") or "")
        if not ref or ref == "(not set)":
            continue
        try:
            parsed = urlparse(ref if "://" in ref else f"https://{ref}")
            ref_host = (parsed.hostname or "").lower().removeprefix("www.")
            views_onward = float(row.get("screenPageViews") or 0)
        except (TypeError, ValueError):
            continue
        if host and ref_host and ref_host != host:
            continue
        path = parsed.path or "/"
        onward[path] = onward.get(path, 0) + views_onward
    out = []
    for row in top_pages or []:
        path = str(row.get("pagePath") or "")
        try:
            views = float(row.get("screenPageViews") or 0)
        except (TypeError, ValueError):
            views = 0.0
        out.append({
            "pagePath": path,
            "exits": max(0.0, views - onward.get(path, 0)),
            "screenPageViews": views,
            "estimated": True,
        })
    return sorted(out, key=lambda r: r["exits"], reverse=True)[:25]


def ga4_report(db: Session, days: int = 28, compare: bool = True) -> dict:
    """Full GA4 report bundle for the آمار و سئو page."""
    property_id, service_account = _ga4_credentials(db)
    days = _safe_days(days, 28)
    cache_key = f"report:{property_id}:{days}:{compare}"
    with _GA4_CACHE_LOCK:
        cached = _GA4_CACHE.get(cache_key)
        if cached and time.monotonic() - cached[0] < 300:
            return cached[1]

    end = utcnow().date()
    start = end - timedelta(days=days - 1)
    current = {"startDate": start.isoformat(), "endDate": end.isoformat(),
               "name": "current"}
    ranges = [current]
    previous = None
    if compare:
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - timedelta(days=days - 1)
        previous = {"startDate": prev_start.isoformat(),
                    "endDate": prev_end.isoformat(), "name": "previous"}
        ranges.append(previous)

    token, auth_method = _google_token_with_method(db, GA4_SCOPE, "ga4_service_account_json")
    totals_metrics = [
        "totalUsers", "newUsers", "sessions", "screenPageViews",
        "engagementRate", "bounceRate", "averageSessionDuration",
        "userEngagementDuration", "eventCount", "keyEvents",
        "engagedSessions", "sessionsPerUser", "screenPageViewsPerSession",
    ]
    # batchRunReports accepts at most 5 reports per call, and each
    # nested request at most 10 metrics: totals (13) split 10 + 3
    # and merged by dateRange below.
    batch1 = {"requests": [
        _report([], totals_metrics[:10], ranges, limit=2),
        _report(["date"], ["totalUsers", "sessions", "screenPageViews"],
                [current], limit=400),
        _report(["sessionSourceMedium"],
                ["sessions", "totalUsers", "engagementRate", "keyEvents"],
                [current], order_metric="sessions"),
        _report(["sessionCampaignName"], ["sessions", "keyEvents"],
                [current], order_metric="sessions"),
        _report(["newVsReturning"], ["totalUsers", "sessions", "engagementRate"],
                [current], limit=5),
    ]}
    batch2 = {"requests": [
        _report([], totals_metrics[10:], ranges, limit=2),
        _report(["pagePath"],
                ["screenPageViews", "totalUsers", "userEngagementDuration"],
                [current], order_metric="screenPageViews"),
        _report(["landingPage"], ["sessions", "engagementRate", "keyEvents"],
                [current], order_metric="sessions"),
        # GA4 Data API has NO exits metric (Explore-only; Reza hit
        # 400 "Field exits is not a valid metric"). Estimate exits
        # below: views of a page minus views whose pageReferrer is
        # that page. pageReferrer + screenPageViews are valid.
        _report(["pageReferrer"], ["screenPageViews"],
                [current], limit=1000, order_metric="screenPageViews"),
        _report(["eventName"], ["eventCount", "keyEvents", "totalUsers"],
                [current], limit=30, order_metric="eventCount"),
    ]}
    batch3 = {"requests": [
        _report(["deviceCategory"], ["totalUsers", "sessions", "engagementRate"],
                [current], limit=10, order_metric="sessions"),
        _report(["browser"], ["totalUsers", "sessions"], [current],
                limit=15, order_metric="sessions"),
        _report(["operatingSystem"], ["totalUsers", "sessions"], [current],
                limit=15, order_metric="sessions"),
        _report(["country"], ["totalUsers", "sessions", "engagementRate"],
                [current], limit=20, order_metric="sessions"),
        _report(["city"], ["totalUsers", "sessions"], [current],
                limit=20, order_metric="sessions"),
    ]}
    batch4 = {"requests": [
        # Demographics: only what the API returns (Google thresholds
        # small samples; rows may be "(not set)" or absent entirely).
        _report(["userAgeBracket", "userGender"], ["totalUsers"],
                [current], limit=30, order_metric="totalUsers"),
    ]}
    reports: list[dict] = []
    for batch in (batch1, batch2, batch3, batch4):
        payload = _ga4_post(
            token, f"properties/{property_id}:batchRunReports", batch, auth_method)
        reports.extend(r for r in payload.get("reports") or []
                       if isinstance(r, dict))
    parsed = [parse_ga4_report(r) for r in reports]
    while len(parsed) < 16:
        parsed.append([])

    # Merge the two totals chunks by dateRange (current/previous).
    totals_by_range: dict = {}
    for row in parsed[0] + parsed[5]:
        key = row.get("dateRange") or "current"
        totals_by_range.setdefault(key, {}).update(row)
    totals_rows = list(totals_by_range.values())
    totals = next(
        (r for r in totals_rows if r.get("dateRange") in (None, "", "current")),
        totals_rows[0] if totals_rows else {},
    )
    totals_previous = next(
        (r for r in totals_rows if r.get("dateRange") == "previous"), None)
    trend = sorted(
        ({"date": (lambda d: f"{d[:4]}-{d[4:6]}-{d[6:8]}")(_clean_str(r.get("date"))),
          "users": r.get("totalUsers", 0), "sessions": r.get("sessions", 0),
          "pageviews": r.get("screenPageViews", 0)} for r in parsed[1]),
        key=lambda r: r["date"],
    )
    result = {
        "configured": True,
        "property_id": property_id,
        "days": days,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "compare": bool(compare),
        "totals": totals,
        "totals_previous": totals_previous,
        "trend": trend,
        "sources": parsed[2],
        "campaigns": parsed[3],
        "new_vs_returning": parsed[4],
        "top_pages": parsed[6],
        "landing_pages": parsed[7],
        "exit_pages": estimate_exit_pages(
            parsed[6], parsed[8],
            _gsc_host(_setting_str(db, "gsc_site_url", "")
                      if db is not None else "")),
        "events": parsed[9],
        "devices": parsed[10],
        "browsers": parsed[11],
        "operating_systems": parsed[12],
        "countries": parsed[13],
        "cities": parsed[14],
        "demographics": parsed[15],
    }
    with _GA4_CACHE_LOCK:
        _GA4_CACHE[cache_key] = (time.monotonic(), result)
    return result


def ga4_realtime(db: Session) -> dict:
    """Realtime active users/pages/devices/countries (last 30 min)."""
    property_id, service_account = _ga4_credentials(db)
    cache_key = f"realtime:{property_id}"
    with _GA4_CACHE_LOCK:
        cached = _GA4_CACHE.get(cache_key)
        if cached and time.monotonic() - cached[0] < 30:
            return cached[1]
    token, auth_method = _google_token_with_method(db, GA4_SCOPE, "ga4_service_account_json")

    def rt(dimensions, metrics, limit=15):
        return {
            "dimensions": [{"name": d} for d in dimensions],
            "metrics": [{"name": m} for m in metrics],
            "limit": str(limit),
        }

    payloads = [
        _ga4_post(token, f"properties/{property_id}:runRealtimeReport",
                  rt([], ["activeUsers", "screenPageViews"], limit=1), auth_method),
        _ga4_post(token, f"properties/{property_id}:runRealtimeReport",
                  rt(["unifiedScreenName"], ["activeUsers", "screenPageViews"]), auth_method),
        _ga4_post(token, f"properties/{property_id}:runRealtimeReport",
                  rt(["deviceCategory"], ["activeUsers"], limit=10), auth_method),
        _ga4_post(token, f"properties/{property_id}:runRealtimeReport",
                  rt(["country"], ["activeUsers"]), auth_method),
        _ga4_post(token, f"properties/{property_id}:runRealtimeReport",
                  rt(["minutesAgo"], ["activeUsers"], limit=30), auth_method),
    ]
    parsed = [parse_ga4_report(p) for p in payloads]
    result = {
        "configured": True,
        "property_id": property_id,
        "active_users": (parsed[0][0].get("activeUsers", 0) if parsed[0] else 0),
        "pageviews": (parsed[0][0].get("screenPageViews", 0) if parsed[0] else 0),
        "pages": parsed[1],
        "devices": parsed[2],
        "countries": parsed[3],
        "by_minute": sorted(parsed[4],
                            key=lambda r: _safe_int(r.get("minutesAgo")),
                            reverse=True),
    }
    with _GA4_CACHE_LOCK:
        _GA4_CACHE[cache_key] = (time.monotonic(), result)
    return result


def ga4_test_connection(db: Session) -> dict:
    """Real report probe — same endpoint/auth/property as GA tab.

    The old metadata GET could succeed without property Viewer
    access, so test said OK while reports were denied (Reza).
    A minimal runReport proves exactly what the tab needs."""
    property_id, service_account = _ga4_credentials(db)
    token, auth_method = _google_token_with_method(db, GA4_SCOPE, "ga4_service_account_json")
    end = utcnow().date()
    _ga4_post(token, f"properties/{property_id}:runReport", {
        "metrics": [{"name": "totalUsers"}],
        "dateRanges": [{"startDate": (end - timedelta(days=6)).isoformat(),
                        "endDate": end.isoformat()}],
        "limit": "1",
    }, auth_method)
    result = {"ok": True, "property_id": property_id, "auth_method": auth_method}
    configured = analytics_config(db)["ga_measurement_id"]
    if configured:
        try:
            streams = _property_streams(token, property_id, auth_method)
            result["streams"] = streams
            result["measurement_match"] = any(
                s["measurement_id"] == configured for s in streams)
            result["configured_measurement_id"] = configured
        except Ga4Error as exc:
            result["measurement_match"] = None
            result["streams_error"] = exc.code
    return result


def matomo_report(db: Session, days: int = 28) -> dict:
    """Matomo Reporting API proxy (token stays server-side)."""
    cfg = analytics_config(db)
    try:
        token = decrypt_secret(_setting_str(db, "matomo_token", ""))
    except Exception:
        token = ""
    if not cfg["matomo_url"] or not cfg["matomo_site_id"] or not token:
        return {"configured": False, "rows": []}
    import httpx
    days = _safe_days(days, 28)
    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            response = client.get(f"{cfg['matomo_url']}/index.php", params={
                "module": "API", "method": "VisitsSummary.get",
                "idSite": cfg["matomo_site_id"], "period": "range",
                "date": f"last{days}", "format": "JSON", "token_auth": token})
    except Exception:
        raise Ga4Error("upstream") from None
    if response.status_code != 200:
        _raise_google_error(response)
    try:
        payload = response.json()
    except Exception:
        raise Ga4Error("upstream",
                       http_status=response.status_code) from None
    if isinstance(payload, dict) and payload.get("result") == "error":
        raise Ga4Error("permission", google_message=str(payload.get("message") or "")[:300])
    return {"configured": True, "summary": payload if isinstance(payload, dict) else {}}


# --- Microsoft Clarity Data Export API ------------------------------
# The Clarity dashboard itself cannot be embedded (Microsoft blocks
# framing) and proxying it would break auth/ToS, so the panel shows
# native cards from the official Data Export API instead:
# GET https://www.clarity.ms/export-data/api/v1/project-live-insights
# Bearer token from Clarity Settings -> Data Export. Hard limits:
# 10 requests/project/day, last 1-3 days only, aggregate metrics —
# no recordings/heatmaps (those stay in the Clarity dashboard,
# opened in a new tab). Cache 6h + refresh floor 1h + self cap
# 8 fetches/day keep us safely under the quota.
CLARITY_INSIGHTS_URL = (
    "https://www.clarity.ms/export-data/api/v1/project-live-insights")
_CLARITY_CACHE: dict = {}
_CLARITY_CACHE_TTL = 6 * 3600
_CLARITY_REFRESH_FLOOR = 3600
_CLARITY_DAILY_SELF_CAP = 8
_CLARITY_FETCH_TIMES: list = []
_CLARITY_LOCK = threading.Lock()


def clear_clarity_cache() -> None:
    with _CLARITY_LOCK:
        _CLARITY_CACHE.clear()


def _fetch_clarity_insights(token: str, days: int):
    """One upstream call. Returns (status, payload-or-None).
    Split out so tests mock this, never the network."""
    import httpx
    with httpx.Client(timeout=20, trust_env=False) as client:
        response = client.get(
            CLARITY_INSIGHTS_URL, params={"numOfDays": days},
            headers={"Authorization": f"Bearer {token}",
                     "Content-Type": "application/json"})
    if response.status_code != 200:
        return response.status_code, None
    try:
        return 200, response.json()
    except Exception:
        return 502, None


def _normalize_clarity_metrics(payload) -> list:
    """Sanitize the metric-group array: known shape only, scalar
    values, capped rows — the panel renders generically from this."""
    groups = []
    if not isinstance(payload, list):
        return groups
    for group in payload[:30]:
        if not isinstance(group, dict):
            continue
        name = str(group.get("metricName") or "").strip()[:80]
        rows = group.get("information")
        if not name or not isinstance(rows, list):
            continue
        clean_rows = []
        for row in rows[:50]:
            if not isinstance(row, dict):
                continue
            clean = {}
            for key, value in list(row.items())[:20]:
                if isinstance(value, (int, float)) and not isinstance(value, bool):
                    clean[str(key)[:60]] = value
                elif isinstance(value, str):
                    clean[str(key)[:60]] = value[:300]
            if clean:
                clean_rows.append(clean)
        groups.append({"metricName": name, "information": clean_rows})
    return groups


def clarity_insights(db: Session, days: int = 3,
                     refresh: bool = False) -> dict:
    """Cached Data Export insights. Never raises for the expected
    states — the panel renders exact fa/en text per code."""
    days = days if days in (1, 2, 3) else 3
    try:
        token = decrypt_secret(_setting_str(db, "clarity_api_token", ""))
    except Exception:
        token = ""
    if not token:
        return {"configured": False, "code": "missing_token",
                "days": days, "metrics": []}
    now = time.time()
    with _CLARITY_LOCK:
        cached = _CLARITY_CACHE.get(days)
        if cached and now - cached[0] < _CLARITY_CACHE_TTL and (
                not refresh
                or now - cached[0] < _CLARITY_REFRESH_FLOOR):
            return {**cached[1], "cached": True}
        # Self-imposed daily cap, under Microsoft's 10/day.
        _CLARITY_FETCH_TIMES[:] = [
            ts for ts in _CLARITY_FETCH_TIMES if now - ts < 86400]
        if len(_CLARITY_FETCH_TIMES) >= _CLARITY_DAILY_SELF_CAP:
            if cached:
                return {**cached[1], "cached": True,
                        "code": "quota_exceeded"}
            return {"configured": True, "code": "quota_exceeded",
                    "days": days, "metrics": []}
        _CLARITY_FETCH_TIMES.append(now)
    try:
        status, payload = _fetch_clarity_insights(token, days)
    except Exception:
        status, payload = 502, None
    if status != 200:
        code = {401: "invalid_token", 403: "invalid_token",
                429: "quota_exceeded", 400: "bad_request"}.get(
                    status, "upstream")
        with _CLARITY_LOCK:
            cached = _CLARITY_CACHE.get(days)
        if cached:
            return {**cached[1], "cached": True, "code": code}
        return {"configured": True, "code": code, "days": days,
                "metrics": [], "http_status": status}
    result = {"configured": True, "code": "ok", "days": days,
              "metrics": _normalize_clarity_metrics(payload),
              "fetched_at": utcnow().isoformat() + "Z"}
    with _CLARITY_LOCK:
        _CLARITY_CACHE[days] = (now, result)
    return {**result, "cached": False}

# --- Google Trends (realtime Trending-now, default geo=IR) ----------
# Primary source is the live Trending page for the past 4 hours
# (trends.google.com/trending?geo=<CC>&hours=4): its server-rendered
# table carries the current title, search volume, growth, how long
# ago the trend started and whether it is still Active. The older
# Trending-now RSS export lags that page (it showed the past day),
# so RSS is only merged in for the picture / related-news fields the
# table lacks, and is the fallback when the table cannot be parsed.
# Pictures live on encrypted-tbn*.gstatic.com, which the panel CSP
# (img-src 'self' ...) blocks in the browser, so they are served
# through the authenticated same-origin proxy below.
# Derived responses cached per exact filter params incl. geo; the
# raw Google pool cached per (geo, window) so switching
# category/sort/active within the
# TTL never refetches Google (its category/status/sort controls are
# client-side filters over the same shipped pool — verified live
# 2026-12-17: category/status/sort URL params do not change the SSR
# payload, while hours=4 vs hours=24 ship genuinely separate pools).
_TRENDS_CACHE: dict = {}
_TRENDS_POOL_CACHE: dict = {}
_TRENDS_TTL = 60  # realtime list: refetch at most once a minute
_TRENDS_WINDOW_HOURS = 4
TRENDS_WINDOWS = (4, 24)
TRENDS_SORTS = ("relevance", "volume", "growth", "start")
# Google's Trending-now category ids (its Category menu, 19 entries;
# id 12 does not exist). 0 = all categories.
TRENDS_CATEGORIES = {
    1: "autos", 2: "beauty", 3: "business", 4: "entertainment",
    5: "food", 6: "games", 7: "health", 8: "hobbies",
    9: "jobs", 10: "law", 11: "other", 13: "pets", 14: "politics",
    15: "science", 16: "shopping", 17: "sports", 18: "technology",
    19: "travel", 20: "climate",
}
_TRENDS_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
              "AppleWebKit/537.36 Chrome/131 Safari/537.36")
# Country contract shared by Trending-now, Explore and export:
# default "IR", "" is worldwide, otherwise an ISO 3166-1 alpha-2
# code from the embedded GeoIP table plus XK (Kosovo — not
# ISO-assigned, but Google Trends lists it as a location).
# Sub-regions (US-CA) are deliberately not part of this contract.
# Worldwide is supported by Explore only (verified live
# 2026-12-17): Google Trending-now has NO worldwide list — its
# geo="" page silently defaults to the US pool (115 identical
# titles), so Trending-now must never fetch or label that pool as
# worldwide; geo="" there returns worldwide_trending_unsupported
# with no fetch at all.
TRENDS_DEFAULT_GEO = "IR"
TRENDS_GEOS = frozenset(_ISO_COUNTRIES) | {"XK", ""}


def normalize_trends_geo(geo=TRENDS_DEFAULT_GEO):
    """Normalized geo ("" = worldwide) or None when invalid.

    None means "not supplied" and falls back to the IR default; an
    explicit empty string is the worldwide selection and is kept.
    Lowercase / padded input is normalized, never silently remapped
    to a different country."""
    if geo is None:
        return TRENDS_DEFAULT_GEO
    if not isinstance(geo, str):
        return None
    geo = geo.strip().upper()
    return geo if geo in TRENDS_GEOS else None


def _require_trends_geo(geo):
    normalized = normalize_trends_geo(geo)
    if normalized is None:
        raise ValueError("invalid_trends_geo")
    return normalized


def trends_geo_slug(geo):
    """Filename/guid/source slug: ir / us / xk / worldwide."""
    return (geo or "").lower() or "worldwide"


def _traffic_num(raw):
    m = re.match(r"([\d,.]+)\s*([KMB]?)", str(raw or "").replace("+", ""))
    if not m: return 0
    mult = {"": 1, "K": 1000, "M": 1000000, "B": 1000000000}[m.group(2)]
    try: return int(float(m.group(1).replace(",", "")) * mult)
    except ValueError: return 0

def parse_trends_rss(xml_text):
    import xml.etree.ElementTree as ET
    ns = {"ht": "https://trends.google.com/trending/rss"}
    root = ET.fromstring(xml_text)
    items = []
    for it in root.iter("item"):
        def txt(path):
            el = it.find(path, ns)
            return (el.text or "").strip() if el is not None and el.text else ""
        news = []
        for n in it.findall("ht:news_item", ns):
            def ntxt(p):
                el = n.find(p, ns)
                return (el.text or "").strip() if el is not None and el.text else ""
            if ntxt("ht:news_item_title"):
                news.append({"title": ntxt("ht:news_item_title"),
                             "url": ntxt("ht:news_item_url"),
                             "source": ntxt("ht:news_item_source"),
                             "picture": ntxt("ht:news_item_picture")})
        title = txt("title")
        if title:
            items.append({"title": title, "traffic": txt("ht:approx_traffic"),
                          "traffic_num": _traffic_num(txt("ht:approx_traffic")),
                          "published": txt("pubDate"), "picture": txt("ht:picture"),
                          "picture_source": txt("ht:picture_source"), "news": news,
                          "growth_percent": None, "started_ago_minutes": None,
                          "active": None, "started_at": None, "ended_at": None,
                          "category_ids": [], "breakdown": []})
    items.sort(key=lambda x: -x["traffic_num"])
    for i, x in enumerate(items, 1): x["rank"] = x["relevance_rank"] = i
    return items

def _cell_text(cell_html):
    import html as _html
    text = re.sub(r"<[^>]+>", " ", cell_html)
    return re.sub(r"\s+", " ", _html.unescape(text)).strip()

def parse_trending_now_html(html_text):
    """Parse the SSR table of /trending?geo=<CC>&hours=4 (hl=en labels;
    trend titles stay Persian). Rows: title+summary | volume+growth |
    started-ago+status | breakdown | sparkline. Class names are
    obfuscated and rotate, so parse cell text, not classes — the one
    class used (mZ3RIc, the title div) has a text fallback."""
    items = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html_text or "", re.S):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(cells) < 4:
            continue
        title_m = re.search(r'class="mZ3RIc"[^>]*>(.*?)</div>', cells[1], re.S)
        title = _cell_text(title_m.group(1)) if title_m else ""
        volume = _cell_text(cells[2])
        vol_m = re.match(r"([\d,.]+\s*[KMB]?\+)", volume)
        if not title or not vol_m:
            continue  # header / spacer rows
        growth_m = re.search(r"([\d,]+)%", volume)
        started = _cell_text(cells[3])
        ago_m = re.search(r"(\d+)\s*(minute|hour|day)s?\s+ago", started)
        ago_minutes = None
        if ago_m:
            ago_minutes = int(ago_m.group(1)) * {"minute": 1, "hour": 60,
                                                 "day": 1440}[ago_m.group(2)]
        items.append({
            "title": title, "traffic": vol_m.group(1).replace(" ", ""),
            "traffic_num": _traffic_num(vol_m.group(1)),
            "growth_percent": (int(growth_m.group(1).replace(",", ""))
                               if growth_m else None),
            "started_ago_minutes": ago_minutes,
            "active": ("Active" in started) if started else None,
            "started_at": None, "ended_at": None,
            "category_ids": [], "breakdown": [],
            "published": "", "picture": "", "picture_source": "", "news": []})
    for i, x in enumerate(items, 1):
        x["rank"] = x["relevance_rank"] = i
    return items

def _format_traffic(num):
    num = _safe_int(num, 0)
    for suffix, mult in (("B", 1_000_000_000), ("M", 1_000_000), ("K", 1000)):
        if num >= mult:
            value = num / mult
            text = f"{value:.0f}" if value == int(value) else f"{value:.1f}"
            return f"{text}{suffix}+"
    return f"{num}+"


def parse_trending_embedded(html_text, now_ts=None):
    """Parse the full Trending-now pool Google ships inline
    (AF_initDataCallback ds:0) on /trending?geo=<CC>&hours=<4|24>.

    The SSR table only renders the first 25 rows; the embedded pool
    is every trend in the window (113 for IR/24h when checked) with
    per-trend category ids, exact start/end timestamps, volume floor
    and growth — exactly what Google's own category / active-only /
    sort controls filter client-side. Row shape:
    [title, _, geo, [start_ts], [end_ts]|None, _, volume, _, growth,
     [breakdown terms], [category ids], news refs, normalized title].
    A missing end time means the trend is still Active. Returns []
    on any shape drift so callers fall back to the SSR table."""
    text = html_text or ""
    marker = text.find("key: 'ds:0'")
    if marker < 0:
        marker = text.find('key: "ds:0"')
    if marker < 0:
        return []
    start = text.find("data:", marker)
    if start < 0:
        return []
    start = text.find("[", start)
    if start < 0:
        return []
    try:
        data, _ = json.JSONDecoder().raw_decode(text[start:])
    except (ValueError, RecursionError):
        return []
    rows = data[1] if isinstance(data, list) and len(data) > 1 else None
    if not isinstance(rows, list):
        return []
    now_ts = int(now_ts if now_ts is not None else time.time())
    items = []
    for row in rows:
        if not isinstance(row, list) or len(row) < 11:
            continue
        title = _clean_str(row[0]).strip()
        if not title:
            continue
        def _ts(value):
            if isinstance(value, list) and value:
                value = value[0]
            ts = _safe_int(value, 0)
            return ts if 946684800 < ts < 4102444800 else None
        started_ts, ended_ts = _ts(row[3]), _ts(row[4])
        volume = max(0, _safe_int(row[6], 0))
        growth = row[8] if isinstance(row[8], (int, float)) else None
        breakdown = [t for t in (row[9] or [])
                     if isinstance(t, str) and t.strip()][:10] \
            if isinstance(row[9], list) else []
        category_ids = [c for c in (row[10] or [])
                        if isinstance(c, int) and c in TRENDS_CATEGORIES] \
            if isinstance(row[10], list) else []
        items.append({
            "title": title, "traffic": _format_traffic(volume),
            "traffic_num": volume,
            "growth_percent": int(growth) if growth is not None else None,
            "started_ago_minutes": (max(0, (now_ts - started_ts) // 60)
                                    if started_ts else None),
            "started_at": (datetime.fromtimestamp(started_ts, timezone.utc)
                           .isoformat() if started_ts else None),
            "ended_at": (datetime.fromtimestamp(ended_ts, timezone.utc)
                         .isoformat() if ended_ts else None),
            "active": ended_ts is None,
            "category_ids": category_ids, "breakdown": breakdown,
            "published": "", "picture": "", "picture_source": "", "news": []})
    for i, x in enumerate(items, 1):
        x["rank"] = i
        x["relevance_rank"] = i
    return items


def normalize_trends_params(hours=4, active_only=False, category=0,
                            sort="relevance"):
    """Clamp filter params to what Google actually offers; the
    response echoes the effective values so nothing is silent."""
    hours = _safe_int(hours, _TRENDS_WINDOW_HOURS)
    if hours not in TRENDS_WINDOWS:
        hours = _TRENDS_WINDOW_HOURS
    category = _safe_int(category, 0)
    if category not in TRENDS_CATEGORIES:
        category = 0
    sort = sort if sort in TRENDS_SORTS else "relevance"
    return hours, bool(active_only), category, sort


def apply_trends_filters(items, active_only=False, category=0,
                         sort="relevance"):
    """Google's Trending-now controls over one window pool:
    active-only toggle, category, sort by relevance (Google order) /
    search volume / growth / start time (newest first). Pure."""
    out = [dict(x) for x in items or []]
    if active_only:
        out = [x for x in out if x.get("active") is True]
    if category:
        out = [x for x in out
               if category in (x.get("category_ids") or [])]
    rank = lambda x: x.get("relevance_rank") or x.get("rank") or 0  # noqa: E731
    if sort == "volume":
        out.sort(key=lambda x: (-(x.get("traffic_num") or 0), rank(x)))
    elif sort == "growth":
        out.sort(key=lambda x: (x.get("growth_percent") is None,
                                -(x.get("growth_percent") or 0), rank(x)))
    elif sort == "start":
        out.sort(key=lambda x: (x.get("started_ago_minutes") is None,
                                x.get("started_ago_minutes") or 0, rank(x)))
    else:
        out.sort(key=rank)
    for i, x in enumerate(out, 1):
        x.setdefault("relevance_rank", x.get("rank") or i)
        x["rank"] = i
    return out


def _norm_trend_title(title):
    text = str(title or "")
    for fa, en in zip("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789"):
        text = text.replace(fa, en)
    text = text.replace("ي", "ی").replace("ك", "ک").replace("‌", " ")
    return re.sub(r"[^\w]+", " ", text, flags=re.UNICODE).strip().lower()

def merge_trends(realtime, rss_items):
    """Realtime rows keep their order/volume/age; RSS only fills the
    picture and related news for a title match (exact normalised, or
    one title containing the other when both are long enough that a
    containment match cannot be a coincidence)."""
    by_title = {}
    for item in rss_items or []:
        by_title.setdefault(_norm_trend_title(item["title"]), item)
    merged = []
    for item in realtime or []:
        key = _norm_trend_title(item["title"])
        match = by_title.get(key)
        if match is None and len(key) >= 6:
            for rss_key, rss_item in by_title.items():
                if len(rss_key) >= 6 and (rss_key in key or key in rss_key):
                    match = rss_item
                    break
        out = dict(item)
        if match:
            out["picture"] = match.get("picture", "")
            out["picture_source"] = match.get("picture_source", "")
            out["news"] = match.get("news", [])
            out["published"] = match.get("published", "")
        merged.append(out)
    return merged

# --- Trends picture proxy (SSRF-safe allowlist) ----------------------
# Only Google's encrypted thumbnail hosts, https, /images path, a
# tbn: query token, no credentials/port/fragment. Redirects are NOT
# followed (a redirect could leave the allowlist), the body is
# size-capped while streaming and the content type must be a raster
# image (never SVG/HTML, so the proxy cannot serve active content
# from the panel origin).
_TRENDS_IMAGE_HOST_RE = re.compile(r"^encrypted-tbn\d*\.gstatic\.com$")
_TRENDS_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
_TRENDS_IMAGE_MAX_BYTES = 2 * 1024 * 1024

def validate_trends_image_url(url):
    """Return the normalised URL if it is an allowlisted Trends
    picture, else None."""
    raw = str(url or "").strip()
    if not raw or len(raw) > 2048:
        return None
    try:
        parsed = urlparse(raw)
        port = parsed.port
    except ValueError:
        return None
    if (parsed.scheme != "https" or parsed.username or parsed.password
            or port not in (None, 443) or parsed.fragment
            or not _TRENDS_IMAGE_HOST_RE.match(parsed.hostname or "")
            or parsed.path != "/images"):
        return None
    query = parse_qs(parsed.query)
    token = (query.get("q") or [""])[0]
    if not re.fullmatch(r"tbn:[A-Za-z0-9_\-]{8,512}", token):
        return None
    return raw

def fetch_trends_image(url):
    """Fetch one allowlisted picture. Returns (bytes, content_type);
    raises ValueError for a disallowed URL / bad upstream answer."""
    safe = validate_trends_image_url(url)
    if safe is None:
        raise ValueError("disallowed_image_url")
    import httpx
    chunks, total = [], 0
    with httpx.Client(timeout=10, trust_env=False,
                      follow_redirects=False) as client:
        with client.stream("GET", safe, headers={
                "User-Agent": _TRENDS_UA,
                "Accept": "image/jpeg,image/png,image/webp,image/gif"}) as r:
            if r.status_code != 200:
                raise ValueError("image_upstream_status")
            content_type = (r.headers.get("content-type") or "") \
                .split(";")[0].strip().lower()
            if content_type not in _TRENDS_IMAGE_TYPES:
                raise ValueError("image_bad_content_type")
            declared = r.headers.get("content-length") or ""
            if declared.isdigit() and int(declared) > _TRENDS_IMAGE_MAX_BYTES:
                raise ValueError("image_too_large")
            for chunk in r.iter_bytes():
                total += len(chunk)
                if total > _TRENDS_IMAGE_MAX_BYTES:
                    raise ValueError("image_too_large")
                chunks.append(chunk)
    if not total:
        raise ValueError("image_empty")
    return b"".join(chunks), content_type

def _fetch_trends_pool(hours, now, geo=TRENDS_DEFAULT_GEO):
    """One window's raw pool from Google (embedded ds:0 first, SSR
    table next, RSS last) with RSS pictures/news merged in. Returns
    (pool_dict, ok). The RSS feed ignores the window, so it only
    ever fills picture/news — never the list itself when a realtime
    pool exists. Worldwide (geo="") has no Trending-now pool:
    Google's geo="" page defaults to the US pool, so nothing is
    fetched and (None, False) is returned rather than mislabeling
    one country's list as worldwide."""
    geo = _require_trends_geo(geo)
    if not geo:
        return None, False
    slug = trends_geo_slug(geo)
    import httpx
    bust = str(int(now))  # cache-bust: never serve a CDN-cached page
    headers = {"User-Agent": _TRENDS_UA, "Accept-Language": "en-US,en;q=0.9",
               "Cache-Control": "no-cache", "Pragma": "no-cache"}
    realtime, rss_items, embedded = [], [], False
    with httpx.Client(timeout=15, trust_env=False,
                      follow_redirects=True) as client:
        try:
            r = client.get("https://trends.google.com/trending",
                           params={"geo": geo, "hours": hours,
                                   "hl": "en", "_": bust}, headers=headers)
            r.raise_for_status()
            realtime = parse_trending_embedded(r.text, now_ts=now)
            embedded = bool(realtime)
            if not realtime:
                realtime = parse_trending_now_html(r.text)
        except Exception as exc:
            logger.warning("google trends realtime fetch failed: %s",
                           type(exc).__name__)
        if geo:
            try:
                r = client.get("https://trends.google.com/trending/rss",
                               params={"geo": geo, "_": bust},
                               headers=headers)
                r.raise_for_status()
                rss_items = parse_trends_rss(r.text)
            except Exception as exc:
                logger.warning("google trends rss fetch failed: %s",
                               type(exc).__name__)
    if realtime:
        items = merge_trends(realtime, rss_items)
        source = (f"google-trends-realtime-{hours}h-{slug}"
                  + ("+rss" if rss_items else ""))
        # Only the embedded pool carries Google category ids; the
        # SSR-table fallback does not, and the UI must say so instead
        # of pretending a category filter ran.
        category_supported = embedded
    elif rss_items:
        items = rss_items
        source = f"google-trends-rss-{slug}"
        category_supported = False
    else:
        return None, False
    return {"items": items, "source": source, "geo": geo,
            "category_supported": category_supported,
            "fetched_at": datetime.now(timezone.utc).isoformat()}, True


def google_trends_iran(force=False, hours=4, active_only=False,
                       category=0, sort="relevance",
                       geo=TRENDS_DEFAULT_GEO):
    """Trending now for one country (default Iran) like Google's
    page: separate past-4h / past-24h pools, active-only toggle,
    category selector and relevance/volume/growth/start-time
    sorting. Derived responses are cached per exact params incl.
    geo (60s); the raw pool is cached per (geo, window) so filter
    switches inside the TTL don't refetch Google. Invalid geo
    raises ValueError ("invalid_trends_geo") — never a silent
    wrong-country fetch. geo="" (worldwide) is NOT fetched:
    Google Trending-now has no worldwide list and its geo="" page
    defaults to the US pool, so this returns items=[] with
    error="worldwide_trending_unsupported" (Explore geo="" stays
    worldwide and supported). The historic function name is kept
    for existing callers."""
    geo = _require_trends_geo(geo)
    hours, active_only, category, sort = normalize_trends_params(
        hours, active_only, category, sort)
    if not geo:
        return {"geo": "", "items": [], "total": 0, "pool_total": 0,
                "fetched_at": None, "cached": False,
                "window_hours": hours, "active_only": active_only,
                "category": category, "sort": sort,
                "category_supported": False, "category_counts": {},
                "source": "google-trends-trending-now-worldwide-"
                          "unsupported",
                "error": "worldwide_trending_unsupported"}
    key = (geo, hours, active_only, category, sort)
    now = time.time()
    if not force:
        hit = _TRENDS_CACHE.get(key)
        if hit and now - hit[0] < _TRENDS_TTL:
            return {**hit[1], "cached": True}
    pool_key = (geo, hours)
    pool_hit = _TRENDS_POOL_CACHE.get(pool_key)
    pool_cached = bool(pool_hit and now - pool_hit[0] < _TRENDS_TTL)
    if force or not pool_cached:
        pool, ok = _fetch_trends_pool(hours, now, geo)
        if ok:
            _TRENDS_POOL_CACHE[pool_key] = (now, pool)
            pool_cached = False
        elif pool_hit:
            pool, pool_cached = pool_hit[1], True  # stale pool beats empty
        else:
            return {"geo": geo, "items": [], "total": 0, "pool_total": 0,
                    "fetched_at": None, "cached": False,
                    "window_hours": hours, "active_only": active_only,
                    "category": category, "sort": sort,
                    "category_supported": False, "category_counts": {},
                    "source": (f"google-trends-realtime-{hours}h-"
                               f"{trends_geo_slug(geo)}"),
                    "error": "fetch_failed"}
    else:
        pool = pool_hit[1]
    items = apply_trends_filters(pool["items"], active_only, category, sort)
    counts = {}
    for x in pool["items"]:
        if active_only and x.get("active") is not True:
            continue
        for cid in x.get("category_ids") or []:
            counts[str(cid)] = counts.get(str(cid), 0) + 1
    data = {"geo": geo, "items": items, "total": len(items),
            "pool_total": len(pool["items"]),
            "fetched_at": pool["fetched_at"], "window_hours": hours,
            "active_only": active_only, "category": category, "sort": sort,
            "category_supported": pool["category_supported"],
            "category_counts": counts, "source": pool["source"],
            "error": None}
    _TRENDS_CACHE[key] = (now, data)
    return {**data, "cached": pool_cached}


_TRENDS_EXPLORE_CACHE = {}
# Explore range keys -> Google's comparisonItem time strings, exactly
# the presets Google's Explore page offers (past hour ... 2004-now).
TRENDS_EXPLORE_RANGES = {
    "1h": "now 1-H", "4h": "now 4-H", "1d": "now 1-d", "7d": "now 7-d",
    "30d": "today 1-m", "90d": "today 3-m", "12m": "today 12-m",
    "5y": "today 5-y", "all": "all",
}
_TRENDS_RANGES = TRENDS_EXPLORE_RANGES  # historic alias
# Google property strings exactly as Explore sends them; "" is Web
# search, "froogle" is Google Shopping.
TRENDS_EXPLORE_PROPERTIES = ("", "images", "news", "youtube", "froogle")
TRENDS_EXPLORE_MAX_KEYWORDS = 5
TRENDS_EXPLORE_MAX_CATEGORY = 10000
# Curated top-level Explore categories the frontend offers (id ->
# Google's English name). The backend accepts any nonnegative id in
# range (sub-categories included); this map is the shared contract
# for labels, not an allowlist.
TRENDS_EXPLORE_CATEGORIES = {
    0: "All categories", 3: "Arts & Entertainment",
    47: "Autos & Vehicles", 44: "Beauty & Fitness",
    22: "Books & Literature", 12: "Business & Industrial",
    5: "Computers & Electronics", 7: "Finance", 71: "Food & Drink",
    8: "Games", 45: "Health", 65: "Hobbies & Leisure",
    11: "Home & Garden", 13: "Internet & Telecom",
    958: "Jobs & Education", 19: "Law & Government", 16: "News",
    274: "Online Communities", 14: "People & Society",
    66: "Pets & Animals", 29: "Real Estate", 533: "Reference",
    174: "Science", 18: "Shopping", 20: "Sports", 67: "Travel",
}


def parse_trends_keywords(keyword=None, keywords=None):
    """Compare terms for Explore: up to 5, trimmed, deduped
    (case-insensitive, first spelling wins).

    `keywords` is the compare input — a "|"-separated string (the
    pipe lets a term itself contain commas) or a list/tuple of
    strings. The legacy single `keyword` is used only when
    `keywords` yields nothing, and is never split. Each term is
    capped at 100 chars (the historic legacy cap). More than 5
    distinct terms raises ValueError("invalid_trends_keywords")
    instead of silently dropping terms Google would not compare."""
    raw = []
    if isinstance(keywords, (list, tuple)):
        for entry in keywords:
            raw.extend(str(entry or "").split("|"))
    elif keywords is not None:
        raw = str(keywords).split("|")
    terms, seen = [], set()
    for entry in raw:
        term = re.sub(r"\s+", " ", _clean_str(entry)).strip()[:100].strip()
        if term and term.casefold() not in seen:
            seen.add(term.casefold())
            terms.append(term)
    if not terms:
        legacy = re.sub(r"\s+", " ", _clean_str(keyword)).strip()[:100].strip()
        if legacy:
            terms = [legacy]
    if len(terms) > TRENDS_EXPLORE_MAX_KEYWORDS:
        raise ValueError("invalid_trends_keywords")
    return terms


def normalize_explore_category(category=0):
    """Google Explore category id or None when invalid: a
    nonnegative int (numeric string accepted) within a sane bound.
    Bools/floats/junk are invalid, never coerced to 0 silently."""
    if isinstance(category, bool):
        return None
    if isinstance(category, str):
        text = category.strip()
        if not text.isdigit():
            return None
        category = int(text)
    if not isinstance(category, int):
        return None
    return category if 0 <= category <= TRENDS_EXPLORE_MAX_CATEGORY else None


def normalize_trends_property(property=""):
    """Google property string or None when invalid. None means Web
    (""); case/padding is normalized, "web" is NOT a Google
    property string and is rejected like any other unknown value."""
    if property is None:
        return ""
    if not isinstance(property, str):
        return None
    value = property.strip().lower()
    return value if value in TRENDS_EXPLORE_PROPERTIES else None


def _explore_values(raw, count):
    """One widget row's value array aligned to `count` terms:
    numbers kept as-is, junk/missing padded with 0."""
    values = raw if isinstance(raw, list) else [raw]
    out = []
    for i in range(count):
        value = values[i] if i < len(values) else 0
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            value = _safe_int(value, 0)
        out.append(value)
    return out


def _parse_explore_timeline(default, keywords):
    """multiline widgetdata -> (timeline, series, averages).

    timeline points carry `values` aligned to keywords plus the
    legacy scalar `value` (first term); series is per keyword with
    aligned `values`, chart `points` and the `average` Google
    reports (computed from the points when Google omits it)."""
    count = len(keywords)
    timeline = []
    for x in (default or {}).get("timelineData") or []:
        if not isinstance(x, dict):
            continue
        values = _explore_values(x.get("value"), count)
        formatted = x.get("formattedValue")
        timeline.append({
            "time": _safe_int(x.get("time"), 0),
            "label": _clean_str(x.get("formattedAxisTime")),
            "full": _clean_str(x.get("formattedTime")),
            "value": values[0] if values else 0,
            "values": values,
            "formatted_values": [
                _clean_str(formatted[i]) if isinstance(formatted, list)
                and i < len(formatted) else ""
                for i in range(count)],
        })
    raw_averages = (default or {}).get("averages")
    averages = []
    for i, keyword in enumerate(keywords):
        average = None
        if isinstance(raw_averages, list) and i < len(raw_averages) \
                and isinstance(raw_averages[i], (int, float)) \
                and not isinstance(raw_averages[i], bool):
            average = raw_averages[i]
        elif timeline:
            average = round(
                sum(p["values"][i] for p in timeline) / len(timeline), 1)
        else:
            average = 0
        averages.append({"keyword": keyword, "average": average})
    series = [{
        "keyword": keyword,
        "average": averages[i]["average"],
        "values": [p["values"][i] for p in timeline],
        "points": [{"time": p["time"], "label": p["label"],
                    "full": p["full"], "value": p["values"][i]}
                   for p in timeline],
    } for i, keyword in enumerate(keywords)]
    return timeline, series, averages


def _parse_explore_regions(default, keywords, limit=15):
    """comparedgeo widgetdata -> region rows with `values` aligned
    to keywords plus legacy scalar `value` (first term). A row is
    kept when any term has data there; ordering is by the leading
    term's value (Google's map shading), which for one term is the
    historic value-descending order."""
    count = len(keywords)
    regions = []
    for x in (default or {}).get("geoMapData") or []:
        if not isinstance(x, dict):
            continue
        values = _explore_values(x.get("value"), count)
        has_raw = x.get("hasData")
        if isinstance(has_raw, list):
            has_data = [bool(has_raw[i]) if i < len(has_raw) else False
                        for i in range(count)]
        else:
            has_data = [bool(v) for v in values]
        if not any(has_data):
            continue
        formatted = x.get("formattedValue")
        max_index = x.get("maxValueIndex")
        if not isinstance(max_index, int) or isinstance(max_index, bool) \
                or not 0 <= max_index < count:
            max_index = max(range(count), key=lambda i: values[i]) \
                if count else 0
        regions.append({
            "name": _clean_str(x.get("geoName")),
            "code": _clean_str(x.get("geoCode")),
            "value": values[0] if values else 0,
            "values": values,
            "has_data": has_data,
            "max_value_index": max_index,
            "formatted_values": [
                _clean_str(formatted[i]) if isinstance(formatted, list)
                and i < len(formatted) else ""
                for i in range(count)],
        })
    regions.sort(key=lambda r: (-(max(r["values"]) if r["values"] else 0),
                                -r["value"], r["name"]))
    return regions[:limit]


def _related_rows(ranked_list, index, limit=15):
    """One rankedList (0=top, 1=rising) of a relatedsearches widget."""
    if not isinstance(ranked_list, list) or index >= len(ranked_list):
        return []
    rows = []
    for k in (ranked_list[index] or {}).get("rankedKeyword") or []:
        if not isinstance(k, dict):
            continue
        topic = k.get("topic") if isinstance(k.get("topic"), dict) else {}
        row = {"query": _clean_str(k.get("query"))
               or _clean_str(topic.get("title")),
               "value": k.get("value", 0)
               if isinstance(k.get("value", 0), (int, float))
               and not isinstance(k.get("value", 0), bool) else 0,
               "formatted": _clean_str(k.get("formattedValue"))}
        if topic.get("mid"):
            row["topic_id"] = _clean_str(topic.get("mid"))
        if topic.get("type"):
            row["topic_type"] = _clean_str(topic.get("type"))
        if row["query"]:
            rows.append(row)
    return rows[:limit]


def _widget_keyword(widget, keywords, fallback_index):
    """Which compare term a RELATED_* widget belongs to. Google
    ships one such widget per term; the term is named in
    request.restriction.complexKeywordsRestriction[0].keyword.
    Fallback is widget order, used only when Google omits the name
    or names a term outside the comparison."""
    request = widget.get("request") if isinstance(widget, dict) else None
    restriction = request.get("restriction") \
        if isinstance(request, dict) else None
    complex_kw = restriction.get("complexKeywordsRestriction") \
        if isinstance(restriction, dict) else None
    if isinstance(complex_kw, list) and complex_kw \
            and isinstance(complex_kw[0], dict):
        named = _clean_str(complex_kw[0].get("keyword")).strip()
        for keyword in keywords:
            if keyword.casefold() == named.casefold():
                return keyword
    if 0 <= fallback_index < len(keywords):
        return keywords[fallback_index]
    return keywords[0] if keywords else ""


def _empty_explore(keywords, geo, range_key, category, property, error):
    return {"keyword": keywords[0] if keywords else "",
            "keywords": list(keywords), "geo": geo, "range": range_key,
            "category": category, "property": property,
            "timeline": [],
            "series": [{"keyword": term, "average": 0, "values": [],
                        "points": []} for term in keywords],
            "averages": [{"keyword": term, "average": 0}
                         for term in keywords],
            "regions": [], "related": [], "rising": [], "topics": [],
            "related_by_keyword": [{"keyword": term, "items": []}
                                   for term in keywords],
            "rising_by_keyword": [{"keyword": term, "items": []}
                                  for term in keywords],
            "topics_by_keyword": [{"keyword": term, "items": []}
                                  for term in keywords],
            "error": error}


def _trends_json(opener, headers, path, params):
    import urllib.parse, urllib.request
    url = "https://trends.google.com" + path + "?" + urllib.parse.urlencode(params)
    with opener.open(urllib.request.Request(url, headers=headers), timeout=20) as r:
        text = r.read().decode("utf-8", "replace")
    return json.loads(text[text.index("{"):])


def google_trends_explore(keyword=None, range_key="1d", lang="fa",
                          geo=TRENDS_DEFAULT_GEO, keywords=None,
                          category=0, property=""):
    """Explore compare for up to 5 terms via the same widget data
    the Trends Explore page draws: interest over time (multiline),
    interest by region (comparedgeo) and related queries/topics
    (one relatedsearches widget per term).

    Backward compatible: legacy `keyword` still works and the
    response keeps keyword/timeline[].value/regions[].value/
    related/rising/topics for the first term, plus keywords, geo,
    category, property, series, averages and *_by_keyword lists.
    geo="" is worldwide; category is a Google Explore category id
    (0 = all); property is Google's property string ("" = Web).
    Invalid geo/range/category/property/keyword-count raises
    ValueError with the router's stable code. Cached 30 min per
    exact params; Google may rate-limit (429) — fail soft."""
    geo = _require_trends_geo(geo)
    if range_key not in TRENDS_EXPLORE_RANGES:
        raise ValueError("invalid_trends_range")
    category = normalize_explore_category(category)
    if category is None:
        raise ValueError("invalid_trends_explore_category")
    property = normalize_trends_property(property)
    if property is None:
        raise ValueError("invalid_trends_property")
    terms = parse_trends_keywords(keyword, keywords)
    lang = "en" if lang == "en" else "fa"
    if not terms:
        return _empty_explore(terms, geo, range_key, category, property,
                              "empty_keyword")
    key = (tuple(terms), geo, range_key, lang, category, property)
    now = time.time()
    hit = _TRENDS_EXPLORE_CACHE.get(key)
    if hit and now - hit[0] < 1800:
        return {**hit[1], "cached": True}
    import http.cookiejar, urllib.parse, urllib.request
    headers = {"User-Agent": _TRENDS_UA, "Accept-Language": lang}
    try:
        opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        warmup = "https://trends.google.com/trending"
        if geo:
            warmup += "?" + urllib.parse.urlencode({"geo": geo})
        opener.open(urllib.request.Request(warmup, headers=headers),
                    timeout=20).read()
        req = {"comparisonItem": [
                   {"keyword": term, "geo": geo,
                    "time": TRENDS_EXPLORE_RANGES[range_key]}
                   for term in terms],
               "category": category, "property": property}
        explore = _trends_json(opener, headers, "/trends/api/explore",
            {"hl": lang, "tz": "-210",
             "req": json.dumps(req, ensure_ascii=False)})
        endpoints = {"TIMESERIES": "multiline", "GEO_MAP": "comparedgeo",
                     "RELATED_QUERIES": "relatedsearches",
                     "RELATED_TOPICS": "relatedsearches"}
        timeline, series, averages, regions = [], [], [], []
        related_map = {term: [] for term in terms}
        rising_map = {term: [] for term in terms}
        topics_map = {term: [] for term in terms}
        seen_related = {term: False for term in terms}
        seen_topics = {term: False for term in terms}
        related_index = topics_index = 0
        for w in explore.get("widgets", []) \
                if isinstance(explore, dict) else []:
            if not isinstance(w, dict):
                continue
            ep = endpoints.get(w.get("id"))
            if not ep or "request" not in w or "token" not in w:
                continue
            try:
                d = _trends_json(
                    opener, headers, f"/trends/api/widgetdata/{ep}",
                    {"hl": lang, "tz": "-210",
                     "req": json.dumps(w["request"], ensure_ascii=False),
                     "token": w["token"]}).get("default", {})
            except Exception:
                continue
            if not isinstance(d, dict):
                d = {}
            if w["id"] == "TIMESERIES":
                timeline, series, averages = _parse_explore_timeline(
                    d, terms)
            elif w["id"] == "GEO_MAP":
                regions = _parse_explore_regions(d, terms)
            elif w["id"] == "RELATED_QUERIES":
                term = _widget_keyword(w, terms, related_index)
                related_index += 1
                if term and not seen_related.get(term):
                    seen_related[term] = True
                    related_map[term] = _related_rows(
                        d.get("rankedList"), 0)
                    rising_map[term] = _related_rows(
                        d.get("rankedList"), 1)
            else:  # RELATED_TOPICS
                term = _widget_keyword(w, terms, topics_index)
                topics_index += 1
                if term and not seen_topics.get(term):
                    seen_topics[term] = True
                    topics_map[term] = _related_rows(
                        d.get("rankedList"), 0)
        if not series:
            series = [{"keyword": term, "average": 0, "values": [],
                       "points": []} for term in terms]
            averages = [{"keyword": term, "average": 0} for term in terms]
        first = terms[0]
        data = {"keyword": first, "keywords": terms, "geo": geo,
                "range": range_key, "category": category,
                "property": property,
                "timeline": timeline, "series": series,
                "averages": averages, "regions": regions,
                "related": related_map.get(first, []),
                "rising": rising_map.get(first, []),
                "topics": topics_map.get(first, []),
                "related_by_keyword": [
                    {"keyword": term, "items": related_map.get(term, [])}
                    for term in terms],
                "rising_by_keyword": [
                    {"keyword": term, "items": rising_map.get(term, [])}
                    for term in terms],
                "topics_by_keyword": [
                    {"keyword": term, "items": topics_map.get(term, [])}
                    for term in terms],
                "error": None,
                "fetched_at": datetime.now(timezone.utc).isoformat()}
        _TRENDS_EXPLORE_CACHE[key] = (now, data)
        return {**data, "cached": False}
    except Exception as exc:
        logger.warning("google trends explore failed: %s",
                       type(exc).__name__)
        if hit:
            return {**hit[1], "cached": True, "stale": True,
                    "error": "fetch_failed_stale_cache"}
        return _empty_explore(terms, geo, range_key, category, property,
                              "fetch_failed")
