"use client";
// Client landing at "/" (2026-12-16): public storefront page only —
// header/menu, video hero, trust boxes, best sellers + special picks,
// product showcase, solutions, stage selector, quality, customer
// voices, magazine, FAQ, footer. NO customer panel, login, cart or
// checkout here; no admin entry is shown anywhere public.
// Products come from the public GET /api/public/products contract
// {currency, products:[{id,name,slug,description,group,created_at,
// order_count,periods:[{cycle,label,duration_days,price}]}]} — demo
// mode answers the same shape from demoData, live-empty shows an
// honest empty state. Branding follows the Login pattern: seed from
// the localStorage cache, then refresh from GET /auth/branding.
import React, {useState, useEffect, useRef, useCallback} from "react";
import {
    Search, Headphones, Zap, RefreshCw, ShieldCheck, ChevronLeft, ChevronRight,
    ChevronDown, ArrowLeft, ArrowRight, Quote, Package, BadgeCheck, Users,
    Building2, Rocket, TrendingUp, Landmark, Send, MessageSquare, Server,
} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get} from "../utils/api";
import {formatPrice, formatAmount} from "../utils/currency";
import {applySeo, fmt, num} from "../utils/magazine";
import {applyBranding, resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import AnalyticsGate from "../components/AnalyticsGate";
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Landing.css";

// Hero videos ship as base64 text modules (src/assets/landing/*.js),
// not binary .mp4 files: the repo is pushed via GitHub push-files,
// which is UTF-8 text only. Each is dynamic-imported (own chunk, off
// the initial parse path), decoded to a Blob and played from an
// object URL created in an effect — never during render, so the
// static-export prerender and hydration stay identical.
const SLIDES = [
    {id: "modules", load: () => import("../assets/landing/slide-modules"), cta: "#store"},
    {id: "templates", load: () => import("../assets/landing/slide-templates"), cta: "#store"},
    {id: "enterprise", load: () => import("../assets/landing/slide-enterprise"), cta: "#solutions"},
    {id: "websites", load: () => import("../assets/landing/slide-websites"), cta: "#contact"},
];

const base64ToObjectUrl = (base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], {type: "video/mp4"}));
};
const TRUST_ICONS = [Headphones, Zap, RefreshCw, ShieldCheck];
const SOLUTION_ICONS = [Zap, BadgeCheck, Users, Building2];
const STAGE_ICONS = [Rocket, TrendingUp, Landmark];

const byNewest = (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""));
const cheapestPeriod = (product) =>
    [...(product.periods || [])].sort((a, b) => (a.price || 0) - (b.price || 0))[0] || null;

