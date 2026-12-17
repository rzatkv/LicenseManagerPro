"""Legal pages (حریم خصوصی / قوانین) service: storage + HTML sanitizer.

The two public legal pages (/privacy-policy, /terms-of-service) are
editable from /admin/magazine/privacy and /admin/magazine/terms.
Content is rich-text HTML authored in the admin editor, so it is
sanitized SERVER-SIDE on every save with a strict allowlist — the
stored HTML is the only thing the public page ever renders, and raw
scripts, event handlers, javascript: URLs, iframes, forms and
dangerous CSS can never survive a save.

Storage: one SystemSetting row (``legal_pages_v1``) holding JSON
``{kind: {lang: {"published": page|null, "draft": page|null}}}``
where page = {title, lead, meta, highlights: [[title, text], ...],
html, updated_at, updated_by}. No new table, so no migration on
existing installs. A missing entry means "never edited": the public
page falls back to the built-in seed copy shipped in the frontend,
and the editor seeds itself from that same copy.
"""
import html as html_lib
import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser

from sqlalchemy.orm import Session

from models import SystemSetting

SETTING_KEY = "legal_pages_v1"
KINDS = ("privacy", "terms")
LANGS = ("fa", "en")
MAX_HTML_CHARS = 800_000

# ---------------------------------------------------------------------------
# Sanitizer (allowlist)
# ---------------------------------------------------------------------------

_ALLOWED_TAGS = {
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i",
    "u", "s", "strike", "sub", "sup", "span", "div", "br", "hr",
    "ul", "ol", "li", "blockquote", "pre", "code", "a", "img",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "figure", "figcaption",
}
_VOID_TAGS = {"br", "hr", "img"}
# Containers whose CONTENT is dropped too, not just the tag.
_DROP_CONTENT_TAGS = {
    "script", "style", "iframe", "object", "embed", "form", "button",
    "input", "textarea", "select", "option", "svg", "math", "template",
    "noscript", "title", "head", "link", "meta", "base", "frame",
    "frameset", "applet", "audio", "video", "source", "track", "canvas",
}
# Per-tag attribute allowlist (style/dir handled for every tag).
_ALLOWED_ATTRS = {
    "a": {"href", "title", "target"},
    "img": {"src", "alt", "title", "width", "height"},
    "td": {"colspan", "rowspan"},
    "th": {"colspan", "rowspan", "scope"},
    "ol": {"start", "type"},
    "li": {"value"},
}
# CSS properties the editor may emit. Values are validated below;
# anything with url()/expression/javascript/position etc. is dropped.
_ALLOWED_STYLE_PROPS = {
    "color", "background-color", "font-size", "font-family",
    "font-weight", "font-style", "text-align", "text-decoration",
    "text-decoration-line", "line-height", "letter-spacing",
    "margin-inline-start", "margin-inline-end", "margin-left",
    "margin-right", "padding-inline-start", "padding-inline-end",
    "direction", "vertical-align", "width", "max-width",
}
_SAFE_STYLE_VALUE_RE = re.compile(
    r"^[a-zA-Z0-9\s#.,%()\-_'\"]+$")
_HREF_RE = re.compile(
    r"^(https?://[^\s\"'<>]+|mailto:[^\s\"'<>]+|tel:\+?[0-9\s\-()]+"
    r"|/(?![/\\])[^\s\"'<>]*|#[^\s\"'<>]*)$", re.IGNORECASE)
_IMG_SRC_RE = re.compile(
    r"^(https://[^\s\"'<>]+|/(?![/\\])[^\s\"'<>]*"
    r"|data:image/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+)$",
    re.IGNORECASE)
_NUMBER_RE = re.compile(r"^\d{1,4}$")
_DIMENSION_RE = re.compile(r"^\d{1,4}(?:px|%)?$")


