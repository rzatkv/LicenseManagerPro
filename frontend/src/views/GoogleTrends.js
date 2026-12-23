"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, getBlob} from "../utils/api";
import {buildTrendsExportBlob} from "../utils/trendsExport";
import {getTrendsCountries} from "../utils/trendsCountries";
import {addCompareTerm, countryFlagCode, filterCountries, MAX_COMPARE,
    normalizeExplore, normalizeSearch, removeCompareTerm, setFirstTerm,
    TREND_COLORS} from "../utils/trendsExplore";
import {useLanguage} from "../i18n";
import "../styles/Analytics.css";
import "../styles/GoogleTrends.css";
import "../styles/TrendsFlags.css";

const RANGES = ["1h", "4h", "1d", "7d", "30d", "90d", "12m", "5y", "all"];
const WINDOWS = [4, 24];
const SORTS = ["relevance", "volume", "growth", "start"];
// Google's Trending-now categories (id -> translation slug).
const CATEGORIES = [[1, "autos"], [2, "beauty"], [3, "business"],
    [4, "entertainment"], [5, "food"], [6, "games"], [7, "health"],
    [8, "hobbies"], [9, "jobs"], [10, "law"], [11, "other"],
    [13, "pets"], [14, "politics"], [15, "science"], [16, "shopping"],
    [17, "sports"], [18, "technology"], [19, "travel"], [20, "climate"]];
const CATEGORY_SLUG = Object.fromEntries(CATEGORIES);
// Google Explore top-level categories (id -> translation slug).
const EXPLORE_CATEGORIES = [[0, "all"], [3, "arts"], [47, "autos"],
    [44, "beauty"], [22, "books"], [12, "business"], [5, "computers"],
    [7, "finance"], [71, "food"], [8, "games"], [45, "health"],
    [65, "hobbies"], [11, "home"], [13, "internet"], [958, "jobs"],
    [19, "law"], [16, "news"], [274, "communities"], [14, "people"],
    [66, "pets"], [29, "realestate"], [533, "reference"],
    [174, "science"], [18, "shopping"], [20, "sports"], [67, "travel"]];
const EXPLORE_CATEGORY_SLUG = Object.fromEntries(EXPLORE_CATEGORIES);
// Explore search types (Google `property` values).
const PROPERTIES = [["", "web"], ["images", "images"], ["news", "news"],
    ["youtube", "youtube"], ["froogle", "froogle"]];
const PAGE_SIZE = 25;

/** Real flag image (bundled SVG, styles/TrendsFlags.css) for every
 * country; Worldwide uses the UN flag. No emoji (Windows lacks a
 * flag-emoji font) and no printed country code. */
function CountryFlag({code}) {
    const cc = countryFlagCode(code);
    return (<span aria-hidden="true"
        className={`gt-flag ${cc ? `gt-flag-${cc.toLowerCase()}`
            : "gt-flag-worldwide"}`} />);
}

/** Subtle animated waving-flag backdrop for the selected country,
 * only behind this page's header. Pure CSS motion; the stylesheet
 * freezes it under prefers-reduced-motion. */
function FlagWaveBackground({code}) {
    const cc = countryFlagCode(code);
    return (<span aria-hidden="true" data-testid="gt-flag-wave"
        className={`gt-flag-wave ${cc ? `gt-flag-${cc.toLowerCase()}`
            : "gt-flag-worldwide"}`} />);
}

function useCountries(lang) {
    // All 250 backend-valid geos (249 ISO + XK); the selector adds
    // the Worldwide ("") option on top. See utils/trendsCountries.
    return useMemo(() => getTrendsCountries(lang), [lang]);
}

