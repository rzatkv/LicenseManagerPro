"""IPPanel send variants (v3.0.14): the 13 POST /api/send variants plus
send-via-URL, cancel and calculate-price — service level and router
level. ALL HTTP is MOCKED (FakeClient); the live Edge API is down.
"""
import pytest

from services import sms_ippanel as ippanel
from test_ippanel import (
    API_KEY,
    SENDER,
    TO,
    FakeClient,
    FakeResp,
    _not_found,
    _ok,
    _set_ippanel,
    _unauthorized,
    _unprocessable,
)


def _ok_ids(ids=(1123594208,)):
    return FakeResp(200, {
        "data": {"message_outbox_ids": list(ids)},
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })


# --- service: JSON send variants -------------------------------------------

@pytest.mark.parametrize("fn,kwargs,stype", [
    (ippanel.send_peer_to_peer,
     {"from_number": SENDER, "params": [{"recipients": [TO], "message": "a"},
                                        {"recipients": [TO], "message": "b"}]},
     "peer_to_peer"),
    (ippanel.send_postal_code,
     {"from_number": "+98BANK", "message": "hi",
      "params": [{"bank": "all", "postal_code": 12345, "gender": 0}]},
     "postal_code"),
    (ippanel.send_country,
     {"from_number": "+98BANK", "message": "hi",
      "params": [{"bank": "all", "pre": 938, "province_id": 89}]},
     "country"),
    (ippanel.send_job,
     {"from_number": "+98PRO", "message": "hi",
      "params": [{"main_category_id": 1, "sub_category_id": 2}]},
     "job"),
    (ippanel.send_keyword_phonebook,
     {"from_number": SENDER, "message": "hi {ex_1}", "params": [{"phonebook_id": 1}]},
     "keyword_phonebook"),
    (ippanel.send_phonebook,
     {"from_number": SENDER, "message": "hi",
      "params": [{"phonebook_id": 1, "type": "all", "start": 0, "size": 10}]},
     "phonebook"),
])
def test_send_json_variants(monkeypatch, fn, kwargs, stype):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = fn(API_KEY, **kwargs)
    assert data["message_outbox_ids"] == [1123594208]
    method, url, call = fake.calls[0]
    assert method == "POST" and url == "https://edge.ippanel.com/v1/api/send"
    assert call["json"]["sending_type"] == stype
    assert call["headers"]["Authorization"] == API_KEY


