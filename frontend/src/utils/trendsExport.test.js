import {buildTrendsExportBlob, zipStored} from "./trendsExport";

const data = {items: [
    {rank: 1, title: "قیمت طلا", traffic: "2K+", traffic_num: 2000,
     growth_percent: 600, started_ago_minutes: 120, active: true,
     breakdown: ["قیمت طلا امروز"],
     news: [{title: "خبر نمونه", url: "https://example.com", source: "نمونه"}]},
    {rank: 2, title: "فوتبال", traffic: "500+", traffic_num: 500,
     growth_percent: 400, started_ago_minutes: 180, active: false,
     breakdown: [], news: []},
]};
const explore = {keyword: "قیمت طلا",
    timeline: [{label: "روز ۱", full: "روز ۱", value: 55}],
    regions: [{name: "تهران", value: 100}],
    related: [{query: "قیمت امروز طلا", value: 100, formatted: "۱۰۰"}],
    rising: [{query: "قیمت طلا امروز", value: 900, formatted: "افزایش ناگهانی"}]};
const meta = {windowHours: 4, keyword: "قیمت طلا", range: "1d"};

const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
const text = async (blob) => new TextDecoder().decode(await bytes(blob));

test("zipStored writes a readable stored zip", async () => {
    const zip = zipStored([["a.txt", "سلام"]]);
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(new TextDecoder().decode(zip)).toContain("a.txt");
});

test.each(["xlsx", "sheets", "docx"])(
    "%s export is a real OOXML zip with Persian RTL content", async (format) => {
        const blob = buildTrendsExportBlob(format, data, explore, meta, "fa");
        const body = await text(blob);
        expect([...(await bytes(blob)).slice(0, 4)])
            .toEqual([0x50, 0x4b, 0x03, 0x04]);
        expect(body).toContain("قیمت طلا");
        expect(body).toContain("Vazirmatn");
        expect(blob.size).toBeGreaterThan(1000);
    });

test("rss export is valid Persian RSS", async () => {
    const blob = buildTrendsExportBlob("rss", data, explore, meta, "fa");
    const body = await text(blob);
    expect(body).toContain('<rss version="2.0">');
    expect(body).toContain("<title>قیمت طلا</title>");
    expect(body).toContain("<language>fa-ir</language>");
});

test("compare export carries geo, all terms, category and property", async () => {
    const compareExplore = {
        keywords: ["gold", "silver"], geo: "DE",
        timeline: [{label: "Mon", full: "Monday", values: [40, 20], value: 40}],
        averages: [40, 20],
        regions: [{name: "Berlin", values: [100, 55], value: 100}],
        related_by_keyword: {gold: [{query: "gold price", value: 100}],
            silver: [{query: "silver price", value: 90}]},
        rising_by_keyword: {gold: [{query: "gold today", value: 900,
            formatted: "Breakout"}]},
        related: [{query: "gold price", value: 100}],
        rising: [{query: "gold today", value: 900}],
    };
    const compareMeta = {windowHours: 24, keyword: "gold",
        keywords: ["gold", "silver"], geo: "DE", geoName: "Germany",
        range: "7d", exploreCategory: 7, exploreCategoryLabel: "Finance",
        property: "news", propertyLabel: "News Search"};
    const body = await text(buildTrendsExportBlob(
        "xlsx", data, compareExplore, compareMeta, "en"));
    for (const expected of ["Google Trends — Germany", "gold | silver",
            "Finance", "News Search", "Berlin", "silver price", "Breakout"]) {
        expect(body).toContain(expected);
    }
    const rss = await text(buildTrendsExportBlob(
        "rss", data, compareExplore, compareMeta, "en"));
    expect(rss).toContain("https://trends.google.com/trending?geo=DE");
    expect(rss).toContain("google-trends-de-24h-");
    const worldwide = await text(buildTrendsExportBlob("rss", data,
        compareExplore, {...compareMeta, geo: "", geoName: "Worldwide"}, "en"));
    expect(worldwide).toContain("<title>Google Trends — Worldwide</title>");
    expect(worldwide).toContain("google-trends-worldwide-24h-");
});
