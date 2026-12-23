/* License Manager Pro — branding pre-paint (Next.js migration, 2026-12-13).
 * Runs synchronously in <head>, AFTER the <title>, the favicon <link>
 * and the <meta name="description"> are parsed and BEFORE first
 * paint, so the CONFIGURED branding — not the factory default — is
 * what the user sees from the very first paint.
 *
 * Root cause it fixes: Login/Layout rendered the hardcoded defaults
 * ("LicenseManagerPro", ./logo.svg) and only swapped in the fetched
 * branding after GET /auth/branding resolved, so every load visibly
 * flashed the default name/logo first. This script reads the same
 * localStorage cache the app writes on every branding fetch/save
 * ("lmp-branding") and applies the cached title, meta description
 * and theme-appropriate favicon before anything paints. On a
 * first-ever visit (no cache) it leaves the factory defaults in
 * place — they ARE the branding until the admin configures
 * otherwise — and the app keeps its brand blocks neutral until the
 * fetch settles, so the default is never shown as if it were a
 * custom configuration.
 *
 * No network, no dependencies. If localStorage is unavailable it
 * silently does nothing and React takes over. The deployment base
 * for "./"-relative logo URLs is derived from this script's own
 * <script src> (…/LicenseManagerPro/branding-init.js on the demo,
 * …/branding-init.js on the live panel). */
(function () {
    var DEFAULT_FA = "لایسنس منیجر پرو";
    var DEFAULT_EN = "LicenseManagerPro";
    // Must match DEFAULT_META_DESCRIPTION in src/utils/branding.js
    // (and the static shell / backend default) — aligned 2026-12-23.
    var DEFAULT_META = "License Manager Pro - product license verification and admin panel";
    var DEFAULT_LOGO = "./logo.svg";
    try {
        var cache = null;
        try {
            cache = JSON.parse(localStorage.getItem("lmp-branding") || "null");
        } catch (e) {
            cache = null;
        }
        if (!cache || typeof cache !== "object") return;
        var clean = function (v) {
            return v && String(v).trim() ? String(v).trim() : "";
        };
        // UI language: the stored choice, else the browser language.
        var lang = "en";
        try {
            lang = localStorage.getItem("lmp-lang") || "";
            if (!lang && navigator.language) lang = navigator.language.slice(0, 2).toLowerCase();
        } catch (e) {}
        var legacy = clean(cache.siteName);
        var customLegacy = legacy && legacy !== "License Manager Pro" ? legacy : "";
        var name = lang === "fa"
            ? clean(cache.siteNameFa) || customLegacy || DEFAULT_FA
            : clean(cache.siteNameEn) || customLegacy || DEFAULT_EN;
        if (name) document.title = name;
        // Meta description (site_meta_description setting).
        var meta = document.querySelector('meta[name="description"]');
        if (meta) meta.setAttribute("content", clean(cache.siteMetaDescription) || DEFAULT_META);
        // Favicon: the theme-appropriate logo (theme keys are the
        // same ones theme-init.js reads).
        var mode = "light";
        try {
            mode = localStorage.getItem("lmp-theme") || "auto";
            if (mode === "auto") {
                mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
            }
            if (mode !== "light" && mode !== "dark") mode = "light";
        } catch (e) {}
        var logo = clean(mode === "dark" ? cache.logoUrlDark : cache.logoUrlLight)
            || clean(mode === "dark" ? cache.logoUrlLight : cache.logoUrlDark)
            || clean(cache.logoUrl)
            || DEFAULT_LOGO;
        var base = "";
        try {
            var src = (document.currentScript && document.currentScript.src) || "";
            var m = src.match(/^(?:https?:\/\/[^/]+)?(.*)\/branding-init\.js$/);
            if (m) base = (m[1] || "").replace(/\/$/, "");
        } catch (e) {}
        var href = logo;
        if (!/^(https?:|data:|blob:|\/\/)/i.test(logo) && logo.charAt(0) !== "/") {
            href = base + "/" + logo.replace(/^\.\//, "").replace(/^\/+/, "");
        }
        var link = document.querySelector("link[rel~='icon']");
        if (!link) {
            link = document.createElement("link");
            link.rel = "icon";
            document.head.appendChild(link);
        }
        // The shipped link carries type="image/svg+xml" for the
        // factory logo; a configured PNG/JPEG logo with that type
        // left on is rejected by some browsers — drop it and let
        // the content be sniffed.
        if (href !== base + "/logo.svg") link.removeAttribute("type");
        link.href = href;
        var apple = document.querySelector("link[rel='apple-touch-icon']");
        if (apple) apple.href = href;
    } catch (e) {
        /* Never break the page load — React applies branding on mount. */
    }
})();
