// Branding cache + SEO meta (branding-flash fix, 2026-12-23):
// a full branding payload REPLACES the cache (cleared logos really
// clear), a partial Settings-save payload MERGES, and applySeo
// updates the shell's meta description instead of duplicating it.
import {
    BRANDING_CACHE_KEY, readBrandingCache, writeBrandingCache,
} from "./branding";
import {applySeo} from "./magazine";

describe("branding cache write modes", () => {
    beforeEach(() => localStorage.clear());

    it("replace: a cleared logo actually clears", () => {
        writeBrandingCache(
            {siteNameFa: "نام", logoUrlLight: "/api/settings/logo/file/a.png"},
            {replace: true});
        expect(readBrandingCache().logoUrlLight)
            .toBe("/api/settings/logo/file/a.png");
        // Next full fetch: admin cleared the light logo.
        writeBrandingCache(
            {siteNameFa: "نام", logoUrlLight: "", logoUrl: "./logo.svg"},
            {replace: true});
        const cache = readBrandingCache();
        expect(cache.logoUrlLight).toBeUndefined();
        expect(cache.siteNameFa).toBe("نام");
    });

    it("replace: an all-blank payload removes the cache", () => {
        writeBrandingCache({siteNameFa: "نام"}, {replace: true});
        expect(readBrandingCache()).not.toBeNull();
        writeBrandingCache({siteNameFa: "", logoUrlLight: ""}, {replace: true});
        expect(localStorage.getItem(BRANDING_CACHE_KEY)).toBeNull();
        expect(readBrandingCache()).toBeNull();
    });

    it("merge: a partial Settings-save payload keeps untouched keys", () => {
        writeBrandingCache(
            {siteName: "Legacy", siteNameFa: "قدیمی",
             logoUrlLight: "/api/settings/logo/file/a.png"},
            {replace: true});
        // Settings broadcast omits siteName entirely.
        writeBrandingCache({siteNameFa: "جدید", logoUrlLight: "/x.png"});
        const cache = readBrandingCache();
        expect(cache.siteName).toBe("Legacy");
        expect(cache.siteNameFa).toBe("جدید");
        expect(cache.logoUrlLight).toBe("/x.png");
    });
});

describe("applySeo meta description", () => {
    beforeEach(() => {
        document.head.innerHTML =
            '<meta name="description" content="factory meta">' +
            '<meta property="og:title" content="Factory">';
        document.title = "Factory";
    });

    it("updates the existing meta instead of duplicating it", () => {
        const cleanup = applySeo({
            title: "Page | Custom", description: "page meta",
            canonicalPath: "/magazine", lang: "fa",
        });
        const metas = document.querySelectorAll('meta[name="description"]');
        expect(metas).toHaveLength(1);
        expect(metas[0].getAttribute("content")).toBe("page meta");
        const og = document.querySelectorAll('meta[property="og:title"]');
        expect(og).toHaveLength(1);
        expect(og[0].getAttribute("content")).toBe("Page | Custom");
        cleanup();
        expect(document.querySelector('meta[name="description"]')
            .getAttribute("content")).toBe("factory meta");
        expect(document.querySelector('meta[property="og:title"]')
            .getAttribute("content")).toBe("Factory");
        expect(document.title).toBe("Factory");
    });
});
