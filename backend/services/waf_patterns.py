"""Curated WAF threat patterns (aaPanel-style WAF round).

Every pattern string here is used in TWO engines and must be valid in
both:

* nginx ``map`` regexes (PCRE, always emitted quoted and
  case-insensitive via ``~*``), and
* Python ``re`` (the simulate endpoint + the test suite), compiled
  with ``re.IGNORECASE``.

So the dialect is the common subset: non-capturing groups, lookahead,
``\\d \\s \\w \\b``, ``\\xNN`` escapes — and NO inline ``(?i)`` (the
caller supplies case-insensitivity), no ``"`` / ``;`` / ``{`` / ``}``
literals that would need nginx quoting gymnastics (``\\x22`` / ``\\x3b``
spell them instead), and no ``$`` followed by a letter (nginx would
read it as a variable inside the quoted map key).

Patterns match against ``$request_uri`` — the RAW, still
percent-encoded path + query string. Attack spellings therefore list
the encoded forms too (``%27`` for a quote, ``%3c`` for ``<``,
``%20``/``+`` for a space). Request BODIES are not inspected (stock
nginx without Lua cannot); that is an honest, documented limit — the
panel's own API still validates every body server-side.

Conservative by design: normal panel traffic must pass. Login/OTP
POSTs (bodies are not in the URI), ``/api/*`` with numeric/UUID ids,
Next.js static assets (``/_next/static/...``), percent-encoded
Persian search text, and the certbot ACME challenge path
(``/.well-known/acme-challenge/...``) match NOTHING here; the test
suite proves it. A query value that literally contains an attack
string (e.g. searching for ``union select``) WILL be blocked — that
is the accepted aaPanel-style trade-off, and the URL whitelist exists
for exactly that case.
"""
import re

# A space as it appears in a raw request URI: literal (rare), %20, +,
# or a SQL comment used as whitespace.
_SP = r"(?:\s|%20|\+|/\*.*?\*/)"
# A quote, raw or percent-encoded (single or double).
_Q = r"(?:\x27|%27|\x22|%22)"
# An angle bracket, raw or percent-encoded.
_LT = r"(?:<|%3c)"
# A "word boundary" that also fires after an ENCODED separator: in a
# raw URI "%20SLEEP" has no \\b between 0 and S, so plain \\b would
# miss encoded attacks. Consuming the separator is fine for search.
_B = r"(?:^|%20|%2f|%3d|%28|%3a|[^a-z0-9_])"

