"use client";
import React, {useEffect, useState} from "react";
import {get, put} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import "../styles/Analytics.css";
export default function Clarity() {
    const {t} = useLanguage(); const {toast} = useToast();
    const [id, setId] = useState("");
    useEffect(() => { get("/analytics/clarity/settings").then((c) => setId(c.clarity_project_id || "")).catch(() => {}); }, []);
    const save = async () => {
        try { await put("/analytics/clarity/settings", {clarity_project_id: id.trim().toLowerCase()}); toast.success(t("analytics.saved")); }
        catch (e) { toast.error(t("clarity.invalid")); }
    };
    return (<div className="analytics-container"><div className="analytics-head"><div>
        <h1>{t("clarity.title")}</h1><p>{t("clarity.subtitle")}</p></div></div>
        <section className="glass-card analytics-card analytics-settings">
            <section className="analytics-wizard"><h3>{t("clarity.setupTitle")}</h3><ol>
                {[t("clarity.step1"), t("clarity.step2"), t("clarity.step3"), t("clarity.step4")].map((s, i) =>
                    <li key={i}><span className="analytics-wizard-num">{i + 1}</span><span>{s}</span></li>)}
            </ol></section>
            <label className="analytics-field"><span>{t("clarity.projectId")}</span>
                <input dir="ltr" value={id} onChange={(e) => setId(e.target.value)} placeholder="abcd1234ef" />
                <small>{t("clarity.projectIdHint")}</small></label>
            <div className="analytics-actions">
                <button type="button" className="analytics-btn primary" onClick={save}>{t("common.save")}</button>
                {id.trim() && <a className="analytics-btn" target="_blank" rel="noreferrer"
                    href={`https://clarity.microsoft.com/projects/view/${encodeURIComponent(id.trim().toLowerCase())}/dashboard`}>
                    {t("clarity.dashboard")}</a>}
            </div>
            <p className="analytics-note">{t("clarity.embedNote")}</p>
        </section></div>);
}
