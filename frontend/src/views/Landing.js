"use client";
// Root landing stub (admin move, 2026-12-15): "/" is no longer the
// login page — the whole admin panel lives under /admin, so the
// root shows the configured branding and one link into the admin
// login. No customer features. Branding follows the same pattern
// as Login: seed from the localStorage cache (no flash of factory
// defaults), then refresh from the public GET /auth/branding.
import React, {useState, useEffect} from "react";
import Link from "next/link";
import {LogIn} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get} from "../utils/api";
import {applyBranding, resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Login.css";

function Landing() {
    const {t, lang} = useLanguage();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const [siteName, setSiteName] = useState(() => readBrandingCache()?.siteName || "License Manager Pro");
    const [siteNameFa, setSiteNameFa] = useState(() => readBrandingCache()?.siteNameFa || "");
    const [siteNameEn, setSiteNameEn] = useState(() => readBrandingCache()?.siteNameEn || "");
    const displayName = resolveSiteName({siteName, siteNameFa, siteNameEn}, lang);
    const [logoUrl, setLogoUrl] = useState(() => readBrandingCache()?.logoUrl || "./logo.svg");
    const [logoUrlLight, setLogoUrlLight] = useState(() => readBrandingCache()?.logoUrlLight || "");
    const [logoUrlDark, setLogoUrlDark] = useState(() => readBrandingCache()?.logoUrlDark || "");
    const [siteMetaDescription, setSiteMetaDescription] = useState(() => readBrandingCache()?.siteMetaDescription || "");
    const [brandingReady, setBrandingReady] = useState(() => readBrandingCache() !== null);
    const resolvedLogo = resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark);

    useEffect(() => {
        let cancelled = false;
        get("/auth/branding")
            .then((data) => {
                if (cancelled || !data) return;
                if (data.site_name !== undefined) setSiteName(data.site_name || "");
                if (data.site_name_fa !== undefined) setSiteNameFa(data.site_name_fa || "");
                if (data.site_name_en !== undefined) setSiteNameEn(data.site_name_en || "");
                if (data.logo_url !== undefined) setLogoUrl(data.logo_url || "");
                if (data.logo_url_light !== undefined) setLogoUrlLight(data.logo_url_light || "");
                if (data.logo_url_dark !== undefined) setLogoUrlDark(data.logo_url_dark || "");
                if (data.site_meta_description !== undefined) setSiteMetaDescription(data.site_meta_description || "");
                writeBrandingCache(brandingPayloadToCache(data));
                setBrandingReady(true);
            })
            .catch(() => { if (!cancelled) setBrandingReady(true); });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
    }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);

    return (
        <div className="login-container">
            <div className="login-layout">
                <div className="login-form login-anim" style={{textAlign: "center"}}>
                    <div style={{display: "flex", justifyContent: "flex-end", gap: 8}}>
                        <ThemeToggle />
                        <LanguageMenu />
                    </div>
                    {brandingReady
                        ? <img src={resolvedLogo} alt="" className="login-logo" style={{display: "block", margin: "0 auto 12px"}} />
                        : <span className="login-logo login-logo--pending" aria-hidden="true" />}
                    <h1>{brandingReady ? displayName : ""}</h1>
                    <p className="login-subtitle">{t("landing.welcome")}</p>
                    <p>
                        <Link href="/admin/login" className="btn-ghost" style={{display: "inline-flex", alignItems: "center", gap: 8}}>
                            <LogIn size={16} /> {t("landing.adminLogin")}
                        </Link>
                    </p>
                </div>
            </div>
        </div>
    );
}

export default Landing;
