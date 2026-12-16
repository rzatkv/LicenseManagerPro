import {analyticsErrorText} from "./analyticsError";

// fa strings (subset) — the regression: Search Console tab showed
// ONLY «گزارش بارگذاری نشد» with no diagnostic detail (2026-12-16).
const FA = {
    "analytics.loadFailed": "گزارش بارگذاری نشد.",
    "analytics.errorUpstream": "ارتباط با گوگل برقرار نشد.",
    "analytics.errorGscSiteNotFound": "گوگل این ویژگی را نمی‌شناسد.",
    "analytics.errorPermissionOauth": "حساب گوگل دسترسی ندارد.",
};
const t = (key) => FA[key] || key;

describe("analyticsErrorText never returns the bare generic line", () => {
    test("structured Google detail renders exact status/message", () => {
        const err = new Error("Error: 502");
        err.status = 502;
        err.detail = {
            code: "gsc_site_not_found", http_status: 403,
            google_status: "PERMISSION_DENIED",
            google_message: "User does not have sufficient permission",
            available_sites: ["sc-domain:mrwhmcs.ir"],
        };
        const text = analyticsErrorText(err, t);
        expect(text).toContain("گوگل این ویژگی را نمی‌شناسد.");
        expect(text).toContain("403");
        expect(text).toContain("PERMISSION_DENIED");
        expect(text).toContain("sufficient permission");
        expect(text).toContain("sc-domain:mrwhmcs.ir");
    });

    test("plain-string detail (unhandled backend 500) is shown", () => {
        const err = new Error("Internal server error");
        err.status = 500;
        err.detail = "Internal server error";
        const text = analyticsErrorText(err, t);
        expect(text).not.toBe(FA["analytics.loadFailed"]);
        expect(text).toContain("500");
        expect(text).toContain("Internal server error");
    });

    test("non-JSON error page (nginx 502 HTML) shows status", () => {
        const err = new Error("Error: 502");
        err.status = 502;
        // api.js: body not JSON -> no err.detail at all.
        const text = analyticsErrorText(err, t);
        expect(text).not.toBe(FA["analytics.loadFailed"]);
        expect(text).toContain("502");
    });

    test("network failure shows the fetch message", () => {
        const text = analyticsErrorText(new Error("Failed to fetch"), t);
        expect(text).toContain("Failed to fetch");
    });

    test("validation array detail is shown", () => {
        const err = new Error("Error: 422");
        err.status = 422;
        err.detail = [{msg: "days must be positive"}];
        const text = analyticsErrorText(err, t);
        expect(text).toContain("422");
        expect(text).toContain("days must be positive");
    });

    test("unknown code is named, known code alone is named", () => {
        const unknown = new Error("x");
        unknown.detail = {code: "some_new_code"};
        expect(analyticsErrorText(unknown, t)).toContain("some_new_code");
        const known = new Error("x");
        known.detail = {code: "upstream"};
        const text = analyticsErrorText(known, t);
        expect(text).toContain("ارتباط با گوگل برقرار نشد.");
        expect(text).toContain("upstream");
    });

    test("unexpected ValueError diagnostic pinpoint is shown", () => {
        const err = new Error("Error: 502");
        err.detail = {code: "upstream", http_status: 500,
            google_message: "unexpected ValueError",
            diagnostic: "services.analytics:gsc_report:1348"};
        const text = analyticsErrorText(err, t);
        expect(text).toContain("unexpected ValueError");
        expect(text).toContain("services.analytics:gsc_report:1348");
    });

    test("permission + oauth keeps its specific text", () => {
        const err = new Error("x");
        err.detail = {code: "permission", auth_method: "oauth",
            http_status: 403, google_message: "denied"};
        const text = analyticsErrorText(err, t);
        expect(text).toContain("حساب گوگل دسترسی ندارد.");
        expect(text).toContain("denied");
    });
});
