"use client";
// Public magazine (مجله): /magazine list + /magazine/article?slug=
// (static-export pattern — query param, like the customers detail).
// Real data only from GET /api/public/magazine/* (demo answers the
// same contract from demoData); honest empty states, no invented
// articles. Semantic HTML, one h1 per page, SEO head + JSON-LD
// injected client-side (applySeo), reading progress, TOC, share,
// like/dislike, bookmark, star rating and moderated comments.
import React, {useCallback, useEffect, useRef, useState} from "react";
import Link from "next/link";
import {
    Bookmark, CalendarDays, Clock, Eye, Heart, MessageSquare,
    Search, Share2, Star, ThumbsDown, ThumbsUp, User,
} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get, post} from "../utils/api";
import {BASE_PATH} from "../config";
import {formatDate} from "../utils/format";
import {
    applySeo, fmt, localBookmarks, num, setLocalBookmark, visitorId,
} from "../utils/magazine";
import {
    applyBranding, brandingPayloadToCache, readBrandingCache,
    resolveLogoUrl, resolveSiteName, writeBrandingCache,
} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import AnalyticsGate from "../components/AnalyticsGate";
import PublicMotion, {PublicSkeleton} from "../components/PublicMotion";
import {pushDataLayer} from "../utils/ga";
import "../styles/Magazine.css";

export function useBrandingShell() {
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
    // Ready-gate (branding-flash fix, 2026-12-23, Landing/Login
    // pattern): with no cache the brand blocks stay neutral until
    // the branding fetch settles.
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
            setBrandingReady(true);
        }).catch(() => { if (!cancelled) setBrandingReady(true); });
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
    }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);
    const rawLogo = resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark);
    return {
        displayName: resolveSiteName({siteName, siteNameFa, siteNameEn}, lang),
        // "./logo.svg" is relative to the landing root; nested
        // magazine routes must absolutize it against the base path.
        logo: rawLogo.startsWith("./") ? `${BASE_PATH}/${rawLogo.slice(2)}` : rawLogo,
        brandingReady,
    };
}

export function MagazineShell({children}) {
    const {t} = useLanguage();
    const {displayName, logo, brandingReady} = useBrandingShell();
    return (
        <div className="mag-shell">
            <PublicMotion />
            <AnalyticsGate />
            <header className="mag-header">
                <div className="mag-wrap mag-header-row">
                    <Link href="/" className="mag-brand" aria-label={brandingReady ? displayName : t("magazine.home")}>
                        {brandingReady
                            ? <img src={logo} alt="" />
                            : <span className="mag-brand-logo--pending" aria-hidden="true" />}
                        <span>{brandingReady ? displayName : ""}</span>
                    </Link>
                    <nav className="mag-nav" aria-label={t("magazine.title")}>
                        <Link href="/">{t("magazine.home")}</Link>
                        <Link href="/magazine">{t("magazine.title")}</Link>
                        <ThemeToggle />
                        <LanguageMenu />
                    </nav>
                </div>
            </header>
            {children}
        </div>
    );
}

export function ArticleMeta({article}) {
    const {t, lang} = useLanguage();
    return (
        <div className="mag-meta">
            {article.author_name && (
                <span><User size={14} aria-hidden="true" />{fmt(t("magazine.author"), {name: article.author_name})}</span>
            )}
            {article.published_at && (
                <span><CalendarDays size={14} aria-hidden="true" />
                    <time dateTime={article.published_at}>{formatDate(article.published_at, lang)}</time>
                </span>
            )}
            <span><Clock size={14} aria-hidden="true" />
                {fmt(t("magazine.readingTime"), {count: num(article.reading_time_minutes || 1, lang)})}
            </span>
            <span><Eye size={14} aria-hidden="true" />
                {fmt(t("magazine.views"), {count: num(article.view_count || 0, lang)})}
            </span>
            <span><MessageSquare size={14} aria-hidden="true" />
                {fmt(t("magazine.commentsCount"), {count: num(article.comment_count || 0, lang)})}
            </span>
            {(article.rating_count || 0) > 0 && (
                <span><Star size={14} aria-hidden="true" />
                    {num(article.rating_average, lang)} ({num(article.rating_count, lang)})
                </span>
            )}
        </div>
    );
}

