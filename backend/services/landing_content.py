"""Landing-page section content service.

The public landing sections managed under /admin/magazine/* (header,
slider, cards under the slider, solutions, stage selector, quality,
testimonials, FAQ, footer) are stored per section + language with
the same draft/publish/reset model as the legal pages. One
SystemSetting row (``landing_content_v1``) holds JSON
``{section: {lang: {"published": content|null, "draft": ...}}}``;
no new table/migration. Missing content means the frontend serves
its built-in seed copy.

Every field is plain text (markup stripped), links are restricted to
safe internal/anchor/http(s)/mailto/tel targets, enums and list sizes
are allowlisted, and unknown keys never survive a save — stored
content is safe to render as text on the public page.
"""
import html as html_lib
import json
import re
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from models import SystemSetting

SETTING_KEY = "landing_content_v1"
LANGS = ("fa", "en")
SECTIONS = (
    "header", "slider", "trust", "solutions", "stage", "quality",
    "testimonials", "faq", "footer",
)

ICONS = (
    "headphones", "zap", "refresh", "shield", "badge", "users",
    "building", "rocket", "trending", "landmark", "key", "globe",
    "download", "puzzle", "message", "package", "sparkles", "heart",
    "star", "check", "server", "palette", "wrench", "life-buoy",
)
SCENES = ("modules", "templates", "enterprise", "websites")
FAQ_CATEGORIES = ("license", "support", "custom")

_HREF_RE = re.compile(
    r"^(https?://[^\s\"'<>]+|mailto:[^\s\"'<>]+|tel:\+?[0-9\s\-()]+"
    r"|/(?![/\\])[^\s\"'<>]*|#[^\s\"'<>]*)$", re.IGNORECASE)


def _text(value, limit):
    text = re.sub(r"<[^>]*>", " ", str(value or ""))
    return re.sub(r"\s+", " ", html_lib.unescape(text)).strip()[:limit]


def _href(value):
    candidate = re.sub(r"[\x00-\x20]+", "", str(value or "").strip())
    return candidate[:500] if _HREF_RE.match(candidate) else "#"


def _bool(value, default=True):
    return value if isinstance(value, bool) else default


def _enum(value, allowed, default):
    return value if value in allowed else default


def _items(payload, key, limit):
    raw = payload.get(key) if isinstance(payload, dict) else None
    if not isinstance(raw, list):
        return []
    return [item for item in raw[:limit] if isinstance(item, dict)]


def _card(item):
    return {
        "title": _text(item.get("title"), 180),
        "description": _text(item.get("description"), 900),
        "icon": _enum(item.get("icon"), ICONS, "sparkles"),
        "enabled": _bool(item.get("enabled")),
    }


def _link(item):
    return {
        "label": _text(item.get("label"), 140),
        "href": _href(item.get("href")),
        "enabled": _bool(item.get("enabled")),
    }


