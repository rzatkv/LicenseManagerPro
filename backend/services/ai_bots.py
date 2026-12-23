"""Anti-AI-scraping (Reza, 2026-12-16): «بات های هوش مصنوعی هم
نتونن از طراحی و مطالب سایت کپی برداری کنن».

Honest scope: public pages cannot be made 100% copy-proof — anyone
who can read a page can copy it by hand, and a scraper can spoof a
browser user-agent. What this layer DOES do, in depth:

1. robots.txt: every known AI training / AI-search crawler is
   Disallow: / while Googlebot/Bingbot stay explicitly allowed, so
   normal SEO is untouched.
2. Machine-readable rights reservation: <meta name="robots"
   content="noai, noimageai"> in the HTML shell, X-Robots-Tag +
   TDM-Reservation headers, and /.well-known/tdmrep.json (W3C TDM
   Reservation Protocol) reserving text-and-data-mining rights.
3. Enforcement: with the «مسدودسازی ربات‌های هوش مصنوعی» toggle ON
   (default), known AI crawler UAs get 403 at nginx (static HTML —
   see services/waf.py) AND at the app (API/robots/sitemap paths —
   see main.py middleware), and every blocked hit is logged into
   the crawler report (analytics_events, source="ai-block").
   /robots.txt and the TDM file stay readable by AI bots on
   purpose: a bot that cannot read the rules cannot obey them.
4. Suspicious generic scrapers (bot/crawler/spider/scraper/headless
   UAs that are not a known search engine) are rate-limited at
   nginx (30/min/IP) and at the app for public API reads.
5. Honeypot: a hidden, robots-disallowed link in the footer. Only
   a crawler that ignores robots.txt follows it; the hit is logged
   and the IP is refused by the app for 24h (in-memory; a restart
   clears it). Known search engines are exempt from the ban.
"""
import re
import threading
import time

from sqlalchemy.orm import Session

from services.settings import get_setting_default

SETTING_KEY = "ai_bot_block_enabled"

# Known AI training / AI-search / AI-assistant crawlers. Names are
# the robots.txt user-agent tokens the operators publish; matching
# is a case-insensitive UA substring, longest token first so e.g.
# Applebot-Extended (AI) wins over Applebot (search, allowed).
AI_CRAWLERS: tuple[str, ...] = (
    "GPTBot",
    "ChatGPT-User",
    "OAI-SearchBot",
    "ClaudeBot",
    "Claude-Web",
    "anthropic-ai",
    "CCBot",
    "Google-Extended",
    "PerplexityBot",
    "Perplexity-User",
    "Bytespider",
    "Amazonbot",
    "Applebot-Extended",
    "Meta-ExternalAgent",
    "FacebookBot",
    "cohere-ai",
    "Diffbot",
    "ImagesiftBot",
    "Omgilibot",
    "Timpibot",
    "YouBot",
    "AI2Bot",
)

# Search engines that must keep working for SEO. Never blocked,
# never honeypot-banned, exempt from the scraper rate limit.
SEO_CRAWLERS: tuple[str, ...] = ("Googlebot", "Bingbot")

# Known search engines: never shown the suspicious-IP captcha.
# Applebot-Extended (AI) is deliberately absent — plain Applebot
# only, checked after the AI list in is_known_search_engine.
KNOWN_SEARCH_ENGINES: tuple[str, ...] = (
    "Googlebot", "Bingbot", "DuckDuckBot", "Applebot",
)

# Google fetchers that must reach the public home/legal pages for
# OAuth branding verification (Reza: Google called both pages
# "unresponsive" while they returned 200 externally — a country
# rule, rate limit or captcha on Google's fetcher IP/UA is the
# likely cause). Google-Extended (AI training) is NOT here.
# Googlebot is in this list ONLY with its genuine published
# signature (below): a bare "Googlebot" UA is the fake-spider
# spoof the WAF blocks (services/waf_patterns.py), so the
# verification exemption must never match it by substring. The
# robots.txt Googlebot group stays a plain token — robots
# matching is by product token, and the genuine crawler is the
# one that obeys it.
GOOGLE_FETCHERS: tuple[str, ...] = (
    "Googlebot", "Google-Site-Verification", "Google-InspectionTool",
    "AdsBot-Google", "Mediapartners-Google",
)

