import {addCompareTerm, countryBadgeCode, filterCountries, MAX_COMPARE,
    normalizeExplore, removeCompareTerm, setFirstTerm}
    from "./trendsExplore";

test("countryBadgeCode normalizes codes for the SVG badge", () => {
    expect(countryBadgeCode("IR")).toBe("IR");
    expect(countryBadgeCode(" de ")).toBe("DE");
    expect(countryBadgeCode("")).toBe("");
    expect(countryBadgeCode("USA")).toBe("");
    expect(countryBadgeCode(null)).toBe("");
});

test("filterCountries matches fa name, en name and code", () => {
    const countries = [
        {code: "IR", name: "ایران", nameEn: "Iran", nameFa: "ایران"},
        {code: "DE", name: "آلمان", nameEn: "Germany", nameFa: "آلمان"},
        {code: "TR", name: "ترکیه", nameEn: "Türkiye", nameFa: "ترکیه"},
    ];
    expect(filterCountries(countries, "آلمان").map((c) => c.code))
        .toEqual(["DE"]);
    expect(filterCountries(countries, "germ").map((c) => c.code))
        .toEqual(["DE"]);
    expect(filterCountries(countries, "tr").map((c) => c.code))
        .toEqual(["TR"]);
    // Arabic ي/ك and missing diacritics still match.
    expect(filterCountries(countries, "تركيه").map((c) => c.code))
        .toEqual(["TR"]);
    expect(filterCountries(countries, "turkiye").map((c) => c.code))
        .toEqual(["TR"]);
    expect(filterCountries(countries, "")).toHaveLength(3);
});

test("compare list: add dedupes and caps at five", () => {
    let list = [];
    for (const term of ["a", "b", "c", "d", "e"]) {
        const r = addCompareTerm(list, term);
        expect(r.added).toBe(true);
        list = r.keywords;
    }
    expect(list).toHaveLength(MAX_COMPARE);
    expect(addCompareTerm(list, "f"))
        .toEqual({keywords: list, added: false, reason: "full"});
    expect(addCompareTerm(["Gold"], " gold ").reason).toBe("duplicate");
    expect(addCompareTerm([], "  ").reason).toBe("empty");
});

test("setFirstTerm replaces main term, moves existing, keeps rest", () => {
    expect(setFirstTerm([], "gold")).toEqual(["gold"]);
    expect(setFirstTerm(["gold", "silver"], "oil"))
        .toEqual(["oil", "silver"]);
    expect(setFirstTerm(["gold", "silver", "oil"], "oil"))
        .toEqual(["oil", "gold", "silver"]);
    expect(removeCompareTerm(["gold", "silver"], "GOLD"))
        .toEqual(["silver"]);
});

test("normalizeExplore handles the multi-keyword contract", () => {
    const out = normalizeExplore({
        keywords: ["gold", "silver"],
        timeline: [
            {label: "Mon", full: "Monday", values: [40, 20], value: 40},
            {label: "Tue", full: "Tuesday", values: [80, 60], value: 80},
        ],
        averages: [60, 40],
        regions: [{name: "Tehran", values: [100, 55], value: 100}],
        related_by_keyword: {
            gold: [{query: "gold price", value: 100, formatted: "100"}],
            silver: {related: [{query: "silver price", value: 90}]},
        },
        rising_by_keyword: [
            {keyword: "gold", rising: [{query: "gold today", value: 900,
                formatted: "Breakout"}]},
        ],
        related: [{query: "gold price", value: 100}],
        rising: [{query: "gold today", value: 900}],
    });
    expect(out.keywords).toEqual(["gold", "silver"]);
    expect(out.points.map((p) => p.values)).toEqual([[40, 20], [80, 60]]);
    expect(out.averages).toEqual([60, 40]);
    expect(out.regions).toEqual([{name: "Tehran", values: [100, 55]}]);
    expect(out.relatedGroups.map((g) => g.keyword))
        .toEqual(["gold", "silver"]);
    expect(out.relatedGroups[1].items[0].query).toBe("silver price");
    expect(out.risingGroups[0].items[0].formatted).toBe("Breakout");
});

test("normalizeExplore builds points from series without timeline", () => {
    const out = normalizeExplore({
        series: [
            {keyword: "a", values: [10, 30], average: 20},
            {keyword: "b", values: [5, 15], average: 10},
        ],
        labels: [{label: "x"}, {label: "y"}],
        regions: {a: [{name: "R1", value: 100}],
            b: [{name: "R1", value: 40}, {name: "R2", value: 70}]},
    });
    expect(out.keywords).toEqual(["a", "b"]);
    expect(out.points.map((p) => [p.label, ...p.values]))
        .toEqual([["x", 10, 5], ["y", 30, 15]]);
    expect(out.averages).toEqual([20, 10]);
    expect(out.regions).toEqual([
        {name: "R1", values: [100, 40]},
        {name: "R2", values: [0, 70]},
    ]);
});

test("normalizeExplore keeps legacy single-keyword responses working", () => {
    const out = normalizeExplore({
        keyword: "قیمت طلا",
        timeline: [{label: "روز ۱", value: 55}, {label: "روز ۲", value: 65}],
        regions: [{name: "تهران", value: 100}],
        related: [{query: "قیمت امروز طلا", value: 100, formatted: "۱۰۰"}],
        rising: [{query: "قیمت طلا امروز", value: 900}],
    });
    expect(out.keywords).toEqual(["قیمت طلا"]);
    expect(out.points.map((p) => p.values)).toEqual([[55], [65]]);
    expect(out.averages).toEqual([60]);
    expect(out.regions).toEqual([{name: "تهران", values: [100]}]);
    expect(out.relatedGroups).toBeNull();
    expect(out.related[0].query).toBe("قیمت امروز طلا");
});
