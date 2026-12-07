"""IPPanel Edge API routes (v3.0.14). Mounted at /api/ippanel.

Every endpoint requires panel auth (``get_current_user``) and reads the
IPPanel ``api_key`` from the stored SMS settings; if no key is
configured the route raises 400 "IPPanel is not configured". The auth
routes (login / OTP / forgot-password / logout / check-token) take
credentials in the request body instead of the stored key.

Credit is NOT duplicated here — GET /api/sms/balance stays the credit
endpoint (Edge: GET /api/payment/credit/mine).

All upstream calls are mocked in tests (the live Edge API is down);
provider failures surface as 502, auth failures as 401, and a 404
from IPPanel (e.g. cancelling an unknown scheduled message) as 404.
"""
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services import sms as sms_service
from services import sms_ippanel as ippanel
from utils.auth import get_current_user

router = APIRouter()


def _api_key(db: Session) -> str:
    cfg = sms_service.get_sms_config(db)
    fields = (cfg.get("providers") or {}).get("ippanel") or {}
    api_key = (fields.get("api_key") or "").strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="IPPanel is not configured")
    return api_key


def _wrap(fn):
    """Run an ippanel service call, mapping provider errors to HTTP."""
    try:
        return fn()
    except ippanel.IppanelAuthError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    except ippanel.IppanelError as exc:
        status = exc.status_code if exc.status_code in (400, 404, 409, 422) else 502
        raise HTTPException(status_code=status, detail=str(exc)) from exc


async def _read_upload(file: UploadFile):
    content = await file.read()
    return (file.filename or "file", content, file.content_type or "application/octet-stream")


# --- request models (router-local, following routers/sms.py style) ------

class AuthLoginRequest(BaseModel):
    username: str
    password: str


class AuthOtpRequest(BaseModel):
    token: str


class AuthConfirmOtpRequest(BaseModel):
    token: str
    otp: str


class AuthForgotRequest(BaseModel):
    username: str
    mobile: str


class AuthChangePasswordRequest(BaseModel):
    token: str
    otp: str
    password: str


class AuthTokenRequest(BaseModel):
    token: str


class SendRequest(BaseModel):
    model_config = {"extra": "allow"}
    sending_type: str
    from_number: str | None = None
    message: str | None = None
    params: list | dict | None = None
    code: str | None = None
    recipients: list | None = None
    phonebook: dict | None = None
    other_recipients: list | None = None
    send_time: str | None = None


class SendViaUrlRequest(BaseModel):
    sender: str
    message: str
    to: str
    apikey: str | None = None
    username: str | None = None
    password: str | None = None


class CancelRequest(BaseModel):
    message_outbox_id: int


class CalculatePriceRequest(BaseModel):
    number: str
    message: str


class PatternRequest(BaseModel):
    description: str
    is_share: bool = False
    message: str
    variable: list = Field(default_factory=list)
    title: str | None = None
    website: str | None = None


class PatternUpdateRequest(BaseModel):
    model_config = {"extra": "allow"}
    description: str | None = None
    is_share: bool | None = None
    message: str | None = None
    variable: list | None = None
    title: str | None = None
    website: str | None = None


class InboxRequest(BaseModel):
    page: int = 1
    per_page: int = 10
    from_id: int | None = None


class NumberAssignRequest(BaseModel):
    model_config = {"extra": "allow"}
    number_id: int | None = None
    number: str | None = None
    target_user_id: int | None = None
    target_user: str | None = None
    send: bool | None = None
    gets: bool | None = None


class OutboxRequest(BaseModel):
    page: int = 1
    limit: int = 10
    filters: dict | None = None


class UserCreateRequest(BaseModel):
    model_config = {"extra": "allow"}
    user_name: str
    password: str
    national_code: str
    mobile_number: str
    birth_date: str
    acl_id: int
    name_family: str | None = None
    email: str | None = None
    description: str | None = None
    company: str | None = None
    expire_time: str | None = None
    zip_code: str | None = None
    tell: str | None = None
    address: str | None = None


class UserUpdateRequest(BaseModel):
    model_config = {"extra": "allow"}
    user_id: int
    name: str | None = None
    name_family: str | None = None
    password: str | None = None
    company: str | None = None
    email: str | None = None
    tell: str | None = None
    acl_id: int | None = None
    description: str | None = None
    expire_time: str | None = None
    status: str | None = None
    send_block: str | None = None
    special_disc: int | None = None
    is_bought_panel: int | None = None


