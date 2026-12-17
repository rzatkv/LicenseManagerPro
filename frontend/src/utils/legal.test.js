/**
 * Legal editor helpers: client sanitizer mirror, seed conversion,
 * TOC extraction. The server allowlist (backend/services/legal.py)
 * is authoritative; these keep paste/preview/demo equally safe.
 */
import {
    legalSeedPage, legalWordCount, sanitizeLegalHtml, tocFromHtml,
} from "./legal";

describe("sanitizeLegalHtml", () => {
    test("strips scripts, handlers and javascript: URLs", () => {
        const clean = sanitizeLegalHtml(
            '<h2 onclick="alert(1)">عنوان</h2><script>alert(1)</script>'
            + '<p><a href="javascript:alert(1)">بد</a>'
            + '<a href="https://example.com" target="_blank">خوب</a></p>'
            + '<img src="x" onerror="alert(1)">'
            + '<iframe src="https://evil.example"></iframe>');
        expect(clean).not.toContain("script");
        expect(clean).not.toContain("onclick");
        expect(clean).not.toContain("onerror");
        expect(clean).not.toContain("javascript:");
        expect(clean).not.toContain("iframe");
        expect(clean).toContain('href="https://example.com"');
        expect(clean).toContain('rel="noopener noreferrer"');
    });

    test("keeps editor formatting and safe styles only", () => {
        const clean = sanitizeLegalHtml(
            '<p style="text-align:center;font-size:18px;position:fixed;'
            + 'background:url(javascript:x)"><strong>مهم</strong> '
            + '<span style="color:#c1165e">رنگی</span></p>'
            + '<table><tbody><tr><td colspan="2">سلول</td></tr></tbody></table>');
        expect(clean).toContain("text-align: center");
        expect(clean).toContain("font-size: 18px");
        expect(clean).toContain("color: #c1165e");
        expect(clean).not.toContain("position");
        expect(clean).not.toContain("url(");
        expect(clean).toContain('<td colspan="2">سلول</td>');
    });

    test("protocol-relative URLs are dropped", () => {
        const clean = sanitizeLegalHtml(
            '<a href="//evil.example">x</a><img src="//evil.example/a.png">');
        expect(clean).not.toContain("evil.example");
    });
});

describe("legalSeedPage", () => {
    test("privacy fa seed carries the existing sections as HTML", () => {
        const page = legalSeedPage("privacy", "fa");
        expect(page.title).toBe("حریم خصوصی");
        expect(page.highlights).toHaveLength(3);
        expect(page.html).toContain("<h2>دامنه و مسئول داده</h2>");
        expect(page.html).toContain("<ul><li>");
        expect(legalWordCount(page.html)).toBeGreaterThan(300);
    });

    test("terms en seed", () => {
        const page = legalSeedPage("terms", "en");
        expect(page.title).toBe("Terms of Service");
        expect(page.html).toContain("<h2>Refunds</h2>");
    });
});

describe("tocFromHtml", () => {
    test("extracts h2/h3 with unique anchor ids", () => {
        const {toc, html} = tocFromHtml(
            "<h2>بخش یک</h2><p>x</p><h3>زیربخش</h3><h2>بخش یک</h2>");
        expect(toc.map((item) => item.text))
            .toEqual(["بخش یک", "زیربخش", "بخش یک"]);
        expect(new Set(toc.map((item) => item.id)).size).toBe(3);
        toc.forEach((item) => {
            expect(html).toContain(`id="${item.id}"`);
        });
    });
});
