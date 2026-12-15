"""Customers (کاربران) business logic — Reza 2026-12-15.

Admin-side only: customers are natural (حقیقی) or legal (حقوقی)
persons managed from the
admin panel; there is no customer login area yet and no payment
gateway. Customers are a DISTINCT entity from User (مدیران, the
admin-panel logins).

Flows:
- CRUD + minimal customer groups, search/filters for the list.
- Legal customers: شناسه ملی شرکت + شناسه مالیاتی (کد اقتصادی) +
  the natural-person fields as the company representative; company
  info from the Jibit getLegalIdentity inquiry (identity.legal).
  A company whose وضعیت is not «فعال» cannot be registered —
  enforced here on create/update, not just in the UI.
- Postal-code inquiry through the existing Jibit service
  (``postal.address``) filling the address fields; the caller
  (router) enforces the Jibit feature toggle + ``jibit:query``.
- Mobile verification: an OTP is sent via IPPanel (dedicated
  ``customer_sms_pattern`` / ``customer_sms_pattern_var`` /
  ``customer_sms_text`` settings, following the login/2FA pattern
  settings; the login-SMS OTP policy settings govern code length,
  TTL, resend cooldown, max resends and block). The admin enters
  the code the customer received; only AFTER a correct code does
  the Jibit Shahkar match (national code ↔ mobile) run, and its
  result is stored. Jibit disabled/unconfigured, a missing
  national code or a missing ``jibit:query`` permission never
  blocks the OTP confirmation — Shahkar is stored as
  ``unavailable`` with a Persian message instead.
- Email verification: a code + token link are emailed through the
  existing mail service using the ``customer_email_verification``
  template (Settings → Email templates); the admin confirms with
  the code/token or marks the address verified manually.
- Customer password (admin-set, bcrypt-hashed, never shown) and
  TOTP 2FA provisioning (secret + QR shown once, enabled only
  after a correct code, backup codes shown once — the same shape
  as the admin 2FA in services/twofa.py).

Pending codes/tokens are stored HMAC-SHA256-hashed (peppered with
SECRET_KEY, like API keys) with expiry + attempt caps — never in
plain text, never audit-logged, never returned.
"""
import hashlib
import hmac
import json
import re
import secrets
from datetime import date, timedelta

from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from config import SECRET_KEY
from database import escape_like, utcnow
from models import Customer, CustomerGroup
from services.settings import get_setting_default, login_sms_code_settings
from utils.auth import hash_password, normalize_code_digits, normalize_email

STATUSES = ("active", "inactive", "suspended")
CUSTOMER_TYPES = ("natural", "legal")
# وضعیت شرکت value Jibit reports for an active company.
COMPANY_ACTIVE_STATE = "فعال"
# Placeholder per-customer permission flags (Reza defines the real
# set later). Unknown flags are kept too (flat bool object), so the
# stored shape survives whatever set he defines.
PLACEHOLDER_PERMISSION_FLAGS = (
    "portal_login",
    "view_services",
    "support_tickets",
)
MAX_CODE_ATTEMPTS = 5
EMAIL_CODE_TTL_SECONDS = 24 * 3600

_FA_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def digits_only(value) -> str:
    """Persian/Arabic digits to ASCII, spaces/dashes removed."""
    return _digits(value)


def _digits(value) -> str:
    return re.sub(r"[\s\-]", "", str(value or "").translate(_FA_DIGITS).strip())


def _bad(message: str) -> HTTPException:
    return HTTPException(status_code=400, detail=message)


# ---------------------------------------------------------------------------
# Field validation / normalization
# ---------------------------------------------------------------------------

def normalize_mobile(value) -> str | None:
    """Canonical 09xxxxxxxxx, or None for empty. 400 otherwise."""
    if value is None or not str(value).strip():
        return None
    v = _digits(value).replace("+", "")
    if v.startswith("0098"):
        v = "0" + v[4:]
    elif v.startswith("98") and len(v) == 12:
        v = "0" + v[2:]
    if not re.fullmatch(r"09\d{9}", v):
        raise _bad("شماره موبایل معتبر نیست.")
    return v


def national_code_checksum_ok(v: str) -> bool:
    """Iranian national-code check digit."""
    if not re.fullmatch(r"\d{10}", v) or len(set(v)) == 1:
        return False
    total = sum(int(v[i]) * (10 - i) for i in range(9))
    remainder = total % 11
    check = remainder if remainder < 2 else 11 - remainder
    return check == int(v[9])


def normalize_national_code(value) -> str | None:
    if value is None or not str(value).strip():
        return None
    v = _digits(value)
    if not national_code_checksum_ok(v):
        raise _bad("کدملی معتبر نیست.")
    return v


def normalize_legal_national_code(value) -> str | None:
    """شناسه ملی شرکت: 11 digits with check digit (same validation
    the Jibit identity.legal inquiry applies)."""
    if value is None or not str(value).strip():
        return None
    from services import jibit as jibit_service

    try:
        return jibit_service.validate_operation(
            "identity.legal", {"nationalCode": str(value)})["nationalCode"]
    except jibit_service.JibitError:
        raise _bad("شناسه ملی شرکت معتبر نیست.")


def normalize_economic_code(value) -> str | None:
    """شناسه مالیاتی شرکت (کد اقتصادی): digits only."""
    if value is None or not str(value).strip():
        return None
    v = _digits(value)
    if not re.fullmatch(r"\d{8,16}", v):
        raise _bad("شناسه مالیاتی شرکت (کد اقتصادی) معتبر نیست.")
    return v


def normalize_postal_code(value) -> str | None:
    if value is None or not str(value).strip():
        return None
    v = _digits(value)
    if not re.fullmatch(r"\d{10}", v):
        raise _bad("کدپستی باید ۱۰ رقم باشد.")
    return v


