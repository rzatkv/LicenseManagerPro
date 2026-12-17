"""Comprehensive Google Trends export: Excel / Word / Google Sheets.

Stdlib-only OOXML (zip + XML) so no new dependency lands on the
server. Every export carries the COMPLETE data behind the page —
all filtered trend rows (not just the visible page), the explore
chart's data tables (timeline, regions, related, rising, topics),
category counts and the exact filter metadata — in Persian RTL
with Vazirmatn, deterministic print pagination (fixed rows per
page, repeated header rows, page-number footers, A4 setup).

Google Sheets: there is no write path into the admin's Sheets
without their Google account, so format="sheets" returns the same
import-ready .xlsx (RTL sheets, Vazirmatn, filters, frozen panes)
for upload/import into Google Sheets; the UI says so plainly.
"""
import io
import re
import zipfile
from datetime import datetime, timedelta, timezone
from xml.sax.saxutils import escape as _xml_escape

from services import analytics as svc
from services.geoip import COUNTRIES as _COUNTRIES

EXPORT_FORMATS = ("xlsx", "docx", "sheets", "rss")
FONT = "Vazirmatn"
TEHRAN = timezone(timedelta(hours=3, minutes=30))
# Deterministic pagination: fixed data rows per printed page.
XLSX_ROWS_PER_PAGE = 25
DOCX_TREND_ROWS_PER_PAGE = 10
DOCX_TABLE_ROWS_PER_PAGE = 30

CATEGORY_NAMES = {
    1: ("خودرو و وسایل نقلیه", "Autos and Vehicles"),
    2: ("زیبایی و مد", "Beauty and Fashion"),
    3: ("کسب‌وکار و مالی", "Business and Finance"),
    4: ("سرگرمی", "Entertainment"),
    5: ("غذا و نوشیدنی", "Food and Drink"),
    6: ("بازی", "Games"),
    7: ("سلامت", "Health"),
    8: ("سرگرمی و اوقات فراغت", "Hobbies and Leisure"),
    9: ("شغل و آموزش", "Jobs and Education"),
    10: ("قانون و دولت", "Law and Government"),
    11: ("سایر", "Other"),
    13: ("حیوانات خانگی", "Pets and Animals"),
    14: ("سیاست", "Politics"),
    15: ("علم", "Science"),
    16: ("خرید", "Shopping"),
    17: ("ورزش", "Sports"),
    18: ("فناوری", "Technology"),
    19: ("سفر و حمل‌ونقل", "Travel and Transportation"),
    20: ("آب‌وهوا و اقلیم", "Climate"),
}

LABELS = {
    "fa": {
        "title": "ترندهای گوگل — {country}", "overview": "مشخصات گزارش",
        "geo": "کشور / محدوده", "worldwide": "سراسر جهان",
        "note": "یادداشت",
        "worldwide_trending_unsupported": "گوگل برای «ترندهای هم‌اکنون» فهرست سراسری ندارد؛ بخش ترندها خالی است و داده‌های نمودار سراسری‌اند.",
        "worldwide_trending_unsupported_short": "ترند هم‌اکنون سراسری پشتیبانی نمی‌شود",
        "explore_category": "دسته‌بندی نمودار", "property": "نوع جستجو",
        "averages": "میانگین علاقه هر عبارت",
        "trends": "ترندها", "timeline": "داده نمودار علاقه در طول زمان",
        "regions": "علاقه بر اساس ناحیه", "related": "عبارت‌های مرتبط",
        "rising": "جستجوهای در حال رشد", "topics": "موضوع‌های مرتبط",
        "categories": "دسته‌بندی‌ها", "generated": "زمان تولید گزارش (تهران)",
        "window": "بازه ترندها", "hours": "{count} ساعت گذشته",
        "active_only": "فقط ترندهای فعال", "yes": "بله", "no": "خیر",
        "category": "دسته‌بندی", "all_categories": "همه دسته‌بندی‌ها",
        "sort": "مرتب‌سازی", "total": "تعداد ردیف‌های گزارش",
        "pool": "تعداد کل ترندهای بازه", "source": "منبع داده",
        "fetched": "زمان دریافت از گوگل", "keyword": "عبارت‌های نمودار",
        "range": "بازه نمودار", "complete": "این فایل همه ردیف‌های فیلترشده و جدول داده همه نمودارها را دارد.",
        "rank": "رتبه", "relevance_rank": "رتبه ارتباط (گوگل)",
        "trend": "ترند", "volume": "حجم جستجو", "volume_num": "حجم (عدد)",
        "growth": "رشد ٪", "status": "وضعیت", "active": "فعال",
        "lasting": "ماندگار", "started": "زمان شروع", "started_ago": "دقیقه از شروع",
        "ended": "زمان پایان", "breakdown": "عبارت‌های سازنده ترند",
        "news": "خبرهای مرتبط", "picture": "نشانی تصویر",
        "time": "زمان", "label": "برچسب", "value": "علاقه (۰ تا ۱۰۰)",
        "region": "ناحیه", "query": "عبارت جستجو", "formatted": "مقدار نمایشی",
        "cat_id": "شناسه", "cat_name": "نام دسته‌بندی", "cat_count": "تعداد در بازه",
        "page": "صفحه", "of": "از", "empty": "داده‌ای نیست.",
        "sort_relevance": "ارتباط", "sort_volume": "حجم جستجو",
        "sort_growth": "رشد", "sort_start": "زمان شروع",
    },
    "en": {
        "title": "Google Trends — {country}", "overview": "Report details",
        "geo": "Country / scope", "worldwide": "Worldwide",
        "note": "Note",
        "worldwide_trending_unsupported": "Google has no worldwide Trending-now list; the trends section is empty and the chart (Explore) data is worldwide.",
        "worldwide_trending_unsupported_short": "Worldwide Trending now unsupported",
        "explore_category": "Chart category", "property": "Search type",
        "averages": "Average interest per keyword",
        "trends": "Trends", "timeline": "Interest-over-time chart data",
        "regions": "Interest by region", "related": "Related queries",
        "rising": "Rising queries", "topics": "Related topics",
        "categories": "Categories", "generated": "Generated (Tehran)",
        "window": "Trend window", "hours": "Past {count} hours",
        "active_only": "Active trends only", "yes": "Yes", "no": "No",
        "category": "Category", "all_categories": "All categories",
        "sort": "Sort by", "total": "Rows in this report",
        "pool": "Trends in the window pool", "source": "Data source",
        "fetched": "Fetched from Google", "keyword": "Chart keywords",
        "range": "Chart range", "complete": "This file contains every filtered row and every chart data table.",
        "rank": "Rank", "relevance_rank": "Relevance rank (Google)",
        "trend": "Trend", "volume": "Search volume", "volume_num": "Volume (number)",
        "growth": "Growth %", "status": "Status", "active": "Active",
        "lasting": "Lasting", "started": "Started at", "started_ago": "Minutes since start",
        "ended": "Ended at", "breakdown": "Trend breakdown terms",
        "news": "Related news", "picture": "Picture URL",
        "time": "Time", "label": "Label", "value": "Interest (0–100)",
        "region": "Region", "query": "Query", "formatted": "Formatted value",
        "cat_id": "ID", "cat_name": "Category", "cat_count": "Count in window",
        "page": "Page", "of": "of", "empty": "No data.",
        "sort_relevance": "Relevance", "sort_volume": "Search volume",
        "sort_growth": "Growth", "sort_start": "Start time",
    },
}


