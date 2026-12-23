"""Magazine (مجله) tests: admin CRUD + permissions, public read
(published+due only), sanitized markdown, automatic reading time,
moderated comments with anti-spam, reactions/ratings/bookmarks/views,
cover upload validation, sitemap/robots."""
import io
from datetime import datetime, timedelta

from PIL import Image

FA_BODY = "## مقدمه\n\n" + " ".join(["واژه"] * 360) + "\n\n### بخش دوم\n\nمتن پایانی."
EN_BODY = "## Intro\n\n" + " ".join(["word"] * 440)


def _category(client, headers, name="آموزش", slug="tutorials"):
    response = client.post("/api/magazine/categories", headers=headers,
                           json={"name": name, "slug": slug})
    assert response.status_code == 201, response.text
    return response.json()


def _article(client, headers, **overrides):
    payload = {
        "title": "راهنمای شروع", "slug": "getting-started",
        "body": FA_BODY, "language": "fa", "status": "published",
    }
    payload.update(overrides)
    response = client.post("/api/magazine/articles", headers=headers,
                           json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _captcha(client):
    data = client.get("/api/public/magazine/captcha").json()
    return data["token"], str(data["a"] + data["b"])


def _comment(client, slug, body="دیدگاه آزمایشی", parent_id=None, **kw):
    token, answer = _captcha(client)
    payload = {
        "author_name": "خواننده", "author_email": "reader@example.com",
        "body": body, "parent_id": parent_id,
        "captcha_token": token, "captcha_answer": answer,
    }
    payload.update(kw)
    return client.post(f"/api/public/magazine/articles/{slug}/comments",
                       json=payload)


# --- reading time -----------------------------------------------------------

def test_reading_time_fa_en_and_minimum(client, auth_headers):
    fa = _article(client, auth_headers)
    # 360 body words + headings/closing words at 180 wpm -> 3 minutes
    # (ceil), never below the 360/180 = 2 floor.
    assert fa["word_count"] >= 360
    assert fa["reading_time_minutes"] == 3
    en = _article(client, auth_headers, title="Guide", slug="guide-en",
                  body=EN_BODY, language="en")
    assert en["reading_time_minutes"] == 3  # 441 words / 220 -> ceil 3
    tiny = _article(client, auth_headers, title="کوتاه", slug="tiny",
                    body="یک جمله کوتاه.")
    assert tiny["reading_time_minutes"] == 1


def test_reading_time_recomputed_on_edit(client, auth_headers):
    article = _article(client, auth_headers, body="کوتاه")
    assert article["reading_time_minutes"] == 1
    response = client.put(
        f"/api/magazine/articles/{article['id']}", headers=auth_headers,
        json={"title": article["title"], "slug": article["slug"],
              "body": FA_BODY, "language": "fa", "status": "published"})
    assert response.status_code == 200, response.text
    assert response.json()["reading_time_minutes"] == 3


# --- admin CRUD / permissions ------------------------------------------------

def test_admin_crud_categories_tags_featured_seo(client, auth_headers):
    category = _category(client, auth_headers)
    article = _article(
        client, auth_headers, category_id=category["id"],
        is_featured=True, seo_title="عنوان سئو",
        seo_description="توضیح سئو", new_tags=["WHMCS", "امنیت"])
    assert article["category"]["slug"] == "tutorials"
    assert {t["name"] for t in article["tags"]} == {"WHMCS", "امنیت"}
    assert article["is_featured"] is True
    assert article["seo_title"] == "عنوان سئو"
    assert article["author_name"]

    listed = client.get("/api/magazine/articles",
                        headers=auth_headers).json()
    assert listed["total"] == 1
    stats = client.get("/api/magazine/stats", headers=auth_headers).json()
    assert stats["articles"]["published"] == 1
    assert stats["categories"] == 1 and stats["tags"] == 2

    tag_id = article["tags"][0]["id"]
    assert client.delete(f"/api/magazine/tags/{tag_id}",
                         headers=auth_headers).status_code == 200
    assert client.delete(f"/api/magazine/categories/{category['id']}",
                         headers=auth_headers).status_code == 200
    after = client.get(f"/api/magazine/articles/{article['id']}",
                       headers=auth_headers).json()
    assert after["category"] is None  # uncategorized, not deleted

    assert client.delete(f"/api/magazine/articles/{article['id']}",
                         headers=auth_headers).status_code == 200
    assert client.get("/api/public/magazine/articles").json()["total"] == 0


def test_magazine_permissions_default_none(client, auth_headers):
    # A manager (no magazine:* by default) is refused everywhere.
    client.post("/api/users", headers=auth_headers, json={
        "email": "mgr@example.com", "password": "managerpass123",
        "role": "manager"})
    token = client.post("/api/auth/login", json={
        "email": "mgr@example.com", "password": "managerpass123"}
    ).json()["access_token"]
    mgr = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/magazine/articles", headers=mgr).status_code == 403
    assert client.post("/api/magazine/articles", headers=mgr, json={
        "title": "x", "body": "y"}).status_code == 403
    assert client.get("/api/magazine/articles").status_code == 401


def test_write_without_publish_cannot_publish(client, auth_headers):
    # Custom role with read+write only: drafts yes, publish no.
    role = client.post("/api/roles", headers=auth_headers, json={
        "name": "نویسنده", "slug": "writer",
        "permissions": ["magazine:read", "magazine:write",
                        "dashboard:read"]}).json()
    user = client.post("/api/users", headers=auth_headers, json={
        "email": "writer@example.com", "password": "writerpass123",
        "role": "support"}).json()
    client.put(f"/api/users/{user['id']}", headers=auth_headers,
               json={"role_id": role["id"]})
    token = client.post("/api/auth/login", json={
        "email": "writer@example.com", "password": "writerpass123"}
    ).json()["access_token"]
    writer = {"Authorization": f"Bearer {token}"}
    draft = client.post("/api/magazine/articles", headers=writer, json={
        "title": "پیش‌نویس", "slug": "writer-draft", "body": "متن",
        "status": "draft"})
    assert draft.status_code == 201, draft.text
    assert client.post("/api/magazine/articles", headers=writer, json={
        "title": "منتشر", "slug": "writer-pub", "body": "متن",
        "status": "published"}).status_code == 403
    assert client.post(
        f"/api/magazine/articles/{draft.json()['id']}/publish",
        headers=writer, json={}).status_code == 403


# --- public visibility --------------------------------------------------------

def test_public_only_published_and_due(client, auth_headers):
    _article(client, auth_headers)
    _article(client, auth_headers, title="پیش‌نویس", slug="draft-one",
             status="draft")
    future = (datetime.utcnow() + timedelta(days=2)).isoformat()
    _article(client, auth_headers, title="زمان‌بندی", slug="scheduled-one",
             status="scheduled", published_at=future)
    listed = client.get("/api/public/magazine/articles").json()
    assert [a["slug"] for a in listed["items"]] == ["getting-started"]
    assert client.get(
        "/api/public/magazine/articles/draft-one").status_code == 404
    assert client.get(
        "/api/public/magazine/articles/scheduled-one").status_code == 404
    # Featured filter + search + pagination shape.
    _article(client, auth_headers, title="ویژه", slug="featured-one",
             is_featured=True)
    featured = client.get(
        "/api/public/magazine/articles?featured=true").json()
    assert [a["slug"] for a in featured["items"]] == ["featured-one"]
    found = client.get(
        "/api/public/magazine/articles?search=ویژه").json()
    assert found["total"] == 1 and found["page"] == 1


def test_public_category_tag_filters_and_related(client, auth_headers):
    category = _category(client, auth_headers)
    _article(client, auth_headers, category_id=category["id"],
             new_tags=["امنیت"])
    _article(client, auth_headers, title="دوم", slug="second",
             category_id=category["id"], new_tags=["امنیت"])
    _article(client, auth_headers, title="سوم", slug="third")
    by_cat = client.get(
        "/api/public/magazine/articles?category=tutorials").json()
    assert by_cat["total"] == 2
    tags = client.get("/api/public/magazine/tags").json()
    assert tags and tags[0]["article_count"] == 2
    by_tag = client.get(
        f"/api/public/magazine/articles?tag={tags[0]['slug']}").json()
    assert by_tag["total"] == 2
    related = client.get(
        "/api/public/magazine/articles/getting-started/related").json()
    assert related[0]["slug"] == "second"  # same category + tag wins


# --- sanitization -------------------------------------------------------------

def test_markdown_sanitized_and_toc(client, auth_headers):
    body = ("# عنوان اصلی\n\n<script>alert(1)</script>\n\n"
            "متن **پررنگ** و [پیوند](javascript:alert(1)) و "
            "[سالم](https://example.com)\n\n"
            "![توضیح تصویر](https://example.com/a.png)\n\n"
            "## بخش یک\n\n- مورد اول\n- مورد دوم\n")
    article = _article(client, auth_headers, body=body)
    public = client.get(
        "/api/public/magazine/articles/getting-started").json()
    html = public["body_html"]
    assert "<script>" not in html
    assert "javascript:" not in html
    assert "<strong>پررنگ</strong>" in html
    assert 'href="https://example.com"' in html
    assert 'alt="توضیح تصویر"' in html
    # Single # demoted to h2; TOC carries headings with ids.
    assert "<h1" not in html
    assert [entry["text"] for entry in public["toc"]] == [
        "عنوان اصلی", "بخش یک"]
    assert article["body"] == body  # admin keeps the source


def test_image_alt_required_and_cover_rules(client, auth_headers):
    bad = client.post("/api/magazine/articles", headers=auth_headers, json={
        "title": "بد", "slug": "bad-img", "status": "draft",
        "body": "![](https://example.com/a.png)"})
    assert bad.status_code == 400
    no_alt = client.post("/api/magazine/articles", headers=auth_headers,
                         json={
                             "title": "بد", "slug": "bad-cover",
                             "status": "draft", "body": "متن",
                             "cover_url": "https://example.com/c.png"})
    assert no_alt.status_code == 400
    js_cover = client.post("/api/magazine/articles", headers=auth_headers,
                           json={
                               "title": "بد", "slug": "bad-cover-2",
                               "status": "draft", "body": "متن",
                               "cover_url": "javascript:alert(1)",
                               "cover_alt": "x"})
    assert js_cover.status_code == 400


def test_cover_upload_validated(client, auth_headers):
    buffer = io.BytesIO()
    Image.new("RGB", (2000, 1000), (193, 22, 94)).save(buffer, "PNG")
    response = client.post(
        "/api/magazine/cover", headers=auth_headers,
        files={"file": ("cover.png", buffer.getvalue(), "image/png")})
    assert response.status_code == 200, response.text
    url = response.json()["url"]
    assert url.startswith("/api/public/magazine/cover/")
    fetched = client.get(url)
    assert fetched.status_code == 200
    assert fetched.headers["content-type"].startswith("image/png")
    # A text file renamed .png is refused by magic bytes + decode.
    fake = client.post(
        "/api/magazine/cover", headers=auth_headers,
        files={"file": ("cover.png", b"not an image", "image/png")})
    assert fake.status_code == 400
    assert client.get(
        "/api/public/magazine/cover/..%2Fsecret.png").status_code in (404, 400)


# --- comments -----------------------------------------------------------------

def test_comment_moderation_flow_and_reply(client, auth_headers):
    _article(client, auth_headers)
    created = _comment(client, "getting-started",
                       body="<b>سلام</b> دیدگاه من")
    assert created.status_code == 201, created.text
    # Pending: invisible publicly, visible in the moderation queue.
    public = client.get(
        "/api/public/magazine/articles/getting-started/comments").json()
    assert public["total"] == 0
    queue = client.get("/api/magazine/comments?status=pending",
                       headers=auth_headers).json()
    assert queue["total"] == 1
    comment = queue["items"][0]
    assert "<b>" not in comment["body"]  # HTML stripped
    assert comment["author_email"] == "reader@example.com"

    approved = client.post(
        f"/api/magazine/comments/{comment['id']}/moderate",
        headers=auth_headers, json={"status": "approved"})
    assert approved.status_code == 200
    public = client.get(
        "/api/public/magazine/articles/getting-started/comments").json()
    assert public["total"] == 1
    assert "author_email" not in public["items"][0]

    # Reply nests one level under the approved root.
    reply = _comment(client, "getting-started", body="پاسخ",
                     parent_id=comment["id"])
    assert reply.status_code == 201
    queue = client.get("/api/magazine/comments?status=pending",
                       headers=auth_headers).json()
    reply_row = queue["items"][0]
    client.post(f"/api/magazine/comments/{reply_row['id']}/moderate",
                headers=auth_headers, json={"status": "approved"})
    public = client.get(
        "/api/public/magazine/articles/getting-started/comments").json()
    assert public["items"][0]["replies"][0]["body"] == "پاسخ"

    # Reject hides again; article comment_count follows approved only.
    client.post(f"/api/magazine/comments/{comment['id']}/moderate",
                headers=auth_headers, json={"status": "rejected"})
    article = client.get(
        "/api/public/magazine/articles/getting-started").json()
    assert article["comment_count"] == 1  # only the reply remains


def test_comment_antispam_captcha_honeypot_links(client, auth_headers):
    _article(client, auth_headers)
    token, _answer = _captcha(client)
    wrong = client.post(
        "/api/public/magazine/articles/getting-started/comments", json={
            "author_name": "x", "author_email": "x@example.com",
            "body": "متن", "captcha_token": token, "captcha_answer": "99"})
    assert wrong.status_code == 400
    # Persian-digit captcha answer is accepted.
    data = client.get("/api/public/magazine/captcha").json()
    fa_answer = str(data["a"] + data["b"]).translate(
        str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))
    ok = client.post(
        "/api/public/magazine/articles/getting-started/comments", json={
            "author_name": "x", "author_email": "x@example.com",
            "body": "متن", "captcha_token": data["token"],
            "captcha_answer": fa_answer})
    assert ok.status_code == 201, ok.text
    # Honeypot + link flood land in spam, answer stays generic.
    assert _comment(client, "getting-started",
                    website="https://spam.example").status_code == 201
    assert _comment(
        client, "getting-started",
        body="https://a.example https://b.example https://c.example"
    ).status_code == 201
    spam = client.get("/api/magazine/comments?status=spam",
                      headers=auth_headers).json()
    assert spam["total"] == 2


