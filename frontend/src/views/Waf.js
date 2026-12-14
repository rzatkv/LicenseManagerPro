"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, put} from "../utils/api";
import {getCurrentRole} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import EmptyState from "../components/EmptyState";
import {SkeletonCard} from "../components/Skeleton";
import {WafContext} from "./waf/shared";
import Overview from "./waf/Overview";
import Website from "./waf/Website";
import Blockade from "./waf/Blockade";
import Lists from "./waf/Lists";
import Region from "./waf/Region";
import AttackMap from "./waf/AttackMap";
import Traffic from "./waf/Traffic";
import Custom from "./waf/Custom";
import Report from "./waf/Report";
import Global from "./waf/Global";
import "./waf/waf.css";

/**
 * WAF page (waf round): aaPanel-style web application firewall with
 * 10 tabs — overview, website, blockade, black/white lists, region,
 * attack map, traffic limit, custom rules, report, global. Reads need
 * waf:read (route + menu + API enforced); every mutation is main
 * admin only, so waf:read-only users see read-only badges and no
 * edit controls (Monitor pattern). A mutation whose nginx apply
 * failed (apply.ok === false) surfaces a banner here; the DB change
 * is kept and the previous live config retained (contract).
 */

const TABS = [
    ["overview", "waf.tabOverview"],
    ["website", "waf.tabWebsite"],
    ["blockade", "waf.tabBlockade"],
    ["lists", "waf.tabLists"],
    ["region", "waf.tabRegion"],
    ["attack-map", "waf.tabAttackMap"],
    ["traffic", "waf.tabTraffic"],
    ["custom", "waf.tabCustom"],
    ["report", "waf.tabReport"],
    ["global", "waf.tabGlobal"],
];

function Waf() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const isMainAdmin = getCurrentRole() === "admin";

    const [tab, setTab] = useState("overview");
    const [status, setStatus] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [applyError, setApplyError] = useState(null);
    const [saving, setSaving] = useState(false);
    const seqRef = useRef(0);

    const refreshStatus = useCallback(async () => {
        const seq = ++seqRef.current;
        try {
            const st = await get("/waf/status");
            if (seq !== seqRef.current) return null;
            setStatus(st || null);
            setError(null);
            if (st && st.last_apply && st.last_apply.ok === false) {
                setApplyError(st.last_apply.error || "");
            }
            return st;
        } catch (err) {
            if (seq !== seqRef.current) return null;
            setError(err.message || t("common.error"));
            return null;
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [t]);

    useEffect(() => { refreshStatus(); }, [refreshStatus]);

    /** Surface a failed nginx apply from any mutation response. */
    const reportApply = useCallback((res) => {
        if (res && res.apply && res.apply.ok === false) {
            setApplyError(res.apply.error || "");
            toast.error(t("waf.applyFailed"));
            return false;
        }
        setApplyError(null);
        return true;
    }, [t, toast]);

    /** PUT /waf/settings (partial) — main admin only. */
    const saveSettings = useCallback(async (partial) => {
        setSaving(true);
        try {
            const res = await put("/waf/settings", partial);
            const applied = reportApply(res);
            if (res && res.settings) {
                setStatus((prev) => (prev ? {...prev, settings: res.settings, enabled: res.settings.enabled} : prev));
            }
            if (applied) toast.success(t("waf.settingsSaved"));
            await refreshStatus();
            return true;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setSaving(false);
        }
    }, [reportApply, refreshStatus, t, toast]);

    const settings = status ? status.settings : null;

    const context = useMemo(() => ({
        t, lang, isMainAdmin, status, settings, saving, calendarSystem,
        refreshStatus, reportApply, saveSettings, gotoTab: setTab,
    }), [t, lang, isMainAdmin, status, settings, saving, calendarSystem,
        refreshStatus, reportApply, saveSettings]);

    const renderTab = () => {
        switch (tab) {
            case "website": return <Website />;
            case "blockade": return <Blockade />;
            case "lists": return <Lists />;
            case "region": return <Region />;
            case "attack-map": return <AttackMap />;
            case "traffic": return <Traffic />;
            case "custom": return <Custom />;
            case "report": return <Report />;
            case "global": return <Global />;
            case "overview":
            default: return <Overview />;
        }
    };

    return (
        <WafContext.Provider value={context}>
            <div className="waf-container page-enter">
                <h1 className="gradient-text">{t("waf.title")}</h1>

                <nav className="glass-card waf-tabs" role="tablist" aria-label={t("waf.title")}>
                    {TABS.map(([value, key]) => (
                        <button key={value} type="button" role="tab" aria-selected={tab === value}
                            className={tab === value ? "active" : ""}
                            onClick={() => setTab(value)}>
                            {t(key)}
                        </button>
                    ))}
                </nav>

                {applyError !== null && (
                    <div className="glass-card waf-error" role="alert">
                        {t("waf.applyFailed")}
                        {applyError ? ` — ${applyError}` : ""}
                        <div className="waf-hint">{t("waf.applyFailedHint")}</div>
                    </div>
                )}
                {status && !status.enabled && (
                    <div className="glass-card waf-warning" role="status">
                        {t("waf.protectionOffHint")}
                    </div>
                )}
                {error && <div className="glass-card waf-error" role="alert">{error}</div>}

                {loading ? (
                    <SkeletonCard lines={8} />
                ) : !status ? (
                    <div className="glass-card waf-card">
                        <EmptyState title={t("common.noData")} />
                    </div>
                ) : renderTab()}
            </div>
        </WafContext.Provider>
    );
}

export default Waf;
