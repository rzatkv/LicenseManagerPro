"""IPPanel Edge API extension (v3.0.14): service + router tests.

ALL HTTP is MOCKED (FakeClient via monkeypatched create_ippanel_client)
— the live Edge API (edge.ippanel.com) is down (Cloudflare 502), so no
live call is ever made here. Covers one happy-path + one error-path
test per operation group, envelope 401/422 handling, the genders
bare-data response, the Country V2 sending_type override, cancel 404,
and the router's "not configured" 400.
"""
import logging
import urllib.parse
from datetime import datetime, timezone

import httpx
import pytest

from services import sms_ippanel as ippanel

API_KEY = "EDGE-TEST-KEY-123"
SENDER = "+983000505"
TO = "+989121234567"


class FakeResp:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class FakeClient:
    """Records every call; longest-suffix route wins."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def _call(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        for (m, suffix), resp in sorted(self.routes.items(),
                                        key=lambda kv: -len(kv[0][1])):
            if m == method and url.endswith(suffix):
                return resp(self, kwargs) if callable(resp) else resp
        return FakeResp(404, {"meta": {"status": False, "message_code": "404-1"}})

    def post(self, url, **kwargs):
        return self._call("POST", url, **kwargs)

    def get(self, url, **kwargs):
        return self._call("GET", url, **kwargs)

    def put(self, url, **kwargs):
        return self._call("PUT", url, **kwargs)

    def delete(self, url, **kwargs):
        return self._call("DELETE", url, **kwargs)

    def close(self):
        pass


def _ok(data=None):
    if isinstance(data, dict):
        payload_data = {"ok": True, **data}
    elif data is None:
        payload_data = {"ok": True}
    else:
        payload_data = data  # e.g. update-option returns data: true
    return FakeResp(200, {
        "data": payload_data,
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })


def _ok_list(items):
    return FakeResp(200, {
        "data": list(items),
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })


def _unauthorized():
    return FakeResp(401, {
        "data": None,
        "meta": {"status": False, "message": "اطلاعات وارد شده صحیح نمی باشد",
                 "message_code": "400-1", "errors": {}},
    })


def _unprocessable():
    return FakeResp(422, {
        "data": None,
        "meta": {"status": False, "message": "bad", "message_code": "400-2",
                 "errors": {"message": ["required"]}},
    })


def _not_found():
    return FakeResp(404, {
        "data": None,
        "meta": {"status": False, "message": "not found", "message_code": "404-1"},
    })


def _set_ippanel(client, auth_headers, api_key=API_KEY, sender=SENDER):
    resp = client.put(
        "/api/settings/sms-config",
        json={"active_provider": "ippanel",
              "providers": {"ippanel": {"api_key": api_key, "sender": sender}}},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text


# --- envelope handling ----------------------------------------------------

def test_envelope_401_raises_auth_error(monkeypatch):
    fake = FakeClient({("POST", "/api/send/cancel"): _unauthorized()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelAuthError):
        ippanel.cancel_scheduled(API_KEY, 999)


def test_envelope_422_surfaces_code(monkeypatch):
    fake = FakeClient({("POST", "/api/send/cancel"): _unprocessable()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.cancel_scheduled(API_KEY, 999)
    assert "400-2" in str(exc.value)


def test_envelope_404_keeps_status_code(monkeypatch):
    fake = FakeClient({("POST", "/api/send/cancel"): _not_found()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.cancel_scheduled(API_KEY, 999)
    assert exc.value.status_code == 404


def test_genders_bare_data_no_meta(monkeypatch):
    """Docs: Get Genders returns a bare data[] with NO meta object."""
    fake = FakeClient({("GET", "/api/send/banks/genders"): FakeResp(200, {
        "data": [{"id": 1, "name": "مرد"}, {"id": 2, "name": "زن"}],
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = ippanel.get_genders(API_KEY)
    assert data == [{"id": 1, "name": "مرد"}, {"id": 2, "name": "زن"}]


def test_raw_token_header_not_bearer(monkeypatch):
    fake = FakeClient({("GET", "/api/send/banks/provinces"): _ok_list([{"id": 89}])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    ippanel.get_provinces(API_KEY)
    assert fake.calls[0][2]["headers"]["Authorization"] == API_KEY


# --- send lookups (11) ----------------------------------------------------

@pytest.mark.parametrize("fn,kwargs,path", [
    (ippanel.get_provinces, {}, "/api/send/banks/provinces"),
    (ippanel.get_counties, {"province_id": 89}, "/api/send/banks/counties"),
    (ippanel.get_cities, {"county_id": 5}, "/api/send/banks/cities"),
    (ippanel.get_v2_provinces, {}, "/v2/api/send/banks/provinces"),
    (ippanel.get_v2_counties, {"province_id": 89}, "/v2/api/send/banks/counties"),
    (ippanel.get_v2_cities, {"county_id": 5}, "/v2/api/send/banks/cities"),
    (ippanel.get_jobs_categories, {}, "/api/send/jobs/categories"),
    (ippanel.get_jobs_sub_categories, {"main_category_id": 1},
     "/api/send/jobs/sub-categories"),
])
def test_send_lookups_happy(monkeypatch, fn, kwargs, path):
    fake = FakeClient({("GET", path): _ok_list([{"id": 1, "name": "x"}])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = fn(API_KEY, **kwargs)
    assert data == [{"id": 1, "name": "x"}]
    method, url, call = fake.calls[0]
    assert method == "GET" and url.endswith(path)
    assert url.startswith("https://edge.ippanel.com/v1")


def test_v2_counts_path_has_v2_after_v1(monkeypatch):
    fake = FakeClient({("GET", "/v2/api/send/banks/counts"):
                       _ok({"mci_count": 1, "irancell_count": 2, "other_count": 3})})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    data = ippanel.get_v2_counts(API_KEY, 89, pre="912")
    assert data["mci_count"] == 1
    assert fake.calls[0][1] == "https://edge.ippanel.com/v1/v2/api/send/banks/counts"
    assert fake.calls[0][2]["params"]["pre"] == "912"


def test_jobs_number_count_422(monkeypatch):
    fake = FakeClient({("GET", "/api/send/jobs/number-count"): _unprocessable()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.get_jobs_number_count(API_KEY, 999)
    assert "400-2" in str(exc.value)


# --- patterns (5) ---------------------------------------------------------

def test_patterns_crud(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/patterns/normal"): _ok({"id": 1, "pattern_code": "abc"}),
        ("GET", "/api/patterns"): _ok_list([{"pattern_code": "abc"}]),
        ("GET", "/api/patterns/abc"): _ok({"pattern_code": "abc"}),
        ("PUT", "/api/patterns/normal/abc"): _ok({"pattern_code": "abc"}),
        ("DELETE", "/api/patterns/normal/abc"): _ok(),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.create_pattern(API_KEY, "d", True, "hi {x}",
                                  [{"name": "x", "type": "string"}])["pattern_code"] == "abc"
    assert fake.calls[0][2]["json"]["variable"] == [{"name": "x", "type": "string"}]
    assert ippanel.list_patterns(API_KEY, page=1, per_page=10,
                                 filters={"code": "abc"})[0]["pattern_code"] == "abc"
    assert fake.calls[1][2]["params"]["filter[code]"] == "abc"
    assert ippanel.get_pattern(API_KEY, "abc")["pattern_code"] == "abc"
    assert ippanel.update_pattern(API_KEY, "abc", {"message": "hi2"})["ok"] is True
    assert ippanel.delete_pattern(API_KEY, "abc")["ok"] is True


def test_pattern_delete_404(monkeypatch):
    fake = FakeClient({("DELETE", "/api/patterns/normal/nope"): _not_found()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError) as exc:
        ippanel.delete_pattern(API_KEY, "nope")
    assert exc.value.status_code == 404


# --- inbox (1) / numbers (3) / reports (4) --------------------------------

def test_inbox_and_numbers(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/report/messages-inbox"): _ok_list([{"messages_inbox_id": 7}]),
        ("POST", "/api/numbers/assign"): _ok(),
        ("POST", "/api/numbers/unassign"): _ok(),
        ("GET", "/api/number/numbers"): _ok_list([{"id": 1, "number": SENDER}]),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.list_inbox(API_KEY, from_id=6)[0]["messages_inbox_id"] == 7
    assert fake.calls[0][2]["json"]["filters"] == {"from_id": 6}
    ippanel.assign_number(API_KEY, {"number": SENDER, "target_user_id": 2},
                          send=True, gets=True)
    assert fake.calls[1][2]["json"]["send"] is True
    ippanel.unassign_number(API_KEY, {"number_id": 1, "target_user": "u2"})
    assert ippanel.list_numbers(API_KEY)[0]["number"] == SENDER
    # Singular path, not /api/numbers/numbers.
    assert fake.calls[3][1].endswith("/api/number/numbers")


def test_list_numbers_edge_shape_contract(monkeypatch):
    """Numbers list (2026-12-12): Edge rows (docs/numbers/list-numbers.md)
    carry id / number / operator_id / alias / gets / is_66_char — NO
    `send` and NO `assigned_to`. The passthrough must not invent those
    fields: the frontend reads gets (the one real access value) and
    renders send/assignee as unknown when absent."""
    rows = [
        {"id": 10001, "number": "+981234567890", "operator_id": 1,
         "alias": None, "gets": 0, "is_66_char": 0},
        {"id": 10002, "number": "+983000505", "operator_id": 2,
         "alias": "Main", "gets": 1, "is_66_char": 0},
    ]
    fake = FakeClient({("GET", "/api/number/numbers"): _ok_list(rows)})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_numbers(API_KEY)
    assert result == rows
    assert all("send" not in r and "assigned_to" not in r for r in result)
    assert [r["gets"] for r in result] == [0, 1]


def test_list_user_documents_edge_shape_contract(monkeypatch):
    """Documents list (2026-12-12): Edge rows (docs/user/documents/
    list-document.md) are document TYPES with a `user_document` field
    (null = not submitted) and NO top-level `status`. The passthrough
    must keep that shape: the frontend derives the status from
    user_document, never from a `status` field."""
    rows = [
        {"id": 1, "title": "National ID card", "description": "d",
         "need_file": "1", "show_profile": "1", "expire_after_days": "365",
         "show_order": "1", "file_count": "1", "files_structure": [],
         "sample_file": [], "user_document": None},
        {"id": 2, "title": "Business licence", "description": "d",
         "need_file": "1", "show_profile": "0", "expire_after_days": "365",
         "show_order": "2", "file_count": "1", "files_structure": [],
         "sample_file": [],
         "user_document": {"status": "approved",
                           "files": [{"title": "licence.png",
                                      "address": "https://cdn.example/x.png"}]}},
    ]
    fake = FakeClient({("GET", "/api/user/documents"): _ok_list(rows)})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_user_documents(API_KEY)
    assert result == rows
    assert all("status" not in r for r in result)
    assert result[0]["user_document"] is None
    assert result[1]["user_document"]["status"] == "approved"


def test_reports(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/report/new_list"): _ok_list([{"messages_outbox_id": 5}]),
        ("GET", "/api/report/by_bulk"): _ok({"messages_outbox_id": 5}),
        ("GET", "/api/report/bulk_stats"): _ok({"sent": {}}),
        ("GET", "/api/report/recipients"): _ok_list([{"recipient": TO}]),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.list_outbox(API_KEY, filters={"state_id": 6})[0]["messages_outbox_id"] == 5
    assert ippanel.get_outbox_by_id(API_KEY, 5)["messages_outbox_id"] == 5
    assert fake.calls[1][2]["params"] == {"messages_outbox_id": 5}
    assert ippanel.get_bulk_stats(API_KEY, 5)["ok"] is True
    assert ippanel.list_recipients(API_KEY, 5)[0]["recipient"] == TO


def test_reports_auth_failure(monkeypatch):
    fake = FakeClient({("POST", "/api/report/new_list"): _unauthorized()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelAuthError):
        ippanel.list_outbox(API_KEY)


# --- users (10) / package (1) ---------------------------------------------

def test_users(monkeypatch):
    fake = FakeClient({
        ("GET", "/api/user/parents_tree"): _ok({"tree": []}),
        ("GET", "/api/user/list"): _ok_list([{"user_id": 2}]),
        ("POST", "/api/user/create"): _ok(),
        ("POST", "/api/user/check_exist"): _ok(),
        ("POST", "/api/user/update"): _ok(),
        ("GET", "/api/user/show"): _ok({"user_id": 2}),
        ("GET", "/api/user/documents"): _ok_list([{"id": 6}]),
        ("POST", "/api/user/documents/upload"): _ok(),
        ("POST", "/api/user/documents/remove"): _ok(),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.get_parents_tree(API_KEY, 2)["tree"] == []
    assert ippanel.list_users(API_KEY)[0]["user_id"] == 2
    ippanel.create_user(API_KEY, {"user_name": "u2", "password": "Pass1234!",
                                  "national_code": "0012345678",
                                  "mobile_number": TO, "birth_date": "1990-01-01",
                                  "acl_id": 1})
    ippanel.check_user_exist(API_KEY, "u2")
    assert fake.calls[3][2]["json"] == {"user_name": "u2"}  # example body field
    ippanel.update_user(API_KEY, 2, {"name": "Ali"})
    assert fake.calls[4][2]["json"]["name"] == "Ali"  # example body field
    assert ippanel.show_user(API_KEY, 2)["user_id"] == 2
    assert ippanel.list_user_documents(API_KEY)[0]["id"] == 6
    # Upload/remove are POST (docs say GET) — multipart / JSON respectively.
    ippanel.upload_user_document(API_KEY, 6, [("doc.png", b"PNG", "image/png")])
    assert "files" in fake.calls[7][2]
    ippanel.remove_user_document(API_KEY, 6)
    assert fake.calls[8][2]["json"] == {"document_id": 6}


def test_package_list(monkeypatch):
    fake = FakeClient({("GET", "/api/acl/package/list"): _ok_list([{"acl_role_id": 1}])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.list_packages(API_KEY)[0]["acl_role_id"] == 1
    assert fake.calls[0][2]["params"] == {"page": 1, "per_page": 10}


def test_users_create_422(monkeypatch):
    fake = FakeClient({("POST", "/api/user/create"): _unprocessable()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError):
        ippanel.create_user(API_KEY, {"user_name": "u2"})


# --- phonebook (17) -------------------------------------------------------

def test_phonebook_lists_and_numbers(monkeypatch):
    fake = FakeClient({
        ("GET", "/api/phonebooks/list-new"): _ok_list([{"id": 1, "title": "t"}]),
        ("POST", "/api/phonebooks"): _ok({"id": 1}),
        ("POST", "/api/phonebooks/delete-list"): _ok(),
        ("PUT", "/api/phonebooks/1"): _ok(),
        ("POST", "/api/phonebooks/numbers/add-list-new"):
            FakeResp(200, {"data": {"added": 1, "errors": [], "existences": []},
                           "meta": {"status": True, "message_code": "201-1"}}),
        ("POST", "/api/phonebooks/numbers/delete-list"): _ok(),
        ("GET", "/api/phonebooks/numbers/contact-list/9"): _ok({"id": 9}),
        ("GET", "/api/phonebooks/numbers/contact-list"): _ok_list([{"id": 9}]),
        ("GET", "/api/phonebooks/numbers/contact-list/export"): _ok(),
        ("PUT", "/api/phonebooks/numbers/update-new/9"): _ok(),
        ("POST", "/api/phonebooks/1/import"): _ok(),
        ("GET", "/api/phonebooks/1/import/get-sample"): _ok(),
        ("GET", "/api/phonebooks/1/export"): _ok(),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.list_phonebooks(API_KEY)[0]["title"] == "t"
    assert ippanel.create_phonebook(API_KEY, "t")["id"] == 1
    ippanel.delete_phonebooks(API_KEY, [1])
    assert fake.calls[2][2]["json"] == {"listPhonebooks": [1]}
    ippanel.update_phonebook(API_KEY, 1, title="t2")
    assert fake.calls[3][2]["json"] == {"title": "t2"}
    data = ippanel.add_phonebook_numbers(
        API_KEY, [{"number": TO, "phonebook_id": 1}])
    assert data["added"] == 1
    ippanel.delete_phonebook_numbers(API_KEY, [9])
    # delete-list path, NOT add-list-new (the docs example curl is wrong).
    assert fake.calls[5][1].endswith("/api/phonebooks/numbers/delete-list")
    assert fake.calls[5][2]["json"] == {"listNumbers": [9]}
    assert ippanel.show_phonebook_number(API_KEY, 9)["id"] == 9
    assert ippanel.list_phonebook_numbers(API_KEY, {"phonebook_id": 1})[0]["id"] == 9
    ippanel.export_phonebook_numbers(API_KEY, {"phonebook_id": 1})
    ippanel.update_phonebook_number(API_KEY, 9, TO, 1, name="Ali")
    assert fake.calls[9][2]["json"]["name"] == "Ali"
    ippanel.import_phonebook_numbers(API_KEY, 1, [("n.xlsx", b"x", "application/xlsx")])
    assert "files" in fake.calls[10][2]
    ippanel.get_phonebook_import_sample(API_KEY, 1)
    ippanel.export_phonebook_members(API_KEY, 1)


def test_phonebook_options(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/phonebooks/options"): _ok({"id": 3, "title": "t1"}),
        ("PUT", "/api/phonebooks/options/3"): _ok(True),
        ("GET", "/api/phonebooks/options/list-new"): _ok_list([{"id": 3}]),
        ("POST", "/api/phonebooks/options/delete-list"): _ok(),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.create_phonebook_option(API_KEY, "int", "t1")["id"] == 3
    ippanel.update_phonebook_option(API_KEY, 3, "t2")
    assert ippanel.list_phonebook_options(API_KEY, "int", "t1")[0]["id"] == 3
    assert fake.calls[2][2]["params"]["type"] == "int"
    assert fake.calls[2][2]["params"]["title"] == "t1"
    ippanel.delete_phonebook_options(API_KEY, [3])
    # Body field is listOptions (the example), not listNumbers (the table).
    assert fake.calls[3][2]["json"] == {"listOptions": [3]}


def test_phonebook_add_422(monkeypatch):
    fake = FakeClient({("POST", "/api/phonebooks/numbers/add-list-new"): _unprocessable()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with pytest.raises(ippanel.IppanelError):
        ippanel.add_phonebook_numbers(API_KEY, [{"number": "bad"}])


# --- tickets (5: create/list/show/reply + categories) ----------------------

def test_tickets(monkeypatch):
    fake = FakeClient({
        ("POST", "/api/ticket"): _ok({"ticket_id": 11}),
        ("GET", "/api/ticket"): _ok_list([{"ticket_id": 11}]),
        ("GET", "/api/ticket/show"): _ok({"ticket_id": 11}),
        ("POST", "/api/ticket/interaction"): _ok({"interaction_id": 1}),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    assert ippanel.create_ticket(API_KEY, "s", 1, "d")["ticket_id"] == 11
    assert "files" not in fake.calls[0][2]  # no attachment -> no multipart files
    assert ippanel.list_tickets(API_KEY)["items"][0]["ticket_id"] == 11
    assert ippanel.show_ticket(API_KEY, 11)["ticket_id"] == 11
    assert fake.calls[2][2]["params"] == {"ticket_id": 11}
    assert ippanel.reply_ticket(API_KEY, 11, "reply",
                                ("a.png", b"PNG", "image/png"))["interaction_id"] == 1
    assert "files" in fake.calls[3][2]


def _wire_client(captured):
    """Real httpx client whose transport records the exact wire request
    (headers + body) instead of answering — the shape of the request
    is what Edge validates."""
    def handler(request):
        captured.append(request)
        return httpx.Response(200, json={
            "data": {"ticket_id": 11, "interaction_id": 1},
            "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
        })
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_ticket_create_without_file_sends_form_data():
    """No attachment -> the three fields go as urlencoded form data
    with a form content type, NOT application/json. Live 2026-12-12
    Edge rejected the create with all three fields "required" because
    _request sent application/json with a form-encoded body, so Edge
    parsed nothing."""
    captured = []
    client = _wire_client(captured)
    assert ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)["ticket_id"] == 11
    req = captured[0]
    assert req.headers["content-type"].startswith("application/x-www-form-urlencoded")
    fields = urllib.parse.parse_qs(req.content.decode())
    assert fields == {"subject": ["s"], "category_id": ["1"], "description": ["d"]}


def test_ticket_create_with_file_sends_multipart():
    """With an attachment the fields ride along as multipart (this
    path already worked live — the JSON header was omitted for files)."""
    captured = []
    client = _wire_client(captured)
    assert ippanel.create_ticket(API_KEY, "s", 1, "d",
                                 file=("a.png", b"PNG", "image/png"),
                                 client=client)["ticket_id"] == 11
    req = captured[0]
    assert req.headers["content-type"].startswith("multipart/form-data")
    assert b"subject" in req.content and b"category_id" in req.content
    assert b"description" in req.content


def test_ticket_reply_without_file_sends_form_data():
    """reply_ticket shares the create path (data=, files=None) and had
    the same JSON-content-type bug."""
    captured = []
    client = _wire_client(captured)
    assert ippanel.reply_ticket(API_KEY, 11, "reply", client=client)["interaction_id"] == 1
    req = captured[0]
    assert req.headers["content-type"].startswith("application/x-www-form-urlencoded")
    fields = urllib.parse.parse_qs(req.content.decode())
    assert fields == {"ticket_id": ["11"], "description": ["reply"]}


def _ticket_500_client(list_rows, list_status=200):
    """MockTransport client for the live 2026-12-12 create shape: POST
    /api/ticket -> HTTP 500 with a JSON envelope (Edge 500s AFTER
    creating the ticket), GET /api/ticket -> the given rows."""
    def handler(request):
        if request.method == "POST" and request.url.path.endswith("/api/ticket"):
            return httpx.Response(500, json={
                "data": None,
                "meta": {"status": False, "message": "Internal Server Error",
                         "message_code": "500-1", "errors": {}},
            })
        if request.method == "GET" and request.url.path.endswith("/api/ticket"):
            return httpx.Response(list_status, json={
                "data": list_rows,
                "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
            })
        return httpx.Response(404, json={"meta": {"status": False}})
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_ticket_create_edge_500_after_create_recovers_from_list():
    """Live 2026-12-12: Edge answered POST /api/ticket with HTTP 500
    AFTER creating the ticket (list 4 -> 5). create_ticket re-fetches
    the list and returns the just-created ticket instead of failing."""
    now = datetime.now(timezone.utc).isoformat()
    rows = [
        {"ticket_id": 99, "subject": "s", "category_id": 1, "created_at": now},
        {"ticket_id": 11, "subject": "old", "category_id": 1,
         "created_at": "2025-01-01T10:00:00.000000Z"},
    ]
    client = _ticket_500_client(rows)
    result = ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)
    assert result["ticket_id"] == 99


def test_ticket_create_edge_500_non_json_body_recovers():
    """The other live shape of the 500: a non-JSON body (e.g. an HTML
    error page) — _request raises "HTTP 500" and the recovery still
    finds the ticket in the re-fetched list."""
    def handler(request):
        if request.method == "POST":
            return httpx.Response(500, content=b"<html>error</html>")
        return httpx.Response(200, json={
            "data": [{"ticket_id": 99, "subject": "s", "category_id": 1,
                      "created_at": datetime.now(timezone.utc).isoformat()}],
            "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
        })
    client = httpx.Client(transport=httpx.MockTransport(handler))
    assert ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)["ticket_id"] == 99


def test_ticket_create_edge_500_without_new_ticket_is_clear_persian_error():
    """Edge 500 and no matching recent ticket in the re-fetched list:
    a clear Persian error, never a bare "HTTP 500"."""
    old = [{"ticket_id": 11, "subject": "other", "category_id": 2,
            "created_at": "2025-01-01T10:00:00.000000Z"}]
    client = _ticket_500_client(old)
    with pytest.raises(ippanel.IppanelError) as excinfo:
        ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)
    assert "HTTP 500" not in str(excinfo.value)
    assert "آی‌پی‌پنل" in str(excinfo.value)
    assert excinfo.value.status_code == 500


def test_ticket_create_edge_500_stale_same_subject_is_not_a_match():
    """An old ticket with the same subject + category (created days
    ago) must NOT be mistaken for the just-created one — the recovery
    only accepts tickets created in the last 10 minutes."""
    stale = [{"ticket_id": 11, "subject": "s", "category_id": 1,
              "created_at": "2025-12-09T10:00:00.000000Z"}]
    client = _ticket_500_client(stale)
    with pytest.raises(ippanel.IppanelError) as excinfo:
        ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)
    assert "HTTP 500" not in str(excinfo.value)
    assert "آی‌پی‌پنل" in str(excinfo.value)


def test_ticket_create_edge_500_and_list_refetch_fails():
    """Edge 500 on create AND the list re-fetch fails too: still a
    clear Persian error, not a crash."""
    def handler(request):
        return httpx.Response(500, json={
            "data": None,
            "meta": {"status": False, "message": "Internal Server Error",
                     "message_code": "500-1", "errors": {}},
        })
    client = httpx.Client(transport=httpx.MockTransport(handler))
    with pytest.raises(ippanel.IppanelError) as excinfo:
        ippanel.create_ticket(API_KEY, "s", 1, "d", client=client)
    assert "HTTP 500" not in str(excinfo.value)
    assert "آی‌پی‌پنل" in str(excinfo.value)
    assert excinfo.value.status_code == 500


def test_json_body_still_sends_json():
    """Guard the other side of the header rule: a json_body call still
    sends application/json."""
    captured = []
    client = _wire_client(captured)
    ippanel.send_generic(API_KEY, "webservice",
                         {"message": "hi", "recipients": [TO]}, client=client)
    req = captured[0]
    assert req.headers["content-type"] == "application/json"


def test_ticket_list_shapes(monkeypatch):
    """list_tickets normalises every plausible live shape to
    {"items", "total"} — the live list rendered empty because the rows
    nested under a key the old code did not look at. Each case is a raw
    Edge envelope (data + meta.status true) with a different data shape.
    """
    rows = [{"ticket_id": 11, "subject": "a"}, {"ticket_id": 12, "subject": "b"}]
    cases = [
        # (raw data in the envelope, expected items, expected total)
        (rows, rows, 2),                          # bare list (docs shape)
        ({"data": rows}, rows, 2),
        ({"items": rows}, rows, 2),
        ({"tickets": rows}, rows, 2),
        ({"list": rows}, rows, 2),
        ({"results": rows}, rows, 2),
        ({"rows": rows}, rows, 2),
        ({"data": {"data": rows, "total": 30}}, rows, 30),  # Laravel paginator
        ({"data": {"items": rows, "total": 7}}, rows, 7),
        ({"data": []}, [], 0),
        ([], [], 0),
    ]
    for raw, expected_items, total in cases:
        fake = FakeClient({("GET", "/api/ticket"): FakeResp(200, {
            "data": raw,
            "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
        })})
        monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
        result = ippanel.list_tickets(API_KEY, page=1, per_page=10)
        assert result["items"] == expected_items, raw
        assert result["total"] == total, raw
        assert result["page"] == 1 and result["per_page"] == 10


def test_ticket_forward_for_more_review_state_passes_through_unnormalized(monkeypatch):
    """Live 2026-12-12: Edge returned a ticket whose state name is
    "forward_for_more_review" with NO documented state_id (the docs
    list only 1-5). The backend must pass that row through exactly as
    Edge sent it — the frontend maps the name to «ارجاع به واحد
    مربوطه», and it can only do that if the backend neither drops nor
    rewrites the state. Covers both endpoint shapes: the list row
    (state as {name} object) and the show row (state as plain string).
    """
    row = {"ticket_id": 994218, "subject": "forwarded",
           "state": {"name": "forward_for_more_review"}}
    fake = FakeClient({("GET", "/api/ticket"): FakeResp(200, {
        "data": [row],
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_tickets(API_KEY)
    assert result["items"] == [row]
    assert result["items"][0]["state"] == {"name": "forward_for_more_review"}

    fake_show = FakeClient({("GET", "/api/ticket/show"): FakeResp(200, {
        "data": {"ticket_id": 994218, "subject": "forwarded",
                 "state": "forward_for_more_review", "state_id": None,
                 "interactions": [{"id": 1, "description": "We are on it.",
                                   "time": "1747808125"}]},
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake_show)
    shown = ippanel.show_ticket(API_KEY, 994218)
    assert shown["state"] == "forward_for_more_review"
    # The interaction row's Edge unix-seconds `time` must survive too —
    # the frontend's interactionTime fallback reads it when the row
    # carries no created_at (the live shape that rendered blank).
    assert shown["interactions"] == [{"id": 1, "description": "We are on it.",
                                      "time": "1747808125"}]


def test_ticket_list_unknown_shape_is_empty_not_an_error(monkeypatch):
    """An unrecognised shape yields an empty list, never an exception
    — the panel shows an empty state instead of crashing the tickets
    tab."""
    fake = FakeClient({("GET", "/api/ticket"): FakeResp(200, {
        "data": {"something_else": {"weird": True}},
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_tickets(API_KEY)
    assert result == {"items": [], "total": 0, "page": None, "per_page": None}


def test_ticket_list_temporary_shape_log_removed(monkeypatch, caplog):
    """The temporary keys-only list-shape log is gone (live shape
    confirmed 2026-12-12: raw type=list, normalised=4 then 5) — the
    ordinary category-count log stays, this line must not appear."""
    fake = FakeClient({("GET", "/api/ticket"): _ok_list([{"ticket_id": 11}])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with caplog.at_level(logging.INFO, logger="services.sms_ippanel"):
        ippanel.list_tickets(API_KEY)
    assert "ippanel ticket list: raw type=" not in caplog.text


def test_ticket_categories_from_category_endpoint(monkeypatch):
    """GET /api/ticket/category is the panel's own full list (the
    site's create-ticket form loads its subjects from it) — it lists
    every department, including ones with no tickets yet."""
    fake = FakeClient({("GET", "/api/ticket/category"): _ok_list([
        {"id": 7, "title": "مالی"},
        {"id": "3", "name": "فنی"},
        {"id": 7, "title": "مالی"},
        {"id": 9, "name": ""},
        {"id": None, "name": "No id"},
        {"id": 5},
    ])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    # name/title both accepted, string ids coerced, duplicates collapse,
    # unnamed / unidentified entries skipped, sorted by name; each item
    # carries its sub-categories (empty here — the sub-category route
    # is unmocked, so those fetches fail closed). The FAQ route is
    # unmocked too, so faq_categories is empty.
    assert result["categories"] == [{"id": 3, "name": "فنی", "sub_categories": []},
                                    {"id": 7, "name": "مالی", "sub_categories": []}]
    assert result["faq_categories"] == []
    # Category endpoint once, then one sub-category fetch per category
    # (with the category id as a query param), then one FAQ fetch —
    # no tickets fetch.
    assert len(fake.calls) == 4
    assert fake.calls[0][1].endswith("/api/ticket/category")
    assert fake.calls[1][1].endswith("/api/ticket/sub_category")
    assert fake.calls[1][2]["params"] == {"category_id": 3}
    assert fake.calls[2][1].endswith("/api/ticket/sub_category")
    assert fake.calls[2][2]["params"] == {"category_id": 7}
    assert fake.calls[3][1].endswith("/api/ticket/faq/category")
    assert fake.calls[3][2]["params"] == {"section": "ticket"}


def test_ticket_categories_fall_back_to_tickets(monkeypatch):
    """If the category endpoint fails, the departments are the distinct
    categories on the account's tickets (the previous behaviour)."""
    tickets = [
        {"ticket_id": 1, "category": {"id": 10, "name": "Plugins, Domains, API"}},
        {"ticket_id": 2, "category": {"id": 20, "title": "System Errors"}},
        {"ticket_id": 3, "category": {"id": 10, "name": "Plugins, Domains, API"}},
        {"ticket_id": 4, "category": {"id": 30, "name": ""}},
        {"ticket_id": 5},
    ]
    fake = FakeClient({
        ("GET", "/api/ticket/category"): _not_found(),
        ("GET", "/api/ticket"): _ok_list(tickets),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    # Duplicates collapse, unnamed / uncategorised tickets are skipped.
    # Fallback items carry no sub-categories (no fetch is attempted
    # for them). The FAQ categories are fetched independently, so
    # they are present even on the fallback path (empty here — the
    # FAQ route is unmocked).
    assert result["categories"] == [{"id": 10, "name": "Plugins, Domains, API",
                                     "sub_categories": []}]
    assert result["faq_categories"] == []
    # Category endpoint tried first, then one page of tickets, API max,
    # then one FAQ fetch.
    assert fake.calls[0][1].endswith("/api/ticket/category")
    assert fake.calls[1][2]["params"] == {"page": 1, "per_page": 1000}
    assert fake.calls[2][1].endswith("/api/ticket/faq/category")


def test_ticket_categories_bare_list_primary(monkeypatch):
    """A 200 with a bare list (no envelope) is normalised directly —
    the generic envelope path would raise on it."""
    fake = FakeClient({("GET", "/api/ticket/category"): FakeResp(200, [
        {"id": 1, "name": "مالی"},
        {"id": 2, "name": "فنی"},
    ])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [{"id": 2, "name": "فنی", "sub_categories": []},
                                    {"id": 1, "name": "مالی", "sub_categories": []}]
    assert result["faq_categories"] == []
    # Category endpoint once, then one sub-category fetch per category,
    # then one FAQ fetch — no tickets fetch.
    assert len(fake.calls) == 4


def test_ticket_categories_id_name_mapping(monkeypatch):
    """A dict mapping id -> name (under the envelope's data) is a
    valid category payload."""
    fake = FakeClient({("GET", "/api/ticket/category"): FakeResp(200, {
        "data": {"7": "مالی", "3": "فنی"},
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [{"id": 3, "name": "فنی", "sub_categories": []},
                                    {"id": 7, "name": "مالی", "sub_categories": []}]
    assert result["faq_categories"] == []
    assert len(fake.calls) == 4


def test_ticket_categories_category_id_label_fields(monkeypatch):
    """Items may carry the id under category_id/categoryId and the
    label under label."""
    fake = FakeClient({("GET", "/api/ticket/category"): _ok_list([
        {"category_id": "4", "label": "مشکلات سامانه"},
        {"categoryId": 5, "label": "عدم ارسال"},
        {"id": 6, "name": "ویرایش اطلاعات"},
    ])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 5, "name": "عدم ارسال", "sub_categories": []},
        {"id": 4, "name": "مشکلات سامانه", "sub_categories": []},
        {"id": 6, "name": "ویرایش اطلاعات", "sub_categories": []},
    ]
    assert result["faq_categories"] == []
    assert len(fake.calls) == 5


def test_ticket_categories_result_wrapped_list(monkeypatch):
    """A list wrapped under "result" inside the envelope's data is
    unwrapped."""
    fake = FakeClient({("GET", "/api/ticket/category"): FakeResp(200, {
        "data": {"result": [{"id": 1, "name": "مالی"}]},
        "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
    })})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [{"id": 1, "name": "مالی", "sub_categories": []}]
    assert result["faq_categories"] == []
    assert len(fake.calls) == 3


def test_ticket_categories_auth_failure_falls_back(monkeypatch):
    """A 401 on the category endpoint still falls back to the
    account's own tickets instead of failing the popup."""
    fake = FakeClient({
        ("GET", "/api/ticket/category"): _unauthorized(),
        ("GET", "/api/ticket"): _ok_list([
            {"ticket_id": 1, "category": {"id": 10, "name": "مالی"}},
        ]),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [{"id": 10, "name": "مالی", "sub_categories": []}]
    assert result["faq_categories"] == []
    assert fake.calls[0][1].endswith("/api/ticket/category")
    assert fake.calls[1][2]["params"] == {"page": 1, "per_page": 1000}
    assert fake.calls[2][1].endswith("/api/ticket/faq/category")


def test_ticket_categories_sub_categories_attached(monkeypatch):
    """Sub-categories come from GET /api/ticket/sub_category per
    top-level category (bare list and envelope shapes both work),
    and attach to their parent in the returned list."""
    def sub_categories(fake, kwargs):
        cid = kwargs.get("params", {}).get("category_id")
        if cid == 3:
            return FakeResp(200, [
                {"id": 31, "name": "ارسال دکل LBS"},
                {"id": 32, "name": "عدم ارسال"},
            ])
        if cid == 7:
            return _ok_list([{"id": 71, "name": "ویرایش اطلاعات"}])
        return _not_found()

    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 7, "name": "مالی"},
            {"id": 3, "name": "فنی"},
        ]),
        ("GET", "/api/ticket/sub_category"): sub_categories,
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 3, "name": "فنی", "sub_categories": [
            {"id": 31, "name": "ارسال دکل LBS"},
            {"id": 32, "name": "عدم ارسال"},
        ]},
        {"id": 7, "name": "مالی", "sub_categories": [
            {"id": 71, "name": "ویرایش اطلاعات"},
        ]},
    ]
    assert result["faq_categories"] == []
    # One sub-category fetch per top-level category, with the
    # category id as a query param, then one FAQ fetch — no tickets
    # fetch.
    assert len(fake.calls) == 4
    assert fake.calls[1][2]["params"] == {"category_id": 3}
    assert fake.calls[2][2]["params"] == {"category_id": 7}
    assert fake.calls[3][1].endswith("/api/ticket/faq/category")
    assert fake.calls[3][2]["params"] == {"section": "ticket"}


def test_ticket_categories_sub_category_failure_isolated(monkeypatch):
    """A category whose sub-categories fail (404 here) keeps an
    empty list and never breaks the other categories or the popup."""
    def sub_categories(fake, kwargs):
        cid = kwargs.get("params", {}).get("category_id")
        if cid == 7:
            return _ok_list([{"id": 71, "name": "ویرایش اطلاعات"}])
        return _not_found()

    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 3, "name": "فنی"},
            {"id": 7, "name": "مالی"},
        ]),
        ("GET", "/api/ticket/sub_category"): sub_categories,
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 3, "name": "فنی", "sub_categories": []},
        {"id": 7, "name": "مالی", "sub_categories": [
            {"id": 71, "name": "ویرایش اطلاعات"},
        ]},
    ]
    assert result["faq_categories"] == []


