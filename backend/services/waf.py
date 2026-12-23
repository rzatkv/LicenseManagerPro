"""WAF service (aaPanel-style WAF round): settings, nginx config
generation + apply/rollback, access-log analytics, simulate, and the
request-defence auto-ban worker.

Enforcement is stock nginx (no Lua): this module generates two files
in ``<install>/waf/`` (env override ``LMP_WAF_DIR`` for tests):

* ``waf-http.conf`` (http context): the ``lmp_waf`` JSON log format,
  ``geo`` blocks for IP lists + country, ``map`` blocks for UA/URL
  lists, region, custom rules, threat categories, keyword, crawl and
  fake-spider, the composite priority maps producing
  ``$lmp_waf_action`` / ``$lmp_waf_reason``, and ``limit_req_zone``s
  (CC, waiting room, per-traffic-rule).
* ``waf-server.conf`` (server context): ``access_log``, ``if`` blocks
  returning the action status, and the ``limit_req`` directives.

Priority (contract, implemented by ONE composite map key so the order
is structural, not emergent): enabled-off > IP whitelist > IP
blacklist > UA whitelist > UA blacklist > URL whitelist > URL
blacklist > region > custom > sqli > xss > cmdexec > traversal >
scanner > keyword > crawl > fake_spider > CC/traffic (limit_req).
Loopback (127.0.0.1, ::1) is ALWAYS IP-whitelisted. The composite key
is ``<enabled><6 list flags>:<region>:<custom>:<8 threat flags>`` and
the action/reason maps walk it with anchored regexes in priority
order — first match wins, exactly like the list above.

Safety: NO raw user text ever reaches the config. IP/CIDR/range
values are parsed with :mod:`ipaddress` and re-serialized; UA/URL/
keyword/custom literals are length-capped, rejected when they contain
control characters or nginx metacharacters (quotes, braces,
semicolons, ``$``, ``#``, backslash), and regex-escaped by the
generator. Threat patterns are the curated set in
:mod:`services.waf_patterns`.

Known nginx limits (honest, documented for the UI):
* Request bodies are not inspected (URI + UA + headers only).
* ``limit_req_status`` is one value per server block, so CC, the
  waiting room and traffic rules share the effective rejection
  status: the CC status when CC is on, else the waiting-room/traffic
  status. Per-rule ``action_status`` is stored and used whenever it
  is the only limiter family enabled.
* Custom/traffic "hits" are derived from the access log on read
  (custom: re-evaluating rule conditions against logged fields,
  first-match wins, header conditions treated as matched because
  headers are not logged; traffic: limit_req rejections whose URI
  matches the rule prefix). Counts therefore cover the log tail
  window, not all time; the stored ``hits`` column is only a
  fallback when no log exists.
"""
import ipaddress
import json
import logging
import os
import re
import shutil
import threading
import time
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy.orm import Session

from database import utcnow
from models import WafCustomRule, WafListEntry, WafRegionRule, WafTrafficRule
from services import geoip, waf_patterns
from services.command_runner import CommandError, run_command
from services.settings import (
    DEFAULT_META_DESCRIPTION,
    get_setting_default,
    update_setting,
)

logger = logging.getLogger(__name__)

SETTINGS_KEY = "waf_settings"
LAST_APPLY_KEY = "waf_last_apply"

LIST_KINDS = (
    "ip-whitelist", "ip-blacklist",
    "ua-whitelist", "ua-blacklist",
    "url-whitelist", "url-blacklist",
)
IP_KINDS = ("ip-whitelist", "ip-blacklist")
REGION_STATUSES = (200, 403, 404, 444, 502, 503)
ACTION_STATUSES = (403, 404, 444, 502, 503)
CC_STATUSES = (444, 403, 503)
THREAT_CATEGORIES = ("sqli", "xss", "cmdexec", "traversal", "scanner")
CUSTOM_FIELDS = ("country", "method", "ua", "header", "uri", "param", "ip_range")
CUSTOM_OPERATORS = ("contains", "equals")
HTTP_METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")

MAX_LIST_ENTRIES_PER_KIND = 10000
MAX_IMPORT_LINES = 10000
LOG_TAIL_BYTES = 16 * 1024 * 1024
AUTO_BAN_WINDOW_SECONDS = 600
AUTO_BAN_DURATION_SECONDS = 3600

DEFAULT_SETTINGS: dict = {
    "enabled": True,
    "cc_enabled": True,
    "cc_rate_per_sec": 20,
    "cc_burst": 40,
    "cc_status": 503,
    "request_defense_threshold": 20,
    "static_protection": False,
    "crawl_protection": True,
    "fake_spider": True,
    "waiting_room": False,
    "waiting_room_rate_per_sec": 10,
    "threat_categories": {name: True for name in THREAT_CATEGORIES},
    "sensitive_words": [],
    "scan_detection": True,
    # Suspicious-IP challenge (2026-12-14, Reza's spec): Cloudflare-
    # style checkbox + image fallback for IPs flagged by threat-IP
    # databases / behavior. Default OFF — it changes the visitor
    # experience, so Reza enables it in one click in the Global tab.
    # Block rules always run first; the challenge only sees
    # suspicious-but-not-blocked HTML navigations.
    "challenge": {
        "enabled": False,
        "cookie_hours": 24,
        "sources": {
            "threat_feeds": True,
            "tor": True,
            "behavioral": True,
        },
        "behavioral_block_threshold": 5,
        "behavioral_window_minutes": 60,
        "behavioral_rate_threshold": 600,
        "pow_difficulty": 17,
        "stage2_attempts": 3,
    },
}

CHALLENGE_SOURCES = ("threat_feeds", "tor", "behavioral")


class WafValidationError(ValueError):
    """User input failed validation; the router maps this to HTTP 400."""


# ---------------------------------------------------------------------------
# Validation helpers
# ---------------------------------------------------------------------------

# Characters that must never appear in a literal that will be embedded
# in nginx config, even regex-escaped and quoted: quotes/braces/
# semicolons break config structure, $ starts a variable inside a
# quoted string, # starts a comment, backslash could escape the
# closing quote, backtick/single-quote are shell-ish noise with no
# legitimate use in a UA/URL/keyword literal.
_FORBIDDEN_LITERAL_CHARS = set("\"'`\\;{}$#")


def validate_literal(value, field: str, max_len: int,
                     allow_space: bool = True) -> str:
    """Validate a UA/URL/keyword/custom literal string."""
    if not isinstance(value, str):
        raise WafValidationError(f"{field} must be a string")
    cleaned = value.strip()
    if not cleaned:
        raise WafValidationError(f"{field} must not be empty")
    if len(cleaned) > max_len:
        raise WafValidationError(
            f"{field} must be at most {max_len} characters")
    for ch in cleaned:
        if ord(ch) < 32 or ord(ch) == 127:
            raise WafValidationError(
                f"{field} must not contain control characters")
        if ch in _FORBIDDEN_LITERAL_CHARS:
            raise WafValidationError(
                f"{field} must not contain the character {ch!r}")
        if ch == " " and not allow_space:
            raise WafValidationError(f"{field} must not contain spaces")
    return cleaned


def validate_name(value, field: str = "name") -> str:
    if not isinstance(value, str):
        raise WafValidationError(f"{field} must be a string")
    cleaned = value.strip()
    if not cleaned:
        raise WafValidationError(f"{field} must not be empty")
    if len(cleaned) > 100:
        raise WafValidationError(f"{field} must be at most 100 characters")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise WafValidationError(f"{field} must not contain control characters")
    return cleaned


def validate_remarks(value) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise WafValidationError("remarks must be a string")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > 500:
        raise WafValidationError("remarks must be at most 500 characters")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise WafValidationError("remarks must not contain control characters")
    return cleaned


def _parse_ip(value: str, field: str = "value"):
    if "%" in value:
        raise WafValidationError(f"{field} must not contain a zone id")
    try:
        return ipaddress.ip_address(value)
    except ValueError:
        raise WafValidationError(f"{field} is not a valid IP address: {value!r}")


def validate_ip_entry(value, end_value) -> tuple[str, str | None]:
    """Validate/normalize an IP list value: single IP, CIDR (host bits
    normalized away), or start+end range. Returns (value, end_value)."""
    if not isinstance(value, str) or not value.strip():
        raise WafValidationError("value must be an IP address, CIDR or range start")
    value = value.strip()
    if end_value is not None and str(end_value).strip() != "":
        if "/" in value:
            raise WafValidationError(
                "a range start must be a single IP address, not a CIDR")
        start = _parse_ip(value)
        end = _parse_ip(str(end_value).strip(), "end_value")
        if start.version != end.version:
            raise WafValidationError(
                "range start and end must be the same IP version")
        if int(end) < int(start):
            raise WafValidationError("range end must not be before range start")
        return str(start), str(end)
    if "/" in value:
        if "%" in value:
            raise WafValidationError("value must not contain a zone id")
        try:
            network = ipaddress.ip_network(value, strict=False)
        except ValueError:
            raise WafValidationError(f"value is not a valid CIDR: {value!r}")
        return str(network), None
    return str(_parse_ip(value)), None


def parse_ip_range_value(value: str):
    """Parse a custom-rule ip_range value: IP, CIDR, or 'start-end'.
    Returns (kind, obj) where kind is single|cidr|range."""
    value = (value or "").strip()
    if "-" in value and "/" not in value:
        # IPv6 addresses contain ':' but never '-', so a '-' here is
        # unambiguously the range separator.
        start_s, _, end_s = value.partition("-")
        start = _parse_ip(start_s.strip())
        end = _parse_ip(end_s.strip(), "range end")
        if start.version != end.version:
            raise WafValidationError(
                "range start and end must be the same IP version")
        if int(end) < int(start):
            raise WafValidationError("range end must not be before range start")
        return "range", (start, end)
    normalized, _ = validate_ip_entry(value, None)
    if "/" in normalized:
        return "cidr", ipaddress.ip_network(normalized)
    return "single", ipaddress.ip_address(normalized)


def validate_list_entry(kind: str, value, end_value, remarks) -> dict:
    if kind not in LIST_KINDS:
        raise WafValidationError(f"unknown list kind: {kind!r}")
    remarks = validate_remarks(remarks)
    if kind in IP_KINDS:
        cleaned_value, cleaned_end = validate_ip_entry(value, end_value)
    else:
        if end_value not in (None, ""):
            raise WafValidationError("end_value is only valid for IP lists")
        cleaned_end = None
        if kind.startswith("ua-"):
            cleaned_value = validate_literal(value, "value", 300)
        else:  # url-*: literal matched against the raw request URI
            cleaned_value = validate_literal(
                value, "value", 500, allow_space=False)
    return {"value": cleaned_value, "end_value": cleaned_end,
            "remarks": remarks}


def _require_bool(value, field: str) -> bool:
    if type(value) is not bool:
        raise WafValidationError(f"{field} must be a boolean")
    return value


def _require_int(value, field: str, low: int, high: int) -> int:
    if type(value) is not int:
        raise WafValidationError(f"{field} must be an integer")
    if not low <= value <= high:
        raise WafValidationError(f"{field} must be between {low} and {high}")
    return value


def validate_region(data: dict, base: dict | None = None) -> dict:
    """Validate a region rule create (base=None) or partial update."""
    if not isinstance(data, dict):
        raise WafValidationError("body must be an object")
    unknown = set(data) - {"country_code", "enabled", "status_code", "action"}
    if unknown:
        raise WafValidationError(f"unknown fields: {', '.join(sorted(unknown))}")
    out = dict(base or {"enabled": True, "status_code": 403,
                        "action": "intercept"})
    if "country_code" in data or base is None:
        code = data.get("country_code")
        if not isinstance(code, str) or code.upper() not in geoip.COUNTRIES:
            raise WafValidationError(
                f"country_code must be an ISO country code: {code!r}")
        out["country_code"] = code.upper()
    if "enabled" in data:
        out["enabled"] = _require_bool(data["enabled"], "enabled")
    if "status_code" in data:
        status = _require_int(data["status_code"], "status_code", 100, 599)
        if status not in REGION_STATUSES:
            raise WafValidationError(
                f"status_code must be one of {list(REGION_STATUSES)}")
        out["status_code"] = status
    if "action" in data:
        if data["action"] not in ("intercept", "pass"):
            raise WafValidationError("action must be 'intercept' or 'pass'")
        out["action"] = data["action"]
    return out


