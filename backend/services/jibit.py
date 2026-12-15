"""Jibit Identicator (محصولات استعلامی جیبیت) integration.

Reference: Jibit technical doc v1.5.2 (Mehr 1403), catalogued in
~/workspace/jibit-identicator/. Base https://napi.jibit.ir/ide; the
Api Key + Secret Key come from newdashboard.jibit.ir and the panel
server's IP must be whitelisted in the Jibit subscription, or every
call fails. Auth: POST /v1/tokens/generate -> accessToken (24h) +
refreshToken (48h); inquiry calls are GET with a Bearer token.

Rules honoured here:
- Keys live server-side only (system_settings ``jibit_config`` JSON,
  in SYSTEM_MANAGED + NEVER_EXPOSE_VIA_API); the API returns only
  configured flags + masked hints, never a key, token or secret.
- The access token is cached in memory until shortly before expiry,
  refreshed with the refresh token, and regenerated once on a
  401/forbidden answer to a cached token (then the call retries once).
- Only the 4 inquiries Reza kept (2026-12-15) can run, each with
  per-operation input validation — never a raw proxy:
  identity.info (استعلام اطلاعات هویتی, getIdentity), identity.legal
  (استعلام اطلاعات حقوقی, getLegalIdentity),
  matching.nationalcode_mobile (تطابق کد ملی با شماره موبایل /
  شاهکار) and postal.address (استعلام کد پستی). Balances and the
  daily usage report are separate read calls; the 2 token calls are
  internal. Identity/legal endpoints are per developers.jibit.ir
  saved pages Reza supplied 2026-12-15 (Jibit support): GET
  /v1/services/identity?nationalCode&birthDate and GET
  /v1/services/identity/legal?nationalCode (11-digit شناسه ملی
  حقوقی; no optional billed flags are sent, so the basic legal
  record returns).
- Errors map to Persian messages by Jibit error code, falling back
  to Jibit's own Persian ``message``. No sandbox/pricing/rate-limit
  numbers exist in the doc; none are invented here.
- Every upstream call carries a unique X-TRACK-ID (<=50 chars) that
  is returned for support follow-up. Secrets/tokens are never logged
  or stored; audit details carry masked inputs only, while the
  inquiry history («استعلام‌های انجام‌شده») stores full inputs and
  the full result for later viewing (Reza, 2026-12-15: «اطلاعات
  استعلام های انجام شده نباید مسک بشه برای مشاهده های بعدی»).
"""
import hashlib
import json
import logging
import re
import threading
import time
import uuid

import httpx
from sqlalchemy.orm import Session

from services.settings import get_setting_default, update_setting

BASE_URL = "https://napi.jibit.ir/ide"
SETTING_KEY = "jibit_config"
TIMEOUT_SECONDS = 20.0
ACCESS_TTL_SECONDS = 24 * 3600
REFRESH_TTL_SECONDS = 48 * 3600
# Refresh/regenerate this long before the documented expiry.
EXPIRY_BUFFER_SECONDS = 300
CLEAR_SENTINEL = "__CLEAR__"
MAX_KEY_LENGTH = 512

# Inquiry operation catalog: id -> (group, path, fixed query, params).
# Param spec: (name, kind, required). Kinds are validated/normalized
# by _validate_param. This is the server-side allowlist — an operation
# or parameter not listed here can never reach Jibit.
OPERATIONS = {
    "identity.info": (
        "identity", "/v1/services/identity", {},
        [("nationalCode", "national_code", True),
         ("birthDate", "birth_date", True)]),
    "identity.legal": ("identity", "/v1/services/identity/legal",
                       {}, [("nationalCode", "legal_national_code", True)]),
    "matching.nationalcode_mobile": (
        "matching", "/v1/services/matching", {},
        [("nationalCode", "national_code", True),
         ("mobileNumber", "mobile", True)]),
    "postal.address": ("postal", "/v1/services/postal", {},
                       [("code", "postal_code", True)]),
}

