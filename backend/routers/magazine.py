"""Magazine (مجله) routes: admin CRUD + moderation under
/api/magazine, public read/engagement under /api/public/magazine,
and SEO files (/sitemap.xml, /robots.txt) at the site root.

Permissions (default none; main admin via "*"): magazine:read lists
and views in admin, magazine:write creates/edits/deletes drafts,
categories, tags and moderates comments, magazine:publish publishes,
schedules and unpublishes. Every admin mutation is audit-logged.
Public endpoints only ever expose published-and-due articles and
approved comments, are rate-limited per IP, and never return comment
emails or visitor fingerprints.
"""
import html as html_lib
import re
from datetime import datetime

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, selectinload

from database import escape_like, get_db, utcnow
from models import (
    MagazineArticle,
    MagazineBookmark,
    MagazineCategory,
    MagazineComment,
    MagazineRating,
    MagazineReaction,
    MagazineTag,
    MagazineView,
    Product,
    magazine_article_tags,
)
from services import ai_bots
from services import magazine as mag
from services.audit import log_audit
from services.settings import get_setting_default
from utils.permissions import require_permission, user_has_permission
from utils.rate_limit import (
    client_ip,
    rate_limit_magazine_comment,
    rate_limit_magazine_engage,
    rate_limit_magazine_public,
)

router = APIRouter()
public_router = APIRouter()
seo_router = APIRouter()

_read = require_permission("magazine:read")
_write = require_permission("magazine:write")
_publish = require_permission("magazine:publish")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class CategoryRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    slug: str | None = Field(None, max_length=180)
    description: str | None = Field(None, max_length=2000)
    color: str = Field("#C1165E", max_length=32)
    sort_order: int = 0


class TagRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    slug: str | None = Field(None, max_length=140)


class ArticleRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=300)
    slug: str | None = Field(None, max_length=320)
    excerpt: str | None = Field(None, max_length=2000)
    body: str = Field("", max_length=500000)
    language: str = Field("fa", max_length=5)
    status: str = Field("draft", max_length=20)
    is_featured: bool = False
    cover_url: str | None = Field(None, max_length=1024)
    cover_alt: str | None = Field(None, max_length=300)
    seo_title: str | None = Field(None, max_length=300)
    seo_description: str | None = Field(None, max_length=500)
    category_id: int | None = None
    tag_ids: list[int] = Field(default_factory=list)
    # New tag names typed in the editor are created on save.
    new_tags: list[str] = Field(default_factory=list)
    published_at: datetime | None = None


class PublishRequest(BaseModel):
    published_at: datetime | None = None


class ModerateRequest(BaseModel):
    status: str = Field(..., max_length=20)


class CommentRequest(BaseModel):
    author_name: str = Field(..., min_length=1, max_length=120)
    author_email: EmailStr
    body: str = Field(..., min_length=1, max_length=4000)
    parent_id: int | None = None
    captcha_token: str = Field(..., max_length=512)
    captcha_answer: str = Field(..., max_length=16)
    # Honeypot: real visitors never fill this hidden field.
    website: str | None = Field(None, max_length=200)


class ReactRequest(BaseModel):
    visitor_id: str = Field(..., max_length=128)
    value: int = Field(..., ge=-1, le=1)  # 1 like, -1 dislike, 0 clear


class RateRequest(BaseModel):
    visitor_id: str = Field(..., max_length=128)
    stars: int = Field(..., ge=1, le=5)


class BookmarkRequest(BaseModel):
    visitor_id: str = Field(..., max_length=128)
    bookmarked: bool


class ViewRequest(BaseModel):
    visitor_id: str = Field(..., max_length=128)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _page_params(page: int, page_size: int) -> tuple[int, int]:
    return max(1, page), min(100, max(1, page_size))