export function ArticleCard({article, headingLevel = 2}) {
    const {t} = useLanguage();
    const Heading = headingLevel === 3 ? "h3" : "h2";
    const href = `/magazine/article?slug=${encodeURIComponent(article.slug)}`;
    return (
        <article className="mag-card">
            {article.cover_url && (
                <Link href={href} className="mag-card-cover" tabIndex={-1} aria-hidden="true">
                    <img src={article.cover_url} alt={article.cover_alt || ""} loading="lazy" decoding="async" />
                </Link>
            )}
            <div className="mag-card-body">
                <div className="mag-badges">
                    {article.is_featured && <span className="mag-badge mag-badge-featured">{t("magazine.featuredBadge")}</span>}
                    {article.category && (
                        <Link className="mag-badge" href={`/magazine?category=${encodeURIComponent(article.category.slug)}`}>
                            <span className="mag-chip-dot" style={{background: article.category.color || "#C1165E"}} />
                            {article.category.name}
                        </Link>
                    )}
                </div>
                <Heading><Link href={href}>{article.title}</Link></Heading>
                {article.excerpt && <p className="mag-excerpt">{article.excerpt}</p>}
                <ArticleMeta article={article} />
            </div>
        </article>
    );
}

function useLangParam() {
    const {lang, setLang} = useLanguage();
    useEffect(() => {
        try {
            const param = new URLSearchParams(window.location.search).get("lang");
            if ((param === "fa" || param === "en") && param !== lang) setLang(param);
        } catch (e) { /* no URL access during prerender */ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
}

export function MagazineList() {
    const {t, lang} = useLanguage();
    useLangParam();
    // Tab title follows the CONFIGURED display name, not the
    // translation's factory appName (branding-flash fix).
    const {displayName, brandingReady} = useBrandingShell();
    const [articles, setArticles] = useState(null);
    const [totalPages, setTotalPages] = useState(1);
    const [categories, setCategories] = useState([]);
    const [tags, setTags] = useState([]);
    const [error, setError] = useState(false);
    const [search, setSearch] = useState("");
    const [debounced, setDebounced] = useState("");
    const [category, setCategory] = useState("");
    const [tag, setTag] = useState("");
    const [sort, setSort] = useState("featured");
    const [featuredOnly, setFeaturedOnly] = useState(false);
    const [page, setPage] = useState(1);

    useEffect(() => {
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get("category")) setCategory(params.get("category"));
            if (params.get("tag")) setTag(params.get("tag"));
            if (params.get("search")) setSearch(params.get("search"));
        } catch (e) { /* prerender */ }
    }, []);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(search.trim()), 350);
        return () => clearTimeout(timer);
    }, [search]);
    useEffect(() => { setPage(1); }, [debounced, category, tag, sort, featuredOnly, lang]);

    useEffect(() => {
        get("/public/magazine/categories").then((d) => setCategories(Array.isArray(d) ? d : [])).catch(() => {});
        get("/public/magazine/tags").then((d) => setTags(Array.isArray(d) ? d : [])).catch(() => {});
    }, [lang]);

    const load = useCallback(() => {
        const params = new URLSearchParams({lang, page: String(page), page_size: "12", sort});
        if (category) params.set("category", category);
        if (tag) params.set("tag", tag);
        if (debounced) params.set("search", debounced);
        if (featuredOnly) params.set("featured", "true");
        setError(false);
        get(`/public/magazine/articles?${params.toString()}`)
            .then((data) => {
                setArticles(Array.isArray(data?.items) ? data.items : []);
                setTotalPages(data?.total_pages || 1);
            })
            .catch(() => { setError(true); setArticles([]); });
    }, [lang, page, sort, category, tag, debounced, featuredOnly]);
    useEffect(load, [load]);

    useEffect(() => applySeo({
        title: brandingReady
            ? `${t("magazine.title")} | ${displayName}`
            : t("magazine.title"),
        description: t("magazine.subtitle"),
        canonicalPath: "/magazine",
        lang,
        jsonLd: [{
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
                {"@type": "ListItem", position: 1, name: t("magazine.home"), item: "/"},
                {"@type": "ListItem", position: 2, name: t("magazine.title"), item: "/magazine"},
            ],
        }],
    }), [t, lang, displayName, brandingReady]);

    const filtering = Boolean(debounced || category || tag || featuredOnly);
    return (
        <MagazineShell>
            <main className="mag-wrap">
                <div className="mag-hero">
                    <h1>{t("magazine.title")}</h1>
                    <p>{t("magazine.subtitle")}</p>
                </div>
                <form className="mag-filters" role="search" onSubmit={(e) => e.preventDefault()}>
                    <label className="mag-search">
                        <span className="mag-honeypot">{t("common.search")}</span>
                        <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={search} placeholder={t("magazine.searchPlaceholder")}
                               aria-label={t("magazine.searchPlaceholder")}
                               onChange={(e) => setSearch(e.target.value)} />
                    </label>
                    <select value={category} aria-label={t("magazine.filterByCategory")}
                            onChange={(e) => setCategory(e.target.value)}>
                        <option value="">{t("magazine.allCategories")}</option>
                        {categories.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
                    </select>
                    <select value={tag} aria-label={t("magazine.filterByTag")}
                            onChange={(e) => setTag(e.target.value)}>
                        <option value="">{t("magazine.allTags")}</option>
                        {tags.map((item) => <option key={item.id} value={item.slug}>{item.name}</option>)}
                    </select>
                    <select value={sort} aria-label={t("magazine.sortNewest")}
                            onChange={(e) => setSort(e.target.value)}>
                        <option value="featured">{t("magazine.sortFeatured")}</option>
                        <option value="newest">{t("magazine.sortNewest")}</option>
                        <option value="popular">{t("magazine.sortPopular")}</option>
                    </select>
                    <label className="mag-check">
                        <input type="checkbox" checked={featuredOnly}
                               onChange={(e) => setFeaturedOnly(e.target.checked)} />
                        {t("magazine.featuredOnly")}
                    </label>
                    {filtering && (
                        <button type="button" className="btn-ghost" onClick={() => {
                            setSearch(""); setCategory(""); setTag(""); setFeaturedOnly(false);
                        }}>{t("magazine.clearFilters")}</button>
                    )}
                </form>
                {categories.length > 0 && (
                    <nav className="mag-chips" aria-label={t("magazine.categories")}>
                        <button type="button" className={`mag-chip${!category ? " is-active" : ""}`}
                                onClick={() => setCategory("")}>{t("magazine.allCategories")}</button>
                        {categories.map((c) => (
                            <button key={c.id} type="button"
                                    className={`mag-chip${category === c.slug ? " is-active" : ""}`}
                                    onClick={() => setCategory(category === c.slug ? "" : c.slug)}>
                                <span className="mag-chip-dot" style={{background: c.color || "#C1165E"}} />
                                {c.name} ({num(c.article_count || 0, lang)})
                            </button>
                        ))}
                    </nav>
                )}
                {articles === null && <PublicSkeleton count={6} label={t("common.loading")} />}
                {error && (
                    <div className="mag-state">
                        <p>{t("magazine.loadError")}</p>
                        <button type="button" onClick={load}>{t("common.retry")}</button>
                    </div>
                )}
                {articles !== null && !error && articles.length === 0 && (
                    <p className="mag-state">{filtering ? t("magazine.noResults") : t("magazine.empty")}</p>
                )}
                {articles !== null && articles.length > 0 && (
                    <section className="mag-grid" aria-label={t("magazine.articles")}>
                        {articles.map((article) => <ArticleCard key={article.id} article={article} />)}
                    </section>
                )}
                {totalPages > 1 && (
                    <nav className="mag-pager" aria-label={t("common.pagination")}>
                        <button type="button" className="btn-ghost" disabled={page <= 1}
                                onClick={() => setPage((p) => Math.max(1, p - 1))}>{t("common.previous")}</button>
                        <span>{fmt(t("magazine.pageOf"), {page: num(page, lang), pages: num(totalPages, lang)})}</span>
                        <button type="button" className="btn-ghost" disabled={page >= totalPages}
                                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>{t("common.next")}</button>
                    </nav>
                )}
            </main>
        </MagazineShell>
    );
}

