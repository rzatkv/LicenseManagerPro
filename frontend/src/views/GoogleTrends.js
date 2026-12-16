"use client";
import React, {useCallback, useEffect, useMemo, useState} from "react";
import {get} from "../utils/api";
import {useLanguage} from "../i18n";
import "../styles/Analytics.css";

export default function GoogleTrends() {
    const {t, lang} = useLanguage();
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState("");
    const load = useCallback(async (refresh = false) => {
        setLoading(true);
        try { setData(await get(`/analytics/trends${refresh ? "?refresh=true" : ""}`)); }
        catch (e) { setData({items: [], error: "fetch_failed"}); }
        setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    const items = useMemo(() => (data?.items || []).filter((x) =>
        !query || x.title.includes(query) || x.news.some((n) => n.title.includes(query))), [data, query]);
    const max = Math.max(1, ...(data?.items || []).map((x) => x.traffic_num || 0));
    const fmt = (n) => new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(n);
    return (<div className="analytics-container">
        <div className="analytics-head"><div>
            <h1>{t("trends.title")}</h1><p>{t("trends.subtitle")}</p></div>
            <button type="button" className="analytics-btn primary" disabled={loading}
                onClick={() => load(true)}>{t("trends.refresh")}</button></div>
        <section className="glass-card analytics-card">
            <label className="analytics-field"><span>{t("trends.search")}</span>
                <input value={query} onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("trends.searchPlaceholder")} /></label>
            {data?.fetched_at && <p className="analytics-note">{t("trends.updated")}: {new Date(data.fetched_at).toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}{data.cached ? ` · ${t("trends.cached")}` : ""}</p>}
            {loading && <p className="analytics-note">{t("trends.loading")}</p>}
            {!loading && data?.error && !items.length && <p className="analytics-note">{t("trends.error")}</p>}
            {!loading && !items.length && !data?.error && <p className="analytics-note">{t("trends.empty")}</p>}
            <ol className="trends-list">
                {items.map((x) => (<li key={`${x.rank}-${x.title}`} className="trends-item">
                    <span className="trends-rank">{fmt(x.rank)}</span>
                    {x.picture && <img className="trends-pic" src={x.picture} alt="" loading="lazy" />}
                    <div className="trends-main">
                        <div className="trends-title-row"><strong>{x.title}</strong>
                            <span className="trends-traffic">{x.traffic}</span></div>
                        <div className="trends-bar"><span style={{width: `${Math.max(4, (x.traffic_num / max) * 100)}%`}} /></div>
                        {x.news.slice(0, 3).map((n, i) => (
                            <a key={i} className="trends-news" href={n.url} target="_blank" rel="noreferrer">
                                {n.title}{n.source ? ` — ${n.source}` : ""}</a>))}
                    </div></li>))}
            </ol>
            <p className="analytics-note">{t("trends.note")}</p>
        </section></div>);
}
