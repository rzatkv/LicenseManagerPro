"use client";
// Public legal pages (2026-12-16): /privacy-policy and
// /terms-of-service. Original copy written for this site; structure
// follows common Iranian hosting/software legal pages (numbered
// sections, table of contents, last-updated date). The privacy page
// doubles as the Google OAuth verification privacy policy: it names
// the app, the domain, the Google scopes used and the contact route.
import React, {useEffect, useState} from "react";
import Link from "next/link";
import {ShieldCheck, FileText, CalendarDays, Headphones, ArrowLeft, ArrowRight} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get} from "../utils/api";
import {applySeo} from "../utils/magazine";
import {LEGAL_CONTENT as CONTENT, LEGAL_UPDATED as UPDATED} from "../utils/legalContent";
import {sanitizeLegalHtml, tocFromHtml} from "../utils/legal";
import {applyBranding, resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import AnalyticsGate from "../components/AnalyticsGate";
import PublicMotion from "../components/PublicMotion";
import "../styles/Landing.css";
import "../styles/Legal.css";

const UI = {
    fa: {updated: "آخرین به‌روزرسانی", toc: "فهرست این صفحه", other: "صفحه‌ی مرتبط", contact: "سؤالی دارید؟ از بخش تماس صفحه‌ی اصلی یا تیکتینگ بپرسید.", home: "خانه", store: "فروشگاه", magazine: "مجله", faq: "سوالات متداول", privacy: "حریم خصوصی", terms: "قوانین و شرایط استفاده", rights: "همه‌ی حقوق محفوظ است."},
    en: {updated: "Last updated", toc: "On this page", other: "Related page", contact: "Questions? Ask through the contact section on the home page or the ticket system.", home: "Home", store: "Store", magazine: "Magazine", faq: "FAQ", privacy: "Privacy Policy", terms: "Terms of Service", rights: "All rights reserved."},
};

function useBranding() {
    const {lang} = useLanguage();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const [siteName, setSiteName] = useState(() => readBrandingCache()?.siteName || "License Manager Pro");
    const [siteNameFa, setSiteNameFa] = useState(() => readBrandingCache()?.siteNameFa || "");
    const [siteNameEn, setSiteNameEn] = useState(() => readBrandingCache()?.siteNameEn || "");
    const [logoUrl, setLogoUrl] = useState(() => readBrandingCache()?.logoUrl || "./logo.svg");
    const [logoUrlLight, setLogoUrlLight] = useState(() => readBrandingCache()?.logoUrlLight || "");
    const [logoUrlDark, setLogoUrlDark] = useState(() => readBrandingCache()?.logoUrlDark || "");
    const [siteMetaDescription, setSiteMetaDescription] = useState(() => readBrandingCache()?.siteMetaDescription || "");
    const [brandingTick, setBrandingTick] = useState(0);
    // Ready-gate (branding-flash fix, 2026-12-23, Landing/Login
    // pattern): with no cache the brand blocks stay neutral until
    // the branding fetch settles — the factory name/logo is never
    // rendered as if it were the configuration.
    const [brandingReady, setBrandingReady] = useState(() => readBrandingCache() !== null);
    useEffect(() => {
        let cancelled = false;
        get("/auth/branding").then((data) => {
            if (cancelled || !data) return;
            if (data.site_name !== undefined) setSiteName(data.site_name || "");
            if (data.site_name_fa !== undefined) setSiteNameFa(data.site_name_fa || "");
            if (data.site_name_en !== undefined) setSiteNameEn(data.site_name_en || "");
            if (data.logo_url !== undefined) setLogoUrl(data.logo_url || "");
            if (data.logo_url_light !== undefined) setLogoUrlLight(data.logo_url_light || "");
            if (data.logo_url_dark !== undefined) setLogoUrlDark(data.logo_url_dark || "");
            if (data.site_meta_description !== undefined) setSiteMetaDescription(data.site_meta_description || "");
            writeBrandingCache(brandingPayloadToCache(data), {replace: true});
            setBrandingTick((n) => n + 1);
            setBrandingReady(true);
        }).catch(() => { if (!cancelled) setBrandingReady(true); });
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
    }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);
    const rawLogo = resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark);
    const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
    return {
        displayName: resolveSiteName({siteName, siteNameFa, siteNameEn}, lang),
        logo: rawLogo.startsWith("./") ? `${base}/${rawLogo.slice(2)}` : rawLogo,
        brandingTick,
        brandingReady,
    };
}

