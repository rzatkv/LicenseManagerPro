"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, getBlob} from "../utils/api";
import {buildTrendsExportBlob} from "../utils/trendsExport";
import {useLanguage} from "../i18n";
import "../styles/Analytics.css";
import "../styles/GoogleTrends.css";

const RANGES = ["1d", "7d", "30d", "90d", "12m", "5y"];
const WINDOWS = [4, 24];
const SORTS = ["relevance", "volume", "growth", "start"];
// Google's Trending-now categories (id -> translation slug).
const CATEGORIES = [[1, "autos"], [2, "beauty"], [3, "business"],
    [4, "entertainment"], [5, "food"], [6, "games"], [7, "health"],
    [8, "hobbies"], [9, "jobs"], [10, "law"], [11, "other"],
    [13, "pets"], [14, "politics"], [15, "science"], [16, "shopping"],
    [17, "sports"], [18, "technology"], [19, "travel"], [20, "climate"]];
const CATEGORY_SLUG = Object.fromEntries(CATEGORIES);
const PAGE_SIZE = 25;

function Chart({points, lang}) {
    const [hover, setHover] = useState(null);
    const ref = useRef(null);
    const W = 920, H = 300, L = 44, R = 16, T = 18, B = 34;
    const x = (i) => L + (i / Math.max(1, points.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - v / 100) * (H - T - B);
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    const area = `${line} L${x(points.length - 1)},${H - B} L${L},${H - B} Z`;
    const ticks = [0, 25, 50, 75, 100];
    const labels = [0, .25, .5, .75, 1].map((f) => points[Math.round(f * (points.length - 1))]);
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    const move = (e) => {
        const r = ref.current.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * W;
        const i = Math.round(((px - L) / (W - L - R)) * (points.length - 1));
        setHover(Math.max(0, Math.min(points.length - 1, i)));
    };
    if (!points.length) return null;
    return (<div className="gt-chart" dir="ltr">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" onMouseMove={move}
             onMouseLeave={() => setHover(null)} onTouchMove={(e) => move(e.touches[0])}>
            {ticks.map((v) => (<g key={v}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="gt-grid" />
                <text x={L - 8} y={y(v) + 4} textAnchor="end" className="gt-axis">{fmt(v)}</text>
            </g>))}
            <path d={area} className="gt-area" />
            <path d={line} className="gt-line" />
            {hover !== null && (<g>
                <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="gt-cursor" />
                <circle cx={x(hover)} cy={y(points[hover].value)} r="5" className="gt-dot" />
            </g>)}
            {labels.map((p, i) => p && (<text key={i} x={x(points.indexOf(p))} y={H - 10}
                textAnchor="middle" className="gt-axis">{p.label}</text>))}
        </svg>
        {hover !== null && (<div className="gt-tooltip" style={{
            left: `${(x(hover) / W) * 100}%`, top: `${(y(points[hover].value) / H) * 100}%`}}>
            <span>{points[hover].full || points[hover].label}</span>
            <strong>{fmt(points[hover].value)}</strong></div>)}
    </div>);
}

function Bars({rows, onPick, lang}) {
    const max = Math.max(1, ...rows.map((r) => Math.min(100, r.value || 0)));
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    return (<ol className="gt-bars">{rows.map((r, i) => (
        <li key={i}><button type="button" onClick={() => onPick && onPick(r.query || r.name)}>
            <span className="gt-bar-fill" style={{width: `${(Math.min(100, r.value || 0) / max) * 100}%`}} />
            <span className="gt-bar-name">{r.query || r.name}</span>
            <span className="gt-bar-value">{r.formatted || fmt(r.value)}</span>
        </button></li>))}</ol>);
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
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState("");
    const [keyword, setKeyword] = useState("");
    const [range, setRange] = useState("1d");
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

    const filtersRef = useRef({windowHours: 4, activeOnly: false, category: 0, sort: "relevance"});
    const load = useCallback(async (refresh = false, silent = false, next = null) => {
        const f = next || filtersRef.current;
        filtersRef.current = f;
        if (!silent) setLoading(true);
        const params = new URLSearchParams({
            hours: String(f.windowHours), active_only: String(f.activeOnly),
            category: String(f.category), sort: f.sort,
            ...(refresh ? {refresh: "true"} : {})});
        try { setData(await get(`/analytics/trends?${params}`)); }
        catch (e) { if (!silent) setData({items: [], error: "fetch_failed"}); }
        if (!silent) setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    const applyFilters = (patch) => {
        const next = {...filtersRef.current, ...patch};
        setWindowHours(next.windowHours); setActiveOnly(next.activeOnly);
        setCategory(next.category); setSort(next.sort);
        setVisible(PAGE_SIZE);
        load(false, false, next);
    };
    const exportFile = async (format) => {
        setExporting(format); setExportNote("");
        const f = filtersRef.current;
        const params = new URLSearchParams({
            format, hours: String(f.windowHours),
            active_only: String(f.activeOnly), category: String(f.category),
            sort: f.sort, keyword: keyword || "", range, lang});
        try {
            // Live panel: the server builds the file. Demo: getBlob
            // returns null (no server), so build the same file here
            // from the sample data already on screen.
            const blob = await getBlob(`/analytics/trends/export?${params}`)
                || buildTrendsExportBlob(format, data, explore,
                    {windowHours: f.windowHours, keyword, range}, lang);
            const ext = format === "docx" ? "docx" : format === "rss" ? "xml" : "xlsx";
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `google-trends-iran-${f.windowHours}h${format === "sheets" ? "-google-sheets" : ""}.${ext}`;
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

    const pick = useCallback(async (kw, rg = range) => {
        if (!kw) return;
        setKeyword(kw); setExploring(true);
        try {
            setExplore(await get(`/analytics/trends/explore?keyword=${encodeURIComponent(kw)}&range=${rg}&lang=${lang}`));
        } catch (e) { setExplore({keyword: kw, timeline: [], error: "fetch_failed"}); }
        setExploring(false);
    }, [range, lang]);

    useEffect(() => {
        if (!keyword && data?.items?.length) pick(data.items[0].title);
    }, [data]); // eslint-disable-line

    const items = useMemo(() => (data?.items || []).filter((x) =>
        !query || x.title.includes(query) || (x.news || []).some((n) => n.title.includes(query))), [data, query]);
    const max = Math.max(1, ...(data?.items || []).map((x) => x.traffic_num || 0));

    return (<div className="gt-page">
        <header className="gt-top">
            <div className="gt-brand"><span className="gt-logo" aria-hidden="true">↗</span>
                <div><h1>{t("trends.title")}</h1><p>{t("trends.subtitle")}</p></div></div>
            <form className="gt-search" onSubmit={(e) => { e.preventDefault(); if (query.trim()) pick(query.trim()); }}>
                <span aria-hidden="true">⌕</span>
                <input value={query} onChange={(e) => setQuery(e.target.value)}
                       placeholder={t("trends.searchPlaceholder")} aria-label={t("trends.search")} />
                <button type="submit">{t("trends.explore")}</button>
            </form>
        </header>

        <div className="gt-filters" role="group" aria-label={t("trendsFilter.windowLabel")}>
            <span className="gt-chip active">🇮🇷 {t("trends.iran")}</span>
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
                            {data?.category_counts?.[id] != null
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
            {data?.fetched_at && <span className="gt-updated">{t("trends.updated")}: {new Date(data.fetched_at)
                .toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}{data.cached ? ` · ${t("trends.cached")}` : ""}</span>}
        </div>
        {category !== 0 && data && data.category_supported === false &&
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
        <div className="gt-filters">
            <span className="gt-filter-label">{t("trendsFilter.exploreRange")}</span>
            {RANGES.map((r) => (<button key={r} type="button"
                className={`gt-chip ${range === r ? "active" : ""}`}
                onClick={() => { setRange(r); if (keyword) pick(keyword, r); }}>
                {t(`trends.range.${r}`)}</button>))}
        </div>

        <section className="gt-card gt-explore">
            <div className="gt-card-head">
                <h2>{t("trends.interest")}{keyword ? ` — ${keyword}` : ""}</h2>
                <span className="gt-legend"><i />{keyword || "—"}</span>
            </div>
            {exploring && <p className="gt-note">{t("trends.loading")}</p>}
            {!exploring && explore?.error && !explore?.timeline?.length &&
                <p className="gt-note">{t("trends.exploreError")}</p>}
            {!exploring && explore?.timeline?.length > 0 &&
                <Chart points={explore.timeline} lang={lang} />}
            <p className="gt-note">{t("trends.scaleNote")}</p>
        </section>

        <div className="gt-grid">
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.regions")}</h2></div>
                {explore?.regions?.length ? <Bars rows={explore.regions} lang={lang} />
                    : <p className="gt-note">{t("trends.empty")}</p>}
            </section>
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.related")}</h2></div>
                {explore?.related?.length ? <Bars rows={explore.related} lang={lang} onPick={(q) => pick(q)} />
                    : <p className="gt-note">{t("trends.empty")}</p>}
            </section>
            <section className="gt-card">
                <div className="gt-card-head"><h2>{t("trends.rising")}</h2></div>
                {explore?.rising?.length ? <Bars rows={explore.rising} lang={lang} onPick={(q) => pick(q)} />
                    : <p className="gt-note">{t("trends.empty")}</p>}
            </section>
        </div>

        <section className="gt-card">
            <div className="gt-card-head"><h2>{t("trends.now")}</h2>
                <span className="gt-results">{t("trendsFilter.results")
                    .replace("{count}", fmt(items.length))}</span>
                <span className="gt-live"><i />{t("trends.live")}</span></div>
            <div className="gt-table-head"><span>{t("trends.colTrend")}</span>
                <span>{t("trends.colVolume")}</span><span>{t("trends.colChart")}</span></div>
            {loading && <p className="gt-note">{t("trends.loading")}</p>}
            {!loading && data?.error && !items.length && <p className="gt-note">{t("trends.error")}</p>}
            {!loading && !items.length && !data?.error &&
                <p className="gt-note">{t("trendsFilter.emptyFiltered")}</p>}
            <ol className="gt-list">
                {items.slice(0, visible).map((x) => (<li key={`${x.rank}-${x.title}`}
                    className={keyword === x.title ? "selected" : ""}>
                    <button type="button" className="gt-row" onClick={() => pick(x.title)}>
                        <span className="gt-rank">{fmt(x.rank)}</span>
                        <TrendImage picture={x.picture} />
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
                        <span className="gt-volume">{x.traffic}</span>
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
            <p className="gt-note">{t("trendsFilter.note")
                .replace("{hours}", fmt(data?.window_hours || windowHours))}</p>
        </section>
    </div>);
}
