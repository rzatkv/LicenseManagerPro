"use client";
// GA4 gating logic (analytics round): pure helpers so the injection
// rules are unit-tested — gtag.js loads ONLY on public pages, ONLY
// with a valid measurement ID, and ONLY after consent when the
// consent banner is enabled. No ID = nothing injected, ever.

export const GA_CONSENT_KEY = "lmp-ga-consent";
export const GA_ID_RE = /^G-[A-Z0-9]{4,20}$/;

export function isValidGaId(id) {
    return GA_ID_RE.test(String(id || "").trim().toUpperCase());
}

export function isPublicPath(pathname) {
    const path = String(pathname || "/");
    return path === "/" || path === "/magazine" || path.startsWith("/magazine/");
}

/** config: {ga_measurement_id, consent_enabled, ip_anonymize}
 *  consent: "accepted" | "declined" | null */
export function shouldLoadGa(config, consent, pathname) {
    if (!config || !isValidGaId(config.ga_measurement_id)) return false;
    if (!isPublicPath(pathname)) return false;
    if (config.consent_enabled && consent !== "accepted") return false;
    return true;
}

export function shouldShowConsent(config, consent, pathname) {
    if (!config || !isValidGaId(config.ga_measurement_id)) return false;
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

let gaLoadedFor = null;

/** Inject gtag.js exactly once per measurement ID. */
export function loadGa(config) {
    const id = String(config.ga_measurement_id || "").trim().toUpperCase();
    if (!isValidGaId(id) || gaLoadedFor === id) return false;
    gaLoadedFor = id;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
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
