"""Legal pages editor tests: draft/publish/reset flow, permission
split (magazine:read/write/publish, default none), audit rows, the
public endpoint serving only the published page, and the server-side
HTML sanitizer allowlist (XSS payloads never survive a save)."""
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/..")
from services.legal import sanitize_html  # noqa: E402

PAGE = {
    "title": "حریم خصوصی",
    "lead": "مقدمه",
    "meta": "توضیح",
    "highlights": [["عنوان", "متن"]],
    "html": "<h2>بخش یک</h2><p>متن <strong>مهم</strong></p>",
}


def _user_with_role(client, headers, email, permissions):
    role = client.post("/api/roles", headers=headers, json={
        "name": email.split("@")[0], "slug": email.split("@")[0],
        "permissions": permissions}).json()
    user = client.post("/api/users", headers=headers, json={
        "email": email, "password": "userpass123",
        "role": "support"}).json()
    client.put(f"/api/users/{user['id']}", headers=headers,
               json={"role_id": role["id"]})
    token = client.post("/api/auth/login", json={
        "email": email, "password": "userpass123"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_public_null_until_published_then_serves_page(client, auth_headers):
    public = client.get("/api/public/magazine/legal/privacy/fa")
    assert public.status_code == 200
    assert public.json()["page"] is None  # built-in seed serves

    saved = client.put("/api/magazine/legal/privacy/fa",
                       headers=auth_headers, json=PAGE)
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_draft"] is True
    assert saved.json()["published"] is None
    # A draft is never public.
    assert client.get(
        "/api/public/magazine/legal/privacy/fa").json()["page"] is None

    published = client.post("/api/magazine/legal/privacy/fa/publish",
                            headers=auth_headers)
    assert published.status_code == 200, published.text
    assert published.json()["has_draft"] is False
    page = client.get("/api/public/magazine/legal/privacy/fa").json()["page"]
    assert page["title"] == "حریم خصوصی"
    assert "<strong>مهم</strong>" in page["html"]
    assert "updated_by" not in page  # admin identity stays private
    # The other language/kind are untouched.
    assert client.get(
        "/api/public/magazine/legal/privacy/en").json()["page"] is None
    assert client.get(
        "/api/public/magazine/legal/terms/fa").json()["page"] is None


def test_save_and_publish_in_one_call_and_reset(client, auth_headers):
    response = client.post("/api/magazine/legal/terms/en/publish",
                           headers=auth_headers,
                           json={**PAGE, "title": "Terms"})
    assert response.status_code == 200, response.text
    assert client.get(
        "/api/public/magazine/legal/terms/en").json()["page"]["title"] \
        == "Terms"
    reset = client.post("/api/magazine/legal/terms/en/reset",
                        headers=auth_headers)
    assert reset.status_code == 200
    assert client.get(
        "/api/public/magazine/legal/terms/en").json()["page"] is None


def test_publish_without_draft_is_400_and_bad_kind_lang_404(
        client, auth_headers):
    assert client.post("/api/magazine/legal/privacy/fa/publish",
                       headers=auth_headers).status_code == 400
    assert client.get("/api/magazine/legal/nope/fa",
                      headers=auth_headers).status_code == 404
    assert client.get("/api/public/magazine/legal/privacy/de"
                      ).status_code == 404
    assert client.put("/api/magazine/legal/privacy/fa",
                      headers=auth_headers,
                      json={**PAGE, "title": "  "}).status_code in (400, 422)


def test_discard_draft_keeps_published(client, auth_headers):
    client.post("/api/magazine/legal/privacy/fa/publish",
                headers=auth_headers, json=PAGE)
    client.put("/api/magazine/legal/privacy/fa", headers=auth_headers,
               json={**PAGE, "title": "پیش‌نویس تازه"})
    discarded = client.post(
        "/api/magazine/legal/privacy/fa/discard-draft",
        headers=auth_headers)
    assert discarded.json()["has_draft"] is False
    assert discarded.json()["published"]["title"] == "حریم خصوصی"


def test_permissions_default_none_and_write_cannot_publish(
        client, auth_headers):
    client.post("/api/users", headers=auth_headers, json={
        "email": "mgr2@example.com", "password": "managerpass123",
        "role": "manager"})
    token = client.post("/api/auth/login", json={
        "email": "mgr2@example.com",
        "password": "managerpass123"}).json()["access_token"]
    mgr = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/magazine/legal/privacy/fa",
                      headers=mgr).status_code == 403
    assert client.put("/api/magazine/legal/privacy/fa", headers=mgr,
                      json=PAGE).status_code == 403
    assert client.get("/api/magazine/legal/privacy/fa").status_code == 401

    writer = _user_with_role(client, auth_headers, "legalwriter@example.com",
                             ["magazine:read", "magazine:write",
                              "dashboard:read"])
    assert client.put("/api/magazine/legal/privacy/fa", headers=writer,
                      json=PAGE).status_code == 200
    assert client.post("/api/magazine/legal/privacy/fa/publish",
                       headers=writer).status_code == 403
    assert client.post("/api/magazine/legal/privacy/fa/reset",
                       headers=writer).status_code == 403

    publisher_only = _user_with_role(
        client, auth_headers, "legalpub@example.com",
        ["magazine:read", "magazine:publish", "dashboard:read"])
    # Save+publish needs write too; publishing the writer's draft works.
    assert client.post("/api/magazine/legal/privacy/fa/publish",
                       headers=publisher_only, json=PAGE).status_code == 403
    assert client.post("/api/magazine/legal/privacy/fa/publish",
                       headers=publisher_only).status_code == 200


def test_mutations_are_audit_logged(client, auth_headers):
    client.put("/api/magazine/legal/privacy/fa", headers=auth_headers,
               json=PAGE)
    client.post("/api/magazine/legal/privacy/fa/publish",
                headers=auth_headers)
    client.post("/api/magazine/legal/privacy/fa/reset",
                headers=auth_headers)
    logs = client.get("/api/audit-logs?entity=legal_page",
                      headers=auth_headers)
    assert logs.status_code == 200, logs.text
    body = logs.json()
    rows = body["items"] if isinstance(body, dict) else body
    actions = {row["action"] for row in rows}
    assert {"magazine.legal_draft_save", "magazine.legal_publish",
            "magazine.legal_reset"} <= actions


def test_sanitizer_strips_xss_but_keeps_editor_formatting():
    dirty = (
        '<h2 onclick="alert(1)" style="color:#c00;position:fixed">عنوان</h2>'
        '<script>alert(1)</script>'
        '<p><a href="javascript:alert(1)">بد</a>'
        '<a href="https://example.com" target="_blank">خوب</a>'
        '<a href="//evil.example">پروتکل‌نسبی</a></p>'
        '<img src="x" onerror="alert(1)">'
        '<img src="https://example.com/a.png" alt="عکس">'
        '<iframe src="https://evil.example"></iframe>'
        '<p style="text-align:center;font-size:18px;background:url(javascript:x)">متن</p>'
        '<table><tr><td colspan="2">سلول</td></tr></table>'
        '<svg onload="alert(1)"><circle/></svg>'
        '<form action="https://evil.example"><input name="x"></form>'
        '<!-- comment --><p title="&quot; onmouseover=&quot;alert(1)">پایان</p>'
    )
    clean = sanitize_html(dirty)
    for forbidden in ("script", "onclick", "onerror", "onload",
                      "javascript:", "iframe", "svg", "form", "input",
                      "position", "url(", "//evil.example", "onmouseover",
                      "comment"):
        assert forbidden not in clean, (forbidden, clean)
    assert '<h2 style="color: #c00">عنوان</h2>' in clean
    assert 'href="https://example.com"' in clean
    assert 'rel="noopener noreferrer"' in clean
    assert 'src="https://example.com/a.png"' in clean
    assert "text-align: center" in clean and "font-size: 18px" in clean
    assert '<td colspan="2">سلول</td>' in clean


def test_sanitizer_fixes_nesting_and_keeps_rtl_dir():
    clean = sanitize_html('<div dir="rtl"><p>یک<strong>دو</div>سه')
    assert clean == '<div dir="rtl"><p>یک<strong>دو</strong></p></div>سه'


def test_plain_fields_are_stripped_of_markup(client, auth_headers):
    payload = {**PAGE, "title": "<b>عنوان</b><script>x</script>",
               "highlights": [["<i>الف</i>", "ب"]]}
    saved = client.put("/api/magazine/legal/terms/fa",
                       headers=auth_headers, json=payload)
    assert saved.status_code == 200, saved.text
    draft = saved.json()["draft"]
    assert draft["title"] == "عنوانx" or draft["title"] == "عنوان x"
    assert "<" not in draft["title"]
    assert draft["highlights"] == [["الف", "ب"]]