# Explore category labels (fa, en) for the curated top-level ids in
# svc.TRENDS_EXPLORE_CATEGORIES; unknown sub-category ids export as
# their numeric id, never a guessed name.
EXPLORE_CATEGORY_NAMES = {
    0: ("همه دسته‌بندی‌ها", "All categories"),
    3: ("هنر و سرگرمی", "Arts & Entertainment"),
    47: ("خودرو و وسایل نقلیه", "Autos & Vehicles"),
    44: ("زیبایی و تناسب اندام", "Beauty & Fitness"),
    22: ("کتاب و ادبیات", "Books & Literature"),
    12: ("کسب‌وکار و صنعت", "Business & Industrial"),
    5: ("رایانه و الکترونیک", "Computers & Electronics"),
    7: ("مالی", "Finance"), 71: ("غذا و نوشیدنی", "Food & Drink"),
    8: ("بازی", "Games"), 45: ("سلامت", "Health"),
    65: ("سرگرمی و اوقات فراغت", "Hobbies & Leisure"),
    11: ("خانه و باغ", "Home & Garden"),
    13: ("اینترنت و مخابرات", "Internet & Telecom"),
    958: ("شغل و آموزش", "Jobs & Education"),
    19: ("قانون و دولت", "Law & Government"), 16: ("اخبار", "News"),
    274: ("انجمن‌های آنلاین", "Online Communities"),
    14: ("مردم و جامعه", "People & Society"),
    66: ("حیوانات خانگی و حیوانات", "Pets & Animals"),
    29: ("املاک", "Real Estate"), 533: ("مرجع", "Reference"),
    174: ("علم", "Science"), 18: ("خرید", "Shopping"),
    20: ("ورزش", "Sports"), 67: ("سفر", "Travel"),
}
PROPERTY_NAMES = {
    "": ("جستجوی وب", "Web search"), "images": ("تصاویر", "Images"),
    "news": ("اخبار", "News"), "youtube": ("یوتیوب", "YouTube"),
    "froogle": ("خرید گوگل", "Google Shopping"),
}
# Persian country names are only embedded where they are the
# panel's home/default labels; other geos export with their code in
# Persian reports (unambiguous, no invented translation table) and
# their English name in English reports.
_FA_COUNTRY_NAMES = {"IR": "ایران", "XK": "کوزوو"}


def _geo_of(data):
    """Effective geo for an export payload (legacy fixtures without
    one are Iran, the historic default)."""
    geo = data.get("geo")
    if geo is None:
        geo = (data.get("trends") or {}).get("geo")
    if geo is None:
        geo = (data.get("explore") or {}).get("geo")
    normalized = svc.normalize_trends_geo(geo)
    return normalized if normalized is not None else svc.TRENDS_DEFAULT_GEO


def _country_label(geo, lang):
    if not geo:
        return LABELS[lang]["worldwide"]
    if lang == "fa":
        return _FA_COUNTRY_NAMES.get(geo, geo)
    return {**_COUNTRIES, "XK": "Kosovo"}.get(geo, geo)


