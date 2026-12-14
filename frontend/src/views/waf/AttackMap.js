"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
    ResponsiveContainer, AreaChart, Area, BarChart, Bar, Cell,
    XAxis, YAxis, CartesianGrid, Tooltip,
} from "recharts";
import {get} from "../../utils/api";
import {useLiveRefresh} from "../../utils/useLiveRefresh";
import {formatDateTimeInSystem, formatDayShortInSystem, formatNumber, localeFor} from "../../utils/format";
import EmptyState from "../../components/EmptyState";
import {SkeletonCard} from "../../components/Skeleton";
import {
    AXIS_TICK, CHART_COLORS, TOOLTIP_STYLE, WorldMap,
    countryName, fmtNum, reasonLabel, useWaf,
} from "./shared";

/** Attack Map tab (aaPanel Protection Screen): inline SVG world map
 *  shaded by blocks with attacker centroid markers, Live Web Defense
 *  top-20 ranking, selected-attack detail, stat strip, blocked last
 *  7 days, real-time QPS and block-types charts. */

export default function AttackMap() {
    const {t, lang, calendarSystem} = useWaf();
    const [data, setData] = useState(null);
    const [realtime, setRealtime] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [selected, setSelected] = useState(0);
    const seqRef = useRef(0);

    const load = useCallback(async (quiet = false) => {
        const seq = ++seqRef.current;
        if (!quiet) setLoading(true);
        try {
            const [attack, rt] = await Promise.all([
                get("/waf/attack-map"),
                get("/waf/realtime").catch(() => null),
            ]);
            if (seq !== seqRef.current) return;
            setData(attack || null);
            if (rt) setRealtime(rt);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            if (!quiet) setError(err.message || t("common.error"));
        } finally {
            if (seq === seqRef.current && !quiet) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load]);
    useLiveRefresh(useCallback(() => load(true), [load]), 30000);

    const values = useMemo(() => {
        const out = {};
        ((data && data.countries) || []).forEach((c) => { out[c.code] = Number(c.blocks) || 0; });
        return out;
    }, [data]);
    const attackers = (data && data.top_attackers) || [];
    const markers = useMemo(() => {
        const seen = new Set();
        const out = [];
        attackers.forEach((a) => {
            if (a.country_code && !seen.has(a.country_code)) {
                seen.add(a.country_code);
                out.push({code: a.country_code,
                    label: `${countryName(a.country_code, lang)}: ${fmtNum(a.hits, lang)}`});
            }
        });
        return out;
    }, [attackers, lang]);
    const totals = (data && data.totals) || {};
    const blocked7d = (data && data.blocked_7d) || [];
    const sevenTotal = blocked7d.reduce((sum, d) => sum + (Number(d.count) || 0), 0);
    const blockTypes = ((data && data.block_types) || []).map((b) => ({
        name: reasonLabel(b.reason, t), count: Number(b.count) || 0,
    }));
    const blockTotal = blockTypes.reduce((sum, b) => sum + b.count, 0);
    const qpsRows = ((realtime && realtime.qps) || []).map((p) => ({
        t: typeof p.t === "number" ? p.t : Math.floor(Date.parse(p.t) / 1000),
        v: Number(p.v) || 0,
    }));
    const current = attackers[Math.min(selected, Math.max(0, attackers.length - 1))];

    if (loading) return <SkeletonCard lines={10} />;
    if (error) return <div className="glass-card waf-error" role="alert">{error}</div>;
    if (!data) return <div className="glass-card waf-card"><EmptyState title={t("common.noData")} /></div>;

    return (
        <div style={{display: "flex", flexDirection: "column", gap: 16}}>
            <div className="waf-grid-map">
                <section className="glass-card waf-card" aria-label={t("waf.globalAttack")}>
                    <div className="waf-card-head"><h2>{t("waf.globalAttack")}</h2></div>
                    <p className="waf-hint" style={{marginTop: 0}}>{t("waf.globalAttackHint")}</p>
                    <WorldMap values={values} markers={markers} lang={lang} t={t} />
                    <div className="waf-stat-strip">
                        <div className="waf-strip-cell">
                            <div className="waf-strip-label">{t("waf.reqToday")}</div>
                            <div className="waf-strip-value">{fmtNum(totals.requests_today, lang)}</div>
                        </div>
                        <div className="waf-strip-cell">
                            <div className="waf-strip-label">{t("waf.maliciousReq")}</div>
                            <div className="waf-strip-value danger">{fmtNum(totals.malicious_today, lang)}</div>
                        </div>
                        <div className="waf-strip-cell">
                            <div className="waf-strip-label">{t("waf.totalBlocks")}</div>
                            <div className="waf-strip-value">{fmtNum(totals.total_blocks, lang)}</div>
                        </div>
                        <div className="waf-strip-cell">
                            <div className="waf-strip-label">{t("waf.blocksToday")}</div>
                            <div className="waf-strip-value danger">{fmtNum(totals.blocks_today, lang)}</div>
                        </div>
                    </div>
                </section>

                <section className="glass-card waf-card" aria-label={t("waf.liveWebDefense")}>
                    <div className="waf-card-head">
                        <h2>{t("waf.liveWebDefense")}</h2>
                        <span className="badge badge-accent">{t("waf.top20")}</span>
                    </div>
                    <p className="waf-hint" style={{marginTop: 0}}>{t("waf.liveWebDefenseHint")}</p>
                    {attackers.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <div className="waf-rank-list">
                            {attackers.slice(0, 20).map((a, i) => (
                                <button key={`${a.ip}-${i}`} type="button"
                                    className={`waf-rank-row${i === selected ? " selected" : ""}`}
                                    onClick={() => setSelected(i)}>
                                    <span className="waf-rank-num">
                                        {String(i + 1).padStart(2, "0")}
                                    </span>
                                    <span className="waf-mono">{a.ip}</span>
                                    <span>{countryName(a.country_code, lang)}</span>
                                    <span className="waf-rank-hits">{fmtNum(a.hits, lang)}</span>
                                </button>
                            ))}
                        </div>
                    )}
                    {current && (
                        <div className="waf-selected-attack">
                            <div className="waf-card-head" style={{marginBottom: 0}}>
                                <strong style={{color: "var(--danger)"}}>{t("waf.selectedAttack")}</strong>
                                <span className="waf-hint" style={{margin: 0}}>
                                    {fmtNum(Math.min(selected + 1, attackers.length), lang)} / {fmtNum(attackers.length, lang)}
                                </span>
                                <button type="button" className="btn-ghost"
                                    onClick={() => setSelected((s) => (s + 1) % attackers.length)}>
                                    {t("common.next")}
                                </button>
                            </div>
                            <div className="waf-mono" style={{marginTop: 8}}>{current.ip}</div>
                            <div className="waf-selected-grid">
                                <div>
                                    <span className="waf-sel-label">{t("waf.country")}</span>
                                    {countryName(current.country_code, lang)}
                                </div>
                                <div>
                                    <span className="waf-sel-label">{t("waf.attackType")}</span>
                                    {reasonLabel(current.reason, t)}
                                </div>
                                <div>
                                    <span className="waf-sel-label">{t("waf.lastUrl")}</span>
                                    <span className="waf-mono">{current.last_url || "—"}</span>
                                </div>
                                <div>
                                    <span className="waf-sel-label">{t("waf.time")}</span>
                                    {current.last_time
                                        ? formatDateTimeInSystem(new Date(current.last_time * 1000), calendarSystem, lang)
                                        : "—"}
                                </div>
                            </div>
                        </div>
                    )}
                </section>
            </div>

            <div className="waf-grid-3">
                <section className="glass-card waf-card" aria-label={t("waf.blocked7d")}>
                    <div className="waf-card-head">
                        <h2>{t("waf.blocked7d")}</h2>
                        <span className="waf-hint" style={{margin: 0}}>
                            {t("waf.sevenDayTotal")} {fmtNum(sevenTotal, lang)}
                        </span>
                    </div>
                    <p className="waf-hint" style={{marginTop: 0}}>{t("waf.blocked7dHint")}</p>
                    {blocked7d.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <ResponsiveContainer width="100%" height={220}>
                            <AreaChart data={blocked7d} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                <XAxis dataKey="date" tickLine={false} axisLine={false} tick={AXIS_TICK}
                                    tickFormatter={(d) => formatDayShortInSystem(new Date(`${d}T00:00:00`), calendarSystem, lang)} />
                                <YAxis width={44} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                    tickFormatter={(v) => formatNumber(v, lang)} />
                                <Tooltip contentStyle={TOOLTIP_STYLE}
                                    formatter={(v) => [formatNumber(v, lang), t("waf.blocks")]} />
                                <Area type="monotone" dataKey="count" name={t("waf.blocks")}
                                    stroke="#22C55E" fill="#22C55E" fillOpacity={0.16}
                                    strokeWidth={2} isAnimationActive={false} />
                            </AreaChart>
                        </ResponsiveContainer>
                    )}
                </section>

                <section className="glass-card waf-card" aria-label={t("waf.realtimeQps")}>
                    <div className="waf-card-head">
                        <h2>{t("waf.realtimeQps")}</h2>
                        <span className="waf-hint" style={{margin: 0}}>
                            {t("waf.reqPerSec")}{" "}
                            <strong>{fmtNum(data.qps_now, lang)}</strong>
                        </span>
                    </div>
                    <p className="waf-hint" style={{marginTop: 0}}>{t("waf.realtimeQpsHint")}</p>
                    {qpsRows.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <ResponsiveContainer width="100%" height={220}>
                            <AreaChart data={qpsRows} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]}
                                    tickFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang), {hour: "2-digit", minute: "2-digit"})}
                                    tickLine={false} axisLine={false} tick={AXIS_TICK} minTickGap={60} />
                                <YAxis width={40} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                    tickFormatter={(v) => formatNumber(v, lang)} />
                                <Tooltip contentStyle={TOOLTIP_STYLE}
                                    labelFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang))}
                                    formatter={(v) => [`${formatNumber(v, lang)} ${t("waf.reqPerSec")}`, t("waf.realtimeQps")]} />
                                <Area type="monotone" dataKey="v" name={t("waf.realtimeQps")}
                                    stroke="#22C55E" fill="#22C55E" fillOpacity={0.16}
                                    strokeWidth={2} dot={false} isAnimationActive={false} />
                            </AreaChart>
                        </ResponsiveContainer>
                    )}
                </section>

                <section className="glass-card waf-card" aria-label={t("waf.blockTypes")}>
                    <div className="waf-card-head">
                        <h2>{t("waf.blockTypes")}</h2>
                        <span className="waf-hint" style={{margin: 0}}>
                            {t("waf.blocked")} {fmtNum(blockTotal, lang)}
                        </span>
                    </div>
                    <p className="waf-hint" style={{marginTop: 0}}>{t("waf.blockTypesHint")}</p>
                    {blockTypes.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                        <ResponsiveContainer width="100%" height={220}>
                            <BarChart data={blockTypes} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                <XAxis dataKey="name" tickLine={false} axisLine={false} tick={AXIS_TICK}
                                    interval={0} angle={-18} textAnchor="end" height={52} />
                                <YAxis width={40} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                    tickFormatter={(v) => formatNumber(v, lang)} />
                                <Tooltip contentStyle={TOOLTIP_STYLE}
                                    formatter={(v) => [formatNumber(v, lang), t("waf.blocks")]} />
                                <Bar dataKey="count" name={t("waf.blocks")} isAnimationActive={false}>
                                    {blockTypes.map((b, i) => (
                                        <Cell key={b.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    )}
                </section>
            </div>
        </div>
    );
}
