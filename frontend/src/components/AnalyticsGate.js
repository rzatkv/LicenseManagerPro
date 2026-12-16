"use client";
// Public-page analytics gate: mounted ONLY on the landing and
// magazine shell. Fetches the public GA/GTM config, fires the
// own-analytics pageview beacon, shows the consent banner when
// enabled, and injects gtm.js (or direct gtag.js when no GTM
// container is set — never both, to avoid double-counting) only
// when the gate allows it (valid ID + public path + consent).
// Admin pages never mount this.
import Link from "next/link";
import React, {useEffect, useRef, useState} from "react";
import {usePathname} from "next/navigation";
import {get, post} from "../utils/api";
import {useLanguage} from "../i18n";
import {
    isPublicPath, isValidGaId, isValidGtmId, loadGa, loadGtm,
    pushConsentDefaultDenied, pushDataLayer, readConsent, shouldLoadGa,
    shouldLoadGtm, shouldShowConsent, storeConsent, updateConsent,
    shouldLoadClarity, loadClarity, shouldLoadMatomo, loadMatomo,
} from "../utils/ga";
import "./AnalyticsGate.css";

export default function AnalyticsGate() {
    const {t} = useLanguage();
    const pathname = usePathname() || "/";
    const [config, setConfig] = useState(null);
    const [consent, setConsent] = useState(() => readConsent());
    const beaconSentFor = useRef(null);
    const pageViewSentFor = useRef(null);

    useEffect(() => {
        let cancelled = false;
        get("/public/analytics/config")
            .then((data) => { if (!cancelled) setConfig(data || {}); })
            .catch(() => { if (!cancelled) setConfig({}); });
        return () => { cancelled = true; };
    }, []);

    // Own analytics beacon: one pageview per public path view. The
    // backend hashes IP+UA daily for humans; no raw IP is stored.
    useEffect(() => {
        if (beaconSentFor.current === pathname) return;
        beaconSentFor.current = pathname;
        post("/public/analytics/collect", {
            path: pathname,
            referrer: typeof document !== "undefined" ? document.referrer || null : null,
        }).catch(() => { /* analytics must never break the page */ });
    }, [pathname]);

    // Consent Mode: banner enabled and not accepted yet — push the
    // denied default, load nothing. Accepting pushes granted (in
    // loadGa/loadGtm, before the script) and only then loads.
    useEffect(() => {
        if (!config || !config.consent_enabled || consent === "accepted") return;
        if (!isPublicPath(pathname)) return;
        if (isValidGaId(config.ga_measurement_id)
            || isValidGtmId(config.gtm_container_id)) {
            pushConsentDefaultDenied();
        }
    }, [config, consent, pathname]);

    useEffect(() => {
        if (shouldLoadGtm(config, consent, pathname)) loadGtm(config);
        else if (shouldLoadGa(config, consent, pathname)) loadGa(config);
        if (shouldLoadClarity(config, consent, pathname)) loadClarity(config);
        if (shouldLoadMatomo(config, consent, pathname)) loadMatomo(config);
    }, [config, consent, pathname]);

    // SPA pageview for GTM: one per public route, only after a tag
    // actually loaded (pushDataLayer drops it pre-consent). Runs
    // after the load effect above, so the first route counts too.
    useEffect(() => {
        if (pageViewSentFor.current === pathname) return;
        if (pushDataLayer("page_view", {page_path: pathname})) {
            pageViewSentFor.current = pathname;
        }
    }, [config, consent, pathname]);

    if (!shouldShowConsent(config, consent, pathname)) return null;

    const choose = (value) => {
        storeConsent(value);
        if (value === "declined") updateConsent(false);
        setConsent(value);
    };
    return (
        <div className="analytics-consent" role="dialog" aria-label={t("analytics.consentTitle")}>
            <div className="analytics-consent-text">
                <strong>{t("analytics.consentTitle")}</strong>
                <span>{t("analytics.consentBody")} <Link href="/privacy-policy">{t("landing.footerPrivacy")}</Link></span>
            </div>
            <div className="analytics-consent-actions">
                <button type="button" className="analytics-consent-accept" onClick={() => choose("accepted")}>
                    {t("analytics.consentAccept")}
                </button>
                <button type="button" className="analytics-consent-decline" onClick={() => choose("declined")}>
                    {t("analytics.consentDecline")}
                </button>
            </div>
        </div>
    );
}
