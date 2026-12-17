import {mockRequest, resetDemoData} from "./demoData";

beforeAll(() => resetDemoData());

test("demo trending respects geo (default IR, other country)", async () => {
    const iran = await mockRequest("GET", "/analytics/trends?hours=4");
    expect(iran.geo).toBe("IR");
    expect(iran.items[0].title).toBe("حداقل دستمزد");
    const germany = await mockRequest(
        "GET", "/analytics/trends?geo=DE&hours=4&sort=volume");
    expect(germany.geo).toBe("DE");
    expect(germany.items[0].traffic_num)
        .toBeGreaterThanOrEqual(germany.items[1].traffic_num);
});

test("demo worldwide trending is unsupported, explore still works", async () => {
    // Google's Trending-now list is per country; geo="" must not
    // return invented (or US-default) rows as worldwide trending.
    for (const path of ["/analytics/trends?geo=&hours=24",
            "/analytics/trends?geo=&hours=4&category=17"
            + "&active_only=true&sort=volume"]) {
        const worldwide = await mockRequest("GET", path);
        expect(worldwide.geo).toBe("");
        expect(worldwide.items).toEqual([]);
        expect(worldwide.total).toBe(0);
        expect(worldwide.error).toBe("worldwide_trending_unsupported");
    }
    const explore = await mockRequest("GET",
        "/analytics/trends/explore?keyword=football&geo=&range=1d&lang=en");
    expect(explore.geo).toBe("");
    expect(explore.error).toBeNull();
    expect(explore.timeline.length).toBeGreaterThan(0);
    expect(explore.regions.map((r) => r.name)).toContain("United States");
});

test("demo explore compares up to five terms with grouped related", async () => {
    const out = await mockRequest("GET",
        "/analytics/trends/explore?keywords=gold|silver&geo=DE"
        + "&range=7d&category=7&property=news&lang=en");
    expect(out.keywords).toEqual(["gold", "silver"]);
    expect(out.geo).toBe("DE");
    expect(out.range).toBe("7d");
    expect(out.explore_category).toBe(7);
    expect(out.property).toBe("news");
    expect(out.timeline.length).toBeGreaterThan(10);
    expect(out.timeline[0].values).toHaveLength(2);
    expect(out.series.map((s) => s.keyword)).toEqual(["gold", "silver"]);
    expect(out.averages).toHaveLength(2);
    expect(out.regions[0].values).toHaveLength(2);
    expect(Object.keys(out.related_by_keyword)).toEqual(["gold", "silver"]);
    expect(out.related).toEqual(out.related_by_keyword.gold);
    expect(out.rising_by_keyword.silver[0].formatted).toBe("Breakout");
});

test("demo explore worldwide regions are countries, legacy keyword works", async () => {
    const out = await mockRequest("GET",
        "/analytics/trends/explore?keyword=football&geo=&range=1h&lang=en");
    expect(out.keywords).toEqual(["football"]);
    expect(out.regions.map((r) => r.name)).toContain("United States");
    expect(out.timeline[0].values).toHaveLength(1);
});

test("demo trends/explore accept newly offered geos (AQ, XK)", async () => {
    for (const geo of ["AQ", "XK"]) {
        const trending = await mockRequest(
            "GET", `/analytics/trends?geo=${geo}&hours=4`);
        expect(trending.geo).toBe(geo);
        expect(trending.items.length).toBeGreaterThan(0);
        const explore = await mockRequest("GET",
            `/analytics/trends/explore?keyword=football&geo=${geo}`
            + "&range=1d&lang=fa");
        expect(explore.geo).toBe(geo);
        expect(explore.timeline.length).toBeGreaterThan(0);
        expect(explore.regions.length).toBeGreaterThan(0);
    }
});