/* ---------------- article page ---------------- */

function Stars({value, onRate, busy}) {
    const {t, lang} = useLanguage();
    const [hover, setHover] = useState(0);
    return (
        <span className="mag-stars" role="radiogroup" aria-label={t("magazine.rate")}>
            {[1, 2, 3, 4, 5].map((star) => (
                <button key={star} type="button" role="radio" aria-checked={value === star}
                        aria-label={fmt(t("magazine.rateStars"), {count: num(star, lang)})}
                        className={`mag-star${(hover || value) >= star ? " is-on" : ""}`}
                        disabled={busy}
                        onMouseEnter={() => setHover(star)}
                        onMouseLeave={() => setHover(0)}
                        onClick={() => onRate(star)}>
                    <Star size={24} fill={(hover || value) >= star ? "currentColor" : "none"} aria-hidden="true" />
                </button>
            ))}
        </span>
    );
}

function CommentItem({comment, onReply, depth = 0}) {
    const {t, lang} = useLanguage();
    const [counts, setCounts] = useState({
        like_count: comment.like_count || 0,
        dislike_count: comment.dislike_count || 0,
        my_reaction: comment.my_reaction || 0,
    });
    const [busy, setBusy] = useState(false);
    const react = async (value) => {
        const next = counts.my_reaction === value ? 0 : value;
        setBusy(true);
        try {
            const data = await post(`/public/magazine/comments/${comment.id}/react`,
                                    {visitor_id: visitorId(), value: next});
            setCounts(data);
        } catch (e) { /* keep previous counts */ } finally { setBusy(false); }
    };
    return (
        <article className="mag-comment">
            <div className="mag-comment-head">
                <strong>{comment.author_name}</strong>
                <time dateTime={comment.created_at}>{formatDate(comment.created_at, lang)}</time>
            </div>
            <p className="mag-comment-body">{comment.body}</p>
            <div className="mag-comment-actions">
                <button type="button" disabled={busy} aria-label={t("magazine.like")}
                        className={counts.my_reaction === 1 ? "is-active" : ""}
                        onClick={() => react(1)}>
                    <ThumbsUp size={14} aria-hidden="true" />{num(counts.like_count, lang)}
                </button>
                <button type="button" disabled={busy} aria-label={t("magazine.dislike")}
                        className={counts.my_reaction === -1 ? "is-active" : ""}
                        onClick={() => react(-1)}>
                    <ThumbsDown size={14} aria-hidden="true" />{num(counts.dislike_count, lang)}
                </button>
                {depth === 0 && (
                    <button type="button" onClick={() => onReply(comment)}>{t("magazine.reply")}</button>
                )}
            </div>
            {(comment.replies || []).length > 0 && (
                <div className="mag-replies">
                    {comment.replies.map((reply) => (
                        <CommentItem key={reply.id} comment={reply} onReply={onReply} depth={1} />
                    ))}
                </div>
            )}
        </article>
    );
}