def test_ticket_categories_faq_categories_attached(monkeypatch):
    """FAQ categories come from GET /api/ticket/faq/category
    (bare list here) and ride along in the response; a subject
    that matches nowhere else resolves via the FAQ list."""
    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 7, "name": "مالی"},
            {"id": 3, "name": "فنی"},
        ]),
        ("GET", "/api/ticket/faq/category"): FakeResp(200, [
            {"id": 91, "name": "ارسال به بلک لیست"},
            {"id": 92, "name": "سایر"},
        ]),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 3, "name": "فنی", "sub_categories": []},
        {"id": 7, "name": "مالی", "sub_categories": []},
    ]
    assert result["faq_categories"] == [
        {"id": 91, "name": "ارسال به بلک لیست"},
        {"id": 92, "name": "سایر"},
    ]
    # Category once, one sub-category fetch per category, FAQ once
    # with section=ticket as a query param — no tickets fetch.
    assert len(fake.calls) == 4
    assert fake.calls[3][1].endswith("/api/ticket/faq/category")
    assert fake.calls[3][2]["params"] == {"section": "ticket"}


def test_ticket_categories_faq_endpoint_failure_isolated(monkeypatch):
    """A failing FAQ endpoint (404 here) leaves faq_categories
    empty and never breaks the category list or the popup."""
    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 7, "name": "مالی"},
        ]),
        ("GET", "/api/ticket/faq/category"): _not_found(),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 7, "name": "مالی", "sub_categories": []},
    ]
    assert result["faq_categories"] == []