function Landing() {
    const {t, lang} = useLanguage();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const rtl = lang === "fa";
    const Arrow = rtl ? ArrowLeft : ArrowRight;

    // ---- branding (same pattern as the previous stub / Login) ----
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

    // ---- products (public contract; demo answers the same shape) ----
    const [catalog, setCatalog] = useState(null); // {currency, products}
    const [catalogError, setCatalogError] = useState(false);
    const loadCatalog = useCallback(() => {
        setCatalogError(false);
        get("/public/products")
            .then((data) => setCatalog({
                currency: (data && data.currency) || "toman",
                products: Array.isArray(data && data.products) ? data.products : [],
            }))
            .catch(() => setCatalogError(true));
    }, []);
    useEffect(loadCatalog, [loadCatalog]);

    // ---- magazine (مجله): real latest articles only; live-empty is
    // an honest empty state, demo answers from demoData seed. ----
    const [magArticles, setMagArticles] = useState(null);
    useEffect(() => {
        let cancelled = false;
        get(`/public/magazine/articles?lang=${lang}&sort=featured&page=1&page_size=3`)
            .then((data) => {
                if (!cancelled) setMagArticles(Array.isArray(data?.items) ? data.items : []);
            })
            .catch(() => { if (!cancelled) setMagArticles([]); });
        return () => { cancelled = true; };
    }, [lang]);

    // ---- SEO: canonical + OpenGraph + FAQPage JSON-LD (static
    // export injects head tags client-side; see utils/magazine). ----
    useEffect(() => applySeo({
        title: displayName,
        description: siteMetaDescription || t("landing.footerAbout"),
        canonicalPath: "/",
        image: resolvedLogo,
        lang,
        jsonLd: [{
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: [1, 2, 3, 4, 5].map((n) => ({
                "@type": "Question",
                name: t(`landing.faq${n}Q`),
                acceptedAnswer: {"@type": "Answer", text: t(`landing.faq${n}A`)},
            })),
        }],
    }), [displayName, siteMetaDescription, resolvedLogo, lang, t]);

    const products = catalog ? catalog.products : [];
    const currency = catalog ? catalog.currency : "toman";
    const newest = [...products].sort(byNewest);
    // No discount field exists in the contract, so no discount is ever
    // shown: best sellers rank by order_count, special picks are newest.
    const bestSellers = [...products]
        .sort((a, b) => (b.order_count || 0) - (a.order_count || 0) || byNewest(a, b))
        .slice(0, 4);
    const specialPicks = newest.slice(0, 4);

    // ---- search filters the showcase and scrolls to it ----
    const [query, setQuery] = useState("");
    const scrolledForSearch = useRef(false);
    const onSearch = (value) => {
        setQuery(value);
        if (value.trim() && !scrolledForSearch.current) {
            scrolledForSearch.current = true;
            document.getElementById("store")?.scrollIntoView({behavior: "smooth", block: "start"});
        }
        if (!value.trim()) scrolledForSearch.current = false;
    };
    useEffect(() => {
        try {
            const product = new URLSearchParams(window.location.search).get("product");
            if (product) setQuery(product);
        } catch (e) { /* prerender */ }
    }, []);
    const q = query.trim().toLowerCase();
    const showcase = q
        ? newest.filter((p) => [p.name, p.description, p.slug,
                p.group && typeof p.group === "object" ? p.group.name : p.group]
            .some((field) => String(field || "").toLowerCase().includes(q)))
        : newest.slice(0, 8);

    // ---- hero slider (hand-rolled; no slider library) ----
    const [slide, setSlide] = useState(0);
    const [heroPaused, setHeroPaused] = useState(false);
    const heroRef = useRef(null);
    const videoRefs = useRef([]);
    const dragX = useRef(null);
    const goTo = useCallback((index) => {
        setSlide(((index % SLIDES.length) + SLIDES.length) % SLIDES.length);
    }, []);

    // Decode the base64 video modules to Blob object URLs.
    const [videoUrls, setVideoUrls] = useState([]);
    useEffect(() => {
        let cancelled = false;
        let urls = [];
        Promise.allSettled(SLIDES.map((item) => item.load()))
            .then((results) => {
                urls = results.map((result) =>
                    result.status === "fulfilled" ? base64ToObjectUrl(result.value.default) : null);
                if (cancelled) {
                    urls.forEach((url) => url && URL.revokeObjectURL(url));
                    urls = [];
                    return;
                }
                setVideoUrls(urls);
            });
        return () => {
            cancelled = true;
            urls.forEach((url) => url && URL.revokeObjectURL(url));
        };
    }, []);

    useEffect(() => {
        if (heroPaused) return undefined;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
        const timer = setInterval(() => setSlide((s) => (s + 1) % SLIDES.length), 6000);
        return () => clearInterval(timer);
    }, [heroPaused, slide]);

    // Only the visible slide's video plays; all pause offscreen.
    useEffect(() => {
        const hero = heroRef.current;
        if (!hero) return undefined;
        const sync = (visible) => {
            videoRefs.current.forEach((video, i) => {
                if (!video) return;
                if (visible && i === slide) video.play().catch(() => {});
                else video.pause();
            });
        };
        const observer = new IntersectionObserver(
            ([entry]) => sync(entry.isIntersecting), {threshold: 0.25});
        observer.observe(hero);
        return () => observer.disconnect();
        // videoUrls: re-sync once the Blob URLs land so the active
        // slide starts playing without waiting for a slide change.
    }, [slide, videoUrls]);

    const onDragStart = (event) => { dragX.current = event.clientX; };
    const onDragEnd = (event) => {
        if (dragX.current === null) return;
        const dx = event.clientX - dragX.current;
        dragX.current = null;
        if (Math.abs(dx) < 48) return;
        // Dragging toward the inline-end advances in both directions.
        goTo(slide + ((dx < 0) === !rtl ? 1 : -1));
    };

    const [stage, setStage] = useState(0);
    const [openFaq, setOpenFaq] = useState(0);
    // Year in the UI digits but never grouped (۲۰۲۶, not ۲٬۰۲۶).
    const year = String(new Date().getFullYear())
        .replace(/\d/g, (d) => (lang === "fa" ? "۰۱۲۳۴۵۶۷۸۹"[d] : d));

    const priceLine = (product) => {
        const period = cheapestPeriod(product);
        if (!period) return <span className="cl-price cl-price--ask">{t("landing.priceOnRequest")}</span>;
        const cycle = period.label || t(`cycle.${period.cycle}`);
        return (
            <span className="cl-price">
                {t("landing.fromPrice")} <bdi>{formatPrice(period.price, currency, lang, t)}</bdi>
                <span className="cl-price-cycle"> {t("landing.perCycle")} {cycle}</span>
            </span>
        );
    };

    const productCard = (product, badge) => (
        <article className="cl-card cl-product" key={product.id}>
            <div className="cl-product-head">
                <span className="cl-product-icon"><Package size={20} aria-hidden="true" /></span>
                {badge}
            </div>
            <h3><bdi>{product.name}</bdi></h3>
            {product.group && <p className="cl-product-group">{t("landing.groupLabel")}: <bdi>{product.group}</bdi></p>}
            {product.description && <p className="cl-product-desc"><bdi>{product.description}</bdi></p>}
            <div className="cl-product-foot">
                {priceLine(product)}
                <a className="cl-product-cta" href="#contact">
                    {t("landing.consultCta")} <Arrow size={15} aria-hidden="true" />
                </a>
            </div>
        </article>
    );

    const sectionHead = (title, sub) => (
        <div className="cl-section-head">
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
        </div>
    );

    return (
        <div className="cl">
            <AnalyticsGate />
            {/* ---------- header + menu ---------- */}
            <header className="cl-header">
                <div className="cl-wrap cl-header-row">
                    <a className="cl-brand" href="#home" aria-label={displayName}>
                        {brandingReady
                            ? <img src={resolvedLogo} alt="" className="cl-logo" />
                            : <span className="cl-logo cl-logo--pending" aria-hidden="true" />}
                        <span className="cl-brand-name">{brandingReady ? displayName : ""}</span>
                    </a>
                    <label className="cl-search">
                        <Search size={17} aria-hidden="true" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => onSearch(e.target.value)}
                            placeholder={t("landing.searchPlaceholder")}
                            aria-label={t("landing.searchLabel")}
                        />
                    </label>
                    <div className="cl-header-tools">
                        <ThemeToggle />
                        <LanguageMenu />
                    </div>
                    <a className="cl-consult" href="#contact">
                        <span className="cl-consult-icon"><Headphones size={25} strokeWidth={2.25} aria-hidden="true" /></span>
                        <span>
                            <strong>{t("landing.consultTitle")}</strong>
                            <small>{t("landing.consultSub")}</small>
                        </span>
                    </a>
                </div>
                <nav className="cl-menu">
                    <div className="cl-wrap cl-menu-row">
                        <a href="#home">{t("landing.navHome")}</a>
                        <a href="#store">{t("landing.navStore")}</a>
                        <a href="/magazine">{t("landing.navMagazine")}</a>
                        <a href="#faq">{t("landing.navFaq")}</a>
                    </div>
                </nav>
            </header>

            {/* ---------- hero video slider ---------- */}
            <section
                className="cl-hero" id="home" ref={heroRef}
                onMouseEnter={() => setHeroPaused(true)}
                onMouseLeave={() => setHeroPaused(false)}
                onPointerDown={onDragStart}
                onPointerUp={onDragEnd}
            >
                <div className="cl-hero-track" dir="ltr"
                     style={{transform: `translateX(-${slide * 100}%)`}}>
                    {SLIDES.map((item, i) => (
                        <div className="cl-hero-slide" key={item.id} aria-hidden={i !== slide}>
                            <video
                                ref={(el) => { videoRefs.current[i] = el; }}
                                src={videoUrls[i] || undefined}
                                autoPlay muted loop playsInline
                                preload="auto"
                            />
                            <div className="cl-hero-overlay" dir={rtl ? "rtl" : "ltr"}>
                                <div className="cl-wrap">
                                    <h1>{t(`landing.slide${i + 1}Title`)}</h1>
                                    <p>{t(`landing.slide${i + 1}Desc`)}</p>
                                    <a className="cl-btn" href={item.cta} tabIndex={i === slide ? 0 : -1}>
                                        {t(`landing.slide${i + 1}Cta`)} <Arrow size={16} aria-hidden="true" />
                                    </a>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
                {/* floating solid 3D icon-objects: identity, SMS, Telegram, server */}
                <div className="cl-hero-floats" aria-hidden="true">
                    <span className="cl-float cl-float--shield"><ShieldCheck size={26} /></span>
                    <span className="cl-float cl-float--sms"><MessageSquare size={24} /></span>
                    <span className="cl-float cl-float--plane"><Send size={24} /></span>
                    <span className="cl-float cl-float--server"><Server size={24} /></span>
                    <span className="cl-cube cl-cube--a"><i /><i /><i /></span>
                    <span className="cl-cube cl-cube--b"><i /><i /><i /></span>
                </div>
                <button type="button" className="cl-hero-arrow cl-hero-arrow--prev"
                        aria-label={t("landing.heroPrev")} onClick={() => goTo(slide - 1)}>
                    {rtl ? <ArrowRight size={24} strokeWidth={2.75} /> : <ArrowLeft size={24} strokeWidth={2.75} />}
                </button>
                <button type="button" className="cl-hero-arrow cl-hero-arrow--next"
                        aria-label={t("landing.heroNext")} onClick={() => goTo(slide + 1)}>
                    {rtl ? <ArrowLeft size={24} strokeWidth={2.75} /> : <ArrowRight size={24} strokeWidth={2.75} />}
                </button>
                <div className="cl-hero-dots">
                    {SLIDES.map((item, i) => (
                        <button
                            key={item.id} type="button"
                            className={i === slide ? "is-active" : ""}
                            aria-label={`${t("landing.heroGoTo")} ${formatAmount(i + 1, lang)}`}
                            aria-current={i === slide}
                            onClick={() => goTo(i)}
                        />
                    ))}
                </div>
            </section>

            <main className="cl-wrap">
                {/* ---------- trust boxes ---------- */}
                <section className="cl-trust">
                    {TRUST_ICONS.map((Icon, i) => (
                        <article className="cl-card cl-trust-card" key={i}>
                            <span className="cl-trust-icon"><Icon size={22} aria-hidden="true" /></span>
                            <h3>{t(`landing.trust${i + 1}Title`)}</h3>
                            <p>{t(`landing.trust${i + 1}Desc`)}</p>
                        </article>
                    ))}
                </section>

                {/* ---------- best sellers + special picks ---------- */}
                {products.length > 0 && (
                    <section className="cl-section">
                        {sectionHead(t("landing.bestTitle"), t("landing.bestSub"))}
                        <div className="cl-grid">
                            {bestSellers.map((p) => productCard(p,
                                <span className="cl-badge">{formatAmount(p.order_count || 0, lang)} {t("landing.ordersLabel")}</span>))}
                        </div>
                    </section>
                )}
                {products.length > 0 && (
                    <section className="cl-section">
                        {sectionHead(t("landing.specialTitle"), t("landing.specialSub"))}
                        <div className="cl-grid">
                            {specialPicks.map((p) => productCard(p,
                                <span className="cl-badge cl-badge--new">{t("landing.newBadge")}</span>))}
                        </div>
                    </section>
                )}

                {/* ---------- showcase ---------- */}
                <section className="cl-section" id="store">
                    {sectionHead(t("landing.storeTitle"), t("landing.storeSub"))}
                    {!catalog && !catalogError && <p className="cl-state">{t("landing.storeLoading")}</p>}
                    {catalogError && (
                        <div className="cl-state">
                            <p>{t("landing.storeError")}</p>
                            <button type="button" className="cl-btn cl-btn--ghost" onClick={loadCatalog}>
                                {t("landing.storeRetry")}
                            </button>
                        </div>
                    )}
                    {catalog && products.length === 0 && <p className="cl-state">{t("landing.storeEmpty")}</p>}
                    {catalog && products.length > 0 && showcase.length === 0 &&
                        <p className="cl-state">{t("landing.storeNoResults")}</p>}
                    {showcase.length > 0 && (
                        <div className="cl-grid">
                            {showcase.map((p) => productCard(p, null))}
                        </div>
                    )}
                </section>

                {/* ---------- solutions ---------- */}
                <section className="cl-section" id="solutions">
                    {sectionHead(t("landing.solutionsTitle"), t("landing.solutionsSub"))}
                    <div className="cl-grid">
                        {SOLUTION_ICONS.map((Icon, i) => (
                            <article className="cl-card" key={i}>
                                <span className="cl-trust-icon"><Icon size={22} aria-hidden="true" /></span>
                                <h3>{t(`landing.sol${i + 1}Title`)}</h3>
                                <p>{t(`landing.sol${i + 1}Desc`)}</p>
                            </article>
                        ))}
                    </div>
                </section>

                {/* ---------- stage selector ---------- */}
                <section className="cl-section">
                    {sectionHead(t("landing.stageTitle"), t("landing.stageSub"))}
                    <div className="cl-stage">
                        <div className="cl-stage-tabs" role="tablist">
                            {STAGE_ICONS.map((Icon, i) => (
                                <button
                                    key={i} type="button" role="tab"
                                    aria-selected={stage === i}
                                    className={stage === i ? "is-active" : ""}
                                    onClick={() => setStage(i)}
                                >
                                    <Icon size={18} aria-hidden="true" /> {t(`landing.stage${i + 1}Tab`)}
                                </button>
                            ))}
                        </div>
                        <article className="cl-card cl-stage-panel" key={stage}>
                            <h3>{t(`landing.stage${stage + 1}Title`)}</h3>
                            <p>{t(`landing.stage${stage + 1}Desc`)}</p>
                            <ul>
                                {[1, 2, 3].map((n) => (
                                    <li key={n}>
                                        <BadgeCheck size={16} aria-hidden="true" />
                                        {t(`landing.stage${stage + 1}Point${n}`)}
                                    </li>
                                ))}
                            </ul>
                            <a className="cl-btn" href="#contact">
                                {t("landing.stageCta")} <Arrow size={16} aria-hidden="true" />
                            </a>
                        </article>
                    </div>
                </section>

                {/* ---------- quality ---------- */}
                <section className="cl-section cl-quality">
                    {sectionHead(t("landing.qualityTitle"), t("landing.qualityDesc"))}
                    <div className="cl-grid cl-grid--3">
                        {[1, 2, 3].map((n) => (
                            <article className="cl-card" key={n}>
                                <span className="cl-trust-icon"><ShieldCheck size={22} aria-hidden="true" /></span>
                                <h3>{t(`landing.quality${n}Title`)}</h3>
                                <p>{t(`landing.quality${n}Desc`)}</p>
                            </article>
                        ))}
                    </div>
                </section>

                {/* ---------- customer voices ---------- */}
                <section className="cl-section">
                    {sectionHead(t("landing.voicesTitle"), t("landing.voicesSub"))}
                    <div className="cl-grid cl-grid--3">
                        {[1, 2, 3].map((n) => (
                            <figure className="cl-card cl-voice" key={n}>
                                <Quote size={20} aria-hidden="true" />
                                <blockquote>{t(`landing.voice${n}Text`)}</blockquote>
                                <figcaption>{t(`landing.voice${n}Role`)}</figcaption>
                            </figure>
                        ))}
                    </div>
                </section>

                {/* ---------- magazine ---------- */}
                <section className="cl-section" id="magazine">
                    {sectionHead(t("landing.magTitle"), t("landing.magSub"))}
                    {magArticles === null && <p className="cl-state">{t("common.loading")}</p>}
                    {magArticles !== null && magArticles.length === 0 && (
                        <p className="cl-state">{t("landing.magEmpty")}</p>
                    )}
                    {magArticles !== null && magArticles.length > 0 && (
                        <div className="cl-grid cl-grid--3">
                            {magArticles.map((article) => (
                                <article className="cl-card cl-article" key={article.id}>
                                    {article.cover_url && (
                                        <img src={article.cover_url} alt={article.cover_alt || ""}
                                             loading="lazy" decoding="async"
                                             style={{width: "100%", aspectRatio: "16 / 9",
                                                     objectFit: "cover", borderRadius: 12,
                                                     marginBottom: 12}} />
                                    )}
                                    {article.category && (
                                        <span className="cl-badge">{article.category.name}</span>
                                    )}
                                    <h3>
                                        <a href={`/magazine/article?slug=${encodeURIComponent(article.slug)}`}>
                                            {article.title}
                                        </a>
                                    </h3>
                                    <p>{article.excerpt}</p>
                                    <span className="cl-article-read">
                                        {fmt(t("magazine.readingTime"),
                                             {count: num(article.reading_time_minutes || 1, lang)})}
                                        {article.author_name
                                            ? ` — ${fmt(t("magazine.author"), {name: article.author_name})}`
                                            : ""}
                                    </span>
                                    <p>
                                        <a href={`/magazine/article?slug=${encodeURIComponent(article.slug)}`}>
                                            {t("landing.magReadMore")}
                                        </a>
                                    </p>
                                </article>
                            ))}
                        </div>
                    )}
                    <p className="cl-state">
                        <a className="cl-btn cl-btn--ghost" href="/magazine">{t("landing.magAll")}</a>
                    </p>
                </section>

                {/* ---------- FAQ ---------- */}
                <section className="cl-section" id="faq">
                    {sectionHead(t("landing.faqTitle"), null)}
                    <div className="cl-faq">
                        {[1, 2, 3, 4, 5].map((n) => (
                            <div className={`cl-faq-item${openFaq === n ? " is-open" : ""}`} key={n}>
                                <button
                                    type="button"
                                    aria-expanded={openFaq === n}
                                    onClick={() => setOpenFaq(openFaq === n ? 0 : n)}
                                >
                                    <span>{t(`landing.faq${n}Q`)}</span>
                                    <ChevronDown size={18} aria-hidden="true" />
                                </button>
                                {openFaq === n && <p>{t(`landing.faq${n}A`)}</p>}
                            </div>
                        ))}
                    </div>
                </section>
            </main>

            {/* ---------- footer ---------- */}
            <footer className="cl-footer" id="contact">
                <div className="cl-wrap cl-footer-grid">
                    <div className="cl-footer-brand">
                        <span className="cl-brand">
                            {brandingReady && <img src={resolvedLogo} alt="" className="cl-logo" />}
                            <span className="cl-brand-name">{brandingReady ? displayName : ""}</span>
                        </span>
                        <p>{t("landing.footerAbout")}</p>
                    </div>
                    <nav aria-label={t("landing.footerLinks")}>
                        <h3>{t("landing.footerLinks")}</h3>
                        <a href="#home">{t("landing.navHome")}</a>
                        <a href="#store">{t("landing.navStore")}</a>
                        <a href="/magazine">{t("landing.navMagazine")}</a>
                        <a href="#faq">{t("landing.navFaq")}</a>
                    </nav>
                    <div>
                        <h3>{t("landing.footerServices")}</h3>
                        <a href="#solutions">{t("landing.slide1Title")}</a>
                        <a href="#solutions">{t("landing.slide2Title")}</a>
                        <a href="#solutions">{t("landing.slide3Title")}</a>
                        <a href="#solutions">{t("landing.slide4Title")}</a>
                    </div>
                    <div>
                        <h3>{t("landing.footerContact")}</h3>
                        <p>{t("landing.footerContactText")}</p>
                        <div className="cl-trust-symbols">
                            <span>{t("landing.footerTrust1")}</span>
                            <span>{t("landing.footerTrust2")}</span>
                        </div>
                        <small>{t("landing.footerTrustNote")}</small>
                    </div>
                </div>
                <div className="cl-wrap cl-footer-bottom">
                    <span>© <bdi>{year}</bdi> {displayName} — {t("landing.footerRights")}</span>
                </div>
            </footer>
        </div>
    );
}

export default Landing;