function CountrySelector({geo, countries, onChange, t, label}) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");
    const [active, setActive] = useState(0);
    const rootRef = useRef(null);
    const inputRef = useRef(null);
    const selected = countries.find((c) => c.code === geo);
    const selectedName = geo === "" ? t("trends.worldwide")
        : selected?.name || geo;
    const filtered = useMemo(
        () => filterCountries(countries, search), [countries, search]);
    const showWorldwide = !search
        || [t("trends.worldwide"), "Worldwide", "سراسر جهان"]
            .some((v) => normalizeSearch(v).includes(normalizeSearch(search)));
    const options = useMemo(() => [
        ...(showWorldwide
            ? [{code: "", name: t("trends.worldwide")}] : []),
        ...filtered,
    ], [showWorldwide, filtered, t]);

    useEffect(() => {
        if (!open) return undefined;
        inputRef.current?.focus();
        const onDown = (e) => {
            if (!rootRef.current?.contains(e.target)) setOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [open ]);
    useEffect(() => { setActive(0); }, [search]);

    const pick = (code) => {
        setOpen(false); setSearch("");
        if (code !== geo) onChange(code);
    };
    const onKeyDown = (e) => {
        if (e.key === "Escape") { setOpen(false); return; }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, Math.min(options.length - 1,
                i + (e.key === "ArrowDown" ? 1 : -1))));
        }
        if (e.key === "Enter") {
            e.preventDefault();
            if (options[active]) pick(options[active].code);
        }
    };
    return (<span className="gt-country" ref={rootRef}>
        {label && <span className="gt-filter-label">{label}</span>}
        <button type="button" className="gt-chip gt-country-btn"
            aria-haspopup="listbox" aria-expanded={open}
            aria-label={`${t("trends.selectCountry")}: ${selectedName}`}
            onClick={() => setOpen((v) => !v)}>
            <CountryFlag code={geo} />
            <span className="gt-country-name">{selectedName}</span>
            <span aria-hidden="true">▾</span>
        </button>
        {open && (<span className="gt-country-pop">
            <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" ref={inputRef} value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={t("trends.countrySearchPlaceholder")}
                aria-label={t("trends.countrySearchPlaceholder")} />
            <span className="gt-country-list" role="listbox"
                aria-label={t("trends.selectCountry")}>
                {options.map((c, i) => (
                    <button key={c.code || "worldwide"} type="button"
                        role="option" aria-selected={c.code === geo}
                        className={`gt-country-option ${i === active ? "active" : ""} ${c.code === geo ? "selected" : ""}`}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => pick(c.code)}>
                        <CountryFlag code={c.code} />
                        <span className="gt-country-name">{c.name}</span>
                        {c.code === geo && <span aria-hidden="true">✓</span>}
                    </button>))}
                {!options.length &&
                    <span className="gt-country-empty">{t("trends.noCountry")}</span>}
            </span>
        </span>)}
    </span>);
}