# Persian message per Jibit error code (doc v1.5.2). Unknown codes
# fall back to Jibit's own Persian message, then a generic line.
ERROR_MESSAGES_FA = {
    "invalid.request_body": "درخواست ارسالی به جیبیت معتبر نیست.",
    "invalid.credentials": "کلید API یا کلید محرمانه جیبیت معتبر نیست.",
    "apiKey.is_required": "کلید API جیبیت تنظیم نشده است.",
    "secretKey.is_required": "کلید محرمانه جیبیت تنظیم نشده است.",
    "apiKey.length_exceeded": "طول کلید API جیبیت بیش از حد مجاز است.",
    "secretKey.length_exceeded": "طول کلید محرمانه جیبیت بیش از حد مجاز است.",
    "accessToken.is_required": "توکن دسترسی جیبیت موجود نیست.",
    "refreshToken.is_required": "توکن بازیابی جیبیت موجود نیست.",
    "refreshToken.not_valid": "توکن بازیابی جیبیت معتبر نیست.",
    "invalid.tokens_pair": "جفت توکن جیبیت معتبر نیست.",
    "client.not_found": "سرویس جیبیت یافت نشد.",
    "forbidden": "دسترسی به این سرویس جیبیت مجاز نیست؛ اشتراک API همین سرویس و IP مجاز سرور را در پنل جیبیت بررسی کنید. تست داخل پنل جیبیت جدا از اشتراک API است.",
    "daily_limit.reached": "سقف روزانه فراخوانی این سرویس در اشتراک API جیبیت تمام شده یا برای این سرویس سقفی فعال نیست. تست داخل پنل جیبیت جدا از اشتراک API است؛ در پنل جیبیت فعال بودن اشتراک همین سرویس و سقف روزانه‌اش را بررسی کنید.",
    "providers.not_available": "در حال حاضر هیچ ارائه‌دهنده‌ای برای این سرویس در دسترس نیست.",
    "server.error": "خطای داخلی سرور جیبیت رخ داده است.",
    "handler.not_found": "کاربر یافت نشد.",
    "identity_info.not_found": "اطلاعات هویتی یافت نشد.",
    "matching.unknown": "نتیجه تطابق نامشخص است.",
    "parameters.not_acceptable": "پارامترهای درخواست درست تنظیم نشده‌اند.",
    "query_parameters.not_provided": "پارامترهای درخواست مناسب نیست.",
    "token.is_required": "توکن دسترسی جیبیت الزامی است.",
    "nationalCode.is_required": "کدملی الزامی است.",
    "nationalCode.not_valid": "کدملی معتبر نیست.",
    "nationalCode.black_listed": "امکان استعلام این کدملی وجود ندارد.",
    "birthDate.is_required": "تاریخ تولد الزامی است.",
    "birthDate.not_valid": "تاریخ تولد معتبر نیست.",
    "mobileNumber.is_required": "شماره موبایل الزامی است.",
    "mobileNumber.not_valid": "شماره موبایل معتبر نیست.",
    "mobileNumber.black_listed": "شماره موبایل مسدود است.",
    "postalCode.not_valid": "کدپستی معتبر نیست.",
    "postalCode.not_found": "اطلاعات کدپستی یافت نشد.",
    "legal_identity_info.not_found": "اطلاعات حقوقی یافت نشد.",
    "not_configured": "کلیدهای جیبیت هنوز تنظیم نشده‌اند؛ مدیر اصلی باید آن‌ها را در تنظیمات ← امنیت وارد کند.",
    "network.error": "ارتباط با سرور جیبیت برقرار نشد.",
    "invalid.operation": "عملیات استعلام انتخاب‌شده معتبر نیست.",
    "invalid.input": "ورودی استعلام معتبر نیست.",
}

# Our HTTP status per Jibit code family. The doc does not give an
# HTTP-code-per-error mapping, so this is the panel's own contract.
def _status_for_code(code: str) -> int:
    if code == "daily_limit.reached":
        return 429
    if code == "providers.not_available":
        return 503
    if code == "forbidden":
        return 403
    if code in ("server.error", "network.error", "client.not_found"):
        return 502
    if code.endswith(".not_found") or code == "handler.not_found":
        return 404
    return 400


