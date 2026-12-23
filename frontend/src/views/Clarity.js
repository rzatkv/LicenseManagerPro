"use client";
import React, {useCallback, useEffect, useState} from "react";
import {get, put} from "../utils/api";
import {extractClarityProjectId, isValidClarityId} from "../utils/ga";
import {formatDateTime, formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import "../styles/Analytics.css";

// Microsoft Clarity (مرکز سئو). Two separate things:
// 1) Tracking: the clarity.ms tag injected on public pages by
//    AnalyticsGate — heatmaps/recordings collect on this site.
// 2) Dashboard: Microsoft blocks embedding it here, so it opens in
//    a new tab. Native cards below come from the official Data
//    Export API (aggregate metrics, last 1-3 days, 10 req/day);
//    recordings/heatmaps are not in that API.
// The status banner mirrors the SAVED id, not the typed text.
const METRIC_KEYS = {
    traffic: "clarity.metric.traffic",
    popularpages: "clarity.metric.popularpages",
    referrerurl: "clarity.metric.referrerurl",
    device: "clarity.metric.device",
    browser: "clarity.metric.browser",
    os: "clarity.metric.os",
    countryregion: "clarity.metric.countryregion",
    pagetitle: "clarity.metric.pagetitle",
    scrolldepth: "clarity.metric.scrolldepth",
    engagementtime: "clarity.metric.engagementtime",
    deadclickcount: "clarity.metric.deadclickcount",
    rageclickcount: "clarity.metric.rageclickcount",
    quickbackclick: "clarity.metric.quickbackclick",
    scripterrorcount: "clarity.metric.scripterrorcount",
    errorclickcount: "clarity.metric.errorclickcount",
    excessivescroll: "clarity.metric.excessivescroll",
};
const metricKey = (name) =>
    METRIC_KEYS[String(name || "").toLowerCase().replace(/[^a-z]/g, "")];
const rowLabel = (row) => {
    for (const key of ["url", "Url", "URL", "name", "browser", "device",
                       "os", "countryRegion", "referrerUrl", "pageTitle"]) {
        if (typeof row[key] === "string" && row[key]) return row[key];
    }
    const first = Object.values(row).find((v) => typeof v === "string");
    return first || "—";
};
const rowValue = (row) => {
    for (const key of ["visitsCount", "sessionsCount", "totalSessionCount",
                       "count", "value", "percentage", "averageScrollDepth",
                       "averageEngagementTime"]) {
        const n = Number(row[key]);
        if (row[key] !== undefined && Number.isFinite(n)) return n;
    }
    const first = Object.values(row).map(Number).find(Number.isFinite);
    return first === undefined ? 0 : first;
};
const sumField = (rows, field) =>
    rows.reduce((acc, r) => acc + (Number(r[field]) || 0), 0);

export default function Clarity() {
    const {t, lang} = useLanguage(); const {toast} = useToast();
    const [id, setId] = useState("");
    const [savedId, setSavedId] = useState(null); // null = loading
    const [token, setToken] = useState("");
    const [tokenConfigured, setTokenConfigured] = useState(false);
    const [saving, setSaving] = useState(false);
    const [insights, setInsights] = useState(null);
    const [insightsLoading, setInsightsLoading] = useState(false);

    const loadInsights = useCallback(async (refresh = false) => {
        setInsightsLoading(true);
        try {
            setInsights(await get(
                `/analytics/clarity/insights?days=3${refresh ? "&refresh=true" : ""}`));
        } catch (e) {
            setInsights({configured: true, code: "upstream", metrics: []});
        } finally { setInsightsLoading(false); }
    }, []);

    useEffect(() => {
        get("/analytics/clarity/settings")
            .then((c) => {
                const saved = c.clarity_project_id || "";
                setSavedId(saved); setId(saved);
                setTokenConfigured(!!c.clarity_token_configured);
            })
            .catch(() => setSavedId(""));
        loadInsights(false);
    }, [loadInsights]);

    const save = async () => {
        // Accept the bare ID or the full snippet Clarity hands out.
        const extracted = extractClarityProjectId(id);
        if (extracted === null) { toast.error(t("clarity.invalid")); return; }
        if (token.trim() && token.trim().length < 20) {
            toast.error(t("clarity.invalidToken")); return;
        }
        setSaving(true);
        try {
            const result = await put("/analytics/clarity/settings", {
                clarity_project_id: extracted,
                ...(token.trim() ? {clarity_api_token: token.trim()} : {}),
            });
            const saved = (result && result.clarity_project_id) || extracted;
            setSavedId(saved); setId(saved); setToken("");
            setTokenConfigured(!!(result && result.clarity_token_configured));
            toast.success(t("analytics.saved"));
            loadInsights(false);
        } catch (e) { toast.error(t("clarity.invalid")); }
        finally { setSaving(false); }
    };
    const removeToken = async () => {
        setSaving(true);
        try {
            const result = await put("/analytics/clarity/settings", {
                clarity_project_id: savedId || "",
                clarity_api_token: "__CLEAR__",
            });
            setTokenConfigured(!!(result && result.clarity_token_configured));
            toast.success(t("analytics.saved"));
            loadInsights(false);
        } catch (e) { toast.error(t("clarity.invalid")); }
        finally { setSaving(false); }
    };

    const configured = isValidClarityId(savedId);
    const dirty = savedId !== null
        && extractClarityProjectId(id) !== savedId;
    const metrics = (insights && insights.metrics) || [];
    const traffic = metrics.find(
        (m) => metricKey(m.metricName) === "clarity.metric.traffic");
    const trafficRows = traffic ? traffic.information : [];
    const statCards = trafficRows.length ? [
        {label: t("clarity.metric.sessions"),
         value: sumField(trafficRows, "totalSessionCount")},
        {label: t("clarity.metric.botSessions"),
         value: sumField(trafficRows, "totalBotSessionCount")},
        {label: t("clarity.metric.users"),
         value: sumField(trafficRows, "distantUserCount")
             + sumField(trafficRows, "distinctUserCount")},
        {label: t("clarity.metric.pagesPerSession"),
         value: trafficRows.reduce(
             (acc, r) => acc + (Number(r.PagesPerSessionPercentage) || 0), 0)
             / trafficRows.length, digits: 2},
    ] : [];
    const breakdowns = metrics.filter(
        (m) => m !== traffic && m.information.length > 1);
    const singles = metrics.filter(
        (m) => m !== traffic && m.information.length === 1);
    const insightsError = insights && insights.code
        && insights.code !== "ok" ? insights.code : null;

    return (<div className="analytics-container"><div className="analytics-head"><div>
        <h1>{t("clarity.title")}</h1><p>{t("clarity.subtitle")}</p></div></div>
        <section className="glass-card analytics-card analytics-settings">
            <div className={`clarity-status ${configured ? "on" : "off"}`}
                role="status">
                <span className={`analytics-badge ${configured ? "ok" : "unknown"}`}>
                    {savedId === null ? t("clarity.loading")
                        : configured ? t("clarity.statusOn")
                        : t("clarity.statusOff")}
                </span>
                {savedId !== null && <p>
                    {configured ? t("clarity.statusOnHint")
                        : t("clarity.statusOffHint")}
                    {configured && <> <span dir="ltr">{savedId}</span></>}
                </p>}
                {dirty && <p className="clarity-unsaved">{t("clarity.unsaved")}</p>}
            </div>
            <section className="analytics-wizard"><h3>{t("clarity.setupTitle")}</h3><ol>
                {[t("clarity.step1"), t("clarity.step2"), t("clarity.step3"), t("clarity.step4")].map((s, i) =>
                    <li key={i} className={configured ? "done" : ""}>
                        <span className="analytics-wizard-num">{i + 1}</span><span>{s}</span></li>)}
            </ol></section>
            <label className="analytics-field"><span>{t("clarity.projectId")}</span>
                <textarea dir="ltr" rows={3} value={id}
                    onChange={(e) => setId(e.target.value)}
                    placeholder="abcd1234ef" />
                <small>{t("clarity.projectIdHint")}</small></label>
            <label className="analytics-field"><span>{t("clarity.token")}</span>
                <input dir="ltr" type="password" autoComplete="new-password" name="lmp-secret-value" data-lpignore="true" data-1p-ignore="true" readOnly onFocus={(e) => e.currentTarget.removeAttribute("readonly")}
                    value={token} onChange={(e) => setToken(e.target.value)}
                    placeholder={tokenConfigured
                        ? t("clarity.tokenConfigured")
                        : t("clarity.tokenNotConfigured")} />
                <small>{t("clarity.tokenHint")}</small></label>
            <div className="analytics-actions">
                <button type="button" className="analytics-btn primary"
                    disabled={saving || savedId === null} onClick={save}>
                    {t("common.save")}</button>
                {tokenConfigured && <button type="button"
                    className="analytics-btn danger" disabled={saving}
                    onClick={removeToken}>{t("clarity.removeToken")}</button>}
                {configured && <a className="analytics-btn" target="_blank" rel="noreferrer"
                    href={`https://clarity.microsoft.com/projects/view/${encodeURIComponent(savedId)}/dashboard`}>
                    {t("clarity.dashboard")}</a>}
            </div>
            <p className="analytics-note">{t("clarity.worksNote")}</p>
            <p className="analytics-note">{t("clarity.embedNote")}</p>
        </section>
        <section className="glass-card analytics-card analytics-settings">
            <div className="analytics-head"><div>
                <h2>{t("clarity.insightsTitle")}</h2>
                <p>{t("clarity.insightsLimits")}</p></div>
                <button type="button" className="analytics-btn"
                    disabled={insightsLoading}
                    onClick={() => loadInsights(true)}>
                    {t("clarity.insightsRefresh")}</button>
            </div>
            {insightsLoading && !insights
                && <p className="analytics-empty">{t("clarity.insightsLoading")}</p>}
            {insightsError && <p className="analytics-empty" role="status">
                {t(`clarity.insightsError.${insightsError}`)}</p>}
            {!!statCards.length && <div className="analytics-stats">
                {statCards.map((card) => (
                    <div className="glass-card analytics-stat" key={card.label}>
                        <span className="analytics-stat-label">{card.label}</span>
                        <span className="analytics-stat-value">
                            {Number(card.value).toLocaleString(
                                lang === "fa" ? "fa-IR" : "en-US",
                                {maximumFractionDigits: card.digits || 0})}
                        </span>
                    </div>))}
            </div>}
            {!!singles.length && <div className="analytics-stats">
                {singles.map((m) => (
                    <div className="glass-card analytics-stat" key={m.metricName}>
                        <span className="analytics-stat-label">
                            {metricKey(m.metricName)
                                ? t(metricKey(m.metricName)) : m.metricName}
                        </span>
                        <span className="analytics-stat-value">
                            {formatNumber(rowValue(m.information[0]), lang)}
                        </span>
                    </div>))}
            </div>}
            {!!breakdowns.length && <div className="analytics-grid">
                {breakdowns.map((m) => {
                    const rows = [...m.information]
                        .sort((a, b) => rowValue(b) - rowValue(a)).slice(0, 8);
                    const max = Math.max(...rows.map(rowValue), 1);
                    return (<div className="analytics-wizard" key={m.metricName}>
                        <h3>{metricKey(m.metricName)
                            ? t(metricKey(m.metricName)) : m.metricName}</h3>
                        <ul className="trends-list">
                            {rows.map((row, i) => (
                                <li className="trends-item" key={i}>
                                    <div className="trends-main">
                                        <div className="trends-title-row">
                                            <span dir="auto">{rowLabel(row)}</span>
                                            <strong>{formatNumber(rowValue(row), lang)}</strong>
                                        </div>
                                        <div className="trends-bar"><span style={{
                                            width: `${Math.max(2, rowValue(row) / max * 100)}%`,
                                        }} /></div>
                                    </div>
                                </li>))}
                        </ul>
                    </div>);
                })}
            </div>}
            {insights && insights.code === "ok" && !metrics.length
                && <p className="analytics-empty">{t("clarity.insightsEmpty")}</p>}
            {insights && insights.fetched_at && <p className="analytics-note">
                {t("clarity.insightsFetchedAt")}{" "}
                {formatDateTime(insights.fetched_at, lang)}
                {insights.cached ? ` — ${t("clarity.insightsCached")}` : ""}
            </p>}
        </section></div>);
}