def _worldwide_trending_unsupported(data):
    """True when this export's Trending-now scope is worldwide.
    Google has no worldwide Trending-now list (its geo="" page
    defaults to the US pool), so no trending rows may ever be
    exported under a worldwide label — even if a stale/mocked
    payload still carries items. Explore worldwide stays valid."""
    trends = data.get("trends") or {}
    return (not _geo_of(data)
            or trends.get("error") == "worldwide_trending_unsupported")


def _report_title(data):
    lang = data.get("lang") or "fa"
    return LABELS[lang]["title"].format(
        country=_country_label(_geo_of(data), lang))


def _explore_category_label(category, lang):
    pair = EXPLORE_CATEGORY_NAMES.get(category)
    if pair:
        return f"{pair[0] if lang == 'fa' else pair[1]} ({category})"
    return str(category)


def _property_label(property, lang):
    pair = PROPERTY_NAMES.get(property or "")
    if pair:
        return pair[0] if lang == "fa" else pair[1]
    return property or ""


def _keywords_of(data):
    """Compare terms behind an export payload, from the payload or
    its explore result; legacy single-keyword payloads still work."""
    explore = data.get("explore") or {}
    keywords = data.get("keywords") or explore.get("keywords")
    if isinstance(keywords, (list, tuple)) and keywords:
        return [str(k) for k in keywords]
    keyword = data.get("keyword") or explore.get("keyword") or ""
    return [keyword] if keyword else []


def _clean(value):
    text = "" if value is None else str(value)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    return text[:30000]


def _esc(value):
    return _xml_escape(_clean(value), {'"': "&quot;"})


def _category_names(ids, lang):
    names = []
    for cid in ids or []:
        pair = CATEGORY_NAMES.get(cid)
        if pair:
            names.append(pair[0] if lang == "fa" else pair[1])
    return "، ".join(names) if lang == "fa" else ", ".join(names)


def _news_text(item):
    lines = []
    for n in item.get("news") or []:
        bits = [n.get("title", "")]
        if n.get("source"):
            bits.append(f"({n['source']})")
        if n.get("url"):
            bits.append(n["url"])
        lines.append(" ".join(b for b in bits if b))
    return "\n".join(lines)


def collect_export_data(hours=4, active_only=False, category=0,
                        sort="relevance", keyword="", range_key="1d",
                        lang="fa", geo=svc.TRENDS_DEFAULT_GEO,
                        keywords="", explore_category=0, property=""):
    """All data behind the page for the exact current filters:
    Trending-now for `geo` plus the Explore compare (`keywords`
    "|"-separated up to 5, legacy `keyword` fallback,
    `explore_category`, Google `property`) for the same geo.
    Worldwide (geo="") still exports the worldwide Explore data;
    its Trending-now part is empty with
    error="worldwide_trending_unsupported" (Google has no
    worldwide Trending-now list). Invalid
    geo/range/category/property/keywords raise ValueError with
    the router's stable code."""
    lang = "en" if lang == "en" else "fa"
    geo = svc.normalize_trends_geo(geo)
    if geo is None:
        raise ValueError("invalid_trends_geo")
    if range_key not in svc.TRENDS_EXPLORE_RANGES:
        raise ValueError("invalid_trends_range")
    explore_category = svc.normalize_explore_category(explore_category)
    if explore_category is None:
        raise ValueError("invalid_trends_explore_category")
    property = svc.normalize_trends_property(property)
    if property is None:
        raise ValueError("invalid_trends_property")
    terms = svc.parse_trends_keywords(keyword, keywords)
    trends = svc.google_trends_iran(hours=hours, active_only=active_only,
                                    category=category, sort=sort, geo=geo)
    if not terms and trends.get("items"):
        # Historic default: chart the top trend when no term given.
        terms = svc.parse_trends_keywords(
            trends["items"][0].get("title", ""), None)
    explore = (svc.google_trends_explore(
                   terms[0], range_key, lang, geo=geo, keywords=terms,
                   category=explore_category, property=property)
               if terms else svc._empty_explore(
                   [], geo, range_key, explore_category, property,
                   "empty_keyword"))
    return {"lang": lang, "trends": trends, "explore": explore,
            "keyword": terms[0] if terms else "", "keywords": terms,
            "range": range_key, "geo": geo,
            "explore_category": explore_category, "property": property}


