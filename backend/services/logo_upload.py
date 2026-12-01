"""Logo file uploads (v3.0.20, item 5).

The logos used to be stored as base64 data URLs inside the text
settings logo_url / logo_url_light / logo_url_dark, capped at
200000 characters. Two things broke that:

* Settings.js imported ``Image`` from lucide-react, which shadowed
  the DOM ``Image`` inside that module — so the client-side
  downscale (``new Image()``) threw for EVERY upload and the catch
  fell back to the ORIGINAL file (up to 2 MB) as a data URL. Any
  detailed logo then exceeded the cap and the General save failed
  with "logo_url_light must be at most 200000 characters".
* A data URL that was ALREADY stored (legacy, or pasted into the
  text field) was re-PUT on every General save, so the save could
  never succeed again — there was no recovery path from the UI.

Logos are files now: the upload endpoint stores the image under
``backend/uploads/logos/`` (content-hash filename, downscaled to
192px with Pillow) and only the short ``/api/settings/logo/file/…``
path is stored in the database. Data URLs already in the database
keep rendering (backward compatible) and are migrated to files the
next time Settings saves them. The demo (static gh-pages hosting)
cannot serve uploaded files, so demo mode keeps data URLs.
"""

import hashlib
import io
import os
import re

from fastapi import HTTPException
from PIL import Image as PILImage

from services.settings import get_setting_default, update_setting

# The directory lives next to the code (untracked — see .gitignore);
# the installer's ``git reset --hard`` on --repair never touches it
# (no ``git clean``), so uploaded logos survive server updates.
LOGO_DIR = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "uploads", "logos")
)
LOGO_FIELDS = ("logo_url", "logo_url_light", "logo_url_dark")
LOGO_URL_PREFIX = "/api/settings/logo/file/"
LOGO_MAX_BYTES = 2 * 1024 * 1024
LOGO_MAX_DIMENSION = 192

# format -> (Pillow format, file extension, media type)
_LOGO_FORMATS = {
    "png": ("PNG", "png", "image/png"),
    "jpeg": ("JPEG", "jpg", "image/jpeg"),
    "webp": ("WEBP", "webp", "image/webp"),
}
_NAME_RE = re.compile(r"^([A-Za-z0-9_-]+)\.(png|jpe?g|webp)$")


def detect_logo_format(content: bytes):
    """Raster magic bytes (same check as the client): a real PNG/JPEG/
    WebP file, never an SVG (it can carry scripts) and never just an
    extension claim. Returns "png"/"jpeg"/"webp" or None."""
    if len(content) >= 2 and content[0] == 0x89 and content[1] == 0x50:
        return "png"
    if len(content) >= 2 and content[0] == 0xFF and content[1] == 0xD8:
        return "jpeg"
    if (
        len(content) >= 12
        and content[0:4] == b"RIFF"
        and content[8:12] == b"WEBP"
    ):
        return "webp"
    return None


def data_url_to_bytes(value: str):
    """Decode a ``data:image/{png,jpeg,webp};base64,…`` URL, or None
    when the value is not a logo data URL. Used to migrate stored
    data URLs to files."""
    if not isinstance(value, str) or not value.startswith("data:image/"):
        return None
    try:
        header, b64 = value.split(",", 1)
    except ValueError:
        return None
    if ";base64" not in header:
        return None
    import base64

    try:
        raw = base64.b64decode(b64, validate=True)
    except Exception:
        return None
    if detect_logo_format(raw) is None:
        return None
    return raw


def process_logo_bytes(content: bytes):
    """Validate + downscale one uploaded logo. Returns (format, bytes)
    of the file to store. Raises HTTPException(400) with a clear
    message on any bad input — never a raw validation error."""
    if not content:
        raise HTTPException(status_code=400, detail="Logo file is empty")
    if len(content) > LOGO_MAX_BYTES:
        raise HTTPException(
            status_code=400, detail="Logo is too large (max 2 MB)"
        )
    fmt = detect_logo_format(content)
    if fmt is None:
        raise HTTPException(
            status_code=400, detail="Logo must be a PNG, JPEG or WebP image"
        )
    try:
        img = PILImage.open(io.BytesIO(content))
        img.load()
    except Exception:
        raise HTTPException(
            status_code=400, detail="Could not read the logo image"
        ) from None
    # A logo is shown at ~40px in the header, so 192px is plenty.
    # The mode is preserved where it matters: PNG keeps its alpha
    # channel (transparency, no white background); JPEG has none.
    if fmt == "jpeg" and img.mode != "RGB":
        img = img.convert("RGB")
    elif fmt in ("png", "webp") and img.mode not in ("RGBA", "RGB"):
        img = img.convert("RGBA")
    if max(img.size) > LOGO_MAX_DIMENSION:
        img.thumbnail(
            (LOGO_MAX_DIMENSION, LOGO_MAX_DIMENSION), PILImage.LANCZOS
        )
    out = io.BytesIO()
    pil_format, _ext, _mime = _LOGO_FORMATS[fmt]
    save_kwargs = {}
    if fmt in ("jpeg", "webp"):
        save_kwargs["quality"] = 85
    if fmt == "png":
        save_kwargs["optimize"] = True
    img.save(out, pil_format, **save_kwargs)
    return fmt, out.getvalue()


def store_logo(db, field: str, content: bytes) -> str:
    """Store one uploaded logo file and point the setting at it.
    Returns the short URL path stored in the database. The previous
    file for the field is deleted best-effort (a missing file is not
    an error — the old value may have been a data URL or a remote
    URL, which simply stays untouched)."""
    fmt, final = process_logo_bytes(content)
    _pil_format, ext, _mime = _LOGO_FORMATS[fmt]
    digest = hashlib.sha256(final).hexdigest()[:16]
    filename = f"{field}-{digest}.{ext}"
    os.makedirs(LOGO_DIR, exist_ok=True)
    path = os.path.join(LOGO_DIR, filename)
    if not os.path.exists(path):
        with open(path, "wb") as fh:
            fh.write(final)
    old = get_setting_default(db, field, "")
    url = LOGO_URL_PREFIX + filename
    if old != url:
        update_setting(db, field, url)
    if old.startswith(LOGO_URL_PREFIX):
        old_name = old[len(LOGO_URL_PREFIX):]
        old_path = os.path.join(LOGO_DIR, old_name)
        if old_path != path:
            try:
                os.remove(old_path)
            except OSError:
                pass
    return url


def logo_file_path(name: str):
    """Resolve a stored logo filename to (path, media type), or raise
    404. The name is allow-listed and the resolved path must stay
    inside LOGO_DIR — no traversal, ever."""
    match = _NAME_RE.match(name or "")
    if not match:
        raise HTTPException(status_code=404, detail="Logo not found")
    ext = match.group(2).lower()
    fmt = "jpeg" if ext in ("jpg", "jpeg") else ext
    _pil_format, _ext, media_type = _LOGO_FORMATS[fmt]
    path = os.path.normpath(os.path.join(LOGO_DIR, name))
    if not path.startswith(LOGO_DIR + os.sep) or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Logo not found")
    return path, media_type
