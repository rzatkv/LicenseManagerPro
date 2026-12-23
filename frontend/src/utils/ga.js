"use client";
// GA4 + Google Tag Manager gating logic: pure helpers so the
// injection rules are unit-tested — gtag.js / gtm.js load ONLY on
// public pages, ONLY with a valid ID, and ONLY after consent when
// the consent banner is enabled. No ID = nothing injected, ever.
// Double-count guard: when a GTM container is set, direct GA is NOT
// loaded (GA is assumed to run inside GTM); GTM alone loads, GA
// alone loads directly as before.

export const GA_CONSENT_KEY = "lmp-ga-consent";
export const GA_ID_RE = /^G-[A-Z0-9]{4,20}$/;
export const GTM_ID_RE = /^GTM-[A-Z0-9]{4,20}$/;

const normalizeId = (id) => String(id || "").trim().toUpperCase();

export function isValidGaId(id) {
    return GA_ID_RE.test(normalizeId(id));
}

export function isValidGtmId(id) {
    return GTM_ID_RE.test(normalizeId(id));
}

// Public = everything except the admin panel, the API and auth
// routes. The old whitelist (/, /magazine*) silently excluded the
// Legal pages (/privacy-policy, /terms-of-service) where
// AnalyticsGate is mounted, so GA/Clarity never loaded there
// (2026-12-24). AnalyticsGate only mounts on public shells, so
// widening here cannot leak tags into the panel.
const NON_PUBLIC_SEGMENTS = new Set(
    ["admin", "api", "auth", "login", "reset-password"]);