class JibitError(Exception):
    """A Jibit failure with a Persian, display-ready message."""

    def __init__(self, code: str, message: str | None = None,
                 status_code: int | None = None, track_id: str | None = None,
                 jibit_message: str | None = None):
        self.code = code
        self.message = message or ERROR_MESSAGES_FA.get(
            code, "استعلام جیبیت انجام نشد.")
        self.status_code = status_code or _status_for_code(code)
        self.track_id = track_id
        # Jibit's own raw Persian message, kept verbatim so the UI
        # can show exactly what Jibit said next to our guidance.
        self.jibit_message = (jibit_message or "").strip() or None
        super().__init__(self.message)

    def detail(self) -> dict:
        out = {"code": self.code, "message": self.message}
        if self.jibit_message and self.jibit_message != self.message:
            out["jibit_message"] = self.jibit_message
        if self.track_id:
            out["track_id"] = self.track_id
        return out


# ---------------------------------------------------------------------------
# Settings storage (server-side only; masked/write-only in the API)
# ---------------------------------------------------------------------------

def _load_config(db: Session) -> dict:
    raw = get_setting_default(db, SETTING_KEY, "")
    try:
        cfg = json.loads(raw) if raw else {}
    except ValueError:
        cfg = {}
    if not isinstance(cfg, dict):
        cfg = {}
    return {
        "api_key": str(cfg.get("api_key") or ""),
        "secret_key": str(cfg.get("secret_key") or ""),
    }