def _clean_style(raw: str) -> str:
    kept = []
    for declaration in str(raw or "").split(";"):
        if ":" not in declaration:
            continue
        prop, value = declaration.split(":", 1)
        prop = prop.strip().lower()
        value = value.strip()
        if prop not in _ALLOWED_STYLE_PROPS or not value:
            continue
        lowered = value.lower()
        if ("url(" in lowered or "expression" in lowered
                or "javascript" in lowered or "behavior" in lowered
                or "!" in value or "\\" in value or "<" in value
                or ">" in value or not _SAFE_STYLE_VALUE_RE.match(value)):
            continue
        if prop == "font-size" and not re.match(
                r"^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$", value):
            continue
        if prop in ("color", "background-color") and not re.match(
                r"^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%]+\)|[a-zA-Z]+)$",
                value):
            continue
        if prop == "text-align" and value not in (
                "left", "right", "center", "justify", "start", "end"):
            continue
        if prop == "direction" and value not in ("rtl", "ltr"):
            continue
        kept.append(f"{prop}: {value}")
    return "; ".join(kept)


def _clean_attrs(tag: str, attrs) -> str:
    allowed = _ALLOWED_ATTRS.get(tag, set())
    out = []
    seen = set()
    href = None
    target_blank = False
    for name, value in attrs:
        name = (name or "").lower()
        value = "" if value is None else str(value)
        if name in seen:
            continue
        seen.add(name)
        if name.startswith("on") or name in ("id", "class", "name"):
            continue
        if name == "style":
            cleaned = _clean_style(value)
            if cleaned:
                out.append(f'style="{html_lib.escape(cleaned, quote=True)}"')
            continue
        if name == "dir":
            if value in ("rtl", "ltr", "auto"):
                out.append(f'dir="{value}"')
            continue
        if name not in allowed:
            continue
        if tag == "a" and name == "href":
            candidate = value.strip()
            # Browsers strip tabs/newlines inside URLs; do the same
            # before validating so "java\tscript:" cannot slip past.
            candidate = re.sub(r"[\x00-\x20]+", "", candidate)
            if _HREF_RE.match(candidate):
                href = candidate
                out.append(
                    f'href="{html_lib.escape(candidate, quote=True)}"')
            continue
        if tag == "a" and name == "target":
            if value == "_blank":
                target_blank = True
                out.append('target="_blank"')
            continue
        if tag == "img" and name == "src":
            candidate = re.sub(r"[\x00-\x20]+", "", value.strip())
            if _IMG_SRC_RE.match(candidate):
                out.append(
                    f'src="{html_lib.escape(candidate, quote=True)}"')
            continue
        if name in ("colspan", "rowspan", "start", "value"):
            if _NUMBER_RE.match(value.strip()):
                out.append(f'{name}="{value.strip()}"')
            continue
        if name in ("width", "height"):
            if _DIMENSION_RE.match(value.strip()):
                out.append(f'{name}="{value.strip()}"')
            continue
        if name == "type" and tag == "ol":
            if value in ("1", "a", "A", "i", "I"):
                out.append(f'type="{value}"')
            continue
        if name == "scope" and value in ("col", "row"):
            out.append(f'scope="{value}"')
            continue
        # title / alt: plain text attribute.
        out.append(f'{name}="{html_lib.escape(value[:500], quote=True)}"')
    if tag == "a" and href is not None:
        # External links never get window.opener; internal ones too.
        out.append('rel="noopener noreferrer"')
    elif tag == "a" and target_blank:
        out.append('rel="noopener noreferrer"')
    return (" " + " ".join(out)) if out else ""


class _Sanitizer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.stack = []
        self.drop_depth = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if self.drop_depth:
            if tag in _DROP_CONTENT_TAGS:
                self.drop_depth += 1
            return
        if tag in _DROP_CONTENT_TAGS:
            if tag not in ("meta", "link", "base", "input", "source",
                           "track", "embed", "frame"):
                self.drop_depth = 1
            return
        if tag not in _ALLOWED_TAGS:
            return  # unwrap: keep the text, drop the tag
        self.parts.append(f"<{tag}{_clean_attrs(tag, attrs)}>")
        if tag not in _VOID_TAGS:
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        tag = tag.lower()
        if self.drop_depth or tag in _DROP_CONTENT_TAGS:
            return
        if tag in _ALLOWED_TAGS:
            self.parts.append(f"<{tag}{_clean_attrs(tag, attrs)}>")
            if tag not in _VOID_TAGS:
                self.parts.append(f"</{tag}>")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.drop_depth:
            if tag in _DROP_CONTENT_TAGS:
                self.drop_depth -= 1
            return
        if tag not in _ALLOWED_TAGS or tag in _VOID_TAGS:
            return
        if tag not in self.stack:
            return
        # Close everything opened inside it first (fixes bad nesting).
        while self.stack:
            open_tag = self.stack.pop()
            self.parts.append(f"</{open_tag}>")
            if open_tag == tag:
                break

    def handle_data(self, data):
        if not self.drop_depth:
            self.parts.append(html_lib.escape(data))

    # Comments, doctypes and processing instructions are dropped
    # (default no-op handlers), so conditional-comment tricks die here.

    def result(self) -> str:
        while self.stack:
            self.parts.append(f"</{self.stack.pop()}>")
        return "".join(self.parts).strip()


