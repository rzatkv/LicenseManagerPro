"""Landing section content routes (managed under مجله).

Admin: /api/magazine/landing/{section}/{lang} — magazine:read views,
magazine:write saves/discards drafts, magazine:publish publishes or
resets to the built-in seed. Public:
GET /api/public/magazine/landing/{lang} returns every section's
published content (null = built-in seed). Mutations are audit-logged;
content is validated/sanitized in services/landing_content.py.
"""
from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.orm import Session

from database import get_db
from services import landing_content as content_service
from services.audit import log_audit
from utils.permissions import require_permission, user_has_permission
from utils.rate_limit import rate_limit_magazine_public

router = APIRouter()
public_router = APIRouter()

_read = require_permission("magazine:read")
_write = require_permission("magazine:write")
_publish = require_permission("magazine:publish")


def _check(section: str, lang: str) -> None:
    if section not in content_service.SECTIONS \
            or lang not in content_service.LANGS:
        raise HTTPException(status_code=404,
                            detail="Landing section not found")


def _shape(section: str, lang: str, entry: dict) -> dict:
    return {
        "section": section,
        "lang": lang,
        "published": entry.get("published"),
        "draft": entry.get("draft"),
        "has_draft": entry.get("draft") is not None,
    }


@router.get("/{section}/{lang}")
def get_section(section: str, lang: str, db: Session = Depends(get_db),
                _user=Depends(_read)):
    _check(section, lang)
    return _shape(section, lang,
                  content_service.get_entry(db, section, lang))


@router.put("/{section}/{lang}")
def save_draft(section: str, lang: str,
               payload: dict = Body(...),
               db: Session = Depends(get_db), user=Depends(_write)):
    _check(section, lang)
    content = content_service.clean_content(section, payload, user.email)
    entry = content_service.save_draft(db, section, lang, content)
    log_audit(db, user.email, "magazine.landing_draft_save",
              "landing_section", f"{section}/{lang}", {})
    return _shape(section, lang, entry)


@router.post("/{section}/{lang}/publish")
def publish_section(section: str, lang: str,
                    payload: dict | None = Body(None),
                    db: Session = Depends(get_db),
                    user=Depends(_publish)):
    _check(section, lang)
    content = None
    if payload is not None:
        if not user_has_permission(user, "magazine:write"):
            raise HTTPException(
                status_code=403,
                detail="Permission 'magazine:write' required")
        content = content_service.clean_content(section, payload,
                                                user.email)
    entry = content_service.publish(db, section, lang, content,
                                    user.email)
    if entry is None:
        raise HTTPException(status_code=400,
                            detail="No draft to publish")
    log_audit(db, user.email, "magazine.landing_publish",
              "landing_section", f"{section}/{lang}", {})
    return _shape(section, lang, entry)


@router.post("/{section}/{lang}/discard-draft")
def discard_draft(section: str, lang: str,
                  db: Session = Depends(get_db), user=Depends(_write)):
    _check(section, lang)
    entry = content_service.discard_draft(db, section, lang)
    log_audit(db, user.email, "magazine.landing_draft_discard",
              "landing_section", f"{section}/{lang}", {})
    return _shape(section, lang, entry)


@router.post("/{section}/{lang}/reset")
def reset_section(section: str, lang: str,
                  db: Session = Depends(get_db), user=Depends(_publish)):
    _check(section, lang)
    entry = content_service.reset(db, section, lang)
    log_audit(db, user.email, "magazine.landing_reset",
              "landing_section", f"{section}/{lang}", {})
    return _shape(section, lang, entry)


@public_router.get("/{lang}")
def get_public_sections(lang: str, db: Session = Depends(get_db),
                        _rate_limited=Depends(rate_limit_magazine_public)):
    if lang not in content_service.LANGS:
        raise HTTPException(status_code=404,
                            detail="Landing section not found")
    sections = content_service.get_published_sections(db, lang)
    # updated_by is admin metadata; never expose it publicly.
    public = {
        section: ({key: value for key, value in content.items()
                   if key != "updated_by"} if content else None)
        for section, content in sections.items()
    }
    return {"lang": lang, "sections": public}