def normalize_customer_email(value) -> str | None:
    if value is None or not str(value).strip():
        return None
    v = normalize_email(str(value).strip())
    if not _EMAIL_RE.match(v):
        raise _bad("ایمیل معتبر نیست.")
    return v


def _clean_text(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def compute_age(birth_date: date | None, today: date | None = None) -> int | None:
    """Whole years old today, from the Gregorian birth date."""
    if birth_date is None:
        return None
    today = today or utcnow().date()
    years = today.year - birth_date.year
    if (today.month, today.day) < (birth_date.month, birth_date.day):
        years -= 1
    return years if years >= 0 else None


def _validate_birth_date(value) -> date | None:
    if value is None:
        return None
    if value > utcnow().date():
        raise _bad("تاریخ تولد نمی‌تواند در آینده باشد.")
    if value.year < 1900:
        raise _bad("تاریخ تولد معتبر نیست.")
    return value


def _validate_permissions(value) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise _bad("دسترسی‌های کاربر معتبر نیست.")
    out = {}
    for key, flag in value.items():
        name = str(key).strip()
        if not re.fullmatch(r"[a-z0-9_]{1,64}", name):
            raise _bad("نام دسترسی کاربر معتبر نیست.")
        out[name] = bool(flag)
    return out


_TEXT_FIELDS = (
    "father_name", "province", "county", "city", "village",
    "district", "street", "plaque", "floor", "address", "notes",
)
_COMPANY_TEXT_FIELDS = (
    "company_name", "company_register_number", "company_register_date",
    "company_registration_unit", "company_type", "company_state",
    "company_address", "company_total_stock",
    "company_signature_authority", "company_province", "company_city",
)


def _latest_legal_lookup(db: Session, legal_national_code: str):
    """(company_state, checked_at) from the LATEST successful
    Jibit identity.legal inquiry for this شناسه ملی, or None.

    This is the provenance a legal registration must carry: the
    company state + check time are taken from the recorded inquiry,
    never from the request body, so an admin cannot fake «فعال» (or
    a check time) by typing it into the form/API."""
    from models import JibitInquiryHistory

    if not legal_national_code:
        return None
    rows = (
        db.query(JibitInquiryHistory)
        .filter(JibitInquiryHistory.operation == "identity.legal",
                JibitInquiryHistory.status == "success",
                JibitInquiryHistory.inputs_json.contains(
                    legal_national_code))
        .order_by(JibitInquiryHistory.id.desc())
        .limit(50)
        .all()
    )
    for row in rows:
        try:
            inputs = json.loads(row.inputs_json or "{}")
            result = json.loads(row.result_json or "{}")
        except (ValueError, TypeError):
            continue
        if str(inputs.get("nationalCode") or "") != legal_national_code:
            continue
        info = (result or {}).get("legalIdentityInfo") or {}
        state = _legal_value_text(info.get("state"))
        if not state:
            continue
        # company_checked_at is a DateTime column.
        return state, row.created_at
    return None


def _apply_fields(db: Session, customer: Customer, data: dict,
                  creating: bool) -> None:
    """Validate + apply the editable fields present in ``data``.

    Changing the mobile/email resets its verification (and Shahkar
    for a mobile change) — a verified flag must never survive onto
    a different address/number."""
    if creating or "full_name" in data:
        name = _clean_text(data.get("full_name"))
        if not name:
            raise _bad("نام و نام خانوادگی الزامی است.")
        customer.full_name = name
    for field in _TEXT_FIELDS:
        if field in data:
            setattr(customer, field, _clean_text(data.get(field)))
    if "birth_date" in data:
        customer.birth_date = _validate_birth_date(data.get("birth_date"))
    if "status" in data and data.get("status") is not None:
        if data["status"] not in STATUSES:
            raise _bad("وضعیت کاربر معتبر نیست.")
        customer.status = data["status"]
    if "official_invoice_allowed" in data:
        customer.official_invoice_allowed = data.get("official_invoice_allowed")
    if "group_id" in data:
        group_id = data.get("group_id")
        if group_id is not None and db.get(CustomerGroup, group_id) is None:
            raise _bad("گروه انتخاب‌شده وجود ندارد.")
        customer.group_id = group_id
    if "postal_code" in data:
        customer.postal_code = normalize_postal_code(data.get("postal_code"))
    if "permissions" in data and data.get("permissions") is not None:
        customer.permissions_json = json.dumps(
            _validate_permissions(data["permissions"]))
    if "email" in data:
        email = normalize_customer_email(data.get("email"))
        if email != customer.email:
            customer.email = email
            customer.email_verified = False
            customer.email_verified_at = None
            customer.email_code_hash = None
            customer.email_token_hash = None
            customer.email_code_expires_at = None
            customer.email_code_attempts = 0
    if "mobile" in data:
        mobile = normalize_mobile(data.get("mobile"))
        if mobile != customer.mobile:
            customer.mobile = mobile
            customer.mobile_verified = False
            customer.mobile_verified_at = None
            customer.shahkar_status = "not_checked"
            customer.shahkar_matched = None
            customer.shahkar_checked_at = None
            customer.shahkar_message = None
            customer.mobile_otp_hash = None
            customer.mobile_otp_expires_at = None
            customer.mobile_otp_attempts = 0
            customer.mobile_otp_resend_count = 0
            customer.mobile_otp_blocked_until = None
            customer.mobile_otp_last_sent_at = None
    if "national_code" in data:
        national_code = normalize_national_code(data.get("national_code"))
        if national_code != customer.national_code:
            customer.national_code = national_code
            # A Shahkar result belongs to the old code — reset it.
            if customer.shahkar_status != "not_checked":
                customer.shahkar_status = "not_checked"
                customer.shahkar_matched = None
                customer.shahkar_checked_at = None
                customer.shahkar_message = None
    # --- Legal (حقوقی) customers -------------------------------------
    if "customer_type" in data and data.get("customer_type") is not None:
        if data["customer_type"] not in CUSTOMER_TYPES:
            raise _bad("نوع کاربر معتبر نیست.")
        customer.customer_type = data["customer_type"]
    if creating and not customer.customer_type:
        customer.customer_type = "natural"
    if customer.customer_type == "legal":
        prior_code = customer.legal_national_code
        prior_state = customer.company_state
        prior_checked_at = customer.company_checked_at
        if "legal_national_code" in data:
            customer.legal_national_code = normalize_legal_national_code(
                data.get("legal_national_code"))
        if "economic_code" in data:
            customer.economic_code = normalize_economic_code(
                data.get("economic_code"))
        for field in _COMPANY_TEXT_FIELDS:
            # company_state is NOT manually editable: it comes from
            # the Jibit lookup provenance below, whatever was sent.
            if field != "company_state" and field in data:
                setattr(customer, field, _clean_text(data.get(field)))
        if "company_postal_code" in data:
            customer.company_postal_code = normalize_postal_code(
                data.get("company_postal_code"))
        # company_checked_at in the body is ignored for the same
        # reason — only a recorded lookup sets it.
        # Registration requirements (Reza 2026-12-15): شناسه ملی +
        # شناسه مالیاتی + company name, a recorded Jibit lookup for
        # that شناسه ملی (provenance), and the company MUST be
        # active per that lookup — an inactive company, or one that
        # was never looked up, is rejected here in the backend,
        # whatever the UI sent. Other company fields stay editable
        # after the lookup (the admin may correct address etc.);
        # state + checked-at never are. A pre-existing legal record
        # whose شناسه ملی is unchanged and which already carries a
        # check time keeps it (records created before provenance was
        # enforced are not locked out of unrelated edits).
        if not customer.legal_national_code:
            raise _bad("شناسه ملی شرکت الزامی است.")
        if not customer.economic_code:
            raise _bad("شناسه مالیاتی شرکت (کد اقتصادی) الزامی است.")
        if not customer.company_name:
            raise _bad("نام شرکت الزامی است؛ ابتدا استعلام اطلاعات حقوقی را انجام دهید.")
        provenance = _latest_legal_lookup(db, customer.legal_national_code)
        if provenance is not None:
            customer.company_state, customer.company_checked_at = provenance
        elif (not creating and prior_code == customer.legal_national_code
              and prior_checked_at and prior_state):
            customer.company_state = prior_state
            customer.company_checked_at = prior_checked_at
        else:
            raise _bad(
                "برای این شرکت استعلام اطلاعات حقوقی ثبت نشده است؛ "
                "ابتدا استعلام را انجام دهید. وضعیت شرکت فقط از "
                "نتیجه استعلام ثبت می‌شود و دستی قابل ثبت نیست.")
        if not customer.company_state:
            raise _bad("وضعیت شرکت مشخص نیست؛ ابتدا استعلام اطلاعات حقوقی را انجام دهید.")
        if customer.company_state.strip() != COMPANY_ACTIVE_STATE:
            raise _bad(
                "وضعیت شرکت «فعال» نیست "
                f"(وضعیت فعلی: {customer.company_state})؛ "
                "ثبت کاربر حقوقی برای شرکت غیرفعال ممکن نیست.")
    else:
        # Natural person: no stale company data survives a switch.
        customer.legal_national_code = None
        customer.economic_code = None
        for field in _COMPANY_TEXT_FIELDS:
            setattr(customer, field, None)
        customer.company_postal_code = None
        customer.company_checked_at = None
    _check_unique(db, customer)


def _check_unique(db: Session, customer: Customer) -> None:
    for field, label in (("email", "ایمیل"),
                         ("mobile", "شماره موبایل"),
                         ("national_code", "کدملی"),
                         ("legal_national_code", "شناسه ملی شرکت"),
                         ("economic_code", "شناسه مالیاتی شرکت")):
        value = getattr(customer, field)
        if not value:
            continue
        query = db.query(Customer).filter(getattr(Customer, field) == value)
        if customer.id:
            query = query.filter(Customer.id != customer.id)
        if query.first() is not None:
            raise HTTPException(
                status_code=409,
                detail=f"کاربری با این {label} از قبل وجود دارد.")


# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------

def customer_dict(customer: Customer) -> dict:
    try:
        permissions = json.loads(customer.permissions_json or "{}")
    except (ValueError, TypeError):
        permissions = {}
    if not isinstance(permissions, dict):
        permissions = {}
    try:
        backup_remaining = len(json.loads(customer.backup_codes or "[]"))
    except (ValueError, TypeError):
        backup_remaining = 0
    return {
        "id": customer.id,
        "full_name": customer.full_name,
        "father_name": customer.father_name,
        "birth_date": customer.birth_date,
        "age": compute_age(customer.birth_date),
        "email": customer.email,
        "mobile": customer.mobile,
        "national_code": customer.national_code,
        "customer_type": customer.customer_type or "natural",
        "legal_national_code": customer.legal_national_code,
        "economic_code": customer.economic_code,
        "company_name": customer.company_name,
        "company_register_number": customer.company_register_number,
        "company_register_date": customer.company_register_date,
        "company_registration_unit": customer.company_registration_unit,
        "company_type": customer.company_type,
        "company_state": customer.company_state,
        "company_address": customer.company_address,
        "company_total_stock": customer.company_total_stock,
        "company_signature_authority": customer.company_signature_authority,
        "company_province": customer.company_province,
        "company_city": customer.company_city,
        "company_postal_code": customer.company_postal_code,
        "company_checked_at": customer.company_checked_at,
        "status": customer.status,
        "group_id": customer.group_id,
        "group_name": customer.group.name if customer.group else None,
        "official_invoice_allowed": customer.official_invoice_allowed,
        "postal_code": customer.postal_code,
        "province": customer.province,
        "county": customer.county,
        "city": customer.city,
        "village": customer.village,
        "district": customer.district,
        "street": customer.street,
        "plaque": customer.plaque,
        "floor": customer.floor,
        "address": customer.address,
        "permissions": permissions,
        "notes": customer.notes,
        "has_password": bool(customer.hashed_password),
        "totp_enabled": bool(customer.totp_enabled),
        "backup_codes_remaining": backup_remaining,
        "mobile_verified": bool(customer.mobile_verified),
        "mobile_verified_at": customer.mobile_verified_at,
        "shahkar_status": customer.shahkar_status,
        "shahkar_matched": customer.shahkar_matched,
        "shahkar_checked_at": customer.shahkar_checked_at,
        "shahkar_message": customer.shahkar_message,
        "email_verified": bool(customer.email_verified),
        "email_verified_at": customer.email_verified_at,
        "created_at": customer.created_at,
        "updated_at": customer.updated_at,
    }


def group_dict(db: Session, group: CustomerGroup) -> dict:
    return {
        "id": group.id,
        "name": group.name,
        "description": group.description,
        "discount_percent": group.discount_percent or 0,
        "official_invoice_allowed": bool(group.official_invoice_allowed),
        "customers_count": db.query(Customer)
        .filter(Customer.group_id == group.id).count(),
        "created_at": group.created_at,
        "updated_at": group.updated_at,
    }


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------

def list_customers_query(db: Session, search: str | None = None,
                         customer_type: str | None = None,
                         status: str | None = None,
                         mobile_verified: bool | None = None,
                         email_verified: bool | None = None,
                         group_id: int | None = None):
    query = db.query(Customer)
    if search and search.strip():
        term = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            Customer.full_name.like(term, escape="\\"),
            Customer.father_name.like(term, escape="\\"),
            Customer.email.like(term, escape="\\"),
            Customer.mobile.like(term, escape="\\"),
            Customer.national_code.like(term, escape="\\"),
            Customer.postal_code.like(term, escape="\\"),
            Customer.company_name.like(term, escape="\\"),
            Customer.legal_national_code.like(term, escape="\\"),
            Customer.economic_code.like(term, escape="\\"),
        ))
    if customer_type:
        if customer_type not in CUSTOMER_TYPES:
            raise _bad("فیلتر نوع کاربر معتبر نیست.")
        query = query.filter(Customer.customer_type == customer_type)
    if status:
        if status not in STATUSES:
            raise _bad("فیلتر وضعیت معتبر نیست.")
        query = query.filter(Customer.status == status)
    if mobile_verified is not None:
        query = query.filter(Customer.mobile_verified == mobile_verified)
    if email_verified is not None:
        query = query.filter(Customer.email_verified == email_verified)
    if group_id is not None:
        query = query.filter(Customer.group_id == group_id)
    return query.order_by(Customer.id.desc())