def sanitize_html(raw: str) -> str:
    """Allowlist-sanitize editor HTML. Never raises on bad markup."""
    parser = _Sanitizer()
    try:
        parser.feed(str(raw or "")[:MAX_HTML_CHARS])
        parser.close()
    except Exception:  # pragma: no cover - HTMLParser is forgiving
        return ""
    return parser.result()


def strip_tags(raw: str) -> str:
    """Plain-text fields (title/lead/meta/highlights): no markup."""
    text = re.sub(r"<[^>]*>", " ", str(raw or ""))
    return re.sub(r"\s+", " ", html_lib.unescape(text)).strip()


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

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


def _entry(data: dict, kind: str, lang: str) -> dict:
    entry = (data.get(kind) or {}).get(lang) or {}
    return {
        "published": entry.get("published"),
        "draft": entry.get("draft"),
    }


def get_entry(db: Session, kind: str, lang: str) -> dict:
    return _entry(_load(db), kind, lang)


def get_published(db: Session, kind: str, lang: str):
    return _entry(_load(db), kind, lang)["published"]


def clean_page(payload: dict, actor_email: str) -> dict:
    """Validate + sanitize one page payload into its stored shape."""
    highlights = []
    for item in (payload.get("highlights") or [])[:3]:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            title, text = strip_tags(item[0])[:120], strip_tags(item[1])[:500]
        elif isinstance(item, dict):
            title = strip_tags(item.get("title"))[:120]
            text = strip_tags(item.get("text"))[:500]
        else:
            continue
        if title or text:
            highlights.append([title, text])
    return {
        "title": strip_tags(payload.get("title"))[:200],
        "lead": strip_tags(payload.get("lead"))[:2000],
        "meta": strip_tags(payload.get("meta"))[:500],
        "highlights": highlights,
        "html": sanitize_html(payload.get("html") or ""),
        "updated_at": datetime.now(timezone.utc).replace(
            tzinfo=None).isoformat() + "Z",
        "updated_by": actor_email,
    }


def save_draft(db: Session, kind: str, lang: str, page: dict) -> dict:
    data = _load(db)
    entry = _entry(data, kind, lang)
    entry["draft"] = page
    data.setdefault(kind, {})[lang] = entry
    _store(db, data)
    return entry


def publish(db: Session, kind: str, lang: str, page: dict | None,
            actor_email: str) -> dict | None:
    """Publish `page` (save+publish) or the stored draft when None.
    Returns the new entry, or None when there is nothing to publish."""
    data = _load(db)
    entry = _entry(data, kind, lang)
    to_publish = page if page is not None else entry["draft"]
    if not to_publish:
        return None
    to_publish = dict(to_publish)
    to_publish["updated_at"] = datetime.now(timezone.utc).replace(
        tzinfo=None).isoformat() + "Z"
    to_publish["updated_by"] = actor_email
    entry["published"] = to_publish
    entry["draft"] = None
    data.setdefault(kind, {})[lang] = entry
    _store(db, data)
    return entry


def discard_draft(db: Session, kind: str, lang: str) -> dict:
    data = _load(db)
    entry = _entry(data, kind, lang)
    entry["draft"] = None
    data.setdefault(kind, {})[lang] = entry
    _store(db, data)
    return entry


def reset(db: Session, kind: str, lang: str) -> dict:
    """Clear published + draft: the public page returns to the
    built-in seed copy."""
    data = _load(db)
    entry = {"published": None, "draft": None}
    data.setdefault(kind, {})[lang] = entry
    _store(db, data)
    return entry