THREAT_PATTERNS: dict[str, list[str]] = {
    "sqli": [
        # UNION [ALL] SELECT
        r"union" + _SP + r"+(?:all" + _SP + r"+)?select\b",
        # SELECT ... FROM (bounded, so a long search string that merely
        # mentions both words far apart does not match)
        r"select" + _SP + r"+[\w\*,\.%+]{1,80}?" + _SP + r"+from" + _SP + r"+\w",
        # ' OR 1=1 / " AND 'a'='a style tautologies
        _Q + r"(?:\s|%20|\+)*(?:or|and)" + _SP + r"+(?:" + _Q + r"|\d)",
        _B + r"(?:or|and)" + _SP + r"+\d+" + _SP + r"*=" + _SP + r"*\d+",
        _B + r"(?:or|and)" + _SP + r"+" + _Q + r"[^" + r"\x27\x22]{1,20}" + _Q
        + r"\s*=",
        # ' = ' (quote-equals-quote)
        _Q + r"(?:\s|%20|\+)*=(?:\s|%20|\+)*" + _Q,
        # quote followed by a SQL comment terminator
        _Q + r"(?:\s|%20|\+)*(?:--|%2d%2d|#|%23)",
        # stacked query: ; DROP/DELETE/INSERT/UPDATE/SELECT ...
        r"(?:\x3b|%3b)\s*(?:drop|delete|insert|update|select|alter|truncate)"
        + _SP,
        # time-based / error-based probes
        _B + r"(?:sleep|benchmark|pg_sleep|extractvalue|updatexml|load_file)"
        r"\s*(?:\(|%28)",
        _B + r"waitfor" + _SP + r"+delay\b",
        # schema / file exfiltration keywords
        r"information_schema",
        r"mysql\.user\b",
        _B + r"into" + _SP + r"+(?:out|dump)file\b",
        _B + r"load" + _SP + r"+data" + _SP + r"+infile\b",
        # comment-obfuscated keywords: /*!50000union*/ etc.
        r"/\*!\d*(?:union|select|insert|update|delete)\b",
    ],
    "xss": [
        _LT + r"\s*script\b",
        _LT + r"\s*(?:svg|math|iframe|object|embed|form|body|details|video"
        r"|audio|input|button|select|textarea|a|img)\b[^>]{0,120}?"
        r"\bon\w+" + _SP + r"*=",
        _B + r"on(?:error|load|click|mouseover|mouseout|focus|blur|toggle"
        r"|animationstart|pointerover|submit|change|input)" + _SP + r"*=",
        r"javascript\s*(?::|%3a)",
        r"vbscript\s*(?::|%3a)",
        r"data\s*(?::|%3a)\s*text/html",
        _B + r"(?:alert|prompt|confirm)(?:\s|%20)*" + r"(?:\(|%28)",
        r"document\s*\.\s*(?:cookie|location|write|domain)",
        r"window\s*\.\s*location",
        _B + r"expression(?:\s|%20)*(?:\(|%28)",
        _LT + r"\s*iframe\b",
        _LT + r"\s*svg\b",
        # <img src=x ...> with a javascript:/data: source
        _LT + r"\s*img\b[^>]{0,120}?src\s*=\s*"
        r"(?:javascript|data)\s*(?::|%3a)",
    ],
    "cmdexec": [
        # ;id / |whoami / &&cat /etc/... — the command word must be
        # followed by space/end/slash, so a normal query separator
        # like ?a=1&cat=2 (cat is a parameter NAME there) passes.
        r"(?:\x3b|%3b|\||%7c|&&|%26%26|\|\|)" + _SP + r"*"
        r"(?:cat|ls|id|whoami|uname|wget|curl|bash|sh|nc|ncat|ping"
        r"|nslookup|chmod|chown|rm|mv|cp|kill|ps|env|printenv|history"
        r"|python3?|perl|ruby|php|node)"
        r"(?:" + _SP + r"|/|$|\?|%3b|\x3b)",
        # $(command) and `command`
        r"\x24\([^)]{1,80}\)",
        r"`[^`]{1,80}`",
        r"/bin/(?:ba|z|da)?sh\b",
        _B + r"cmd\.exe\b",
        _B + r"powershell(?:\.exe)?\b",
        _B + r"(?:wget|curl)" + _SP + r"+https?://",
    ],
    "traversal": [
        r"\.\.(?:/|\x5c|%2f|%5c)",
        r"%2e%2e(?:/|%2f|\x5c|%5c)",
        r"\.\.%2f",
        r"%252e%252e",
        r"\.\.%5c",
        r"/etc/(?:passwd|shadow|group|hosts)\b",
        _B + r"(?:boot|win)\.ini\b",
        r"(?:php|file|expect|phar|zip)\s*(?::|%3a)//",
        r"\x5cwindows\x5c(?:system32|win\.ini)",
    ],
    "scanner": [
        # Dotfile / VCS / credential probes. /.well-known/ is NOT here:
        # certbot's ACME challenge lives under it and must pass.
        r"/\.(?:env|git|svn|hg|aws|ssh|docker|npmrc|pypirc|htpasswd"
        r"|htaccess|DS_Store)(?:/|\?|$|\.)",
        r"/id_rsa(?:\.pub)?(?:\?|$)",
        # WordPress / PHP-app probes. This panel serves no .php at all,
        # so any .php PATH (not query value) is a probe.
        r"(?:^|/)[^/?]*\.php(?:\?|$|/)",
        r"/wp-(?:admin|content|includes|login|json)(?:/|\?|$)",
        r"/xmlrpc\.php\b",
        r"/(?:phpmyadmin|pma|adminer|myadmin|sqladmin)(?:/|\?|$)",
        r"/cgi-bin/",
        r"/vendor/phpunit/",
        r"/eval-stdin\.php\b",
        r"/(?:actuator|server-status|server-info)(?:/|\?|$)",
        r"/(?:boaform|HNAP1|manager/html|solr|druid|jenkins|hudson)"
        r"(?:/|\?|$)",
        r"/(?:backup|dump|database|db|site|www|home)[^/?]*"
        r"\.(?:sql|zip|tar|gz|bak|old)(?:\?|$)",
        r"(?:^|/)[^/?]*\.sql(?:\?|$)",
        r"/\.aws/credentials\b",
        r"/(?:config|settings|database)\.(?:php|yml|yaml|json|ini|xml)"
        r"(?:\?|$)",
        r"/(?:joomla|drupal|magento|typo3|prestashop|opencart)(?:/|\?|$)",
        r"/(?:\.phpmyadmin|phpinfo|info\.php|test\.php|shell|backdoor"
        r"|webshell|c99|r57)(?:/|\?|$|\.)",
    ],
}