def validate_traffic(data: dict, base: dict | None = None) -> dict:
    if not isinstance(data, dict):
        raise WafValidationError("body must be an object")
    unknown = set(data) - {"name", "url_pattern", "rate_per_sec",
                           "action_status", "enabled"}
    if unknown:
        raise WafValidationError(f"unknown fields: {', '.join(sorted(unknown))}")
    out = dict(base or {"rate_per_sec": 10, "action_status": 503,
                        "enabled": True})
    if "name" in data or base is None:
        out["name"] = validate_name(data.get("name"))
    if "url_pattern" in data or base is None:
        pattern = validate_literal(
            data.get("url_pattern"), "url_pattern", 500, allow_space=False)
        if not pattern.startswith("/"):
            raise WafValidationError("url_pattern must start with '/'")
        out["url_pattern"] = pattern
    if "rate_per_sec" in data:
        out["rate_per_sec"] = _require_int(
            data["rate_per_sec"], "rate_per_sec", 1, 10000)
    if "action_status" in data:
        status = _require_int(data["action_status"], "action_status", 100, 599)
        if status not in ACTION_STATUSES:
            raise WafValidationError(
                f"action_status must be one of {list(ACTION_STATUSES)}")
        out["action_status"] = status
    if "enabled" in data:
        out["enabled"] = _require_bool(data["enabled"], "enabled")
    return out


def validate_condition(cond) -> dict:
    if not isinstance(cond, dict):
        raise WafValidationError("each condition must be an object")
    unknown = set(cond) - {"field", "operator", "value", "header_name"}
    if unknown:
        raise WafValidationError(
            f"unknown condition fields: {', '.join(sorted(unknown))}")
    field = cond.get("field")
    operator = cond.get("operator")
    if field not in CUSTOM_FIELDS:
        raise WafValidationError(f"condition field must be one of {list(CUSTOM_FIELDS)}")
    if operator not in CUSTOM_OPERATORS:
        raise WafValidationError(
            f"condition operator must be one of {list(CUSTOM_OPERATORS)}")
    value = cond.get("value")
    header_name = cond.get("header_name")
    out = {"field": field, "operator": operator}
    if field == "header":
        if not isinstance(header_name, str) or not re.fullmatch(
                r"[A-Za-z0-9-]{1,64}", header_name.strip()):
            raise WafValidationError(
                "header_name must be a valid HTTP header name")
        out["header_name"] = header_name.strip()
    elif header_name not in (None, ""):
        raise WafValidationError("header_name is only valid for header conditions")
    if field == "country":
        if not isinstance(value, str) or not re.fullmatch(
                r"[A-Za-z]{1,2}", value.strip()):
            raise WafValidationError("country value must be a 1-2 letter code")
        code = value.strip().upper()
        if operator == "equals" and code not in geoip.COUNTRIES:
            raise WafValidationError(f"unknown country code: {code!r}")
        out["value"] = code
    elif field == "method":
        if not isinstance(value, str) or not re.fullmatch(
                r"[A-Za-z]{1,16}", value.strip()):
            raise WafValidationError("method value must be an HTTP method name")
        method = value.strip().upper()
        if operator == "equals" and method not in HTTP_METHODS:
            raise WafValidationError(f"unknown HTTP method: {method!r}")
        out["value"] = method
    elif field == "ip_range":
        if not isinstance(value, str):
            raise WafValidationError("ip_range value must be a string")
        parse_ip_range_value(value)  # raises with a clear message
        out["value"] = value.strip()
    elif field in ("uri", "param"):
        out["value"] = validate_literal(value, "value", 300, allow_space=False)
    else:  # ua, header
        out["value"] = validate_literal(value, "value", 300)
    return out


def validate_custom(data: dict, base: dict | None = None) -> dict:
    if not isinstance(data, dict):
        raise WafValidationError("body must be an object")
    unknown = set(data) - {"name", "enabled", "conditions", "action_status"}
    if unknown:
        raise WafValidationError(f"unknown fields: {', '.join(sorted(unknown))}")
    out = dict(base or {"enabled": True, "action_status": 403})
    if "name" in data or base is None:
        out["name"] = validate_name(data.get("name"))
    if "enabled" in data:
        out["enabled"] = _require_bool(data["enabled"], "enabled")
    if "action_status" in data:
        status = _require_int(data["action_status"], "action_status", 100, 599)
        if status not in (200,) + ACTION_STATUSES:
            raise WafValidationError(
                f"action_status must be one of {[200, *ACTION_STATUSES]}")
        out["action_status"] = status
    if "conditions" in data or base is None:
        conditions = data.get("conditions")
        if not isinstance(conditions, list) or not 1 <= len(conditions) <= 10:
            raise WafValidationError("conditions must be a list of 1-10 items")
        out["conditions"] = [validate_condition(c) for c in conditions]
    return out


# ---------------------------------------------------------------------------
# Settings (one typed JSON blob in the settings table: waf_settings)
# ---------------------------------------------------------------------------

def _sanitize_settings(raw) -> dict:
    """Merge a stored/imported dict over the defaults, dropping any
    value that fails validation (a corrupt blob must never wedge the
    WAF — it falls back to the conservative defaults)."""
    out = json.loads(json.dumps(DEFAULT_SETTINGS))
    if not isinstance(raw, dict):
        return out
    try:
        merged = validate_settings_partial(raw, out)
        return merged
    except WafValidationError:
        # Per-key salvage: keep the valid keys, default the rest.
        for key, value in raw.items():
            try:
                out = validate_settings_partial({key: value}, out)
            except WafValidationError:
                continue
        return out


def validate_settings_partial(data: dict, current: dict) -> dict:
    """Validate a partial settings update; returns the merged settings."""
    if not isinstance(data, dict):
        raise WafValidationError("settings must be an object")
    unknown = set(data) - set(DEFAULT_SETTINGS)
    if unknown:
        raise WafValidationError(
            f"unknown settings: {', '.join(sorted(unknown))}")
    out = json.loads(json.dumps(current))
    for key in ("enabled", "cc_enabled", "static_protection",
                "crawl_protection", "fake_spider", "waiting_room",
                "scan_detection"):
        if key in data:
            out[key] = _require_bool(data[key], key)
    if "cc_rate_per_sec" in data:
        out["cc_rate_per_sec"] = _require_int(
            data["cc_rate_per_sec"], "cc_rate_per_sec", 1, 10000)
    if "cc_burst" in data:
        out["cc_burst"] = _require_int(data["cc_burst"], "cc_burst", 0, 100000)
    if "cc_status" in data:
        status = _require_int(data["cc_status"], "cc_status", 100, 599)
        if status not in CC_STATUSES:
            raise WafValidationError(
                f"cc_status must be one of {list(CC_STATUSES)}")
        out["cc_status"] = status
    if "request_defense_threshold" in data:
        out["request_defense_threshold"] = _require_int(
            data["request_defense_threshold"],
            "request_defense_threshold", 0, 10000)
    if "waiting_room_rate_per_sec" in data:
        out["waiting_room_rate_per_sec"] = _require_int(
            data["waiting_room_rate_per_sec"],
            "waiting_room_rate_per_sec", 1, 10000)
    if "threat_categories" in data:
        cats = data["threat_categories"]
        if not isinstance(cats, dict):
            raise WafValidationError("threat_categories must be an object")
        unknown_cats = set(cats) - set(THREAT_CATEGORIES)
        if unknown_cats:
            raise WafValidationError(
                f"unknown threat categories: {', '.join(sorted(unknown_cats))}")
        for name, value in cats.items():
            out["threat_categories"][name] = _require_bool(
                value, f"threat_categories.{name}")
    if "sensitive_words" in data:
        words = data["sensitive_words"]
        if not isinstance(words, list) or len(words) > 200:
            raise WafValidationError(
                "sensitive_words must be a list of at most 200 words")
        cleaned = []
        for word in words:
            cleaned.append(validate_literal(word, "sensitive word", 100))
        # De-duplicate, keep order.
        out["sensitive_words"] = list(dict.fromkeys(cleaned))
    if "challenge" in data:
        out["challenge"] = _validate_challenge(
            data["challenge"], out.get("challenge") or {})
    return out


def _validate_challenge(raw, current: dict) -> dict:
    """Merge a partial challenge-settings dict over the current one
    (defaults underneath), validating every field."""
    if not isinstance(raw, dict):
        raise WafValidationError("challenge must be an object")
    defaults = DEFAULT_SETTINGS["challenge"]
    unknown = set(raw) - set(defaults)
    if unknown:
        raise WafValidationError(
            f"unknown challenge settings: {', '.join(sorted(unknown))}")
    out = json.loads(json.dumps({**defaults, **(current or {})}))
    out["sources"] = {**defaults["sources"],
                      **((current or {}).get("sources") or {})}
    if "enabled" in raw:
        out["enabled"] = _require_bool(raw["enabled"], "challenge.enabled")
    for key, low, high in (
            ("cookie_hours", 1, 720),
            ("behavioral_block_threshold", 1, 1000),
            ("behavioral_window_minutes", 5, 1440),
            ("behavioral_rate_threshold", 0, 100000),
            ("pow_difficulty", 12, 24),
            ("stage2_attempts", 1, 10)):
        if key in raw:
            out[key] = _require_int(raw[key], f"challenge.{key}", low, high)
    if "sources" in raw:
        sources = raw["sources"]
        if not isinstance(sources, dict):
            raise WafValidationError("challenge.sources must be an object")
        unknown_sources = set(sources) - set(CHALLENGE_SOURCES)
        if unknown_sources:
            raise WafValidationError(
                "unknown challenge sources: "
                f"{', '.join(sorted(unknown_sources))}")
        for name, value in sources.items():
            out["sources"][name] = _require_bool(
                value, f"challenge.sources.{name}")
    return out


def load_settings(db: Session) -> dict:
    raw = get_setting_default(db, SETTINGS_KEY, "")
    if not raw:
        return json.loads(json.dumps(DEFAULT_SETTINGS))
    try:
        return _sanitize_settings(json.loads(raw))
    except (ValueError, TypeError):
        logger.warning("Stored waf_settings is not valid JSON; using defaults")
        return json.loads(json.dumps(DEFAULT_SETTINGS))


def save_settings(db: Session, settings: dict) -> None:
    update_setting(db, SETTINGS_KEY, json.dumps(settings))
    try:
        from services import waf_challenge

        waf_challenge.invalidate_settings_cache()
    except Exception:  # noqa: BLE001 - cache hint only
        pass


def load_last_apply(db: Session) -> dict | None:
    raw = get_setting_default(db, LAST_APPLY_KEY, "")
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return None
    if not isinstance(parsed, dict) or "ok" not in parsed:
        return None
    return {"ok": bool(parsed.get("ok")), "at": parsed.get("at"),
            "error": parsed.get("error")}


def _save_last_apply(db: Session, result: dict) -> None:
    try:
        update_setting(db, LAST_APPLY_KEY, json.dumps(
            {"ok": result["ok"], "at": int(time.time()),
             "error": result["error"]}))
    except Exception:  # noqa: BLE001 - recording must not mask the result
        logger.exception("Could not persist waf last_apply")


# ---------------------------------------------------------------------------
# DB access + serializers
# ---------------------------------------------------------------------------

def _epoch(dt: datetime | None) -> int | None:
    if dt is None:
        return None
    return int(dt.replace(tzinfo=UTC).timestamp())


def list_entries(db: Session, kind: str | None = None) -> list[WafListEntry]:
    query = db.query(WafListEntry)
    if kind is not None:
        query = query.filter(WafListEntry.kind == kind)
    return query.order_by(WafListEntry.id).all()


def active_list_entries(db: Session, kind: str) -> list[WafListEntry]:
    now = utcnow()
    return [
        entry for entry in list_entries(db, kind)
        if entry.expires_at is None or entry.expires_at > now
    ]


def region_rules(db: Session) -> list[WafRegionRule]:
    return db.query(WafRegionRule).order_by(WafRegionRule.id).all()


def traffic_rules(db: Session) -> list[WafTrafficRule]:
    return db.query(WafTrafficRule).order_by(WafTrafficRule.id).all()


