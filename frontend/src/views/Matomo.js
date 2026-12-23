"use client";
import React, {useEffect, useState} from "react";
import {get, put} from "../utils/api";
import {useLanguage} from "../i18n";
import {formatNumber} from "../utils/format";
import {useToast} from "../components/Toast";
import "../styles/Analytics.css";
export default function Matomo() {
    const {t, lang} = useLanguage(); const {toast} = useToast();
    const [form, setForm] = useState({matomo_url: "", matomo_site_id: "", matomo_token: ""});
    const [report, setReport] = useState(null);
    useEffect(() => { get("/analytics/matomo/settings").then((c) => setForm((f) => ({...f,
        matomo_url: c.matomo_url || "", matomo_site_id: c.matomo_site_id || ""}))).catch(() => {});
        get("/analytics/matomo?days=28").then(setReport).catch(() => setReport(null)); }, []);
    const save = async () => {
        try { const payload = {matomo_url: form.matomo_url.trim(), matomo_site_id: form.matomo_site_id.trim()};
            if (form.matomo_token.trim()) payload.matomo_token = form.matomo_token.trim();
            await put("/analytics/matomo/settings", payload); toast.success(t("analytics.saved"));
            setReport(await get("/analytics/matomo?days=28")); }
        catch (e) { toast.error(t("matomo.invalid")); }
    };
    const summary = report && report.summary ? report.summary : {};
    return (<div className="analytics-container"><div className="analytics-head"><div>
        <h1>{t("matomo.title")}</h1><p>{t("matomo.subtitle")}</p></div></div>
        <section className="glass-card analytics-card analytics-settings">
            <section className="analytics-wizard"><h3>{t("matomo.setupTitle")}</h3><ol>
                {[t("matomo.step1"), t("matomo.step2"), t("matomo.step3"), t("matomo.step4")].map((s, i) =>
                    <li key={i}><span className="analytics-wizard-num">{i + 1}</span><span>{s}</span></li>)}
            </ol></section>
            {[["matomo_url", t("matomo.url"), "https://matomo.example.com"],
              ["matomo_site_id", t("matomo.siteId"), "1"],
              ["matomo_token", t("matomo.token"), ""]].map(([key, label, ph]) => (
                <label key={key} className="analytics-field"><span>{label}</span>
                    <input dir="ltr" type={key === "matomo_token" ? "password" : "text"} autoComplete={key === "matomo_token" ? "new-password" : "off"} name="lmp-secret-value" data-lpignore="true" data-1p-ignore="true" readOnly onFocus={(e) => e.currentTarget.removeAttribute("readonly")}
                        value={form[key]} placeholder={ph}
                        onChange={(e) => setForm({...form, [key]: e.target.value})} /></label>))}
            <div className="analytics-actions">
                <button type="button" className="analytics-btn primary" onClick={save}>{t("common.save")}</button>
                {form.matomo_url.trim() && <a className="analytics-btn" target="_blank" rel="noreferrer"
                    href={form.matomo_url.trim()}>{t("matomo.dashboard")}</a>}
            </div>
            {report && report.configured && <div className="analytics-stats">
                {[["nb_visits", t("matomo.visits")], ["nb_uniq_visitors", t("matomo.visitors")],
                  ["nb_actions", t("matomo.actions")]].map(([k, label]) => (
                    <div key={k} className="glass-card analytics-stat">
                        <span className="analytics-stat-label">{label}</span>
                        <strong className="analytics-stat-value">{formatNumber(summary[k] || 0, lang)}</strong>
                    </div>))}
            </div>}
        </section></div>);
}
