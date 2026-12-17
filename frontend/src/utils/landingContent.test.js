import {
    LANDING_SECTIONS, seedLandingSection, normalizeLandingSection,
    normalizeLandingSections,
} from "./landingContent";

test("every section seeds in fa and en", () => {
    for (const section of LANDING_SECTIONS) {
        const fa = seedLandingSection(section, "fa");
        const en = seedLandingSection(section, "en");
        expect(Object.keys(fa).length).toBeGreaterThan(0);
        expect(Object.keys(en)).toEqual(Object.keys(fa));
    }
    expect(seedLandingSection("faq", "fa").items).toHaveLength(9);
    expect(seedLandingSection("slider", "en").slides).toHaveLength(4);
    expect(seedLandingSection("trust", "fa").cards).toHaveLength(4);
});

test("published content wins, blank scalars fall back to seed", () => {
    const merged = normalizeLandingSection("faq", {
        title: "پرسش‌های تازه", subtitle: "  ",
        items: [{question: "ق؟", answer: "پ", category: "custom",
                 enabled: true}],
        updated_by: "admin@example.com",
    }, "fa");
    expect(merged.title).toBe("پرسش‌های تازه");
    expect(merged.subtitle).toBe(seedLandingSection("faq", "fa").subtitle);
    expect(merged.items).toHaveLength(1);
    expect(merged.updated_by).toBeUndefined();
});

test("null sections normalize to full seed", () => {
    const all = normalizeLandingSections(null, "en");
    expect(Object.keys(all)).toEqual(LANDING_SECTIONS);
    expect(all.header.nav_items).toHaveLength(4);
});
