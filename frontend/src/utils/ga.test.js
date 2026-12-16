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