def _paged(items, total, page, page_size):
    return {
        "items": items, "total": total, "page": page,
        "page_size": page_size,
        "total_pages": max(1, -(-total // page_size)) if total else 1,
    }


def _get_article(db: Session, article_id: int) -> MagazineArticle:
    article = (
        db.query(MagazineArticle)
        .options(selectinload(MagazineArticle.category),
                 selectinload(MagazineArticle.tags))
        .filter(MagazineArticle.id == article_id).first()
    )
    if article is None:
        raise HTTPException(status_code=404, detail="Article not found")
    return article


def _public_article(db: Session, slug: str) -> MagazineArticle:
    article = (
        db.query(MagazineArticle)
        .options(selectinload(MagazineArticle.category),
                 selectinload(MagazineArticle.tags))
        .filter(MagazineArticle.slug == slug).first()
    )
    if article is None or not mag.is_public(article):
        raise HTTPException(status_code=404, detail="Article not found")
    return article


def _public_query(db: Session):
    return (
        db.query(MagazineArticle)
        .options(selectinload(MagazineArticle.category),
                 selectinload(MagazineArticle.tags))
        .filter(MagazineArticle.status.in_(("published", "scheduled")),
                MagazineArticle.published_at.isnot(None),
                MagazineArticle.published_at <= utcnow())
    )


def _apply_article(db, article, request: ArticleRequest, current_user):
    if request.language not in mag.LANGUAGES:
        raise HTTPException(status_code=400, detail="language must be fa or en")
    if request.status not in mag.STATUSES:
        raise HTTPException(
            status_code=400,
            detail="status must be draft, published or scheduled")
    mag.validate_cover_url(request.cover_url, request.cover_alt)
    mag.validate_body_images(request.body or "")
    if request.category_id is not None:
        category = db.query(MagazineCategory).filter(
            MagazineCategory.id == request.category_id).first()
        if category is None:
            raise HTTPException(status_code=400, detail="Category not found")
    tags = []
    if request.tag_ids:
        tags = db.query(MagazineTag).filter(
            MagazineTag.id.in_(request.tag_ids)).all()
        if len(tags) != len(set(request.tag_ids)):
            raise HTTPException(status_code=400, detail="Tag not found")
    for name in request.new_tags or []:
        clean = name.strip()
        if not clean:
            continue
        slug = mag.slugify(clean, "tag")
        tag = db.query(MagazineTag).filter(MagazineTag.slug == slug).first()
        if tag is None:
            tag = MagazineTag(name=clean[:120], slug=slug)
            db.add(tag)
            db.flush()
        if tag not in tags:
            tags.append(tag)

    now = utcnow()
    published_at = request.published_at
    status = request.status
    if status == "draft":
        published_at = None
    elif status == "published":
        if published_at is None or published_at > now:
            published_at = now
    elif status == "scheduled":
        if published_at is None:
            raise HTTPException(
                status_code=400,
                detail="Scheduled articles need a publish date")
        if published_at <= now:
            status = "published"

    article.title = request.title.strip()
    article.slug = mag.unique_slug(
        db, MagazineArticle,
        mag.slugify(request.slug or request.title),
        exclude_id=article.id)
    article.body = request.body or ""
    article.body_html, _toc = mag.render_markdown(article.body)
    article.excerpt = (request.excerpt or "").strip() or (
        mag.plain_text(article.body)[:220] or None)
    article.language = request.language
    article.status = status
    article.is_featured = bool(request.is_featured)
    article.cover_url = request.cover_url or None
    article.cover_alt = (request.cover_alt or "").strip() or None
    article.seo_title = (request.seo_title or "").strip() or None
    article.seo_description = (request.seo_description or "").strip() or None
    article.category_id = request.category_id
    article.tags = tags
    article.word_count = mag.word_count(article.body)
    article.reading_time_minutes = mag.reading_time_minutes(
        article.body, article.language)
    article.published_at = published_at
    article.author_id = current_user.id
    article.author_name = (
        current_user.display_name
        or (current_user.email or "").split("@")[0])
    return article


def _require_publish_for(user, status: str):
    if status != "draft" and not user_has_permission(user, "magazine:publish"):
        raise HTTPException(
            status_code=403,
            detail="Permission 'magazine:publish' required")


# ---------------------------------------------------------------------------
# Admin: articles
# ---------------------------------------------------------------------------

@router.get("/articles")
def admin_list_articles(
    search: str | None = Query(None),
    status: str | None = Query(None),
    category_id: int | None = Query(None),
    page: int = Query(1), page_size: int = Query(20),
    db: Session = Depends(get_db), _user=Depends(_read),
):
    page, page_size = _page_params(page, page_size)
    query = (
        db.query(MagazineArticle)
        .options(selectinload(MagazineArticle.category),
                 selectinload(MagazineArticle.tags))
    )
    if status:
        query = query.filter(MagazineArticle.status == status)
    if category_id:
        query = query.filter(MagazineArticle.category_id == category_id)
    if search:
        pattern = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            MagazineArticle.title.like(pattern, escape="\\"),
            MagazineArticle.excerpt.like(pattern, escape="\\"),
            MagazineArticle.slug.like(pattern, escape="\\"),
        ))
    total = query.count()
    rows = (query.order_by(MagazineArticle.updated_at.desc(),
                           MagazineArticle.id.desc())
            .offset((page - 1) * page_size).limit(page_size).all())
    counts = mag.article_counts(db, [row.id for row in rows])
    return _paged(
        [mag.serialize_article(row, counts[row.id], admin=True)
         for row in rows],
        total, page, page_size)


@router.post("/articles", status_code=201)
def admin_create_article(request: ArticleRequest,
                         db: Session = Depends(get_db),
                         current_user=Depends(_write)):
    _require_publish_for(current_user, request.status)
    article = _apply_article(db, MagazineArticle(), request, current_user)
    db.add(article)
    db.commit()
    db.refresh(article)
    log_audit(db, current_user.email, "magazine.article_create",
              "magazine_article", article.id,
              {"slug": article.slug, "status": article.status})
    counts = mag.article_counts(db, [article.id])
    return mag.serialize_article(article, counts[article.id], admin=True)


@router.get("/articles/{article_id}")
def admin_get_article(article_id: int, db: Session = Depends(get_db),
                      _user=Depends(_read)):
    article = _get_article(db, article_id)
    counts = mag.article_counts(db, [article.id])
    return mag.serialize_article(article, counts[article.id], admin=True)


@router.put("/articles/{article_id}")
def admin_update_article(article_id: int, request: ArticleRequest,
                         db: Session = Depends(get_db),
                         current_user=Depends(_write)):
    article = _get_article(db, article_id)
    # Editing a live/scheduled article, or moving one out of draft,
    # is a publishing act.
    if article.status != "draft" or request.status != "draft":
        _require_publish_for(current_user, "published")
    _apply_article(db, article, request, current_user)
    db.commit()
    db.refresh(article)
    log_audit(db, current_user.email, "magazine.article_update",
              "magazine_article", article.id,
              {"slug": article.slug, "status": article.status})
    counts = mag.article_counts(db, [article.id])
    return mag.serialize_article(article, counts[article.id], admin=True)


