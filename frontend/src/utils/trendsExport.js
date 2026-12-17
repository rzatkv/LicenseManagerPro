// Client-side Google Trends export for the demo build.
//
// The live panel builds these files on the server
// (backend/services/trends_export.py). The demo has no server, so
// instead of telling the admin exports are unavailable, the same
// four formats are generated here from the sample data already on
// screen: Excel / Google Sheets (.xlsx), Word (.docx) and RSS.
// OOXML is a zip of XML parts; a stored (uncompressed) zip writer
// with CRC-32 is enough, so no new dependency is needed.

const esc = (v) => String(v ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(bytes) {
    let crc = -1;
    for (let i = 0; i < bytes.length; i++) {
        crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
    }
    return (crc ^ -1) >>> 0;
}

// Stored-method zip: [[name, string|Uint8Array], ...] -> Uint8Array
export function zipStored(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
    const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
    for (const [name, content] of files) {
        const nameBytes = enc.encode(name);
        const data = typeof content === "string" ? enc.encode(content) : content;
        const crc = crc32(data);
        const local = new Uint8Array([
            ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0),
            ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length),
            ...u32(data.length), ...u16(nameBytes.length), ...u16(0),
            ...nameBytes]);
        chunks.push(local, data);
        central.push(new Uint8Array([
            ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800),
            ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc),
            ...u32(data.length), ...u32(data.length),
            ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0),
            ...u16(0), ...u32(0), ...u32(offset), ...nameBytes]));
        offset += local.length + data.length;
    }
    const centralSize = central.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array([
        ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length),
        ...u16(files.length), ...u32(centralSize), ...u32(offset),
        ...u16(0)]);
    const out = new Uint8Array(offset + centralSize + end.length);
    let pos = 0;
    for (const chunk of [...chunks, ...central, end]) {
        out.set(chunk, pos);
        pos += chunk.length;
    }
    return out;
}

const L = {
    fa: {title: "ترندهای گوگل — ایران", overview: "مشخصات گزارش",
        trends: "ترندها", timeline: "داده نمودار علاقه در طول زمان",
        regions: "علاقه بر اساس ناحیه", related: "عبارت‌های مرتبط",
        rising: "جستجوهای در حال رشد", rank: "رتبه", trend: "ترند",
        volume: "حجم جستجو", growth: "رشد ٪", status: "وضعیت",
        active: "فعال", lasting: "ماندگار", startedAgo: "دقیقه از شروع",
        breakdown: "عبارت‌های سازنده ترند", news: "خبرهای مرتبط",
        time: "زمان", value: "علاقه (۰ تا ۱۰۰)", name: "نام",
        query: "عبارت جستجو", formatted: "مقدار نمایشی",
        window: "بازه ترندها", hours: "ساعت گذشته", keyword: "عبارت نمودار",
        range: "بازه نمودار", generated: "زمان تولید گزارش",
        total: "تعداد ردیف‌های گزارش", empty: "داده‌ای نیست.",
        page: "صفحه", of: "از"},
    en: {title: "Google Trends — Iran", overview: "Report details",
        trends: "Trends", timeline: "Interest-over-time chart data",
        regions: "Interest by region", related: "Related queries",
        rising: "Rising queries", rank: "Rank", trend: "Trend",
        volume: "Search volume", growth: "Growth %", status: "Status",
        active: "Active", lasting: "Lasting", startedAgo: "Minutes since start",
        breakdown: "Trend breakdown terms", news: "Related news",
        time: "Time", value: "Interest (0-100)", name: "Name",
        query: "Query", formatted: "Formatted value",
        window: "Trend window", hours: "past hours", keyword: "Chart keyword",
        range: "Chart range", generated: "Generated",
        total: "Rows in this report", empty: "No data.",
        page: "Page", of: "of"},
};

function tables(data, explore, meta, lang) {
    const l = L[lang] || L.fa;
    const items = data?.items || [];
    const newsText = (x) => (x.news || [])
        .map((n) => [n.title, n.source, n.url].filter(Boolean).join(" — "))
        .join("\n");
    return [
        {name: l.overview, rows: [
            [l.title, ""],
            [l.generated, new Date().toLocaleString(lang === "fa" ? "fa-IR" : "en-US")],
            [l.window, `${meta.windowHours} ${l.hours}`],
            [l.keyword, meta.keyword || explore?.keyword || ""],
            [l.range, meta.range || ""],
            [l.total, items.length],
        ]},
        {name: l.trends, header: [l.rank, l.trend, l.volume, l.growth,
            l.status, l.startedAgo, l.breakdown, l.news],
         rows: items.map((x) => [x.rank, x.title, x.traffic,
            x.growth_percent ?? "", x.active == null ? ""
                : x.active ? l.active : l.lasting,
            x.started_ago_minutes ?? "",
            (x.breakdown || []).join("، "), newsText(x)])},
        {name: l.timeline, header: [l.time, l.value],
         rows: (explore?.timeline || []).map((p) => [p.full || p.label, p.value])},
        {name: l.regions, header: [l.name, l.value],
         rows: (explore?.regions || []).map((r) => [r.name, r.value])},
        {name: l.related, header: [l.query, l.value, l.formatted],
         rows: (explore?.related || []).map((r) => [r.query, r.value, r.formatted || ""])},
        {name: l.rising, header: [l.query, l.value, l.formatted],
         rows: (explore?.rising || []).map((r) => [r.query, r.value, r.formatted || ""])},
    ];
}

const colName = (i) => {
    let s = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
        s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
};

