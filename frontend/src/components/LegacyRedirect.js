"use client";
// Legacy-route redirect (admin move, 2026-12-15): the admin panel
// moved under /admin, so every pre-move page URL (/dashboard,
// /reset-password?token=…, the registered OAuth redirect URI
// /auth/callback?code=…&state=…) is now a thin route rendering
// this component, which replaces the URL with the /admin target
// preserving the query string and hash exactly. A full
// location.replace (not the Next router) so the query/hash —
// including a hash that itself contains "?code=…" — survives
// byte-for-byte, and so the back button never returns to the
// legacy URL. BASE_PATH is prefixed by hand because
// window.location does not know the Next.js basePath (demo build
// serves under /LicenseManagerPro).
import {useEffect} from "react";
import {BASE_PATH} from "../config";

export default function LegacyRedirect({to}) {
    useEffect(() => {
        const {search, hash} = window.location;
        let target = to;
        if (search) {
            // Target may already carry a query (/languages ->
            // /admin/settings?tab=languages): merge, target wins.
            target += (target.includes("?") ? "&" : "") + (target.includes("?") ? search.slice(1) : search);
        }
        window.location.replace(`${BASE_PATH}${target}${hash}`);
    }, [to]);
    return null;
}