@router.delete("/articles/{article_id}")
def admin_delete_article(article_id: int, db: Session = Depends(get_db),
                         current_user=Depends(_write)):
    article = _get_article(db, article_id)
    slug = article.slug
    # Reactions/views key on bare ids (no FK) — clean them explicitly.
    db.query(MagazineReaction).filter(
        MagazineReaction.target_type == "article",
        MagazineReaction.target_id == article_id).delete(
            synchronize_session=False)
    comment_ids = [row[0] for row in db.query(MagazineComment.id).filter(
        MagazineComment.article_id == article_id).all()]
    if comment_ids:
        db.query(MagazineReaction).filter(
            MagazineReaction.target_type == "comment",
            MagazineReaction.target_id.in_(comment_ids)).delete(
                synchronize_session=False)
    db.query(MagazineView).filter(
        MagazineView.article_id == article_id).delete(
            synchronize_session=False)
    db.delete(article)
    db.commit()
    log_audit(db, current_user.email, "magazine.article_delete",
              "magazine_article", article_id, {"slug": slug})
    return {"message": "Article deleted successfully"}


@router.post("/articles/{article_id}/publish")
def admin_publish_article(article_id: int, request: PublishRequest,
                          db: Session = Depends(get_db),
                          current_user=Depends(_publish)):
    article = _get_article(db, article_id)
    now = utcnow()
    when = request.published_at or now
    article.published_at = when
    article.status = "scheduled" if when > now else "published"
    db.commit()
    db.refresh(article)
    log_audit(db, current_user.email, "magazine.article_publish",
              "magazine_article", article.id,
              {"slug": article.slug, "status": article.status})
    counts = mag.article_counts(db, [article.id])
    return mag.serialize_article(article, counts[article.id], admin=True)


@router.post("/articles/{article_id}/unpublish")
def admin_unpublish_article(article_id: int, db: Session = Depends(get_db),
                            current_user=Depends(_publish)):
    article = _get_article(db, article_id)
    article.status = "draft"
    article.published_at = None
    db.commit()
    db.refresh(article)
    log_audit(db, current_user.email, "magazine.article_unpublish",
              "magazine_article", article.id, {"slug": article.slug})
    counts = mag.article_counts(db, [article.id])
    return mag.serialize_article(article, counts[article.id], admin=True)


@router.post("/cover")
async def admin_upload_cover(file: UploadFile = File(...),
                             db: Session = Depends(get_db),
                             current_user=Depends(_write)):
    content = await file.read(mag.COVER_MAX_BYTES + 1)
    url = mag.store_cover(content)
    log_audit(db, current_user.email, "magazine.cover_upload",
              "magazine_article", None, {"url": url})
    return {"url": url}


# ---------------------------------------------------------------------------
# Admin: categories + tags
# ---------------------------------------------------------------------------

def _category_counts(db, public_only=False):
    query = (
        db.query(MagazineArticle.category_id, func.count(MagazineArticle.id))
        .filter(MagazineArticle.category_id.isnot(None))
    )
    if public_only:
        query = query.filter(
            MagazineArticle.status.in_(("published", "scheduled")),
            MagazineArticle.published_at.isnot(None),
            MagazineArticle.published_at <= utcnow())
    return {cid: int(total) for cid, total in
            query.group_by(MagazineArticle.category_id).all()}


def _tag_counts(db, public_only=False):
    query = (
        db.query(magazine_article_tags.c.tag_id,
                 func.count(magazine_article_tags.c.article_id))
        .join(MagazineArticle,
              MagazineArticle.id == magazine_article_tags.c.article_id)
    )
    if public_only:
        query = query.filter(
            MagazineArticle.status.in_(("published", "scheduled")),
            MagazineArticle.published_at.isnot(None),
            MagazineArticle.published_at <= utcnow())
    return {tid: int(total) for tid, total in
            query.group_by(magazine_article_tags.c.tag_id).all()}


@router.get("/categories")
def admin_list_categories(db: Session = Depends(get_db),
                          _user=Depends(_read)):
    counts = _category_counts(db)
    rows = (db.query(MagazineCategory)
            .order_by(MagazineCategory.sort_order, MagazineCategory.name)
            .all())
    return [mag.serialize_category(row, counts.get(row.id, 0))
            for row in rows]


@router.post("/categories", status_code=201)
def admin_create_category(request: CategoryRequest,
                          db: Session = Depends(get_db),
                          current_user=Depends(_write)):
    category = MagazineCategory(
        name=request.name.strip(),
        slug=mag.unique_slug(db, MagazineCategory,
                             mag.slugify(request.slug or request.name,
                                         "category")),
        description=(request.description or "").strip() or None,
        color=request.color or "#C1165E",
        sort_order=request.sort_order or 0,
    )
    db.add(category)
    db.commit()
    db.refresh(category)
    log_audit(db, current_user.email, "magazine.category_create",
              "magazine_category", category.id, {"slug": category.slug})
    return mag.serialize_category(category, 0)