def get_customer(db: Session, customer_id: int) -> Customer:
    customer = db.get(Customer, customer_id)
    if customer is None:
        raise HTTPException(status_code=404, detail="کاربر یافت نشد.")
    return customer


def create_customer(db: Session, data: dict) -> Customer:
    customer = Customer(status="active", permissions_json="{}")
    _apply_fields(db, customer, data, creating=True)
    password = data.get("password")
    if password:
        customer.hashed_password = hash_password(password)
    db.add(customer)
    db.commit()
    db.refresh(customer)
    return customer


def update_customer(db: Session, customer_id: int, data: dict) -> Customer:
    customer = get_customer(db, customer_id)
    _apply_fields(db, customer, data, creating=False)
    db.commit()
    db.refresh(customer)
    return customer


def delete_customer(db: Session, customer_id: int) -> Customer:
    customer = get_customer(db, customer_id)
    db.delete(customer)
    db.commit()
    return customer


def set_customer_password(db: Session, customer_id: int,
                          new_password: str) -> Customer:
    customer = get_customer(db, customer_id)
    customer.hashed_password = hash_password(new_password)
    db.commit()
    db.refresh(customer)
    return customer


# --- Groups (minimal) --------------------------------------------------------

def list_groups(db: Session) -> list[dict]:
    groups = db.query(CustomerGroup).order_by(CustomerGroup.name).all()
    return [group_dict(db, g) for g in groups]


