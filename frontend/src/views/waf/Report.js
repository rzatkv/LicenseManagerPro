"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {ResponsiveContainer, PieChart, Pie, Cell, Tooltip} from "recharts";
import {get, post} from "../../utils/api";
import {formatNumber, localeFor} from "../../utils/format";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import DatePicker from "../../components/DatePicker";
import EmptyState from "../../components/EmptyState";
import {SkeletonCard} from "../../components/Skeleton";
import {
    CHART_COLORS, TOOLTIP_STYLE, countryName, fmtNum, reasonLabel, useWaf,
} from "./shared";

/** Report tab: protection-type donut, attack-IP leaderboard, IP/URI
 *  report tables with ratio bars, date range and blacklist action
 *  (aaPanel Report screenshot). */

export default function Report() {
    const {t, lang, isMainAdmin, calendarSystem, reportApply} = useWaf();
    const {toast} = useToast();
    const [mode, setMode] = useState("today"); // yesterday|today|range
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [subTab, setSubTab] = useState("ip"); // ip|uri
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [details, setDetails] = useState(null);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            let query;
            if (mode === "range") {
                if (!from || !to) { setLoading(false); return; }
                query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
            } else {
                query = `date=${mode}`;
            }
            const res = await get(`/waf/report?${query}`);
            if (seq !== seqRef.current) return;
            setData(res || null);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setData(null);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [mode, from, to, t]);

    useEffect(() => { if (mode !== "range") load(); }, [load, mode]);

    const blacklist = async (ip) => {
        setBusy(true);
        try {
            const res = await post("/waf/blockade/block-ip", {ip});
            reportApply(res);
            toast.success(t("waf.ipBlockedMsg"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const types = ((data && data.types) || []).map((row) => ({
        name: reasonLabel(row.reason, t), count: Number(row.count) || 0,
    }));
    const typesTotal = types.reduce((sum, row) => sum + row.count, 0);
    const leaderboard = (data && data.leaderboard) || [];
    const ipReport = (data && data.ip_report) || [];
    const uriReport = (data && data.uri_report) || [];

    const ratioCell = (ratio) => {
        const pct = Math.max(0, Math.min(100, (Number(ratio) || 0) * (Number(ratio) <= 1 ? 100 : 1)));
        return (
            <div className="waf-ratio">
                <div className="waf-ratio-bar">
                    <div className="waf-ratio-fill" style={{width: `${pct}%`}} />
                </div>
                <span>{pct.toLocaleString(localeFor(lang), {maximumFractionDigits: 1})}%</span>
            </div>
        );
    };

    return (
        <div className="waf-grid-report">
            <div style={{display: "flex", flexDirection: "column", gap: 16}}>
                <section className="glass-card waf-card" aria-label={t("waf.protectionType")}>
                    <div className="waf-card-head"><h2>{t("waf.protectionType")}</h2></div>
                    {loading ? <SkeletonCard lines={5} /> : types.length === 0 ? (
                        <EmptyState title={t("common.noData")} />
                    ) : (
                        <>
                            <ResponsiveContainer width="100%" height={230}>
                                <PieChart>
                                    <Pie data={types} dataKey="count" nameKey="name"
                                        innerRadius={62} outerRadius={95} isAnimationActive={false}
                                        label={({name, percent}) => `${name} ${(percent * 100).toFixed(1)}%`}>
                                        {types.map((row, i) => (
                                            <Cell key={row.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip contentStyle={TOOLTIP_STYLE}
                                        formatter={(v, name) => [formatNumber(v, lang), name]} />
                                </PieChart>
                            </ResponsiveContainer>
                            <div style={{textAlign: "center"}}>
                                <strong>{t("waf.protectionType")}</strong>
                                <div className="waf-stat-value">{fmtNum(typesTotal, lang)}</div>
                            </div>
                            <div className="waf-legend" style={{justifyContent: "center"}}>
                                {types.map((row, i) => (
                                    <span key={row.name} className="waf-legend-item">
                                        <span className="waf-legend-dot"
                                            style={{background: CHART_COLORS[i % CHART_COLORS.length]}} />
                                        {row.name}: {fmtNum(row.count, lang)}
                                    </span>
                                ))}
                            </div>
                        </>
                    )}
                </section>

                <section className="glass-card waf-card" aria-label={t("waf.attackLeaderboard")}>
                    <div className="waf-card-head"><h2>{t("waf.attackLeaderboard")}</h2></div>
                    {loading ? <SkeletonCard lines={5} /> : leaderboard.length === 0 ? (
                        <EmptyState title={t("common.noData")} />
                    ) : leaderboard.map((row, i) => (
                        <div key={`${row.country_code}-${i}`} className="waf-leader-row">
                            <span>{countryName(row.country_code, lang)}</span>
                            <span className="waf-leader-count">({fmtNum(row.count, lang)})</span>
                        </div>
                    ))}
                </section>
            </div>

            <section className="glass-card waf-card" aria-label={t("waf.tabReport")}>
                <div className="waf-toolbar">
                    <div className="waf-subtabs" role="tablist" aria-label={t("waf.tabReport")}>
                        <button type="button" role="tab" aria-selected={subTab === "ip"}
                            className={subTab === "ip" ? "active" : ""}
                            onClick={() => setSubTab("ip")}>{t("waf.ipReport")}</button>
                        <button type="button" role="tab" aria-selected={subTab === "uri"}
                            className={subTab === "uri" ? "active" : ""}
                            onClick={() => setSubTab("uri")}>{t("waf.uriReport")}</button>
                    </div>
                    <span className="spacer" />
                    <div className="waf-subtabs" role="tablist" aria-label={t("waf.selectDate")}>
                        <button type="button" className={mode === "yesterday" ? "active" : ""}
                            onClick={() => setMode("yesterday")}>{t("waf.yesterday")}</button>
                        <button type="button" className={mode === "today" ? "active" : ""}
                            onClick={() => setMode("today")}>{t("waf.today")}</button>
                        <button type="button" className={mode === "range" ? "active" : ""}
                            onClick={() => setMode("range")}>{t("waf.dateRange")}</button>
                    </div>
                    {mode === "range" && (
                        <>
                            <DatePicker value={from} onChange={setFrom} lang={lang}
                                testId="waf-report-from" initialSystem={calendarSystem}
                                ariaLabel={t("waf.startDate")} />
                            <DatePicker value={to} onChange={setTo} lang={lang}
                                testId="waf-report-to" initialSystem={calendarSystem}
                                ariaLabel={t("waf.endDate")} />
                            <button type="button" disabled={!from || !to} onClick={load}>
                                {t("waf.reportBtn")}
                            </button>
                        </>
                    )}
                </div>

                {error && <div className="glass-card waf-error" role="alert">{error}</div>}

                {loading ? <SkeletonCard lines={8} /> : subTab === "ip" ? (
                    ipReport.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <div className="waf-table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>{t("waf.attackIp")}</th>
                                        <th>{t("waf.ipLocation")}</th>
                                        <th>{t("waf.numAttacks")}</th>
                                        <th>{t("waf.attackRatio")}</th>
                                        <th>{t("common.actions")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {ipReport.map((row, i) => (
                                        <tr key={`${row.ip}-${i}`}>
                                            <td className="waf-mono">{row.ip}</td>
                                            <td>{countryName(row.country_code, lang)}</td>
                                            <td>{fmtNum(row.attacks, lang)}</td>
                                            <td>{ratioCell(row.ratio)}</td>
                                            <td>
                                                <span className="waf-row-actions">
                                                    {isMainAdmin && (
                                                        <button type="button" className="waf-link-btn"
                                                            disabled={busy} onClick={() => blacklist(row.ip)}>
                                                            {t("waf.blacklist")}
                                                        </button>
                                                    )}
                                                    <button type="button" className="waf-link-btn"
                                                        onClick={() => setDetails({
                                                            title: row.ip,
                                                            rows: [
                                                                [t("waf.ipLocation"), countryName(row.country_code, lang)],
                                                                [t("waf.numAttacks"), fmtNum(row.attacks, lang)],
                                                            ],
                                                        })}>
                                                        {t("waf.details")}
                                                    </button>
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )
                ) : (
                    uriReport.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <div className="waf-table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>URI</th>
                                        <th>{t("waf.numAttacks")}</th>
                                        <th>{t("waf.attackRatio")}</th>
                                        <th>{t("common.actions")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {uriReport.map((row, i) => (
                                        <tr key={`${row.uri}-${i}`}>
                                            <td className="waf-url-cell waf-mono" title={row.uri}>{row.uri}</td>
                                            <td>{fmtNum(row.attacks, lang)}</td>
                                            <td>{ratioCell(row.ratio)}</td>
                                            <td>
                                                <button type="button" className="waf-link-btn"
                                                    onClick={() => setDetails({
                                                        title: row.uri,
                                                        rows: [[t("waf.numAttacks"), fmtNum(row.attacks, lang)]],
                                                    })}>
                                                    {t("waf.details")}
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )
                )}
                {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}
            </section>

            <Modal open={!!details} title={t("waf.detailTitle")} onClose={() => setDetails(null)}>
                {details && (
                    <dl className="waf-detail-grid">
                        <dt>{subTab === "ip" ? t("waf.attackIp") : "URI"}</dt>
                        <dd className="waf-mono">{details.title}</dd>
                        {details.rows.map(([label, value]) => (
                            <React.Fragment key={label}>
                                <dt>{label}</dt><dd>{value}</dd>
                            </React.Fragment>
                        ))}
                    </dl>
                )}
            </Modal>
        </div>
    );
}