class CheckExistRequest(BaseModel):
    user_name: str


class DocumentRemoveRequest(BaseModel):
    document_id: int


class PhonebookCreateRequest(BaseModel):
    title: str
    options: list | None = None


class PhonebookDeleteRequest(BaseModel):
    listPhonebooks: list


class PhonebookUpdateRequest(BaseModel):
    title: str | None = None
    options: list | None = None


class PhonebookNumbersAddRequest(BaseModel):
    list: list


class PhonebookNumbersDeleteRequest(BaseModel):
    listNumbers: list


class PhonebookNumberUpdateRequest(BaseModel):
    model_config = {"extra": "allow"}
    number: str
    phonebook_id: int
    pre: str | int | None = None
    name: str | None = None
    email: str | None = None
    options: dict | None = None


class PhonebookOptionRequest(BaseModel):
    type: str
    title: str


class PhonebookOptionUpdateRequest(BaseModel):
    title: str


class PhonebookOptionsDeleteRequest(BaseModel):
    listOptions: list


class DraftGroupRequest(BaseModel):
    title: str


class DraftGroupUpdateRequest(BaseModel):
    draft_group_id: int
    title: str


class DraftGroupDeleteRequest(BaseModel):
    draft_group_id: int


class DraftCreateRequest(BaseModel):
    draft_group_id: int
    message: str


class DraftUpdateRequest(BaseModel):
    draft_id: int
    message: str


class DraftDeleteRequest(BaseModel):
    draft_ids: list


# --- 1. Authentication (credentials in the body, not the stored key) ----

@router.post("/auth/login")
def ippanel_login(payload: AuthLoginRequest,
                  _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_login(payload.username, payload.password))


@router.post("/auth/send-sms-otp")
def ippanel_send_sms_otp(payload: AuthOtpRequest,
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_send_sms_otp(payload.token))


@router.post("/auth/confirm-otp")
def ippanel_confirm_otp(payload: AuthConfirmOtpRequest,
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_confirm_otp(payload.token, payload.otp))


@router.post("/auth/forgot-password")
def ippanel_forgot_password(payload: AuthForgotRequest,
                            _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_forgot_password(payload.username, payload.mobile))


@router.post("/auth/change-password")
def ippanel_change_password(payload: AuthChangePasswordRequest,
                            _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_change_password_by_token(
        payload.token, payload.otp, payload.password))


@router.post("/auth/logout")
def ippanel_logout(payload: AuthTokenRequest,
                   _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_logout(payload.token))


@router.post("/auth/check-token")
def ippanel_check_token(payload: AuthTokenRequest,
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.auth_check_token(payload.token))


# --- 2a. Sending ----------------------------------------------------------

@router.post("/send")
def ippanel_send(payload: SendRequest, db: Session = Depends(get_db),
                 _user: User = Depends(get_current_user)):
    """One route for the 13 POST /api/send variants, by sending_type."""
    key = _api_key(db)
    body = payload.model_dump(exclude_none=True)
    sending_type = body.pop("sending_type")
    return _wrap(lambda: ippanel.send_generic(key, sending_type, body))