def _check_group_name(db: Session, name: str, exclude_id=None) -> str:
    cleaned = _clean_text(name)
    if not cleaned:
        raise _bad("نام گروه الزامی است.")
    query = db.query(CustomerGroup).filter(CustomerGroup.name == cleaned)
    if exclude_id:
        query = query.filter(CustomerGroup.id != exclude_id)
    if query.first() is not None:
        raise HTTPException(
            status_code=409, detail="گروهی با این نام از قبل وجود دارد.")
    return cleaned


def create_group(db: Session, data: dict) -> dict:
    group = CustomerGroup(
        name=_check_group_name(db, data.get("name")),
        description=_clean_text(data.get("description")),
        discount_percent=float(data.get("discount_percent") or 0),
        official_invoice_allowed=data.get("official_invoice_allowed") is not False,
    )
    db.add(group)
    db.commit()
    db.refresh(group)
    return group_dict(db, group)


def update_group(db: Session, group_id: int, data: dict) -> dict:
    group = db.get(CustomerGroup, group_id)
    if group is None:
        raise HTTPException(status_code=404, detail="گروه یافت نشد.")
    if data.get("name") is not None:
        group.name = _check_group_name(db, data["name"], exclude_id=group_id)
    if "description" in data:
        group.description = _clean_text(data.get("description"))
    if data.get("discount_percent") is not None:
        group.discount_percent = float(data["discount_percent"])
    if data.get("official_invoice_allowed") is not None:
        group.official_invoice_allowed = bool(data["official_invoice_allowed"])
    db.commit()
    db.refresh(group)
    return group_dict(db, group)