def _tables(data):
    """(sheet_name, headers, rows, widths) for every table, in order.
    Rows are lists of str/int/float/None — complete, never truncated
    to the visible page."""
    lang = data["lang"]
    L = LABELS[lang]
    trends, explore = data["trends"], data["explore"]
    geo = _geo_of(data)
    keywords = _keywords_of(data)
    explore_category = data.get("explore_category")
    if explore_category is None:
        explore_category = explore.get("category", 0)
    property = data.get("property")
    if property is None:
        property = explore.get("property", "")
    averages = explore.get("averages") or []
    averages_text = ("، ".join(
        f"{a.get('keyword', '')}: {a.get('average', '')}"
        for a in averages) if lang == "fa" else ", ".join(
        f"{a.get('keyword', '')}: {a.get('average', '')}"
        for a in averages))
    now_tehran = datetime.now(TEHRAN).strftime("%Y-%m-%d %H:%M")
    unsupported = _worldwide_trending_unsupported(data)
    # No fake worldwide trending rows/counts, whatever the payload
    # carries; the Explore tables below stay worldwide and complete.
    trend_items = [] if unsupported else (trends.get("items") or [])
    overview = [
        [_report_title(data), ""],
        [L["generated"], now_tehran],
        [L["geo"], (f"{_country_label(geo, lang)} ({geo})" if geo
                    else L["worldwide"])],
        *([[L["note"], L["worldwide_trending_unsupported"]]]
          if unsupported else []),
        [L["window"], L["hours"].format(count=trends.get("window_hours", 4))],
        [L["active_only"], L["yes"] if trends.get("active_only") else L["no"]],
        [L["category"], (_category_names([trends["category"]], lang)
                         if trends.get("category") else L["all_categories"])],
        [L["sort"], L.get(f"sort_{trends.get('sort', 'relevance')}", "")],
        [L["total"], 0 if unsupported else trends.get(
            "total", len(trend_items))],
        [L["pool"], 0 if unsupported else trends.get("pool_total", 0)],
        [L["source"], trends.get("source", "")],
        [L["fetched"], "" if unsupported
         else (trends.get("fetched_at") or "")],
        [L["keyword"], " | ".join(keywords)],
        [L["range"], data["range"]],
        [L["explore_category"],
         _explore_category_label(explore_category, lang)],
        [L["property"], _property_label(property, lang)],
        [L["averages"], averages_text],
        [L["complete"], ""],
    ]
    trend_rows = []
    for x in trend_items:
        trend_rows.append([
            x.get("rank"), x.get("relevance_rank"), x.get("title", ""),
            x.get("traffic", ""), x.get("traffic_num"),
            x.get("growth_percent"),
            (L["active"] if x.get("active") else L["lasting"])
            if x.get("active") is not None else "",
            x.get("started_at") or "", x.get("started_ago_minutes"),
            x.get("ended_at") or "",
            _category_names(x.get("category_ids"), lang),
            "، ".join(x.get("breakdown") or []) if lang == "fa"
            else ", ".join(x.get("breakdown") or []),
            _news_text(x), x.get("picture", ""),
        ])
    # One value column per compare term (legacy payloads without a
    # values array fall back to their scalar value in column one).
    value_headers = keywords or [L["value"]]
    def aligned(row):
        values = row.get("values")
        if isinstance(values, list) and values:
            return [(values[i] if i < len(values) else None)
                    for i in range(len(value_headers))]
        return [row.get("value")] + [None] * (len(value_headers) - 1)
    timeline_rows = []
    for p in explore.get("timeline") or []:
        ts = p.get("time")
        iso = (datetime.fromtimestamp(ts, timezone.utc).isoformat()
               if isinstance(ts, (int, float)) and ts else "")
        timeline_rows.append([iso, p.get("full") or p.get("label", ""),
                              p.get("label", "")] + aligned(p))
    region_rows = [[r.get("name", "")] + aligned(r)
                   for r in explore.get("regions") or []]
    def query_rows(key):
        # Every term's rows, tagged with its keyword — a compare
        # export must not silently keep only the first term.
        by_keyword = explore.get(f"{key}_by_keyword")
        rows = []
        if isinstance(by_keyword, list) and by_keyword:
            for entry in by_keyword:
                if not isinstance(entry, dict):
                    continue
                for r in entry.get("items") or []:
                    rows.append([entry.get("keyword", ""),
                                 r.get("query", ""), r.get("value"),
                                 r.get("formatted", "")])
            return rows
        first = keywords[0] if keywords else ""
        return [[first, r.get("query", ""), r.get("value"),
                 r.get("formatted", "")]
                for r in explore.get(key) or []]
    counts = {} if unsupported else (trends.get("category_counts") or {})
    category_rows = [
        [cid, pair[0] if lang == "fa" else pair[1],
         int(counts.get(str(cid), 0))]
        for cid, pair in sorted(CATEGORY_NAMES.items())]
    return [
        (L["overview"], [], overview, [34, 60], False),
        (L["trends"],
         [L["rank"], L["relevance_rank"], L["trend"], L["volume"],
          L["volume_num"], L["growth"], L["status"], L["started"],
          L["started_ago"], L["ended"], L["category"], L["breakdown"],
          L["news"], L["picture"]],
         trend_rows,
         [8, 14, 34, 14, 14, 10, 12, 24, 14, 24, 24, 44, 60, 44], True),
        (L["timeline"],
         [L["time"], L["label"], L["label"]] + value_headers,
         timeline_rows, [26, 30, 20] + [16] * len(value_headers), True),
        (L["regions"], [L["region"]] + value_headers, region_rows,
         [34] + [16] * len(value_headers), True),
        (L["related"],
         [L["keyword"], L["query"], L["value"], L["formatted"]],
         query_rows("related"), [30, 44, 16, 20], True),
        (L["rising"],
         [L["keyword"], L["query"], L["value"], L["formatted"]],
         query_rows("rising"), [30, 44, 16, 20], True),
        (L["topics"],
         [L["keyword"], L["query"], L["value"], L["formatted"]],
         query_rows("topics"), [30, 44, 16, 20], True),
        (L["categories"], [L["cat_id"], L["cat_name"], L["cat_count"]],
         category_rows, [10, 40, 18], True),
    ]