@router.put("/categories/{category_id}")
def admin_update_category(category_id: int, request: CategoryRequest,
                          db: Session = Depends(get_db),
                          current_user=Depends(_write)):
    category = db.query(MagazineCategory).filter(
        MagazineCategory.id == category_id).first()
    if category is None:
        raise HTTPException(status_code=404, detail="Category not found")
    category.name = request.name.strip()
    category.slug = mag.unique_slug(
        db, MagazineCategory,
        mag.slugify(request.slug or request.name, "category"),
        exclude_id=category.id)
    category.description = (request.description or "").strip() or None
    category.color = request.color or "#C1165E"
    category.sort_order = request.sort_order or 0
    db.commit()
    db.refresh(category)
    log_audit(db, current_user.email, "magazine.category_update",
              "magazine_category", category.id, {"slug": category.slug})
    return mag.serialize_category(
        category, _category_counts(db).get(category.id, 0))


@router.delete("/categories/{category_id}")
def admin_delete_category(category_id: int, db: Session = Depends(get_db),
                          current_user=Depends(_write)):
    category = db.query(MagazineCategory).filter(
        MagazineCategory.id == category_id).first()
    if category is None:
        raise HTTPException(status_code=404, detail="Category not found")
    # Articles keep living, uncategorized (FK SET NULL + explicit clear
    # for SQLite, which does not enforce FK actions by default).
    db.query(MagazineArticle).filter(
        MagazineArticle.category_id == category_id).update(
            {MagazineArticle.category_id: None},
            synchronize_session=False)
    slug = category.slug
    db.delete(category)
    db.commit()
    log_audit(db, current_user.email, "magazine.category_delete",
              "magazine_category", category_id, {"slug": slug})
    return {"message": "Category deleted successfully"}


@router.get("/tags")
def admin_list_tags(db: Session = Depends(get_db), _user=Depends(_read)):
    counts = _tag_counts(db)
    rows = db.query(MagazineTag).order_by(MagazineTag.name).all()
    return [mag.serialize_tag(row, counts.get(row.id, 0)) for row in rows]


@router.post("/tags", status_code=201)
def admin_create_tag(request: TagRequest, db: Session = Depends(get_db),
                     current_user=Depends(_write)):
    tag = MagazineTag(
        name=request.name.strip(),
        slug=mag.unique_slug(db, MagazineTag,
                             mag.slugify(request.slug or request.name, "tag")),
    )
    db.add(tag)
    db.commit()
    db.refresh(tag)
    log_audit(db, current_user.email, "magazine.tag_create",
              "magazine_tag", tag.id, {"slug": tag.slug})
    return mag.serialize_tag(tag, 0)


@router.put("/tags/{tag_id}")
def admin_update_tag(tag_id: int, request: TagRequest,
                     db: Session = Depends(get_db),
                     current_user=Depends(_write)):
    tag = db.query(MagazineTag).filter(MagazineTag.id == tag_id).first()
    if tag is None:
        raise HTTPException(status_code=404, detail="Tag not found")
    tag.name = request.name.strip()
    tag.slug = mag.unique_slug(
        db, MagazineTag, mag.slugify(request.slug or request.name, "tag"),
        exclude_id=tag.id)
    db.commit()
    db.refresh(tag)
    log_audit(db, current_user.email, "magazine.tag_update",
              "magazine_tag", tag.id, {"slug": tag.slug})
    return mag.serialize_tag(tag, _tag_counts(db).get(tag.id, 0))


@router.delete("/tags/{tag_id}")
def admin_delete_tag(tag_id: int, db: Session = Depends(get_db),
                     current_user=Depends(_write)):
    tag = db.query(MagazineTag).filter(MagazineTag.id == tag_id).first()
    if tag is None:
        raise HTTPException(status_code=404, detail="Tag not found")
    slug = tag.slug
    db.execute(magazine_article_tags.delete().where(
        magazine_article_tags.c.tag_id == tag_id))
    db.delete(tag)
    db.commit()
    log_audit(db, current_user.email, "magazine.tag_delete",
              "magazine_tag", tag_id, {"slug": slug})
    return {"message": "Tag deleted successfully"}


# ---------------------------------------------------------------------------
# Admin: comment moderation + stats
# ---------------------------------------------------------------------------

@router.get("/comments")
def admin_list_comments(
    status: str | None = Query(None),
    article_id: int | None = Query(None),
    search: str | None = Query(None),
    page: int = Query(1), page_size: int = Query(20),
    db: Session = Depends(get_db), _user=Depends(_read),
):
    page, page_size = _page_params(page, page_size)
    query = db.query(MagazineComment)
    if status:
        query = query.filter(MagazineComment.status == status)
    if article_id:
        query = query.filter(MagazineComment.article_id == article_id)
    if search:
        pattern = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            MagazineComment.author_name.like(pattern, escape="\\"),
            MagazineComment.author_email.like(pattern, escape="\\"),
            MagazineComment.body.like(pattern, escape="\\"),
        ))
    total = query.count()
    rows = (query.order_by(MagazineComment.created_at.desc(),
                           MagazineComment.id.desc())
            .offset((page - 1) * page_size).limit(page_size).all())
    counts = mag.comment_reaction_counts(db, [row.id for row in rows])
    titles = {}
    article_ids = {row.article_id for row in rows}
    if article_ids:
        titles = {row.id: row.title for row in db.query(MagazineArticle)
                  .filter(MagazineArticle.id.in_(article_ids)).all()}
    items = []
    for row in rows:
        item = mag.serialize_comment(row, counts[row.id], admin=True)
        item["article_title"] = titles.get(row.article_id, "")
        items.append(item)
    return _paged(items, total, page, page_size)