# --- engagement -----------------------------------------------------------------

def test_reactions_rating_bookmark_view_toggle(client, auth_headers):
    _article(client, auth_headers)
    visitor = {"visitor_id": "visitor-aaaa-1111"}
    like = client.post(
        "/api/public/magazine/articles/getting-started/react",
        json={**visitor, "value": 1}).json()
    assert like["like_count"] == 1 and like["my_reaction"] == 1
    # Same visitor switching to dislike moves the count, never doubles.
    dislike = client.post(
        "/api/public/magazine/articles/getting-started/react",
        json={**visitor, "value": -1}).json()
    assert dislike["like_count"] == 0 and dislike["dislike_count"] == 1
    cleared = client.post(
        "/api/public/magazine/articles/getting-started/react",
        json={**visitor, "value": 0}).json()
    assert cleared["dislike_count"] == 0

    rated = client.post(
        "/api/public/magazine/articles/getting-started/rate",
        json={**visitor, "stars": 4}).json()
    assert rated["rating_average"] == 4 and rated["rating_count"] == 1
    rerated = client.post(
        "/api/public/magazine/articles/getting-started/rate",
        json={**visitor, "stars": 2}).json()
    assert rerated["rating_average"] == 2 and rerated["rating_count"] == 1
    assert client.post(
        "/api/public/magazine/articles/getting-started/rate",
        json={**visitor, "stars": 9}).status_code == 422

    marked = client.post(
        "/api/public/magazine/articles/getting-started/bookmark",
        json={**visitor, "bookmarked": True}).json()
    assert marked["bookmark_count"] == 1
    detail = client.get(
        "/api/public/magazine/articles/getting-started"
        "?visitor_id=visitor-aaaa-1111").json()
    assert detail["bookmarked"] is True and detail["my_rating"] == 2

    first = client.post(
        "/api/public/magazine/articles/getting-started/view",
        json=visitor).json()
    second = client.post(
        "/api/public/magazine/articles/getting-started/view",
        json=visitor).json()
    assert first["view_count"] == 1 and first["counted"] is True
    assert second["view_count"] == 1 and second["counted"] is False


