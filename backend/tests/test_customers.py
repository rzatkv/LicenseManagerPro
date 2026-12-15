"""Customers (کاربران) tests — Reza 2026-12-15.

CRUD + groups + filters, categorized permissions (default none),
validation (mobile/national-code/postal/email, uniqueness),
password change (hashed, never shown), TOTP provisioning,
mobile OTP via IPPanel (dedicated pattern settings, login-SMS OTP
policy) followed by Jibit Shahkar, email verification code/token
+ manual mark, Jibit postal lookup gates, audit rows, and the
customer message-template settings, and legal (حقوقی) customers:
Jibit getLegalIdentity lookup mapping + inactive-company
registration rejection.
"""
import re
from datetime import date, timedelta

import pyotp
import pytest

from database import SessionLocal
from main import app
from models import AuditLog, Customer
from routers.customers import get_jibit_client
from services import jibit as jibit_service
from services import mail as mail_service
from services import sms as sms_service
from services.customers import national_code_checksum_ok
from services.jibit import JibitClient
from utils.auth import verify_password
from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

VALID_NATIONAL_CODE = "0012345679"
assert national_code_checksum_ok(VALID_NATIONAL_CODE)


class FakeResponse:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload or {}
        self.headers = {}

    def json(self):
        return self._payload


class FakeTransport:
    def __init__(self):
        self.calls = []
        self.matched = True
        self.legal = {
            "name": "شرکت نمونه", "nationalCode": "14012463917",
            "economicCode": "411234567890", "registerNumber": "123456",
            "registerDate": "13900101",
            "registrationUnitTitle": "اداره ثبت شرکت‌های تهران",
            "companyTypeDescription": "سهامی خاص", "state": "فعال",
            "address": "تهران، خیابان ولیعصر، پلاک ۱۲",
            "postalCode": "1234567890", "totalStock": "1000000",
            "signatureAuthority": "مدیرعامل",
            "addressInfo": {"province": "تهران", "city": "تهران"},
        }
        self.postal = {
            "addressInfo": {
                "postalCode": "1234567890", "province": "تهران",
                "county": "تهران", "city": "تهران", "district": "مرکزی",
                "street": "خیابان ولیعصر", "no": "۱۲", "floor": "۳",
                "address": "تهران، خیابان ولیعصر، پلاک ۱۲، طبقه ۳",
            }
        }

    def __call__(self, method, url, headers, params, json_body, timeout):
        self.calls.append({"method": method, "url": url, "params": params})
        if url.endswith("/v1/tokens/generate"):
            return FakeResponse(200, {"accessToken": "access-1",
                                      "refreshToken": "refresh-1"})
        if url.endswith("/v1/services/postal"):
            return FakeResponse(200, self.postal)
        if url.endswith("/v1/services/identity/legal"):
            return FakeResponse(200, {"legalIdentityInfo": self.legal})
        if url.endswith("/v1/services/matching"):
            return FakeResponse(200, {"matched": self.matched})
        return FakeResponse(200, {})


@pytest.fixture()
def transport():
    fake = FakeTransport()
    jibit_service._clear_token_cache()
    app.dependency_overrides[get_jibit_client] = (
        lambda: JibitClient(transport=fake))
    yield fake
    app.dependency_overrides.pop(get_jibit_client, None)
    jibit_service._clear_token_cache()


@pytest.fixture()
def sms_outbox(monkeypatch):
    outbox = {"sms": [], "pattern": []}

    def fake_send_sms(db, to, text):
        outbox["sms"].append({"to": to, "text": text})
        return True

    def fake_send_pattern(db, to, pattern_code, params):
        outbox["pattern"].append(
            {"to": to, "pattern": pattern_code, "params": params})
        return True

    monkeypatch.setattr(sms_service, "send_sms", fake_send_sms)
    monkeypatch.setattr(sms_service, "send_pattern_sms", fake_send_pattern)
    return outbox


@pytest.fixture()
def mail_outbox(monkeypatch):
    outbox = []

    def fake_send(db, to, subject, body):
        outbox.append({"to": to, "subject": subject, "body": body})
        return True, None

    monkeypatch.setattr(mail_service, "send_mail_detailed", fake_send)
    return outbox