@router.post("/comments/{comment_id}/moderate")
def admin_moderate_comment(comment_id: int, request: ModerateRequest,
                           db: Session = Depends(get_db),
                           current_user=Depends(_write)):
    if request.status not in mag.COMMENT_STATUSES:
        raise HTTPException(
            status_code=400,
            detail="status must be pending, approved, rejected or spam")
    comment = db.query(MagazineComment).filter(
        MagazineComment.id == comment_id).first()
    if comment is None:
        raise HTTPException(status_code=404, detail="Comment not found")
    comment.status = request.status
    comment.moderated_by = current_user.email
    comment.moderated_at = utcnow()
    db.commit()
    db.refresh(comment)
    log_audit(db, current_user.email, "magazine.comment_moderate",
              "magazine_comment", comment.id, {"status": request.status})
    counts = mag.comment_reaction_counts(db, [comment.id])
    return mag.serialize_comment(comment, counts[comment.id], admin=True)


@router.delete("/comments/{comment_id}")
def admin_delete_comment(comment_id: int, db: Session = Depends(get_db),
                         current_user=Depends(_write)):
    comment = db.query(MagazineComment).filter(
        MagazineComment.id == comment_id).first()
    if comment is None:
        raise HTTPException(status_code=404, detail="Comment not found")
    reply_ids = [row[0] for row in db.query(MagazineComment.id).filter(
        MagazineComment.parent_id == comment_id).all()]
    db.query(MagazineReaction).filter(
        MagazineReaction.target_type == "comment",
        MagazineReaction.target_id.in_([comment_id] + reply_ids)).delete(
            synchronize_session=False)
    db.query(MagazineComment).filter(
        MagazineComment.parent_id == comment_id).delete(
            synchronize_session=False)
    db.delete(comment)
    db.commit()
    log_audit(db, current_user.email, "magazine.comment_delete",
              "magazine_comment", comment_id)
    return {"message": "Comment deleted successfully"}


@router.get("/stats")
def admin_stats(db: Session = Depends(get_db), _user=Depends(_read)):
    by_status = {status: 0 for status in mag.STATUSES}
    for status, total in (
        db.query(MagazineArticle.status, func.count(MagazineArticle.id))
        .group_by(MagazineArticle.status).all()
    ):
        by_status[status] = int(total)
    comments = {status: 0 for status in mag.COMMENT_STATUSES}
    for status, total in (
        db.query(MagazineComment.status, func.count(MagazineComment.id))
        .group_by(MagazineComment.status).all()
    ):
        comments[status] = int(total)
    return {
        "articles": by_status,
        "comments": comments,
        "categories": db.query(MagazineCategory).count(),
        "tags": db.query(MagazineTag).count(),
        "views": int(db.query(func.coalesce(
            func.sum(MagazineArticle.view_count), 0)).scalar() or 0),
    }


# ---------------------------------------------------------------------------
# Public: read
# ---------------------------------------------------------------------------

@public_router.get("/articles")
def public_list_articles(
    category: str | None = Query(None),
    tag: str | None = Query(None),
    search: str | None = Query(None),
    featured: bool = Query(False),
    lang: str | None = Query(None),
    sort: str = Query("newest"),
    page: int = Query(1), page_size: int = Query(12),
    db: Session = Depends(get_db),
    _rl=Depends(rate_limit_magazine_public),
):
    page, page_size = _page_params(page, page_size)
    query = _public_query(db)
    if lang in mag.LANGUAGES:
        query = query.filter(MagazineArticle.language == lang)
    if featured:
        query = query.filter(MagazineArticle.is_featured.is_(True))
    if category:
        query = query.join(MagazineCategory).filter(
            MagazineCategory.slug == category)
    if tag:
        query = (query.join(magazine_article_tags,
                            magazine_article_tags.c.article_id
                            == MagazineArticle.id)
                 .join(MagazineTag,
                       MagazineTag.id == magazine_article_tags.c.tag_id)
                 .filter(MagazineTag.slug == tag))
    if search:
        pattern = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            MagazineArticle.title.like(pattern, escape="\\"),
            MagazineArticle.excerpt.like(pattern, escape="\\"),
            MagazineArticle.body.like(pattern, escape="\\"),
        ))
    total = query.count()
    if sort == "popular":
        query = query.order_by(MagazineArticle.view_count.desc(),
                               MagazineArticle.published_at.desc())
    elif sort == "featured":
        query = query.order_by(MagazineArticle.is_featured.desc(),
                               MagazineArticle.published_at.desc(),
                               MagazineArticle.id.desc())
    else:
        query = query.order_by(MagazineArticle.published_at.desc(),
                               MagazineArticle.id.desc())
    rows = query.offset((page - 1) * page_size).limit(page_size).all()
    counts = mag.article_counts(db, [row.id for row in rows])
    return _paged(
        [mag.serialize_article(row, counts[row.id]) for row in rows],
        total, page, page_size)