def test_send_geolocation_default_and_override(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    params = [{"province_id": 89, "pre": "912", "gender": 1,
               "from_age": 1300, "to_age": 1410,
               "operator": [{"start": 0, "size": 10, "id": 1}]}]
    ippanel.send_geolocation(API_KEY, "+98BANK", "hi", params)
    body = fake.calls[0][2]["json"]
    # Docs example value is the default; pre stays a string (docs table
    # says int, example sends "912").
    assert body["sending_type"] == "geolocation"
    assert body["params"][0]["pre"] == "912"
    ippanel.send_geolocation(API_KEY, "+98BANK", "hi", params, sending_type="country")
    assert fake.calls[1][2]["json"]["sending_type"] == "country"


def test_send_geolocation_int_pre_accepted(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    ippanel.send_geolocation(API_KEY, "+98BANK", "hi",
                             [{"province_id": 89, "pre": 912}])
    assert fake.calls[0][2]["json"]["params"][0]["pre"] == 912


def test_send_votp_has_no_from_number(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    ippanel.send_votp(API_KEY, "45852", [TO])
    body = fake.calls[0][2]["json"]
    assert body["sending_type"] == "votp"
    assert body["message"] == "45852"
    assert body["params"] == {"recipients": [TO]}
    assert "from_number" not in body  # docs: no from_number in the body


def test_send_generic_dispatch(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = ippanel.send_generic(API_KEY, "webservice", {
        "from_number": SENDER, "message": "hi", "params": {"recipients": [TO]}})
    assert data["message_outbox_ids"] == [1123594208]
    assert fake.calls[0][2]["json"]["sending_type"] == "webservice"


def test_send_422_error(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _unprocessable()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.send_peer_to_peer(API_KEY, SENDER, [])
    assert "400-2" in str(exc.value)


def test_send_auth_error(monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _unauthorized()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelAuthError):
        ippanel.send_job(API_KEY, SENDER, "hi", [])


# --- service: multipart send variants --------------------------------------

@pytest.mark.parametrize("fn,kwargs,field", [
    (ippanel.send_peer_to_peer_file,
     {"from_number": SENDER}, "files[]"),
    (ippanel.send_keyword_file,
     {"from_number": SENDER, "message": "hi {ex_B}"}, "files[]"),
    (ippanel.send_file,
     {"from_number": SENDER, "message": "hi"}, "files[]"),
])
def test_send_multipart_variants(monkeypatch, fn, kwargs, field):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    files = [("nums.csv", b"a,b\n", "text/csv")]
    data = fn(API_KEY, files=files, **kwargs)
    assert data["message_outbox_ids"] == [1123594208]
    call = fake.calls[0][2]
    assert call["files"][0][0] == field
    assert call["files"][0][1][0] == "nums.csv"
    # Multipart: no JSON Content-Type header, only the raw token.
    assert "Content-Type" not in call["headers"]
    assert call["headers"]["Authorization"] == API_KEY


# --- service: via-URL / cancel / calculate-price ---------------------------

def test_send_via_url_apikey_no_auth_header(monkeypatch):
    fake = FakeClient({("GET", "/api/send/webservice"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = ippanel.send_via_url(apikey=API_KEY, sender=SENDER, message="hi", to=TO)
    assert data["message_outbox_ids"] == [1123594208]
    method, url, call = fake.calls[0]
    assert method == "GET" and url.endswith("/api/send/webservice")
    assert "Authorization" not in call["headers"]
    assert call["params"] == {"from": SENDER, "message": "hi", "to": TO,
                              "apikey": API_KEY}


def test_send_via_url_username_password(monkeypatch):
    fake = FakeClient({("GET", "/api/send/webservice"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    ippanel.send_via_url(username="u", password="p", sender=SENDER,
                         message="hi", to=TO)
    params = fake.calls[0][2]["params"]
    assert params["username"] == "u" and params["password"] == "p"
    assert "apikey" not in params


def test_cancel_and_calculate_price(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/send/cancel"): _ok(),
        ("POST", "/api/send/calculate-price"):
            _ok({"mci_price": 10, "other_price": 20, "parts": 1}),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.cancel_scheduled(API_KEY, 1123594208)["ok"] is True
    assert fake.calls[0][2]["json"] == {"message_outbox_id": 1123594208}
    data = ippanel.calculate_price(API_KEY, SENDER, "hi")
    assert data["parts"] == 1
    assert fake.calls[1][2]["json"] == {"number": SENDER, "message": "hi"}


def test_cancel_404(monkeypatch):
    fake = FakeClient({("POST", "/api/send/cancel"): _not_found()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.cancel_scheduled(API_KEY, 999)
    assert exc.value.status_code == 404


# --- router: send -----------------------------------------------------------

def test_router_send_webservice_and_pattern(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send",
                       json={"sending_type": "webservice", "from_number": SENDER,
                             "message": "hi", "params": {"recipients": [TO]}},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["message_outbox_ids"] == [1123594208]
    resp = client.post("/api/ippanel/send",
                       json={"sending_type": "pattern", "from_number": SENDER,
                             "code": "abc", "recipients": [TO],
                             "params": {"code": "123"}},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert fake.calls[1][2]["json"]["code"] == "abc"


def test_router_send_votp_and_geolocation(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send",
                       json={"sending_type": "votp", "message": "45852",
                             "params": {"recipients": [TO]}},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    resp = client.post("/api/ippanel/send",
                       json={"sending_type": "geolocation", "from_number": "+98BANK",
                             "message": "hi",
                             "params": [{"province_id": 89, "pre": "912"}]},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert fake.calls[1][2]["json"]["sending_type"] == "geolocation"


def test_router_send_upload_file_variant(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send/upload",
                       data={"sending_type": "file", "from_number": SENDER,
                             "message": "hi"},
                       files={"files": ("nums.csv", b"a\n", "text/csv")},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["message_outbox_ids"] == [1123594208]
    assert "files" in fake.calls[0][2]


def test_router_send_via_url_requires_auth_choice(client, auth_headers, monkeypatch):
    fake = FakeClient({("GET", "/api/send/webservice"): _ok_ids()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send/via-url",
                       json={"sender": SENDER, "message": "hi", "to": TO},
                       headers=auth_headers)
    assert resp.status_code == 400  # neither apikey nor username+password
    resp = client.post("/api/ippanel/send/via-url",
                       json={"sender": SENDER, "message": "hi", "to": TO,
                             "apikey": API_KEY},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert fake.calls[0][2]["params"]["apikey"] == API_KEY


def test_router_calculate_price(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send/calculate-price"):
                       _ok({"mci_price": 10, "other_price": 20, "parts": 2})})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send/calculate-price",
                       json={"number": SENDER, "message": "hi"},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["parts"] == 2
