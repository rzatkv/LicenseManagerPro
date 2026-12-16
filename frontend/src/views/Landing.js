"use client";
// Client landing at "/" (2026-12-16): public storefront page only —
// header/menu, WebGL 3D hero, trust boxes, best sellers + special picks,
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
    Building2, Rocket, TrendingUp, Landmark,
} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get} from "../utils/api";
import {formatPrice, formatAmount} from "../utils/currency";
import {applySeo, fmt, num} from "../utils/magazine";
import {applyBranding, resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import AnalyticsGate from "../components/AnalyticsGate";
import PublicMotion, {PublicSkeleton} from "../components/PublicMotion";
import {pushDataLayer} from "../utils/ga";
import dynamic from "next/dynamic";
import Link from "next/link";

const HeroScene = dynamic(() => import("../components/HeroScene"), {ssr: false});
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Landing.css";

// Hero is a real-time three.js WebGL scene (components/HeroScene),
// dynamically imported so three.js stays off the initial bundle.
const SLIDES = [
    {id: "modules", cta: "#store"},
    {id: "templates", cta: "#store"},
    {id: "enterprise", cta: "#solutions"},
    {id: "websites", cta: "#contact"},
];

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
            mainEntity: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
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
    const dragX = useRef(null);
    const goTo = useCallback((index) => {
        setSlide(((index % SLIDES.length) + SLIDES.length) % SLIDES.length);
    }, []);


    useEffect(() => {
        if (heroPaused) return undefined;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
        const timer = setInterval(() => setSlide((s) => (s + 1) % SLIDES.length), 6000);
        return () => clearInterval(timer);
    }, [heroPaused, slide]);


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
    const [openFaq, setOpenFaq] = useState(1);
    const [faqQuery, setFaqQuery] = useState("");
    const [faqCat, setFaqCat] = useState("all");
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
                <a className="cl-product-cta" href="#contact"
                    onClick={() => pushDataLayer("product_view", {
                        product_id: product.id,
                        product_name: product.name,
                        product_slug: product.slug || undefined,
                    })}>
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
            <PublicMotion />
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
                        <Link href="/magazine" prefetch={true}>{t("landing.navMagazine")}</Link>
                        <a href="#faq">{t("landing.navFaq")}</a>
                    </div>
                </nav>
            </header>

            {/* ---------- hero 3D slider ---------- */}
            <section
                className="cl-hero" id="home" ref={heroRef}
                onMouseEnter={() => setHeroPaused(true)}
                onMouseLeave={() => setHeroPaused(false)}
                onPointerDown={onDragStart}
                onPointerUp={onDragEnd}
            >
                {/* Two columns: text at inline-start, the 3D scene in
                    its own clipped stage opposite — the canvas can
                    never sit under or over the copy (Reza, 2026-12-16:
                    «نماهای سه بعدی در وسط هستند بعضی جاها زیر نوشته
                    هم میرن که نباید برن»). Mobile stacks text above
                    the stage. Arrows + dots live in the text column's
                    flow, clear of both. */}
                <div className="cl-hero-grid">
                    <div className="cl-hero-text">
                        <div className="cl-hero-slides">
                            {SLIDES.map((item, i) => (
                                <div key={item.id}
                                     className={`cl-hero-slide${i === slide ? " is-active" : ""}`}
                                     aria-hidden={i !== slide}>
                                    <h1>{t(`landing.slide${i + 1}Title`)}</h1>
                                    <p>{t(`landing.slide${i + 1}Desc`)}</p>
                                    <a className="cl-btn" href={item.cta} tabIndex={i === slide ? 0 : -1}>
                                        {t(`landing.slide${i + 1}Cta`)} <Arrow size={16} aria-hidden="true" />
                                    </a>
                                </div>
                            ))}
                        </div>
                        <div className="cl-hero-controls">
                            <button type="button" className="cl-hero-arrow cl-hero-arrow--prev"
                                    aria-label={t("landing.heroPrev")} onClick={() => goTo(slide - 1)}>
                                {rtl ? <ArrowRight size={24} strokeWidth={2.75} /> : <ArrowLeft size={24} strokeWidth={2.75} />}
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
                            <button type="button" className="cl-hero-arrow cl-hero-arrow--next"
                                    aria-label={t("landing.heroNext")} onClick={() => goTo(slide + 1)}>
                                {rtl ? <ArrowLeft size={24} strokeWidth={2.75} /> : <ArrowRight size={24} strokeWidth={2.75} />}
                            </button>
                        </div>
                    </div>
                    <div className="cl-hero-stage">
                        <HeroScene slide={slide} rtl={rtl} />
                    </div>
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
                    {!catalog && !catalogError && <PublicSkeleton count={3} label={t("landing.storeLoading")} />}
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
                    {magArticles === null && <PublicSkeleton count={3} label={t("common.loading")} />}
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
                                        <Link href={`/magazine/article?slug=${encodeURIComponent(article.slug)}`} prefetch={true}>
                                            {article.title}
                                        </Link>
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
                                        <Link href={`/magazine/article?slug=${encodeURIComponent(article.slug)}`} prefetch={true}>
                                            {t("landing.magReadMore")}
                                        </Link>
                                    </p>
                                </article>
                            ))}
                        </div>
                    )}
                    <p className="cl-state">
                        <Link className="cl-btn cl-btn--ghost" href="/magazine" prefetch={true}>{t("landing.magAll")}</Link>
                    </p>
                </section>

                {/* ---------- FAQ ---------- */}
                <section className="cl-section" id="faq">
                    {sectionHead(t("landing.faqTitle"), t("landing.faqSub"))}
                    <div className="cl-faq-tools">
                        <label className="cl-faq-search">
                            <Search size={17} aria-hidden="true" />
                            <input type="search" value={faqQuery}
                                   onChange={(e) => setFaqQuery(e.target.value)}
                                   placeholder={t("landing.faqSearch")}
                                   aria-label={t("landing.faqSearch")} />
                        </label>
                        <div className="cl-faq-cats" role="tablist">
                            {[["all", "landing.faqCatAll"], ["license", "landing.faqCatLicense"],
                              ["support", "landing.faqCatSupport"], ["custom", "landing.faqCatCustom"]]
                                .map(([id, key]) => (
                                    <button key={id} type="button" role="tab"
                                            aria-selected={faqCat === id}
                                            className={faqCat === id ? "is-active" : ""}
                                            onClick={() => setFaqCat(id)}>
                                        {t(key)}
                                    </button>
                                ))}
                        </div>
                    </div>
                    <div className="cl-faq">
                        {(() => {
                            const cats = {1: "license", 2: "support", 3: "license", 4: "custom",
                                          5: "custom", 6: "license", 7: "support", 8: "custom", 9: "support"};
                            const fq = faqQuery.trim().toLowerCase();
                            const items = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) =>
                                (faqCat === "all" || cats[n] === faqCat) &&
                                (!fq || `${t(`landing.faq${n}Q`)} ${t(`landing.faq${n}A`)}`
                                    .toLowerCase().includes(fq)));
                            if (!items.length) return <p className="cl-state">{t("landing.faqNoResults")}</p>;
                            return items.map((n) => (
                                <div className={`cl-faq-item${openFaq === n ? " is-open" : ""}`} key={n}>
                                    <button type="button" aria-expanded={openFaq === n}
                                            onClick={() => {
                                                if (openFaq !== n) {
                                                    pushDataLayer("faq_open", {
                                                        faq_id: n, faq_category: cats[n],
                                                    });
                                                }
                                                setOpenFaq(openFaq === n ? 0 : n);
                                            }}>
                                        <span className="cl-faq-q">
                                            <span className="cl-faq-num">{formatAmount(n, lang)}</span>
                                            {t(`landing.faq${n}Q`)}
                                        </span>
                                        <ChevronDown size={19} aria-hidden="true" />
                                    </button>
                                    <div className="cl-faq-body">
                                        <div><p>{t(`landing.faq${n}A`)}</p></div>
                                    </div>
                                </div>
                            ));
                        })()}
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
                        <Link href="/magazine" prefetch={true}>{t("landing.navMagazine")}</Link>
                        <a href="#faq">{t("landing.navFaq")}</a>
                        <Link href="/privacy-policy" prefetch={true}>{t("landing.footerPrivacy")}</Link>
                        <Link href="/terms-of-service" prefetch={true}>{t("landing.footerTerms")}</Link>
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
                    <span>{t("landing.footerNoAi")}</span>
                    {/* Honeypot trap: hidden from humans, disallowed in
                        robots.txt — only a crawler ignoring robots.txt
                        follows it and gets logged/banned. */}
                    <a href="/archive/private-content-index" aria-hidden="true"
                        tabIndex={-1} rel="nofollow"
                        style={{position: "absolute", width: 1, height: 1,
                            overflow: "hidden", opacity: 0, pointerEvents: "none"}}>
                        archive
                    </a>
                </div>
            </footer>
        </div>
    );
}

export default Landing;