def _visitor_state(db, article_id, visitor_id):
    state = {"my_reaction": 0, "my_rating": 0, "bookmarked": False}
    if not visitor_id:
        return state
    try:
        fp = mag.fingerprint(visitor_id)
    except HTTPException:
        return state
    reaction = db.query(MagazineReaction).filter(
        MagazineReaction.target_type == "article",
        MagazineReaction.target_id == article_id,
        MagazineReaction.fingerprint == fp).first()
    if reaction:
        state["my_reaction"] = reaction.value
    rating = db.query(MagazineRating).filter(
        MagazineRating.article_id == article_id,
        MagazineRating.fingerprint == fp).first()
    if rating:
        state["my_rating"] = rating.stars
    state["bookmarked"] = db.query(MagazineBookmark).filter(
        MagazineBookmark.article_id == article_id,
        MagazineBookmark.fingerprint == fp).first() is not None
    return state


@public_router.get("/articles/{slug}")
def public_get_article(slug: str, visitor_id: str | None = Query(None),
                       db: Session = Depends(get_db),
                       _rl=Depends(rate_limit_magazine_public)):
    article = _public_article(db, slug)
    counts = mag.article_counts(db, [article.id])
    data = mag.serialize_article(article, counts[article.id], full=True)
    data.update(_visitor_state(db, article.id, visitor_id))
    return data


@public_router.get("/articles/{slug}/related")
def public_related(slug: str, limit: int = Query(3),
                   db: Session = Depends(get_db),
                   _rl=Depends(rate_limit_magazine_public)):
    article = _public_article(db, slug)
    limit = min(12, max(1, limit))
    tag_ids = [tag.id for tag in (article.tags or [])]
    candidates = _public_query(db).filter(
        MagazineArticle.id != article.id,
        MagazineArticle.language == article.language).all()
    scored = []
    for row in candidates:
        score = 0
        if article.category_id and row.category_id == article.category_id:
            score += 2
        score += len(tag_ids and {t.id for t in row.tags} & set(tag_ids))
        if row.is_featured:
            score += 1
        scored.append((score, row.published_at or row.created_at, row))
    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    rows = [row for _score, _when, row in scored[:limit]]
    counts = mag.article_counts(db, [row.id for row in rows])
    return [mag.serialize_article(row, counts[row.id]) for row in rows]


@public_router.get("/categories")
def public_categories(db: Session = Depends(get_db),
                      _rl=Depends(rate_limit_magazine_public)):
    counts = _category_counts(db, public_only=True)
    rows = (db.query(MagazineCategory)
            .order_by(MagazineCategory.sort_order, MagazineCategory.name)
            .all())
    return [mag.serialize_category(row, counts.get(row.id, 0))
            for row in rows]


@public_router.get("/tags")
def public_tags(db: Session = Depends(get_db),
                _rl=Depends(rate_limit_magazine_public)):
    counts = _tag_counts(db, public_only=True)
    rows = db.query(MagazineTag).order_by(MagazineTag.name).all()
    return [mag.serialize_tag(row, counts.get(row.id, 0))
            for row in rows if counts.get(row.id, 0) > 0]


@public_router.get("/captcha")
def public_captcha(_rl=Depends(rate_limit_magazine_engage)):
    return mag.issue_captcha()


@public_router.get("/cover/{name}")
def public_cover(name: str):
    path, media_type = mag.cover_file_path(name)
    return FileResponse(path, media_type=media_type,
                        headers={"Cache-Control":
                                 "public, max-age=31536000, immutable"})


# ---------------------------------------------------------------------------
# Public: comments + engagement
# ---------------------------------------------------------------------------

@public_router.get("/articles/{slug}/comments")
def public_list_comments(slug: str, visitor_id: str | None = Query(None),
                         db: Session = Depends(get_db),
                         _rl=Depends(rate_limit_magazine_public)):
    article = _public_article(db, slug)
    rows = (
        db.query(MagazineComment)
        .filter(MagazineComment.article_id == article.id,
                MagazineComment.status == "approved")
        .order_by(MagazineComment.created_at.asc(),
                  MagazineComment.id.asc()).all()
    )
    counts = mag.comment_reaction_counts(db, [row.id for row in rows])
    my_reactions = {}
    if visitor_id:
        try:
            fp = mag.fingerprint(visitor_id)
            my_reactions = {
                row.target_id: row.value
                for row in db.query(MagazineReaction).filter(
                    MagazineReaction.target_type == "comment",
                    MagazineReaction.fingerprint == fp,
                    MagazineReaction.target_id.in_(
                        [row.id for row in rows] or [0])).all()
            }
        except HTTPException:
            my_reactions = {}
    by_id = {}
    roots = []
    for row in rows:
        item = mag.serialize_comment(row, counts[row.id])
        item["my_reaction"] = my_reactions.get(row.id, 0)
        by_id[row.id] = item
    for row in rows:
        item = by_id[row.id]
        parent = by_id.get(row.parent_id) if row.parent_id else None
        if parent is not None:
            parent["replies"].append(item)
        else:
            roots.append(item)
    return {"items": roots, "total": len(rows)}


