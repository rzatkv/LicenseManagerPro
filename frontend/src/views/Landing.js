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
    ArrowLeft, ArrowRight, Quote, Package, BadgeCheck, Users,
    Building2, Rocket, TrendingUp, Landmark, KeyRound, LifeBuoy, Wrench,
    MessageCircleQuestion, Globe2, Download, Puzzle, ArrowRightLeft, Sparkles,
    Heart, Star, Check, Server, Palette,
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
import {normalizeLandingSections} from "../utils/landingContent";
import dynamic from "next/dynamic";
import Link from "next/link";

const HeroScene = dynamic(() => import("../components/HeroScene"), {ssr: false});
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Landing.css";

// Hero is a real-time three.js WebGL scene (components/HeroScene),
// dynamically imported so three.js stays off the initial bundle.
// Section copy comes from the مجله landing editors (published
// backend content), falling back to the built-in seed per section.
const SCENE_INDEX = {modules: 0, templates: 1, enterprise: 2, websites: 3};
const ICON_MAP = {
    headphones: Headphones, zap: Zap, refresh: RefreshCw,
    shield: ShieldCheck, badge: BadgeCheck, users: Users,
    building: Building2, rocket: Rocket, trending: TrendingUp,
    landmark: Landmark, key: KeyRound, globe: Globe2,
    download: Download, puzzle: Puzzle, message: MessageCircleQuestion,
    package: Package, sparkles: Sparkles, heart: Heart, star: Star,
    check: Check, server: Server, palette: Palette, wrench: Wrench,
    "life-buoy": LifeBuoy,
};
const iconFor = (name) => ICON_MAP[name] || Sparkles;