def test_ticket_categories_faq_envelope_shape(monkeypatch):
    """FAQ categories wrapped in the envelope's data are unwrapped."""
    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 7, "name": "مالی"},
        ]),
        ("GET", "/api/ticket/faq/category"): FakeResp(200, {
            "data": [{"id": 91, "name": "ارسال به بلک لیست"}],
            "meta": {"status": True, "message": "انجام شد", "message_code": "200-1"},
        }),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    result = ippanel.list_ticket_categories(API_KEY)
    assert result["faq_categories"] == [
        {"id": 91, "name": "ارسال به بلک لیست"},
    ]


def test_ticket_categories_no_temporary_resolution_logs(monkeypatch, caplog):
    """The temporary subject-resolution + FAQ-names logs are gone
    (live mapping confirmed 2026-12-12: all seven subjects resolve,
    none unmatched) — the categories response keeps its shape, and
    neither log line appears anymore."""
    def sub_categories(fake, kwargs):
        cid = kwargs.get("params", {}).get("category_id")
        if cid == 3:
            return _ok_list([{"id": 31, "name": "ارسال دکل LBS"}])
        return _not_found()

    fake = FakeClient({
        ("GET", "/api/ticket/category"): _ok_list([
            {"id": 7, "name": "مالی"},
            {"id": 3, "name": "فنی"},
        ]),
        ("GET", "/api/ticket/sub_category"): sub_categories,
        ("GET", "/api/ticket/faq/category"): _ok_list([
            {"id": 91, "name": "ارسال به بلک لیست"},
        ]),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    with caplog.at_level(logging.INFO, logger="services.sms_ippanel"):
        result = ippanel.list_ticket_categories(API_KEY)
    assert result["categories"] == [
        {"id": 3, "name": "فنی",
         "sub_categories": [{"id": 31, "name": "ارسال دکل LBS"}]},
        {"id": 7, "name": "مالی", "sub_categories": []},
    ]
    assert result["faq_categories"] == [
        {"id": 91, "name": "ارسال به بلک لیست"},
    ]
    assert "ippanel ticket categories: subject resolution=" not in caplog.text
    assert "ippanel ticket categories: faq category names=" not in caplog.text


def test_validate_ticket_attachment(monkeypatch):
    # Allowed: jpg / jpeg / png / zip / pdf / rar, case-insensitive,
    # up to 10 MB. (The site's own form allows pdf/rar too — the Edge
    # docs only mention zip/jpg/png; the site wins.)
    for name in ("a.zip", "a.jpg", "a.jpeg", "a.PNG", "a.JpG", "a.pdf", "a.rar", "a.PDF", "a.RAR"):
        ippanel.validate_ticket_attachment(name, b"x" * 100)
    ippanel.validate_ticket_attachment("a.zip", b"x" * (10 * 1024 * 1024))
    for name in ("a.exe", "a.txt", "a", "a.zip.exe"):
        with pytest.raises(ValueError, match="not allowed"):
            ippanel.validate_ticket_attachment(name, b"x")
    with pytest.raises(ValueError, match="too large"):
        ippanel.validate_ticket_attachment("a.zip", b"x" * (10 * 1024 * 1024 + 1))


# --- router -----------------------------------------------------------------

def test_router_not_configured_400(client, auth_headers):
    resp = client.get("/api/ippanel/send/provinces", headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert resp.json()["detail"] == "IPPanel is not configured"
    resp = client.post("/api/ippanel/send",
                       json={"sending_type": "webservice", "from_number": SENDER,
                             "message": "hi", "params": {"recipients": [TO]}},
                       headers=auth_headers)
    assert resp.status_code == 400


def test_router_requires_panel_auth(client):
    resp = client.get("/api/ippanel/send/provinces")
    assert resp.status_code == 401


def test_router_provinces_and_genders_bare(client, auth_headers, monkeypatch):
    fake = FakeClient({
        ("GET", "/api/send/banks/provinces"): _ok_list([{"id": 89, "name": "تهران"}]),
        ("GET", "/api/send/banks/genders"): FakeResp(200, {
            "data": [{"id": 1, "name": "مرد"}]}),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.get("/api/ippanel/send/provinces", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == [{"id": 89, "name": "تهران"}]
    resp = client.get("/api/ippanel/send/genders", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == [{"id": 1, "name": "مرد"}]


def test_router_cancel_404(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/send/cancel"): _not_found()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.post("/api/ippanel/send/cancel",
                       json={"message_outbox_id": 999}, headers=auth_headers)
    assert resp.status_code == 404, resp.text


def test_router_provider_401_maps_to_401(client, auth_headers, monkeypatch):
    fake = FakeClient({("GET", "/api/send/banks/provinces"): _unauthorized()})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.get("/api/ippanel/send/provinces", headers=auth_headers)
    assert resp.status_code == 401, resp.text


def test_router_phonebook_export_not_captured_as_contact_id(
        client, auth_headers, monkeypatch):
    """GET /phonebooks/numbers/export must hit the export route, not
    /phonebooks/numbers/{contact_id} with contact_id="export"."""
    fake = FakeClient({
        ("GET", "/api/phonebooks/numbers/contact-list/export"): _ok(),
        ("GET", "/api/phonebooks/numbers/contact-list/9"): _ok({"id": 9}),
    })
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.get("/api/ippanel/phonebooks/numbers/export?phonebook_id=1",
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert fake.calls[0][1].endswith("/api/phonebooks/numbers/contact-list/export")
    resp = client.get("/api/ippanel/phonebooks/numbers/9", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == 9


def test_router_no_credit_route(client, auth_headers, monkeypatch):
    """GET /api/sms/balance stays the credit endpoint — no second one."""
    fake = FakeClient({("GET", "/api/payment/credit/mine"): _ok({"credit": 5.0})})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    assert client.get("/api/ippanel/credit", headers=auth_headers).status_code == 404
    assert client.get("/api/ippanel/balance", headers=auth_headers).status_code == 404


def test_router_ticket_categories(client, auth_headers, monkeypatch):
    fake = FakeClient({("GET", "/api/ticket/category"): _ok_list([
        {"id": 10, "title": "Plugins, Domains, API"},
        {"id": 5, "name": "Billing"},
    ])})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    resp = client.get("/api/ippanel/tickets/categories", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "categories": [{"id": 5, "name": "Billing", "sub_categories": []},
                       {"id": 10, "name": "Plugins, Domains, API",
                        "sub_categories": []}],
        "faq_categories": [],
    }


def test_router_create_ticket_rejects_bad_attachment(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/ticket"): _ok({"ticket_id": 11})})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    form = {"subject": "s", "category_id": "1", "description": "d"}
    # Disallowed type.
    resp = client.post("/api/ippanel/tickets", data=form,
                       files={"file": ("bad.exe", b"MZ", "application/octet-stream")},
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "not allowed" in resp.json()["detail"]
    # Over the 10 MB limit.
    resp = client.post("/api/ippanel/tickets", data=form,
                       files={"file": ("big.zip", b"x" * (10 * 1024 * 1024 + 1),
                                      "application/zip")},
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "too large" in resp.json()["detail"]
    # Allowed type + size reaches IPPanel.
    resp = client.post("/api/ippanel/tickets", data=form,
                       files={"file": ("ok.zip", b"PK", "application/zip")},
                       headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["ticket_id"] == 11


def test_router_reply_ticket_rejects_bad_attachment(client, auth_headers, monkeypatch):
    fake = FakeClient({("POST", "/api/ticket/interaction"): _ok({"interaction_id": 1})})
    monkeypatch.setattr(ippanel, "create_ippanel_client", lambda: fake)
    _set_ippanel(client, auth_headers)
    # pdf is allowed now (the site's own form accepts it); exe is not.
    resp = client.post("/api/ippanel/tickets/interaction",
                       data={"ticket_id": "11", "description": "r"},
                       files={"file": ("bad.exe", b"MZ", "application/octet-stream")},
                       headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "not allowed" in resp.json()["detail"]