def _mask(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 4:
        return "••••"
    return f"{value[:2]}••••{value[-2:]}"


def public_config(db: Session) -> dict:
    """Masked view for the Settings popup — never a raw key."""
    from services.features import is_feature_enabled

    cfg = _load_config(db)
    return {
        "configured": bool(cfg["api_key"] and cfg["secret_key"]),
        "api_key_configured": bool(cfg["api_key"]),
        "secret_key_configured": bool(cfg["secret_key"]),
        "api_key_masked": _mask(cfg["api_key"]),
        "secret_key_masked": _mask(cfg["secret_key"]),
        "enabled": is_feature_enabled(db, "jibit"),
    }


def update_config(db: Session, body: dict) -> dict:
    """Partial update: missing/empty keeps the stored key, the literal
    ``__CLEAR__`` removes it (captcha-config pattern)."""
    if not isinstance(body, dict):
        raise JibitError("invalid.input", "بدنه درخواست معتبر نیست.")
    cfg = _load_config(db)
    for field in ("api_key", "secret_key"):
        if field not in body or body[field] is None:
            continue
        value = str(body[field]).strip()
        if value == "":
            continue
        if value == CLEAR_SENTINEL:
            cfg[field] = ""
            continue
        if len(value) > MAX_KEY_LENGTH or any(c.isspace() for c in value):
            raise JibitError(
                "invalid.input",
                "کلید جیبیت نباید فاصله داشته باشد یا بیش از حد طولانی باشد.")
        cfg[field] = value
    update_setting(db, SETTING_KEY, json.dumps(cfg))
    _clear_token_cache()
    return public_config(db)


# ---------------------------------------------------------------------------
# Input validation / normalization
# ---------------------------------------------------------------------------

_FA_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def _digits(value) -> str:
    return re.sub(r"[\s\-]", "", str(value).translate(_FA_DIGITS).strip())


def _invalid(field_fa: str) -> JibitError:
    return JibitError("invalid.input", f"{field_fa} معتبر نیست.")


def _legal_id_checksum_ok(v: str) -> bool:
    """شناسه ملی حقوقی check digit: z = 10th digit + 2; weighted sum
    of (digit + z) with coefficients 29,27,23,19,17 repeating over
    the first 10 digits, mod 11 (10 -> 0), equals the 11th digit.
    Verified against a real ID (14012463917)."""
    digits = [int(c) for c in v]
    z = digits[9] + 2
    coefficients = (29, 27, 23, 19, 17)
    total = sum((digits[i] + z) * coefficients[i % 5] for i in range(10))
    check = total % 11
    if check == 10:
        check = 0
    return check == digits[10]


def _validate_param(kind: str, value) -> str:
    if kind == "national_code":
        v = _digits(value)
        if not re.fullmatch(r"\d{10}", v) or len(set(v)) == 1:
            raise _invalid("کدملی (۱۰ رقم)")
        return v
    if kind == "mobile":
        v = _digits(value).replace("+", "")
        if v.startswith("0098"):
            v = "0" + v[4:]
        elif v.startswith("98") and len(v) == 12:
            v = "0" + v[2:]
        if not re.fullmatch(r"09\d{9}", v):
            raise _invalid("شماره موبایل")
        return v
    if kind == "birth_date":
        v = _digits(value).replace("/", "").replace("-", "")
        if not re.fullmatch(r"\d{8}", v):
            raise _invalid("تاریخ تولد شمسی (YYYYMMDD)")
        year, month, day = int(v[:4]), int(v[4:6]), int(v[6:8])
        if not (1200 <= year <= 1500 and 1 <= month <= 12 and 1 <= day <= 31):
            raise _invalid("تاریخ تولد شمسی")
        if month > 6 and day > 30:
            raise _invalid("تاریخ تولد شمسی")
        return v
    if kind == "postal_code":
        v = _digits(value)
        if not re.fullmatch(r"\d{10}", v):
            raise _invalid("کدپستی (۱۰ رقم)")
        return v
    if kind == "legal_national_code":
        # شناسه ملی اشخاص حقوقی is 11 digits with a check digit
        # (verified against Reza's live ID 14012463917).
        v = _digits(value)
        if re.fullmatch(r"\d{11}", v) and _legal_id_checksum_ok(v):
            return v
        raise _invalid("شناسه ملی حقوقی (۱۱ رقم)")
    raise _invalid("ورودی")


def validate_operation(operation: str, params) -> dict:
    """Validate + normalize one inquiry's inputs against the allowlist.
    Returns the exact query dict to send (fixed flags included)."""
    spec = OPERATIONS.get(operation)
    if spec is None:
        raise JibitError("invalid.operation")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        raise JibitError("invalid.input", "پارامترهای استعلام معتبر نیستند.")
    _group, _path, fixed, param_specs = spec
    allowed = {name for name, _k, _r in param_specs}
    unknown = set(params) - allowed
    if unknown:
        raise JibitError(
            "invalid.input",
            f"پارامتر ناشناخته برای این استعلام: {sorted(unknown)[0]}")
    query = dict(fixed)
    for name, kind, required in param_specs:
        raw = params.get(name)
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            if required:
                raise JibitError("invalid.input", f"فیلد «{name}» الزامی است.")
            continue
        query[name] = _validate_param(kind, raw)
    return query


def validate_year_month_day(value) -> str:
    v = _digits(value)
    if not re.fullmatch(r"\d{6}", v):
        raise _invalid("تاریخ گزارش (yyMMdd شمسی)")
    month, day = int(v[2:4]), int(v[4:6])
    if not (1 <= month <= 12 and 1 <= day <= 31):
        raise _invalid("تاریخ گزارش")
    return v


def mask_inputs(query: dict) -> dict:
    """Audit-safe view of inquiry inputs: sensitive identifiers are
    partially masked."""
    masked = {}
    for key, value in query.items():
        text = str(value)
        if len(text) > 6:
            masked[key] = f"{text[:3]}••••{text[-2:]}"
        else:
            masked[key] = "••••"
    return masked


# ---------------------------------------------------------------------------
# HTTP client + token cache
# ---------------------------------------------------------------------------

_token_lock = threading.Lock()
_token_cache: dict = {}


def _clear_token_cache() -> None:
    with _token_lock:
        _token_cache.clear()


def _fingerprint(cfg: dict) -> str:
    return hashlib.sha256(
        f"{cfg['api_key']}\0{cfg['secret_key']}".encode()).hexdigest()


def _new_track_id() -> str:
    return f"lmp-{uuid.uuid4().hex[:24]}"


# Postal result cleanup (Reza, 2026-12-15): the live response repeats
# the postal code in a top-level «code» and carries explanation /
# description fields he does not want — «هم از بک اند هم از فرانت»
# پاکشون کن. The backend therefore normalizes postal.address to an
# allowlist of address fields (aliases folded to canonical names)
# before returning or storing the history snapshot. Live data also
# showed «district» holding the village/section name while the county
# arrived under its own key, so county/city keep their own labels.
_POSTAL_FIELD_ALIASES = {
    "postalCode": "postalCode",
    "province": "province", "Province": "province",
    "county": "county", "township": "county",
    "city": "city",
    "district": "district", "section": "district",
    "village": "village", "locality": "village",
    "street": "street", "no": "no", "floor": "floor",
    "address": "address",
}
_POSTAL_FIELD_ORDER = ["postalCode", "province", "county", "city",
                       "district", "village", "street", "no", "floor",
                       "address"]


def clean_postal_result(payload):
    """Allowlist-normalize a postal.address payload: drop the
    duplicate top-level code and every description/explanation or
    unknown field, fold aliases, keep a stable field order."""
    if not isinstance(payload, dict):
        return payload
    info = payload.get("addressInfo")
    if not isinstance(info, dict):
        info = payload
    cleaned = {}
    for key, value in info.items():
        canonical = _POSTAL_FIELD_ALIASES.get(str(key))
        if canonical and value not in (None, ""):
            cleaned.setdefault(canonical, value)
    ordered = {k: cleaned[k] for k in _POSTAL_FIELD_ORDER if k in cleaned}
    return {"addressInfo": ordered}


# Identity/legal result cleanup: allowlist-normalize to the fields
# documented on developers.jibit.ir (saved pages, Reza 2026-12-15),
# dropping duplicate top-level echoes, internal id/code fields,
# explanation/description rows and unrequested billed sections
# (members/news/certificates/children/parents/ceo) before returning
# or storing the history snapshot.
_IDENTITY_FIELD_ORDER = ["firstName", "lastName", "fatherName", "gender",
                         "birthDate", "nationalCode",
                         "identificationNumber",
                         "identificationSerialCode",
                         "identificationSerialNumber", "birthPlace",
                         "birthPlaceCode", "alive"]
_LEGAL_FIELD_ORDER = ["name", "nationalCode", "economicCode",
                      "registerNumber", "registerDate",
                      "establishmentDate", "lastChangeDate",
                      "registrationUnitTitle", "companyTypeDescription",
                      "state", "type", "activity", "address",
                      "postalCode", "totalStock", "signatureAuthority",
                      "bankruptcyState", "bankruptcyDate",
                      "reviewTypeState", "suspensionState"]


def _allowlist(info, order):
    if not isinstance(info, dict):
        return {}
    return {k: info[k] for k in order
            if info.get(k) not in (None, "")}


# Explanation/description fields are never returned or stored, for
# ANY operation (Reza, 2026-12-15: «اونایی که آبی کردم رو نمیخوام پس
# نشونش نده» + «حتی ذخیرشون هم نکن»). companyTypeDescription is the
# company-type value itself («نوع شرکت»), not an explanation row.
_DESCRIPTION_KEY_RE = re.compile(
    r"description|explanation|explain|توضیح", re.IGNORECASE)


def strip_description_fields(value):
    """Recursively drop explanation/description fields (any naming
    variant) from a Jibit payload before return/storage."""
    if isinstance(value, dict):
        return {k: strip_description_fields(v) for k, v in value.items()
                if k == "companyTypeDescription"
                or not _DESCRIPTION_KEY_RE.search(str(k))}
    if isinstance(value, list):
        return [strip_description_fields(item) for item in value]
    return value


def clean_identity_result(payload):
    if not isinstance(payload, dict):
        return payload
    return {"identityInfo": _allowlist(
        payload.get("identityInfo"), _IDENTITY_FIELD_ORDER)}


def clean_legal_result(payload):
    if not isinstance(payload, dict):
        return payload
    info = payload.get("legalIdentityInfo")
    cleaned = _allowlist(info, _LEGAL_FIELD_ORDER)
    address_info = _allowlist(
        info.get("addressInfo") if isinstance(info, dict) else None,
        ["province", "city"])
    if address_info:
        # Keep addressInfo right after the address fields.
        ordered = {}
        for key, value in cleaned.items():
            ordered[key] = value
            if key == "postalCode":
                ordered["addressInfo"] = address_info
        if "addressInfo" not in ordered:
            ordered["addressInfo"] = address_info
        cleaned = ordered
    return {"legalIdentityInfo": cleaned}


class JibitClient:
    """Upstream client. ``transport`` is injectable for tests: a
    callable(method, url, headers, params, json_body, timeout)
    returning an object with ``status_code``, ``headers`` and
    ``json()``. The default transport is httpx."""

    def __init__(self, transport=None, clock=time.time):
        self._transport = transport
        self._clock = clock

    # -- raw call ------------------------------------------------------
    def _call(self, method: str, path: str, headers: dict,
              params=None, json_body=None):
        url = BASE_URL + path
        track_id = headers.get("X-TRACK-ID") or _new_track_id()
        headers = {**headers, "X-TRACK-ID": track_id}
        try:
            if self._transport is not None:
                response = self._transport(
                    method, url, headers, params, json_body, TIMEOUT_SECONDS)
            else:
                with httpx.Client(timeout=TIMEOUT_SECONDS) as client:
                    response = client.request(
                        method, url, headers=headers, params=params,
                        json=json_body)
        except JibitError:
            raise
        except Exception as exc:  # network/timeout — never leak internals
            raise JibitError("network.error", track_id=track_id) from exc
        try:
            payload = response.json()
        except Exception:
            payload = None
        if not isinstance(payload, dict):
            payload = {}
        resp_track = None
        try:
            resp_track = response.headers.get("X-TRACK-ID")
        except Exception:
            resp_track = None
        if response.status_code >= 400:
            code = str(payload.get("code") or "")
            if response.status_code == 401 and not code:
                code = "forbidden"
            if not code:
                code = "server.error"
            # Prefer our Persian mapping; fall back to Jibit's
            # message, and always keep Jibit's raw message too.
            raw_message = payload.get("message")
            message = ERROR_MESSAGES_FA.get(code) or raw_message
            raise JibitError(
                code, message=message,
                status_code=(401 if response.status_code == 401
                             else _status_for_code(code)),
                track_id=resp_track or track_id,
                jibit_message=raw_message if isinstance(
                    raw_message, str) else None)
        return payload, (resp_track or track_id)

    # -- tokens ----------------------------------------------------------
    def _store_tokens(self, cfg: dict, payload: dict) -> str:
        access = str(payload.get("accessToken") or "")
        refresh = str(payload.get("refreshToken") or "")
        if not access:
            raise JibitError("server.error")
        now = self._clock()
        with _token_lock:
            _token_cache.clear()
            _token_cache.update({
                "fingerprint": _fingerprint(cfg),
                "access_token": access,
                "refresh_token": refresh,
                "access_expires_at": now + ACCESS_TTL_SECONDS,
                "refresh_expires_at": now + REFRESH_TTL_SECONDS,
            })
        return access

    def _generate(self, cfg: dict) -> str:
        payload, _track = self._call(
            "POST", "/v1/tokens/generate",
            {"Content-Type": "application/json"},
            json_body={"apiKey": cfg["api_key"],
                       "secretKey": cfg["secret_key"]})
        return self._store_tokens(cfg, payload)

    def _refresh(self, cfg: dict, cached: dict) -> str:
        payload, _track = self._call(
            "POST", "/v1/tokens/refresh",
            {"Content-Type": "application/json"},
            json_body={"accessToken": cached["access_token"],
                       "refreshToken": cached["refresh_token"]})
        return self._store_tokens(cfg, payload)

    def get_token(self, cfg: dict, force_generate: bool = False):
        """(access_token, came_from_cache). Cached until near expiry,
        then refreshed, then regenerated."""
        if not cfg["api_key"] or not cfg["secret_key"]:
            raise JibitError("not_configured")
        if force_generate:
            return self._generate(cfg), False
        now = self._clock()
        with _token_lock:
            cached = dict(_token_cache)
        if cached.get("fingerprint") == _fingerprint(cfg):
            if cached.get("access_expires_at", 0) - EXPIRY_BUFFER_SECONDS > now:
                return cached["access_token"], True
            if (cached.get("refresh_token")
                    and cached.get("refresh_expires_at", 0) - EXPIRY_BUFFER_SECONDS > now):
                try:
                    return self._refresh(cfg, cached), False
                except JibitError:
                    pass  # fall through to a fresh generate
        return self._generate(cfg), False

    # -- authenticated GET with one regenerate-and-retry -----------------
    def _get(self, db: Session, path: str, params=None):
        cfg = _load_config(db)
        token, from_cache = self.get_token(cfg)
        try:
            return self._call(
                "GET", path, {"Authorization": f"Bearer {token}"},
                params=params)
        except JibitError as exc:
            # A cached token Jibit rejects (401/forbidden): regenerate
            # once and retry once. A fresh token failing the same way
            # is a real subscription/IP problem — surface it.
            if from_cache and exc.status_code in (401, 403):
                token, _ = self.get_token(cfg, force_generate=True)
                return self._call(
                    "GET", path, {"Authorization": f"Bearer {token}"},
                    params=params)
            raise

    # -- public operations -------------------------------------------------
    def test_connection(self, db: Session) -> dict:
        """Fresh token generate + balances (Settings popup test)."""
        cfg = _load_config(db)
        self.get_token(cfg, force_generate=True)
        payload, track_id = self._get(db, "/v1/balances")
        return {"ok": True, "balances": payload.get("balances") or [],
                "track_id": track_id}

    def balances(self, db: Session) -> dict:
        payload, track_id = self._get(db, "/v1/balances")
        return {"balances": payload.get("balances") or [],
                "track_id": track_id}

    def daily_report(self, db: Session, year_month_day: str) -> dict:
        value = validate_year_month_day(year_month_day)
        payload, track_id = self._get(
            db, "/v1/reports/daily", params={"yearMonthDay": value})
        return {"yearMonthDay": value,
                "report": payload.get("report") or [],
                "track_id": track_id}

    def query(self, db: Session, operation: str, params) -> dict:
        query = validate_operation(operation, params)
        _group, path, _fixed, _specs = OPERATIONS[operation]
        payload, track_id = self._get(db, path, params=query)
        if operation == "postal.address":
            payload = clean_postal_result(payload)
        elif operation == "identity.info":
            payload = clean_identity_result(payload)
        elif operation == "identity.legal":
            payload = clean_legal_result(payload)
        # «حتی ذخیرشون هم نکن»: no explanation/description field of
        # any operation reaches the response or the history snapshot.
        payload = strip_description_fields(payload)
        return {"operation": operation, "result": payload,
                "track_id": track_id}


# ---------------------------------------------------------------------------
# Inquiry history («استعلام‌های انجام‌شده» tab, Reza 2026-12-15)
# ---------------------------------------------------------------------------

logger = logging.getLogger(__name__)

# History stores the FULL result (Reza, 2026-12-15) — identifiers
# included — so performed inquiries can be viewed later exactly as
# they answered. The only exception is credential material: a
# secret/token/password-named field is redacted before storage,
# since keys and tokens must never be persisted.
_SECRET_RESULT_KEY_RE = re.compile(
    r"password|secret|token|api[_-]?key|apikey|credential", re.IGNORECASE)


def sanitize_result(value):
    """Deep-copy a Jibit result for history storage, redacting only
    credential-named fields. Everything else — national code, legal
    ID, mobile, postal/economic code, card/IBAN-shaped strings — is
    stored in full (Reza: no masking in performed inquiries)."""
    if isinstance(value, dict):
        return {k: ("[redacted]" if _SECRET_RESULT_KEY_RE.search(str(k))
                    else sanitize_result(v))
                for k, v in value.items()}
    if isinstance(value, list):
        return [sanitize_result(item) for item in value]
    return value


def record_history(db: Session, actor_email: str, operation: str,
                   inputs: dict, status: str,
                   result: dict | None = None,
                   error_code: str | None = None,
                   error_message: str | None = None,
                   track_id: str | None = None) -> None:
    """Persist one inquiry attempt. Like the audit log, a failure to
    write history must never break the inquiry itself."""
    from models import JibitInquiryHistory

    try:
        db.add(JibitInquiryHistory(
            actor_email=actor_email,
            operation=str(operation or "")[:64],
            status=status,
            inputs_json=json.dumps(inputs or {}, ensure_ascii=False),
            result_json=(json.dumps(sanitize_result(result), ensure_ascii=False)
                         if result is not None else None),
            error_code=error_code,
            error_message=error_message,
            track_id=track_id,
        ))
        db.commit()
    except Exception:  # noqa: BLE001 — history must not break inquiries
        logger.exception("Failed to record Jibit inquiry history")
        db.rollback()


def _history_row(row, include_result: bool = False) -> dict:
    try:
        inputs = json.loads(row.inputs_json or "{}")
    except ValueError:
        inputs = {}
    out = {
        "id": row.id,
        "actor_email": row.actor_email,
        "operation": row.operation,
        "status": row.status,
        "inputs": inputs if isinstance(inputs, dict) else {},
        "error_code": row.error_code,
        "error_message": row.error_message,
        "track_id": row.track_id,
        "note": getattr(row, "note", None),
        "created_at": (row.created_at.isoformat() + "Z"
                       if row.created_at else None),
    }
    if include_result:
        try:
            result = (json.loads(row.result_json)
                      if row.result_json else None)
        except ValueError:
            result = None
        # Legacy rows stored before the cleanup still carry the
        # duplicate «کد», explanation rows etc. (Reza screenshot
        # 2026-12-15) — clean on read so they never display again.
        if isinstance(result, dict):
            if row.operation == "postal.address":
                result = clean_postal_result(result)
            elif row.operation == "identity.info":
                result = clean_identity_result(result)
            elif row.operation == "identity.legal":
                result = clean_legal_result(result)
            result = strip_description_fields(result)
        out["result"] = result
    return out


def list_history(db: Session, page: int = 1, per_page: int = 20,
                 operation: str | None = None,
                 status: str | None = None,
                 admin: str | None = None,
                 date_from=None, date_to=None,
                 search: str | None = None) -> dict:
    """Paginated, filtered history (newest first) + the distinct
    admin list for the filter dropdown."""
    from sqlalchemy import or_

    from models import JibitInquiryHistory as H

    query = db.query(H)
    if operation:
        query = query.filter(H.operation == operation)
    if status in ("success", "failure"):
        query = query.filter(H.status == status)
    if admin:
        query = query.filter(H.actor_email.ilike(f"%{admin.strip()}%"))
    if date_from is not None:
        query = query.filter(H.created_at >= date_from)
    if date_to is not None:
        query = query.filter(H.created_at <= date_to)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(or_(
            H.operation.ilike(term),
            H.actor_email.ilike(term),
            H.track_id.ilike(term),
            H.error_code.ilike(term),
            H.error_message.ilike(term),
            H.inputs_json.ilike(term),
            H.note.ilike(term),
        ))
    total = query.count()
    page = max(1, page)
    per_page = min(100, max(1, per_page))
    rows = (query.order_by(H.id.desc())
            .offset((page - 1) * per_page).limit(per_page).all())
    admins = [r[0] for r in db.query(H.actor_email)
              .distinct().order_by(H.actor_email).all()]
    return {
        "items": [_history_row(r) for r in rows],
        "total": total,
        "page": page,
        "per_page": per_page,
        "pages": max(1, -(-total // per_page)),
        "admins": admins,
    }


def get_history(db: Session, history_id: int) -> dict | None:
    from models import JibitInquiryHistory

    row = db.get(JibitInquiryHistory, history_id)
    return _history_row(row, include_result=True) if row else None


NOTE_MAX_LENGTH = 1000


def update_history_note(db: Session, history_id: int, note) -> dict | None:
    """Set/clear the admin note («یادداشت») on one history row.

    Only the note is editable — inputs/result/error are the record
    and never change. Empty/whitespace clears the note. Returns the
    updated row (with result) or None when the row does not exist.
    Raises ValueError for a non-string or over-long note."""
    from models import JibitInquiryHistory

    if note is not None and not isinstance(note, str):
        raise ValueError("note must be a string")
    text = (note or "").strip()
    if len(text) > NOTE_MAX_LENGTH:
        raise ValueError("note is too long")
    row = db.get(JibitInquiryHistory, history_id)
    if row is None:
        return None
    row.note = text or None
    db.commit()
    db.refresh(row)
    return _history_row(row, include_result=True)


def delete_history(db: Session, history_id: int) -> dict | None:
    """Delete one history row; returns a small summary for audit."""
    from models import JibitInquiryHistory

    row = db.get(JibitInquiryHistory, history_id)
    if row is None:
        return None
    summary = {"id": row.id, "operation": row.operation,
               "status": row.status, "actor_email": row.actor_email}
    db.delete(row)
    db.commit()
    return summary


def delete_all_history(db: Session) -> int:
    """Delete every history row (main-admin bulk clear)."""
    from models import JibitInquiryHistory

    count = db.query(JibitInquiryHistory).delete(
        synchronize_session=False)
    db.commit()
    return int(count or 0)
