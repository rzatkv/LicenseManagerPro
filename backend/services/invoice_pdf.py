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


def _image(data_url):
    if not data_url or not str(data_url).startswith("data:image/"):
        return None
    try:
        from reportlab.lib.utils import ImageReader
        raw = base64.b64decode(str(data_url).split(",", 1)[1])
        return ImageReader(io.BytesIO(raw))
    except Exception:  # noqa: BLE001 - a bad image must not break the PDF
        return None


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
    logo = _image(get_setting_default(db, "logo_url", ""))
    logo_cell = Image(logo, width=22 * mm, height=22 * mm) \
        if logo is not None else p("", 11)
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
        sign_images.append(Image(stamp, width=28 * mm, height=28 * mm))
    if signature is not None:
        sign_images.append(Image(signature, width=28 * mm, height=16 * mm))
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
