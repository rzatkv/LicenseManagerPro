"use client";
// Branding (v3.0.17): the browser tab title + favicon follow the
// effective site_name / logos everywhere. index.html still ships
// the defaults for the first paint; every page that knows the
// branding keeps document.title and the favicon link in sync with
// it. The values come from ONE shared public source — GET
// /auth/branding (the login page reads it without auth; GET
// /settings needs auth) — and a Settings save broadcasts the new
// values immediately (no reload) via a window CustomEvent that
// Layout and the login page listen to. Two logos (v3.0.17): one per theme — the
// active theme's logo is used, falling back as resolveLogoUrl
// describes; the repo default stays the LicenseManagerPro logo.
//
// Next.js migration (2026-12-13) — NO-BRANDING-FLASH: the old flow
// rendered the hardcoded defaults first and swapped in the fetched
// branding after mount, so every load visibly flashed
// "LicenseManagerPro" before the configured name/logo appeared.
// Two mechanisms now prevent that:
//  1. A localStorage cache ("lmp-branding", written on every
//     branding fetch/save) seeds the React state, so repeat visits
//     render the configured branding on the very first paint.
//  2. public/branding-init.js — a synchronous first-in-<head>
//     script — applies the cached title, meta description and
//     favicon BEFORE first paint, from the same cache.
//  On a first-ever visit (no cache yet) the brand blocks stay
//  neutral (no logo, no name) until the branding fetch settles —
//  the default is never rendered as if it were the configuration.
//  The meta description (site_meta_description setting) travels
//  the same path: cached, pre-paint, and runtime-updated.
import {BASE_PATH} from "../config";

export const DEFAULT_SITE_NAME = "License Manager Pro";
export const DEFAULT_SITE_NAME_FA = "لایسنس منیجر پرو";
export const DEFAULT_SITE_NAME_EN = "LicenseManagerPro";
export const DEFAULT_LOGO_URL = "./logo.svg";
export const DEFAULT_META_DESCRIPTION =
    "License Manager Pro - product license verification and admin panel";
export const BRANDING_CHANGED_EVENT = "lmp:branding-changed";
export const BRANDING_CACHE_KEY = "lmp-branding";

// Picks the panel's display name for the UI language (v3.0.20):
// the Persian name shows ONLY when the language is Persian; the
// English name shows in every other language (not just English).
// A legacy custom site_name (pre-v3.0.20, when there was a single
// name) is the fallback for both languages; the factory default
// "License Manager Pro" does NOT count as a custom name, so a fresh
// install shows the per-language defaults above. Accepts both
// camelCase and snake_case keys, like resolveLogoUrl.
export function resolveSiteName(branding = {}, lang) {
    const clean = (v) => (v && String(v).trim() ? String(v).trim() : "");
    const fa = clean(branding.siteNameFa ?? branding.site_name_fa);
    const en = clean(branding.siteNameEn ?? branding.site_name_en);
    const legacy = clean(branding.siteName ?? branding.site_name);
    const customLegacy = legacy && legacy !== DEFAULT_SITE_NAME ? legacy : "";
    if (lang === "fa") return fa || customLegacy || DEFAULT_SITE_NAME_FA;
    return en || customLegacy || DEFAULT_SITE_NAME_EN;
}

// Sets the tab title to the given name (or the default when it is
// blank) and returns the value actually applied.
export function applySiteName(name) {
    const value = name && String(name).trim() ? String(name).trim() : DEFAULT_SITE_NAME;
    if (typeof document !== "undefined") document.title = value;
    return value;
}

// Sets the <meta name="description"> content (Next.js migration,
// 2026-12-13: the tag is admin-configurable via the
// site_meta_description setting). Blank resets to the factory
// default. Returns the value actually applied.
export function applyMetaDescription(text) {
    const value = text && String(text).trim() ? String(text).trim().slice(0, 160) : DEFAULT_META_DESCRIPTION;
    if (typeof document !== "undefined") {
        let meta = document.querySelector('meta[name="description"]');
        if (!meta) {
            meta = document.createElement("meta");
            meta.setAttribute("name", "description");
            document.head.appendChild(meta);
        }
        meta.setAttribute("content", value);
    }
    return value;
}