function CommentSection({slug}) {
    const {t, lang} = useLanguage();
    const [comments, setComments] = useState(null);
    const [total, setTotal] = useState(0);
    const [captcha, setCaptcha] = useState(null);
    const [form, setForm] = useState({author_name: "", author_email: "", body: "", captcha_answer: "", website: ""});
    const [replyTo, setReplyTo] = useState(null);
    const [notice, setNotice] = useState("");
    const [errorText, setErrorText] = useState("");
    const [busy, setBusy] = useState(false);
    const formRef = useRef(null);

    const loadCaptcha = useCallback(() => {
        get("/public/magazine/captcha").then(setCaptcha).catch(() => setCaptcha(null));
    }, []);
    const load = useCallback(() => {
        get(`/public/magazine/articles/${encodeURIComponent(slug)}/comments?visitor_id=${encodeURIComponent(visitorId())}`)
            .then((data) => {
                setComments(Array.isArray(data?.items) ? data.items : []);
                setTotal(data?.total || 0);
            })
            .catch(() => setComments([]));
    }, [slug]);
    useEffect(() => { load(); loadCaptcha(); }, [load, loadCaptcha]);

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true); setNotice(""); setErrorText("");
        try {
            await post(`/public/magazine/articles/${encodeURIComponent(slug)}/comments`, {
                author_name: form.author_name.trim(),
                author_email: form.author_email.trim(),
                body: form.body.trim(),
                parent_id: replyTo ? replyTo.id : null,
                captcha_token: captcha?.token || "",
                captcha_answer: form.captcha_answer.trim(),
                website: form.website,
            });
            setNotice(t("magazine.commentSent"));
            setForm((f) => ({...f, body: "", captcha_answer: ""}));
            setReplyTo(null);
            loadCaptcha();
        } catch (err) {
            setErrorText(err.message || t("common.error"));
            loadCaptcha();
        } finally { setBusy(false); }
    };

    return (
        <section className="mag-comments" aria-label={t("magazine.commentsTitle")}>
            <h2>{t("magazine.commentsTitle")} ({num(total, lang)})</h2>
            {comments === null && <p className="mag-state">{t("common.loading")}</p>}
            {comments !== null && comments.length === 0 && (
                <p className="mag-state">{t("magazine.noComments")}</p>
            )}
            {(comments || []).map((comment) => (
                <CommentItem key={comment.id} comment={comment}
                             onReply={(target) => {
                                 setReplyTo(target);
                                 formRef.current?.scrollIntoView({behavior: "smooth", block: "center"});
                             }} />
            ))}
            <form className="mag-comment-form" ref={formRef} onSubmit={submit}>
                {replyTo && (
                    <div className="mag-notice">
                        {fmt(t("magazine.replyTo"), {name: replyTo.author_name})}
                        {" "}
                        <button type="button" className="btn-ghost btn-small"
                                onClick={() => setReplyTo(null)}>{t("magazine.cancelReply")}</button>
                    </div>
                )}
                {notice && <div className="mag-notice" role="status">{notice}</div>}
                {errorText && <div className="mag-notice mag-error" role="alert">{errorText}</div>}
                <div className="mag-form-row">
                    <div className="mag-field">
                        <label htmlFor="mag-comment-name">{t("magazine.commentName")}</label>
                        <input id="mag-comment-name" required maxLength={120} value={form.author_name}
                               onChange={(e) => setForm({...form, author_name: e.target.value})} />
                    </div>
                    <div className="mag-field">
                        <label htmlFor="mag-comment-email">{t("magazine.commentEmail")}</label>
                        <input id="mag-comment-email" type="email" required dir="ltr" value={form.author_email}
                               onChange={(e) => setForm({...form, author_email: e.target.value})} />
                        <small>{t("magazine.commentEmailHint")}</small>
                    </div>
                </div>
                <div className="mag-field">
                    <label htmlFor="mag-comment-body">{t("magazine.commentBody")}</label>
                    <textarea id="mag-comment-body" required rows={4} maxLength={4000} value={form.body}
                              onChange={(e) => setForm({...form, body: e.target.value})} />
                </div>
                {/* Honeypot: hidden from people, filled by bots. */}
                <input className="mag-honeypot" type="text" name="website" tabIndex={-1}
                       autoComplete="off" aria-hidden="true" value={form.website}
                       onChange={(e) => setForm({...form, website: e.target.value})} />
                <div className="mag-captcha">
                    <div className="mag-field">
                        <label htmlFor="mag-captcha">
                            {captcha
                                ? fmt(t("magazine.captchaQuestion"),
                                      {a: num(captcha.a, lang), b: num(captcha.b, lang)})
                                : t("common.loading")}
                        </label>
                        <input id="mag-captcha" required inputMode="numeric" value={form.captcha_answer}
                               onChange={(e) => setForm({...form, captcha_answer: e.target.value})} />
                    </div>
                    <button type="button" className="btn-ghost" onClick={loadCaptcha}>
                        {t("magazine.captchaRefresh")}
                    </button>
                    <button type="submit" disabled={busy || !captcha}>
                        {t("magazine.commentSubmit")}
                    </button>
                </div>
            </form>
        </section>
    );
}