# Genuine Googlebot signature, valid in Python re and nginx PCRE
# (\x3b spells ';', which cannot appear raw in a quoted nginx map
# key). Mirrors the genuine side of FAKE_SPIDER_PATTERN.
GOOGLEBOT_GENUINE_PATTERN = (
    r"googlebot[\w-]*\/2\.1\x3b \+https?://www\.google\.com/bot\.html"
)
_GOOGLEBOT_GENUINE_RE = re.compile(GOOGLEBOT_GENUINE_PATTERN, re.IGNORECASE)

# Public pages Google verification fetches. The nginx exemption is
# scoped to exactly these GET paths, so a spoofed UA gains nothing
# beyond reading pages that are already public.
GOOGLE_VERIFICATION_PATHS: tuple[str, ...] = (
    "/", "/privacy-policy", "/privacy-policy/",
    "/terms-of-service", "/terms-of-service/",
)

# Paths an AI bot may still read: the rules themselves.
ALLOWED_PATHS = ("/robots.txt", "/.well-known/tdmrep.json")

# Hidden trap link (footer, aria-hidden, robots-disallowed).
HONEYPOT_PATH = "/archive/private-content-index"

# Admin panel must never appear in search results, in ANY form
# (Reza, 2026-12-23: «/admin به هر شکلی»). robots.txt matching is
# case-SENSITIVE, so the common case variants are listed
# explicitly; prefix matching covers /admin, /admin/, every
# subpath and the RSC flight file /admin.txt. Mixed-case forms
# beyond these (/AdMiN, ...) cannot be enumerated here - the
# nginx X-Robots-Tag rule (case-insensitive, install.sh) and the
# noindex meta in the admin HTML cover those.
ADMIN_ROBOTS_PREFIXES = ("/admin", "/ADMIN", "/Admin")

# Pre-/admin-move panel URLs (2026-12-15): thin legacy routes that
# redirect into /admin/*, plus the legacy auth paths. Still panel
# addresses, so crawlers are told to stay out. Listed with a $
# anchor + trailing-slash form in robots.txt so a future public
# page that merely shares a prefix (/about-us) is not blocked.
# Keep in sync with the legacy route dirs in frontend/src/app/
# and the nginx regex in installation/install.sh.
LEGACY_ADMIN_PATHS = (
    "/about", "/analytics", "/api-keys", "/audit-logs",
    "/auth", "/blacklist", "/calendar-events", "/cron",
    "/dashboard", "/database", "/docs", "/downloads",
    "/firewall", "/ftp", "/ippanel", "/jibit", "/languages",
    "/licenses", "/monitor", "/network", "/notifications",
    "/product-groups", "/products", "/profile",
    "/reset-password", "/roles", "/settings", "/ssl",
    "/terminal", "/users", "/waf",
)
HONEYPOT_BAN_SECONDS = 24 * 3600

# Generic scraper UA fragments for the rate limit. Known SEO/AI
# bots are classified before this is consulted.
SUSPICIOUS_UA_FRAGMENTS = (
    "bot", "crawler", "spider", "scraper", "scraping", "headless",
    "python-requests", "python-urllib", "curl/", "wget/", "libwww",
    "httpclient", "okhttp", "go-http-client", "java/", "aiohttp",
    "httpx", "node-fetch", "axios/", "phantomjs", "selenium",
    "puppeteer", "playwright",
)

_AI_SORTED = sorted(AI_CRAWLERS, key=len, reverse=True)

_honeypot_bans: dict[str, float] = {}
_ban_lock = threading.Lock()


def detect_ai_bot(user_agent: str | None) -> str | None:
    """AI crawler name for a UA, or None."""
    ua = (user_agent or "").lower()
    if not ua:
        return None
    for name in _AI_SORTED:
        if name.lower() in ua:
            return name
    return None


def is_seo_crawler(user_agent: str | None) -> bool:
    ua = (user_agent or "").lower()
    return any(name.lower() in ua for name in SEO_CRAWLERS)


def is_known_search_engine(user_agent: str | None) -> bool:
    if detect_ai_bot(user_agent):
        return False
    ua = (user_agent or "").lower()
    return any(name.lower() in ua for name in KNOWN_SEARCH_ENGINES)


def is_google_fetcher(user_agent: str | None) -> bool:
    if detect_ai_bot(user_agent):
        return False
    ua = user_agent or ""
    if _GOOGLEBOT_GENUINE_RE.search(ua):
        return True
    lowered = ua.lower()
    return any(name.lower() in lowered for name in GOOGLE_FETCHERS
               if name != "Googlebot")