def custom_rules(db: Session) -> list[WafCustomRule]:
    return db.query(WafCustomRule).order_by(WafCustomRule.id).all()


def serialize_list_entry(entry: WafListEntry) -> dict:
    return {
        "id": entry.id,
        "value": entry.value,
        "end_value": entry.end_value,
        "remarks": entry.remarks,
        "created_at": _epoch(entry.created_at),
        "expires_at": _epoch(entry.expires_at),
    }


def serialize_region(rule: WafRegionRule) -> dict:
    return {
        "id": rule.id,
        "country_code": rule.country_code,
        "enabled": bool(rule.enabled),
        "status_code": rule.status_code,
        "action": rule.action,
    }


def serialize_traffic(rule: WafTrafficRule, hits: int | None = None) -> dict:
    return {
        "id": rule.id,
        "name": rule.name,
        "url_pattern": rule.url_pattern,
        "rate_per_sec": rule.rate_per_sec,
        "action_status": rule.action_status,
        "enabled": bool(rule.enabled),
        "hits": rule.hits if hits is None else hits,
    }


def parse_conditions(rule: WafCustomRule) -> list[dict]:
    try:
        parsed = json.loads(rule.conditions or "[]")
    except (ValueError, TypeError):
        return []
    return parsed if isinstance(parsed, list) else []


def serialize_custom(rule: WafCustomRule, hits: int | None = None) -> dict:
    return {
        "id": rule.id,
        "name": rule.name,
        "enabled": bool(rule.enabled),
        "hits": rule.hits if hits is None else hits,
        "conditions": parse_conditions(rule),
        "action_status": rule.action_status,
    }


# ---------------------------------------------------------------------------
# nginx config generation
# ---------------------------------------------------------------------------

def waf_dir() -> Path:
    return geoip.waf_dir()


def _esc(literal: str) -> str:
    """Regex-escape a validated literal for a quoted nginx map key.
    re.escape also escapes the space (``\\ ``), which both PCRE and
    Python re read as a literal space."""
    return re.escape(literal)


def _flag_map(source: str, dest: str, patterns: list[str]) -> str:
    """map <source> <dest> { "~*(?:p1|p2)" 1; default 0; }"""
    lines = [f"map {source} {dest} {{"]
    if patterns:
        combined = waf_patterns.combined_pattern(patterns)
        lines.append(f'    "~*{combined}" 1;')
    lines.append("    default 0;")
    lines.append("}")
    return "\n".join(lines)


def _entry_bounds(value: str, end_value: str | None):
    """(first, last) ip_address pair for a list entry."""
    if end_value:
        return ipaddress.ip_address(value), ipaddress.ip_address(end_value)
    if "/" in value:
        network = ipaddress.ip_network(value)
        return network.network_address, network.broadcast_address
    address = ipaddress.ip_address(value)
    return address, address


def _geo_flag(dest: str, entries: list[WafListEntry],
              loopback: bool = False) -> str:
    """Flag geo for an IP list. nginx geo syntax constraints (proven
    against nginx 1.28): start-end ranges require ``ranges;`` and
    then every entry must be a range, ranges mode rejects IPv6
    ranges outright (``invalid range "::1-::1"``), and CIDR notation
    is only accepted without ``ranges;``. So IPv4 entries go into a
    ranges block, IPv6 entries into a CIDR block (ranges decomposed
    via summarize_address_range), and a map ORs the two flags."""
    v4: list[str] = []
    v6: list[str] = []
    if loopback:
        v4.append("    127.0.0.1-127.0.0.1 1;")
        v6.append("    ::1 1;")
    for entry in entries:
        first, last = _entry_bounds(entry.value, entry.end_value)
        if first.version == 4:
            v4.append(f"    {first}-{last} 1;")
        else:
            for network in ipaddress.summarize_address_range(first, last):
                v6.append(f"    {network} 1;")
    blocks = [
        f"geo {dest}_4 {{\n    ranges;\n    default 0;\n"
        + ("\n".join(v4) + "\n" if v4 else "") + "}",
        f"geo {dest}_6 {{\n    default 0;\n"
        + ("\n".join(v6) + "\n" if v6 else "") + "}",
        f'map "{dest}_4{dest}_6" {dest} {{\n'
        '    "~1" 1;\n    default 0;\n}',
    ]
    return "\n\n".join(blocks)


def _country_geo(region: list[WafRegionRule],
                 custom: list[WafCustomRule]) -> str:
    """geo $lmp_waf_country from DB-IP ranges, but ONLY for countries
    some enabled rule actually references (region rules + custom
    country conditions) — the full database would bloat the config
    for no benefit. Without the GeoIP file every country is unknown
    and region/country rules simply never match."""
    codes: set[str] = set()
    for rule in region:
        if rule.enabled:
            codes.add(rule.country_code)
    for rule in custom:
        if not rule.enabled:
            continue
        for cond in parse_conditions(rule):
            if cond.get("field") != "country":
                continue
            value = str(cond.get("value", "")).upper()
            if cond.get("operator") == "equals":
                codes.add(value)
            else:  # contains: every code containing the substring
                codes.update(c for c in geoip.COUNTRIES if value in c)
    # Same nginx geo split as _geo_flag: IPv4 ranges block + IPv6
    # CIDR block, combined by a map (ranges mode rejects IPv6).
    v4: list[str] = []
    v6: list[str] = []
    for code in sorted(codes):
        for start, end in geoip.ranges_for_country(code):
            first = ipaddress.ip_address(start)
            last = ipaddress.ip_address(end)
            if first.version == 4:
                v4.append(f"    {first}-{last} {code};")
            else:
                for network in ipaddress.summarize_address_range(first, last):
                    v6.append(f"    {network} {code};")
    blocks = [
        "geo $lmp_waf_country_4 {\n    ranges;\n    default \"\";\n"
        + ("\n".join(v4) + "\n" if v4 else "") + "}",
        "geo $lmp_waf_country_6 {\n    default \"\";\n"
        + ("\n".join(v6) + "\n" if v6 else "") + "}",
        'map "$lmp_waf_country_4:$lmp_waf_country_6" $lmp_waf_country {\n'
        '    "~^([A-Z]{2}):" $1;\n'
        '    "~^:([A-Z]{2})$" $1;\n'
        '    default "";\n}',
    ]
    return "\n\n".join(blocks)


def _condition_flag(rule_id: int, index: int, cond: dict,
                    blocks: list[str]) -> str:
    """Emit the flag map/geo for one custom condition; return its var."""
    var = f"$lmp_waf_c{rule_id}_{index}"
    field, operator, value = cond["field"], cond["operator"], cond["value"]
    if field == "ip_range":
        kind, obj = parse_ip_range_value(value)
        entry = WafListEntry(kind="ip-blacklist", value=value)
        if kind == "range":
            entry.value, entry.end_value = str(obj[0]), str(obj[1])
        elif kind == "cidr":
            entry.value = str(obj)
        else:
            entry.value = str(obj)
        blocks.append(_geo_flag(var, [entry]))
        return var
    if field == "country":
        source = "$lmp_waf_country"
    elif field == "method":
        source = "$request_method"
    elif field == "ua":
        source = "$http_user_agent"
    elif field == "uri":
        source = "$request_uri"
    elif field == "param":
        # "URI parameter" condition: matched against the raw query
        # string ($args), so name and value are both matchable.
        source = "$args"
    else:  # header
        header_var = "http_" + cond["header_name"].lower().replace("-", "_")
        source = f"${header_var}"
    if operator == "equals" and field in ("country", "method"):
        # Exact string key, no regex at all.
        blocks.append(
            f"map {source} {var} {{\n"
            f'    "{value}" 1;\n'
            f"    default 0;\n}}")
    elif operator == "equals":
        blocks.append(_flag_map(source, var, [f"^(?:{_esc(value)})$"]))
    else:
        blocks.append(_flag_map(source, var, [_esc(value)]))
    return var


# Composite priority walk: (regex, action, reason) in contract order.
# Key = <enabled><ipw><ipb><uaw><uab><urlw><urlb>:<region>:<custom>:
#       <sqli><xss><cmdexec><traversal><scanner><keyword><crawl><fake>
# Regexes are BUILT from flag positions (never hand-counted dots):
# position 0 = enabled, 1..6 = the list flags in priority order.
def _flag_regex(position: int) -> str:
    return "^" + "." * position + "1"


_THREAT_ORDER = (
    "sqli", "xss", "cmdexec", "traversal",
    "scanner", "keyword", "crawl", "fake_spider",
)
_PRIORITY_WALK = [
    (r"^0", "pass", "pass"),                          # WAF disabled
    # Google verification fetcher on public home/legal GET: pass
    # before country/custom/threat rules (branding verification
    # called both pages unresponsive). Key suffix :<google_public>.
    (r":1$", "pass", "pass"),
    (_flag_regex(1), "pass", "pass"),                 # IP whitelist
    (_flag_regex(2), "403", "ip_blacklist"),          # IP blacklist
    (_flag_regex(3), "pass", "pass"),                 # UA whitelist
    (_flag_regex(4), "403", "ua_blacklist"),           # UA blacklist
    (_flag_regex(5), "pass", "pass"),                 # URL whitelist
    (_flag_regex(6), "403", "url_blacklist"),          # URL blacklist
    (r"^.......:pass:", "pass", "pass"),              # region pass
    (r"^.......:([0-9]{3}):", "$1", "region"),        # region intercept
    (r"^.......:[^:]+:([0-9]{3}):", "$1", "custom"),  # custom rule
] + [
    (r"^.......:[^:]+:[^:]+:" + "." * idx + "1", "403", reason)
    for idx, reason in enumerate(_THREAT_ORDER)
]


def _priority_maps(enabled: bool) -> tuple[str, str]:
    key = '"' + ("1" if enabled else "0") + (
        "$lmp_waf_ipw$lmp_waf_ipb$lmp_waf_uaw$lmp_waf_uab"
        "$lmp_waf_urlw$lmp_waf_urlb"
        ":$lmp_waf_region:$lmp_waf_custom:"
        "$lmp_waf_sqli$lmp_waf_xss$lmp_waf_cmdexec$lmp_waf_traversal"
        "$lmp_waf_scanner$lmp_waf_keyword$lmp_waf_crawl$lmp_waf_fake"
        ":$lmp_google_public"
        '"'
    )
    action_lines = [f"map {key} $lmp_waf_action {{"]
    reason_lines = [f"map {key} $lmp_waf_reason {{"]
    for regex, action, reason in _PRIORITY_WALK:
        action_lines.append(f'    "~{regex}" {action};')
        reason_lines.append(f'    "~{regex}" {reason};')
    action_lines.append("    default pass;")
    reason_lines.append("    default pass;")
    action_lines.append("}")
    reason_lines.append("}")
    return "\n".join(action_lines), "\n".join(reason_lines)


# ---------------------------------------------------------------------------
# Branding sub_filter (branding-flash fix, 2026-12-23)
# ---------------------------------------------------------------------------
# The static export ships the FACTORY branding in every HTML file
# (<title>, meta description, favicon, boot-splash name/logo); the
# configured branding only arrives via GET /auth/branding after the
# JS bundle loads. Crawlers and first visits therefore saw
# "License Manager Pro" — an SEO defect and a visible splash/tab
# flash. nginx sub_filter (server context, waf-server.conf) rewrites
# the factory strings to the configured branding in the HTML as it
# is served, so the first byte already carries the real name, meta,
# favicon and splash. The search strings below are byte-exact
# against a real live-config build (frontend/out/index.html,
# verified 2026-12-23); if a future frontend change alters the
# markup, the pattern simply stops matching (fail-safe: factory
# branding, exactly today's behaviour) instead of breaking.
# sub_filter_types stays the default (text/html) and sub_filter_once
# stays ON (the default): every pattern occurs exactly once in the
# shell, and the React flight payload carries only escaped copies
# that must NOT be rewritten.
#
# Safety: admin-controlled values are HTML-escaped, then every
# nginx metacharacter ($ " ; { } backslash # backtick, quotes) is
# entity-encoded, so no value can break out of the single-quoted
# sub_filter strings or inject a variable/directive — the same
# forbidden set validate_literal enforces, applied by encoding
# (a site name may legitimately contain ';' or '$'; crawlers and
# browsers decode the entities back to the exact name). The logo
# is only rewritten when it is a same-origin path or an https URL —
# never a data: URL (a stored legacy data-URL logo stays a
# client-side swap, as today).
_FACTORY_TITLE_HTML = "<title>License Manager Pro</title>"
_FACTORY_META_HTML = (
    '<meta name="description" content="'
    + DEFAULT_META_DESCRIPTION + '"/>'
)
_FACTORY_FAVICON_HTML = (
    '<link rel="icon" type="image/svg+xml" href="/logo.svg"/>'
)
# React preloads the boot-splash <img>; without this the browser
# still fetches the factory logo on every first visit.
_FACTORY_LOGO_PRELOAD_HTML = '<link rel="preload" href="/logo.svg" as="image"/>'
_FACTORY_BOOT_LOGO_HTML = '<img id="lmp-boot-logo" src="/logo.svg" alt=""/>'
_FACTORY_BOOT_NAME_HTML = (
    '<div class="lmp-boot-name" id="lmp-boot-name">LicenseManagerPro</div>'
)
_FACTORY_NAMES = {
    "site_name_fa": "لایسنس منیجر پرو",
    "site_name": "License Manager Pro",
    "site_name_en": "LicenseManagerPro",
}
# Settings keys whose change must regenerate the branding lines.
BRANDING_SETTING_KEYS = frozenset({
    "site_name", "site_name_fa", "site_name_en",
    "site_meta_description",
    "logo_url", "logo_url_light", "logo_url_dark",
})