export default function Legal({kind}) {
    const {lang} = useLanguage();
    const {displayName, logo, brandingTick, brandingReady} = useBranding();
    // Admin-edited version (2026-12-17): when a page was published
    // from /admin/magazine/privacy|terms it replaces the built-in
    // seed copy below. The HTML arrives already sanitized by the
    // server allowlist; sanitizeLegalHtml re-checks it client-side
    // as defence in depth before it is rendered.
    const [custom, setCustom] = useState(null);
    useEffect(() => {
        let cancelled = false;
        setCustom(null);
        get(`/public/magazine/legal/${kind}/${lang === "en" ? "en" : "fa"}`)
            .then((data) => { if (!cancelled) setCustom(data?.page || null); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [kind, lang]);
    const seed = CONTENT[kind][lang] || CONTENT[kind].fa;
    const customToc = custom ? tocFromHtml(sanitizeLegalHtml(custom.html)) : null;
    const page = custom ? {
        title: custom.title || seed.title,
        lead: custom.lead || seed.lead,
        meta: custom.meta || seed.meta,
        highlights: (custom.highlights && custom.highlights.length)
            ? custom.highlights : seed.highlights,
        sections: seed.sections,
    } : seed;
    const updatedLabel = custom?.updated_at
        ? new Intl.DateTimeFormat(lang === "fa" ? "fa-IR" : "en-GB",
            {dateStyle: "long"}).format(new Date(custom.updated_at))
        : (UPDATED[lang] || UPDATED.fa);
    const updatedIso = custom?.updated_at
        ? String(custom.updated_at).slice(0, 10) : "2026-12-16";
    const ui = UI[lang] || UI.fa;
    const path = kind === "privacy" ? "/privacy-policy" : "/terms-of-service";
    const otherPath = kind === "privacy" ? "/terms-of-service" : "/privacy-policy";
    const otherTitle = kind === "privacy" ? ui.terms : ui.privacy;
    const Icon = kind === "privacy" ? ShieldCheck : FileText;
    const Arrow = lang === "fa" ? ArrowLeft : ArrowRight;
    const num = (n) => String(n).replace(/\d/g, (d) => (lang === "fa" ? "۰۱۲۳۴۵۶۷۸۹"[d] : d));

    useEffect(() => applySeo({
        // No factory name in the tab title / JSON-LD before the
        // branding is known (ready-gate above).
        title: brandingReady ? `${page.title} | ${displayName}` : page.title,
        description: page.meta,
        canonicalPath: path,
        image: brandingReady ? logo : "",
        lang,
        jsonLd: [{
            "@context": "https://schema.org",
            "@type": "WebPage",
            name: page.title,
            description: page.meta,
            inLanguage: lang === "fa" ? "fa-IR" : "en",
            dateModified: updatedIso,
            ...(brandingReady
                ? {isPartOf: {"@type": "WebSite", name: displayName, url: "https://mrwhmcs.ir/"}}
                : {}),
        }],
    }), [page, displayName, logo, lang, path, brandingTick, brandingReady, updatedIso]);

    return (
        <div className="cl legal">
            <PublicMotion />
            <AnalyticsGate />
            <header className="cl-header">
                <div className="cl-wrap cl-header-row">
                    <Link className="cl-brand" href="/" aria-label={brandingReady ? displayName : ui.home}>
                        {brandingReady
                            ? <img src={logo} alt="" className="cl-logo" />
                            : <span className="cl-logo cl-logo--pending" aria-hidden="true" />}
                        <span className="cl-brand-name">{brandingReady ? displayName : ""}</span>
                    </Link>
                    <div className="cl-header-tools">
                        <ThemeToggle />
                        <LanguageMenu />
                    </div>
                    <Link className="cl-consult" href="/#contact">
                        <span className="cl-consult-icon"><Headphones size={25} strokeWidth={2.25} aria-hidden="true" /></span>
                        <span><strong>{ui.contact.split("؟")[0].split("?")[0]}</strong></span>
                    </Link>
                </div>
                <nav className="cl-menu">
                    <div className="cl-wrap cl-menu-row">
                        <Link href="/">{ui.home}</Link>
                        <Link href="/#store">{ui.store}</Link>
                        <Link href="/magazine">{ui.magazine}</Link>
                        <Link href="/#faq">{ui.faq}</Link>
                    </div>
                </nav>
            </header>

            <section className="legal-hero">
                <div className="cl-wrap">
                    <span className="legal-hero-icon"><Icon size={30} aria-hidden="true" /></span>
                    <h1>{page.title}</h1>
                    <p>{page.lead}</p>
                    <span className="legal-updated">
                        <CalendarDays size={16} aria-hidden="true" />
                        {ui.updated}: <time dateTime={updatedIso}>{updatedLabel}</time>
                    </span>
                </div>
            </section>

            <main className="cl-wrap legal-main">
                <div className="legal-highlights">
                    {page.highlights.map(([title, text]) => (
                        <article key={title} className="legal-highlight">
                            <h2>{title}</h2>
                            <p>{text}</p>
                        </article>
                    ))}
                </div>

                <div className="legal-layout">
                    <aside className="legal-toc" aria-label={ui.toc}>
                        <h2>{ui.toc}</h2>
                        <ol>
                            {(customToc && customToc.toc.length
                                ? customToc.toc.map((item) => [item.text, item.id])
                                : page.sections.map(([title], i) =>
                                    [title, `section-${i + 1}`])
                            ).map(([title, anchor], i) => (
                                <li key={`${anchor}-${i}`}>
                                    <a href={`#${anchor}`}>
                                        <span>{num(i + 1)}</span>{title}
                                    </a>
                                </li>
                            ))}
                        </ol>
                        <div className="legal-related">
                            <span>{ui.other}</span>
                            <Link href={otherPath}>{otherTitle} <Arrow size={15} aria-hidden="true" /></Link>
                        </div>
                    </aside>

                    <article className="legal-body">
                        {custom ? (
                            <div className="legal-rich"
                                 dangerouslySetInnerHTML={{__html: customToc.html}} />
                        ) : page.sections.map(([title, paragraphs, bullets], i) => (
                            <section key={title} id={`section-${i + 1}`} className="legal-section">
                                <h2><span className="legal-section-num">{num(i + 1)}</span>{title}</h2>
                                {paragraphs.map((text) => <p key={text.slice(0, 40)}>{text}</p>)}
                                {bullets && (
                                    <ul>
                                        {bullets.map((item) => <li key={item}>{item}</li>)}
                                    </ul>
                                )}
                            </section>
                        ))}
                        <div className="legal-contact">
                            <Headphones size={22} aria-hidden="true" />
                            <p>{ui.contact}</p>
                            <Link href="/#contact" className="cl-btn">{ui.home} <Arrow size={15} aria-hidden="true" /></Link>
                        </div>
                    </article>
                </div>
            </main>

            <footer className="legal-footer">
                <div className="cl-wrap legal-footer-row">
                    <span>{brandingReady ? `© ${displayName} — ${ui.rights}` : ui.rights}</span>
                    <nav aria-label={ui.toc}>
                        <Link href="/privacy-policy">{ui.privacy}</Link>
                        <Link href="/terms-of-service">{ui.terms}</Link>
                        <Link href="/magazine">{ui.magazine}</Link>
                    </nav>
                </div>
            </footer>
        </div>
    );
}