def delete_group(db: Session, group_id: int) -> dict:
    group = db.get(CustomerGroup, group_id)
    if group is None:
        raise HTTPException(status_code=404, detail="گروه یافت نشد.")
    summary = {"id": group.id, "name": group.name}
    # Customers keep existing; their group_id is set NULL by the FK
    # on databases that enforce it — clear explicitly for SQLite
    # setups without FK enforcement.
    db.query(Customer).filter(Customer.group_id == group_id).update(
        {Customer.group_id: None}, synchronize_session=False)
    db.delete(group)
    db.commit()
    return summary


# ---------------------------------------------------------------------------
# Code hashing (pending OTP / email codes)
# ---------------------------------------------------------------------------

def _hash_code(customer_id: int, purpose: str, code: str) -> str:
    return hmac.new(
        SECRET_KEY.encode("utf-8"),
        f"customer:{customer_id}:{purpose}:{code}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _code_matches(customer_id: int, purpose: str, code: str,
                  stored_hash: str | None) -> bool:
    if not stored_hash:
        return False
    return hmac.compare_digest(
        _hash_code(customer_id, purpose, code), stored_hash)


def _generate_code(length: int) -> str:
    length = min(8, max(5, int(length)))
    return f"{secrets.randbelow(10 ** length):0{length}d}"


# ---------------------------------------------------------------------------
# Postal inquiry (Jibit)
# ---------------------------------------------------------------------------

# Jibit addressInfo key -> customer field.
_POSTAL_FIELD_MAP = {
    "postalCode": "postal_code",
    "province": "province",
    "county": "county",
    "city": "city",
    "village": "village",
    "district": "district",
    "street": "street",
    "no": "plaque",
    "floor": "floor",
    "address": "address",
}


def postal_lookup(db: Session, actor_email: str, postal_code: str,
                  client) -> dict:
    """Run the Jibit postal inquiry and map the result onto the
    customer address fields. Feature-toggle + permission checks
    live in the router (like /api/jibit/query); the inquiry is
    recorded in the Jibit history + audit log by the router."""
    from services import jibit as jibit_service

    code = normalize_postal_code(postal_code)
    if not code:
        raise _bad("کدپستی الزامی است.")
    result = client.query(db, "postal.address", {"code": code})
    info = (result.get("result") or {}).get("addressInfo") or {}
    address = {field: (str(info[key]).strip() or None)
               for key, field in _POSTAL_FIELD_MAP.items()
               if info.get(key) not in (None, "")}
    address.setdefault("postal_code", code)
    jibit_service.record_history(
        db, actor_email, "postal.address", {"code": code}, "success",
        result=result.get("result"), track_id=result.get("track_id"))
    return {"address": address, "track_id": result.get("track_id")}


# ---------------------------------------------------------------------------
# Legal identity inquiry (Jibit getLegalIdentity)
# ---------------------------------------------------------------------------

# Jibit legalIdentityInfo key -> customer company field.
_LEGAL_FIELD_MAP = {
    "name": "company_name",
    "nationalCode": "legal_national_code",
    "economicCode": "economic_code",
    "registerNumber": "company_register_number",
    "registerDate": "company_register_date",
    "registrationUnitTitle": "company_registration_unit",
    "companyTypeDescription": "company_type",
    "state": "company_state",
    "address": "company_address",
    "totalStock": "company_total_stock",
    "signatureAuthority": "company_signature_authority",
    "postalCode": "company_postal_code",
}


def _legal_value_text(value) -> str | None:
    """Company field values arrive as strings, numbers, or (for
    صاحبان امضا) possibly a list — store readable text."""
    if value is None or value == "":
        return None
    if isinstance(value, list):
        parts = []
        for item in value:
            if isinstance(item, dict):
                name = " ".join(str(item.get(k) or "").strip()
                                for k in ("firstName", "lastName")).strip()
                parts.append(name or str(item))
            else:
                parts.append(str(item))
        return "، ".join(p for p in parts if p) or None
    return str(value).strip() or None


def legal_lookup(db: Session, actor_email: str,
                 legal_national_code: str, client) -> dict:
    """Run the Jibit getLegalIdentity inquiry and map the result
    onto the customer company fields. Feature-toggle + permission
    checks live in the router (like postal_lookup); the inquiry is
    recorded in the Jibit history. ``active`` mirrors the company
    state so the UI can warn before save — the backend still
    rejects an inactive company on create/update."""
    from services import jibit as jibit_service

    code = normalize_legal_national_code(legal_national_code)
    if not code:
        raise _bad("شناسه ملی شرکت الزامی است.")
    result = client.query(db, "identity.legal", {"nationalCode": code})
    info = (result.get("result") or {}).get("legalIdentityInfo") or {}
    company = {}
    for key, field in _LEGAL_FIELD_MAP.items():
        text = _legal_value_text(info.get(key))
        if text:
            company[field] = text
    address_info = info.get("addressInfo") or {}
    if address_info.get("province"):
        company["company_province"] = str(address_info["province"]).strip()
    if address_info.get("city"):
        company["company_city"] = str(address_info["city"]).strip()
    company.setdefault("legal_national_code", code)
    company["company_checked_at"] = utcnow().isoformat()
    jibit_service.record_history(
        db, actor_email, "identity.legal", {"nationalCode": code},
        "success", result=result.get("result"),
        track_id=result.get("track_id"))
    return {
        "company": company,
        "active": (company.get("company_state") or "").strip()
        == COMPANY_ACTIVE_STATE,
        "track_id": result.get("track_id"),
    }


