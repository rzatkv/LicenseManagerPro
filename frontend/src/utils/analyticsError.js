// Analytics error rendering (2026-12-16, Reza: Search Console tab
// showed only «گزارش بارگذاری نشد» with no detail). The structured
// Google detail ({code, http_status, google_message, ...}) rendered
// fine, but every OTHER failure shape was discarded:
//   - unhandled backend error -> detail is the plain string
//     "Internal server error" (main.py branded handler);
//   - nginx/WAF HTML error page (502/504) -> body is not JSON, so
//     api.js throws Error("Error: 502") with .status and no .detail;
//   - network failure -> Error("Failed to fetch"), no status/detail;
//   - FastAPI validation -> detail is an array.
// All of those collapsed to the bare generic line, so neither Reza
// nor we could see what actually failed. This renderer NEVER returns
// the bare generic text alone: whatever diagnostic the error carries
// (status, code, Google fields, string/array detail, message) is
// appended, capped in length.

const ERROR_KEYS = {
    not_configured: "analytics.errorNotConfigured",
    missing_property_id: "analytics.errorMissingProperty",
    missing_service_account_key: "analytics.errorMissingKey",
    missing_both: "analytics.errorMissingBoth",
    measurement_id_in_property_field: "analytics.errorMeasurementInProperty",
    invalid_ga_measurement_id: "analytics.invalidGaId",
    property_id_in_measurement_field: "analytics.propertyInMeasurementField",
    invalid_gtm_container_id: "analytics.invalidGtmId",
    invalid_ga4_property_id: "analytics.propertyNumericOnly",
    invalid_gsc_site_url: "analytics.invalidGscSite",
    invalid_service_account_json: "analytics.keyInvalidJson",
    incomplete_service_account_json: "analytics.keyIncomplete",
    bad_key: "analytics.errorBadKey",
    permission: "analytics.errorPermission",
    quota: "analytics.errorQuota",
    invalid_property: "analytics.errorInvalidProperty",
    api_not_enabled: "analytics.errorApiNotEnabled",
    upstream: "analytics.errorUpstream",
    oauth_not_configured: "analytics.errorOauthNotConfigured",
    oauth_bad_state: "analytics.errorOauthBadState",
    oauth_exchange_failed: "analytics.errorOauthExchange",
    oauth_no_refresh: "analytics.errorOauthNoRefresh",
    oauth_refresh_failed: "analytics.errorOauthRefresh",
    oauth_bad_redirect: "analytics.errorOauthBadRedirect",
    invalid_oauth_client_id: "analytics.invalidOauthClientId",
    gsc_site_not_found: "analytics.errorGscSiteNotFound",
    gsc_no_sites: "analytics.errorGscNoSites",
    gsc_site_not_selected: "analytics.errorGscSiteNotSelected",
};

const MAX_SUFFIX = 600;

export function analyticsErrorText(err, t) {
    const detail = err ? err.detail : undefined;
    const d = detail && typeof detail === "object" && !Array.isArray(detail)
        ? detail : {};
    const code = d.code;
    let text;
    if (code === "permission" && d.auth_method === "oauth") {
        text = t("analytics.errorPermissionOauth");
    } else if (code === "permission" && d.auth_method === "service_account") {
        text = t("analytics.errorPermissionServiceAccount");
    } else {
        text = t(ERROR_KEYS[code] || "analytics.loadFailed");
    }

    const parts = [];
    const push = (value) => {
        const s = String(value ?? "").trim();
        if (s && !parts.includes(s)) parts.push(s);
    };
    // Structured Google diagnostics first (exact status/message).
    push(d.http_status || (err && err.status));
    push(d.google_status);
    push(d.google_reason);
    push(d.google_service);
    push(d.google_message);
    // Safe pinpoint (module:function:line) for unexpected backend
    // failures — no message/secrets, just where it broke.
    push(d.diagnostic);
    push(d.site_url);
    if (Array.isArray(d.available_sites) && d.available_sites.length) {
        push(d.available_sites.join("، "));
    }
    // Unknown machine code is itself the diagnostic — show it.
    if (code && !ERROR_KEYS[code]) push(code);
    // Non-structured shapes: string detail, validation array, or the
    // bare Error message (network failure / non-JSON error page).
    if (typeof detail === "string") push(detail);
    if (Array.isArray(detail)) {
        push(detail.map((item) => (item && (item.msg || item.message)) || "")
            .filter(Boolean).join("؛ "));
    }
    // Known code but nothing else arrived: still name the code so the
    // line is never the bare generic text with zero diagnostics.
    if (!parts.length && code) push(code);
    if (!parts.length && err && err.message) push(err.message);

    const suffix = parts.join(" · ").slice(0, MAX_SUFFIX);
    return suffix ? `${text} (${suffix})` : text;
}