function sheetXml(table, lang) {
    const rows = table.header ? [table.header, ...table.rows] : table.rows;
    const width = Math.max(1, ...rows.map((r) => r.length));
    const cols = Array.from({length: width}, (_, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${i === 1 ? 34 : 18}" customWidth="1"/>`).join("");
    const body = rows.map((row, ri) => {
        const cells = row.map((v, ci) => {
            const ref = `${colName(ci)}${ri + 1}`;
            const style = table.header && ri === 0 ? 1 : 0;
            return typeof v === "number"
                ? `<c r="${ref}" s="${style}"><v>${v}</v></c>`
                : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
        }).join("");
        return `<row r="${ri + 1}">${cells}</row>`;
    }).join("");
    // Deterministic print pagination: break every 25 data rows,
    // repeat the header row, A4 with page-number footer.
    const breaks = [];
    for (let r = 26; r < rows.length; r += 25) breaks.push(r);
    const rowBreaks = breaks.length
        ? `<rowBreaks count="${breaks.length}">${breaks.map((r) =>
            `<brk id="${r}" man="1"/>`).join("")}</rowBreaks>` : "";
    const rtl = lang === "fa" ? ' rightToLeft="1"' : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"${rtl}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols><sheetData>${body}</sheetData>
<autoFilter ref="A1:${colName(width - 1)}${Math.max(1, rows.length)}"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<headerFooter><oddFooter><C>&amp;P / &amp;N</C></oddFooter></headerFooter>
${rowBreaks}</worksheet>`;
}

function buildXlsx(data, explore, meta, lang) {
    const sheets = tables(data, explore, meta, lang);
    const sheetTags = sheets.map((s, i) =>
        `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
    const rels = sheets.map((_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
        + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
    const overrides = sheets.map((_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Vazirmatn"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Vazirmatn"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1A73E8"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs>
</styleSheet>`;
    return zipStored([
        ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${overrides}</Types>`],
        ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`],
        ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheetTags}</sheets></workbook>`],
        ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`],
        ["xl/styles.xml", styles],
        ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, lang)]),
    ]);
}

function buildDocx(data, explore, meta, lang) {
    const l = L[lang] || L.fa;
    const rtl = lang === "fa";
    const pPr = rtl ? "<w:pPr><w:bidi/></w:pPr>" : "";
    const run = (text, bold = false, size = 22) =>
        `<w:r><w:rPr>${bold ? "<w:b/>" : ""}<w:rFonts w:ascii="Vazirmatn" w:hAnsi="Vazirmatn" w:cs="Vazirmatn"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>${rtl ? "<w:rtl/>" : ""}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
    const para = (text, bold = false, size = 22) =>
        `<w:p>${pPr}${run(text, bold, size)}</w:p>`;
    const cell = (text, bold = false) =>
        `<w:tc><w:tcPr>${bold ? '<w:shd w:fill="1A73E8"/>' : ""}</w:tcPr>${para(text, bold, 20)}</w:tc>`;
    const tableXml = (table) => {
        const rows = table.header ? [table.header, ...table.rows] : table.rows;
        if (!rows.length) return para(l.empty);
        const trs = rows.map((row, ri) =>
            `<w:tr>${row.map((v) => cell(v, !!table.header && ri === 0)).join("")}</w:tr>`).join("");
        return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>`
            + `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"]
                .map((b) => `<w:${b} w:val="single" w:sz="4" w:color="B0B7C3"/>`).join("")}</w:tblBorders>`
            + `${rtl ? "<w:bidiVisual/>" : ""}</w:tblPr>${trs}</w:tbl>`;
    };
    const sections = tables(data, explore, meta, lang).map((table, i) =>
        `${i ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : ""}`
        + para(table.name, true, 30) + tableXml(table)).join("");
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${para(l.title, true, 36)}${sections}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>
<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>
${rtl ? "<w:bidi/>" : ""}</w:sectPr></w:body></w:document>`;
    return zipStored([
        ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`],
        ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`],
        ["word/document.xml", document],
    ]);
}

function buildRss(data, meta, lang) {
    const l = L[lang] || L.fa;
    const items = (data?.items || []).map((x) => `  <item>
    <title>${esc(x.title)}</title>
    <link>${esc(x.news?.[0]?.url || "https://trends.google.com/trending?geo=IR")}</link>
    <guid isPermaLink="false">google-trends-iran-${meta.windowHours}h-${esc(x.rank)}-${esc(x.title)}</guid>
    <pubDate>${new Date().toUTCString()}</pubDate>
    <description>${esc(`${l.volume}: ${x.traffic || ""}`)}</description>
  </item>`).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>${esc(l.title)}</title>
  <link>https://trends.google.com/trending?geo=IR</link>
  <description>${esc(l.trends)}</description>
  <language>${lang === "fa" ? "fa-ir" : "en-us"}</language>
${items}
</channel></rss>`;
}

const MIME = {
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sheets: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    rss: "application/rss+xml; charset=utf-8",
};

/** Build one export file from the data already on screen (demo). */
export function buildTrendsExportBlob(format, data, explore, meta = {}, lang = "fa") {
    const m = {windowHours: 4, keyword: "", range: "1d", ...meta};
    if (format === "rss") {
        return new Blob([buildRss(data, m, lang)], {type: MIME.rss});
    }
    const bytes = format === "docx"
        ? buildDocx(data, explore, m, lang)
        : buildXlsx(data, explore, m, lang);
    return new Blob([bytes], {type: MIME[format] || MIME.xlsx});
}