def clean_content(section: str, payload: dict, actor_email: str) -> dict:
    """Validate one section payload into its stored shape."""
    payload = payload if isinstance(payload, dict) else {}
    if section == "header":
        content = {
            "search_placeholder": _text(payload.get("search_placeholder"), 140),
            "search_label": _text(payload.get("search_label"), 140),
            "consult_title": _text(payload.get("consult_title"), 140),
            "consult_sub": _text(payload.get("consult_sub"), 220),
            "consult_href": _href(payload.get("consult_href") or "#contact"),
            "show_search": _bool(payload.get("show_search")),
            "show_consult": _bool(payload.get("show_consult")),
            "nav_items": [_link(item) for item in _items(payload, "nav_items", 8)],
        }
    elif section == "slider":
        try:
            autoplay = int(payload.get("autoplay_seconds") or 6)
        except (TypeError, ValueError):
            autoplay = 6
        content = {
            "autoplay_seconds": max(0, min(60, autoplay)),
            "slides": [{
                "title": _text(item.get("title"), 220),
                "description": _text(item.get("description"), 900),
                "cta_label": _text(item.get("cta_label"), 140),
                "cta_href": _href(item.get("cta_href")),
                "scene": _enum(item.get("scene"), SCENES, "modules"),
                "enabled": _bool(item.get("enabled")),
            } for item in _items(payload, "slides", 8)],
        }
    elif section == "trust":
        content = {"cards": [_card(item) for item in _items(payload, "cards", 8)]}
    elif section in ("solutions", "quality"):
        content = {
            "title": _text(payload.get("title"), 260),
            "subtitle": _text(payload.get("subtitle"), 900),
            "cards": [_card(item) for item in _items(payload, "cards", 8)],
        }
    elif section == "stage":
        stages = []
        for item in _items(payload, "stages", 6):
            points = item.get("points")
            if not isinstance(points, list):
                points = []
            stages.append({
                "tab": _text(item.get("tab"), 120),
                "title": _text(item.get("title"), 220),
                "description": _text(item.get("description"), 900),
                "points": [_text(point, 220) for point in points[:6]
                           if _text(point, 220)],
                "icon": _enum(item.get("icon"), ICONS, "rocket"),
                "enabled": _bool(item.get("enabled")),
            })
        content = {
            "title": _text(payload.get("title"), 260),
            "subtitle": _text(payload.get("subtitle"), 900),
            "cta_label": _text(payload.get("cta_label"), 140),
            "cta_href": _href(payload.get("cta_href") or "#contact"),
            "stages": stages,
        }
    elif section == "testimonials":
        content = {
            "title": _text(payload.get("title"), 260),
            "subtitle": _text(payload.get("subtitle"), 900),
            "items": [{
                "text": _text(item.get("text"), 1200),
                "name": _text(item.get("name"), 140),
                "role": _text(item.get("role"), 180),
                "enabled": _bool(item.get("enabled")),
            } for item in _items(payload, "items", 12)],
        }
    elif section == "faq":
        content = {
            "eyebrow": _text(payload.get("eyebrow"), 180),
            "title": _text(payload.get("title"), 220),
            "subtitle": _text(payload.get("subtitle"), 900),
            "search_placeholder": _text(payload.get("search_placeholder"), 160),
            "category_all": _text(payload.get("category_all"), 120),
            "category_license": _text(payload.get("category_license"), 120),
            "category_support": _text(payload.get("category_support"), 120),
            "category_custom": _text(payload.get("category_custom"), 120),
            "help_title": _text(payload.get("help_title"), 180),
            "help_text": _text(payload.get("help_text"), 700),
            "items": [{
                "question": _text(item.get("question"), 300),
                "answer": _text(item.get("answer"), 2000),
                "category": _enum(item.get("category"), FAQ_CATEGORIES,
                                  "license"),
                "enabled": _bool(item.get("enabled")),
            } for item in _items(payload, "items", 30)],
        }
    elif section == "footer":
        content = {
            "about": _text(payload.get("about"), 900),
            "links_title": _text(payload.get("links_title"), 140),
            "services_title": _text(payload.get("services_title"), 140),
            "contact_title": _text(payload.get("contact_title"), 140),
            "contact_text": _text(payload.get("contact_text"), 900),
            "trust_1": _text(payload.get("trust_1"), 160),
            "trust_2": _text(payload.get("trust_2"), 160),
            "trust_note": _text(payload.get("trust_note"), 300),
            "rights": _text(payload.get("rights"), 220),
            "no_ai": _text(payload.get("no_ai"), 500),
            "quick_links": [_link(item)
                            for item in _items(payload, "quick_links", 10)],
            "service_links": [_link(item)
                              for item in _items(payload, "service_links", 10)],
        }
    else:  # pragma: no cover - router validates the section first
        content = {}
    content["updated_at"] = datetime.now(timezone.utc).replace(
        tzinfo=None).isoformat() + "Z"
    content["updated_by"] = actor_email
    return content


def _load(db: Session) -> dict:
    row = db.get(SystemSetting, SETTING_KEY)
    if row is None or not row.value:
        return {}
    try:
        data = json.loads(row.value)
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def _store(db: Session, data: dict) -> None:
    row = db.get(SystemSetting, SETTING_KEY)
    value = json.dumps(data, ensure_ascii=False)
    if row is None:
        db.add(SystemSetting(key=SETTING_KEY, value=value))
    else:
        row.value = value
    db.commit()


def _entry(data: dict, section: str, lang: str) -> dict:
    entry = (data.get(section) or {}).get(lang) or {}
    return {"published": entry.get("published"),
            "draft": entry.get("draft")}


def get_entry(db: Session, section: str, lang: str) -> dict:
    return _entry(_load(db), section, lang)


def get_published_sections(db: Session, lang: str) -> dict:
    data = _load(db)
    return {section: _entry(data, section, lang)["published"]
            for section in SECTIONS}


def save_draft(db: Session, section: str, lang: str, content: dict) -> dict:
    data = _load(db)
    entry = _entry(data, section, lang)
    entry["draft"] = content
    data.setdefault(section, {})[lang] = entry
    _store(db, data)
    return entry


def publish(db: Session, section: str, lang: str,
            content: dict | None, actor_email: str) -> dict | None:
    data = _load(db)
    entry = _entry(data, section, lang)
    to_publish = content if content is not None else entry["draft"]
    if not to_publish:
        return None
    to_publish = dict(to_publish)
    to_publish["updated_at"] = datetime.now(timezone.utc).replace(
        tzinfo=None).isoformat() + "Z"
    to_publish["updated_by"] = actor_email
    entry["published"] = to_publish
    entry["draft"] = None
    data.setdefault(section, {})[lang] = entry
    _store(db, data)
    return entry


def discard_draft(db: Session, section: str, lang: str) -> dict:
    data = _load(db)
    entry = _entry(data, section, lang)
    entry["draft"] = None
    data.setdefault(section, {})[lang] = entry
    _store(db, data)
    return entry


def reset(db: Session, section: str, lang: str) -> dict:
    data = _load(db)
    entry = {"published": None, "draft": None}
    data.setdefault(section, {})[lang] = entry
    _store(db, data)
    return entry