# --- Excel / Google Sheets (.xlsx) ------------------------------------
# Style indexes: 0 default, 1 header, 2 title, 3 label, 4 wrap cell,
# 5 number, 6 center.
_XLSX_STYLES = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="4">
<font><sz val="11"/><name val="{FONT}"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="{FONT}"/></font>
<font><b/><sz val="16"/><color rgb="FF1967D2"/><name val="{FONT}"/></font>
<font><b/><sz val="11"/><name val="{FONT}"/></font>
</fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF4285F4"/><bgColor rgb="FF4285F4"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFDADCE0"/></left><right style="thin"><color rgb="FFDADCE0"/></right><top style="thin"><color rgb="FFDADCE0"/></top><bottom style="thin"><color rgb="FFDADCE0"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"""


def _col_letter(index):
    letters = ""
    index += 1
    while index:
        index, rem = divmod(index - 1, 26)
        letters = chr(65 + rem) + letters
    return letters


def _xlsx_sheet(name, headers, rows, widths, paginate, rtl, lang,
                title=""):
    L = LABELS[lang]
    cols = "".join(
        f'<col min="{i + 1}" max="{i + 1}" width="{w}" customWidth="1"/>'
        for i, w in enumerate(widths))
    body = []
    row_no = 0
    if headers:
        row_no = 1
        cells = "".join(
            f'<c r="{_col_letter(i)}1" s="1" t="inlineStr"><is><t xml:space="preserve">{_esc(h)}</t></is></c>'
            for i, h in enumerate(headers))
        body.append(f'<row r="1" ht="30" customHeight="1">{cells}</row>')
    for row in rows:
        row_no += 1
        cells = []
        for i, value in enumerate(row):
            ref = f"{_col_letter(i)}{row_no}"
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                cells.append(f'<c r="{ref}" s="5"><v>{value}</v></c>')
            elif value in (None, ""):
                cells.append(f'<c r="{ref}" s="4"/>')
            else:
                style = 2 if (not headers and row_no == 1 and i == 0) else (
                    3 if (not headers and i == 0) else 4)
                cells.append(
                    f'<c r="{ref}" s="{style}" t="inlineStr">'
                    f'<is><t xml:space="preserve">{_esc(value)}</t></is></c>')
        height = 42 if any(isinstance(v, str) and ("\n" in v or len(v) > 90)
                           for v in row) else 21
        body.append(f'<row r="{row_no}" ht="{height}" customHeight="1">'
                    + "".join(cells) + "</row>")
    last_col = _col_letter(max(0, len(widths) - 1))
    breaks = ""
    if paginate and headers and len(rows) > XLSX_ROWS_PER_PAGE:
        points = list(range(XLSX_ROWS_PER_PAGE + 1, len(rows) + 1,
                            XLSX_ROWS_PER_PAGE))
        breaks = (f'<rowBreaks count="{len(points)}" manualBreakCount="{len(points)}">'
                  + "".join(f'<brk id="{p}" max="16383" man="1"/>' for p in points)
                  + "</rowBreaks>")
    freeze = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' if headers else ""
    auto_filter = (f'<autoFilter ref="A1:{last_col}{max(1, row_no)}"/>'
                   if headers and rows else "")
    orientation = "landscape" if len(widths) > 4 else "portrait"
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:{last_col}{max(1, row_no)}"/>
<sheetViews><sheetView workbookViewId="0" rightToLeft="{1 if rtl else 0}">{freeze}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="21"/>
<cols>{cols}</cols>
<sheetData>{''.join(body)}</sheetData>
{auto_filter}
<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="{orientation}" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter><C>{_esc(title)} — {_esc(L['page'])} &amp;P {_esc(L['of'])} &amp;N</C></oddFooter></headerFooter>
{breaks}
</worksheet>"""


