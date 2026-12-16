"use client";
// Public-page analytics gate (analytics round): mounted ONLY on the
// landing and magazine shell. Fetches the public GA config, fires the
// own-analytics pageview beacon, shows the consent banner when
// enabled, and injects gtag.js only when shouldLoadGa() allows it
// (valid ID + public path + consent). Admin pages never mount this.
import React, {useEffect, useRef, useState} from "react";
import {usePathname} from "next/navigation";
import {get, post} from "../utils/api";
import {useLanguage} from "../i18n";
import {
    loadGa, readConsent, shouldLoadGa, shouldShowConsent, storeConsent,
} from "../utils/ga";
import "./AnalyticsGate.css";

export default function AnalyticsGate() {
    const {t} = useLanguage();
    const pathname = usePathname() || "/";
    const [config, setConfig] = useState(null);
    const [consent, setConsent] = useState(() => readConsent());
    const beaconSentFor = useRef(null);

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

    useEffect(() => {
        if (shouldLoadGa(config, consent, pathname)) loadGa(config);
    }, [config, consent, pathname]);

    if (!shouldShowConsent(config, consent, pathname)) return null;

    const choose = (value) => {
        storeConsent(value);
        setConsent(value);
    };
    return (
        <div className="analytics-consent" role="dialog" aria-label={t("analytics.consentTitle")}>
            <div className="analytics-consent-text">
                <strong>{t("analytics.consentTitle")}</strong>
                <span>{t("analytics.consentBody")}</span>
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
