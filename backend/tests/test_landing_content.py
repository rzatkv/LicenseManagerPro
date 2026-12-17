"""Landing section editors: draft/publish/reset, permissions,
sanitization of text/links/enums, public endpoint shape."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/..")
from services.landing_content import clean_content  # noqa: E402

FAQ = {
    "title": "سوالات <script>alert(1)</script>متداول",
    "items": [{
        "question": "سوال؟", "answer": "پاسخ <b>روشن</b>",
        "category": "nope", "enabled": True, "evil": "x",
    }],
}
HEADER = {
    "consult_title": "مشاوره", "consult_href": "javascript:alert(1)",
    "nav_items": [{"label": "خانه", "href": "#home", "enabled": True}],
}


def test_public_null_until_published(client, auth_headers):
    public = client.get("/api/public/magazine/landing/fa")
    assert public.status_code == 200
    assert set(public.json()["sections"]) == {
        "header", "slider", "trust", "solutions", "stage", "quality",
        "testimonials", "faq", "footer"}
    assert all(v is None for v in public.json()["sections"].values())

    saved = client.put("/api/magazine/landing/faq/fa",
                       headers=auth_headers, json=FAQ)
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_draft"] is True
    assert client.get("/api/public/magazine/landing/fa") \
        .json()["sections"]["faq"] is None

    published = client.post("/api/magazine/landing/faq/fa/publish",
                            headers=auth_headers)
    assert published.status_code == 200, published.text
    faq = client.get("/api/public/magazine/landing/fa") \
        .json()["sections"]["faq"]
    assert faq["title"] == "سوالات alert(1) متداول"
    assert faq["items"][0]["answer"] == "پاسخ روشن"
    assert faq["items"][0]["category"] == "license"
    assert "evil" not in faq["items"][0]
    assert "updated_by" not in faq
    assert client.get("/api/public/magazine/landing/en") \
        .json()["sections"]["faq"] is None


def test_dangerous_links_and_reset(client, auth_headers):
    client.post("/api/magazine/landing/header/fa/publish",
                headers=auth_headers, json=HEADER)
    header = client.get("/api/public/magazine/landing/fa") \
        .json()["sections"]["header"]
    assert header["consult_href"] == "#"
    assert header["nav_items"][0]["href"] == "#home"
    client.post("/api/magazine/landing/header/fa/reset",
                headers=auth_headers)
    assert client.get("/api/public/magazine/landing/fa") \
        .json()["sections"]["header"] is None


def test_bad_section_lang_and_permissions(client, auth_headers):
    assert client.get("/api/magazine/landing/nope/fa",
                      headers=auth_headers).status_code == 404
    assert client.get("/api/public/magazine/landing/de").status_code == 404
    assert client.get("/api/magazine/landing/faq/fa").status_code == 401
    assert client.post("/api/magazine/landing/slider/fa/publish",
                       headers=auth_headers).status_code == 400


def test_clean_content_caps_and_enums():
    content = clean_content("slider", {
        "autoplay_seconds": 999,
        "slides": [{"title": "x" * 500, "scene": "evil",
                    "cta_href": "//evil.example"}] * 20,
    }, "admin@example.com")
    assert content["autoplay_seconds"] == 60
    assert len(content["slides"]) == 8
    assert len(content["slides"][0]["title"]) == 220
    assert content["slides"][0]["scene"] == "modules"
    assert content["slides"][0]["cta_href"] == "#"