// Sets the tab favicon to the given logo URL (or the default logo
// when it is blank) and returns the value actually applied. A logo
// that fails to load falls back to the default instead of leaving a
// broken tab icon; the type attribute is only kept for the default
// SVG so other formats (PNG data URLs, …) are sniffed by content.
export function applyLogoUrl(url) {
    // v3.0.31: absolutize like resolveLogoUrl — a "./"-relative
    // favicon would 404 the same way after a client-side navigation.
    const value = absolutizeLogoUrl(url && String(url).trim() ? String(url).trim() : DEFAULT_LOGO_URL);
    if (typeof document === "undefined") return value;
    let link = document.querySelector("link[rel~='icon']");
    if (!link) {
        link = document.createElement("link");
        link.rel = "icon";
        document.head.appendChild(link);
    }
    delete link.dataset.brandingFallback;
    link.onerror = () => {
        if (link.dataset.brandingFallback) return;
        link.dataset.brandingFallback = "1";
        link.setAttribute("type", "image/svg+xml");
        // v3.0.37: the fallback MUST be absolutized too. The old code
        // wrote the raw relative "./logo.svg" here; after a
        // client-side Navigate the document URL can be the slash-less
        // mount ("/LicenseManagerPro"), against which "./logo.svg"
        // resolves to the host root ("/logo.svg") and 404s — measured
        // live: every unknown-path redirect produced one host-root
        // /logo.svg 404. absolutizeLogoUrl pins it to the deployment
        // base, so the fallback loads on every page in both builds.
        link.href = absolutizeLogoUrl(DEFAULT_LOGO_URL);
    };
    if (value === DEFAULT_LOGO_URL) link.setAttribute("type", "image/svg+xml");
    else link.removeAttribute("type");
    link.href = value;
    // Installed-app / home-screen icon follows the same logo.
    const apple = document.querySelector("link[rel='apple-touch-icon']");
    if (apple) apple.href = value;
    return value;
}