# ---------------------------------------------------------------------------
# Mobile verification: OTP via IPPanel, then Shahkar
# ---------------------------------------------------------------------------

def _send_customer_sms(db: Session, mobile: str, code: str,
                       customer: Customer) -> bool:
    """Dedicated customer pattern when configured (and IPPanel is
    the active provider), else the editable free-text template —
    the login/2FA pattern shape. A failed pattern send never
    silently falls back to free text."""
    from services import sms as sms_service
    from services.template_render import render_template_text

    pattern = (get_setting_default(db, "customer_sms_pattern", "") or "").strip()
    if pattern and sms_service.active_provider(db) == "ippanel":
        var_name = (
            get_setting_default(db, "customer_sms_pattern_var", "code") or ""
        ).strip() or "code"
        return sms_service.send_pattern_sms(db, mobile, pattern, {var_name: code})
    template = (
        get_setting_default(db, "customer_sms_text", "") or ""
    ).strip() or "کد تأیید شماره موبایل شما: %code%"
    site = get_setting_default(db, "site_name", "License Manager Pro")
    text = render_template_text(
        template,
        {"code": code, "site_name": site, "client_name": customer.full_name,
         "user_email": customer.email or ""},
        template.replace("%code%", code),
    )
    return sms_service.send_sms(db, mobile, text)


def send_mobile_otp(db: Session, customer_id: int) -> dict:
    """Send a fresh OTP to the customer's mobile. The login-SMS OTP
    policy settings govern length/TTL/cooldown/max-resends/block;
    state lives on the customer row (hashed code only)."""
    customer = get_customer(db, customer_id)
    if not customer.mobile:
        raise _bad("برای این کاربر شماره موبایلی ثبت نشده است.")
    policy = login_sms_code_settings(db)
    now = utcnow()
    if customer.mobile_otp_blocked_until and now < customer.mobile_otp_blocked_until:
        retry = int((customer.mobile_otp_blocked_until - now).total_seconds()) + 1
        raise HTTPException(status_code=429, detail={
            "code": "otp_blocked",
            "message": "ارسال کد موقتاً مسدود است؛ کمی بعد دوباره تلاش کنید.",
            "retry_after_seconds": retry,
        })
    if customer.mobile_otp_blocked_until and now >= customer.mobile_otp_blocked_until:
        customer.mobile_otp_blocked_until = None
        customer.mobile_otp_resend_count = 0
        customer.mobile_otp_last_sent_at = None
    # An expired code resets the resend cycle (login-SMS semantics).
    if (customer.mobile_otp_expires_at
            and now > customer.mobile_otp_expires_at
            and customer.mobile_otp_last_sent_at):
        customer.mobile_otp_resend_count = 0
        customer.mobile_otp_last_sent_at = None
    if customer.mobile_otp_last_sent_at:
        elapsed = (now - customer.mobile_otp_last_sent_at).total_seconds()
        if elapsed < policy["resend_cooldown_seconds"]:
            retry = int(policy["resend_cooldown_seconds"] - elapsed) + 1
            raise HTTPException(status_code=429, detail={
                "code": "otp_cooldown",
                "message": "برای ارسال دوباره کد کمی صبر کنید.",
                "retry_after_seconds": retry,
            })
        if customer.mobile_otp_resend_count >= policy["max_resends"]:
            customer.mobile_otp_blocked_until = now + timedelta(
                seconds=policy["resend_block_seconds"])
            customer.mobile_otp_hash = None
            customer.mobile_otp_expires_at = None
            db.commit()
            raise HTTPException(status_code=429, detail={
                "code": "otp_blocked",
                "message": "تعداد ارسال کد به سقف رسیده است؛ ارسال موقتاً مسدود شد.",
                "retry_after_seconds": policy["resend_block_seconds"],
            })
    code = _generate_code(policy["code_length"])
    if not _send_customer_sms(db, customer.mobile, code, customer):
        raise HTTPException(status_code=503, detail={
            "code": "sms_send_failed",
            "message": "ارسال پیامک انجام نشد؛ تنظیمات پیامک (آی‌پی‌پنل) را بررسی کنید.",
        })
    is_resend = customer.mobile_otp_last_sent_at is not None
    customer.mobile_otp_hash = _hash_code(customer.id, "mobile", code)
    customer.mobile_otp_expires_at = now + timedelta(
        seconds=policy["ttl_seconds"])
    customer.mobile_otp_attempts = 0
    customer.mobile_otp_last_sent_at = now
    customer.mobile_otp_resend_count = (
        customer.mobile_otp_resend_count + 1 if is_resend else 0)
    db.commit()
    return {
        "sent": True,
        "expires_in": policy["ttl_seconds"],
        "resend_cooldown_seconds": policy["resend_cooldown_seconds"],
        "resends_remaining": max(
            0, policy["max_resends"] - customer.mobile_otp_resend_count),
    }