@public_router.post("/articles/{slug}/comments", status_code=201)
def public_create_comment(slug: str, request: CommentRequest,
                          http_request: Request,
                          db: Session = Depends(get_db),
                          _rl=Depends(rate_limit_magazine_comment)):
    article = _public_article(db, slug)
    if not mag.verify_captcha(request.captcha_token, request.captcha_answer):
        raise HTTPException(status_code=400,
                            detail="Captcha answer is incorrect")
    body = mag.clean_comment_body(request.body)
    if not body:
        raise HTTPException(status_code=400, detail="Comment is empty")
    parent_id = None
    if request.parent_id:
        parent = db.query(MagazineComment).filter(
            MagazineComment.id == request.parent_id,
            MagazineComment.article_id == article.id,
            MagazineComment.status == "approved").first()
        if parent is None:
            raise HTTPException(status_code=400,
                                detail="Parent comment not found")
        # One nesting level: replying to a reply attaches to its root.
        parent_id = parent.parent_id or parent.id
    status = "pending"
    if (request.website or "").strip() or mag.comment_looks_like_spam(body):
        status = "spam"
    comment = MagazineComment(
        article_id=article.id,
        parent_id=parent_id,
        author_name=request.author_name.strip(),
        author_email=str(request.author_email).strip().lower(),
        body=body,
        status=status,
        ip_hash=mag.ip_hash(client_ip(http_request)),
    )
    db.add(comment)
    db.commit()
    db.refresh(comment)
    # Generic answer either way — spammers learn nothing, honest
    # guests learn their comment awaits moderation.
    return {"message": "Comment submitted for moderation",
            "status": "pending"}


def _react(db, target_type, target_id, visitor_id, value):
    fp = mag.fingerprint(visitor_id)
    row = db.query(MagazineReaction).filter(
        MagazineReaction.target_type == target_type,
        MagazineReaction.target_id == target_id,
        MagazineReaction.fingerprint == fp).first()
    if value == 0:
        if row:
            db.delete(row)
    elif row:
        row.value = value
    else:
        db.add(MagazineReaction(target_type=target_type,
                                target_id=target_id,
                                fingerprint=fp, value=value))
    db.commit()
    return value


@public_router.post("/articles/{slug}/react")
def public_react_article(slug: str, request: ReactRequest,
                         db: Session = Depends(get_db),
                         _rl=Depends(rate_limit_magazine_engage)):
    article = _public_article(db, slug)
    my = _react(db, "article", article.id, request.visitor_id, request.value)
    counts = mag.article_counts(db, [article.id])[article.id]
    return {"my_reaction": my, **counts}


@public_router.post("/comments/{comment_id}/react")
def public_react_comment(comment_id: int, request: ReactRequest,
                         db: Session = Depends(get_db),
                         _rl=Depends(rate_limit_magazine_engage)):
    comment = db.query(MagazineComment).filter(
        MagazineComment.id == comment_id,
        MagazineComment.status == "approved").first()
    if comment is None:
        raise HTTPException(status_code=404, detail="Comment not found")
    my = _react(db, "comment", comment.id, request.visitor_id, request.value)
    counts = mag.comment_reaction_counts(db, [comment.id])[comment.id]
    return {"my_reaction": my, **counts}


@public_router.post("/articles/{slug}/rate")
def public_rate_article(slug: str, request: RateRequest,
                        db: Session = Depends(get_db),
                        _rl=Depends(rate_limit_magazine_engage)):
    article = _public_article(db, slug)
    fp = mag.fingerprint(request.visitor_id)
    row = db.query(MagazineRating).filter(
        MagazineRating.article_id == article.id,
        MagazineRating.fingerprint == fp).first()
    if row:
        row.stars = request.stars
    else:
        db.add(MagazineRating(article_id=article.id, fingerprint=fp,
                              stars=request.stars))
    db.commit()
    counts = mag.article_counts(db, [article.id])[article.id]
    return {"my_rating": request.stars,
            "rating_average": counts["rating_average"],
            "rating_count": counts["rating_count"]}


@public_router.post("/articles/{slug}/bookmark")
def public_bookmark_article(slug: str, request: BookmarkRequest,
                            db: Session = Depends(get_db),
                            _rl=Depends(rate_limit_magazine_engage)):
    article = _public_article(db, slug)
    fp = mag.fingerprint(request.visitor_id)
    row = db.query(MagazineBookmark).filter(
        MagazineBookmark.article_id == article.id,
        MagazineBookmark.fingerprint == fp).first()
    if request.bookmarked and row is None:
        db.add(MagazineBookmark(article_id=article.id, fingerprint=fp))
    elif not request.bookmarked and row is not None:
        db.delete(row)
    db.commit()
    counts = mag.article_counts(db, [article.id])[article.id]
    return {"bookmarked": request.bookmarked,
            "bookmark_count": counts["bookmark_count"]}


@public_router.post("/articles/{slug}/view")
def public_view_article(slug: str, request: ViewRequest,
                        db: Session = Depends(get_db),
                        _rl=Depends(rate_limit_magazine_engage)):
    article = _public_article(db, slug)
    fp = mag.fingerprint(request.visitor_id)
    today = utcnow().date().isoformat()
    seen = db.query(MagazineView).filter(
        MagazineView.article_id == article.id,
        MagazineView.fingerprint == fp,
        MagazineView.view_day == today).first()
    if seen is None:
        db.add(MagazineView(article_id=article.id, fingerprint=fp,
                            view_day=today))
        article.view_count = (article.view_count or 0) + 1
        db.commit()
        db.refresh(article)
    return {"view_count": article.view_count, "counted": seen is None}