# Scanner / attack-tool User-Agents (matched against $http_user_agent).
# Deliberately NOT curl/wget/python-requests: legitimate API clients
# (WHMCS module, monitoring) use them, and blocking them buys nothing.
SCANNER_UA_PATTERNS: list[str] = [
    r"sqlmap",
    r"nikto",
    r"nmap",
    r"masscan",
    r"zgrab",
    r"hydra",
    r"dirbuster",
    r"gobuster",
    r"wfuzz",
    r"nuclei",
    r"acunetix",
    r"nessus",
    r"openvas",
    r"wpscan",
    r"joomscan",
    r"whatweb",
    r"fimap",
    r"havij",
    r"pangolin",
    r"netsparker",
    r"arachni",
    r"skipfish",
    r"w3af",
    r"metasploit",
    r"commix",
    r"xsstrike",
    r"dalfox",
    r"ffuf",
    r"feroxbuster",
    r"dirsearch",
    r"python-nmap",
    r"libwww-perl",
    r"lwp-trivial",
]

# Crawl protection: SEO / AI / aggressive scrapers. The major search
# engines (Googlebot, Bingbot, ...) are NOT here — they are only
# blocked when they look FAKE (see FAKE_SPIDER_PATTERN), so the site
# stays indexable.
CRAWL_UA_PATTERNS: list[str] = [
    r"ahrefsbot",
    r"semrushbot",
    r"mj12bot",
    r"dotbot",
    r"petalbot",
    r"bytespider",
    r"gptbot",
    r"chatgpt-user",
    r"claudebot",
    r"anthropic-ai",
    r"ccbot",
    r"dataforseobot",
    r"serpstatbot",
    r"sistrix",
    r"rogerbot",
    r"exabot",
    r"yandexbot",  # not a search engine this panel needs; aaPanel blocks it too
    r"baiduspider",
    r"sogou",
    r"360spider",
    r"scrapy",
    r"httrack",
    r"teleport",
    r"webcopier",
    r"offline explorer",
    r"ia_archiver",
    r"archive\.org_bot",
    r"megaindex",
    r"blexbot",
    r"seokicks",
    r"linkdexbot",
    r"grapeshotcrawler",
]

# Fake-spider detection without reverse DNS (stock nginx cannot do
# rDNS checks per request): a UA that CLAIMS to be a major search
# spider but lacks that spider's published signature. The genuine
# signatures are:
#   Googlebot:  (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
#   Bingbot:    (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)
#   DuckDuckBot:(compatible; DuckDuckBot-Https/1.1; https://duckduckgo.com/duckduckbot)
#   Slurp:      Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)
# A bare "Googlebot" (the usual spoof) matches; the genuine UA does
# not. This is a heuristic, documented as such in the UI/report.
FAKE_SPIDER_PATTERN = (
    r"(?:googlebot(?![\w-]*\/2\.1\x3b \+https?://www\.google\.com/bot\.html)"
    r"|bingbot(?![\w-]*\/2\.0\x3b \+https?://www\.bing\.com/bingbot\.htm)"
    r"|duckduckbot(?![\w-]*-https\/1\.1\x3b https://duckduckgo\.com/duckduckbot)"
    r"|yahoo! slurp(?!\x3b https?://help\.yahoo\.com))"
)

