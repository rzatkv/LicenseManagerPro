import {isValidGaId, isPublicPath, shouldLoadGa, shouldShowConsent} from "./ga";

const cfg = {ga_measurement_id: "G-ABC123XYZ", consent_enabled: true, ip_anonymize: true};

describe("GA injection gating", () => {
    test("valid measurement IDs only", () => {
        expect(isValidGaId("G-ABC123XYZ")).toBe(true);
        expect(isValidGaId("UA-12345")).toBe(false);
        expect(isValidGaId("")).toBe(false);
        expect(isValidGaId(null)).toBe(false);
    });

    test("public paths only (landing + magazine, never admin)", () => {
        expect(isPublicPath("/")).toBe(true);
        expect(isPublicPath("/magazine")).toBe(true);
        expect(isPublicPath("/magazine/article")).toBe(true);
        expect(isPublicPath("/admin/dashboard")).toBe(false);
        expect(isPublicPath("/admin/login")).toBe(false);
    });

    test("no ID = nothing injected", () => {
        expect(shouldLoadGa({ga_measurement_id: "", consent_enabled: false}, "accepted", "/")).toBe(false);
        expect(shouldLoadGa(null, "accepted", "/")).toBe(false);
    });

    test("consent enabled: no load until accepted", () => {
        expect(shouldLoadGa(cfg, null, "/")).toBe(false);
        expect(shouldLoadGa(cfg, "declined", "/")).toBe(false);
        expect(shouldLoadGa(cfg, "accepted", "/")).toBe(true);
        expect(shouldLoadGa(cfg, "accepted", "/admin")).toBe(false);
    });

    test("consent disabled: loads without a choice", () => {
        expect(shouldLoadGa({...cfg, consent_enabled: false}, null, "/magazine")).toBe(true);
    });

    test("banner shows only when a choice is still needed", () => {
        expect(shouldShowConsent(cfg, null, "/")).toBe(true);
        expect(shouldShowConsent(cfg, "accepted", "/")).toBe(false);
        expect(shouldShowConsent(cfg, "declined", "/")).toBe(false);
        expect(shouldShowConsent({...cfg, consent_enabled: false}, null, "/")).toBe(false);
        expect(shouldShowConsent({ga_measurement_id: "", consent_enabled: true}, null, "/")).toBe(false);
    });
});

import {
    isValidGtmId, loadGtm, pushConsentDefaultDenied, pushDataLayer,
    shouldLoadGtm, updateConsent,
} from "./ga";

describe("GTM injection gating", () => {
    const gtmCfg = {gtm_container_id: "GTM-ABC1234", consent_enabled: true};

    test("valid container IDs only", () => {
        expect(isValidGtmId("GTM-ABC1234")).toBe(true);
        expect(isValidGtmId("gtm-abc1234")).toBe(true);
        expect(isValidGtmId("G-ABC123XYZ")).toBe(false);
        expect(isValidGtmId("GTM-AB")).toBe(false);
        expect(isValidGtmId("")).toBe(false);
        expect(isValidGtmId(null)).toBe(false);
    });

    test("public + consent gating mirrors GA", () => {
        expect(shouldLoadGtm(gtmCfg, null, "/")).toBe(false);
        expect(shouldLoadGtm(gtmCfg, "declined", "/")).toBe(false);
        expect(shouldLoadGtm(gtmCfg, "accepted", "/")).toBe(true);
        expect(shouldLoadGtm(gtmCfg, "accepted", "/admin")).toBe(false);
        expect(shouldLoadGtm({...gtmCfg, consent_enabled: false}, null, "/magazine")).toBe(true);
        expect(shouldLoadGtm({gtm_container_id: "", consent_enabled: false}, null, "/")).toBe(false);
    });

    test("GTM + GA set: direct GA suppressed (no double count)", () => {
        const both = {...cfg, gtm_container_id: "GTM-ABC1234"};
        expect(shouldLoadGa(both, "accepted", "/")).toBe(false);
        expect(shouldLoadGtm(both, "accepted", "/")).toBe(true);
        // GA alone still loads direct; GTM alone still loads.
        expect(shouldLoadGa(cfg, "accepted", "/")).toBe(true);
    });

    test("consent banner shows for GTM-only config", () => {
        expect(shouldShowConsent(gtmCfg, null, "/")).toBe(true);
        expect(shouldShowConsent(gtmCfg, "accepted", "/")).toBe(false);
    });

    test("consent mode: denied default, granted update, events gated on load", () => {
        window.dataLayer = [];
        delete window.gtag;
        // Nothing loaded yet: events are dropped, never queued.
        expect(pushDataLayer("page_view", {page_path: "/"})).toBe(false);
        expect(pushConsentDefaultDenied()).toBe(true);
        expect(pushConsentDefaultDenied()).toBe(false); // once only
        const flat = window.dataLayer.map((entry) => Array.from(entry));
        expect(flat[0][0]).toBe("consent");
        expect(flat[0][1]).toBe("default");
        expect(flat[0][2].analytics_storage).toBe("denied");
        updateConsent(true);
        const last = Array.from(window.dataLayer[window.dataLayer.length - 1]);
        expect(last[1]).toBe("update");
        expect(last[2].analytics_storage).toBe("granted");
    });

    test("loadGtm injects gtm.js + noscript iframe exactly once", () => {
        expect(loadGtm({gtm_container_id: "GTM-ABC1234", consent_enabled: true})).toBe(true);
        expect(loadGtm({gtm_container_id: "GTM-ABC1234", consent_enabled: true})).toBe(false);
        const scripts = document.querySelectorAll(
            'script[src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC1234"]');
        expect(scripts.length).toBe(1);
        const frames = document.querySelectorAll(
            'iframe[src="https://www.googletagmanager.com/ns.html?id=GTM-ABC1234"]');
        expect(frames.length).toBe(1);
        expect(document.body.firstChild.tagName).toBe("NOSCRIPT");
        expect(window.dataLayer.some((e) => e && e.event === "gtm.js")).toBe(true);
        // Now loaded: dataLayer events go through.
        expect(pushDataLayer("page_view", {page_path: "/magazine"})).toBe(true);
        expect(window.dataLayer[window.dataLayer.length - 1])
            .toEqual({event: "page_view", page_path: "/magazine"});
    });
});