@router.post("/send/upload")
async def ippanel_send_upload(
    sending_type: str = Form(...),
    from_number: str = Form(...),
    message: str = Form(""),
    send_time: str | None = Form(None),
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Multipart send variants: peer_to_peer_file, keyword, file."""
    key = _api_key(db)
    parsed = [await _read_upload(f) for f in files]
    if sending_type == "peer_to_peer_file":
        fn = lambda: ippanel.send_peer_to_peer_file(key, from_number, parsed, send_time)
    elif sending_type == "keyword":
        fn = lambda: ippanel.send_keyword_file(key, from_number, message, parsed, send_time)
    elif sending_type == "file":
        fn = lambda: ippanel.send_file(key, from_number, message, parsed, None, send_time)
    else:
        raise HTTPException(status_code=400,
                            detail=f"Multipart send not supported for {sending_type!r}")
    return _wrap(fn)


@router.post("/send/via-url")
def ippanel_send_via_url(payload: SendViaUrlRequest, db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    # The stored key is NOT used here: auth travels in the query string.
    _api_key(db)
    if not payload.apikey and not (payload.username and payload.password):
        raise HTTPException(status_code=400,
                            detail="Provide apikey or username+password")
    return _wrap(lambda: ippanel.send_via_url(
        apikey=payload.apikey, username=payload.username, password=payload.password,
        sender=payload.sender, message=payload.message, to=payload.to))


@router.post("/send/cancel")
def ippanel_cancel(payload: CancelRequest, db: Session = Depends(get_db),
                   _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.cancel_scheduled(key, payload.message_outbox_id))


@router.post("/send/calculate-price")
def ippanel_calculate_price(payload: CalculatePriceRequest,
                            db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.calculate_price(key, payload.number, payload.message))


# --- 2b. Send lookups -----------------------------------------------------

@router.get("/send/provinces")
def ippanel_provinces(db: Session = Depends(get_db),
                      _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_provinces(_api_key(db)))


@router.get("/send/counties")
def ippanel_counties(province_id: int, db: Session = Depends(get_db),
                     _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_counties(_api_key(db), province_id))


@router.get("/send/cities")
def ippanel_cities(county_id: int, db: Session = Depends(get_db),
                   _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_cities(_api_key(db), county_id))


@router.get("/send/genders")
def ippanel_genders(db: Session = Depends(get_db),
                    _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_genders(_api_key(db)))


@router.get("/send/v2/counts")
def ippanel_v2_counts(province_id: int, from_age: int | None = None,
                      to_age: int | None = None, county_id: int | None = None,
                      city_id: int | None = None, gender: int | None = None,
                      pre: str | None = None, db: Session = Depends(get_db),
                      _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_v2_counts(
        _api_key(db), province_id, from_age, to_age, county_id, city_id, gender, pre))


@router.get("/send/v2/provinces")
def ippanel_v2_provinces(db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_v2_provinces(_api_key(db)))


@router.get("/send/v2/counties")
def ippanel_v2_counties(province_id: int, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_v2_counties(_api_key(db), province_id))


@router.get("/send/v2/cities")
def ippanel_v2_cities(county_id: int, db: Session = Depends(get_db),
                      _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_v2_cities(_api_key(db), county_id))


@router.get("/send/jobs/number-count")
def ippanel_jobs_number_count(main_category_id: int, sub_category_id: int | None = None,
                              operator_id: int | None = None, start: int | None = None,
                              size: int | None = None, db: Session = Depends(get_db),
                              _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_jobs_number_count(
        _api_key(db), main_category_id, sub_category_id, operator_id, start, size))


@router.get("/send/jobs/categories")
def ippanel_jobs_categories(db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_jobs_categories(_api_key(db)))


@router.get("/send/jobs/sub-categories")
def ippanel_jobs_sub_categories(main_category_id: int, db: Session = Depends(get_db),
                                _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_jobs_sub_categories(_api_key(db), main_category_id))


# --- 4. Patterns ----------------------------------------------------------

@router.post("/patterns")
def ippanel_create_pattern(payload: PatternRequest, db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.create_pattern(
        key, payload.description, payload.is_share, payload.message,
        payload.variable, payload.title, payload.website))


@router.get("/patterns")
def ippanel_list_patterns(page: int | None = None, per_page: int | None = None,
                          code: str | None = None, title: str | None = None,
                          is_share: str | None = None, state: str | None = None,
                          type: str | None = None, db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    key = _api_key(db)
    filters = {"code": code, "title": title, "is_share": is_share,
               "state": state, "type": type}
    return _wrap(lambda: ippanel.list_patterns(key, page, per_page, filters))


@router.get("/patterns/{pattern_code}")
def ippanel_get_pattern(pattern_code: str, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_pattern(_api_key(db), pattern_code))


@router.put("/patterns/{pattern_code}")
def ippanel_update_pattern(pattern_code: str, payload: PatternUpdateRequest,
                           db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    key = _api_key(db)
    fields = {**payload.model_dump(exclude_none=True), **(payload.model_extra or {})}
    return _wrap(lambda: ippanel.update_pattern(key, pattern_code, fields))


@router.delete("/patterns/{pattern_code}")
def ippanel_delete_pattern(pattern_code: str, db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_pattern(_api_key(db), pattern_code))


# --- 5. Inbox -------------------------------------------------------------

@router.post("/inbox")
def ippanel_inbox(payload: InboxRequest, db: Session = Depends(get_db),
                  _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.list_inbox(key, payload.page, payload.per_page,
                                            payload.from_id))


# --- 6. Numbers -----------------------------------------------------------

@router.post("/numbers/assign")
def ippanel_assign_number(payload: NumberAssignRequest, db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    key = _api_key(db)
    target = {**payload.model_dump(exclude_none=True),
              **(payload.model_extra or {})}
    target.pop("send", None)
    target.pop("gets", None)
    return _wrap(lambda: ippanel.assign_number(key, target, payload.send, payload.gets))


@router.post("/numbers/unassign")
def ippanel_unassign_number(payload: NumberAssignRequest,
                            db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    key = _api_key(db)
    target = {k: v for k, v in payload.model_dump(exclude_none=True).items()
              if k in ("number_id", "number", "target_user_id", "target_user")}
    return _wrap(lambda: ippanel.unassign_number(key, target))


@router.get("/numbers")
def ippanel_list_numbers(page: int | None = None, per_page: int | None = None,
                         db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_numbers(_api_key(db), page, per_page))


# --- 7. Reports -----------------------------------------------------------

@router.post("/reports/outbox")
def ippanel_outbox(payload: OutboxRequest, db: Session = Depends(get_db),
                   _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.list_outbox(key, payload.page, payload.limit,
                                             payload.filters))


@router.get("/reports/outbox/by-id")
def ippanel_outbox_by_id(messages_outbox_id: int, db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_outbox_by_id(_api_key(db), messages_outbox_id))


@router.get("/reports/bulk-stats")
def ippanel_bulk_stats(bulk_id: str, db: Session = Depends(get_db),
                       _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_bulk_stats(_api_key(db), bulk_id))


@router.get("/reports/recipients")
def ippanel_recipients(bulk_id: str, page: int = 1, per_page: int = 10,
                       db: Session = Depends(get_db),
                       _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_recipients(_api_key(db), bulk_id, page, per_page))


# --- 9. Users -------------------------------------------------------------

@router.get("/users/parents-tree")
def ippanel_parents_tree(user_id: int, db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_parents_tree(_api_key(db), user_id))


@router.get("/users")
def ippanel_list_users(page: int | None = None, per_page: int | None = None,
                       db: Session = Depends(get_db),
                       _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_users(_api_key(db), page, per_page))


@router.post("/users")
def ippanel_create_user(payload: UserCreateRequest, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    key = _api_key(db)
    fields = {**payload.model_dump(exclude_none=True), **(payload.model_extra or {})}
    return _wrap(lambda: ippanel.create_user(key, fields))


@router.get("/users/tariff")
def ippanel_user_tariff(db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_user_tariff(_api_key(db)))


@router.post("/users/check-exist")
def ippanel_check_exist(payload: CheckExistRequest, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.check_user_exist(_api_key(db), payload.user_name))


@router.put("/users")
def ippanel_update_user(payload: UserUpdateRequest, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    key = _api_key(db)
    fields = {**payload.model_dump(exclude_none=True), **(payload.model_extra or {})}
    fields.pop("user_id", None)
    return _wrap(lambda: ippanel.update_user(key, payload.user_id, fields))


@router.get("/users/show")
def ippanel_show_user(user_id: int, db: Session = Depends(get_db),
                      _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.show_user(_api_key(db), user_id))


@router.get("/users/documents")
def ippanel_list_documents(db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_user_documents(_api_key(db)))


@router.post("/users/documents/upload")
async def ippanel_upload_document(document_id: int = Form(...),
                                  files: list[UploadFile] = File(...),
                                  db: Session = Depends(get_db),
                                  _user: User = Depends(get_current_user)):
    # Docs say GET; the example sends a multipart upload — POST multipart.
    key = _api_key(db)
    parsed = [await _read_upload(f) for f in files]
    return _wrap(lambda: ippanel.upload_user_document(key, document_id, parsed))


@router.post("/users/documents/remove")
def ippanel_remove_document(payload: DocumentRemoveRequest,
                            db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    # Docs say GET; the example sends a JSON body — POST JSON.
    return _wrap(lambda: ippanel.remove_user_document(_api_key(db), payload.document_id))


# --- 10. Package ----------------------------------------------------------

@router.get("/packages")
def ippanel_packages(page: int = 1, per_page: int = 10,
                     db: Session = Depends(get_db),
                     _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_packages(_api_key(db), page, per_page))


# --- 11. Phonebook --------------------------------------------------------

@router.get("/phonebooks")
def ippanel_list_phonebooks(page: int = 1, per_page: int = 10,
                            title: str | None = None, id: int | None = None,
                            db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_phonebooks(_api_key(db), page, per_page,
                                                 title, id))


@router.post("/phonebooks")
def ippanel_create_phonebook(payload: PhonebookCreateRequest,
                            db: Session = Depends(get_db),
                            _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.create_phonebook(
        _api_key(db), payload.title, payload.options))


@router.post("/phonebooks/delete-list")
def ippanel_delete_phonebooks(payload: PhonebookDeleteRequest,
                              db: Session = Depends(get_db),
                              _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_phonebooks(_api_key(db), payload.listPhonebooks))


@router.put("/phonebooks/{phonebook_id}")
def ippanel_update_phonebook(phonebook_id: int, payload: PhonebookUpdateRequest,
                             db: Session = Depends(get_db),
                             _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.update_phonebook(
        _api_key(db), phonebook_id, payload.title, payload.options))


@router.post("/phonebooks/numbers/add-list")
def ippanel_add_phonebook_numbers(payload: PhonebookNumbersAddRequest,
                                  db: Session = Depends(get_db),
                                  _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.add_phonebook_numbers(_api_key(db), payload.list))


@router.post("/phonebooks/numbers/delete-list")
def ippanel_delete_phonebook_numbers(payload: PhonebookNumbersDeleteRequest,
                                     db: Session = Depends(get_db),
                                     _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_phonebook_numbers(
        _api_key(db), payload.listNumbers))


@router.get("/phonebooks/numbers/export")
def ippanel_export_phonebook_numbers(number: str | None = None,
                                     phonebook_id: int | None = None,
                                     phonebook_title: str | None = None,
                                     from_created_at: int | None = None,
                                     db: Session = Depends(get_db),
                                     _user: User = Depends(get_current_user)):
    # Registered BEFORE /phonebooks/numbers/{contact_id} so "export"
    # is not captured as a contact id.
    filters = {"number": number, "phonebook_id": phonebook_id,
               "phonebook_title": phonebook_title, "from_created_at": from_created_at}
    return _wrap(lambda: ippanel.export_phonebook_numbers(_api_key(db), filters))


@router.get("/phonebooks/numbers/{contact_id}")
def ippanel_show_phonebook_number(contact_id: int, db: Session = Depends(get_db),
                                  _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.show_phonebook_number(_api_key(db), contact_id))


@router.get("/phonebooks/numbers")
def ippanel_list_phonebook_numbers(number: str | None = None,
                                   phonebook_id: int | None = None,
                                   phonebook_title: str | None = None,
                                   from_created_at: int | None = None,
                                   page: int = 1, per_page: int = 10,
                                   db: Session = Depends(get_db),
                                   _user: User = Depends(get_current_user)):
    filters = {"number": number, "phonebook_id": phonebook_id,
               "phonebook_title": phonebook_title,
               "from_created_at": from_created_at, "page": page, "per_page": per_page}
    return _wrap(lambda: ippanel.list_phonebook_numbers(_api_key(db), filters))


@router.put("/phonebooks/numbers/{contact_id}")
def ippanel_update_phonebook_number(contact_id: int,
                                    payload: PhonebookNumberUpdateRequest,
                                    db: Session = Depends(get_db),
                                    _user: User = Depends(get_current_user)):
    key = _api_key(db)
    return _wrap(lambda: ippanel.update_phonebook_number(
        key, contact_id, payload.number, payload.phonebook_id, payload.pre,
        payload.name, payload.email, payload.options))


@router.post("/phonebooks/{phonebook_id}/import")
async def ippanel_import_phonebook(phonebook_id: int,
                                   file: UploadFile = File(...),
                                   db: Session = Depends(get_db),
                                   _user: User = Depends(get_current_user)):
    key = _api_key(db)
    parsed = [await _read_upload(file)]
    return _wrap(lambda: ippanel.import_phonebook_numbers(key, phonebook_id, parsed))


@router.get("/phonebooks/{phonebook_id}/import/sample")
def ippanel_import_sample(phonebook_id: int, db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.get_phonebook_import_sample(_api_key(db), phonebook_id))


@router.get("/phonebooks/{phonebook_id}/export")
def ippanel_export_members(phonebook_id: int, db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.export_phonebook_members(_api_key(db), phonebook_id))


@router.post("/phonebooks/options")
def ippanel_create_option(payload: PhonebookOptionRequest,
                          db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.create_phonebook_option(
        _api_key(db), payload.type, payload.title))


@router.put("/phonebooks/options/{option_id}")
def ippanel_update_option(option_id: int, payload: PhonebookOptionUpdateRequest,
                          db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.update_phonebook_option(
        _api_key(db), option_id, payload.title))


@router.get("/phonebooks/options")
def ippanel_list_options(type: str | None = None, title: str | None = None,
                         page: int = 1, per_page: int = 10,
                         db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_phonebook_options(
        _api_key(db), type, title, page, per_page))


@router.post("/phonebooks/options/delete-list")
def ippanel_delete_options(payload: PhonebookOptionsDeleteRequest,
                           db: Session = Depends(get_db),
                           _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_phonebook_options(
        _api_key(db), payload.listOptions))


# --- 12. Tickets ----------------------------------------------------------

@router.post("/tickets")
async def ippanel_create_ticket(subject: str = Form(...),
                                category_id: int = Form(...),
                                description: str = Form(...),
                                sms_notification: str | None = Form(None),
                                file: UploadFile | None = File(None),
                                db: Session = Depends(get_db),
                                _user: User = Depends(get_current_user)):
    key = _api_key(db)
    parsed = await _read_upload(file) if file is not None else None
    return _wrap(lambda: ippanel.create_ticket(
        key, subject, category_id, description, sms_notification, parsed))


@router.get("/tickets")
def ippanel_list_tickets(page: int | None = None, per_page: int | None = None,
                         db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_tickets(_api_key(db), page, per_page))


@router.get("/tickets/show")
def ippanel_show_ticket(ticket_id: str, db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.show_ticket(_api_key(db), ticket_id))


@router.post("/tickets/interaction")
async def ippanel_reply_ticket(ticket_id: int = Form(...),
                               description: str = Form(...),
                               file: UploadFile | None = File(None),
                               db: Session = Depends(get_db),
                               _user: User = Depends(get_current_user)):
    key = _api_key(db)
    parsed = await _read_upload(file) if file is not None else None
    return _wrap(lambda: ippanel.reply_ticket(key, ticket_id, description, parsed))


# --- 13. Drafts -----------------------------------------------------------

@router.post("/drafts/groups")
def ippanel_create_draft_group(payload: DraftGroupRequest,
                               db: Session = Depends(get_db),
                               _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.create_draft_group(_api_key(db), payload.title))


@router.get("/drafts/groups")
def ippanel_list_draft_groups(db: Session = Depends(get_db),
                              _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_draft_groups(_api_key(db)))


@router.put("/drafts/groups")
def ippanel_update_draft_group(payload: DraftGroupUpdateRequest,
                               db: Session = Depends(get_db),
                               _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.update_draft_group(
        _api_key(db), payload.draft_group_id, payload.title))


@router.post("/drafts/groups/delete")
def ippanel_delete_draft_group(payload: DraftGroupDeleteRequest,
                               db: Session = Depends(get_db),
                               _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_draft_group(_api_key(db), payload.draft_group_id))


@router.post("/drafts")
def ippanel_create_draft(payload: DraftCreateRequest, db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.create_draft(
        _api_key(db), payload.draft_group_id, payload.message))


@router.get("/drafts")
def ippanel_list_drafts(draft_group_id: int | None = None,
                        db: Session = Depends(get_db),
                        _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.list_drafts(_api_key(db), draft_group_id))


@router.put("/drafts")
def ippanel_update_draft(payload: DraftUpdateRequest, db: Session = Depends(get_db),
                         _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.update_draft(
        _api_key(db), payload.draft_id, payload.message))


@router.post("/drafts/delete")
def ippanel_delete_drafts(payload: DraftDeleteRequest, db: Session = Depends(get_db),
                          _user: User = Depends(get_current_user)):
    return _wrap(lambda: ippanel.delete_drafts(_api_key(db), payload.draft_ids))