_sub_probe_cache: tuple[bool, float] | None = None
_sub_probe_lock = threading.Lock()
_SUB_PROBE_NEGATIVE_TTL_SECONDS = 300


def _sub_module_supported() -> bool:
    """True when the installed nginx carries ngx_http_sub_module.

    Probed via ``nginx -V`` (configure arguments land on stderr)
    and cached: a positive result for the process lifetime, a
    negative one for a few minutes (nginx may be installed/upgraded
    after the backend starts). Any probe failure is fail-open —
    the branding lines are simply omitted, never a broken config.
    """
    global _sub_probe_cache
    now = time.monotonic()
    with _sub_probe_lock:
        if _sub_probe_cache is not None:
            supported, probed_at = _sub_probe_cache
            if supported or now - probed_at < _SUB_PROBE_NEGATIVE_TTL_SECONDS:
                return supported
    try:
        proc = run_command([_nginx_binary(), "-V"], timeout=5)
        text = (f"{getattr(proc, 'stdout', '') or ''}\n"
                f"{getattr(proc, 'stderr', '') or ''}")
        supported = ("ngx_http_sub_module" in text
                     or "--with-http_sub_module" in text)
    except Exception:  # noqa: BLE001 - probe must fail open
        supported = False
    with _sub_probe_lock:
        _sub_probe_cache = (supported, now)
    return supported


def _mark_sub_unsupported() -> None:
    """Forget a positive probe after nginx -t refused the branding
    lines (e.g. the module is built dynamic but not load_module'd):
    generation omits them until the negative cache expires."""
    global _sub_probe_cache
    with _sub_probe_lock:
        _sub_probe_cache = (False, time.monotonic())


def _clean_branding_text(value, limit: int) -> str:
    """Collapse all whitespace (newlines included) and cap length —
    a stored value must never span config lines."""
    return " ".join(str(value or "").split())[:limit].strip()


def _crawler_site_name(db: Session) -> str:
    """Configured name for crawlers/first paint, or "" when only
    factory defaults are set (emit nothing then). Precedence:
    site_name_fa, then a custom legacy site_name, then
    site_name_en — a value equal to its factory default counts as
    unset, mirroring GET /auth/branding."""
    for key in ("site_name_fa", "site_name", "site_name_en"):
        value = _clean_branding_text(get_setting_default(db, key, ""), 100)
        if value and value != _FACTORY_NAMES[key]:
            return value
    return ""


def _crawler_meta_description(db: Session, site_name: str) -> str:
    """Configured meta description; falls back to the custom site
    name, else "" (leave the factory tag untouched)."""
    value = _clean_branding_text(
        get_setting_default(db, "site_meta_description", ""), 160)
    if value and value != DEFAULT_META_DESCRIPTION:
        return value
    return site_name


def _safe_branding_logo(value) -> str:
    """The logo URL when it may be baked into served HTML: a
    same-origin path or an https URL with no whitespace/control or
    nginx/HTML metacharacters. Anything else (data:, http:,
    protocol-relative, relative, factory) returns ""."""
    url = str(value or "").strip()
    if not url or url in ("./logo.svg", "/logo.svg", "logo.svg"):
        return ""
    if len(url) > 2000:
        return ""
    if any(ord(ch) < 32 or ord(ch) == 127 or ch.isspace()
           or ch in "\"'<>\\;{}$#`" for ch in url):
        return ""
    if url.startswith("https://") and len(url) > len("https://"):
        return url
    if url.startswith("/") and not url.startswith("//"):
        return url
    return ""


def _crawler_logo(db: Session) -> str:
    """Light-theme logo for the served HTML, resolved in the same
    order the frontend uses in light mode (light, then dark, then
    the legacy shared logo — utils/branding.js resolveLogoUrl).
    The first configured value wins; if it is not bakeable
    (data:/http:/relative) nothing is emitted and the client-side
    swap keeps handling it, exactly as before this fix."""
    for key in ("logo_url_light", "logo_url_dark", "logo_url"):
        value = str(get_setting_default(db, key, "") or "").strip()
        if value:
            return _safe_branding_logo(value)
    return ""


_SUB_FILTER_ESCAPES = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
    "'": "&#x27;", "$": "&#36;", ";": "&#59;", "{": "&#123;",
    "}": "&#125;", "\\": "&#92;", "#": "&#35;", "`": "&#96;",
}


def _escape_sub_filter_value(text: str) -> str:
    """HTML-escape and entity-encode every character that is
    special to nginx config or to the single-quoted sub_filter
    string, in ONE pass (sequential replaces would corrupt the
    entities themselves — &quot; contains a ';'). The result can
    never terminate the string, start a variable, a comment or a
    directive; browsers/crawlers decode it back to the exact
    configured text."""
    return "".join(_SUB_FILTER_ESCAPES.get(ch, ch) for ch in text)


def branding_sub_filter_lines(db: Session) -> list[str]:
    """sub_filter lines (server context) rewriting the factory
    branding in the static HTML to the configured branding.
    Empty when nginx lacks the sub module or nothing is
    configured beyond the factory defaults."""
    if not _sub_module_supported():
        return []
    name = _crawler_site_name(db)
    meta = _crawler_meta_description(db, name)
    logo = _crawler_logo(db)
    lines: list[str] = []
    if name:
        esc_name = _escape_sub_filter_value(name)
        lines.append(
            f"sub_filter '{_FACTORY_TITLE_HTML}' "
            f"'<title>{esc_name}</title>';")
        lines.append(
            f"sub_filter '{_FACTORY_BOOT_NAME_HTML}' "
            f"'<div class=\"lmp-boot-name\" id=\"lmp-boot-name\">"
            f"{esc_name}</div>';")
    if meta:
        esc_meta = _escape_sub_filter_value(meta)
        esc_title = _escape_sub_filter_value(name or "License Manager Pro")
        lines.append(
            f"sub_filter '{_FACTORY_META_HTML}' "
            f"'<meta name=\"description\" content=\"{esc_meta}\"/>"
            f"<meta property=\"og:title\" content=\"{esc_title}\"/>"
            f"<meta property=\"og:description\" content=\"{esc_meta}\"/>"
            f"<meta name=\"twitter:card\" content=\"summary\"/>';")
    if logo:
        esc_logo = _escape_sub_filter_value(logo)
        # No type attribute: the configured logo may be PNG/JPEG —
        # browsers sniff it, exactly like branding-init.js does.
        lines.append(
            f"sub_filter '{_FACTORY_FAVICON_HTML}' "
            f"'<link rel=\"icon\" href=\"{esc_logo}\"/>';")
        lines.append(
            f"sub_filter '{_FACTORY_LOGO_PRELOAD_HTML}' "
            f"'<link rel=\"preload\" href=\"{esc_logo}\" as=\"image\"/>';")
        lines.append(
            f"sub_filter '{_FACTORY_BOOT_LOGO_HTML}' "
            f"'<img id=\"lmp-boot-logo\" src=\"{esc_logo}\" alt=\"\"/>';")
    return lines


def generate_configs(db: Session,
                     include_branding: bool = True) -> tuple[str, str]:
    """(waf-http.conf, waf-server.conf) text for the current DB state."""
    settings = load_settings(db)
    lists = {kind: active_list_entries(db, kind) for kind in LIST_KINDS}
    region = region_rules(db)
    traffic = traffic_rules(db)
    custom = custom_rules(db)
    from services import ai_bots
    branding_lines: list[str] = []
    if include_branding:
        try:
            branding_lines = branding_sub_filter_lines(db)
        except Exception:  # noqa: BLE001 - branding must fail open
            logger.exception("Branding sub_filter generation failed")
            branding_lines = []
    return _generate(settings, lists, region, traffic, custom, waf_dir(),
                     ai_block=ai_bots.block_enabled(db),
                     branding_lines=branding_lines)