export function MagazineArticlePage() {
    const {t, lang} = useLanguage();
    useLangParam();
    const [slug, setSlug] = useState(null);
    const [article, setArticle] = useState(null);
    const [related, setRelated] = useState([]);
    const [missing, setMissing] = useState(false);
    const [progress, setProgress] = useState(0);
    const [engage, setEngage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);
    const viewedRef = useRef("");

    useEffect(() => {
        try {
            setSlug(new URLSearchParams(window.location.search).get("slug") || "");
        } catch (e) { setSlug(""); }
    }, []);

    useEffect(() => {
        if (slug === null) return;
        if (!slug) { setMissing(true); return; }
        let cancelled = false;
        get(`/public/magazine/articles/${encodeURIComponent(slug)}?visitor_id=${encodeURIComponent(visitorId())}`)
            .then((data) => {
                if (cancelled) return;
                setArticle(data);
                setEngage({
                    like_count: data.like_count || 0,
                    dislike_count: data.dislike_count || 0,
                    my_reaction: data.my_reaction || 0,
                    rating_average: data.rating_average || 0,
                    rating_count: data.rating_count || 0,
                    my_rating: data.my_rating || 0,
                    bookmark_count: data.bookmark_count || 0,
                    bookmarked: Boolean(data.bookmarked)
                        || localBookmarks().includes(data.slug),
                    view_count: data.view_count || 0,
                });
            })
            .catch(() => { if (!cancelled) setMissing(true); });
        get(`/public/magazine/articles/${encodeURIComponent(slug)}/related?limit=3`)
            .then((data) => { if (!cancelled) setRelated(Array.isArray(data) ? data : []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [slug]);

    // Count one deduped view per visitor per day (backend-enforced).
    useEffect(() => {
        if (!article || viewedRef.current === article.slug) return;
        viewedRef.current = article.slug;
        // GTM may still be loading (config fetch race): retry briefly,
        // then give up — pre-consent events are never queued.
        const fireArticleEvent = () => pushDataLayer("magazine_article", {
            article_id: article.id,
            article_slug: article.slug,
            category_slug: (article.category && article.category.slug) || undefined,
        });
        let articleTimer = null;
        if (!fireArticleEvent()) {
            let tries = 0;
            articleTimer = setInterval(() => {
                tries += 1;
                if (fireArticleEvent() || tries >= 10) clearInterval(articleTimer);
            }, 500);
        }
        post(`/public/magazine/articles/${encodeURIComponent(article.slug)}/view`,
             {visitor_id: visitorId()})
            .then((data) => setEngage((prev) => prev
                ? {...prev, view_count: data.view_count} : prev))
            .catch(() => {});
        return () => { if (articleTimer) clearInterval(articleTimer); };
    }, [article]);

    useEffect(() => {
        const onScroll = () => {
            const doc = document.documentElement;
            const max = doc.scrollHeight - window.innerHeight;
            setProgress(max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0);
        };
        onScroll();
        window.addEventListener("scroll", onScroll, {passive: true});
        window.addEventListener("resize", onScroll);
        return () => {
            window.removeEventListener("scroll", onScroll);
            window.removeEventListener("resize", onScroll);
        };
    }, [article]);

    useEffect(() => {
        if (!article) return undefined;
        const canonicalPath = `/magazine/article?slug=${encodeURIComponent(article.slug)}`;
        return applySeo({
            title: article.seo_title || article.title,
            description: article.seo_description || article.excerpt || "",
            canonicalPath,
            image: article.cover_url || "",
            type: "article",
            lang: article.language || lang,
            jsonLd: [
                {
                    "@context": "https://schema.org",
                    "@type": "Article",
                    headline: article.seo_title || article.title,
                    description: article.seo_description || article.excerpt || "",
                    image: article.cover_url ? [article.cover_url] : undefined,
                    author: article.author_name
                        ? {"@type": "Person", name: article.author_name} : undefined,
                    datePublished: article.published_at || undefined,
                    dateModified: article.updated_at || undefined,
                    inLanguage: article.language || lang,
                    mainEntityOfPage: canonicalPath,
                    ...(engage && engage.rating_count > 0 ? {
                        aggregateRating: {
                            "@type": "AggregateRating",
                            ratingValue: engage.rating_average,
                            ratingCount: engage.rating_count,
                        },
                    } : {}),
                },
                {
                    "@context": "https://schema.org",
                    "@type": "BreadcrumbList",
                    itemListElement: [
                        {"@type": "ListItem", position: 1, name: t("magazine.home"), item: "/"},
                        {"@type": "ListItem", position: 2, name: t("magazine.title"), item: "/magazine"},
                        ...(article.category ? [{
                            "@type": "ListItem", position: 3,
                            name: article.category.name,
                            item: `/magazine?category=${encodeURIComponent(article.category.slug)}`,
                        }] : []),
                        {
                            "@type": "ListItem",
                            position: article.category ? 4 : 3,
                            name: article.title, item: canonicalPath,
                        },
                    ],
                },
            ],
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [article, lang]);

    if (missing) {
        return (
            <MagazineShell>
                <main className="mag-wrap">
                    <p className="mag-state">{t("magazine.notFound")}</p>
                    <p className="mag-state"><Link href="/magazine">{t("magazine.backToList")}</Link></p>
                </main>
            </MagazineShell>
        );
    }
    if (!article || !engage) {
        return (
            <MagazineShell>
                <main className="mag-wrap"><p className="mag-state">{t("common.loading")}</p></main>
            </MagazineShell>
        );
    }

    const shareUrl = typeof window !== "undefined"
        ? `${window.location.origin}/magazine/article?slug=${encodeURIComponent(article.slug)}`
        : "";
    const shareText = encodeURIComponent(article.title);
    const encodedUrl = encodeURIComponent(shareUrl);
    const react = async (value) => {
        const next = engage.my_reaction === value ? 0 : value;
        setBusy(true);
        try {
            const data = await post(
                `/public/magazine/articles/${encodeURIComponent(article.slug)}/react`,
                {visitor_id: visitorId(), value: next});
            setEngage((prev) => ({...prev, ...data}));
        } catch (e) { /* keep counts */ } finally { setBusy(false); }
    };
    const rate = async (stars) => {
        setBusy(true);
        try {
            const data = await post(
                `/public/magazine/articles/${encodeURIComponent(article.slug)}/rate`,
                {visitor_id: visitorId(), stars});
            setEngage((prev) => ({...prev, ...data}));
        } catch (e) { /* keep rating */ } finally { setBusy(false); }
    };
    const toggleBookmark = async () => {
        const next = !engage.bookmarked;
        setLocalBookmark(article.slug, next);
        setEngage((prev) => ({...prev, bookmarked: next}));
        try {
            const data = await post(
                `/public/magazine/articles/${encodeURIComponent(article.slug)}/bookmark`,
                {visitor_id: visitorId(), bookmarked: next});
            setEngage((prev) => ({...prev, bookmark_count: data.bookmark_count}));
        } catch (e) { /* local bookmark still saved */ }
    };
    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(shareUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (e) { /* clipboard unavailable */ }
    };
    const toc = article.toc || [];

    return (
        <MagazineShell>
            <div className="mag-progress" role="progressbar" aria-label={t("magazine.progress")}
                 aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}
                 style={{width: `${progress}%`}} />
            <main className="mag-wrap">
                <nav className="mag-breadcrumb" aria-label={t("magazine.breadcrumb")}>
                    <Link href="/">{t("magazine.home")}</Link>
                    <span aria-hidden="true">/</span>
                    <Link href="/magazine">{t("magazine.title")}</Link>
                    {article.category && (
                        <>
                            <span aria-hidden="true">/</span>
                            <Link href={`/magazine?category=${encodeURIComponent(article.category.slug)}`}>
                                {article.category.name}
                            </Link>
                        </>
                    )}
                </nav>
                <div className={`mag-article-layout${toc.length ? " has-toc" : ""}`}>
                    <article className="mag-article">
                        <header>
                            <div className="mag-badges">
                                {article.is_featured && (
                                    <span className="mag-badge mag-badge-featured">{t("magazine.featuredBadge")}</span>
                                )}
                                {article.category && (
                                    <Link className="mag-badge"
                                          href={`/magazine?category=${encodeURIComponent(article.category.slug)}`}>
                                        <span className="mag-chip-dot"
                                              style={{background: article.category.color || "#C1165E"}} />
                                        {article.category.name}
                                    </Link>
                                )}
                            </div>
                            <h1>{article.title}</h1>
                            <ArticleMeta article={{...article, view_count: engage.view_count,
                                                   rating_average: engage.rating_average,
                                                   rating_count: engage.rating_count}} />
                            {article.cover_url && (
                                <figure className="mag-article-cover">
                                    <img src={article.cover_url} alt={article.cover_alt || ""} />
                                </figure>
                            )}
                        </header>
                        {/* body_html is server-sanitized markdown-lite
                            (allow-listed tags only) — see
                            backend/services/magazine.py. */}
                        <div className="mag-body"
                             dangerouslySetInnerHTML={{__html: article.body_html || ""}} />
                        {(article.tags || []).length > 0 && (
                            <nav className="mag-chips" aria-label={t("magazine.tags")}>
                                {article.tags.map((tag) => (
                                    <Link key={tag.id} className="mag-chip"
                                          href={`/magazine?tag=${encodeURIComponent(tag.slug)}`}>
                                        {tag.name}
                                    </Link>
                                ))}
                            </nav>
                        )}
                        <footer>
                            <div className="mag-engage">
                                <button type="button" disabled={busy} aria-label={t("magazine.like")}
                                        className={`mag-engage-btn${engage.my_reaction === 1 ? " is-active" : ""}`}
                                        onClick={() => react(1)}>
                                    <ThumbsUp size={16} aria-hidden="true" />
                                    {t("magazine.like")} ({num(engage.like_count, lang)})
                                </button>
                                <button type="button" disabled={busy} aria-label={t("magazine.dislike")}
                                        className={`mag-engage-btn${engage.my_reaction === -1 ? " is-active" : ""}`}
                                        onClick={() => react(-1)}>
                                    <ThumbsDown size={16} aria-hidden="true" />
                                    {t("magazine.dislike")} ({num(engage.dislike_count, lang)})
                                </button>
                                <button type="button" aria-pressed={engage.bookmarked}
                                        className={`mag-engage-btn${engage.bookmarked ? " is-active" : ""}`}
                                        onClick={toggleBookmark}>
                                    <Bookmark size={16} aria-hidden="true"
                                              fill={engage.bookmarked ? "currentColor" : "none"} />
                                    {engage.bookmarked ? t("magazine.bookmarked") : t("magazine.bookmark")}
                                    {" "}({num(engage.bookmark_count, lang)})
                                </button>
                                <span className="mag-rating-line">{t("magazine.rate")}</span>
                                <Stars value={engage.my_rating} onRate={rate} busy={busy} />
                                <span className="mag-rating-line">
                                    {engage.rating_count > 0
                                        ? fmt(t("magazine.ratingSummary"), {
                                            average: num(engage.rating_average, lang),
                                            count: num(engage.rating_count, lang),
                                        })
                                        : t("magazine.noRating")}
                                </span>
                            </div>
                            <div className="mag-share" aria-label={t("magazine.share")}>
                                <span><Share2 size={16} aria-hidden="true" /> {t("magazine.share")}</span>
                                <a href={`https://t.me/share/url?url=${encodedUrl}&text=${shareText}`}
                                   target="_blank" rel="noopener noreferrer">{t("magazine.shareTelegram")}</a>
                                <a href={`https://wa.me/?text=${shareText}%20${encodedUrl}`}
                                   target="_blank" rel="noopener noreferrer">{t("magazine.shareWhatsapp")}</a>
                                <a href={`https://twitter.com/intent/tweet?url=${encodedUrl}&text=${shareText}`}
                                   target="_blank" rel="noopener noreferrer">{t("magazine.shareX")}</a>
                                <a href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`}
                                   target="_blank" rel="noopener noreferrer">{t("magazine.shareLinkedin")}</a>
                                <button type="button" className="mag-engage-btn" onClick={copyLink}>
                                    {copied ? t("magazine.linkCopied") : t("magazine.copyLink")}
                                </button>
                                <span className="mag-rating-line">
                                    <Heart size={14} aria-hidden="true" />{" "}
                                    {fmt(t("magazine.bookmarks"), {count: num(engage.bookmark_count, lang)})}
                                </span>
                            </div>
                        </footer>
                        <CommentSection slug={article.slug} />
                        {related.length > 0 && (
                            <section aria-label={t("magazine.related")}>
                                <h2>{t("magazine.related")}</h2>
                                <div className="mag-grid">
                                    {related.map((item) => (
                                        <ArticleCard key={item.id} article={item} headingLevel={3} />
                                    ))}
                                </div>
                            </section>
                        )}
                    </article>
                    {toc.length > 0 && (
                        <aside className="mag-toc">
                            <h2>{t("magazine.toc")}</h2>
                            <nav aria-label={t("magazine.toc")}>
                                {toc.map((entry) => (
                                    <a key={entry.id} href={`#${entry.id}`}
                                       className={`level-${entry.level}`}>{entry.text}</a>
                                ))}
                            </nav>
                        </aside>
                    )}
                </div>
            </main>
        </MagazineShell>
    );
}