// Picks the logo for the active theme (v3.0.17, dual logos):
// the theme-specific URL first, then the other theme's URL (if only
// one logo is set, it is used in both themes), then the legacy shared
// logo_url, then the default. Blank values count as unset. Accepts
// both camelCase ({logoUrlLight, …}) and snake_case ({logo_url_light,
// …}) keys, so API payloads and form state work unchanged.
//
// Next.js migration (2026-12-13) — ROUTE-PROOF logo URLs: a
// "./"-relative logo (the seed "./logo.svg") resolves against the
// CURRENT document URL, and the app navigates client-side, so
// "./logo.svg" silently became /logo.svg and 404'd on the deployed
// demo in every screenshot. A logo URL is therefore absolutized
// against the DEPLOYMENT BASE — the build-time BASE_PATH from
// config.js ("" live, "/LicenseManagerPro" on the demo) — so the
// logo loads on every page in both builds. Absolute http(s)/data:/
// blob: URLs and root-absolute "/..." paths (server uploads) pass
// through untouched. The old script-src regex that derived the base
// from the running bundle's <script src> for /static/js/main.*.js
// is gone: there is no main.*.js bundle in a Next.js build.
export function absolutizeLogoUrl(url) {
    if (!url) return url;
    const u = String(url).trim();
    if (!u) return u;
    if (/^(https?:|data:|blob:|\/\/)/i.test(u)) return u;
    if (u.startsWith("/")) return u;
    const rel = u.replace(/^\.\//, "").replace(/^\/+/, "");
    return `${BASE_PATH}/${rel}`;
}
export function resolveLogoUrl(branding = {}, isDark) {
    const clean = (v) => (v && String(v).trim() ? String(v).trim() : "");
    const light = clean(branding.logoUrlLight ?? branding.logo_url_light);
    const dark = clean(branding.logoUrlDark ?? branding.logo_url_dark);
    const legacy = clean(branding.logoUrl ?? branding.logo_url);
    const specific = isDark ? dark : light;
    const other = isDark ? light : dark;
    return absolutizeLogoUrl(specific || other || legacy || DEFAULT_LOGO_URL);
}

// --- Branding cache (Next.js migration, 2026-12-13) -----------------
// The last branding the server (or demo mock) served, kept in
// localStorage so the next load renders the CONFIGURED branding on
// the first paint instead of flashing the factory defaults while
// GET /auth/branding is in flight. branding-init.js reads the same
// key before first paint (title, meta description, favicon); Login
// and Layout seed their state from it. A corrupt or foreign value
// is ignored, never rendered. The cache is only ever written from a
// real branding payload (fetch or Settings save), never from
// defaults — a first visit with no cache keeps the brand blocks
// neutral until the fetch settles.
const CACHE_LIMITS = {
    siteName: 100, siteNameFa: 100, siteNameEn: 100,
    logoUrl: 200000, logoUrlLight: 200000, logoUrlDark: 200000,
    siteMetaDescription: 160,
};
function sanitizeBrandingCache(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out = {};
    for (const [key, limit] of Object.entries(CACHE_LIMITS)) {
        const v = raw[key];
        if (typeof v === "string" && v.trim()) out[key] = v.trim().slice(0, limit);
    }
    return Object.keys(out).length ? out : null;
}
export function readBrandingCache() {
    try {
        if (typeof localStorage === "undefined") return null;
        return sanitizeBrandingCache(JSON.parse(localStorage.getItem(BRANDING_CACHE_KEY)));
    } catch (e) {
        return null;
    }
}
// Writes a branding payload into the cache. Two modes
// (branding-flash fix, 2026-12-23):
//  - merge (default): a PARTIAL payload (a Settings save broadcast,
//    which may omit keys it did not touch — e.g. the legacy
//    siteName) is merged over the cache; blank/absent values do
//    not erase cached ones.
//  - replace: a FULL payload (every GET /auth/branding fetch) is
//    authoritative — it replaces the cache wholesale, so a logo
//    or name the admin CLEARED actually clears instead of the
//    stale cached value flashing back on the next load. An
//    all-blank full payload removes the cache entirely (the next
//    visit starts neutral, like a first visit).
export function writeBrandingCache(patch = {}, {replace = false} = {}) {
    try {
        if (typeof localStorage === "undefined") return;
        const next = replace
            ? sanitizeBrandingCache(patch)
            : sanitizeBrandingCache({...(readBrandingCache() || {}), ...patch});
        if (!next) {
            if (replace) localStorage.removeItem(BRANDING_CACHE_KEY);
            return;
        }
        localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(next));
    } catch (e) {}
}
// Normalizes a /auth/branding payload (snake_case) into cache shape.
export function brandingPayloadToCache(data = {}) {
    return {
        siteName: data.site_name || "",
        siteNameFa: data.site_name_fa || "",
        siteNameEn: data.site_name_en || "",
        logoUrl: data.logo_url || "",
        logoUrlLight: data.logo_url_light || "",
        logoUrlDark: data.logo_url_dark || "",
        siteMetaDescription: data.site_meta_description || "",
    };
}

// Applies the full branding (tab title + favicon + meta
// description) in one call. The favicon follows the theme-matching
// logo (falling back to the light logo when no dark logo is set, via
// resolveLogoUrl). The tab title follows the per-language display
// name: Persian only in fa, English in every other language
// (resolveSiteName). The meta description follows the
// site_meta_description setting, defaulting to the factory text.
export function applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription} = {}, isDark, lang) {
    return {
        siteName: applySiteName(resolveSiteName({siteName, siteNameFa, siteNameEn}, lang)),
        logoUrl: applyLogoUrl(resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)),
        siteMetaDescription: applyMetaDescription(siteMetaDescription),
    };
}

// Broadcasts a branding change (site name and/or logos and/or meta
// description) to every mounted page — Layout picks it up and updates
// the sidebar brand, the logo and the tab title without a reload; the
// login page (v3.0.18) picks it up too, so an already-open login page
// updates live. (Changes made in ANOTHER tab cannot arrive this way —
// window events do not cross tabs — so the login page also refetches
// on focus / visibilitychange.)
export function notifyBrandingChanged({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription} = {}) {
    if (typeof window === "undefined" || typeof window.CustomEvent !== "function") return;
    window.dispatchEvent(new window.CustomEvent(BRANDING_CHANGED_EVENT, {detail: {siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}}));
}