export function isPublicPath(pathname) {
    const path = String(pathname || "/").split(/[?#]/)[0] || "/";
    if (!path.startsWith("/")) return false;
    const segment = (path.split("/")[1] || "").toLowerCase();
    return !NON_PUBLIC_SEGMENTS.has(segment);
}

/** config: {ga_measurement_id, gtm_container_id, consent_enabled,
 *  ip_anonymize}  consent: "accepted" | "declined" | null */
export function shouldLoadGa(config, consent, pathname) {
    if (!config || !isValidGaId(config.ga_measurement_id)) return false;
    // GTM present: GA runs through the container, never direct too.
    if (isValidGtmId(config.gtm_container_id)) return false;
    if (!isPublicPath(pathname)) return false;
    if (config.consent_enabled && consent !== "accepted") return false;
    return true;
}

export function shouldLoadGtm(config, consent, pathname) {
    if (!config || !isValidGtmId(config.gtm_container_id)) return false;
    if (!isPublicPath(pathname)) return false;
    if (config.consent_enabled && consent !== "accepted") return false;
    return true;
}

export function shouldShowConsent(config, consent, pathname) {
    if (!config) return false;
    if (!isValidGaId(config.ga_measurement_id)
        && !isValidGtmId(config.gtm_container_id)
        && !isValidClarityId(config.clarity_project_id)
        && !isValidMatomo(config)) return false;
    if (!isPublicPath(pathname)) return false;
    return !!config.consent_enabled && consent !== "accepted" && consent !== "declined";
}

export function readConsent() {
    try {
        const value = localStorage.getItem(GA_CONSENT_KEY);
        return value === "accepted" || value === "declined" ? value : null;
    } catch (e) {
        return null;
    }
}

export function storeConsent(value) {
    try {
        localStorage.setItem(GA_CONSENT_KEY, value);
    } catch (e) { /* storage unavailable: banner may reappear */ }
}

// --- Consent Mode ---------------------------------------------------
// Before any tag loads (banner enabled, not yet accepted) the default
// is denied; accepting pushes the granted update, declining keeps
// denied. Creating dataLayer/gtag here loads nothing from Google —
// the script itself stays gated by shouldLoadGa/shouldLoadGtm.

let consentDefaultPushed = false;

function ensureDataLayer() {
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
    return window.dataLayer;
}

export function pushConsentDefaultDenied() {
    if (typeof window === "undefined" || consentDefaultPushed) return false;
    consentDefaultPushed = true;
    ensureDataLayer();
    window.gtag("consent", "default", {
        ad_storage: "denied",
        analytics_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
    });
    return true;
}

export function updateConsent(granted) {
    if (typeof window === "undefined") return false;
    pushConsentDefaultDenied();
    const value = granted ? "granted" : "denied";
    window.gtag("consent", "update", {
        ad_storage: value,
        analytics_storage: value,
        ad_user_data: value,
        ad_personalization: value,
    });
    return true;
}

// --- Loading --------------------------------------------------------

let gaLoadedFor = null;
let gtmLoadedFor = null;

export function isTaggingLoaded() {
    return !!(gaLoadedFor || gtmLoadedFor);
}

/** Push a dataLayer event — only once a tag actually loaded, so
 *  pre-consent interactions are never queued for later delivery. */
export function pushDataLayer(event, params) {
    if (typeof window === "undefined" || !isTaggingLoaded()) return false;
    if (!event || !Array.isArray(window.dataLayer)) return false;
    window.dataLayer.push({event, ...(params || {})});
    return true;
}

/** Inject gtag.js exactly once per measurement ID. */
export function loadGa(config) {
    const id = normalizeId(config && config.ga_measurement_id);
    if (!isValidGaId(id) || gaLoadedFor === id) return false;
    // Double-count guard also at load time, not only in the gate.
    if (isValidGtmId(config.gtm_container_id)) return false;
    gaLoadedFor = id;
    ensureDataLayer();
    if (config.consent_enabled) {
        pushConsentDefaultDenied();
        updateConsent(true);
    }
    window.gtag("js", new Date());
    window.gtag("config", id, {
        anonymize_ip: config.ip_anonymize !== false,
        send_page_view: true,
    });
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
    document.head.appendChild(script);
    return true;
}

/** Inject gtm.js + the noscript iframe exactly once per container. */
export function loadGtm(config) {
    const id = normalizeId(config && config.gtm_container_id);
    if (!isValidGtmId(id) || gtmLoadedFor === id) return false;
    gtmLoadedFor = id;
    ensureDataLayer();
    if (config.consent_enabled) {
        pushConsentDefaultDenied();
        updateConsent(true);
    }
    window.dataLayer.push({"gtm.start": new Date().getTime(), event: "gtm.js"});
    if (!document.querySelector(`script[src*="googletagmanager.com/gtm.js?id=${id}"]`)) {
        const script = document.createElement("script");
        script.async = true;
        script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`;
        document.head.appendChild(script);
    }
    if (document.body
        && !document.querySelector(`iframe[src*="googletagmanager.com/ns.html?id=${id}"]`)) {
        const noscript = document.createElement("noscript");
        const iframe = document.createElement("iframe");
        iframe.src = `https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(id)}`;
        iframe.height = "0";
        iframe.width = "0";
        iframe.style.display = "none";
        iframe.style.visibility = "hidden";
        iframe.title = "Google Tag Manager";
        noscript.appendChild(iframe);
        document.body.insertBefore(noscript, document.body.firstChild);
    }
    return true;
}

export const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/;
export function isValidClarityId(id) { return CLARITY_ID_RE.test(String(id || "").trim().toLowerCase()); }

/** Accept what clarity.microsoft.com actually gives: the bare
 *  project ID, the full installation snippet, the tag URL or the
 *  dashboard URL. Returns the bare lowercase ID, "" for empty
 *  (turns Clarity off), or null when nothing recognisable is in
 *  there. Mirrors backend normalize_clarity_project_id. */
export function extractClarityProjectId(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const lowered = text.toLowerCase();
    if (CLARITY_ID_RE.test(lowered)) return lowered;
    const patterns = [
        /clarity\.ms\/tag\/([a-z0-9]{6,20})/i,
        /["']clarity["']\s*,\s*["']script["']\s*,\s*["']([a-z0-9]{6,20})["']/i,
        /clarity\.microsoft\.com\/projects\/view\/([a-z0-9]{6,20})/i,
    ];
    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match[1].toLowerCase();
    }
    return null;
}
export function shouldLoadClarity(config, consent, pathname) {
    if (!config || !isValidClarityId(config.clarity_project_id)) return false;
    if (!isPublicPath(pathname)) return false;
    if (config.consent_enabled && consent !== "accepted") return false;
    return true;
}
let clarityLoadedFor = null;
export function loadClarity(config) {
    const id = String((config && config.clarity_project_id) || "").trim().toLowerCase();
    if (!isValidClarityId(id) || clarityLoadedFor === id) return false;
    clarityLoadedFor = id;
    window.clarity = window.clarity || function () { (window.clarity.q = window.clarity.q || []).push(arguments); };
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.clarity.ms/tag/${encodeURIComponent(id)}`;
    document.head.appendChild(script);
    return true;
}
export function isValidMatomo(config) {
    return !!(config && /^https:\/\/[^\s]+$/.test(String(config.matomo_url || ""))
        && /^\d{1,10}$/.test(String(config.matomo_site_id || "")));
}
export function shouldLoadMatomo(config, consent, pathname) {
    if (!isValidMatomo(config) || !isPublicPath(pathname)) return false;
    if (config.consent_enabled && consent !== "accepted") return false;
    return true;
}
let matomoLoadedFor = null;
export function loadMatomo(config) {
    if (!isValidMatomo(config)) return false;
    const base = String(config.matomo_url).replace(/\/$/, "") + "/";
    const key = `${base}|${config.matomo_site_id}`;
    if (matomoLoadedFor === key) return false;
    matomoLoadedFor = key;
    window._paq = window._paq || [];
    window._paq.push(["trackPageView"], ["enableLinkTracking"],
        ["setTrackerUrl", `${base}matomo.php`], ["setSiteId", String(config.matomo_site_id)]);
    const script = document.createElement("script");
    script.async = true; script.src = `${base}matomo.js`;
    document.head.appendChild(script);
    return true;
}
