"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get} from "../../utils/api";
import {formatDateTimeInSystem} from "../../utils/format";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {relativeTime, typeLabel, useCron} from "./shared";

/**
 * Task Scheduling tab (cron round): upcoming executions of enabled
 * tasks, soonest first (aaPanel "Task Scheduling"), with the panel
 * calendar format and a relative time that ticks every 30 seconds.
 */

export default function Scheduling() {
    const {t, lang, calendarSystem} = useCron();
    const [upcoming, setUpcoming] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [, setTick] = useState(0);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get("/cron/schedule");
            if (seq !== seqRef.current) return;
            const list = res && Array.isArray(res.upcoming) ? [...res.upcoming] : [];
            list.sort((a, b) => String(a.next_run_at || "").localeCompare(String(b.next_run_at || "")));
            setUpcoming(list);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setUpcoming([]);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    // Relative times ("in 5 minutes") stay honest without a refetch.
    useEffect(() => {
        const timer = setInterval(() => setTick((n) => n + 1), 30000);
        return () => clearInterval(timer);
    }, []);

    return (
        <section className="glass-card cron-card" aria-label={t("cron.tabScheduling")}>
            <div className="cron-toolbar">
                <p className="cron-hint" style={{margin: 0}}>{t("cron.schedulingHint")}</p>
                <span className="spacer" />
                <button type="button" className="btn-ghost" disabled={loading} onClick={load}>
                    {t("common.reload")}
                </button>
            </div>

            {error && <div className="glass-card cron-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={5} /> : upcoming.length === 0 ? (
                <EmptyState title={t("cron.schedulingEmpty")} />
            ) : (
                <div className="cron-table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("common.name")}</th>
                                <th>{t("cron.taskType")}</th>
                                <th>{t("cron.colNextRun")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {upcoming.map((item) => (
                                <tr key={item.task_id}>
                                    <td><div className="cron-task-name">{item.name}</div></td>
                                    <td>{typeLabel(item.type, t)}</td>
                                    <td>
                                        <div>
                                            {formatDateTimeInSystem(item.next_run_at, calendarSystem, lang)}
                                        </div>
                                        <div className="cron-hint" style={{margin: 0}}>
                                            {relativeTime(item.next_run_at, lang)}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}
