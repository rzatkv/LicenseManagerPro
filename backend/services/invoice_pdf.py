"""Official/general/proforma invoice PDF (Ertebanet-style layout).

Original implementation modelled on the «پیش فاکتور فروش و خدمات» /
صورتحساب form: header with serial + Shamsi date, seller block, buyer
block, items table, «جمع موارد صورتحساب» totals, amount in words,
notes/validity, signature + stamp. B Nazanin is embedded
(base64 in backend/assets/invoice_fonts.py — see its docstring for
provenance; decoded to a cache file at runtime);
Persian shaping via arabic-reshaper + python-bidi.
"""
import base64
import hashlib
import io
import os
import tempfile

from services import jalali
from services.finance import invoice_dict
from services.settings import get_setting_default


def _font_file(filename, b64):
    """Decode a base64-embedded font to a cache file (reportlab needs
    a path). Written only when missing/changed; byte-identical."""
    raw = base64.b64decode(b64)
    cache_dir = os.path.join(tempfile.gettempdir(), "lmp-invoice-fonts")
    os.makedirs(cache_dir, exist_ok=True)
    path = os.path.join(cache_dir, filename)
    try:
        with open(path, "rb") as fh:
            if hashlib.sha256(fh.read()).digest() == \
                    hashlib.sha256(raw).digest():
                return path
    except OSError:
        pass
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "wb") as fh:
        fh.write(raw)
    os.replace(tmp, path)
    return path
_TITLES = {
    "proforma": "پیش فاکتور فروش و خدمات",
    "general": "صورتحساب فروش و خدمات",
    "official": "صورتحساب رسمی فروش و خدمات",
}
_CURRENCY_FA = {"toman": "تومان", "rial": "ریال"}


def _shape(text):
    if text is None:
        return ""
    text = str(text)
    try:
        import arabic_reshaper
        from bidi.algorithm import get_display
        return get_display(arabic_reshaper.reshape(text))
    except Exception:  # noqa: BLE001 - shaping libs are pinned deps
        return text


# --- Logo/image resolution -------------------------------------------------
# The stored logo_url is usually NOT a data URL any more: uploads live
# as files behind /api/settings/logo/file/<name> (services/logo_upload)
# and the factory default is the relative "./logo.svg". The PDF must
# resolve both to bytes (and rasterise SVG, which reportlab cannot
# embed) or the official invoice silently ships without the site logo.

_DEFAULT_LOGO_SVG = b"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="lmp-g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#C1165E"/>
      <stop offset="0.45" stop-color="#E56B8F"/>
      <stop offset="0.75" stop-color="#6D5DF6"/>
      <stop offset="1" stop-color="#7B6CFF"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#lmp-g)"/>
  <g fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="24" cy="24" r="8.5"/>
    <path d="M30.5 30.5 L46 46"/>
    <path d="M38 38 L43 33"/>
    <path d="M42.5 42.5 L47.5 37.5"/>
  </g>