# Static-file extensions for the static-protection CC exemption.
STATIC_EXTENSIONS = (
    "js", "css", "gif", "jpg", "jpeg", "png", "svg", "ico", "webp",
    "avif", "woff", "woff2", "ttf", "otf", "eot", "map", "txt",
    "xml", "mp4", "webm", "mp3", "wav", "pdf",
)
STATIC_PATTERN = (
    r"\.(?:" + "|".join(STATIC_EXTENSIONS) + r")(?:\?|$)"
)

# Curated simulate samples: (name, ip, method, uri, user_agent).
# Attack samples must block under the DEFAULT settings; normal panel
# samples must pass. The test suite asserts both, so a pattern edit
# that breaks either side fails loudly.
SIMULATE_SAMPLES: list[dict] = [
    # --- attacks ---
    {"name": "sqli_union_select", "ip": "203.0.113.10", "method": "GET",
     "uri": "/api/licenses?id=1%20UNION%20SELECT%20password%20FROM%20users",
     "ua": "Mozilla/5.0"},
    {"name": "sqli_tautology", "ip": "203.0.113.11", "method": "GET",
     "uri": "/login?user=admin%27%20OR%201=1--", "ua": "Mozilla/5.0"},
    {"name": "sqli_sleep", "ip": "203.0.113.12", "method": "GET",
     "uri": "/api/products?id=1%20AND%20SLEEP(5)", "ua": "Mozilla/5.0"},
    {"name": "xss_script_tag", "ip": "203.0.113.13", "method": "GET",
     "uri": "/search?q=%3Cscript%3Ealert(1)%3C/script%3E", "ua": "Mozilla/5.0"},
    {"name": "xss_img_onerror", "ip": "203.0.113.14", "method": "GET",
     "uri": "/search?q=%3Cimg%20src=x%20onerror=alert(1)%3E",
     "ua": "Mozilla/5.0"},
    {"name": "xss_javascript_uri", "ip": "203.0.113.15", "method": "GET",
     "uri": "/redirect?to=javascript:alert(document.cookie)",
     "ua": "Mozilla/5.0"},
    {"name": "cmdexec_semicolon", "ip": "203.0.113.16", "method": "GET",
     "uri": "/api/system/ping?host=127.0.0.1%3Bcat%20/etc/passwd",
     "ua": "Mozilla/5.0"},
    {"name": "cmdexec_subshell", "ip": "203.0.113.17", "method": "GET",
     "uri": "/api/system/ping?host=$(whoami)", "ua": "Mozilla/5.0"},
    {"name": "traversal_dotdot", "ip": "203.0.113.18", "method": "GET",
     "uri": "/download?file=../../etc/passwd", "ua": "Mozilla/5.0"},
    {"name": "traversal_encoded", "ip": "203.0.113.19", "method": "GET",
     "uri": "/download?file=%2e%2e%2f%2e%2e%2fetc%2fpasswd",
     "ua": "Mozilla/5.0"},
    {"name": "scanner_env_probe", "ip": "203.0.113.20", "method": "GET",
     "uri": "/.env", "ua": "Mozilla/5.0"},
    {"name": "scanner_wp_probe", "ip": "203.0.113.21", "method": "GET",
     "uri": "/wp-login.php", "ua": "Mozilla/5.0"},
    {"name": "scanner_ua_sqlmap", "ip": "203.0.113.22", "method": "GET",
     "uri": "/api/licenses/validate", "ua": "sqlmap/1.8.2#stable (https://sqlmap.org)"},
    {"name": "crawl_seo_bot", "ip": "203.0.113.23", "method": "GET",
     "uri": "/", "ua": "Mozilla/5.0 (compatible; AhrefsBot/7.0; "
     "+http://ahrefs.com/robot/)"},
    {"name": "fake_spider_googlebot", "ip": "203.0.113.24", "method": "GET",
     "uri": "/", "ua": "Googlebot"},
    # --- normal panel traffic (must pass) ---
    {"name": "normal_login", "ip": "198.51.100.10", "method": "POST",
     "uri": "/api/auth/login",
     "ua": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
     "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"},
    {"name": "normal_otp", "ip": "198.51.100.11", "method": "POST",
     "uri": "/api/auth/phone/verify-code",
     "ua": "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 "
     "Chrome/131.0.0.0 Mobile Safari/537.36"},
    {"name": "normal_api_list", "ip": "198.51.100.12", "method": "GET",
     "uri": "/api/licenses?page=2&per_page=20&status=active&product_id=7",
     "ua": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0"},
    {"name": "normal_api_uuid", "ip": "198.51.100.13", "method": "GET",
     "uri": "/api/licenses/3fa85f64-5717-4562-b3fc-2c963f66afa6",
     "ua": "Mozilla/5.0"},
    {"name": "normal_next_static", "ip": "198.51.100.14", "method": "GET",
     "uri": "/_next/static/chunks/app/layout-8f3a2b1c9d4e5f60.js",
     "ua": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0"},
    {"name": "normal_next_css", "ip": "198.51.100.15", "method": "GET",
     "uri": "/_next/static/css/4f2a1b8c9d0e.css?v=3", "ua": "Mozilla/5.0"},
    {"name": "normal_persian_search", "ip": "198.51.100.16", "method": "GET",
     "uri": "/api/licenses?search=%D9%84%D8%A7%DB%8C%D8%B3%D9%86%D8%B3"
     "%20%D9%85%D8%B4%D8%AA%D8%B1%DB%8C", "ua": "Mozilla/5.0"},
    {"name": "normal_acme_challenge", "ip": "198.51.100.17", "method": "GET",
     "uri": "/.well-known/acme-challenge/abcDEF123-_.xyz", "ua": "certbot/2.9"},
    {"name": "normal_genuine_googlebot", "ip": "198.51.100.18",
     "method": "GET", "uri": "/",
     "ua": "Mozilla/5.0 (compatible; Googlebot/2.1; "
     "+http://www.google.com/bot.html)"},
    {"name": "normal_whmcs_module", "ip": "198.51.100.19", "method": "POST",
     "uri": "/api/licenses/validate",
     "ua": "WHMCS/8.9 (https://www.whmcs.com) curl/8.5.0"},
    {"name": "normal_favicon", "ip": "198.51.100.20", "method": "GET",
     "uri": "/favicon.ico", "ua": "Mozilla/5.0"},
    {"name": "normal_param_named_cat", "ip": "198.51.100.21", "method": "GET",
     "uri": "/api/products?a=1&cat=2&sort=created_at", "ua": "Mozilla/5.0"},
]

_compiled: dict[str, re.Pattern] = {}


def combined_pattern(patterns: list[str]) -> str:
    """One alternation regex for a pattern list (nginx map key body)."""
    return "(?:" + "|".join(patterns) + ")"


def compile_patterns(patterns: list[str]) -> re.Pattern:
    """Compile a pattern list for Python-side evaluation (cached)."""
    key = combined_pattern(patterns)
    compiled = _compiled.get(key)
    if compiled is None:
        compiled = re.compile(key, re.IGNORECASE)
        _compiled[key] = compiled
    return compiled


def threat_matches(category: str, uri: str) -> bool:
    return bool(compile_patterns(THREAT_PATTERNS[category]).search(uri or ""))


def scanner_ua_matches(ua: str) -> bool:
    return bool(compile_patterns(SCANNER_UA_PATTERNS).search(ua or ""))


def crawl_ua_matches(ua: str) -> bool:
    return bool(compile_patterns(CRAWL_UA_PATTERNS).search(ua or ""))


def fake_spider_matches(ua: str) -> bool:
    return bool(compile_patterns([FAKE_SPIDER_PATTERN]).search(ua or ""))