function Chart({points, keywords, lang}) {
    const [hover, setHover] = useState(null);
    const ref = useRef(null);
    const W = 920, H = 300, L = 44, R = 16, T = 18, B = 34;
    const x = (i) => L + (i / Math.max(1, points.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - Math.max(0, Math.min(100, v)) / 100) * (H - T - B);
    const lineFor = (si) => points.map((p, i) =>
        `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.values[si]).toFixed(1)}`).join(" ");
    const ticks = [0, 25, 50, 75, 100];
    const labelIdx = [...new Set([0, .25, .5, .75, 1]
        .map((f) => Math.round(f * (points.length - 1))))];
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    const move = (clientX) => {
        const r = ref.current.getBoundingClientRect();
        const px = ((clientX - r.left) / r.width) * W;
        const i = Math.round(((px - L) / (W - L - R)) * (points.length - 1));
        setHover(Math.max(0, Math.min(points.length - 1, i)));
    };
    if (!points.length) return null;
    const hoverPoint = hover !== null ? points[hover] : null;
    return (<div className="gt-chart" dir="ltr">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img"
             aria-label={keywords.join(", ")}
             onMouseMove={(e) => move(e.clientX)}
             onMouseLeave={() => setHover(null)}
             onTouchStart={(e) => move(e.touches[0].clientX)}
             onTouchMove={(e) => move(e.touches[0].clientX)}>
            {ticks.map((v) => (<g key={v}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="gt-grid-line" />
                <text x={L - 8} y={y(v) + 4} textAnchor="end" className="gt-axis">{fmt(v)}</text>
            </g>))}
            {keywords.length === 1 && (
                <path d={`${lineFor(0)} L${x(points.length - 1)},${H - B} L${L},${H - B} Z`}
                      className="gt-area" />)}
            {keywords.map((kw, si) => (
                <path key={kw} d={lineFor(si)} className="gt-line"
                      style={{stroke: TREND_COLORS[si % TREND_COLORS.length]}} />))}
            {hoverPoint && (<g>
                <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="gt-cursor" />
                {keywords.map((kw, si) => (
                    <circle key={kw} cx={x(hover)} cy={y(hoverPoint.values[si])}
                        r="5" className="gt-dot"
                        style={{fill: TREND_COLORS[si % TREND_COLORS.length]}} />))}
            </g>)}
            {labelIdx.map((i) => points[i] && (
                <text key={i} x={x(i)} y={H - 10}
                    textAnchor="middle" className="gt-axis">{points[i].label}</text>))}
        </svg>
        {hoverPoint && (<div className="gt-tooltip" style={{
            left: `${Math.max(14, Math.min(86, (x(hover) / W) * 100))}%`,
            top: `${(y(Math.max(...hoverPoint.values)) / H) * 100}%`}}>
            <span className="gt-tooltip-time">{hoverPoint.full || hoverPoint.label}</span>
            {keywords.map((kw, si) => (
                <span key={kw} className="gt-tooltip-row">
                    <i style={{background: TREND_COLORS[si % TREND_COLORS.length]}} />
                    <span>{kw}</span><strong>{fmt(hoverPoint.values[si])}</strong>
                </span>))}
        </div>)}
    </div>);
}

function Bars({rows, onPick, lang, color}) {
    const max = Math.max(1, ...rows.map((r) => Math.min(100, r.value || 0)));
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    return (<ol className="gt-bars">{rows.map((r, i) => (
        <li key={i}><button type="button" onClick={() => onPick && onPick(r.query || r.name)}>
            <span className="gt-bar-fill" style={{
                width: `${(Math.min(100, r.value || 0) / max) * 100}%`,
                ...(color ? {background: color, opacity: .16} : {})}} />
            <span className="gt-bar-name">{r.query || r.name}</span>
            <span className="gt-bar-value">{r.formatted || fmt(r.value)}</span>
        </button></li>))}</ol>);
}

function RegionBars({rows, keywords, lang}) {
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    return (<ol className="gt-region-bars">{rows.map((r, i) => (
        <li key={`${r.name}-${i}`}>
            <span className="gt-region-name">{r.name}</span>
            <span className="gt-region-series">
                {keywords.map((kw, si) => (
                    <span key={kw} className="gt-region-row"
                        title={`${kw}: ${fmt(r.values[si])}`}
                        aria-label={`${r.name} — ${kw}: ${fmt(r.values[si])}`}>
                        <span className="gt-region-track">
                            <span className="gt-region-fill" style={{
                                width: `${Math.max(0, Math.min(100, r.values[si]))}%`,
                                background: TREND_COLORS[si % TREND_COLORS.length]}} />
                        </span>
                        <strong style={{color: TREND_COLORS[si % TREND_COLORS.length]}}>
                            {fmt(r.values[si])}</strong>
                    </span>))}
            </span>
        </li>))}</ol>);
}

function GroupedBars({groups, flat, keywords, onPick, lang, t}) {
    const showGroups = groups && (groups.length > 1
        || keywords.length > 1 || !flat.length);
    if (!showGroups) {
        return flat.length
            ? <Bars rows={flat} lang={lang} onPick={onPick} />
            : <p className="gt-note">{t("trends.empty")}</p>;
    }
    const colorOf = (kw, gi) => {
        const idx = keywords.findIndex((k) =>
            k.toLowerCase() === String(kw).toLowerCase());
        return TREND_COLORS[(idx >= 0 ? idx : gi) % TREND_COLORS.length];
    };
    return (<div className="gt-groups">{groups.map((g, gi) => (
        <div key={`${g.keyword}-${gi}`} className="gt-group">
            <h3><i style={{background: colorOf(g.keyword, gi)}} />{g.keyword}</h3>
            {g.items.length
                ? <Bars rows={g.items} lang={lang} onPick={onPick}
                        color={colorOf(g.keyword, gi)} />
                : <p className="gt-note">{t("trends.empty")}</p>}
        </div>))}</div>);
}

function TrendImage({picture}) {
    const [src, setSrc] = useState("");
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let objectUrl = "", alive = true;
        setSrc(""); setFailed(false);
        if (!picture) return undefined;
        // Same-origin authenticated proxy: CSP blocks the gstatic host
        // directly and <img> cannot carry the Bearer token.
        getBlob(`/analytics/trends/image?url=${encodeURIComponent(picture)}`)
            .then((blob) => {
                if (!alive || !blob) { if (alive) setFailed(true); return; }
                objectUrl = URL.createObjectURL(blob);
                setSrc(objectUrl);
            })
            .catch(() => { if (alive) setFailed(true); });
        return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [picture]);
    if (!picture || failed || !src) {
        return <span className="gt-pic gt-pic-empty" aria-hidden="true">↗</span>;
    }
    return <img className="gt-pic" src={src} alt="" loading="lazy"
                referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export default function GoogleTrends() {
    const {t, lang} = useLanguage();
    const countries = useCountries(lang);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState("");
    const [compareQuery, setCompareQuery] = useState("");
    const [compareNote, setCompareNote] = useState("");
    const [geo, setGeo] = useState("IR");
    const [keywords, setKeywords] = useState([]);
    const [range, setRange] = useState("1d");
    const [exploreCategory, setExploreCategory] = useState(0);
    const [property, setProperty] = useState("");
    const [explore, setExplore] = useState(null);
    const [exploring, setExploring] = useState(false);
    const [windowHours, setWindowHours] = useState(4);
    const [activeOnly, setActiveOnly] = useState(false);
    const [category, setCategory] = useState(0);
    const [sort, setSort] = useState("relevance");
    const [visible, setVisible] = useState(PAGE_SIZE);
    const [exportNote, setExportNote] = useState("");
    const [exporting, setExporting] = useState("");
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    const countryName = geo === "" ? t("trends.worldwide")
        : countries.find((c) => c.code === geo)?.name || geo;
    const keyword = keywords[0] || "";

    const langRef = useRef(lang);
    langRef.current = lang;
    const filtersRef = useRef({geo: "IR", windowHours: 4, activeOnly: false,
        category: 0, sort: "relevance"});
    const exploreRef = useRef({geo: "IR", keywords: [], range: "1d",
        exploreCategory: 0, property: ""});
    const userClearedRef = useRef(false);
    const trendsSeq = useRef(0);
    const exploreSeq = useRef(0);

    const load = useCallback(async (refresh = false, silent = false, next = null) => {
        const f = next || filtersRef.current;
        filtersRef.current = f;
        const seq = ++trendsSeq.current;
        if (!silent) setLoading(true);
        const params = new URLSearchParams({
            geo: f.geo, hours: String(f.windowHours),
            active_only: String(f.activeOnly),
            category: String(f.category), sort: f.sort,
            ...(refresh ? {refresh: "true"} : {})});
        try {
            const result = await get(`/analytics/trends?${params}`);
            if (seq === trendsSeq.current) setData(result);
        } catch (e) {
            if (seq === trendsSeq.current && !silent) {
                setData({items: [], geo: f.geo, error: "fetch_failed"});
            }
        }
        if (seq === trendsSeq.current && !silent) setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    const applyFilters = (patch) => {
        const next = {...filtersRef.current, ...patch};
        setGeo(next.geo); setWindowHours(next.windowHours);
        setActiveOnly(next.activeOnly);
        setCategory(next.category); setSort(next.sort);
        setVisible(PAGE_SIZE);
        load(false, false, next);
    };

    const runExplore = useCallback(async (cfg) => {
        const seq = ++exploreSeq.current;
        if (!cfg.keywords.length) {
            setExplore(null); setExploring(false);
            return;
        }
        setExploring(true);
        const params = new URLSearchParams({
            keywords: cfg.keywords.join("|"), keyword: cfg.keywords[0],
            geo: cfg.geo, range: cfg.range,
            category: String(cfg.exploreCategory),
            property: cfg.property, lang: langRef.current});
        try {
            const result = await get(`/analytics/trends/explore?${params}`);
            if (seq === exploreSeq.current) setExplore(result);
        } catch (e) {
            if (seq === exploreSeq.current) {
                setExplore({keywords: cfg.keywords, timeline: [],
                    error: "fetch_failed"});
            }
        }
        if (seq === exploreSeq.current) setExploring(false);
    }, []);
    const applyExplore = useCallback((patch) => {
        const cfg = {...exploreRef.current, ...patch};
        exploreRef.current = cfg;
        setGeo(cfg.geo); setKeywords(cfg.keywords); setRange(cfg.range);
        setExploreCategory(cfg.exploreCategory); setProperty(cfg.property);
        runExplore(cfg);
    }, [runExplore]);

    // Changing country reloads trending and Explore (same terms);
    // with no terms the new country's top trend is explored instead.
    const changeGeo = (nextGeo) => {
        setQuery(""); setCompareNote("");
        userClearedRef.current = false;
        setData(null);
        applyFilters({geo: nextGeo});
        applyExplore({geo: nextGeo});
    };
    const pick = useCallback((term) => {
        if (!term) return;
        userClearedRef.current = false;
        setCompareNote("");
        applyExplore({keywords: setFirstTerm(exploreRef.current.keywords, term)});
    }, [applyExplore]);
    const addCompare = (e) => {
        e.preventDefault();
        const result = addCompareTerm(keywords, compareQuery);
        if (!result.added) {
            setCompareNote(t(result.reason === "full"
                ? "trends.compareMax" : "trends.compareDuplicate"));
            return;
        }
        userClearedRef.current = false;
        setCompareQuery(""); setCompareNote("");
        applyExplore({keywords: result.keywords});
    };
    const removeTerm = (term) => {
        const next = removeCompareTerm(keywords, term);
        if (!next.length) userClearedRef.current = true;
        setCompareNote("");
        applyExplore({keywords: next});
    };

    // First trend of the country is explored until the user picks
    // or searches a term of their own. Worldwide has no
    // Trending-now list, so there is no first trend to seed from.
    useEffect(() => {
        if (!exploreRef.current.keywords.length && !userClearedRef.current
                && exploreRef.current.geo !== "" && data?.items?.length
                && (data.geo === undefined || data.geo === exploreRef.current.geo)) {
            applyExplore({keywords: [data.items[0].title]});
        }
    }, [data, applyExplore]);

    // Labels come back localized; refetch Explore on language switch.
    const prevLangRef = useRef(lang);
    useEffect(() => {
        if (prevLangRef.current !== lang) {
            prevLangRef.current = lang;
            if (exploreRef.current.keywords.length) {
                runExplore(exploreRef.current);
            }
        }
    }, [lang, runExplore]);

    const exportFile = async (format) => {
        setExporting(format); setExportNote("");
        const f = filtersRef.current;
        const cfg = exploreRef.current;
        const params = new URLSearchParams({
            format, geo: cfg.geo, hours: String(f.windowHours),
            active_only: String(f.activeOnly), category: String(f.category),
            sort: f.sort, keyword: cfg.keywords[0] || "",
            keywords: cfg.keywords.join("|"), range: cfg.range,
            explore_category: String(cfg.exploreCategory),
            property: cfg.property, lang});
        try {
            // Live panel: the server builds the file. Demo: getBlob
            // returns null (no server), so build the same file here
            // from the sample data already on screen.
            const blob = await getBlob(`/analytics/trends/export?${params}`)
                || buildTrendsExportBlob(format, data, explore,
                    {windowHours: f.windowHours, keyword: cfg.keywords[0] || "",
                     keywords: cfg.keywords, geo: cfg.geo, geoName: countryName,
                     range: cfg.range, exploreCategory: cfg.exploreCategory,
                     exploreCategoryLabel: t(`trendsFilter.exploreCategory.${EXPLORE_CATEGORY_SLUG[cfg.exploreCategory]}`),
                     property: cfg.property,
                     propertyLabel: t(`trends.property.${PROPERTIES.find(([v]) => v === cfg.property)?.[1] || "web"}`)},
                    lang);
            const ext = format === "docx" ? "docx" : format === "rss" ? "xml" : "xlsx";
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `google-trends-${(cfg.geo || "worldwide").toLowerCase()}-${f.windowHours}h${format === "sheets" ? "-google-sheets" : ""}.${ext}`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (e) { setExportNote(t("trendsFilter.exportError")); }
        finally { setExporting(""); }
    };
    // Realtime list: refresh every 60s while the tab is visible
    // (backend cache is 60s too, so this never hammers Google).
    useEffect(() => {
        const id = setInterval(() => {
            if (document.visibilityState === "visible") load(false, true);
        }, 60000);
        return () => clearInterval(id);
    }, [load]);

    // Google's Trending-now list is per country; geo="" has no
    // worldwide list (Google defaults it to the US). Never show
    // rows as worldwide trending, whatever the feed returned;
    // Explore above is the worldwide view.
    const trendingUnsupported = geo === ""
        || data?.error === "worldwide_trending_unsupported";
    const items = useMemo(() => trendingUnsupported ? []
        : (data?.items || []).filter((x) =>
            !query || x.title.includes(query) || (x.news || []).some((n) => n.title.includes(query))),
        [data, query, trendingUnsupported]);
    const max = Math.max(1, ...(trendingUnsupported ? []
        : data?.items || []).map((x) => x.traffic_num || 0));
    const normalized = useMemo(
        () => normalizeExplore(explore, keywords), [explore, keywords]);
    const chartKeywords = normalized.points.length
        ? normalized.keywords : keywords;

    return (<div className="gt-page">
        <header className="gt-top">
            <FlagWaveBackground code={geo} />
            <div className="gt-brand"><span className="gt-logo" aria-hidden="true">↗</span>
                <div><h1>{t("trends.title").replace("{country}", countryName)}</h1>
                <p>{t(geo === "" ? "trends.subtitleWorldwide"
                    : "trends.subtitle").replace("{country}", countryName)}</p></div></div>
            <form className="gt-search" onSubmit={(e) => {
                e.preventDefault();
                if (query.trim()) { pick(query.trim()); setQuery(""); }
            }}>
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" value={query} onChange={(e) => setQuery(e.target.value)}
                       placeholder={t("trends.searchPlaceholder")} aria-label={t("trends.search")} />
                <button type="submit" aria-label={t("trends.explore")} title={t("trends.explore")}>⌕</button>
            </form>
        </header>
        <nav className="gt-tabs" aria-label={t("trends.title").replace("{country}", countryName)}>
            <a href="#gt-trending">{t("trends.now")}</a>
            <a href="#gt-explore">{t("trends.explore")}</a>
        </nav>

        <div className="gt-filters" role="group" aria-label={t("trendsFilter.windowLabel")}>
            <CountrySelector geo={geo} countries={countries}
                onChange={changeGeo} t={t} />
            {WINDOWS.map((h) => (<button key={h} type="button"
                className={`gt-chip ${windowHours === h ? "active" : ""}`}
                aria-pressed={windowHours === h}
                onClick={() => applyFilters({windowHours: h})}>
                {t(`trendsFilter.window${h}`)}</button>))}
            <label className="gt-select"><span>{t("trendsFilter.category")}</span>
                <select value={category} aria-label={t("trendsFilter.category")}
                    onChange={(e) => applyFilters({category: Number(e.target.value)})}>
                    <option value={0}>{t("trendsFilter.categoryAll")}</option>
                    {CATEGORIES.map(([id, slug]) => (
                        <option key={id} value={id}>
                            {t(`trendsFilter.category.${slug}`)}
                            {!trendingUnsupported
                                && data?.category_counts?.[id] != null
                                ? ` (${fmt(data.category_counts[id])})` : ""}
                        </option>))}
                </select></label>
            <button type="button" role="switch" aria-checked={activeOnly}
                className={`gt-chip gt-switch ${activeOnly ? "active" : ""}`}
                onClick={() => applyFilters({activeOnly: !activeOnly})}>
                <i aria-hidden="true" />{t("trendsFilter.activeOnly")}</button>
            <label className="gt-select"><span>{t("trendsFilter.sort")}</span>
                <select value={sort} aria-label={t("trendsFilter.sort")}
                    onChange={(e) => applyFilters({sort: e.target.value})}>
                    {SORTS.map((key) => (
                        <option key={key} value={key}>
                            {t(`trendsFilter.sort${key[0].toUpperCase()}${key.slice(1)}`)}
                        </option>))}
                </select></label>
            <button type="button" className="gt-chip" disabled={loading} onClick={() => load(true)}>
                ⟳ {t("trends.refresh")}</button>
            {!trendingUnsupported && data?.fetched_at && <span className="gt-updated">{t("trends.updated")}: {new Date(data.fetched_at)
                .toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}{data.cached ? ` · ${t("trends.cached")}` : ""}</span>}
        </div>
        {!trendingUnsupported && category !== 0 && data && data.category_supported === false &&
            <p className="gt-note gt-warn">{t("trendsFilter.categoryUnsupported")}</p>}
        <div className="gt-filters gt-export">
            <span className="gt-filter-label">{t("trendsFilter.export")}</span>
            {[["xlsx", "exportExcel"], ["docx", "exportWord"], ["sheets", "exportSheets"], ["rss", "exportRss"]]
                .map(([format, key]) => (
                    <button key={format} type="button" className="gt-chip"
                        disabled={!!exporting} onClick={() => exportFile(format)}>
                        ⬇ {t(`trendsFilter.${key}`)}</button>))}
            <span className="gt-export-note">{exportNote || t("trendsFilter.exportNote")}</span>
        </div>

        <section className="gt-card gt-explore" id="gt-explore">
            <div className="gt-card-head">
                <h2>{t("trends.interest")}</h2>
                <span className="gt-legend"><CountryFlag code={geo} /> {countryName}</span>
            </div>
            <div className="gt-compare">
                <span className="gt-filter-label">{t("trends.compare")}</span>
                {keywords.map((kw, i) => (
                    <span key={kw} className="gt-term-chip"
                        style={{borderBottomColor: TREND_COLORS[i % TREND_COLORS.length]}}>
                        <i style={{background: TREND_COLORS[i % TREND_COLORS.length]}} />
                        <span>{kw}</span>
                        <button type="button" onClick={() => removeTerm(kw)}
                            aria-label={t("trends.removeTerm").replace("{term}", kw)}>×</button>
                    </span>))}
                {keywords.length < MAX_COMPARE && (
                    <form className="gt-compare-add" onSubmit={addCompare}>
                        <input value={compareQuery}
                            onChange={(e) => setCompareQuery(e.target.value)}
                            placeholder={t("trends.addComparison")}
                            aria-label={t("trends.addComparison")} />
                        <button type="submit">+ {t("trends.add")}</button>
                    </form>)}
                <span className="gt-compare-hint">
                    {compareNote || t("trends.compareHint")}</span>
            </div>
            <div className="gt-filters gt-explore-controls">
                <CountrySelector geo={geo} countries={countries}
                    onChange={changeGeo} t={t} label={t("trends.country")} />
                <label className="gt-select"><span>{t("trendsFilter.exploreRange")}</span>
                    <select value={range} aria-label={t("trendsFilter.exploreRange")}
                        onChange={(e) => applyExplore({range: e.target.value})}>
                        {RANGES.map((r) => (
                            <option key={r} value={r}>{t(`trends.range.${r}`)}</option>))}
                    </select></label>
                <label className="gt-select"><span>{t("trends.exploreCategory")}</span>
                    <select value={exploreCategory} aria-label={t("trends.exploreCategory")}
                        onChange={(e) => applyExplore({exploreCategory: Number(e.target.value)})}>
                        {EXPLORE_CATEGORIES.map(([id, slug]) => (
                            <option key={id} value={id}>
                                {t(`trendsFilter.exploreCategory.${slug}`)}
                            </option>))}
                    </select></label>
                <label className="gt-select"><span>{t("trends.searchType")}</span>
                    <select value={property} aria-label={t("trends.searchType")}
                        onChange={(e) => applyExplore({property: e.target.value})}>
                        {PROPERTIES.map(([value, slug]) => (
                            <option key={slug} value={value}>
                                {t(`trends.property.${slug}`)}
                            </option>))}
                    </select></label>
            </div>
            {chartKeywords.length > 0 && (
                <ul className="gt-legend-list">
                    {chartKeywords.map((kw, i) => (
                        <li key={kw}>
                            <i style={{background: TREND_COLORS[i % TREND_COLORS.length]}} />
                            <span>{kw}</span>
                            {normalized.points.length > 0 && (
                                <small>{t("trends.average")}: {fmt(normalized.averages[i] ?? 0)}</small>)}
                        </li>))}
                </ul>)}
            {exploring && <p className="gt-note">{t("trends.loading")}</p>}
            {!exploring && !keywords.length &&
                <p className="gt-note">{t("trends.compareHint")}</p>}
            {!exploring && explore?.error && !normalized.points.length &&
                <p className="gt-note">{t("trends.exploreError")}</p>}
            {!exploring && normalized.points.length > 0 &&
                <Chart points={normalized.points} keywords={normalized.keywords} lang={lang} />}
            <p className="gt-note">{t("trends.scaleNote")}</p>
        </section>

        <div className="gt-grid">
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.regions")}</h2></div>
                {normalized.regions.length
                    ? <RegionBars rows={normalized.regions}
                        keywords={normalized.keywords} lang={lang} />
                    : <p className="gt-note">{t("trends.empty")}</p>}
            </section>
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.related")}</h2></div>
                <GroupedBars groups={normalized.relatedGroups}
                    flat={normalized.related} keywords={keywords}
                    lang={lang} t={t} onPick={pick} />
            </section>
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.rising")}</h2></div>
                <GroupedBars groups={normalized.risingGroups}
                    flat={normalized.rising} keywords={keywords}
                    lang={lang} t={t} onPick={pick} />
            </section>
        </div>

        <section className="gt-card gt-trending" id="gt-trending">
            <div className="gt-card-head"><h2>{t("trends.now")}</h2>
                <span className="gt-results">{t("trendsFilter.results")
                    .replace("{count}", fmt(items.length))}</span>
                {!trendingUnsupported &&
                    <span className="gt-live"><i />{t("trends.live")}</span>}</div>
            {trendingUnsupported &&
                <p className="gt-note gt-warn">
                    {t("trends.worldwideTrendingUnsupported")}</p>}
            {!trendingUnsupported && (<div className="gt-table-head"><span>{t("trends.colTrend")}</span>
                <span>{t("trends.colVolume")}</span><span>{t("trends.colStarted")}</span>
                <span>{t("trends.colBreakdown")}</span><span>{t("trends.colChart")}</span></div>)}
            {!trendingUnsupported && loading &&
                <p className="gt-note">{t("trends.loading")}</p>}
            {!trendingUnsupported && !loading && data?.error && !items.length &&
                <p className="gt-note">{t("trends.error")}</p>}
            {!trendingUnsupported && !loading && !items.length && !data?.error &&
                <p className="gt-note">{t("trendsFilter.emptyFiltered")}</p>}
            <ol className="gt-list">
                {items.slice(0, visible).map((x) => (<li key={`${x.rank}-${x.title}`}
                    className={keyword === x.title ? "selected" : ""}>
                    <button type="button" className="gt-row" onClick={() => pick(x.title)}>
                        <span className="gt-main"><strong>{x.title}</strong>
                            {(x.started_ago_minutes != null || x.active != null ||
                              x.growth_percent != null) && (
                                <small className="gt-meta">
                                    {x.active != null && (
                                        <span className={x.active ? "gt-active" : "gt-lasting"}>
                                            {t(x.active ? "trends.active" : "trends.lasting")}</span>)}
                                    {x.started_ago_minutes != null && <span>{
                                        x.started_ago_minutes < 60
                                            ? t("trends.startedMinutesAgo").replace("{count}", fmt(x.started_ago_minutes))
                                            : t("trends.startedHoursAgo").replace("{count}",
                                                fmt(Math.max(1, Math.round(x.started_ago_minutes / 60))))}</span>}
                                    {x.growth_percent != null && <span>{
                                        t("trends.growth").replace("{count}", fmt(x.growth_percent))}</span>}
                                    {(x.category_ids || []).map((id) => CATEGORY_SLUG[id] && (
                                        <span key={id} className="gt-cat">
                                            {t(`trendsFilter.category.${CATEGORY_SLUG[id]}`)}</span>))}
                                </small>)}
                            {(x.news || []).slice(0, 1).map((n, i) => (
                                <small key={i}>{n.title}{n.source ? ` — ${n.source}` : ""}</small>))}
                        </span>
                        <span className="gt-volume"><strong>{x.traffic}</strong>
                            {x.growth_percent != null && <small>↑ {fmt(x.growth_percent)}٪</small>}</span>
                        <span className="gt-started">
                            {x.started_ago_minutes != null && <strong>{
                                x.started_ago_minutes < 60
                                    ? t("trends.startedMinutesAgo").replace("{count}", fmt(x.started_ago_minutes))
                                    : t("trends.startedHoursAgo").replace("{count}",
                                        fmt(Math.max(1, Math.round(x.started_ago_minutes / 60))))}</strong>}
                            {x.active != null && <small className={x.active ? "gt-active" : "gt-lasting"}>
                                {t(x.active ? "trends.active" : "trends.lasting")}</small>}
                        </span>
                        <span className="gt-breakdown">
                            <TrendImage picture={x.picture} />
                            {(x.news || []).slice(0, 2).map((n, i) => (
                                <span key={i} className="gt-break-chip">{n.title}</span>))}
                            {(x.news || []).length > 2 && (
                                <span className="gt-break-more">+{fmt(x.news.length - 2)}</span>)}
                        </span>
                        <span className="gt-spark" aria-hidden="true">
                            <svg viewBox="0 0 120 36" preserveAspectRatio="none">
                                <path d={`M0,${34 - (x.traffic_num / max) * 8} L30,${30 - (x.traffic_num / max) * 14} L60,${32 - (x.traffic_num / max) * 20} L90,${24 - (x.traffic_num / max) * 16} L120,${30 - (x.traffic_num / max) * 26}`} />
                            </svg></span>
                    </button>
                    {(x.news || []).length > 1 && (<div className="gt-news">
                        {x.news.slice(1, 3).map((n, i) => (
                            <a key={i} href={n.url} target="_blank" rel="noreferrer">
                                {n.title}{n.source ? ` — ${n.source}` : ""}</a>))}
                    </div>)}
                </li>))}
            </ol>
            {items.length > visible && (
                <button type="button" className="gt-chip gt-more"
                    onClick={() => setVisible((v) => v + PAGE_SIZE)}>
                    {t("trendsFilter.showMore")} ({fmt(items.length - visible)})</button>)}
            {!trendingUnsupported && (<p className="gt-note">{t("trendsFilter.note")
                .replace("{country}", countryName)
                .replace("{hours}", fmt(data?.window_hours || windowHours))}</p>)}
        </section>
    </div>);
}