def _run_shahkar(db: Session, actor_email: str, customer: Customer,
                 client, can_query_jibit: bool) -> dict:
    """Jibit Shahkar match after a correct OTP. Never raises: every
    outcome is stored on the customer and returned as
    {status, matched, message, checked_at}."""
    from services import jibit as jibit_service
    from services.features import is_feature_enabled

    now = utcnow()

    def store(status, matched, message):
        customer.shahkar_status = status
        customer.shahkar_matched = matched
        customer.shahkar_checked_at = now
        customer.shahkar_message = message
        db.commit()
        return {"status": status, "matched": matched,
                "message": message, "checked_at": now}

    if not customer.national_code:
        return store(
            "unavailable", None,
            "کدملی کاربر ثبت نشده است؛ استعلام شاهکار انجام نشد.")
    if not is_feature_enabled(db, "jibit"):
        return store(
            "unavailable", None,
            "سیستم استعلام جیبیت غیرفعال است؛ استعلام شاهکار انجام نشد. "
            "مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند.")
    if not can_query_jibit:
        return store(
            "unavailable", None,
            "دسترسی استعلام جیبیت برای این مدیر فعال نیست؛ "
            "استعلام شاهکار انجام نشد.")
    if not jibit_service.public_config(db)["configured"]:
        return store(
            "unavailable", None,
            "کلیدهای جیبیت هنوز تنظیم نشده‌اند؛ استعلام شاهکار انجام نشد.")
    inputs = {"nationalCode": customer.national_code,
              "mobileNumber": customer.mobile}
    try:
        result = client.query(db, "matching.nationalcode_mobile", inputs)
    except jibit_service.JibitError as exc:
        jibit_service.record_history(
            db, actor_email, "matching.nationalcode_mobile", inputs,
            "failure", error_code=exc.code, error_message=exc.message,
            track_id=exc.track_id)
        return store("error", None,
                     f"استعلام شاهکار انجام نشد: {exc.message}")
    payload = result.get("result") or {}
    matched = payload.get("matched")
    jibit_service.record_history(
        db, actor_email, "matching.nationalcode_mobile", inputs,
        "success", result=payload, track_id=result.get("track_id"))
    if matched is True:
        return store("matched", True,
                     "کدملی و شماره موبایل با هم تطابق دارند (شاهکار).")
    if matched is False:
        return store("not_matched", False,
                     "کدملی و شماره موبایل با هم تطابق ندارند (شاهکار).")
    return store("error", None,
                 "نتیجه استعلام شاهکار نامشخص است.")


def confirm_mobile_otp(db: Session, actor_email: str, customer_id: int,
                       code: str, client,
                       can_query_jibit: bool) -> dict:
    """Admin enters the code the customer received. On a correct
    code the mobile is verified and THEN Shahkar runs."""
    customer = get_customer(db, customer_id)
    if not customer.mobile_otp_hash:
        raise _bad("کد تأییدی برای این کاربر ارسال نشده است.")
    if (customer.mobile_otp_expires_at
            and utcnow() > customer.mobile_otp_expires_at):
        customer.mobile_otp_hash = None
        db.commit()
        raise _bad("کد تأیید منقضی شده است؛ کد جدیدی ارسال کنید.")
    if customer.mobile_otp_attempts >= MAX_CODE_ATTEMPTS:
        customer.mobile_otp_hash = None
        db.commit()
        raise _bad("تعداد تلاش‌ها به سقف رسیده است؛ کد جدیدی ارسال کنید.")
    entered = normalize_code_digits(str(code or ""))
    if not _code_matches(customer.id, "mobile", entered,
                         customer.mobile_otp_hash):
        customer.mobile_otp_attempts += 1
        if customer.mobile_otp_attempts >= MAX_CODE_ATTEMPTS:
            customer.mobile_otp_hash = None
        db.commit()
        raise _bad("کد تأیید درست نیست.")
    customer.mobile_otp_hash = None
    customer.mobile_otp_expires_at = None
    customer.mobile_otp_attempts = 0
    customer.mobile_otp_resend_count = 0
    customer.mobile_otp_last_sent_at = None
    customer.mobile_otp_blocked_until = None
    customer.mobile_verified = True
    customer.mobile_verified_at = utcnow()
    db.commit()
    shahkar = _run_shahkar(db, actor_email, customer, client,
                           can_query_jibit)
    db.refresh(customer)
    return {"customer": customer_dict(customer), "shahkar": shahkar}


# ---------------------------------------------------------------------------
# Email verification
# ---------------------------------------------------------------------------

def send_email_verification(db: Session, customer_id: int,
                            base_url: str = "") -> dict:
    """Email a verification code + token link (existing mail service
    + the customer_email_verification template)."""
    from services import mail as mail_service
    from services.templates import render_template

    customer = get_customer(db, customer_id)
    if not customer.email:
        raise _bad("برای این کاربر ایمیلی ثبت نشده است.")
    code = _generate_code(6)
    token = secrets.token_urlsafe(32)
    domain = (get_setting_default(db, "panel_domain", "") or "").strip()
    if domain:
        link = f"https://{domain}/admin/customers?email_token={token}"
    elif base_url:
        link = (base_url.rstrip("/")
                + f"/admin/customers?email_token={token}")
    else:
        link = ""
    subject, body = render_template(db, "customer_email_verification", {
        "code": code,
        "link": link,
        "client_name": customer.full_name,
        "user_email": customer.email,
    })
    sent, _error = mail_service.send_mail_detailed(
        db, customer.email, subject, body)
    from services import finance as finance_service
    finance_service.log_email(
        db, customer.id, customer.email, subject, body,
        status="sent" if sent else "failed", error=_error)
    if not sent:
        raise HTTPException(status_code=503, detail={
            "code": "email_send_failed",
            "message": "ارسال ایمیل انجام نشد؛ تنظیمات ایمیل (SMTP) را بررسی کنید.",
        })
    customer.email_code_hash = _hash_code(customer.id, "email", code)
    customer.email_token_hash = _hash_code(customer.id, "email_token", token)
    customer.email_code_expires_at = utcnow() + timedelta(
        seconds=EMAIL_CODE_TTL_SECONDS)
    customer.email_code_attempts = 0
    db.commit()
    return {"sent": True, "expires_in": EMAIL_CODE_TTL_SECONDS}