def build_xlsx(data):
    lang = data["lang"]
    rtl = lang == "fa"
    tables = _tables(data)
    sheets_xml = []
    workbook_sheets = []
    rels = []
    defined = []
    for i, (name, headers, rows, widths, paginate) in enumerate(tables, 1):
        safe_name = re.sub(r"[\[\]:*?/\\]", " ", name)[:31]
        sheets_xml.append(_xlsx_sheet(safe_name, headers, rows, widths,
                                      paginate, rtl, lang,
                                      title=_report_title(data)))
        workbook_sheets.append(
            f'<sheet name="{_esc(safe_name)}" sheetId="{i}" r:id="rId{i}"/>')
        rels.append(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>')
        if headers:
            defined.append(
                f'<definedName name="_xlnm.Print_Titles" localSheetId="{i - 1}">'
                f"'{_esc(safe_name)}'!$1:$1</definedName>")
    styles_rid = len(tables) + 1
    rels.append(
        f'<Relationship Id="rId{styles_rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>')
    workbook = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="18000" windowHeight="9000"/></bookViews>
<sheets>{''.join(workbook_sheets)}</sheets>
<definedNames>{''.join(defined)}</definedNames>
<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>"""
    content_types = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
                     '<Default Extension="xml" ContentType="application/xml"/>',
                     '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
                     '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>']
    for i in range(1, len(tables) + 1):
        content_types.append(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>')
    content_types.append("</Types>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "".join(content_types))
        z.writestr("_rels/.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr("xl/workbook.xml", workbook)
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   + "".join(rels) + "</Relationships>")
        z.writestr("xl/styles.xml", _XLSX_STYLES)
        for i, xml in enumerate(sheets_xml, 1):
            z.writestr(f"xl/worksheets/sheet{i}.xml", xml)
    return buf.getvalue()


# --- Word (.docx) -------------------------------------------------------
def _docx_run(text, size=11, bold=False, color=None, rtl=True):
    color_xml = f'<w:color w:val="{color}"/>' if color else ""
    return (f'<w:r><w:rPr><w:rFonts w:ascii="{FONT}" w:hAnsi="{FONT}" '
            f'w:cs="{FONT}" w:eastAsia="{FONT}"/>'
            f'{"<w:b/><w:bCs/>" if bold else ""}{color_xml}'
            f'<w:sz w:val="{int(size * 2)}"/><w:szCs w:val="{int(size * 2)}"/>'
            f'{"<w:rtl/>" if rtl else ""}</w:rPr>'
            f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r>')


def _docx_para(text, size=11, bold=False, color=None, rtl=True,
               style=None, page_break_before=False, align=None):
    ppr = [f'<w:pStyle w:val="{style}"/>'] if style else []
    if page_break_before:
        ppr.append("<w:pageBreakBefore/>")
    if rtl:
        ppr.append("<w:bidi/>")
    ppr.append(f'<w:jc w:val="{align or ("right" if rtl else "left")}"/>')
    ppr.append('<w:spacing w:after="80" w:line="300" w:lineRule="auto"/>')
    runs = "".join(_docx_run(line, size, bold, color, rtl)
                   + ('<w:r><w:br/></w:r>' if i < len(str(text).split("\n")) - 1 else "")
                   for i, line in enumerate(str(text).split("\n")))
    return f'<w:p><w:pPr>{"".join(ppr)}</w:pPr>{runs}</w:p>'


def _docx_cell(text, width, header=False, rtl=True, size=9.5):
    shade = '<w:shd w:val="clear" w:color="auto" w:fill="4285F4"/>' if header else ""
    return (f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shade}'
            '<w:vAlign w:val="center"/>'
            '<w:tcBorders><w:top w:val="single" w:sz="4" w:color="DADCE0"/>'
            '<w:left w:val="single" w:sz="4" w:color="DADCE0"/>'
            '<w:bottom w:val="single" w:sz="4" w:color="DADCE0"/>'
            '<w:right w:val="single" w:sz="4" w:color="DADCE0"/></w:tcBorders>'
            '</w:tcPr>'
            + _docx_para("" if text is None else text, size=size,
                         bold=header, color="FFFFFF" if header else None,
                         rtl=rtl)
            + "</w:tc>")


def _docx_table(headers, rows, widths, rtl, header=True):
    total = sum(widths)
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    out = [f'<w:tbl><w:tblPr><w:tblW w:w="{total}" w:type="dxa"/>'
           '<w:tblLayout w:type="fixed"/>'
           + ("<w:bidiVisual/>" if rtl else "")
           + '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="DADCE0"/>'
             '<w:left w:val="single" w:sz="4" w:color="DADCE0"/>'
             '<w:bottom w:val="single" w:sz="4" w:color="DADCE0"/>'
             '<w:right w:val="single" w:sz="4" w:color="DADCE0"/>'
             '<w:insideH w:val="single" w:sz="4" w:color="DADCE0"/>'
             '<w:insideV w:val="single" w:sz="4" w:color="DADCE0"/></w:tblBorders>'
             '</w:tblPr>'
           f"<w:tblGrid>{grid}</w:tblGrid>"]
    if header and headers:
        out.append('<w:tr><w:trPr><w:tblHeader w:val="true"/>'
                   "<w:cantSplit/></w:trPr>"
                   + "".join(_docx_cell(h, widths[i], True, rtl)
                             for i, h in enumerate(headers)) + "</w:tr>")
    for row in rows:
        out.append('<w:tr><w:trPr><w:cantSplit/></w:trPr>'
                   + "".join(_docx_cell(row[i] if i < len(row) else "",
                                        widths[i], False, rtl)
                             for i in range(len(widths))) + "</w:tr>")
    out.append("</w:tbl>")
    return "".join(out)


def _chunks(rows, size):
    return [rows[i:i + size] for i in range(0, len(rows), size)] or [[]]


def build_docx(data):
    lang = data["lang"]
    rtl = lang == "fa"
    L = LABELS[lang]
    tables = _tables(data)
    parts = [_docx_para(_report_title(data), size=20, bold=True,
                        color="1967D2", rtl=rtl, style="Title")]
    # Overview (no header row), then each data table on its own pages
    # with a fixed number of rows per page (exact pagination).
    name, _headers, rows, _w, _p = tables[0]
    parts.append(_docx_para(name, size=14, bold=True, rtl=rtl, style="Heading1"))
    parts.append(_docx_table([], rows, [4200, 10200], rtl, header=False))
    # Word trend columns (complete fields, news included).
    trend_widths = [650, 2100, 1050, 800, 950, 1650, 1500, 2600, 3100]
    for name, headers, rows, widths, _p in tables[1:]:
        if name == L["trends"]:
            w_headers = [headers[0], headers[2], headers[3], headers[5],
                         headers[6], headers[7], headers[10], headers[11],
                         headers[12]]
            w_rows = [[r[0], r[2], r[3], r[5], r[6],
                       str(r[7]).replace('T', ' ')[:16], r[10], r[11], r[12]]
                      for r in rows]
            w_widths, per_page = trend_widths, DOCX_TREND_ROWS_PER_PAGE
        else:
            scale = 14400 / max(1, sum(widths))
            w_headers, w_rows = headers, rows
            w_widths = [max(700, int(w * scale)) for w in widths]
            per_page = DOCX_TABLE_ROWS_PER_PAGE
        parts.append(_docx_para(name, size=14, bold=True, rtl=rtl,
                                style="Heading1", page_break_before=True))
        if not w_rows:
            parts.append(_docx_para(L["empty"], rtl=rtl))
            continue
        for i, chunk in enumerate(_chunks(w_rows, per_page)):
            if i:
                parts.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
            parts.append(_docx_table(w_headers, chunk, w_widths, rtl))
    section = (
        '<w:sectPr><w:footerReference w:type="default" r:id="rId2"/>'
        '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>'
        '<w:pgMar w:top="567" w:right="567" w:bottom="567" w:left="567" '
        'w:header="284" w:footer="284" w:gutter="0"/>'
        + ("<w:bidi/>" if rtl else "") + "</w:sectPr>")
    document = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>{''.join(parts)}{section}</w:body></w:document>"""
    styles = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{FONT}" w:hAnsi="{FONT}" w:cs="{FONT}" w:eastAsia="{FONT}"/>
<w:sz w:val="22"/><w:szCs w:val="22"/>{'<w:rtl/>' if rtl else ''}<w:lang w:val="{'fa-IR' if rtl else 'en-US'}" w:bidi="fa-IR"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr>{'<w:bidi/>' if rtl else ''}<w:spacing w:after="80"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>
<w:rPr><w:b/><w:bCs/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr>
<w:rPr><w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
</w:styles>"""
    def field(instr):
        return ('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                f'<w:r><w:instrText xml:space="preserve"> {instr} </w:instrText></w:r>'
                '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
                + _docx_run("1", 10, rtl=rtl)
                + '<w:r><w:fldChar w:fldCharType="end"/></w:r>')
    footer = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr>{'<w:bidi/>' if rtl else ''}<w:jc w:val="center"/></w:pPr>
{_docx_run(f"{_report_title(data)} — {L['page']} ", 10, rtl=rtl)}{field("PAGE")}
{_docx_run(f" {L['of']} ", 10, rtl=rtl)}{field("NUMPAGES")}</w:p></w:ftr>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                   '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
                   '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>')
        z.writestr("_rels/.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/_rels/document.xml.rels",
                   '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                   '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>')
        z.writestr("word/document.xml", document)
        z.writestr("word/styles.xml", styles)
        z.writestr("word/footer1.xml", footer)
    return buf.getvalue()


def build_rss(data):
    """Valid RSS 2.0 feed of EVERY filtered trend (complete items),
    with Google's ht: extensions (approx_traffic, picture, news)
    so feed readers and Google-style parsers both read it.
    Worldwide (geo="") emits NO trending items — Google has no
    worldwide Trending-now list — only a channel stating that
    plus the worldwide Explore metadata."""
    from email.utils import format_datetime
    from urllib.parse import urlencode
    lang = data["lang"]
    L = LABELS[lang]
    trends = data["trends"]
    explore = data.get("explore") or {}
    geo = _geo_of(data)
    slug = svc.trends_geo_slug(geo)
    keywords = _keywords_of(data)
    explore_category = data.get("explore_category")
    if explore_category is None:
        explore_category = explore.get("category", 0)
    property = data.get("property")
    if property is None:
        property = explore.get("property", "")
    range_key = data.get("range") or explore.get("range") or "1d"
    hours = trends.get("window_hours", 4)
    unsupported = _worldwide_trending_unsupported(data)
    now = datetime.now(timezone.utc)
    def rfc822(iso):
        try:
            dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            return format_datetime(now)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return format_datetime(dt.astimezone(timezone.utc))
    items = []
    # Never emit fake worldwide trending items, whatever a stale
    # or mocked payload carries.
    for x in ([] if unsupported else (trends.get("items") or [])):
        title = x.get("title", "")
        # Item link opens this trend in Explore under the same
        # geo/range/category/property the export was scoped with.
        link_params = {"q": title}
        if geo:
            link_params["geo"] = geo
        if range_key in svc.TRENDS_EXPLORE_RANGES:
            link_params["date"] = svc.TRENDS_EXPLORE_RANGES[range_key]
        if explore_category:
            link_params["cat"] = explore_category
        if property:
            link_params["gprop"] = property
        link = ("https://trends.google.com/trends/explore?"
                + urlencode(link_params))
        cats = [CATEGORY_NAMES[c][0 if lang == "fa" else 1]
                for c in x.get("category_ids") or [] if c in CATEGORY_NAMES]
        status = (L["active"] if x.get("active") else L["lasting"]) \
            if x.get("active") is not None else ""
        desc_bits = [
            f"{L['volume']}: {x.get('traffic', '')}",
            f"{L['growth']}: {x.get('growth_percent') if x.get('growth_percent') is not None else ''}",
            f"{L['status']}: {status}",
            f"{L['category']}: {_category_names(x.get('category_ids'), lang)}",
            f"{L['breakdown']}: {', '.join(x.get('breakdown') or [])}",
        ]
        news_xml = "".join(
            "<ht:news_item>"
            f"<ht:news_item_title>{_esc(n.get('title', ''))}</ht:news_item_title>"
            f"<ht:news_item_url>{_esc(n.get('url', ''))}</ht:news_item_url>"
            f"<ht:news_item_source>{_esc(n.get('source', ''))}</ht:news_item_source>"
            "</ht:news_item>"
            for n in x.get("news") or [] if n.get("title"))
        items.append(
            "<item>"
            f"<title>{_esc(title)}</title>"
            f"<link>{_esc(link)}</link>"
            f'<guid isPermaLink="false">lmp-trends-{slug}-{hours}h-'
            f"{_esc(x.get('relevance_rank') or x.get('rank') or '')}-"
            f"{_esc(x.get('started_at') or title)}</guid>"
            f"<pubDate>{rfc822(x.get('started_at'))}</pubDate>"
            + "".join(f"<category>{_esc(c)}</category>" for c in cats)
            + f"<description>{_esc(' | '.join(desc_bits))}</description>"
            f"<ht:approx_traffic>{_esc(x.get('traffic', ''))}</ht:approx_traffic>"
            + (f"<ht:picture>{_esc(x['picture'])}</ht:picture>"
               if x.get("picture") else "")
            + news_xml
            + "</item>")
    if unsupported:
        # Point the channel at worldwide Explore (no geo = Google's
        # worldwide form), never at /trending?hours=… whose geo=""
        # page silently defaults to the US pool.
        channel_params = {}
        if keywords:
            channel_params["q"] = ",".join(keywords)
        if range_key in svc.TRENDS_EXPLORE_RANGES:
            channel_params["date"] = svc.TRENDS_EXPLORE_RANGES[range_key]
        if explore_category:
            channel_params["cat"] = explore_category
        if property:
            channel_params["gprop"] = property
        channel_link = "https://trends.google.com/trends/explore" + (
            "?" + urlencode(channel_params) if channel_params else "")
        averages = explore.get("averages") or []
        averages_text = ", ".join(
            f"{a.get('keyword', '')}: {a.get('average', '')}"
            for a in averages)
        description_bits = [
            L["worldwide_trending_unsupported"],
            f"{L['geo']}: {_country_label(geo, lang)}"
            + (f" ({geo})" if geo else ""),
            f"{L['keyword']}: {' | '.join(keywords)}",
            f"{L['range']}: {range_key}",
            f"{L['explore_category']}: "
            f"{_explore_category_label(explore_category, lang)}",
            f"{L['property']}: {_property_label(property, lang)}",
        ]
        if averages_text:
            description_bits.append(f"{L['averages']}: {averages_text}")
        description = " | ".join(description_bits)
        channel_title = (
            f"{_report_title(data)} — "
            f"{L['worldwide_trending_unsupported_short']}")
    else:
        channel_params = {}
        if geo:
            channel_params["geo"] = geo
        channel_params["hours"] = hours
        channel_link = ("https://trends.google.com/trending?"
                        + urlencode(channel_params))
        description = " | ".join([
            L["complete"],
            f"{L['geo']}: {_country_label(geo, lang)}"
            + (f" ({geo})" if geo else ""),
            f"{L['keyword']}: {' | '.join(keywords)}",
            f"{L['range']}: {range_key}",
            f"{L['explore_category']}: "
            f"{_explore_category_label(explore_category, lang)}",
            f"{L['property']}: {_property_label(property, lang)}",
        ])
        channel_title = (f"{_report_title(data)} — "
                         f"{L['hours'].format(count=hours)}")
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>{_esc(channel_title)}</title>
<link>{_esc(channel_link)}</link>
<description>{_esc(description)}</description>
<language>{'fa-IR' if lang == 'fa' else 'en-US'}</language>
<lastBuildDate>{format_datetime(now)}</lastBuildDate>
<ttl>60</ttl>
<generator>LicenseManagerPro</generator>
{''.join(items)}
</channel>
</rss>
"""
    return xml.encode("utf-8")


def build_trends_export(fmt="xlsx", hours=4, active_only=False, category=0,
                        sort="relevance", keyword="", range_key="1d",
                        lang="fa", geo=svc.TRENDS_DEFAULT_GEO,
                        keywords="", explore_category=0, property=""):
    """Returns (bytes, media_type, filename) for xlsx/docx/sheets/rss.
    The filename carries the geo (iran for the IR default, the
    country code otherwise, worldwide for geo="")."""
    fmt = fmt if fmt in EXPORT_FORMATS else "xlsx"
    data = collect_export_data(hours, active_only, category, sort,
                               keyword, range_key, lang, geo=geo,
                               keywords=keywords,
                               explore_category=explore_category,
                               property=property)
    stamp = datetime.now(TEHRAN).strftime("%Y%m%d-%H%M")
    window = data["trends"].get("window_hours", hours)
    geo_slug = "iran" if data["geo"] == "IR" \
        else svc.trends_geo_slug(data["geo"])
    if fmt == "rss":
        return (build_rss(data), "application/rss+xml; charset=utf-8",
                f"google-trends-{geo_slug}-{window}h-{stamp}.xml")
    if fmt == "docx":
        return (build_docx(data),
                "application/vnd.openxmlformats-officedocument."
                "wordprocessingml.document",
                f"google-trends-{geo_slug}-{window}h-{stamp}.docx")
    suffix = "-google-sheets" if fmt == "sheets" else ""
    return (build_xlsx(data),
            "application/vnd.openxmlformats-officedocument."
            "spreadsheetml.sheet",
            f"google-trends-{geo_slug}-{window}h-{stamp}{suffix}.xlsx")
