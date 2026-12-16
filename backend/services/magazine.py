"""Magazine (مجله) service: slug, markdown-lite rendering, reading
time, serialization, engagement counts, comment anti-spam helpers and
cover uploads.

Security posture:
- Article bodies are markdown-lite SOURCE. Rendering escapes all HTML
  first, then generates only allow-listed tags (p/h2-h4/ul/ol/li/
  blockquote/pre/code/strong/em/a/img/hr/br) with validated href/src
  schemes — raw HTML, scripts and event handlers can never survive.
- Comments are plain text: tags stripped on save, rendered as text.
- Guest engagement keys on a salted SHA-256 of the browser visitor id;
  the raw id and the client IP are never stored (comments keep a
  salted IP hash for moderation only).
- The math captcha is stateless: an HMAC-signed, expiring token.
"""
import base64
import hashlib
import hmac
import html
import io
import os
import random
import re
import time
from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

import config
from database import utcnow
from models import (
    MagazineArticle,
    MagazineBookmark,
    MagazineCategory,
    MagazineComment,
    MagazineRating,
    MagazineReaction,
    MagazineTag,
)

STATUSES = ("draft", "published", "scheduled")
LANGUAGES = ("fa", "en")
COMMENT_STATUSES = ("pending", "approved", "rejected", "spam")
# Automatic reading time (Reza, 2026-12-16): Persian reads slower per
# word than English; minimum one minute, always computed server-side.
WORDS_PER_MINUTE = {"fa": 180, "en": 220}
COVER_URL_PREFIX = "/api/public/magazine/cover/"
COVER_MAX_BYTES = 5 * 1024 * 1024
COVER_MAX_DIMENSION = 1600
COVER_DIR = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                 "uploads", "magazine")
)
_COVER_NAME_RE = re.compile(r"^([A-Za-z0-9_-]+)\.(png|jpe?g|webp)$")
_COVER_FORMATS = {
    "png": ("PNG", "png", "image/png"),
    "jpeg": ("JPEG", "jpg", "image/jpeg"),
    "webp": ("WEBP", "webp", "image/webp"),
}

_FA_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def normalize_digits(value) -> str:
    """Persian/Arabic digits -> ASCII (captcha answers, slugs)."""
    return str(value or "").translate(_FA_DIGITS)


# ---------------------------------------------------------------------------
# Slug + reading time
# ---------------------------------------------------------------------------

def slugify(value: str, fallback: str = "article") -> str:
    """Clean URL slug: unicode letters/digits kept (Persian slugs stay
    readable), everything else collapses to single hyphens."""
    text = normalize_digits(value).strip().lower()
    text = re.sub(r"[^\w]+", "-", text, flags=re.UNICODE)
    text = re.sub(r"-{2,}", "-", text).strip("-_")
    return text[:300] or fallback


def unique_slug(db: Session, model, base: str, exclude_id=None) -> str:
    slug = base
    counter = 2
    while True:
        query = db.query(model).filter(model.slug == slug)
        if exclude_id is not None:
            query = query.filter(model.id != exclude_id)
        if query.first() is None:
            return slug
        slug = f"{base}-{counter}"
        counter += 1


