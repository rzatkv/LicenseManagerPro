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
export const DEFAULT_SITE_NAME = "License Manager Pro";
export const DEFAULT_SITE_NAME_FA = "لایسنس منیجر پرو";
export const DEFAULT_SITE_NAME_EN = "LicenseManagerPro";
export const DEFAULT_LOGO_URL = "./logo.svg";
export const BRANDING_CHANGED_EVENT = "lmp:branding-changed";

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
    return value;
}

// Picks the logo for the active theme (v3.0.17, dual logos):
// the theme-specific URL first, then the other theme's URL (if only
// one logo is set, it is used in both themes), then the legacy shared
// logo_url, then the default. Blank values count as unset. Accepts
// both camelCase ({logoUrlLight, …}) and snake_case ({logo_url_light,
// …}) keys, so API payloads and form state work unchanged.
//
// v3.0.31 — ROUTE-PROOF logo URLs: a "./"-relative logo (the seed
// "./logo.svg") resolves against the CURRENT document URL, and the
// app navigates client-side (e.g. the normal build's catch-all sends
// /LicenseManagerPro/ -> "/", and every inner page is a different
// path), so "./logo.svg" silently became /logo.svg and 404'd on the
// deployed demo in every screenshot. A logo URL is therefore
// absolutized against the DEPLOYMENT BASE — derived from the running
// bundle's own <script src>, which never changes with client-side
// navigation — so the logo loads on every page in both builds.
// Absolute http(s)/data:/blob: URLs and root-absolute "/..." paths
// (server uploads) pass through untouched.
// v3.0.37 — CACHE the deployment base at first computation. The base
// is read off the bundle <script src>, but that src is a RELATIVE
// "./static/js/..." URL: the browser re-resolves it against the
// CURRENT document URL, and a client-side Navigate to "/" under a
// basename lands on the SLASH-LESS mount ("/LicenseManagerPro"),
// against which the script src resolves to the host root — measured
// live: after one unknown-path redirect the script srcs read
// "/static/js/main.*.js", the base came back "", and every logo +
// the favicon resolved to "/logo.svg" (404). The first computation
// happens at the first render, when the URL is still the ENTRY URL
// (servers 301 a slash-less directory URL to the slashed one, so
// the entry URL always carries the mount), so caching it once makes
// every later resolution immune to client-side navigation.
let cachedAppBasePath = null;
function appBasePath() {
    if (cachedAppBasePath !== null) return cachedAppBasePath;
    cachedAppBasePath = computeAppBasePath();
    return cachedAppBasePath;
}
function computeAppBasePath() {
    try {
        if (typeof document === "undefined") return "";
        const scripts = document.getElementsByTagName("script");
        for (let i = scripts.length - 1; i >= 0; i--) {
            const src = scripts[i].src || "";
            const m = src.match(/^(?:https?:\/\/[^/]+)?(.*)\/static\/js\/main\.[^/]+\.js$/);
            if (m) return (m[1] || "").replace(/\/$/, "");
        }
    } catch (e) {}
    return "";
}
export function absolutizeLogoUrl(url) {
    if (!url) return url;
    const u = String(url).trim();
    if (!u) return u;
    if (/^(https?:|data:|blob:|\/\/)/i.test(u)) return u;
    if (u.startsWith("/")) return u;
    const rel = u.replace(/^\.\//, "").replace(/^\/+/, "");
    const base = appBasePath();
    return `${base}/${rel}`;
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

// Applies the full branding (tab title + favicon) in one call.
// The favicon follows the theme-matching logo (falling back to the
// light logo when no dark logo is set, via resolveLogoUrl). The tab
// title follows the per-language display name: Persian only in fa,
// English in every other language (resolveSiteName).
export function applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark} = {}, isDark, lang) {
    return {siteName: applySiteName(resolveSiteName({siteName, siteNameFa, siteNameEn}, lang)), logoUrl: applyLogoUrl(resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark))};
}

// Broadcasts a branding change (site name and/or logos) to every
// mounted page — Layout picks it up and updates the sidebar brand,
// the logo and the tab title without a reload; the login page
// (v3.0.18) picks it up too, so an already-open login page updates
// live. (Changes made in ANOTHER tab cannot arrive this way —
// window events do not cross tabs — so the login page also refetches
// on focus / visibilitychange.)
export function notifyBrandingChanged({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark} = {}) {
    if (typeof window === "undefined" || typeof window.CustomEvent !== "function") return;
    window.dispatchEvent(new window.CustomEvent(BRANDING_CHANGED_EVENT, {detail: {siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark}}));
}