def google_fetcher_ua_regex() -> str:
    """Case-insensitive nginx regex for the verification fetchers:
    genuine-signature Googlebot plus the other fetcher tokens.
    A bare "Googlebot" deliberately does not match."""
    others = "|".join(re.escape(name) for name in GOOGLE_FETCHERS
                      if name != "Googlebot")
    return f"(?:{GOOGLEBOT_GENUINE_PATTERN}|{others})"


def is_google_verification_request(user_agent: str | None,
                                   uri: str | None) -> bool:
    path = (uri or "").split("?", 1)[0]
    return is_google_fetcher(user_agent) and path in GOOGLE_VERIFICATION_PATHS


def is_suspicious_scraper(user_agent: str | None) -> bool:
    """Generic automated UA that is neither a known AI bot (blocked
    outright) nor a known search engine (allowed for SEO)."""
    ua = (user_agent or "").lower()
    if not ua:
        return True  # no UA at all on a public read = automation
    if detect_ai_bot(ua) or is_seo_crawler(ua) or is_google_fetcher(ua):
        return False
    return any(fragment in ua for fragment in SUSPICIOUS_UA_FRAGMENTS)


def block_enabled(db: Session) -> bool:
    """Toggle «مسدودسازی ربات‌های هوش مصنوعی» — default ON."""
    return get_setting_default(db, SETTING_KEY, "on") != "off"


def robots_txt(base_url: str, enabled: bool) -> str:
    """robots.txt body. AI crawlers disallowed when the toggle is
    on; Googlebot/Bingbot explicitly allowed either way."""
    lines = [
        "# LicenseManagerPro — content and design are copyrighted.",
        "# Text and data mining / AI training use is reserved",
        "# (see /.well-known/tdmrep.json).",
        "",
    ]
    # Admin/auth exclusion (Reza, 2026-12-23): the panel in any
    # form stays out of search. /api/ stays disallowed as before:
    # API responses (incl. the public license check) are not
    # search content, and a robots rule never blocks the actual
    # API clients - it only tells crawlers not to index them.
    # Public pages (/, /magazine, legal) stay crawlable.
    admin_rules = [f"Disallow: {prefix}"
                   for prefix in ADMIN_ROBOTS_PREFIXES]
    for path in LEGACY_ADMIN_PATHS:
        admin_rules += [f"Disallow: {path}$", f"Disallow: {path}/"]
    admin_rules += ["Disallow: /api/", f"Disallow: {HONEYPOT_PATH}"]
    if enabled:
        for name in AI_CRAWLERS:
            lines += [f"User-agent: {name}", "Disallow: /", ""]
    for name in SEO_CRAWLERS:
        lines += [
            f"User-agent: {name}",
            "Allow: /",
            *admin_rules,
            "",
        ]
    lines += [
        "User-agent: *",
        "Allow: /",
        "Allow: /magazine",
        *admin_rules,
        "",
        f"Sitemap: {base_url}/sitemap.xml",
        "",
    ]
    return "\n".join(lines)


def tdmrep_json(base_url: str) -> list[dict]:
    """W3C TDM Reservation Protocol file: TDM rights reserved for
    the whole site, no licence policy offered."""
    return [{
        "location": "/",
        "tdm-reservation": 1,
    }]


# Rights-reservation response headers (app + nginx mirror).
RESERVATION_HEADERS = {
    "X-Robots-Tag": "noai, noimageai",
    "TDM-Reservation": "1",
    "Link": '</.well-known/tdmrep.json>; rel="tdmrep"',
}


def nginx_ua_regex() -> str:
    """Case-insensitive nginx regex matching every AI crawler UA."""
    return "(?i)(" + "|".join(re.escape(n) for n in _AI_SORTED) + ")"


def nginx_suspicious_regex() -> str:
    return "(?i)(" + "|".join(
        re.escape(f) for f in SUSPICIOUS_UA_FRAGMENTS) + ")"


# --- Honeypot bans (in-memory, app layer) ---------------------------

def honeypot_ban(ip: str) -> None:
    if ip:
        with _ban_lock:
            _honeypot_bans[ip] = time.time() + HONEYPOT_BAN_SECONDS


def honeypot_banned(ip: str) -> bool:
    if not ip:
        return False
    with _ban_lock:
        until = _honeypot_bans.get(ip)
        if until is None:
            return False
        if time.time() >= until:
            del _honeypot_bans[ip]
            return False
        return True


def reset_honeypot_bans() -> None:
    with _ban_lock:
        _honeypot_bans.clear()
