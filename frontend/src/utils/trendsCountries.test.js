import fs from "fs";
import path from "path";
import {getTrendsCountries, TRENDS_COUNTRY_CODES}
    from "./trendsCountries";
import {filterCountries} from "./trendsExplore";

const byCode = (list) => Object.fromEntries(
    list.map((c) => [c.code, c]));

test("250 countries (249 ISO + XK), 251 with Worldwide", () => {
    expect(TRENDS_COUNTRY_CODES).toHaveLength(250);
    expect(new Set(TRENDS_COUNTRY_CODES).size).toBe(250);
    expect(TRENDS_COUNTRY_CODES).toContain("XK");
    for (const lang of ["fa", "en"]) {
        const countries = getTrendsCountries(lang);
        expect(countries).toHaveLength(250);
        // The selector prepends the Worldwide ("") option.
        expect([{code: ""}, ...countries]).toHaveLength(251);
        expect(new Set(countries.map((c) => c.code)).size).toBe(250);
    }
});

test("code set is exactly backend geoip COUNTRIES + XK", () => {
    const geoip = fs.readFileSync(path.join(
        __dirname, "..", "..", "..", "backend", "services",
        "geoip.py"), "utf8");
    const block = geoip.match(/COUNTRIES[^=]*= \{([\s\S]*?)\n\}/);
    expect(block).not.toBeNull();
    const backendCodes = [...block[1].matchAll(/"([A-Z]{2})":/g)]
        .map((m) => m[1]);
    expect(backendCodes).toHaveLength(249);
    expect([...TRENDS_COUNTRY_CODES].sort())
        .toEqual([...backendCodes, "XK"].sort());
});

test("countries missing from locations.js are now offered", () => {
    // The old selector listed only the 193 locations.js countries;
    // these 57 backend-valid geos were unreachable.
    const missingBefore = ["AI", "AQ", "AS", "AW", "AX", "BL", "BM",
        "BQ", "BV", "CC", "CK", "CO", "CW", "CX", "EE", "EH", "FK",
        "FO", "GF", "GG", "GI", "GL", "GP", "GS", "GU", "HM", "IM",
        "IO", "JE", "KY", "MF", "MP", "MQ", "MS", "MV", "NC", "NF",
        "NU", "PF", "PM", "PN", "PR", "RE", "SD", "SH", "SJ", "SX",
        "TC", "TF", "TK", "TM", "UM", "UY", "VG", "VI", "WF", "YT"];
    expect(missingBefore).toHaveLength(57);
    for (const code of missingBefore) {
        expect(TRENDS_COUNTRY_CODES).toContain(code);
    }
});

test("fa/en names: locations override, Intl fallback, XK pinned", () => {
    const fa = byCode(getTrendsCountries("fa"));
    const en = byCode(getTrendsCountries("en"));
    // locations.js names win where available (MO differs from Intl).
    expect(fa.IR.name).toBe("ایران");
    expect(en.IR.name).toBe("Iran");
    expect(fa.DE.name).toBe("آلمان");
    expect(fa.MO.name).toBe("ماکائو");
    expect(en.MO.name).toBe("Macau");
    // Not in locations.js: Intl.DisplayNames localizes them.
    expect(fa.AQ.name).toBe("جنوبگان");
    expect(en.AQ.name).toBe("Antarctica");
    expect(fa.EE.name).toBe("استونی");
    expect(en.EE.name).toBe("Estonia");
    expect(fa.CO.name).toBe("کلمبیا");
    expect(fa.UY.name).toBe("اروگوئه");
    expect(fa.TM.name).toBe("ترکمنستان");
    // XK is pinned in both languages.
    expect(fa.XK.name).toBe("کوزوو");
    expect(en.XK.name).toBe("Kosovo");
    // Both languages ride along for search, and no name is a raw code.
    for (const c of Object.values(fa)) {
        expect(c.nameFa).toBeTruthy();
        expect(c.nameEn).toBeTruthy();
        expect(c.nameFa).not.toBe(c.code);
        expect(c.nameEn).not.toBe(c.code);
        expect(c.name).toBe(c.nameFa);
    }
    for (const c of Object.values(en)) {
        expect(c.name).toBe(c.nameEn);
    }
});

test("selector search matches fa name, en name and code", () => {
    const fa = getTrendsCountries("fa");
    const en = getTrendsCountries("en");
    const codes = (list, q) => filterCountries(list, q)
        .map((c) => c.code);
    expect(codes(fa, "جنوبگان")).toEqual(["AQ"]);
    expect(codes(fa, "antarctica")).toEqual(["AQ"]);
    expect(codes(en, "استونی")).toEqual(["EE"]);
    expect(codes(en, "estonia")).toEqual(["EE"]);
    expect(codes(fa, "کوزوو")).toEqual(["XK"]);
    expect(codes(en, "kosovo")).toEqual(["XK"]);
    expect(codes(fa, "xk")).toEqual(["XK"]);
    expect(filterCountries(fa, "")).toHaveLength(250);
});

test("countries are sorted by their localized name", () => {
    for (const lang of ["fa", "en"]) {
        const names = getTrendsCountries(lang).map((c) => c.name);
        const collator = new Intl.Collator(lang);
        expect(names).toEqual(
            [...names].sort((a, b) => collator.compare(a, b)));
    }
});