def _create(client, headers, **overrides):
    payload = {
        "full_name": "علی رضایی",
        "father_name": "محمد",
        "email": "ali@example.com",
        "mobile": "09123456789",
        "national_code": VALID_NATIONAL_CODE,
    }
    payload.update(overrides)
    resp = client.post("/api/customers", json=payload, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post("/api/roles",
                       json={"name": f"Role for {email}",
                             "permissions": permissions},
                       headers=auth_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post("/api/users",
                       json={"email": email, "password": "userpass123",
                             "role_id": resp.json()["id"]},
                       headers=auth_headers)
    assert resp.status_code == 201, resp.text
    login = client.post("/api/auth/login",
                        json={"email": email, "password": "userpass123"})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _configure_jibit(client, headers):
    resp = client.put("/api/jibit/settings",
                      json={"api_key": "jibit-api-key-abcdef",
                            "secret_key": "jibit-secret-key-abcdef"},
                      headers=headers)
    assert resp.status_code == 200, resp.text


def _activate_ippanel(client, headers):
    resp = client.put("/api/settings/sms-config",
                      json={"active_provider": "ippanel",
                            "providers": {"ippanel": {
                                "api_key": "ippanel-key",
                                "sender": "+9810001234"}}},
                      headers=headers)
    assert resp.status_code == 200, resp.text


def _otp_from_sms(outbox):
    text = outbox["sms"][-1]["text"]
    match = re.search(r"(\d{5,8})", text)
    assert match, text
    return match.group(1)


# --- Permissions ---------------------------------------------------------------

def test_customer_permissions_catalogued_default_none():
    for perm in ("customers:read", "customers:create", "customers:update",
                 "customers:delete", "customers:verify"):
        assert perm in ALL_PERMISSIONS
        for role, perms in ROLE_PERMISSIONS.items():
            if role != "admin":
                assert perm not in perms


def test_customers_require_permissions(client, auth_headers):
    customer = _create(client, auth_headers)
    reader = _user_with_permissions(
        client, auth_headers, "reader@example.com", ["customers:read"])
    assert client.get("/api/customers", headers=reader).status_code == 200
    assert client.get(f"/api/customers/{customer['id']}",
                      headers=reader).status_code == 200
    assert client.post("/api/customers", json={"full_name": "x"},
                       headers=reader).status_code == 403
    assert client.put(f"/api/customers/{customer['id']}",
                      json={"full_name": "y"},
                      headers=reader).status_code == 403
    assert client.delete(f"/api/customers/{customer['id']}",
                         headers=reader).status_code == 403
    assert client.post(f"/api/customers/{customer['id']}/password",
                       json={"new_password": "password123"},
                       headers=reader).status_code == 403
    nobody = _user_with_permissions(
        client, auth_headers, "nobody@example.com", ["dashboard:read"])
    assert client.get("/api/customers", headers=nobody).status_code == 403


# --- CRUD ----------------------------------------------------------------------

def test_customer_crud_age_and_detail(client, auth_headers):
    birth = date.today().replace(year=date.today().year - 30)
    customer = _create(
        client, auth_headers, birth_date=birth.isoformat(),
        postal_code="1234567890", province="تهران", county="تهران",
        city="تهران", district="مرکزی", street="خیابان ولیعصر",
        plaque="۱۲", floor="۳", address="آدرس کامل",
        permissions={"portal_login": True, "view_services": False},
        password="customerpass1")
    assert customer["age"] == 30
    assert customer["has_password"] is True
    assert customer["totp_enabled"] is False
    assert customer["mobile_verified"] is False
    assert customer["shahkar_status"] == "not_checked"
    assert customer["permissions"] == {"portal_login": True,
                                       "view_services": False}
    assert "hashed_password" not in customer
    assert "totp_secret" not in customer

    detail = client.get(f"/api/customers/{customer['id']}",
                        headers=auth_headers)
    assert detail.status_code == 200
    assert detail.json()["father_name"] == "محمد"
    assert detail.json()["plaque"] == "۱۲"

    updated = client.put(f"/api/customers/{customer['id']}",
                         json={"status": "suspended",
                               "father_name": "رضا"},
                         headers=auth_headers)
    assert updated.status_code == 200, updated.text
    assert updated.json()["status"] == "suspended"

    deleted = client.delete(f"/api/customers/{customer['id']}",
                            headers=auth_headers)
    assert deleted.status_code == 200
    assert client.get(f"/api/customers/{customer['id']}",
                      headers=auth_headers).status_code == 404


def test_customer_validation_and_uniqueness(client, auth_headers):
    _create(client, auth_headers)
    dup = client.post("/api/customers",
                      json={"full_name": "دیگر",
                            "email": "ALI@example.com"},
                      headers=auth_headers)
    assert dup.status_code == 409
    for payload in (
        {"full_name": "x", "mobile": "08123456789"},
        {"full_name": "x", "national_code": "0012345678"},  # bad checksum
        {"full_name": "x", "postal_code": "123"},
        {"full_name": "x", "email": "not-an-email"},
        {"full_name": "x", "status": "bogus"},
        {"full_name": "  "},
        {"full_name": "x",
         "birth_date": (date.today() + timedelta(days=1)).isoformat()},
    ):
        resp = client.post("/api/customers", json=payload,
                           headers=auth_headers)
        assert resp.status_code in (400, 422), (payload, resp.text)
    # Persian digits + +98 normalize.
    other = _create(client, auth_headers, email="b@example.com",
                    mobile="+۹۸۹۱۲۳۴۵۶۷۸۰", national_code=None)
    assert other["mobile"] == "09123456780"


def test_customer_list_search_and_filters(client, auth_headers):
    group = client.post("/api/customers/groups",
                        json={"name": "ویژه"}, headers=auth_headers)
    assert group.status_code == 201, group.text
    group_id = group.json()["id"]
    _create(client, auth_headers, group_id=group_id)
    second = _create(client, auth_headers, full_name="سارا محمدی",
                     email="sara@example.com", mobile="09120000000",
                     national_code=None, status="inactive")
    client.post(f"/api/customers/{second['id']}/email/mark-verified",
                headers=auth_headers)

    resp = client.get("/api/customers", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.headers["X-Total-Count"] == "2"
    assert len(resp.json()) == 2

    resp = client.get("/api/customers?search=سارا", headers=auth_headers)
    assert [c["full_name"] for c in resp.json()] == ["سارا محمدی"]
    resp = client.get("/api/customers?status=inactive",
                      headers=auth_headers)
    assert len(resp.json()) == 1
    resp = client.get("/api/customers?email_verified=true",
                      headers=auth_headers)
    assert [c["email"] for c in resp.json()] == ["sara@example.com"]
    resp = client.get("/api/customers?mobile_verified=false",
                      headers=auth_headers)
    assert len(resp.json()) == 2
    resp = client.get(f"/api/customers?group_id={group_id}",
                      headers=auth_headers)
    assert len(resp.json()) == 1
    assert resp.json()[0]["group_name"] == "ویژه"

    groups = client.get("/api/customers/groups", headers=auth_headers)
    assert groups.json()[0]["customers_count"] == 1
    # Deleting the group keeps the customer, ungrouped.
    assert client.delete(f"/api/customers/groups/{group_id}",
                         headers=auth_headers).status_code == 200
    resp = client.get("/api/customers?search=علی", headers=auth_headers)
    assert resp.json()[0]["group_id"] is None


def test_changing_mobile_or_email_resets_verification(
        client, auth_headers, sms_outbox, transport):
    customer = _create(client, auth_headers)
    client.post(f"/api/customers/{customer['id']}/email/mark-verified",
                headers=auth_headers)
    updated = client.put(f"/api/customers/{customer['id']}",
                         json={"email": "new@example.com"},
                         headers=auth_headers)
    assert updated.json()["email_verified"] is False


# --- Password + 2FA --------------------------------------------------------------

def test_customer_password_change_hashed_and_audited(client, auth_headers):
    customer = _create(client, auth_headers)
    resp = client.post(f"/api/customers/{customer['id']}/password",
                       json={"new_password": "brand-new-pass1"},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert "brand-new-pass1" not in resp.text
    db = SessionLocal()
    try:
        row = db.get(Customer, customer["id"])
        assert row.hashed_password != "brand-new-pass1"
        assert verify_password("brand-new-pass1", row.hashed_password)
        actions = [r.action for r in db.query(AuditLog).all()]
        details = " ".join(r.details or "" for r in db.query(AuditLog).all())
    finally:
        db.close()
    assert "customer.password_change" in actions
    assert "brand-new-pass1" not in details


def test_customer_totp_provisioning(client, auth_headers):
    customer = _create(client, auth_headers)
    setup = client.post(f"/api/customers/{customer['id']}/2fa/setup",
                        headers=auth_headers)
    assert setup.status_code == 200, setup.text
    secret = setup.json()["secret"]
    assert setup.json()["qr_data_url"].startswith("data:image/png;base64,")
    # Not enabled until a correct code.
    detail = client.get(f"/api/customers/{customer['id']}",
                        headers=auth_headers).json()
    assert detail["totp_enabled"] is False
    bad = client.post(f"/api/customers/{customer['id']}/2fa/enable",
                      json={"code": "000000"}, headers=auth_headers)
    assert bad.status_code == 400
    code = pyotp.TOTP(secret).now()
    enabled = client.post(f"/api/customers/{customer['id']}/2fa/enable",
                          json={"code": code}, headers=auth_headers)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["customer"]["totp_enabled"] is True
    assert len(enabled.json()["backup_codes"]) == 8
    disabled = client.post(f"/api/customers/{customer['id']}/2fa/disable",
                           headers=auth_headers)
    assert disabled.json()["customer"]["totp_enabled"] is False
    assert disabled.json()["customer"]["backup_codes_remaining"] == 0


# --- Postal lookup -----------------------------------------------------------------

def test_postal_lookup_maps_address_and_gates(
        client, auth_headers, transport):
    _configure_jibit(client, auth_headers)
    resp = client.post("/api/customers/postal-lookup",
                       json={"postal_code": "1234567890"},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    address = resp.json()["address"]
    assert address["province"] == "تهران"
    assert address["plaque"] == "۱۲"
    assert address["floor"] == "۳"
    # Feature off -> 403 feature_disabled with a Persian message.
    client.put("/api/settings/features/jibit", json={"enabled": False},
               headers=auth_headers)
    resp = client.post("/api/customers/postal-lookup",
                       json={"postal_code": "1234567890"},
                       headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"
    client.put("/api/settings/features/jibit", json={"enabled": True},
               headers=auth_headers)
    # customers:create without jibit:query -> 403.
    creator = _user_with_permissions(
        client, auth_headers, "creator@example.com", ["customers:create"])
    resp = client.post("/api/customers/postal-lookup",
                       json={"postal_code": "1234567890"}, headers=creator)
    assert resp.status_code == 403


# --- Mobile OTP + Shahkar -----------------------------------------------------------

def test_mobile_otp_then_shahkar_matched(
        client, auth_headers, sms_outbox, transport):
    _configure_jibit(client, auth_headers)
    customer = _create(client, auth_headers)
    sent = client.post(f"/api/customers/{customer['id']}/mobile/send-otp",
                       headers=auth_headers)
    assert sent.status_code == 200, sent.text
    assert sent.json()["expires_in"] == 300  # login-SMS OTP policy reuse
    code = _otp_from_sms(sms_outbox)
    assert sms_outbox["sms"][-1]["to"] == "09123456789"
    # The code is never stored in plain text.
    db = SessionLocal()
    try:
        row = db.get(Customer, customer["id"])
        assert row.mobile_otp_hash and code not in row.mobile_otp_hash
    finally:
        db.close()
    # Wrong code first: no Shahkar call yet.
    bad = client.post(f"/api/customers/{customer['id']}/mobile/confirm",
                      json={"code": "000000"}, headers=auth_headers)
    assert bad.status_code == 400
    assert not any(c["url"].endswith("/v1/services/matching")
                   for c in transport.calls)
    ok = client.post(f"/api/customers/{customer['id']}/mobile/confirm",
                     json={"code": code}, headers=auth_headers)
    assert ok.status_code == 200, ok.text
    assert ok.json()["customer"]["mobile_verified"] is True
    assert ok.json()["shahkar"]["status"] == "matched"
    assert ok.json()["shahkar"]["matched"] is True
    assert ok.json()["customer"]["shahkar_checked_at"] is not None


def test_mobile_otp_shahkar_not_matched_and_unavailable(
        client, auth_headers, sms_outbox, transport):
    customer = _create(client, auth_headers)
    # Jibit not configured: OTP still confirms, Shahkar unavailable
    # with a Persian message.
    client.post(f"/api/customers/{customer['id']}/mobile/send-otp",
                headers=auth_headers)
    ok = client.post(f"/api/customers/{customer['id']}/mobile/confirm",
                     json={"code": _otp_from_sms(sms_outbox)},
                     headers=auth_headers)
    assert ok.status_code == 200, ok.text
    assert ok.json()["customer"]["mobile_verified"] is True
    assert ok.json()["shahkar"]["status"] == "unavailable"
    assert "جیبیت" in ok.json()["shahkar"]["message"]

    # Configured but not matched.
    _configure_jibit(client, auth_headers)
    transport.matched = False
    second = _create(client, auth_headers, email="c@example.com",
                     mobile="09120000001",
                     national_code="1234567891")
    client.post(f"/api/customers/{second['id']}/mobile/send-otp",
                headers=auth_headers)
    ok = client.post(f"/api/customers/{second['id']}/mobile/confirm",
                     json={"code": _otp_from_sms(sms_outbox)},
                     headers=auth_headers)
    assert ok.json()["shahkar"]["status"] == "not_matched"
    assert ok.json()["shahkar"]["matched"] is False


def test_mobile_otp_pattern_settings_and_cooldown(
        client, auth_headers, sms_outbox):
    _activate_ippanel(client, auth_headers)
    for key, value in (("customer_sms_pattern", "custpattern1"),
                       ("customer_sms_pattern_var", "otp")):
        resp = client.put(f"/api/settings/{key}",
                          json={"key": key, "value": value},
                          headers=auth_headers)
        assert resp.status_code == 200, resp.text
    customer = _create(client, auth_headers)
    sent = client.post(f"/api/customers/{customer['id']}/mobile/send-otp",
                       headers=auth_headers)
    assert sent.status_code == 200, sent.text
    assert sms_outbox["pattern"][-1]["pattern"] == "custpattern1"
    assert list(sms_outbox["pattern"][-1]["params"].keys()) == ["otp"]
    # Immediate resend hits the cooldown (login-SMS policy).
    again = client.post(f"/api/customers/{customer['id']}/mobile/send-otp",
                        headers=auth_headers)
    assert again.status_code == 429
    assert again.json()["detail"]["code"] == "otp_cooldown"
    # The pattern settings are main-admin only.
    manager = _user_with_permissions(
        client, auth_headers, "mgr@example.com", ["settings:write"])
    resp = client.put("/api/settings/customer_sms_pattern",
                      json={"key": "customer_sms_pattern", "value": "x"},
                      headers=manager)
    assert resp.status_code == 403
    # Free-text template must carry %code%.
    resp = client.put("/api/settings/customer_sms_text",
                      json={"key": "customer_sms_text", "value": "سلام"},
                      headers=auth_headers)
    assert resp.status_code == 400


# --- Email verification --------------------------------------------------------------

def test_email_verification_code_token_and_manual(
        client, auth_headers, mail_outbox):
    customer = _create(client, auth_headers)
    sent = client.post(f"/api/customers/{customer['id']}/email/send",
                       headers=auth_headers)
    assert sent.status_code == 200, sent.text
    body = mail_outbox[-1]["body"]
    code = re.search(r"کد تأیید ایمیل شما: (\d{6})", body).group(1)
    assert "email_token=" in body  # token link included
    bad = client.post(f"/api/customers/{customer['id']}/email/confirm",
                      json={"code": "000000"}, headers=auth_headers)
    assert bad.status_code == 400
    ok = client.post(f"/api/customers/{customer['id']}/email/confirm",
                     json={"code": code}, headers=auth_headers)
    assert ok.status_code == 200, ok.text
    assert ok.json()["customer"]["email_verified"] is True

    second = _create(client, auth_headers, email="d@example.com",
                     mobile="09120000002", national_code=None)
    marked = client.post(
        f"/api/customers/{second['id']}/email/mark-verified",
        headers=auth_headers)
    assert marked.json()["customer"]["email_verified"] is True

    # The emailed token LINK alone confirms (no customer id in the
    # link): POST /customers/email/confirm-token, replay rejected.
    third = _create(client, auth_headers, email="e@example.com",
                    mobile="09120000003", national_code=None)
    sent = client.post(f"/api/customers/{third['id']}/email/send",
                       headers=auth_headers)
    assert sent.status_code == 200, sent.text
    token = re.search(r"email_token=([A-Za-z0-9_\-]+)",
                      mail_outbox[-1]["body"]).group(1)
    bad = client.post("/api/customers/email/confirm-token",
                      json={"code": "not-the-token"}, headers=auth_headers)
    assert bad.status_code == 400
    ok = client.post("/api/customers/email/confirm-token",
                     json={"code": token}, headers=auth_headers)
    assert ok.status_code == 200, ok.text
    assert ok.json()["customer"]["id"] == third["id"]
    assert ok.json()["customer"]["email_verified"] is True
    replay = client.post("/api/customers/email/confirm-token",
                         json={"code": token}, headers=auth_headers)
    assert replay.status_code == 400


def test_email_template_editable_in_settings(client, auth_headers):
    resp = client.get("/api/settings/email-config", headers=auth_headers)
    assert resp.status_code == 200
    assert "customer_email_verification" in resp.json()["templates"]
    resp = client.put("/api/settings/email-config", json={
        "templates": {"customer_email_verification": {
            "subject": "موضوع تازه", "body": "کد: %code%"}}},
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["templates"]["customer_email_verification"][
        "subject"] == "موضوع تازه"


# --- Legal (حقوقی) customers ----------------------------------------------------

LEGAL_PAYLOAD = {
    "customer_type": "legal",
    "full_name": "علی رضایی",  # company representative
    "father_name": "محمد",
    "email": "rep@example.com",
    "mobile": "09123456789",
    "national_code": VALID_NATIONAL_CODE,
    "legal_national_code": "14012463917",
    "economic_code": "411234567890",
    "company_name": "شرکت نمونه",
    "company_register_number": "123456",
    "company_register_date": "13900101",
    "company_registration_unit": "اداره ثبت شرکت‌های تهران",
    "company_type": "سهامی خاص",
    "company_state": "فعال",
    "company_address": "تهران، خیابان ولیعصر، پلاک ۱۲",
    "company_total_stock": "1000000",
    "company_signature_authority": "مدیرعامل",
    "company_province": "تهران",
    "company_city": "تهران",
    "company_postal_code": "1234567890",
}


def test_legal_lookup_maps_company_and_gates(
        client, auth_headers, transport):
    _configure_jibit(client, auth_headers)
    resp = client.post("/api/customers/legal-lookup",
                       json={"legal_national_code": "14012463917"},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["active"] is True
    company = body["company"]
    assert company["company_name"] == "شرکت نمونه"
    assert company["legal_national_code"] == "14012463917"
    assert company["economic_code"] == "411234567890"
    assert company["company_register_number"] == "123456"
    assert company["company_registration_unit"] == "اداره ثبت شرکت‌های تهران"
    assert company["company_type"] == "سهامی خاص"
    assert company["company_state"] == "فعال"
    assert company["company_province"] == "تهران"
    assert company["company_city"] == "تهران"
    assert company["company_postal_code"] == "1234567890"
    assert company["company_checked_at"]
    # Inactive company: lookup reports active=False.
    transport.legal = {**transport.legal, "state": "منحل شده"}
    resp = client.post("/api/customers/legal-lookup",
                       json={"legal_national_code": "14012463917"},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["active"] is False
    assert resp.json()["company"]["company_state"] == "منحل شده"
    # Bad checksum -> 400 Persian.
    resp = client.post("/api/customers/legal-lookup",
                       json={"legal_national_code": "14012463918"},
                       headers=auth_headers)
    assert resp.status_code == 400
    assert "شناسه ملی شرکت" in resp.text
    # Feature off -> 403 feature_disabled.
    client.put("/api/settings/features/jibit", json={"enabled": False},
               headers=auth_headers)
    resp = client.post("/api/customers/legal-lookup",
                       json={"legal_national_code": "14012463917"},
                       headers=auth_headers)
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "feature_disabled"
    client.put("/api/settings/features/jibit", json={"enabled": True},
               headers=auth_headers)
    # customers:create without jibit:query -> 403.
    creator = _user_with_permissions(
        client, auth_headers, "legal-creator@example.com",
        ["customers:create"])
    resp = client.post("/api/customers/legal-lookup",
                       json={"legal_national_code": "14012463917"},
                       headers=creator)
    assert resp.status_code == 403


def test_legal_customer_create_filter_and_detail(
        client, auth_headers, transport):
    # No lookup yet: a hand-typed «فعال» state is NOT provenance.
    resp = client.post("/api/customers", json=LEGAL_PAYLOAD,
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "استعلام" in resp.text
    # Record the Jibit lookup, then registration succeeds and the
    # state/checked-at come from the lookup, not the body (the body
    # below even tries to fake both).
    _configure_jibit(client, auth_headers)
    lookup = client.post("/api/customers/legal-lookup",
                         json={"legal_national_code": "14012463917"},
                         headers=auth_headers)
    assert lookup.status_code == 200, lookup.text
    resp = client.post("/api/customers", json={
        **LEGAL_PAYLOAD, "company_state": "منحل شده",
        "company_checked_at": "1999-01-01T00:00:00"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    customer = resp.json()
    assert customer["customer_type"] == "legal"
    assert customer["company_name"] == "شرکت نمونه"
    assert customer["company_state"] == "فعال"
    assert customer["legal_national_code"] == "14012463917"
    assert customer["economic_code"] == "411234567890"
    assert customer["company_checked_at"]
    assert not customer["company_checked_at"].startswith("1999")
    # Representative fields kept.
    assert customer["full_name"] == "علی رضایی"
    # Type filter + company search.
    natural = _create(client, auth_headers, email="nat@example.com",
                      mobile="09120000000", national_code="1234567891")
    legal_list = client.get("/api/customers?customer_type=legal",
                            headers=auth_headers).json()
    assert [c["id"] for c in legal_list] == [customer["id"]]
    natural_list = client.get("/api/customers?customer_type=natural",
                              headers=auth_headers).json()
    assert [c["id"] for c in natural_list] == [natural["id"]]
    assert natural_list[0]["customer_type"] == "natural"
    found = client.get("/api/customers?search=14012463917",
                       headers=auth_headers).json()
    assert [c["id"] for c in found] == [customer["id"]]
    # Duplicate legal id -> 409.
    resp = client.post("/api/customers",
                       json={**LEGAL_PAYLOAD, "email": "x@example.com",
                             "mobile": "09121111111",
                             "national_code": "0499370899"},
                       headers=auth_headers)
    assert resp.status_code == 409, resp.text


def test_legal_inactive_company_registration_rejected(
        client, auth_headers, transport):
    _configure_jibit(client, auth_headers)
    # Lookup says dissolved -> form would fill state منحل شده ->
    # backend rejects the registration with a Persian error.
    transport.legal = {**transport.legal, "state": "منحل شده"}
    lookup = client.post("/api/customers/legal-lookup",
                         json={"legal_national_code": "14012463917"},
                         headers=auth_headers)
    assert lookup.json()["active"] is False
    payload = {**LEGAL_PAYLOAD, **lookup.json()["company"]}
    resp = client.post("/api/customers", json=payload,
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "فعال" in resp.text
    assert "ثبت کاربر حقوقی" in resp.text
    # Nothing was created.
    assert client.get("/api/customers?customer_type=legal",
                      headers=auth_headers).json() == []
    # Missing economic code / legal id / company name also rejected
    # (company_state is no longer a body field at all).
    for missing in ("economic_code", "legal_national_code",
                    "company_name"):
        bad = {k: v for k, v in LEGAL_PAYLOAD.items() if k != missing}
        resp = client.post("/api/customers", json=bad,
                           headers=auth_headers)
        assert resp.status_code == 400, (missing, resp.text)
    # A later ACTIVE lookup lets the same payload register; a manual
    # state edit afterwards cannot fake «منحل شده» (or anything) —
    # the stored state stays the lookup's «فعال».
    transport.legal = {**transport.legal, "state": "فعال"}
    lookup = client.post("/api/customers/legal-lookup",
                         json={"legal_national_code": "14012463917"},
                         headers=auth_headers)
    assert lookup.json()["active"] is True
    created = client.post("/api/customers", json=LEGAL_PAYLOAD,
                          headers=auth_headers)
    assert created.status_code == 201, created.text
    cid = created.json()["id"]
    resp = client.put(f"/api/customers/{cid}",
                      json={"company_state": "منحل شده",
                            "company_checked_at": "1999-01-01T00:00:00"},
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    detail = client.get(f"/api/customers/{cid}",
                        headers=auth_headers).json()
    assert detail["company_state"] == "فعال"
    assert not detail["company_checked_at"].startswith("1999")
    # But if the LATEST lookup turns inactive, further updates of
    # the legal record are rejected until it is active again.
    transport.legal = {**transport.legal, "state": "منحل شده"}
    client.post("/api/customers/legal-lookup",
                json={"legal_national_code": "14012463917"},
                headers=auth_headers)
    resp = client.put(f"/api/customers/{cid}",
                      json={"notes": "یادداشت"},
                      headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "فعال" in resp.text