def _generate(settings, lists, region, traffic, custom,
              directory: Path, ai_block: bool = True,
              branding_lines: list[str] | None = None) -> tuple[str, str]:
    blocks: list[str] = [
        "# Generated by LicenseManagerPro WAF — do not edit by hand.",
        "# Regenerated on every WAF change; manual edits are lost.",
        "",
        "log_format lmp_waf escape=json "
        '\'{"time":"$time_iso8601","ip":"$remote_addr",'
        '"method":"$request_method","uri":"$request_uri",'
        '"status":"$status","bytes":"$body_bytes_sent",'
        '"request_time":"$request_time",'
        '"upstream_time":"$upstream_response_time",'
        '"ua":"$http_user_agent","reason":"$lmp_waf_reason",'
        '"limit_status":"$limit_req_status"}\';',
        "",
        _geo_flag("$lmp_waf_ipw", lists["ip-whitelist"], loopback=True),
        _geo_flag("$lmp_waf_ipb", lists["ip-blacklist"]),
        _flag_map("$http_user_agent", "$lmp_waf_uaw",
                  [_esc(e.value) for e in lists["ua-whitelist"]]),
        _flag_map("$http_user_agent", "$lmp_waf_uab",
                  [_esc(e.value) for e in lists["ua-blacklist"]]),
        _flag_map("$request_uri", "$lmp_waf_urlw",
                  [_esc(e.value) for e in lists["url-whitelist"]]),
        _flag_map("$request_uri", "$lmp_waf_urlb",
                  [_esc(e.value) for e in lists["url-blacklist"]]),
        _country_geo(region, custom),
    ]

    # Region map: country -> pass | status | none.
    region_lines = ["map $lmp_waf_country $lmp_waf_region {"]
    for rule in region:
        if not rule.enabled:
            continue
        value = "pass" if rule.action == "pass" else str(rule.status_code)
        region_lines.append(f'    "{rule.country_code}" {value};')
    region_lines.append("    default none;")
    region_lines.append("}")
    blocks.append("\n".join(region_lines))

    # Custom rules: per-condition flags -> per-rule AND flag -> first
    # matching rule's action (positional regex over concatenated flags).
    enabled_custom = [r for r in custom if r.enabled]
    rule_flag_vars = []
    for rule in enabled_custom:
        cond_vars = [
            _condition_flag(rule.id, idx, cond, blocks)
            for idx, cond in enumerate(parse_conditions(rule))
        ]
        rule_var = f"$lmp_waf_rule_{rule.id}"
        if cond_vars:
            source = '"' + "".join(cond_vars) + '"'
            all_ones = "1" * len(cond_vars)
            blocks.append(
                f"map {source} {rule_var} {{\n"
                f'    "~^{all_ones}$" 1;\n'
                f"    default 0;\n}}")
        else:
            blocks.append(_flag_map("$request_uri", rule_var, []))
        rule_flag_vars.append(rule_var)
    if enabled_custom:
        source = '"' + "".join(rule_flag_vars) + '"'
        custom_lines = [f"map {source} $lmp_waf_custom {{"]
        for idx, rule in enumerate(enabled_custom):
            prefix = "." * idx
            custom_lines.append(
                f'    "~^{prefix}1" {rule.action_status};')
        custom_lines.append("    default none;")
        custom_lines.append("}")
        blocks.append("\n".join(custom_lines))
    else:
        blocks.append(
            "map $request_uri $lmp_waf_custom {\n    default none;\n}")

    # Threat categories. Threats apply to EVERY path including
    # /api/auth/* query strings (a login URL carrying a SQLi payload
    # is an attack, not a login); only the admin's sensitive-word
    # list is exempted on auth paths below, because a word the admin
    # chose (e.g. "admin") can legitimately appear in an auth URL,
    # while curated attack patterns cannot appear in a real one.
    cats = settings["threat_categories"]
    for category in THREAT_CATEGORIES:
        active = bool(cats.get(category))
        if category == "scanner":
            active = active and bool(settings["scan_detection"])
            patterns = (
                waf_patterns.THREAT_PATTERNS["scanner"] if active else [])
            blocks.append(_flag_map(
                "$request_uri", "$lmp_waf_scanner_uri", patterns))
            blocks.append(_flag_map(
                "$http_user_agent", "$lmp_waf_scanner_ua",
                waf_patterns.SCANNER_UA_PATTERNS if active else []))
            blocks.append(
                'map "$lmp_waf_scanner_uri$lmp_waf_scanner_ua" '
                "$lmp_waf_scanner {\n"
                '    "~1" 1;\n'
                "    default 0;\n}")
        else:
            blocks.append(_flag_map(
                "$request_uri", f"$lmp_waf_{category}",
                waf_patterns.THREAT_PATTERNS[category] if active else []))

    # Sensitive words (keyword), exempt on /api/auth/* (see above).
    # Admin move (2026-12-15): the panel itself now lives under
    # /admin, so the leading /admin segment is stripped before the
    # keyword match — otherwise a sensitive word like "admin" (the
    # documented example) would block every panel page. The rest
    # of the URI (path + query) is still matched, and /administrator
    # is not stripped (segment boundary required).
    blocks.append(_flag_map(
        "$request_uri", "$lmp_waf_auth_uri", [r"^/api/auth/"]))
    blocks.append(
        "map $request_uri $lmp_waf_keyword_uri {\n"
        '    "~^/admin(?=/|\\?|$)(.*)$" $1;\n'
        "    default $request_uri;\n}")
    words = settings["sensitive_words"]
    if words:
        combined = waf_patterns.combined_pattern([_esc(w) for w in words])
        blocks.append(
            'map "$lmp_waf_auth_uri:$lmp_waf_keyword_uri" $lmp_waf_keyword {\n'
            f'    "~*^0:.*{combined}" 1;\n'
            "    default 0;\n}")
    else:
        blocks.append(_flag_map("$request_uri", "$lmp_waf_keyword", []))

    blocks.append(_flag_map(
        "$http_user_agent", "$lmp_waf_crawl",
        waf_patterns.CRAWL_UA_PATTERNS if settings["crawl_protection"]
        else []))
    blocks.append(_flag_map(
        "$http_user_agent", "$lmp_waf_fake",
        [waf_patterns.FAKE_SPIDER_PATTERN] if settings["fake_spider"]
        else []))
    blocks.append(_flag_map(
        "$request_uri", "$lmp_waf_static",
        [waf_patterns.STATIC_PATTERN]))

    # Google branding-verification fetcher exemption, scoped to
    # GET home/legal pages only (see ai_bots.GOOGLE_FETCHERS).
    # Googlebot matches only with its genuine signature — a bare
    # "Googlebot" UA is the fake-spider spoof and must stay
    # blocked (mirrors ai_bots.is_google_fetcher / evaluate()).
    # The trailing .* before :<uri> is load-bearing: real fetcher
    # UAs continue past the token ("Google-Site-Verification/1.0",
    # "...bot.html)"), so anchoring the token directly against
    # :<uri> would never match them.
    from services import ai_bots as _ai_bots
    blocks.append(
        'map "$request_method:$http_user_agent:$uri" '
        "$lmp_google_public {\n"
        f'    "~*^GET:.*{_ai_bots.google_fetcher_ua_regex()}.*:'
        '(/|/privacy-policy/?|/terms-of-service/?)$" 1;\n'
        "    default 0;\n}")

    action_map, reason_map = _priority_maps(bool(settings["enabled"]))
    blocks.append(action_map)
    blocks.append(reason_map)

    # limit_req keys. "" = exempt: WAF off, already blocked (action
    # is not pass), IP/UA/URL whitelisted, or a static file while
    # static protection is off (the aaPanel default: CC does not
    # count JS/CSS/images). Key source concatenates the flags so one
    # anchored regex expresses the whole exemption.
    enabled = bool(settings["enabled"])
    static_exempt = not settings["static_protection"]

    def _key_map(dest: str, feature_on: bool, key_value: str,
                 extra_source: str = "", extra_regex: str = "") -> str:
        if not (enabled and feature_on):
            return (f"map $request_uri {dest} {{\n"
                    f'    default "";\n}}')
        source = (
            '"$lmp_google_public:$lmp_waf_action:$lmp_waf_ipw:'
            f'$lmp_waf_uaw:$lmp_waf_urlw:$lmp_waf_static{extra_source}"')
        # not Google-verification + pass + no whitelist + static rule
        static_part = "0" if static_exempt else "[01]"
        regex = f"^0:pass:0:0:0:{static_part}{extra_regex}"
        return (f"map {source} {dest} {{\n"
                f'    "~{regex}" {key_value};\n'
                f'    default "";\n}}')

    blocks.append(_key_map(
        "$lmp_waf_cc_key", bool(settings["cc_enabled"]),
        "$binary_remote_addr"))
    # Waiting room: ONE shared bucket (constant key) = a global rate
    # cap; excess requests queue in limit_req (no nodelay) instead of
    # being rejected outright, up to the burst.
    blocks.append(_key_map(
        "$lmp_waf_wait_key", bool(settings["waiting_room"]),
        "lmp-waf-waiting"))
    enabled_traffic = [r for r in traffic if r.enabled]
    for rule in enabled_traffic:
        blocks.append(_key_map(
            f"$lmp_waf_traffic_{rule.id}_key", True,
            "$binary_remote_addr",
            extra_source=":$request_uri",
            extra_regex=":" + _esc(rule.url_pattern)))

    blocks.append(
        f"limit_req_zone $lmp_waf_cc_key zone=lmp_waf_cc:10m "
        f"rate={settings['cc_rate_per_sec']}r/s;")
    blocks.append(
        f"limit_req_zone $lmp_waf_wait_key zone=lmp_waf_wait:1m "
        f"rate={settings['waiting_room_rate_per_sec']}r/s;")
    for rule in enabled_traffic:
        blocks.append(
            f"limit_req_zone $lmp_waf_traffic_{rule.id}_key "
            f"zone=lmp_waf_traffic_{rule.id}:10m "
            f"rate={rule.rate_per_sec}r/s;")

    # Anti-AI-scraping (2026-12-16): known AI crawler UAs are 403 at
    # nginx so the static HTML/design is covered, not just the API.
    # /robots.txt + the TDM file stay readable (the rules themselves).
    # Independent of the WAF enabled switch; governed by the SEO
    # panel toggle «مسدودسازی ربات‌های هوش مصنوعی» (default ON).
    # Suspicious generic scrapers (not Googlebot/Bingbot, not AI —
    # those are blocked outright) are rate-limited 30/min/IP.
    if ai_block:
        from services import ai_bots
        ai_names = "|".join(re.escape(n) for n in ai_bots.AI_CRAWLERS)
        seo_names = "|".join(re.escape(n) for n in (
            ai_bots.SEO_CRAWLERS + ai_bots.GOOGLE_FETCHERS))
        suspicious = "|".join(
            re.escape(f) for f in ai_bots.SUSPICIOUS_UA_FRAGMENTS)
        blocks.append(
            'map "$http_user_agent:$uri" $lmp_ai_block {\n'
            f'    "~*({ai_names}):(?!/robots\\.txt$'
            '|/\\.well-known/tdmrep\\.json$)" 1;\n'
            '    default 0;\n}')
        blocks.append(
            'map $http_user_agent $lmp_scraper_key {\n'
            f'    "~*({seo_names}|{ai_names})" "";\n'
            f'    "~*({suspicious})" $binary_remote_addr;\n'
            '    default "";\n}')
        blocks.append(
            "limit_req_zone $lmp_scraper_key zone=lmp_scraper:10m "
            "rate=30r/m;")

    http_conf = "\n\n".join(blocks) + "\n"

    # --- server context ---
    log_path = (directory / "waf-access.log").as_posix()
    server_lines = [
        "# Generated by LicenseManagerPro WAF — do not edit by hand.",
        f"access_log {log_path} lmp_waf;",
    ]
    if branding_lines:
        # Branding sub_filter (see branding_sub_filter_lines):
        # server context, inherited by every location that does not
        # define its own sub_filter. Default sub_filter_types
        # (text/html) and sub_filter_once (on) are deliberate.
        server_lines.append(
            "# Configured branding in the static HTML (crawlers + "
            "first visit).")
        server_lines.extend(branding_lines)
    if ai_block:
        server_lines.append(
            'if ($lmp_ai_block = "1") { return 403; }')
    for status in (200, 403, 404, 444, 502, 503):
        server_lines.append(
            f'if ($lmp_waf_action = "{status}") {{ return {status}; }}')
    if enabled or ai_block:
        limit_lines = []
        if ai_block:
            limit_lines.append(
                "limit_req zone=lmp_scraper burst=10 nodelay;")
        if enabled and settings["cc_enabled"]:
            burst = settings["cc_burst"]
            burst_part = f" burst={burst}" if burst else ""
            limit_lines.append(
                f"limit_req zone=lmp_waf_cc{burst_part} nodelay;")
        if enabled and settings["waiting_room"]:
            burst = max(settings["waiting_room_rate_per_sec"], 10)
            limit_lines.append(
                f"limit_req zone=lmp_waf_wait burst={burst};")
        for rule in (enabled_traffic if enabled else []):
            # burst = one second of rate, nodelay: smooths a page's
            # parallel requests without allowing a sustained excess.
            limit_lines.append(
                f"limit_req zone=lmp_waf_traffic_{rule.id} "
                f"burst={rule.rate_per_sec} nodelay;")
        if limit_lines:
            # ONE limit_req_status per server block (nginx limit):
            # CC status wins, else waiting-room/traffic status.
            if enabled and settings["cc_enabled"]:
                status = settings["cc_status"]
            elif enabled and enabled_traffic:
                status = enabled_traffic[0].action_status
            elif ai_block:
                status = 429
            else:
                status = 503
            server_lines.append(f"limit_req_status {status};")
            server_lines.extend(limit_lines)

    # Suspicious-IP challenge locations (2026-12-14). Defined
    # unconditionally so the vhost's auth_request/error_page always
    # resolve. auth_request does not expand variables in its URI
    # (proven against real nginx 1.28), so the vhost always calls
    # the fixed check location and the BACKEND decides eligibility
    # (HTML navigation? feature on? whitelisted? cookie? suspicious?)
    # with an early 204 for non-HTML requests. The check location is internal
    # and carries the shared secret only nginx knows, so a direct
    # caller cannot spoof X-Real-IP to probe verdicts. Fail-open:
    # if the backend is down, the vhost error_page sends the visitor
    # to @lmp_waf_challenge_failopen, which serves the SPA exactly
    # like location / — the site never goes down for this feature.
    from services import waf_challenge

    secret = waf_challenge.check_secret()
    server_lines.extend([
        "",
        "location = /__lmp_waf_challenge_check {",
        "    internal;",
        "    proxy_pass http://127.0.0.1:8000/api/waf/challenge/check;",
        "    proxy_http_version 1.1;",
        "    proxy_pass_request_body off;",
        '    proxy_set_header Content-Length "";',
        "    proxy_set_header Host $host;",
        "    proxy_set_header X-Real-IP $remote_addr;",
        "    proxy_set_header X-Original-URI $request_uri;",
        "    proxy_set_header X-Original-Method $request_method;",
        "    proxy_set_header Accept $http_accept;",
        "    proxy_set_header User-Agent $http_user_agent;",
        "    proxy_set_header Cookie $http_cookie;",
        f"    proxy_set_header X-LMP-Challenge-Secret {secret};",
        "    proxy_connect_timeout 2s;",
        "    proxy_read_timeout 3s;",
        # Fail-open (proven on real nginx 1.28): an auth_request
        # upstream error is NOT caught by the vhost error_page, so
        # intercept it here and answer 204 (allow). Only 5xx is
        # intercepted; the backend 401 verdict passes through.
        "    proxy_intercept_errors on;",
        "    error_page 500 502 503 504 = @lmp_waf_challenge_allow;",
        "    proxy_hide_header Server;",
        "    proxy_hide_header X-Powered-By;",
        "}",
        "location @lmp_waf_challenge_allow {",
        "    return 204;",
        "}",
        "location @lmp_waf_challenge {",
        # Named locations reject a URI part in proxy_pass (proven
        # against real nginx 1.28); rewrite to the page path first.
        "    rewrite ^ /api/waf/challenge/page break;",
        "    proxy_pass http://127.0.0.1:8000;",
        "    proxy_http_version 1.1;",
        "    proxy_set_header Host $host;",
        "    proxy_set_header X-Real-IP $remote_addr;",
        "    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
        "    proxy_set_header X-Forwarded-Proto $scheme;",
        "    proxy_set_header X-Original-URI $request_uri;",
        "    proxy_set_header User-Agent $http_user_agent;",
        "    proxy_set_header Accept-Language $http_accept_language;",
        "    proxy_set_header Cookie $http_cookie;",
        "    proxy_hide_header Server;",
        "    proxy_hide_header X-Powered-By;",
        "}",
        "location @lmp_waf_challenge_failopen {",
        # Trailing-slash static routes: strip internally or the
        # directory hit 403s (no index.html) — OAuth callback fix.
        "    rewrite ^(.+)/$ $1 break;",
        # File Manager round: site-root files (e.g. a domain-
        # verification .txt) must serve even fail-open.
        "    try_files $uri $uri.html $uri/index.html @lmp_site_root;",
        '    add_header X-Frame-Options "DENY" always;',
        '    add_header X-Content-Type-Options "nosniff" always;',
        '    add_header Referrer-Policy "no-referrer" always;',
        "    add_header Permissions-Policy"
        ' "camera=(), microphone=(), geolocation=()" always;',
        "    add_header Content-Security-Policy \"default-src 'self';"
        " script-src 'self' 'unsafe-inline' https://telegram.org https://www.googletagmanager.com https://*.clarity.ms;"
        " style-src 'self' 'unsafe-inline';"
        " img-src 'self' data: blob: https://telegram.org https://www.google-analytics.com https://www.googletagmanager.com;"
        " media-src 'self' blob:;"
        " font-src 'self' data:; connect-src 'self' https: wss:;"
        " frame-src 'self' https://oauth.telegram.org https://www.googletagmanager.com;"
        " object-src 'none'; base-uri 'self';"
        ' frame-ancestors \'none\'" always;',
        "}",
    ])
    server_conf = "\n".join(server_lines) + "\n"
    return http_conf, server_conf


