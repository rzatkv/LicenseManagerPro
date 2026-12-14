"use client";
import React, {useCallback, useMemo, useState} from "react";
import {getCurrentRole} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {CronContext} from "./cron/shared";
import Tasks from "./cron/Tasks";
import Scheduling from "./cron/Scheduling";
import Scripts from "./cron/Scripts";
import "./cron/cron.css";

/**
 * Cron page (cron round): aaPanel-style scheduled tasks with three
 * tabs — Cron Tasks, Task Scheduling, Script Library. Reads need
 * cron:read (route + menu + API enforced); every mutation is main
 * admin only, so cron:read-only users see read-only badges and no
 * edit controls (WAF/Monitor pattern). A mutation response may carry
 * warnings and/or a failed crontab sync (crontab_synced === false):
 * both surface here (toast + banner) without failing the UI — the DB
 * change is kept either way (contract).
 */

const TABS = [
    ["tasks", "cron.tabTasks"],
    ["scheduling", "cron.tabScheduling"],
    ["scripts", "cron.tabScripts"],
];

function Cron() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const isMainAdmin = getCurrentRole() === "admin";

    const [tab, setTab] = useState("tasks");
    const [syncError, setSyncError] = useState(null);

    /**
     * Surface warnings + a failed crontab sync from any mutation
     * response. Returns true when the system schedule is in sync (or
     * the response says nothing about it, e.g. execute).
     */
    const reportMutation = useCallback((res) => {
        if (res && Array.isArray(res.warnings)) {
            res.warnings.forEach((warning) => {
                if (warning) toast.info(`${t("cron.warning")}: ${warning}`);
            });
        }
        if (res && res.crontab_synced === false) {
            setSyncError(res.crontab_error || "");
            toast.error(t("cron.crontabSyncFailed"));
            return false;
        }
        if (res && res.crontab_synced === true) setSyncError(null);
        return true;
    }, [t, toast]);

    const context = useMemo(() => ({
        t, lang, isMainAdmin, calendarSystem, reportMutation,
    }), [t, lang, isMainAdmin, calendarSystem, reportMutation]);

    return (
        <CronContext.Provider value={context}>
            <div className="cron-container page-enter">
                <h1 className="gradient-text">{t("cron.title")}</h1>

                <nav className="glass-card cron-tabs" role="tablist" aria-label={t("cron.title")}>
                    {TABS.map(([value, key]) => (
                        <button key={value} type="button" role="tab" aria-selected={tab === value}
                            className={tab === value ? "active" : ""}
                            onClick={() => setTab(value)}>
                            {t(key)}
                        </button>
                    ))}
                </nav>

                {syncError !== null && (
                    <div className="glass-card cron-error" role="alert">
                        {t("cron.crontabSyncFailed")}
                        {syncError ? ` — ${syncError}` : ""}
                        <div className="cron-hint">{t("cron.crontabSyncHint")}</div>
                    </div>
                )}

                {tab === "scheduling" ? <Scheduling />
                    : tab === "scripts" ? <Scripts />
                    : <Tasks />}
            </div>
        </CronContext.Provider>
    );
}

export default Cron;
