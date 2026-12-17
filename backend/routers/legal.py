"""Legal pages (سیاست حریم خصوصی / قوانین و شرایط) routes.

Admin (under /api/magazine/legal, next to the magazine they are
managed from): magazine:read views the stored draft/published,
magazine:write saves/discards a draft, magazine:publish publishes
or resets to the built-in seed — the same permission split as
articles, default none, main admin via "*". Every mutation is
audit-logged. HTML is sanitized server-side on save
(services/legal.py allowlist); the public endpoint only ever
returns the published, already-sanitized page (or null, meaning
"serve the built-in seed copy").
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from services import legal as legal_service
from services.audit import log_audit
from utils.permissions import require_permission, user_has_permission
from utils.rate_limit import rate_limit_magazine_public

router = APIRouter()
public_router = APIRouter()

_read = require_permission("magazine:read")
_write = require_permission("magazine:write")
_publish = require_permission("magazine:publish")


class LegalPageRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    lead: str = Field("", max_length=2000)
    meta: str = Field("", max_length=500)
    highlights: list[list[str]] = Field(default_factory=list, max_length=3)
    html: str = Field("", max_length=legal_service.MAX_HTML_CHARS)


def _check(kind: str, lang: str) -> None:
    if kind not in legal_service.KINDS or lang not in legal_service.LANGS:
        raise HTTPException(status_code=404, detail="Legal page not found")


def _shape(kind: str, lang: str, entry: dict) -> dict:
    return {
        "kind": kind,
        "lang": lang,
        "published": entry.get("published"),
        "draft": entry.get("draft"),
        "has_draft": entry.get("draft") is not None,
    }


@router.get("/{kind}/{lang}")
def get_legal_page(kind: str, lang: str, db: Session = Depends(get_db),
                   _user=Depends(_read)):
    _check(kind, lang)
    return _shape(kind, lang, legal_service.get_entry(db, kind, lang))


@router.put("/{kind}/{lang}")
def save_legal_draft(kind: str, lang: str, payload: LegalPageRequest,
                     db: Session = Depends(get_db),
                     user=Depends(_write)):
    _check(kind, lang)
    page = legal_service.clean_page(payload.model_dump(), user.email)
    if not page["title"]:
        raise HTTPException(status_code=400, detail="Title is required")
    entry = legal_service.save_draft(db, kind, lang, page)
    log_audit(db, user.email, "magazine.legal_draft_save", "legal_page",
              f"{kind}/{lang}", {"title": page["title"]})
    return _shape(kind, lang, entry)


@router.post("/{kind}/{lang}/publish")
def publish_legal_page(kind: str, lang: str,
                       payload: LegalPageRequest | None = None,
                       db: Session = Depends(get_db),
                       user=Depends(_publish)):
    """Publish the stored draft, or save+publish when a body is sent
    (that path also needs magazine:write, like article publishing)."""
    _check(kind, lang)
    page = None
    if payload is not None:
        if not user_has_permission(user, "magazine:write"):
            raise HTTPException(
                status_code=403,
                detail="Permission 'magazine:write' required")
        page = legal_service.clean_page(payload.model_dump(), user.email)
        if not page["title"]:
            raise HTTPException(status_code=400, detail="Title is required")
    entry = legal_service.publish(db, kind, lang, page, user.email)
    if entry is None:
        raise HTTPException(status_code=400,
                            detail="No draft to publish")
    log_audit(db, user.email, "magazine.legal_publish", "legal_page",
              f"{kind}/{lang}",
              {"title": entry["published"]["title"]})
    return _shape(kind, lang, entry)


@router.post("/{kind}/{lang}/discard-draft")
def discard_legal_draft(kind: str, lang: str,
                        db: Session = Depends(get_db),
                        user=Depends(_write)):
    _check(kind, lang)
    entry = legal_service.discard_draft(db, kind, lang)
    log_audit(db, user.email, "magazine.legal_draft_discard", "legal_page",
              f"{kind}/{lang}", {})
    return _shape(kind, lang, entry)


@router.post("/{kind}/{lang}/reset")
def reset_legal_page(kind: str, lang: str,
                     db: Session = Depends(get_db),
                     user=Depends(_publish)):
    """Back to the built-in seed copy (clears published + draft)."""
    _check(kind, lang)
    entry = legal_service.reset(db, kind, lang)
    log_audit(db, user.email, "magazine.legal_reset", "legal_page",
              f"{kind}/{lang}", {})
    return _shape(kind, lang, entry)


@public_router.get("/{kind}/{lang}")
def get_public_legal_page(kind: str, lang: str,
                          db: Session = Depends(get_db),
                          _rate_limited=Depends(rate_limit_magazine_public)):
    """PUBLIC: the published page only, already sanitized at save
    time. page=null means the frontend serves its built-in seed."""
    _check(kind, lang)
    page = legal_service.get_published(db, kind, lang)
    if page is not None:
        page = {key: page.get(key) for key in
                ("title", "lead", "meta", "highlights", "html",
                 "updated_at")}
    return {"kind": kind, "lang": lang, "page": page}