# ---------------------------------------------------------------------------
# Apply: write candidate -> nginx -t -> reload, rollback byte-for-byte
# ---------------------------------------------------------------------------

def _nginx_binary() -> str:
    return shutil.which("nginx") or "/usr/sbin/nginx"


def _write_atomic(path: Path, content: bytes) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(content)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def _restore(path: Path, previous: bytes | None) -> None:
    try:
        if previous is None:
            path.unlink(missing_ok=True)
        else:
            _write_atomic(path, previous)
    except OSError:
        logger.exception("WAF rollback could not restore %s", path)


def apply_config(db: Session, runner=None) -> dict:
    """Generate + install the nginx config. Returns {ok, error}.

    The DB change that triggered this is kept even on failure; the
    previous live config files are restored byte-for-byte and nginx
    keeps serving them. ``runner`` is injectable for tests and must
    match services.command_runner.run_command's signature.
    """
    run = runner if runner is not None else run_command
    directory = waf_dir()
    http_path = directory / "waf-http.conf"
    server_path = directory / "waf-server.conf"
    result: dict = {"ok": False, "error": None}
    previous: dict[Path, bytes | None] = {}
    try:
        directory.mkdir(parents=True, exist_ok=True)
        for path in (http_path, server_path):
            previous[path] = path.read_bytes() if path.exists() else None
        # Branding sub_filter lines are fail-open decoration: if
        # nginx -t refuses a config that carries them (module built
        # dynamic but not loaded, despite the -V probe), regenerate
        # WITHOUT them and apply that — a branding problem must
        # never block a WAF change or take the site down.
        for include_branding in (True, False):
            http_conf, server_conf = generate_configs(
                db, include_branding=include_branding)
            _write_atomic(http_path, http_conf.encode("utf-8"))
            _write_atomic(server_path, server_conf.encode("utf-8"))
            try:
                run([_nginx_binary(), "-t"], timeout=15, sudo=True)
            except CommandError:
                if include_branding and "sub_filter" in server_conf:
                    logger.warning(
                        "nginx -t refused the branding sub_filter "
                        "lines; retrying without them")
                    _mark_sub_unsupported()
                    continue
                raise
            break
        run(["systemctl", "reload", "nginx"], timeout=15, sudo=True)
        result = {"ok": True, "error": None}
    except CommandError as exc:
        # nginx -t or reload refused: put the previous files back so
        # disk and the running nginx agree again. If the reload was
        # the failing step, nginx still runs the old config, so no
        # second reload is needed (or safe to assume).
        for path, content in previous.items():
            _restore(path, content)
        detail = (exc.stderr or "").strip()[-400:]
        result = {"ok": False,
                  "error": f"{exc}" + (f": {detail}" if detail else "")}
        logger.warning("WAF apply failed, rolled back: %s", result["error"])
    except Exception as exc:  # noqa: BLE001 - apply must report, not raise
        for path, content in previous.items():
            _restore(path, content)
        result = {"ok": False, "error": f"{type(exc).__name__}: {exc}"[:500]}
        logger.exception("WAF apply failed unexpectedly, rolled back")
    _save_last_apply(db, result)
    return result


# Debounced regeneration after a branding change (settings PUT /
# logo upload). The Settings UI saves the branding keys with
# sequential PUTs, so applying on every key would reload nginx
# half a dozen times per save; instead each change re-arms a
# trailing timer and one apply runs ~2s after the last key.
_branding_apply_timer: threading.Timer | None = None
_branding_apply_lock = threading.Lock()
BRANDING_APPLY_DEBOUNCE_SECONDS = 2.0


def _apply_branding_config() -> None:
    """Timer body: regenerate + apply, fail-open (the next WAF
    apply / startup sync regenerates anyway)."""
    try:
        from database import SessionLocal

        db = SessionLocal()
        try:
            apply_config(db)
        finally:
            db.close()
    except Exception:  # noqa: BLE001 - branding apply must fail open
        logger.exception("Branding config regeneration failed")


def schedule_branding_apply(
        delay: float = BRANDING_APPLY_DEBOUNCE_SECONDS) -> bool:
    """Coalesce branding changes into one trailing apply_config.
    Returns False (no-op) under pytest, like start_waf_worker."""
    global _branding_apply_timer
    if "PYTEST_CURRENT_TEST" in os.environ:
        return False
    with _branding_apply_lock:
        if _branding_apply_timer is not None:
            _branding_apply_timer.cancel()
        _branding_apply_timer = threading.Timer(
            delay, _apply_branding_config)
        _branding_apply_timer.daemon = True
        _branding_apply_timer.start()
    return True


# ---------------------------------------------------------------------------
# Access log parsing + analytics
# ---------------------------------------------------------------------------

def log_path() -> Path:
    return waf_dir() / "waf-access.log"


def _parse_time(value) -> int | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp())