</svg>"""


def _default_logo_bytes():
    """The factory logo.svg from the frontend tree when present
    (repo checkout or built out/), else the embedded copy above —
    the PDF header must never depend on the deployment layout."""
    here = os.path.dirname(os.path.abspath(__file__))
    for rel in (("../../frontend/public/logo.svg",),
                ("../../frontend/out/logo.svg",),
                ("../static/logo.svg",)):
        path = os.path.normpath(os.path.join(here, *rel))
        try:
            with open(path, "rb") as fh:
                return fh.read()
        except OSError:
            continue
    return _DEFAULT_LOGO_SVG


def _image_bytes(value):
    """Resolve a stored image setting to raw bytes, or None.

    Handles data: URLs, uploaded-logo paths
    (/api/settings/logo/file/<name> — resolved through the same
    allow-listed logo_upload helper that serves them, so no path
    traversal), and the default "./logo.svg". Remote http(s) URLs are
    never fetched (SSRF); anything else is None."""
    if not value:
        return None
    value = str(value).strip()
    if value.startswith("data:image/"):
        try:
            header, payload = value.split(",", 1)
            if ";base64" in header:
                return base64.b64decode(payload)
            from urllib.parse import unquote
            return unquote(payload).encode("utf-8")
        except Exception:  # noqa: BLE001 - a bad image must not break the PDF
            return None
    if value.startswith("/api/settings/logo/file/"):
        name = value[len("/api/settings/logo/file/"):].split("?", 1)[0]
        try:
            from services.logo_upload import logo_file_path
            path, _media = logo_file_path(name)
            with open(path, "rb") as fh:
                return fh.read()
        except Exception:  # noqa: BLE001 - missing logo -> default fallback
            return None
    if value in ("./logo.svg", "logo.svg", "/logo.svg"):
        return _default_logo_bytes()
    return None


_NAMED_COLORS = {
    "white": (255, 255, 255), "black": (0, 0, 0), "red": (255, 0, 0),
    "green": (0, 128, 0), "blue": (0, 0, 255), "gray": (128, 128, 128),
    "grey": (128, 128, 128), "transparent": None, "none": None,
}


def _parse_color(text):
    if text is None:
        return None
    text = str(text).strip().lower()
    if text in _NAMED_COLORS:
        return _NAMED_COLORS[text]
    if text.startswith("#"):
        hexpart = text[1:]
        try:
            if len(hexpart) == 3:
                return tuple(int(c * 2, 16) for c in hexpart)
            if len(hexpart) >= 6:
                return tuple(int(hexpart[i:i + 2], 16) for i in (0, 2, 4))
        except ValueError:
            return None
    if text.startswith("rgb"):
        import re
        parts = re.findall(r"[\d.]+%?", text)
        if len(parts) >= 3:
            out = []
            for part in parts[:3]:
                if part.endswith("%"):
                    out.append(round(float(part[:-1]) * 255 / 100))
                else:
                    out.append(int(float(part)))
            return tuple(out)
    return None


def _svg_path_points(d):
    """Parse an SVG path `d` into polylines (curves sampled).
    Supports M/L/H/V/C/S/Q/T/A/Z, absolute + relative; arcs degrade
    to their end point (logos rarely rely on exact arc geometry)."""
    import re
    tokens = re.findall(
        r"[MLHVCSQTAZmlhvcsqtaz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?",
        d or "")
    lines, current, pos, start, cmd, prev_ctrl = [], [], (0.0, 0.0), None, None, None
    i = 0

    def num():
        nonlocal i
        value = float(tokens[i])
        i += 1
        return value

    def flush():
        nonlocal current
        if len(current) > 1:
            lines.append(current)
        current = []

    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
            if cmd in "Zz":
                if start is not None and current:
                    current.append(start)
                    pos = start
                flush()
                cmd = None
                continue
        if cmd is None:
            break
        rel = cmd.islower()
        op = cmd.upper()
        if op == "M":
            x, y = num(), num()
            if rel:
                x, y = pos[0] + x, pos[1] + y
            flush()
            pos = start = (x, y)
            current = [pos]
            cmd = "l" if rel else "L"
        elif op == "L":
            x, y = num(), num()
            if rel:
                x, y = pos[0] + x, pos[1] + y
            pos = (x, y)
            current.append(pos)
        elif op == "H":
            x = num()
            pos = (pos[0] + x if rel else x, pos[1])
            current.append(pos)
        elif op == "V":
            y = num()
            pos = (pos[0], pos[1] + y if rel else y)
            current.append(pos)
        elif op in ("C", "S"):
            if op == "C":
                c1 = (num(), num())
                if rel:
                    c1 = (pos[0] + c1[0], pos[1] + c1[1])
            else:
                c1 = (2 * pos[0] - prev_ctrl[0], 2 * pos[1] - prev_ctrl[1]) \
                    if prev_ctrl else pos
            c2 = (num(), num())
            end = (num(), num())
            if rel:
                c2 = (pos[0] + c2[0], pos[1] + c2[1])
                end = (pos[0] + end[0], pos[1] + end[1])
            p0 = pos
            for step in range(1, 21):
                t = step / 20
                mt = 1 - t
                current.append((
                    mt ** 3 * p0[0] + 3 * mt ** 2 * t * c1[0]
                    + 3 * mt * t ** 2 * c2[0] + t ** 3 * end[0],
                    mt ** 3 * p0[1] + 3 * mt ** 2 * t * c1[1]
                    + 3 * mt * t ** 2 * c2[1] + t ** 3 * end[1]))
            prev_ctrl, pos = c2, end
            continue
        elif op in ("Q", "T"):
            if op == "Q":
                ctrl = (num(), num())
                if rel:
                    ctrl = (pos[0] + ctrl[0], pos[1] + ctrl[1])
            else:
                ctrl = (2 * pos[0] - prev_ctrl[0],
                        2 * pos[1] - prev_ctrl[1]) if prev_ctrl else pos
            end = (num(), num())
            if rel:
                end = (pos[0] + end[0], pos[1] + end[1])
            p0 = pos
            for step in range(1, 21):
                t = step / 20
                mt = 1 - t
                current.append((
                    mt ** 2 * p0[0] + 2 * mt * t * ctrl[0] + t ** 2 * end[0],
                    mt ** 2 * p0[1] + 2 * mt * t * ctrl[1] + t ** 2 * end[1]))
            prev_ctrl, pos = ctrl, end
            continue
        elif op == "A":
            num(); num(); num(); num(); num()
            x, y = num(), num()
            if rel:
                x, y = pos[0] + x, pos[1] + y
            pos = (x, y)
            current.append(pos)
        else:
            break
        prev_ctrl = None
    flush()
    return lines


def _svg_to_png(raw, size=256):
    """Rasterise a (validated) SVG logo to PNG bytes with Pillow.

    reportlab cannot embed SVG and no SVG renderer is a dependency,
    so this covers the shape vocabulary logos actually use: rect
    (rounded), circle, ellipse, line, polyline, polygon, path,
    groups with inherited fill/stroke, translate/scale/rotate/matrix
    transforms, solid + linear-gradient fills. Anything unsupported
    is skipped, never fatal; a scripted/malformed SVG is rejected by
    the same validate_svg() that guards logo uploads."""
    import math
    import re
    import xml.etree.ElementTree as ET

    from PIL import Image as PILImage, ImageDraw

    from services.logo_upload import validate_svg
    validate_svg(raw)
    root = ET.fromstring(raw)

    def local(tag):
        return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""

    view_box = [float(v) for v in re.split(r"[\s,]+", (root.get("viewBox") or "").strip()) if v]
    if len(view_box) == 4 and view_box[2] > 0 and view_box[3] > 0:
        min_x, min_y, vb_w, vb_h = view_box
    else:
        min_x = min_y = 0.0
        vb_w = float(re.sub(r"[^0-9.]", "", root.get("width") or "") or 64)
        vb_h = float(re.sub(r"[^0-9.]", "", root.get("height") or "") or vb_w)
    scale = size / max(vb_w, vb_h)
    width = max(1, round(vb_w * scale))
    height = max(1, round(vb_h * scale))
    ss = 2  # supersample, downscale at the end for smooth edges
    img = PILImage.new("RGBA", (width * ss, height * ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    gradients = {}
    for el in root.iter():
        if local(el.tag) == "linearGradient" and el.get("id"):
            stops = []
            for stop in el:
                if local(stop.tag) != "stop":
                    continue
                style = dict(
                    part.split(":", 1) for part in
                    (stop.get("style") or "").split(";") if ":" in part)
                color = _parse_color(
                    stop.get("stop-color") or style.get("stop-color"))
                offset = stop.get("offset") or "0"
                offset = float(offset.rstrip("%")) / (100 if "%" in offset else 1)
                if color:
                    stops.append((min(max(offset, 0), 1), color))
            if stops:
                gradients[el.get("id")] = {
                    "x1": float(el.get("x1") or 0), "y1": float(el.get("y1") or 0),
                    "x2": float(el.get("x2") if el.get("x2") is not None else 1),
                    "y2": float(el.get("y2") or 0),
                    "stops": sorted(stops),
                }

    def gradient_image(grad, bbox):
        x0, y0, x1, y1 = bbox
        w, h = max(1, int(x1 - x0)), max(1, int(y1 - y0))
        gx1, gy1 = grad["x1"] * w, grad["y1"] * h
        gx2, gy2 = grad["x2"] * w, grad["y2"] * h
        dx, dy = gx2 - gx1, gy2 - gy1
        denom = dx * dx + dy * dy or 1.0
        stops = grad["stops"]
        grad_img = PILImage.new("RGBA", (w, h))
        pixels = grad_img.load()
        for py in range(h):
            for px in range(w):
                t = ((px - gx1) * dx + (py - gy1) * dy) / denom
                t = min(max(t, 0.0), 1.0)
                color = stops[-1][1]
                for (o1, c1), (o2, c2) in zip(stops, stops[1:]):
                    if o1 <= t <= o2:
                        f = 0 if o2 == o1 else (t - o1) / (o2 - o1)
                        color = tuple(round(c1[i] + (c2[i] - c1[i]) * f)
                                      for i in range(3))
                        break
                else:
                    if t < stops[0][0]:
                        color = stops[0][1]
                pixels[px, py] = color + (255,)
        return grad_img

    def fill_shape(points, fill, bbox=None, rounded=None):
        """Fill a polygon/rounded-rect with a solid colour or gradient."""
        if fill is None:
            return
        if isinstance(fill, dict):  # gradient: mask + composite
            mask = PILImage.new("L", img.size, 0)
            mdraw = ImageDraw.Draw(mask)
            if rounded:
                mdraw.rounded_rectangle(rounded[0], radius=rounded[1], fill=255)
            else:
                mdraw.polygon(points, fill=255)
            box = bbox or mask.getbbox()
            if not box:
                return
            grad_img = gradient_image(fill, box)
            img.paste(grad_img, (int(box[0]), int(box[1])),
                      mask.crop((int(box[0]), int(box[1]),
                                 int(box[0]) + grad_img.width,
                                 int(box[1]) + grad_img.height)))
            return
        if rounded:
            draw.rounded_rectangle(rounded[0], radius=rounded[1],
                                   fill=fill + (255,))
        else:
            draw.polygon(points, fill=fill + (255,))

    def parse_transform(text, matrix):
        # matrix = (a, b, c, d, e, f): x' = a*x + c*y + e, y' = b*x + d*y + f
        def compose(m, n):
            return (m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
                    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
                    m[0] * n[4] + m[2] * n[5] + m[4],
                    m[1] * n[4] + m[3] * n[5] + m[5])
        for name, args in re.findall(r"(\w+)\(([^)]*)\)", text or ""):
            vals = [float(v) for v in re.split(r"[\s,]+", args.strip()) if v]
            if name == "translate" and vals:
                step = (1, 0, 0, 1, vals[0], vals[1] if len(vals) > 1 else 0)
            elif name == "scale" and vals:
                step = (vals[0], 0, 0, vals[1] if len(vals) > 1 else vals[0], 0, 0)
            elif name == "rotate" and vals:
                angle = math.radians(vals[0])
                cos_a, sin_a = math.cos(angle), math.sin(angle)
                step = (cos_a, sin_a, -sin_a, cos_a, 0, 0)
                if len(vals) >= 3:
                    step = compose(compose((1, 0, 0, 1, vals[1], vals[2]), step),
                                   (1, 0, 0, 1, -vals[1], -vals[2]))
            elif name == "matrix" and len(vals) == 6:
                step = tuple(vals)
            else:
                continue
            matrix = compose(matrix, step)
        return matrix

    def walk(el, ctx, matrix):
        name = local(el.tag)
        if name in ("defs", "linearGradient", "stop", "title", "desc"):
            return
        ctx = dict(ctx)
        style = dict(part.split(":", 1) for part in
                     (el.get("style") or "").split(";") if ":" in part)
        for key in ("fill", "stroke", "stroke-width", "opacity",
                    "fill-opacity", "stroke-opacity"):
            value = el.get(key) or style.get(key)
            if value is not None:
                ctx[key] = str(value).strip()
        matrix = parse_transform(el.get("transform"), matrix)

        def pt(x, y):
            return ((matrix[0] * x + matrix[2] * y + matrix[4] - min_x)
                    * scale * ss,
                    (matrix[1] * x + matrix[3] * y + matrix[5] - min_y)
                    * scale * ss)

        def num(attr, default=0.0):
            try:
                return float(re.sub(r"[^0-9.eE+-]", "", el.get(attr) or ""))
            except ValueError:
                return default

        def paint(value):
            if value is None or value == "none":
                return None
            match = re.match(r"url\(#([^)]+)\)", value)
            if match:
                return gradients.get(match.group(1))
            return _parse_color(value)

        fill = paint(ctx.get("fill", "black"))
        stroke = paint(ctx.get("stroke"))
        if isinstance(stroke, dict):
            stroke = stroke["stops"][0][1]
        stroke_width = max(1, round(float(ctx.get("stroke-width") or 1)
                                     * scale * ss
                                     * math.hypot(matrix[0], matrix[1])))

        def stroke_lines(lines, close=False):
            if stroke is None:
                return
            for line in lines:
                pts = [pt(x, y) for x, y in line]
                if close and pts and pts[0] != pts[-1]:
                    pts.append(pts[0])
                if len(pts) > 1:
                    draw.line(pts, fill=stroke + (255,),
                              width=stroke_width, joint="curve")
                    # Round caps/joins: a filled disc at every vertex.
                    r = stroke_width / 2
                    for px, py in pts:
                        draw.ellipse([px - r, py - r, px + r, py + r],
                                     fill=stroke + (255,))

        if name == "rect":
            x, y = num("x"), num("y")
            w, h = num("width"), num("height")
            rx = num("rx", num("ry"))
            corners = [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)]
            xs = [c[0] for c in corners]
            ys = [c[1] for c in corners]
            box = [min(xs), min(ys), max(xs), max(ys)]
            if rx > 0:
                fill_shape(None, fill, bbox=box,
                           rounded=(box, rx * scale * ss))
                if stroke is not None:
                    draw.rounded_rectangle(box, radius=rx * scale * ss,
                                           outline=stroke + (255,),
                                           width=stroke_width)
            else:
                fill_shape(corners, fill, bbox=box)
                stroke_lines([[(x, y), (x + w, y), (x + w, y + h), (x, y + h)]],
                             close=True)
        elif name in ("circle", "ellipse"):
            cx, cy = num("cx"), num("cy")
            rx = num("r") if name == "circle" else num("rx")
            ry = num("r") if name == "circle" else num("ry")
            pts = [(cx + rx * math.cos(a), cy + ry * math.sin(a))
                   for a in [i * math.pi / 36 for i in range(72)]]
            fill_shape([pt(x, y) for x, y in pts], fill)
            stroke_lines([pts], close=True)
        elif name == "line":
            stroke_lines([[(num("x1"), num("y1")), (num("x2"), num("y2"))]])
        elif name in ("polyline", "polygon"):
            vals = [float(v) for v in re.split(
                r"[\s,]+", (el.get("points") or "").strip()) if v]
            pts = list(zip(vals[0::2], vals[1::2]))
            if name == "polygon":
                fill_shape([pt(x, y) for x, y in pts], fill)
            stroke_lines([pts], close=(name == "polygon"))
        elif name == "path":
            lines = _svg_path_points(el.get("d") or "")
            for line in lines:
                if fill is not None and len(line) > 2:
                    fill_shape([pt(x, y) for x, y in line], fill)
            stroke_lines(lines)
        for child in el:
            walk(child, ctx, matrix)

    walk(root, {}, (1, 0, 0, 1, 0, 0))
    if img.getbbox() is None:
        return None
    img = img.resize((width, height), PILImage.LANCZOS)
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def _image(value):
    """A PNG BytesIO for a stored image setting (data URL,
    uploaded-logo path, or the default logo.svg), or None. Raster
    formats are normalised to PNG via Pillow (WebP included); SVG is
    rasterised by _svg_to_png. A bad image never breaks the PDF."""
    raw = _image_bytes(value)
    if not raw:
        return None
    try:
        stripped = raw.lstrip(b"\xef\xbb\xbf \t\r\n")
        if stripped.startswith(b"<svg") or (
                stripped.startswith(b"<?xml") and b"<svg" in stripped[:1024]):
            raw = _svg_to_png(raw)
            if not raw:
                return None
            return io.BytesIO(raw)
        from PIL import Image as PILImage
        with PILImage.open(io.BytesIO(raw)) as probe:
            probe.load()
            if probe.format == "PNG":
                return io.BytesIO(raw)
            converted = probe.convert("RGBA")
            out = io.BytesIO()
            converted.save(out, "PNG")
            return io.BytesIO(out.getvalue())
    except Exception:  # noqa: BLE001 - a bad image must not break the PDF
        return None


def _site_logo(db):
    """The site logo for the invoice header: logo_url, else the
    light/dark variants, else the factory default — so the official
    PDF always shows a logo, exactly like the panel header."""
    for key in ("logo_url", "logo_url_light", "logo_url_dark"):
        value = get_setting_default(db, key, "")
        if value:
            reader = _image(value)
            if reader is not None:
                return reader
    return _image("./logo.svg")



def render_invoice_pdf(db, invoice):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import (
        Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
    )
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.enums import TA_CENTER, TA_RIGHT

    from assets.invoice_fonts import BNAZANIN_TTF_B64, DEJAVUSANS_TTF_B64
    if "BNazanin" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(
            "BNazanin", _font_file("BNazanin.ttf", BNAZANIN_TTF_B64)))
    if "DejaVuSans" not in pdfmetrics.getRegisteredFontNames():
        # B Nazanin has no Latin glyphs; DejaVu covers Latin runs.
        pdfmetrics.registerFont(TTFont(
            "DejaVuSans",
            _font_file("DejaVuSans.ttf", DEJAVUSANS_TTF_B64)))
    data = invoice_dict(invoice)
    currency = _CURRENCY_FA.get(data["currency"], data["currency"])
    seller, buyer = data["seller"], data["buyer"]

    def style(name, size, align=TA_RIGHT, leading=None):
        return ParagraphStyle(name, fontName="BNazanin", fontSize=size,
                              leading=leading or size * 1.5, alignment=align)

    def p(text, size=11, align=TA_RIGHT):
        import re
        shaped = _shape(str(text).replace("—", "-"))
        shaped = re.sub(
            r"[A-Za-z][A-Za-z0-9 .+\-]*",
            lambda m: (f'<font name="DejaVuSans" '
                       f'size="{max(size - 2, 6)}">{m.group(0)}</font>'),
            shaped)
        return Paragraph(shaped, style(f"s{size}{align}", size, align))

    def money(value):
        # B Nazanin lacks the U+066C thousands separator; comma renders.
        return jalali.fa_number(value).replace("٬", ",")

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4,
                            rightMargin=12 * mm, leftMargin=12 * mm,
                            topMargin=10 * mm, bottomMargin=10 * mm,
                            title=data["serial"])
    width = A4[0] - 24 * mm
    story = []
    grid = TableStyle([
        ("FONTNAME", (0, 0), (-1, -1), "BNazanin"),
        ("GRID", (0, 0), (-1, -1), 0.6, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
    ])

    # Header: logo + title + serial/date.
    def fit(image_bytes, box_w, box_h):
        from PIL import Image as PILImage
        with PILImage.open(image_bytes) as probe:
            img_w, img_h = probe.size
        image_bytes.seek(0)
        ratio = min(box_w / img_w, box_h / img_h) if img_w and img_h else 1
        return Image(image_bytes, width=img_w * ratio, height=img_h * ratio)

    logo = _site_logo(db)
    logo_cell = fit(logo, 22 * mm, 22 * mm) if logo is not None else p("", 11)
    header = Table([
        [p(f"شماره سریال: {jalali.fa_digits(data['number'])}", 12),
         p(_TITLES.get(data["kind"], _TITLES["general"]), 17, TA_CENTER),
         logo_cell],
        [p(f"تاریخ: {jalali.fa_digits(jalali.format_jalali(invoice.created_at))}", 12),
         p("", 11), p("", 11)],
    ], colWidths=[width * 0.28, width * 0.5, width * 0.22])
    header.setStyle(grid)
    story.append(header)
    story.append(Spacer(1, 3 * mm))

    def party_block(title, party, is_seller=False):
        rows = [[p(title, 13, TA_CENTER)]]
        block = Table(rows, colWidths=[width])
        block.setStyle(grid)
        story.append(block)
        lines = [
            [p(f"شماره ثبت: {jalali.fa_digits(party.get('register_number') or '—')}"),
             p(f"شماره اقتصادی: {jalali.fa_digits(party.get('economic_code') or '—')}"),
             p(f"نام شخص حقیقی / حقوقی: {party.get('name') or '—'}")],
            [p(f"شهر: {party.get('city') or '—'}"),
             p(f"کد پستی (۱۰ رقمی): {jalali.fa_digits(party.get('postal_code') or '—')}"),
             p(f"نشانی: استان: {party.get('province') or '—'}، "
               f"شهرستان: {party.get('county') or '—'}")],
            [p(f"تلفن: {jalali.fa_digits(party.get('phone') or '—')}"),
             p(f"شناسه ملی: {jalali.fa_digits(party.get('national_id') or '—')}"),
             p(f"نشانی کامل: {party.get('address') or '—'}")],
        ]
        table = Table(lines, colWidths=[width * 0.24, width * 0.34, width * 0.42])
        table.setStyle(grid)
        story.append(table)
        story.append(Spacer(1, 3 * mm))

    party_block("مشخصات فروشنده", seller, is_seller=True)
    party_block("مشخصات خریدار", buyer)

    title = Table([[p("مشخصات کالا یا خدمات", 13, TA_CENTER)]],
                  colWidths=[width])
    title.setStyle(grid)
    story.append(title)

    head = [p(f"جمع مبلغ ({currency})", 10, TA_CENTER),
            p(f"مالیات بر ارزش افزوده ({currency})", 10, TA_CENTER),
            p(f"مبلغ پس از تخفیف ({currency})", 10, TA_CENTER),
            p(f"مبلغ تخفیف ({currency})", 10, TA_CENTER),
            p(f"مبلغ کل ({currency})", 10, TA_CENTER),
            p(f"مبلغ واحد ({currency})", 10, TA_CENTER),
            p("تعداد", 10, TA_CENTER),
            p("شرح کالا یا خدمات", 10, TA_CENTER),
            p("ردیف", 10, TA_CENTER)]
    rows = [head]
    for index, item in enumerate(data["items"], start=1):
        rows.append([
            p(money(item["total"]), 11, TA_CENTER),
            p(money(item["vat_amount"]), 11, TA_CENTER),
            p(money(item["line_total"] - item["discount_amount"]), 11, TA_CENTER),
            p(money(item["discount_amount"]), 11, TA_CENTER),
            p(money(item["line_total"]), 11, TA_CENTER),
            p(money(item["unit_price"]), 11, TA_CENTER),
            p(jalali.fa_digits(item["quantity"]), 11, TA_CENTER),
            p(item["description"], 11),
            p(jalali.fa_digits(index), 11, TA_CENTER),
        ])
    # Pad like the paper form (at least 6 item rows).
    while len(rows) < 7:
        rows.append([p("—", 11, TA_CENTER)] * 7
                    + [p("—", 11), p(jalali.fa_digits(len(rows)), 11, TA_CENTER)])
    after_discount = data["subtotal"] - data["discount_amount"]
    rows.append([
        p(money(data["total"]), 11, TA_CENTER),
        p(money(data["vat_amount"]), 11, TA_CENTER),
        p(money(after_discount), 11, TA_CENTER),
        p(money(data["discount_amount"]), 11, TA_CENTER),
        p(money(data["subtotal"]), 11, TA_CENTER),
        p("جمع کل", 11, TA_CENTER),
        p(jalali.fa_digits(sum(i["quantity"] for i in data["items"])),
          11, TA_CENTER),
        p("جمع موارد صورتحساب", 11),
        p("*", 11, TA_CENTER),
    ])
    col_widths = [width * f for f in
                  (0.13, 0.12, 0.13, 0.11, 0.12, 0.12, 0.06, 0.15, 0.06)]
    items_table = Table(rows, colWidths=col_widths, repeatRows=1)
    items_table.setStyle(grid)
    story.append(items_table)
    story.append(Spacer(1, 3 * mm))

    words = Table([[
        p(f"جمع کل مبلغ قابل پرداخت این صورتحساب: {money(data['total'])} "
          f"{currency} — {data['amount_in_words']} {currency} می‌باشد.", 12),
    ]], colWidths=[width])
    words.setStyle(grid)
    story.append(words)
    story.append(Spacer(1, 3 * mm))

    notes = data.get("notes") or ""
    if data["kind"] == "proforma" and data.get("validity_days"):
        validity = (f"اعتبار این پیش‌فاکتور {jalali.fa_digits(data['validity_days'])} "
                    f"روز از تاریخ صدور است.")
        notes = f"{notes} {validity}".strip()
    signature = _image(get_setting_default(db, "invoice_signature_url", ""))
    stamp = _image(get_setting_default(db, "invoice_stamp_url", ""))
    sign_images = []
    if stamp is not None:
        sign_images.append(fit(stamp, 28 * mm, 28 * mm))
    if signature is not None:
        sign_images.append(fit(signature, 28 * mm, 16 * mm))
    sign_cell = sign_images if sign_images else [p("", 11)]
    footer = Table([
        [p(f"توضیحات: {notes or '—'}", 11),
         p("مهر و امضای خریدار:", 12),
         [p("مهر و امضای فروشنده:", 12)] + sign_cell],
    ], colWidths=[width * 0.5, width * 0.22, width * 0.28])
    footer.setStyle(grid)
    story.append(footer)

    doc.build(story)
    return buffer.getvalue()