def test_comment_reactions(client, auth_headers):
    _article(client, auth_headers)
    _comment(client, "getting-started")
    queue = client.get("/api/magazine/comments?status=pending",
                       headers=auth_headers).json()
    comment_id = queue["items"][0]["id"]
    # Unapproved comments cannot collect reactions.
    assert client.post(
        f"/api/public/magazine/comments/{comment_id}/react",
        json={"visitor_id": "visitor-bbbb-2222", "value": 1}
    ).status_code == 404
    client.post(f"/api/magazine/comments/{comment_id}/moderate",
                headers=auth_headers, json={"status": "approved"})
    reacted = client.post(
        f"/api/public/magazine/comments/{comment_id}/react",
        json={"visitor_id": "visitor-bbbb-2222", "value": 1}).json()
    assert reacted["like_count"] == 1


# --- SEO files --------------------------------------------------------------------

def test_sitemap_and_robots(client, auth_headers):
    _category(client, auth_headers)
    article = _article(client, auth_headers)
    _article(client, auth_headers, title="پیش‌نویس", slug="hidden-draft",
             status="draft")
    created = client.post("/api/products", headers=auth_headers, json={
        "name": "محصول", "slug": "seo-product", "status": "active",
        "billing_cycles": ["monthly"]})
    assert created.status_code in (200, 201), created.text
    sitemap = client.get("/sitemap.xml")
    assert sitemap.status_code == 200
    assert "application/xml" in sitemap.headers["content-type"]
    body = sitemap.text
    assert "/magazine/article?slug=getting-started" in body
    assert "hidden-draft" not in body
    assert "/?product=seo-product" in body
    assert "<loc>" in body and "/magazine</loc>" in body
    robots = client.get("/robots.txt")
    assert robots.status_code == 200
    assert "Disallow: /admin" in robots.text
    assert "Disallow: /ADMIN" in robots.text
    assert "Disallow: /Admin" in robots.text
    assert "Disallow: /api/" in robots.text
    assert "Sitemap:" in robots.text and "/sitemap.xml" in robots.text
    assert article["slug"] in body
    # Admin in any form stays out of the sitemap too: no admin,
    # legacy-panel or auth URL is ever listed, only public pages.
    for forbidden in ("/admin", "/ADMIN", "/Admin", "/dashboard",
                      "/settings", "/auth", "/reset-password",
                      "/api/"):
        assert forbidden not in body, forbidden