def _to_int(value, default=0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def _to_float(value, default=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def parse_log_text(text: str) -> list[dict]:
    """Parse lmp_waf JSON lines; malformed lines are skipped."""
    entries = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            raw = json.loads(line)
        except ValueError:
            continue
        if not isinstance(raw, dict):
            continue
        ts = _parse_time(raw.get("time"))
        if ts is None:
            continue
        entries.append({
            "ts": ts,
            "ip": str(raw.get("ip") or ""),
            "method": str(raw.get("method") or ""),
            "uri": str(raw.get("uri") or ""),
            "status": _to_int(raw.get("status")),
            "bytes": _to_int(raw.get("bytes")),
            "request_time": _to_float(raw.get("request_time")),
            "upstream_time": _to_float(raw.get("upstream_time")),
            "ua": str(raw.get("ua") or ""),
            "reason": str(raw.get("reason") or "pass"),
            "limit_status": str(raw.get("limit_status") or ""),
        })
    return entries


def read_log_entries() -> list[dict]:
    """Tail-capped log read (last LOG_TAIL_BYTES), oldest first."""
    path = log_path()
    try:
        size = path.stat().st_size
        with path.open("rb") as fh:
            if size > LOG_TAIL_BYTES:
                fh.seek(size - LOG_TAIL_BYTES)
                fh.readline()  # drop the partial first line
            data = fh.read()
    except OSError:
        return []
    return parse_log_text(data.decode("utf-8", errors="replace"))


def is_blocked(entry: dict) -> bool:
    return (entry["reason"] != "pass"
            or entry["limit_status"].startswith("REJECTED"))


def blocked_reason(entry: dict) -> str:
    """Display reason: limit_req rejections log reason=pass (the
    composite map passed them), so they surface as cc/traffic via the
    limit status. Which zone rejected is not in the log; traffic-rule
    attribution happens in traffic_hits(), everything else is cc."""
    if entry["reason"] != "pass":
        return entry["reason"]
    if entry["limit_status"].startswith("REJECTED"):
        return "cc"
    return "pass"


def _local_day_range(day) -> tuple[int, int]:
    tz = datetime.now().astimezone().tzinfo
    start = datetime(day.year, day.month, day.day, tzinfo=tz)
    return int(start.timestamp()), int((start + timedelta(days=1)).timestamp())


def resolve_date(value: str | None) -> tuple[int, int, str]:
    """today|yesterday|YYYY-MM-DD -> (start_epoch, end_epoch, label)
    in server-local time."""
    today = datetime.now().astimezone().date()
    if value in (None, "", "today"):
        day = today
    elif value == "yesterday":
        day = today - timedelta(days=1)
    else:
        try:
            day = datetime.strptime(value, "%Y-%m-%d").date()
        except (ValueError, TypeError):
            raise WafValidationError(
                "date must be today, yesterday or YYYY-MM-DD")
    start, end = _local_day_range(day)
    return start, end, day.isoformat()


def _in_range(entries, start, end):
    return [e for e in entries if start <= e["ts"] < end]


def _country_cache():
    cache: dict[str, str | None] = {}

    def lookup(ip: str):
        if ip not in cache:
            cache[ip] = geoip.lookup(ip)
        return cache[ip]

    return lookup


_CLIENT_RULES = [
    ("Edge", ("edg/", "edge/")),
    ("Chrome", ("chrome/", "chromium/")),
    ("Firefox", ("firefox/",)),
    ("Safari", ("safari/",)),
    ("Opera", ("opr/", "opera")),
    ("curl", ("curl/",)),
    ("Bot", ("bot", "spider", "crawler", "slurp")),
]


def classify_client(ua: str) -> str:
    lowered = (ua or "").lower()
    if not lowered:
        return "Unknown"
    for name, needles in _CLIENT_RULES:
        if any(needle in lowered for needle in needles):
            return name
    if (waf_patterns.scanner_ua_matches(ua)
            or waf_patterns.crawl_ua_matches(ua)):
        return "Bot"
    return "Other"


def blockade(entries, type_: str = "interception", search: str = "",
             date: str = "all", page: int = 1, per_page: int = 10) -> dict:
    """Blockade list. type: interception = every block; ip_block =
    IP-blacklist blocks; rule_hit = custom + limit_req (cc/traffic)
    blocks. Newest first."""
    if type_ not in ("interception", "ip_block", "rule_hit"):
        raise WafValidationError(
            "type must be interception, ip_block or rule_hit")
    if date in (None, "", "all"):
        selected = entries
    else:
        start, end, _ = resolve_date(date)
        selected = _in_range(entries, start, end)
    rows = []
    for entry in selected:
        if not is_blocked(entry):
            continue
        reason = blocked_reason(entry)
        if type_ == "ip_block" and reason != "ip_blacklist":
            continue
        if type_ == "rule_hit" and reason not in ("custom", "cc", "traffic"):
            continue
        rows.append((entry, reason))
    if search:
        needle = search.lower()
        rows = [(e, r) for e, r in rows
                if needle in e["ip"].lower()
                or needle in e["uri"].lower()
                or needle in e["ua"].lower()
                or needle in r]
    rows.sort(key=lambda pair: pair[0]["ts"], reverse=True)
    total = len(rows)
    page = max(1, page)
    per_page = min(200, max(1, per_page))
    window = rows[(page - 1) * per_page: page * per_page]
    country = _country_cache()
    return {
        "items": [{
            "time": e["ts"],
            "ip": e["ip"],
            "country_code": country(e["ip"]),
            "method": e["method"],
            "url": e["uri"],
            "status": e["status"],
            "reason": r,
            "ua": e["ua"],
        } for e, r in window],
        "total": total,
    }


def overview(entries, date: str = "today") -> dict:
    start, end, _ = resolve_date(date)
    day = _in_range(entries, start, end)
    prev = _in_range(entries, start - (end - start), start)
    blocked = [e for e in day if is_blocked(e)]
    trend = []
    hourly_traffic = []
    for hour in range(24):
        h_start = start + hour * 3600
        bucket = [e for e in day if h_start <= e["ts"] < h_start + 3600]
        trend.append({
            "time": h_start,
            "total": len(bucket),
            "blocked": sum(1 for e in bucket if is_blocked(e)),
            "traffic_bytes": sum(e["bytes"] for e in bucket),
            "ip_count": len({e["ip"] for e in bucket}),
        })
        hourly_traffic.append({
            "hour": hour,
            "bytes": sum(e["bytes"] for e in bucket),
        })
    clients = Counter(classify_client(e["ua"]) for e in day)
    status_codes = Counter(e["status"] for e in day)
    country = _country_cache()
    per_ip_blocks = Counter(e["ip"] for e in blocked)
    per_ip_bytes = Counter()
    for e in day:
        per_ip_bytes[e["ip"]] += e["bytes"]
    ranking = [{
        "ip": ip,
        "country_code": country(ip),
        "blocks": count,
        "traffic_bytes": per_ip_bytes.get(ip, 0),
    } for ip, count in per_ip_blocks.most_common(10)]
    return {
        "requests": len(day),
        "malicious": len(blocked),
        "requests_prev": len(prev),
        "malicious_prev": sum(1 for e in prev if is_blocked(e)),
        "trend": trend,
        "hourly_traffic": hourly_traffic,
        "clients": [{"name": name, "count": count}
                    for name, count in clients.most_common()],
        "status_codes": [{"code": code, "count": count}
                         for code, count in sorted(status_codes.items())],
        "blocked_ranking": ranking,
    }


def realtime(entries, now: int | None = None) -> dict:
    """Last 5 minutes in 10s buckets (30 points, zeros when no log)."""
    now = int(time.time()) if now is None else now
    bucket_start = now - (now % 10) - 29 * 10
    qps, traffic, latency = [], [], []
    for idx in range(30):
        start = bucket_start + idx * 10
        bucket = [e for e in entries if start <= e["ts"] < start + 10]
        qps.append({"t": start, "v": round(len(bucket) / 10, 2)})
        traffic.append({
            "t": start,
            "v": round(sum(e["bytes"] for e in bucket) * 8 / 10 / 1000, 2),
        })
        latency.append({
            "t": start,
            "v": round(
                sum(e["request_time"] for e in bucket) / len(bucket) * 1000, 2)
            if bucket else 0,
        })
    return {"qps": qps, "traffic_kbps": traffic, "latency_ms": latency}


def attack_map(entries, now: int | None = None) -> dict:
    now = int(time.time()) if now is None else now
    today_start, today_end, _ = resolve_date("today")
    today = _in_range(entries, today_start, today_end)
    country = _country_cache()
    per_country: dict[str, dict] = {}
    for e in today:
        code = country(e["ip"])
        if not code:
            continue
        slot = per_country.setdefault(code, {"code": code, "blocks": 0,
                                             "requests": 0})
        slot["requests"] += 1
        if is_blocked(e):
            slot["blocks"] += 1
    attackers: dict[str, dict] = {}
    for e in entries:
        if not is_blocked(e):
            continue
        slot = attackers.setdefault(e["ip"], {
            "ip": e["ip"], "country_code": country(e["ip"]), "hits": 0,
            "last_time": 0, "last_url": "", "reason": blocked_reason(e),
        })
        slot["hits"] += 1
        if e["ts"] >= slot["last_time"]:
            slot["last_time"] = e["ts"]
            slot["last_url"] = e["uri"]
            slot["reason"] = blocked_reason(e)
    blocked_7d = []
    today_date = datetime.now().astimezone().date()
    for offset in range(6, -1, -1):
        day = today_date - timedelta(days=offset)
        start, end = _local_day_range(day)
        blocked_7d.append({
            "date": day.isoformat(),
            "count": sum(1 for e in _in_range(entries, start, end)
                         if is_blocked(e)),
        })
    block_types = Counter(blocked_reason(e) for e in entries if is_blocked(e))
    return {
        "countries": sorted(per_country.values(),
                            key=lambda c: -c["blocks"]),
        "top_attackers": sorted(attackers.values(),
                                key=lambda a: -a["hits"])[:10],
        "totals": {
            "requests_today": len(today),
            "malicious_today": sum(1 for e in today if is_blocked(e)),
            "total_blocks": sum(1 for e in entries if is_blocked(e)),
            "blocks_today": sum(1 for e in today if is_blocked(e)),
        },
        "blocked_7d": blocked_7d,
        "block_types": [{"reason": r, "count": c}
                        for r, c in block_types.most_common()],
        "qps_now": round(
            sum(1 for e in entries if now - 10 < e["ts"] <= now) / 10, 2),
    }


def report(entries, date: str | None = None,
           from_date: str | None = None, to_date: str | None = None) -> dict:
    if from_date or to_date:
        if not (from_date and to_date):
            raise WafValidationError("from and to must be given together")
        start, _, _ = resolve_date(from_date)
        _, end, _ = resolve_date(to_date)
        if end <= start:
            raise WafValidationError("to must not be before from")
    else:
        start, end, _ = resolve_date(date or "today")
    selected = _in_range(entries, start, end)
    blocked = [e for e in selected if is_blocked(e)]
    total_blocked = len(blocked)
    country = _country_cache()

    def ratio(count):
        return round(count / total_blocked, 4) if total_blocked else 0

    ip_attacks = Counter(e["ip"] for e in blocked)
    uri_attacks = Counter(e["uri"].split("?", 1)[0] for e in blocked)
    types = Counter(blocked_reason(e) for e in blocked)
    leaderboard = Counter(
        code for code in (country(e["ip"]) for e in blocked) if code)
    return {
        "ip_report": [{
            "ip": ip, "country_code": country(ip), "attacks": count,
            "ratio": ratio(count),
        } for ip, count in ip_attacks.most_common(20)],
        "uri_report": [{
            "uri": uri, "attacks": count, "ratio": ratio(count),
        } for uri, count in uri_attacks.most_common(20)],
        "types": [{"reason": r, "count": c} for r, c in types.most_common()],
        "leaderboard": [{"country_code": code, "count": count}
                        for code, count in leaderboard.most_common(20)],
    }


# ---------------------------------------------------------------------------
# Hits derivation (custom / traffic) from the log
# ---------------------------------------------------------------------------

def _ip_matches_entry(ip_text: str, entry: WafListEntry) -> bool:
    try:
        addr = ipaddress.ip_address((ip_text or "").strip())
    except ValueError:
        return False
    if addr.version == 6 and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    try:
        if entry.end_value:
            start = ipaddress.ip_address(entry.value)
            end = ipaddress.ip_address(entry.end_value)
            return (start.version == addr.version
                    and int(start) <= int(addr) <= int(end))
        if "/" in entry.value:
            network = ipaddress.ip_network(entry.value)
            return addr.version == network.version and addr in network
        return addr == ipaddress.ip_address(entry.value)
    except ValueError:
        return False


def _condition_matches(cond: dict, ip: str, method: str, uri: str,
                       ua: str, headers: dict | None,
                       country_code: str | None) -> bool:
    field, operator, value = cond["field"], cond["operator"], cond["value"]
    if field == "ip_range":
        probe = WafListEntry(kind="ip-blacklist", value=value)
        kind, obj = parse_ip_range_value(value)
        if kind == "range":
            probe.value, probe.end_value = str(obj[0]), str(obj[1])
        else:
            probe.value = str(obj)
        return _ip_matches_entry(ip, probe)
    if field == "country":
        actual = country_code or ""
    elif field == "method":
        actual = method or ""
    elif field == "ua":
        actual = ua or ""
    elif field == "uri":
        actual = uri or ""
    elif field == "param":
        actual = uri.split("?", 1)[1] if "?" in (uri or "") else ""
    else:  # header
        if headers is None:
            # Headers are not in the access log; a logged custom block
            # DID match its header condition in nginx, so derivation
            # treats it as matched (documented approximation).
            return True
        actual = ""
        for name, val in headers.items():
            if name.lower() == cond["header_name"].lower():
                actual = val
                break
    if operator == "equals":
        return actual.lower() == value.lower()
    return value.lower() in actual.lower()


def custom_hits(db: Session, entries) -> dict[int, int]:
    """Per-rule hit counts derived from reason=custom log lines:
    first enabled rule whose conditions match the logged fields."""
    rules = [r for r in custom_rules(db) if r.enabled]
    hits = {r.id: 0 for r in rules}
    if not rules:
        return hits
    country = _country_cache()
    for entry in entries:
        if entry["reason"] != "custom":
            continue
        for rule in rules:
            if all(_condition_matches(
                    cond, entry["ip"], entry["method"], entry["uri"],
                    entry["ua"], None, country(entry["ip"]))
                   for cond in parse_conditions(rule)):
                hits[rule.id] += 1
                break
    return hits


def traffic_hits(db: Session, entries) -> dict[int, int]:
    """Per-rule hit counts: limit_req rejections whose URI starts
    with the rule prefix (first matching enabled rule). CC rejections
    on the same URI are indistinguishable in the log — documented
    approximation."""
    rules = [r for r in traffic_rules(db) if r.enabled]
    hits = {r.id: 0 for r in rules}
    for entry in entries:
        if not entry["limit_status"].startswith("REJECTED"):
            continue
        path = entry["uri"].split("?", 1)[0]
        for rule in rules:
            if path.startswith(rule.url_pattern):
                hits[rule.id] += 1
                break
    return hits


# ---------------------------------------------------------------------------
# Python-side evaluation (simulate) — mirrors the nginx priority walk.
# CC/traffic rate limiting is NOT simulated (it is rate state, not a
# per-request rule); simulate answers the rule question only.
# ---------------------------------------------------------------------------

def evaluate(db: Session, ip: str, method: str, uri: str, ua: str,
             headers: dict | None = None) -> dict:
    settings = load_settings(db)
    if not settings["enabled"]:
        return {"blocked": False, "reason": "pass", "action": "pass"}

    def blocked(reason, action="403"):
        return {"blocked": True, "reason": reason, "action": action}

    def passed():
        return {"blocked": False, "reason": "pass", "action": "pass"}

    # Google verification fetcher on public home/legal GET passes
    # before country/custom/threat rules (mirrors nginx priority).
    from services import ai_bots
    if method.upper() == "GET" and ai_bots.is_google_verification_request(
            ua, uri):
        return passed()
    # Loopback is always whitelisted (generator emits it first).
    if ip in ("127.0.0.1", "::1"):
        return passed()
    if any(_ip_matches_entry(ip, e)
           for e in active_list_entries(db, "ip-whitelist")):
        return passed()
    if any(_ip_matches_entry(ip, e)
           for e in active_list_entries(db, "ip-blacklist")):
        return blocked("ip_blacklist")
    ua_lower = (ua or "").lower()
    if any(e.value.lower() in ua_lower
           for e in active_list_entries(db, "ua-whitelist")):
        return passed()
    if any(e.value.lower() in ua_lower
           for e in active_list_entries(db, "ua-blacklist")):
        return blocked("ua_blacklist")
    uri_lower = (uri or "").lower()
    if any(e.value.lower() in uri_lower
           for e in active_list_entries(db, "url-whitelist")):
        return passed()
    if any(e.value.lower() in uri_lower
           for e in active_list_entries(db, "url-blacklist")):
        return blocked("url_blacklist")

    country_code = geoip.lookup(ip)
    if country_code:
        for rule in region_rules(db):
            if rule.enabled and rule.country_code == country_code:
                if rule.action == "pass":
                    return passed()
                return blocked("region", str(rule.status_code))
    for rule in custom_rules(db):
        if not rule.enabled:
            continue
        if all(_condition_matches(cond, ip, method, uri, ua, headers,
                                  country_code)
               for cond in parse_conditions(rule)):
            return blocked("custom", str(rule.action_status))

    cats = settings["threat_categories"]
    for category in THREAT_CATEGORIES:
        if not cats.get(category):
            continue
        if category == "scanner":
            if not settings["scan_detection"]:
                continue
            if (waf_patterns.threat_matches("scanner", uri)
                    or waf_patterns.scanner_ua_matches(ua)):
                return blocked("scanner")
        elif waf_patterns.threat_matches(category, uri):
            return blocked(category)
    # Sensitive words: exempt on /api/auth/* exactly like the
    # generated config (see _generate), and the leading /admin
    # panel segment is stripped before matching (admin move).
    if not uri.startswith("/api/auth/"):
        keyword_uri = re.sub(r"^/admin(?=/|\?|$)", "", uri_lower)
        if any(word.lower() in keyword_uri
               for word in settings["sensitive_words"]):
            return blocked("keyword")
    if settings["crawl_protection"] and waf_patterns.crawl_ua_matches(ua):
        return blocked("crawl")
    if settings["fake_spider"] and waf_patterns.fake_spider_matches(ua):
        return blocked("fake_spider")
    return passed()


def simulate(db: Session) -> dict:
    results = []
    for sample in waf_patterns.SIMULATE_SAMPLES:
        outcome = evaluate(db, sample["ip"], sample["method"],
                           sample["uri"], sample["ua"])
        results.append({
            "name": sample["name"],
            "blocked": outcome["blocked"],
            "reason": outcome["reason"],
        })
    return {"results": results}


# ---------------------------------------------------------------------------
# Export / import / restore defaults
# ---------------------------------------------------------------------------

def export_config(db: Session) -> dict:
    return {
        "settings": load_settings(db),
        "lists": {
            kind: [{
                "value": e.value,
                "end_value": e.end_value,
                "remarks": e.remarks,
            } for e in list_entries(db, kind)
                if e.expires_at is None]  # temp bans are not config
            for kind in LIST_KINDS
        },
        "region": [{
            "country_code": r.country_code, "enabled": bool(r.enabled),
            "status_code": r.status_code, "action": r.action,
        } for r in region_rules(db)],
        "traffic": [{
            "name": r.name, "url_pattern": r.url_pattern,
            "rate_per_sec": r.rate_per_sec,
            "action_status": r.action_status, "enabled": bool(r.enabled),
        } for r in traffic_rules(db)],
        "custom": [{
            "name": r.name, "enabled": bool(r.enabled),
            "conditions": parse_conditions(r),
            "action_status": r.action_status,
        } for r in custom_rules(db)],
    }


def import_config(db: Session, config) -> None:
    """Validate EVERYTHING first, then replace the whole WAF config.
    Raises WafValidationError without touching the DB on bad input."""
    if not isinstance(config, dict):
        raise WafValidationError("config must be an object")
    unknown = set(config) - {"settings", "lists", "region", "traffic",
                             "custom"}
    if unknown:
        raise WafValidationError(
            f"unknown config sections: {', '.join(sorted(unknown))}")
    settings = validate_settings_partial(
        config.get("settings") or {},
        json.loads(json.dumps(DEFAULT_SETTINGS)))
    lists_in = config.get("lists") or {}
    if not isinstance(lists_in, dict):
        raise WafValidationError("lists must be an object")
    unknown_kinds = set(lists_in) - set(LIST_KINDS)
    if unknown_kinds:
        raise WafValidationError(
            f"unknown list kinds: {', '.join(sorted(unknown_kinds))}")
    cleaned_lists: dict[str, list[dict]] = {}
    for kind in LIST_KINDS:
        items = lists_in.get(kind) or []
        if not isinstance(items, list) or len(items) > MAX_LIST_ENTRIES_PER_KIND:
            raise WafValidationError(f"lists.{kind} must be a list")
        cleaned = []
        seen = set()
        for item in items:
            if not isinstance(item, dict):
                raise WafValidationError(f"lists.{kind} items must be objects")
            entry = validate_list_entry(
                kind, item.get("value"), item.get("end_value"),
                item.get("remarks"))
            key = (entry["value"], entry["end_value"])
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(entry)
        cleaned_lists[kind] = cleaned
    region_in = config.get("region") or []
    traffic_in = config.get("traffic") or []
    custom_in = config.get("custom") or []
    for name, items in (("region", region_in), ("traffic", traffic_in),
                        ("custom", custom_in)):
        if not isinstance(items, list) or len(items) > 1000:
            raise WafValidationError(f"{name} must be a list")
    cleaned_region = [validate_region(item) for item in region_in]
    if len({r["country_code"] for r in cleaned_region}) != len(cleaned_region):
        raise WafValidationError("duplicate country_code in region rules")
    cleaned_traffic = [validate_traffic(item) for item in traffic_in]
    cleaned_custom = [validate_custom(item) for item in custom_in]

    # All valid: replace.
    db.query(WafListEntry).delete()
    db.query(WafRegionRule).delete()
    db.query(WafTrafficRule).delete()
    db.query(WafCustomRule).delete()
    for kind, items in cleaned_lists.items():
        for entry in items:
            db.add(WafListEntry(kind=kind, **entry))
    for item in cleaned_region:
        db.add(WafRegionRule(**item))
    for item in cleaned_traffic:
        db.add(WafTrafficRule(**item))
    for item in cleaned_custom:
        item = dict(item)
        item["conditions"] = json.dumps(item["conditions"])
        db.add(WafCustomRule(**item))
    db.commit()
    save_settings(db, settings)


def restore_defaults(db: Session) -> None:
    """Factory defaults: default settings, no lists/rules. (Temp bans
    go too — restore means restore.)"""
    db.query(WafListEntry).delete()
    db.query(WafRegionRule).delete()
    db.query(WafTrafficRule).delete()
    db.query(WafCustomRule).delete()
    db.commit()
    save_settings(db, json.loads(json.dumps(DEFAULT_SETTINGS)))


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------

def waf_status(db: Session) -> dict:
    entries = read_log_entries()
    today_start, today_end, _ = resolve_date("today")
    today = _in_range(entries, today_start, today_end)
    return {
        "enabled": load_settings(db)["enabled"],
        "geoip_available": geoip.available(),
        "geoip_updated_at": geoip.updated_at(),
        "log_available": log_path().exists(),
        "interceptions_total": sum(1 for e in entries if is_blocked(e)),
        "interceptions_today": sum(1 for e in today if is_blocked(e)),
        "requests_today": len(today),
        "last_apply": load_last_apply(db),
        "settings": load_settings(db),
        "challenge": _challenge_status(),
    }


def _challenge_status() -> dict:
    """Challenge stats (real counts from waf/challenge.log) + threat
    feed availability for the Global tab. Never raises."""
    try:
        from services import threat_feeds, waf_challenge

        return {
            "stats": waf_challenge.stats(),
            "feeds": threat_feeds.feed_status(),
            # Next daily 08:00 (server local) timer run, epoch.
            "next_update_at": threat_feeds.next_scheduled_update(),
        }
    except Exception:  # noqa: BLE001 - status must not 500 on this
        logger.exception("WAF challenge status failed")
        return {"stats": {}, "feeds": [], "next_update_at": None}


# ---------------------------------------------------------------------------
# Request-defence auto-ban + startup sync worker
# ---------------------------------------------------------------------------

def auto_ban_once(db: Session, runner=None,
                  now: datetime | None = None) -> dict:
    """One auto-ban cycle: prune expired temp bans; ban IPs with >=
    threshold blocks in the last 10 minutes for 1 hour. Applies the
    config only when something changed. Never raises for log/DB
    shape problems the caller cannot fix — the worker logs."""
    now = now or utcnow()
    settings = load_settings(db)
    changed = False
    pruned = 0
    for entry in list_entries(db, "ip-blacklist"):
        if entry.expires_at is not None and entry.expires_at <= now:
            db.delete(entry)
            pruned += 1
            changed = True
    banned: list[str] = []
    threshold = settings["request_defense_threshold"]
    if settings["enabled"] and threshold > 0:
        cutoff = int(now.replace(tzinfo=UTC).timestamp()) \
            - AUTO_BAN_WINDOW_SECONDS
        counts = Counter(
            e["ip"] for e in read_log_entries()
            if e["ts"] >= cutoff and is_blocked(e) and e["ip"])
        whitelist = active_list_entries(db, "ip-whitelist")
        blacklist = active_list_entries(db, "ip-blacklist")
        for ip, count in counts.items():
            if count < threshold or ip in ("127.0.0.1", "::1"):
                continue
            if any(_ip_matches_entry(ip, e) for e in whitelist):
                continue
            if any(_ip_matches_entry(ip, e) for e in blacklist):
                continue
            try:
                normalized, _ = validate_ip_entry(ip, None)
            except WafValidationError:
                continue
            db.add(WafListEntry(
                kind="ip-blacklist", value=normalized,
                remarks="auto: request defence",
                expires_at=now + timedelta(
                    seconds=AUTO_BAN_DURATION_SECONDS)))
            banned.append(normalized)
            changed = True
    apply_result = None
    if changed:
        db.commit()
        apply_result = apply_config(db, runner=runner)
    elif pruned:
        db.commit()
    return {"banned": banned, "pruned": pruned, "apply": apply_result}


def startup_sync(runner=None) -> dict | None:
    """Best-effort regenerate+apply at boot; never crashes the app."""
    try:
        from database import SessionLocal

        db = SessionLocal()
        try:
            return apply_config(db, runner=runner)
        finally:
            db.close()
    except Exception:  # noqa: BLE001 - startup must never crash on WAF
        logger.exception("WAF startup sync failed")
        return None


_worker_thread: threading.Thread | None = None
_worker_lock = threading.Lock()
WORKER_INTERVAL_SECONDS = 60


def _worker_loop() -> None:
    from database import SessionLocal

    startup_sync()
    while True:
        time.sleep(WORKER_INTERVAL_SECONDS)
        # Threat-feed refresh (challenge round): daily, warn-only,
        # atomic replace; refresh_stale itself no-ops while fresh.
        try:
            from services import threat_feeds

            threat_feeds.refresh_stale()
        except Exception:  # noqa: BLE001 - worker must never die
            logger.exception("Threat feed refresh cycle failed")
        db = SessionLocal()
        try:
            auto_ban_once(db)
        except Exception:  # noqa: BLE001 - worker must never die
            logger.exception("WAF auto-ban cycle failed; will retry")
            try:
                db.rollback()
            except Exception:  # noqa: BLE001
                pass
        finally:
            db.close()


def start_waf_worker() -> threading.Thread | None:
    """Start the WAF worker (startup sync + auto-ban) once. Returns
    None under pytest or LMP_DISABLE_WAF_WORKER=1, like the monitor
    sampler."""
    global _worker_thread
    if os.environ.get("LMP_DISABLE_WAF_WORKER") == "1":
        logger.info("WAF worker disabled via LMP_DISABLE_WAF_WORKER")
        return None
    if "PYTEST_CURRENT_TEST" in os.environ:
        return None
    with _worker_lock:
        if _worker_thread is not None and _worker_thread.is_alive():
            return _worker_thread
        _worker_thread = threading.Thread(
            target=_worker_loop, name="lmp-waf-worker", daemon=True)
        _worker_thread.start()
        logger.info("WAF worker started (startup sync + auto-ban)")
        return _worker_thread