// FAQ answers are rendered open in semantic cards (not hidden behind
// an accordion), so visitors and crawlers see the full answer text
// immediately. Search/category controls only narrow the card grid.
const FAQ_CATEGORY_ICONS = {
    all: Sparkles, license: KeyRound, support: LifeBuoy, custom: Wrench,
};
const FAQ_ITEM_ICONS = [Zap, RefreshCw, Globe2, Puzzle,
    MessageCircleQuestion, Download, Headphones, ArrowRightLeft,
    ShieldCheck];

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
                writeBrandingCache(brandingPayloadToCache(data), {replace: true});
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

    // ---- landing section content (مجله editors): published
    // backend copy per section/language, seed fallback until then.
    const [content, setContent] = useState(() =>
        normalizeLandingSections(null, lang === "en" ? "en" : "fa"));
    useEffect(() => {
        let cancelled = false;
        const contentLang = lang === "en" ? "en" : "fa";
        setContent(normalizeLandingSections(null, contentLang));
        get(`/public/magazine/landing/${contentLang}`)
            .then((data) => {
                if (!cancelled) {
                    setContent(normalizeLandingSections(
                        data?.sections, contentLang));
                }
            })
            .catch(() => { /* seed copy stays */ });
        return () => { cancelled = true; };
    }, [lang]);
    const header = content.header;
    const slides = (content.slider.slides || [])
        .filter((item) => item.enabled !== false && item.title);
    const trustCards = (content.trust.cards || [])
        .filter((item) => item.enabled !== false && item.title);
    const faqItems = (content.faq.items || [])
        .filter((item) => item.enabled !== false && item.question && item.answer);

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
        description: siteMetaDescription || content.footer.about,
        canonicalPath: "/",
        image: resolvedLogo,
        lang,
        jsonLd: [{
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: faqItems.map((item) => ({
                "@type": "Question",
                name: item.question,
                acceptedAnswer: {"@type": "Answer", text: item.answer},
            })),
        }],
    }), [displayName, siteMetaDescription, resolvedLogo, lang, content, faqItems]);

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
    const slideCount = Math.max(slides.length, 1);
    const goTo = useCallback((index) => {
        setSlide(((index % slideCount) + slideCount) % slideCount);
    }, [slideCount]);
    useEffect(() => {
        if (slide >= slideCount) setSlide(0);
    }, [slide, slideCount]);


    useEffect(() => {
        const seconds = Number(content.slider.autoplay_seconds);
        if (heroPaused || !seconds || slideCount < 2) return undefined;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
        const timer = setInterval(
            () => setSlide((s) => (s + 1) % slideCount), seconds * 1000);
        return () => clearInterval(timer);
    }, [heroPaused, slide, slideCount, content.slider.autoplay_seconds]);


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
                    {header.show_search !== false && (
                        <label className="cl-search">
                            <Search size={17} aria-hidden="true" />
                            <input
                                type="search" autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true"
                                value={query}
                                onChange={(e) => onSearch(e.target.value)}
                                placeholder={header.search_placeholder}
                                aria-label={header.search_label}
                            />
                        </label>
                    )}
                    <div className="cl-header-tools">
                        <ThemeToggle />
                        <LanguageMenu />
                    </div>
                    {header.show_consult !== false && (
                        <a className="cl-consult" href={header.consult_href || "#contact"}>
                            <span className="cl-consult-icon"><Headphones size={25} strokeWidth={2.25} aria-hidden="true" /></span>
                            <span>
                                <strong>{header.consult_title}</strong>
                                <small>{header.consult_sub}</small>
                            </span>
                        </a>
                    )}
                </div>
                <nav className="cl-menu">
                    <div className="cl-wrap cl-menu-row">
                        {(header.nav_items || [])
                            .filter((item) => item.enabled !== false && item.label)
                            .map((item, i) => item.href === "/magazine" ? (
                                <Link key={i} href="/magazine" prefetch={true}>
                                    {item.label}
                                </Link>
                            ) : (
                                <a key={i} href={item.href || "#"}>{item.label}</a>
                            ))}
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
                            {slides.map((item, i) => (
                                <div key={i}
                                     className={`cl-hero-slide${i === slide ? " is-active" : ""}`}
                                     aria-hidden={i !== slide}>
                                    <h1>{item.title}</h1>
                                    <p>{item.description}</p>
                                    {item.cta_label && (
                                        <a className="cl-btn" href={item.cta_href || "#store"} tabIndex={i === slide ? 0 : -1}>
                                            {item.cta_label} <Arrow size={16} aria-hidden="true" />
                                        </a>
                                    )}
                                </div>
                            ))}
                        </div>
                        <div className="cl-hero-controls">
                            <button type="button" className="cl-hero-arrow cl-hero-arrow--prev"
                                    aria-label={t("landing.heroPrev")} onClick={() => goTo(slide - 1)}>
                                {rtl ? <ArrowRight size={24} strokeWidth={2.75} /> : <ArrowLeft size={24} strokeWidth={2.75} />}
                            </button>
                            <div className="cl-hero-dots">
                                {slides.map((item, i) => (
                                    <button
                                        key={i} type="button"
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
                        <HeroScene slide={SCENE_INDEX[slides[slide]?.scene] ?? 0} rtl={rtl} />
                    </div>
                </div>
            </section>

            <main className="cl-wrap">
                {/* ---------- trust boxes ---------- */}
                <section className="cl-trust">
                    {trustCards.map((card, i) => {
                        const Icon = iconFor(card.icon);
                        return (
                            <article className="cl-card cl-trust-card" key={i}>
                                <span className="cl-trust-icon"><Icon size={22} aria-hidden="true" /></span>
                                <h3>{card.title}</h3>
                                <p>{card.description}</p>
                            </article>
                        );
                    })}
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
                    {sectionHead(content.solutions.title,
                                 content.solutions.subtitle)}
                    <div className="cl-grid">
                        {(content.solutions.cards || [])
                            .filter((card) => card.enabled !== false && card.title)
                            .map((card, i) => {
                                const Icon = iconFor(card.icon);
                                return (
                                    <article className="cl-card" key={i}>
                                        <span className="cl-trust-icon"><Icon size={22} aria-hidden="true" /></span>
                                        <h3>{card.title}</h3>
                                        <p>{card.description}</p>
                                    </article>
                                );
                            })}
                    </div>
                </section>

                {/* ---------- stage selector ---------- */}
                <section className="cl-section">
                    {sectionHead(content.stage.title, content.stage.subtitle)}
                    {(() => {
                        const stages = (content.stage.stages || [])
                            .filter((item) => item.enabled !== false && item.title);
                        if (!stages.length) return null;
                        const active = stages[Math.min(stage, stages.length - 1)];
                        return (
                            <div className="cl-stage">
                                <div className="cl-stage-tabs" role="tablist">
                                    {stages.map((item, i) => {
                                        const Icon = iconFor(item.icon);
                                        return (
                                            <button
                                                key={i} type="button" role="tab"
                                                aria-selected={stage === i}
                                                className={stage === i ? "is-active" : ""}
                                                onClick={() => setStage(i)}
                                            >
                                                <Icon size={18} aria-hidden="true" /> {item.tab || item.title}
                                            </button>
                                        );
                                    })}
                                </div>
                                <article className="cl-card cl-stage-panel" key={stage}>
                                    <h3>{active.title}</h3>
                                    <p>{active.description}</p>
                                    <ul>
                                        {(active.points || []).filter(Boolean)
                                            .map((point, i) => (
                                                <li key={i}>
                                                    <BadgeCheck size={16} aria-hidden="true" />
                                                    {point}
                                                </li>
                                            ))}
                                    </ul>
                                    {content.stage.cta_label && (
                                        <a className="cl-btn"
                                           href={content.stage.cta_href || "#contact"}>
                                            {content.stage.cta_label} <Arrow size={16} aria-hidden="true" />
                                        </a>
                                    )}
                                </article>
                            </div>
                        );
                    })()}
                </section>

                {/* ---------- quality ---------- */}
                <section className="cl-section cl-quality">
                    {sectionHead(content.quality.title,
                                 content.quality.subtitle)}
                    <div className="cl-grid cl-grid--3">
                        {(content.quality.cards || [])
                            .filter((card) => card.enabled !== false && card.title)
                            .map((card, i) => {
                                const Icon = iconFor(card.icon);
                                return (
                                    <article className="cl-card" key={i}>
                                        <span className="cl-trust-icon"><Icon size={22} aria-hidden="true" /></span>
                                        <h3>{card.title}</h3>
                                        <p>{card.description}</p>
                                    </article>
                                );
                            })}
                    </div>
                </section>

                {/* ---------- customer voices ---------- */}
                <section className="cl-section">
                    {sectionHead(content.testimonials.title,
                                 content.testimonials.subtitle)}
                    <div className="cl-grid cl-grid--3">
                        {(content.testimonials.items || [])
                            .filter((item) => item.enabled !== false && item.text)
                            .map((item, i) => (
                                <figure className="cl-card cl-voice" key={i}>
                                    <Quote size={20} aria-hidden="true" />
                                    <blockquote>{item.text}</blockquote>
                                    <figcaption>
                                        {item.name
                                            ? `${item.name} — ${item.role}`
                                            : item.role}
                                    </figcaption>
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

                {/* ---------- FAQ: open answer cards ---------- */}
                <section className="cl-section cl-faq-section" id="faq" aria-labelledby="faq-title">
                    <div className="cl-faq-shell">
                        <span className="cl-faq-mark" aria-hidden="true">{rtl ? "؟" : "?"}</span>
                        <span className="cl-faq-bubble cl-faq-bubble--a" aria-hidden="true" />
                        <span className="cl-faq-bubble cl-faq-bubble--b" aria-hidden="true" />
                        <span className="cl-faq-bubble cl-faq-bubble--c" aria-hidden="true" />

                        <div className="cl-faq-head">
                            <span className="cl-faq-eyebrow">
                                <MessageCircleQuestion size={17} aria-hidden="true" />
                                {content.faq.eyebrow}
                            </span>
                            <h2 id="faq-title">{content.faq.title}</h2>
                            <p>{content.faq.subtitle}</p>
                        </div>

                        <div className="cl-faq-tools">
                            <label className="cl-faq-search">
                                <Search size={19} aria-hidden="true" />
                                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={faqQuery}
                                       onChange={(e) => setFaqQuery(e.target.value)}
                                       placeholder={content.faq.search_placeholder}
                                       aria-label={content.faq.search_placeholder} />
                                {faqQuery && (
                                    <button type="button" className="cl-faq-clear"
                                            aria-label={t("landing.faqClear")}
                                            onClick={() => setFaqQuery("")}>×</button>
                                )}
                            </label>
                            <div className="cl-faq-cats" aria-label={content.faq.title}>
                                {[
                                    ["all", content.faq.category_all],
                                    ["license", content.faq.category_license],
                                    ["support", content.faq.category_support],
                                    ["custom", content.faq.category_custom],
                                ].map(([id, label]) => {
                                    const Icon = FAQ_CATEGORY_ICONS[id];
                                    const count = id === "all"
                                        ? faqItems.length
                                        : faqItems.filter((item) => item.category === id).length;
                                    return (
                                        <button key={id} type="button"
                                                aria-pressed={faqCat === id}
                                                className={`cl-faq-cat--${id}${faqCat === id ? " is-active" : ""}`}
                                                onClick={() => setFaqCat(id)}>
                                            <Icon size={17} aria-hidden="true" />
                                            <span>{label}</span>
                                            <bdi>{formatAmount(count, lang)}</bdi>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {(() => {
                            const fq = faqQuery.trim().toLowerCase();
                            const items = faqItems
                                .map((item, index) => ({...item, index}))
                                .filter((item) =>
                                    (faqCat === "all" || item.category === faqCat) &&
                                    (!fq || `${item.question} ${item.answer}`
                                        .toLowerCase().includes(fq)));
                            return (
                                <>
                                    <p className="cl-faq-count" aria-live="polite">
                                        {fmt(t("landing.faqResults"),
                                             {count: num(items.length, lang)})}
                                    </p>
                                    {items.length ? (
                                        <div className="cl-faq">
                                            {items.map((item) => {
                                                const cat = item.category || "license";
                                                const Icon = FAQ_ITEM_ICONS[
                                                    item.index % FAQ_ITEM_ICONS.length];
                                                const categoryLabel = {
                                                    license: content.faq.category_license,
                                                    support: content.faq.category_support,
                                                    custom: content.faq.category_custom,
                                                }[cat];
                                                return (
                                                    <article
                                                        className={`cl-faq-item cl-faq-item--${cat}`}
                                                        id={`faq-${item.index + 1}`}
                                                        key={item.index}>
                                                        <div className="cl-faq-card-top">
                                                            <span className="cl-faq-icon">
                                                                <Icon size={23} aria-hidden="true" />
                                                            </span>
                                                            <span className="cl-faq-badge">
                                                                {categoryLabel}
                                                            </span>
                                                            <span className="cl-faq-num" aria-hidden="true">
                                                                {formatAmount(item.index + 1, lang)}
                                                            </span>
                                                        </div>
                                                        <h3>{item.question}</h3>
                                                        <p>{item.answer}</p>
                                                    </article>
                                                );
                                            })}
                                        </div>
                                    ) : (
                                        <div className="cl-faq-empty">
                                            <MessageCircleQuestion size={34} aria-hidden="true" />
                                            <p>{t("landing.faqNoResults")}</p>
                                            <button type="button"
                                                    onClick={() => {
                                                        setFaqQuery("");
                                                        setFaqCat("all");
                                                    }}>
                                                {content.faq.category_all}
                                            </button>
                                        </div>
                                    )}
                                </>
                            );
                        })()}

                        <div className="cl-faq-help">
                            <span className="cl-faq-help-icon">
                                <Headphones size={25} aria-hidden="true" />
                            </span>
                            <div>
                                <h3>{content.faq.help_title}</h3>
                                <p>{content.faq.help_text}</p>
                            </div>
                            <a href={header.consult_href || "#contact"}>
                                {header.consult_title}
                                <Arrow size={17} aria-hidden="true" />
                            </a>
                        </div>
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
                        <p>{content.footer.about}</p>
                    </div>
                    <nav aria-label={content.footer.links_title}>
                        <h3>{content.footer.links_title}</h3>
                        {(content.footer.quick_links || [])
                            .filter((item) => item.enabled !== false && item.label)
                            .map((item, i) => item.href?.startsWith("/")
                                && !item.href.startsWith("/#") ? (
                                <Link key={i} href={item.href} prefetch={true}>
                                    {item.label}
                                </Link>
                            ) : (
                                <a key={i} href={item.href || "#"}>{item.label}</a>
                            ))}
                    </nav>
                    <div>
                        <h3>{content.footer.services_title}</h3>
                        {(content.footer.service_links || [])
                            .filter((item) => item.enabled !== false && item.label)
                            .map((item, i) => (
                                <a key={i} href={item.href || "#solutions"}>
                                    {item.label}
                                </a>
                            ))}
                    </div>
                    <div>
                        <h3>{content.footer.contact_title}</h3>
                        <p>{content.footer.contact_text}</p>
                        <div className="cl-trust-symbols">
                            <span>{content.footer.trust_1}</span>
                            <span>{content.footer.trust_2}</span>
                        </div>
                        <small>{content.footer.trust_note}</small>
                    </div>
                </div>
                <div className="cl-wrap cl-footer-bottom">
                    <span>© <bdi>{year}</bdi> {displayName} — {content.footer.rights}</span>
                    <span>{content.footer.no_ai}</span>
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