def _mark_email_verified(db: Session, customer: Customer) -> dict:
    customer.email_verified = True
    customer.email_verified_at = utcnow()
    customer.email_code_hash = None
    customer.email_token_hash = None
    customer.email_code_expires_at = None
    customer.email_code_attempts = 0
    db.commit()
    db.refresh(customer)
    return {"customer": customer_dict(customer)}


def confirm_email_code(db: Session, customer_id: int, code: str) -> dict:
    """Admin confirms with the code (or the token from the link)."""
    customer = get_customer(db, customer_id)
    if not customer.email_code_hash and not customer.email_token_hash:
        raise _bad("ایمیل تأییدی برای این کاربر ارسال نشده است.")
    if (customer.email_code_expires_at
            and utcnow() > customer.email_code_expires_at):
        customer.email_code_hash = None
        customer.email_token_hash = None
        db.commit()
        raise _bad("کد تأیید ایمیل منقضی شده است؛ دوباره ارسال کنید.")
    if customer.email_code_attempts >= MAX_CODE_ATTEMPTS:
        customer.email_code_hash = None
        customer.email_token_hash = None
        db.commit()
        raise _bad("تعداد تلاش‌ها به سقف رسیده است؛ ایمیل را دوباره ارسال کنید.")
    entered = str(code or "").strip()
    ok = (
        _code_matches(customer.id, "email",
                      normalize_code_digits(entered),
                      customer.email_code_hash)
        or _code_matches(customer.id, "email_token", entered,
                         customer.email_token_hash)
    )
    if not ok:
        customer.email_code_attempts += 1
        if customer.email_code_attempts >= MAX_CODE_ATTEMPTS:
            customer.email_code_hash = None
            customer.email_token_hash = None
        db.commit()
        raise _bad("کد تأیید ایمیل درست نیست.")
    return _mark_email_verified(db, customer)


def confirm_email_token(db: Session, token: str) -> dict:
    """Confirm from the emailed token link alone (no customer id in
    the link): find the customer whose stored token hash matches.
    The token is 32 random bytes, so scanning pending hashes is not
    a guessing oracle; attempts are not charged to non-matching
    customers. Expiry is enforced exactly like the code path."""
    entered = str(token or "").strip()
    if not entered:
        raise _bad("لینک تأیید ایمیل معتبر نیست.")
    pending = (
        db.query(Customer)
        .filter(Customer.email_token_hash.isnot(None))
        .all()
    )
    for customer in pending:
        if not _code_matches(customer.id, "email_token", entered,
                             customer.email_token_hash):
            continue
        if (customer.email_code_expires_at
                and utcnow() > customer.email_code_expires_at):
            customer.email_code_hash = None
            customer.email_token_hash = None
            db.commit()
            raise _bad("لینک تأیید ایمیل منقضی شده است؛ دوباره ارسال کنید.")
        if customer.email_code_attempts >= MAX_CODE_ATTEMPTS:
            customer.email_code_hash = None
            customer.email_token_hash = None
            db.commit()
            raise _bad("تعداد تلاش‌ها به سقف رسیده است؛ ایمیل را دوباره ارسال کنید.")
        return _mark_email_verified(db, customer)
    raise _bad("لینک تأیید ایمیل معتبر نیست یا قبلاً استفاده شده است.")


def mark_email_verified(db: Session, customer_id: int) -> dict:
    """Admin marks the email verified manually (no code)."""
    customer = get_customer(db, customer_id)
    if not customer.email:
        raise _bad("برای این کاربر ایمیلی ثبت نشده است.")
    return _mark_email_verified(db, customer)


# ---------------------------------------------------------------------------
# Customer TOTP 2FA (admin-provisioned)
# ---------------------------------------------------------------------------

def setup_customer_totp(db: Session, customer_id: int) -> dict:
    """Fresh secret + QR (shown once). 2FA stays OFF until a correct
    code enables it — the admin 2FA shape (services/twofa.py)."""
    import pyotp

    from services.settings import get_setting_default as _setting
    from services.twofa import _new_secret, _qr_data_url

    customer = get_customer(db, customer_id)
    secret = _new_secret()
    customer.totp_secret = secret
    customer.totp_enabled = False
    customer.backup_codes = "[]"
    db.commit()
    issuer = _setting(db, "site_name", "LicenseManagerPro")
    account = customer.email or customer.mobile or f"customer-{customer.id}"
    otpauth_url = pyotp.TOTP(secret).provisioning_uri(
        name=account, issuer_name=issuer)
    return {
        "secret": secret,
        "otpauth_url": otpauth_url,
        "qr_data_url": _qr_data_url(otpauth_url),
    }


def enable_customer_totp(db: Session, customer_id: int, code: str) -> dict:
    import pyotp

    from services.twofa import _new_backup_codes

    customer = get_customer(db, customer_id)
    if not customer.totp_secret:
        raise _bad("راه‌اندازی تأیید دومرحله‌ای شروع نشده است.")
    if customer.totp_enabled:
        raise _bad("تأیید دومرحله‌ای از قبل فعال است.")
    if not pyotp.TOTP(customer.totp_secret).verify(
            normalize_code_digits(str(code or "")), valid_window=1):
        raise _bad("کد تأیید دومرحله‌ای درست نیست.")
    plain, hashed = _new_backup_codes()
    customer.totp_enabled = True
    customer.backup_codes = json.dumps(hashed)
    db.commit()
    db.refresh(customer)
    return {"customer": customer_dict(customer), "backup_codes": plain}


def disable_customer_totp(db: Session, customer_id: int) -> dict:
    customer = get_customer(db, customer_id)
    customer.totp_enabled = False
    customer.totp_secret = None
    customer.backup_codes = "[]"
    db.commit()
    db.refresh(customer)
    return {"customer": customer_dict(customer)}
