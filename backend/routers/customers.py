"""Customer routes (کاربران) — prefix /api/customers.

Admin-side only (Reza 2026-12-15): customers are natural (حقیقی)
or legal (حقوقی) persons,
DISTINCT from admin users (مدیران, /api/users). Categorized
permissions, default none (main admin via "*"):
- customers:read    list, detail, groups list
- customers:create  add customer, add group
- customers:update  edit customer, edit group
- customers:delete  delete customer/group
- customers:verify  mobile OTP + Shahkar, email verification,
                    customer password change, customer 2FA
The Jibit postal + legal-identity lookups additionally need
jibit:query and the Jibit feature switch on (existing Jibit gates);
a legal customer whose company state is not «فعال» is rejected on
create/update in the service layer;
Shahkar inside the mobile-confirm flow degrades gracefully with a
Persian message when Jibit is off/unconfigured/not permitted.
Every mutation is audit-logged; secrets/codes never are.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from database import get_db
from models import User
from schemas import (
    CustomerCodeRequest,
    CustomerCreateRequest,
    CustomerGroupCreateRequest,
    CustomerGroupResponse,
    CustomerGroupUpdateRequest,
    CustomerLegalLookupRequest,
    CustomerPasswordRequest,
    CustomerPostalLookupRequest,
    CustomerResponse,
    CustomerUpdateRequest,
    MessageResponse,
)
from services import customers as customer_service
from services import jibit as jibit_service
from services.audit import log_audit
from services.features import is_feature_enabled, feature_disabled_error
from utils.auth import get_current_user
from utils.pagination import Pagination, pagination_params
from utils.permissions import require_permission, user_has_permission

router = APIRouter()


def get_jibit_client() -> jibit_service.JibitClient:
    """Dependency hook — tests override it with a fake transport
    (same hook as routers/jibit.py)."""
    return jibit_service.JibitClient()


def _audit(db, user, action, customer_id, details=None, result="success"):
    log_audit(db, user.email, action, "customer", customer_id,
              details or {}, result=result)


# --- Groups (registered before /{customer_id}) ------------------------------

@router.get("/groups", response_model=list[CustomerGroupResponse])
def list_groups(
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("customers:read")),
):
    return customer_service.list_groups(db)


@router.post("/groups", response_model=CustomerGroupResponse, status_code=201)
def create_group(
    request: CustomerGroupCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:create")),
):
    group = customer_service.create_group(db, request.model_dump())
    log_audit(db, current_user.email, "customer_group.create",
              "customer_group", group["id"], {"name": group["name"]})
    return group


@router.put("/groups/{group_id}", response_model=CustomerGroupResponse)
def update_group(
    group_id: int,
    request: CustomerGroupUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:update")),
):
    group = customer_service.update_group(
        db, group_id, request.model_dump(exclude_unset=True))
    log_audit(db, current_user.email, "customer_group.update",
              "customer_group", group_id, {"name": group["name"]})
    return group


@router.delete("/groups/{group_id}", response_model=MessageResponse)
def delete_group(
    group_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:delete")),
):
    summary = customer_service.delete_group(db, group_id)
    log_audit(db, current_user.email, "customer_group.delete",
              "customer_group", group_id, {"name": summary["name"]})
    return {"message": "Customer group deleted successfully"}


# --- Postal lookup (Jibit; before /{customer_id}) ----------------------------

@router.post("/postal-lookup")
def postal_lookup(
    request: CustomerPostalLookupRequest,
    db: Session = Depends(get_db),
    client: jibit_service.JibitClient = Depends(get_jibit_client),
    current_user: User = Depends(get_current_user),
):
    """استعلام کد پستی for the customer form. Needs a customer
    write permission (the form is add/edit) AND jibit:query, with
    the Jibit feature switch on — the existing Jibit gates."""
    if not (user_has_permission(current_user, "customers:create")
            or user_has_permission(current_user, "customers:update")):
        raise HTTPException(
            status_code=403,
            detail="Permission 'customers:create' or 'customers:update' required")
    if not user_has_permission(current_user, "jibit:query"):
        raise HTTPException(
            status_code=403, detail="Permission 'jibit:query' required")
    if not is_feature_enabled(db, "jibit"):
        raise feature_disabled_error("jibit")
    try:
        result = customer_service.postal_lookup(
            db, current_user.email, request.postal_code, client)
    except jibit_service.JibitError as exc:
        log_audit(db, current_user.email, "customer.postal_lookup",
                  "customer", None,
                  {"code": exc.code, "track_id": exc.track_id},
                  result="failure")
        jibit_service.record_history(
            db, current_user.email, "postal.address",
            {"code": customer_service.digits_only(request.postal_code)},
            "failure", error_code=exc.code,
            error_message=exc.message, track_id=exc.track_id)
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail()) from exc
    log_audit(db, current_user.email, "customer.postal_lookup",
              "customer", None, {"track_id": result.get("track_id")})
    return result


@router.post("/legal-lookup")
def legal_lookup(
    request: CustomerLegalLookupRequest,
    db: Session = Depends(get_db),
    client: jibit_service.JibitClient = Depends(get_jibit_client),
    current_user: User = Depends(get_current_user),
):
    """استعلام اطلاعات حقوقی (Jibit getLegalIdentity) for the legal
    customer form. Same gates as the postal lookup: a customer
    write permission AND jibit:query, Jibit feature switch on."""
    if not (user_has_permission(current_user, "customers:create")
            or user_has_permission(current_user, "customers:update")):
        raise HTTPException(
            status_code=403,
            detail="Permission 'customers:create' or 'customers:update' required")
    if not user_has_permission(current_user, "jibit:query"):
        raise HTTPException(
            status_code=403, detail="Permission 'jibit:query' required")
    if not is_feature_enabled(db, "jibit"):
        raise feature_disabled_error("jibit")
    try:
        result = customer_service.legal_lookup(
            db, current_user.email, request.legal_national_code, client)
    except jibit_service.JibitError as exc:
        log_audit(db, current_user.email, "customer.legal_lookup",
                  "customer", None,
                  {"code": exc.code, "track_id": exc.track_id},
                  result="failure")
        jibit_service.record_history(
            db, current_user.email, "identity.legal",
            {"nationalCode": customer_service.digits_only(
                request.legal_national_code)},
            "failure", error_code=exc.code,
            error_message=exc.message, track_id=exc.track_id)
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail()) from exc
    log_audit(db, current_user.email, "customer.legal_lookup",
              "customer", None,
              {"track_id": result.get("track_id"),
               "active": result.get("active")})
    return result


# --- CRUD ---------------------------------------------------------------------

@router.get("", response_model=list[CustomerResponse])
def list_customers(
    response: Response,
    search: str | None = Query(None),
    customer_type: str | None = Query(None),
    status: str | None = Query(None),
    mobile_verified: bool | None = Query(None),
    email_verified: bool | None = Query(None),
    group_id: int | None = Query(None),
    page: Pagination = Depends(pagination_params),
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("customers:read")),
):
    query = customer_service.list_customers_query(
        db, search=search, customer_type=customer_type, status=status,
        mobile_verified=mobile_verified,
        email_verified=email_verified, group_id=group_id)
    total = query.count()
    rows = query.offset(page.skip).limit(page.limit).all()
    response.headers["X-Total-Count"] = str(total)
    return [customer_service.customer_dict(c) for c in rows]


@router.post("", response_model=CustomerResponse, status_code=201)
def create_customer(
    request: CustomerCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:create")),
):
    customer = customer_service.create_customer(
        db, request.model_dump(exclude_unset=True))
    _audit(db, current_user, "customer.create", customer.id,
           {"full_name": customer.full_name, "email": customer.email,
            "mobile": customer.mobile,
            "customer_type": customer.customer_type,
            "company_name": customer.company_name})
    return customer_service.customer_dict(customer)


@router.get("/{customer_id}", response_model=CustomerResponse)
def get_customer(
    customer_id: int,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("customers:read")),
):
    """Rich detail for the (separate-domain) user detail page."""
    return customer_service.customer_dict(
        customer_service.get_customer(db, customer_id))


@router.put("/{customer_id}", response_model=CustomerResponse)
def update_customer(
    customer_id: int,
    request: CustomerUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:update")),
):
    customer = customer_service.update_customer(
        db, customer_id, request.model_dump(exclude_unset=True))
    _audit(db, current_user, "customer.update", customer.id,
           {"full_name": customer.full_name, "status": customer.status})
    return customer_service.customer_dict(customer)


@router.delete("/{customer_id}", response_model=MessageResponse)
def delete_customer(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:delete")),
):
    customer = customer_service.delete_customer(db, customer_id)
    _audit(db, current_user, "customer.delete", customer_id,
           {"full_name": customer.full_name})
    return {"message": "Customer deleted successfully"}


# --- Password + 2FA (customers:verify) ---------------------------------------

@router.post("/{customer_id}/password", response_model=CustomerResponse)
def set_password(
    customer_id: int,
    request: CustomerPasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    customer = customer_service.set_customer_password(
        db, customer_id, request.new_password)
    _audit(db, current_user, "customer.password_change", customer_id, {})
    return customer_service.customer_dict(customer)


@router.post("/{customer_id}/2fa/setup")
def setup_2fa(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.setup_customer_totp(db, customer_id)
    _audit(db, current_user, "customer.2fa_setup", customer_id, {})
    return result


@router.post("/{customer_id}/2fa/enable")
def enable_2fa(
    customer_id: int,
    request: CustomerCodeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.enable_customer_totp(
        db, customer_id, request.code)
    _audit(db, current_user, "customer.2fa_enable", customer_id, {})
    return result


@router.post("/{customer_id}/2fa/disable")
def disable_2fa(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.disable_customer_totp(db, customer_id)
    _audit(db, current_user, "customer.2fa_disable", customer_id, {})
    return result


# --- Mobile verification (OTP + Shahkar) --------------------------------------

@router.post("/{customer_id}/mobile/send-otp")
def send_mobile_otp(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    try:
        result = customer_service.send_mobile_otp(db, customer_id)
    except HTTPException as exc:
        _audit(db, current_user, "customer.mobile_otp_send", customer_id,
               {"status": exc.status_code}, result="failure")
        raise
    _audit(db, current_user, "customer.mobile_otp_send", customer_id, {})
    return result


@router.post("/{customer_id}/mobile/confirm")
def confirm_mobile_otp(
    customer_id: int,
    request: CustomerCodeRequest,
    db: Session = Depends(get_db),
    client: jibit_service.JibitClient = Depends(get_jibit_client),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.confirm_mobile_otp(
        db, current_user.email, customer_id, request.code, client,
        can_query_jibit=user_has_permission(current_user, "jibit:query"))
    _audit(db, current_user, "customer.mobile_verify", customer_id,
           {"shahkar_status": result["shahkar"]["status"],
            "shahkar_matched": result["shahkar"]["matched"]})
    return result


# --- Email verification --------------------------------------------------------

@router.post("/email/confirm-token")
def confirm_email_token(
    request: CustomerCodeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    """The emailed verification link lands on
    /admin/customers?email_token=…; the page posts the token here
    (the link carries no customer id) and the matching customer's
    email is verified."""
    result = customer_service.confirm_email_token(db, request.code)
    _audit(db, current_user, "customer.email_verify",
           result["customer"]["id"], {"method": "token_link"})
    return result


@router.post("/{customer_id}/email/send")
def send_email_verification(
    customer_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    try:
        result = customer_service.send_email_verification(
            db, customer_id, base_url=str(request.base_url))
    except HTTPException as exc:
        _audit(db, current_user, "customer.email_verify_send", customer_id,
               {"status": exc.status_code}, result="failure")
        raise
    _audit(db, current_user, "customer.email_verify_send", customer_id, {})
    return result


@router.post("/{customer_id}/email/confirm")
def confirm_email_code(
    customer_id: int,
    request: CustomerCodeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.confirm_email_code(
        db, customer_id, request.code)
    _audit(db, current_user, "customer.email_verify", customer_id,
           {"method": "code"})
    return result


@router.post("/{customer_id}/email/mark-verified")
def mark_email_verified(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:verify")),
):
    result = customer_service.mark_email_verified(db, customer_id)
    _audit(db, current_user, "customer.email_verify", customer_id,
           {"method": "manual"})
    return result


@router.post("/{customer_id}/impersonate")
def impersonate_customer(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("customers:read")),
):
    """«ورود به عنوان مشتری» — audit-logged stub until the customer
    area exists; never issues a customer session."""
    customer = customer_service.get_customer(db, customer_id)
    _audit(db, current_user, "customer.impersonate", customer_id,
           {"full_name": customer.full_name})
    return {
        "message": "ناحیه کاربری مشتری هنوز فعال نشده است؛ "
                   "این درخواست در تاریخچه فعالیت‌ها ثبت شد.",
        "customer_id": customer_id,
    }