def plain_text(markdown: str) -> str:
    """Markdown-lite source -> plain text (word count, excerpts)."""
    text = re.sub(r"```.*?```", " ", markdown or "", flags=re.DOTALL)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[#>*`_~|-]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def word_count(markdown: str) -> int:
    return len([t for t in plain_text(markdown).split(" ")
                if any(ch.isalnum() for ch in t)])


def reading_time_minutes(markdown: str, language: str = "fa") -> int:
    """Automatic reading time from word count: fa ~180 wpm,
    en ~220 wpm, rounded up, minimum 1 minute."""
    words = word_count(markdown)
    wpm = WORDS_PER_MINUTE.get(language, WORDS_PER_MINUTE["fa"])
    return max(1, -(-words // wpm))


# ---------------------------------------------------------------------------
# Markdown-lite -> sanitized HTML
# ---------------------------------------------------------------------------

_SAFE_URL_RE = re.compile(
    r"^(https?://[^\s\"'<>]+|mailto:[^\s\"'<>]+|/[^\s\"'<>]*|#[^\s\"'<>]*)$",
    re.IGNORECASE,
)
_SAFE_IMG_RE = re.compile(
    r"^(https://[^\s\"'<>]+|/api/public/magazine/cover/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp))$",
    re.IGNORECASE,
)


def _inline(escaped: str) -> str:
    """Inline formatting on ALREADY-escaped text. Only allow-listed
    tags are generated; link/image URLs are scheme-validated."""
    # Images first (alt text required — SEO/accessibility rule).
    def _img(match):
        alt, url = match.group(1).strip(), match.group(2).strip()
        if not alt or not _SAFE_IMG_RE.match(url):
            return match.group(0)
        return (f'<img src="{url}" alt="{alt}" loading="lazy" '
                f'decoding="async" />')

    escaped = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", _img, escaped)

    def _link(match):
        label, url = match.group(1), match.group(2).strip()
        if not _SAFE_URL_RE.match(url):
            return label
        external = url.lower().startswith(("http://", "https://"))
        rel = ' rel="noopener noreferrer" target="_blank"' if external else ""
        return f'<a href="{url}"{rel}>{label}</a>'

    escaped = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", _link, escaped)
    escaped = re.sub(r"`([^`]+)`", r"<code>\1</code>", escaped)
    escaped = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<em>\1</em>", escaped)
    return escaped


def render_markdown(markdown: str) -> tuple[str, list[dict]]:
    """Render markdown-lite to (sanitized HTML, TOC entries).

    Headings ##/###/#### become h2/h3/h4 with unique ids; the TOC
    lists them in order for the article page. A single # is demoted
    to h2 — the page h1 is the article title, exactly once (SEO)."""
    lines = (markdown or "").replace("\r\n", "\n").split("\n")
    out: list[str] = []
    toc: list[dict] = []
    used_ids: set[str] = set()
    paragraph: list[str] = []
    list_tag: str | None = None
    in_code = False
    code_lines: list[str] = []

    def flush_paragraph():
        if paragraph:
            out.append(f"<p>{_inline(html.escape(' '.join(paragraph)))}</p>")
            paragraph.clear()

    def flush_list():
        nonlocal list_tag
        if list_tag:
            out.append(f"</{list_tag}>")
            list_tag = None

    for raw in lines:
        line = raw.rstrip()
        if line.strip().startswith("```"):
            if in_code:
                out.append("<pre><code>"
                           + html.escape("\n".join(code_lines))
                           + "</code></pre>")
                code_lines = []
                in_code = False
            else:
                flush_paragraph()
                flush_list()
                in_code = True
            continue
        if in_code:
            code_lines.append(line)
            continue
        stripped = line.strip()
        if not stripped:
            flush_paragraph()
            flush_list()
            continue
        heading = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if heading:
            flush_paragraph()
            flush_list()
            level = min(4, max(2, len(heading.group(1))))
            text = heading.group(2).strip()
            base_id = slugify(plain_text(text), "section")
            heading_id = base_id
            counter = 2
            while heading_id in used_ids:
                heading_id = f"{base_id}-{counter}"
                counter += 1
            used_ids.add(heading_id)
            toc.append({"id": heading_id, "text": plain_text(text),
                        "level": level})
            out.append(
                f'<h{level} id="{heading_id}">'
                f"{_inline(html.escape(text))}</h{level}>")
            continue
        if re.match(r"^(-{3,}|\*{3,})$", stripped):
            flush_paragraph()
            flush_list()
            out.append("<hr />")
            continue
        if stripped.startswith("> "):
            flush_paragraph()
            flush_list()
            out.append(
                f"<blockquote><p>{_inline(html.escape(stripped[2:]))}"
                "</p></blockquote>")
            continue
        bullet = re.match(r"^[-*]\s+(.+)$", stripped)
        numbered = re.match(r"^\d+[.)]\s+(.+)$", stripped)
        if bullet or numbered:
            flush_paragraph()
            wanted = "ul" if bullet else "ol"
            if list_tag != wanted:
                flush_list()
                out.append(f"<{wanted}>")
                list_tag = wanted
            item = (bullet or numbered).group(1)
            out.append(f"<li>{_inline(html.escape(item))}</li>")
            continue
        flush_list()
        paragraph.append(stripped)

    if in_code and code_lines:
        out.append("<pre><code>" + html.escape("\n".join(code_lines))
                   + "</code></pre>")
    flush_paragraph()
    flush_list()
    return "\n".join(out), toc


def validate_body_images(markdown: str) -> None:
    """Every inline image needs alt text and a safe URL (SEO rule:
    image alt text required in the editor)."""
    for alt, url in re.findall(r"!\[([^\]]*)\]\(([^)\s]+)\)", markdown or ""):
        if not alt.strip():
            raise HTTPException(
                status_code=400,
                detail="Every image in the article needs alt text")
        if not _SAFE_IMG_RE.match(url.strip()):
            raise HTTPException(
                status_code=400,
                detail="Article images must be uploaded covers or https URLs")


# ---------------------------------------------------------------------------
# Visitor fingerprint + math captcha
# ---------------------------------------------------------------------------

_VISITOR_RE = re.compile(r"^[A-Za-z0-9_-]{8,128}$")


def fingerprint(visitor_id: str) -> str:
    if not _VISITOR_RE.match(visitor_id or ""):
        raise HTTPException(status_code=400, detail="visitor_id is required")
    return hashlib.sha256(
        f"{config.SECRET_KEY}:magazine:{visitor_id}".encode()).hexdigest()


def ip_hash(ip: str) -> str:
    return hashlib.sha256(
        f"{config.SECRET_KEY}:magazine-ip:{ip}".encode()).hexdigest()


def _captcha_signature(payload: str) -> str:
    return hmac.new(config.SECRET_KEY.encode(),
                    f"magazine-captcha:{payload}".encode(),
                    hashlib.sha256).hexdigest()[:32]


def issue_captcha() -> dict:
    """Math question (a + b) with a signed, 10-minute token. The
    frontend renders the numbers in Persian digits for fa."""
    a, b = random.randint(2, 9), random.randint(2, 9)
    expires = int(time.time()) + 600
    payload = f"{a}.{b}.{expires}"
    token = base64.urlsafe_b64encode(
        f"{payload}.{_captcha_signature(payload)}".encode()).decode()
    return {"a": a, "b": b, "token": token}


def verify_captcha(token: str, answer) -> bool:
    try:
        decoded = base64.urlsafe_b64decode(
            (token or "").encode()).decode()
        a, b, expires, signature = decoded.rsplit(".", 3)
        payload = f"{a}.{b}.{expires}"
        if not hmac.compare_digest(signature, _captcha_signature(payload)):
            return False
        if int(expires) < int(time.time()):
            return False
        given = int(normalize_digits(answer).strip())
        return given == int(a) + int(b)
    except Exception:  # noqa: BLE001 - any malformed token fails closed
        return False


# ---------------------------------------------------------------------------
# Counts + serialization
# ---------------------------------------------------------------------------

def is_public(article: MagazineArticle, now: datetime | None = None) -> bool:
    now = now or utcnow()
    return (
        article.status in ("published", "scheduled")
        and article.published_at is not None
        and article.published_at <= now
    )


def article_counts(db: Session, article_ids: list[int]) -> dict[int, dict]:
    """Engagement counts per article in a handful of grouped queries."""
    counts = {
        article_id: {
            "comment_count": 0, "like_count": 0, "dislike_count": 0,
            "rating_average": 0, "rating_count": 0, "bookmark_count": 0,
        }
        for article_id in article_ids
    }
    if not article_ids:
        return counts
    for article_id, total in (
        db.query(MagazineComment.article_id, func.count(MagazineComment.id))
        .filter(MagazineComment.article_id.in_(article_ids),
                MagazineComment.status == "approved")
        .group_by(MagazineComment.article_id).all()
    ):
        counts[article_id]["comment_count"] = int(total)
    for target_id, value, total in (
        db.query(MagazineReaction.target_id, MagazineReaction.value,
                 func.count(MagazineReaction.id))
        .filter(MagazineReaction.target_type == "article",
                MagazineReaction.target_id.in_(article_ids))
        .group_by(MagazineReaction.target_id, MagazineReaction.value).all()
    ):
        key = "like_count" if value == 1 else "dislike_count"
        counts[target_id][key] = int(total)
    for article_id, average, total in (
        db.query(MagazineRating.article_id, func.avg(MagazineRating.stars),
                 func.count(MagazineRating.id))
        .filter(MagazineRating.article_id.in_(article_ids))
        .group_by(MagazineRating.article_id).all()
    ):
        counts[article_id]["rating_average"] = round(float(average or 0), 1)
        counts[article_id]["rating_count"] = int(total)
    for article_id, total in (
        db.query(MagazineBookmark.article_id, func.count(MagazineBookmark.id))
        .filter(MagazineBookmark.article_id.in_(article_ids))
        .group_by(MagazineBookmark.article_id).all()
    ):
        counts[article_id]["bookmark_count"] = int(total)
    return counts


def comment_reaction_counts(db: Session, comment_ids: list[int]) -> dict:
    counts = {cid: {"like_count": 0, "dislike_count": 0}
              for cid in comment_ids}
    if not comment_ids:
        return counts
    for target_id, value, total in (
        db.query(MagazineReaction.target_id, MagazineReaction.value,
                 func.count(MagazineReaction.id))
        .filter(MagazineReaction.target_type == "comment",
                MagazineReaction.target_id.in_(comment_ids))
        .group_by(MagazineReaction.target_id, MagazineReaction.value).all()
    ):
        if target_id in counts:
            counts[target_id][
                "like_count" if value == 1 else "dislike_count"] = int(total)
    return counts


def _iso(value):
    return value.isoformat() if value else None


def serialize_category(category: MagazineCategory, article_count=None) -> dict:
    data = {
        "id": category.id, "name": category.name, "slug": category.slug,
        "description": category.description, "color": category.color,
        "sort_order": category.sort_order,
        "created_at": _iso(category.created_at),
        "updated_at": _iso(category.updated_at),
    }
    if article_count is not None:
        data["article_count"] = article_count
    return data


def serialize_tag(tag: MagazineTag, article_count=None) -> dict:
    data = {
        "id": tag.id, "name": tag.name, "slug": tag.slug,
        "created_at": _iso(tag.created_at),
        "updated_at": _iso(tag.updated_at),
    }
    if article_count is not None:
        data["article_count"] = article_count
    return data


def serialize_article(article: MagazineArticle, counts: dict | None = None,
                      *, admin: bool = False, full: bool = False) -> dict:
    """Whitelisted article shape. Public list rows omit the body;
    ``full`` adds body_html + TOC; ``admin`` adds the markdown source
    and editorial fields."""
    data = {
        "id": article.id,
        "title": article.title,
        "slug": article.slug,
        "excerpt": article.excerpt or "",
        "language": article.language,
        "status": article.status,
        "is_featured": bool(article.is_featured),
        "cover_url": article.cover_url,
        "cover_alt": article.cover_alt or "",
        "seo_title": article.seo_title or "",
        "seo_description": article.seo_description or "",
        "author_name": article.author_name or "",
        "category": (serialize_category(article.category)
                     if article.category else None),
        "tags": [serialize_tag(tag) for tag in (article.tags or [])],
        "word_count": article.word_count,
        "reading_time_minutes": article.reading_time_minutes,
        "view_count": article.view_count,
        "published_at": _iso(article.published_at),
        "created_at": _iso(article.created_at),
        "updated_at": _iso(article.updated_at),
    }
    if counts:
        data.update(counts)
    if full or admin:
        body_html, toc = render_markdown(article.body or "")
        data["body_html"] = article.body_html or body_html
        data["toc"] = toc
    if admin:
        data["body"] = article.body or ""
        data["author_id"] = article.author_id
        data["category_id"] = article.category_id
    return data


def serialize_comment(comment: MagazineComment, counts: dict | None = None,
                      *, admin: bool = False) -> dict:
    data = {
        "id": comment.id,
        "article_id": comment.article_id,
        "parent_id": comment.parent_id,
        "author_name": comment.author_name,
        "body": comment.body,
        "status": comment.status,
        "created_at": _iso(comment.created_at),
        "like_count": (counts or {}).get("like_count", 0),
        "dislike_count": (counts or {}).get("dislike_count", 0),
        "replies": [],
    }
    if admin:
        data["author_email"] = comment.author_email
        data["moderated_by"] = comment.moderated_by
        data["moderated_at"] = _iso(comment.moderated_at)
    return data


# ---------------------------------------------------------------------------
# Cover upload (validated raster, same posture as logo uploads)
# ---------------------------------------------------------------------------

def store_cover(content: bytes) -> str:
    """Validate + downscale one cover image; returns its public URL.
    PNG/JPEG/WebP by magic bytes AND Pillow decode; SVG is refused
    here (covers are photos/illustrations, raster only)."""
    from PIL import Image as PILImage

    from services.logo_upload import detect_logo_format

    if not content:
        raise HTTPException(status_code=400, detail="Cover file is empty")
    if len(content) > COVER_MAX_BYTES:
        raise HTTPException(
            status_code=400, detail="Cover is too large (max 5 MB)")
    fmt = detect_logo_format(content)
    if fmt not in _COVER_FORMATS:
        raise HTTPException(
            status_code=400,
            detail="Cover must be a PNG, JPEG or WebP image")
    try:
        img = PILImage.open(io.BytesIO(content))
        img.load()
    except Exception:
        raise HTTPException(
            status_code=400, detail="Could not read the cover image") from None
    if fmt == "jpeg" and img.mode != "RGB":
        img = img.convert("RGB")
    elif fmt in ("png", "webp") and img.mode not in ("RGBA", "RGB"):
        img = img.convert("RGBA")
    if max(img.size) > COVER_MAX_DIMENSION:
        img.thumbnail((COVER_MAX_DIMENSION, COVER_MAX_DIMENSION),
                      PILImage.LANCZOS)
    out = io.BytesIO()
    pil_format, ext, _mime = _COVER_FORMATS[fmt]
    save_kwargs = {"quality": 88} if fmt in ("jpeg", "webp") else {}
    if fmt == "png":
        save_kwargs["optimize"] = True
    img.save(out, pil_format, **save_kwargs)
    final = out.getvalue()
    digest = hashlib.sha256(final).hexdigest()[:24]
    filename = f"cover-{digest}.{ext}"
    os.makedirs(COVER_DIR, exist_ok=True)
    path = os.path.join(COVER_DIR, filename)
    if not os.path.exists(path):
        with open(path, "wb") as fh:
            fh.write(final)
    return COVER_URL_PREFIX + filename


def cover_file_path(name: str):
    match = _COVER_NAME_RE.match(name or "")
    if not match:
        raise HTTPException(status_code=404, detail="Cover not found")
    ext = match.group(2).lower()
    fmt = "jpeg" if ext in ("jpg", "jpeg") else ext
    _pil, _ext, media_type = _COVER_FORMATS[fmt]
    path = os.path.normpath(os.path.join(COVER_DIR, name))
    if not path.startswith(COVER_DIR + os.sep) or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Cover not found")
    return path, media_type


def validate_cover_url(cover_url: str | None, cover_alt: str | None) -> None:
    if cover_url:
        if not (cover_url.startswith(COVER_URL_PREFIX)
                or re.match(r"^https://[^\s\"'<>]+$", cover_url)):
            raise HTTPException(
                status_code=400,
                detail="Cover must be an uploaded image or an https URL")
        if not (cover_alt or "").strip():
            raise HTTPException(
                status_code=400,
                detail="Cover alt text is required (SEO/accessibility)")


def clean_comment_body(body: str) -> str:
    """Plain-text comments: every tag stripped, whitespace collapsed,
    length bounded by the schema. No HTML ever stored."""
    text = re.sub(r"<[^>]*>", " ", body or "")
    text = html.unescape(text)
    return re.sub(r"[ \t]+", " ", text).strip()


def comment_looks_like_spam(body: str) -> bool:
    """Link-flood heuristic: more than two links goes straight to the
    spam bucket (still reviewable in the moderation queue)."""
    return len(re.findall(r"https?://|www\.", body or "",
                          flags=re.IGNORECASE)) > 2