# ---------------------------------------------------------------------------
# SEO: sitemap.xml + robots.txt
# ---------------------------------------------------------------------------

def _base_url(request: Request, db: Session) -> str:
    """Canonical base: the configured panel domain wins (https),
    otherwise the request's own origin (forwarded proto honoured)."""
    domain = (get_setting_default(db, "panel_domain", "") or "").strip()
    if domain:
        domain = re.sub(r"^https?://", "", domain).strip("/")
        return f"https://{domain}"
    proto = (request.headers.get("x-forwarded-proto")
             or request.url.scheme or "https").split(",")[0].strip()
    host = request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def _sitemap_xml(request: Request, db: Session) -> str:
    base = _base_url(request, db)
    urls: list[tuple[str, str | None, str]] = [
        ("/", None, "daily"),
        ("/magazine", None, "daily"),
        ("/privacy-policy", "2026-12-16", "monthly"),
        ("/terms-of-service", "2026-12-16", "monthly"),
    ]
    articles = (_public_query(db)
                .order_by(MagazineArticle.published_at.desc()).all())
    for article in articles:
        lastmod = (article.updated_at or article.published_at)
        urls.append((
            f"/magazine/article?slug={article.slug}",
            lastmod.date().isoformat() if lastmod else None,
            "weekly"))
    counts = _category_counts(db, public_only=True)
    for category in db.query(MagazineCategory).all():
        if counts.get(category.id, 0):
            urls.append((f"/magazine?category={category.slug}",
                         None, "weekly"))
    tag_counts = _tag_counts(db, public_only=True)
    for tag in db.query(MagazineTag).all():
        if tag_counts.get(tag.id, 0):
            urls.append((f"/magazine?tag={tag.slug}", None, "weekly"))
    # Products live on the landing showcase; ?product=<slug> filters
    # it to that product, so each active product gets a real URL.
    for product in (db.query(Product)
                    .filter(Product.status == "active")
                    .order_by(Product.created_at.desc()).all()):
        lastmod = product.updated_at or product.created_at
        urls.append((
            f"/?product={product.slug}",
            lastmod.date().isoformat() if lastmod else None,
            "weekly"))
    entries = []
    for path, lastmod, changefreq in urls:
        loc = html_lib.escape(f"{base}{path}", quote=True)
        entry = f"  <url>\n    <loc>{loc}</loc>\n"
        if lastmod:
            entry += f"    <lastmod>{lastmod}</lastmod>\n"
        entry += f"    <changefreq>{changefreq}</changefreq>\n  </url>"
        entries.append(entry)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            + "\n".join(entries) + "\n</urlset>\n")


def _robots_txt(request: Request, db: Session) -> str:
    # Anti-AI-scraping (2026-12-16): AI crawlers disallowed while
    # Googlebot/Bingbot stay allowed — see services/ai_bots.py.
    return ai_bots.robots_txt(_base_url(request, db),
                              ai_bots.block_enabled(db))


@seo_router.get("/sitemap.xml")
def sitemap(request: Request, db: Session = Depends(get_db),
            _rl=Depends(rate_limit_magazine_public)):
    return Response(_sitemap_xml(request, db),
                    media_type="application/xml")


@seo_router.get("/robots.txt")
def robots(request: Request, db: Session = Depends(get_db),
           _rl=Depends(rate_limit_magazine_public)):
    return PlainTextResponse(_robots_txt(request, db))


@public_router.get("/sitemap.xml")
def public_sitemap(request: Request, db: Session = Depends(get_db),
                   _rl=Depends(rate_limit_magazine_public)):
    return Response(_sitemap_xml(request, db),
                    media_type="application/xml")


@public_router.get("/robots.txt")
def public_robots(request: Request, db: Session = Depends(get_db),
                  _rl=Depends(rate_limit_magazine_public)):
    return PlainTextResponse(_robots_txt(request, db))


@seo_router.get("/.well-known/tdmrep.json")
@public_router.get("/.well-known/tdmrep.json")
def tdmrep(request: Request, db: Session = Depends(get_db)):
    """W3C TDM Reservation Protocol: text-and-data-mining (AI
    training) rights reserved for the whole site."""
    from fastapi.responses import JSONResponse
    return JSONResponse(ai_bots.tdmrep_json(_base_url(request, db)))


@seo_router.get(ai_bots.HONEYPOT_PATH)
def honeypot(request: Request, db: Session = Depends(get_db)):
    """Trap link: hidden in the footer, disallowed in robots.txt.
    Only a crawler ignoring robots.txt follows it. The hit is
    logged to the crawler report and the IP is refused by the app
    for 24h; known search engines are never banned."""
    from services import analytics as analytics_service
    ua = request.headers.get("user-agent", "")
    ip = request.client.host if request.client else ""
    analytics_service.record_event(
        db, path=ai_bots.HONEYPOT_PATH, status=403,
        referrer=request.headers.get("referer"),
        user_agent=ua, ip=ip, source="honeypot", force=True)
    if not ai_bots.is_seo_crawler(ua):
        ai_bots.honeypot_ban(ip)
    return PlainTextResponse("Forbidden", status_code=403)
