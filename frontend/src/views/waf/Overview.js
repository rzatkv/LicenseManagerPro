"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
    ResponsiveContainer, ComposedChart, Line, BarChart, Bar, AreaChart, Area,
    PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip,
} from "recharts";
import {get} from "../../utils/api";
import {useLiveRefresh} from "../../utils/useLiveRefresh";
import {formatNumber, localeFor} from "../../utils/format";
import DatePicker from "../../components/DatePicker";
import EmptyState from "../../components/EmptyState";
import {SkeletonCard} from "../../components/Skeleton";
import {
    AXIS_TICK, CHART_COLORS, TOOLTIP_STYLE, WorldMap,
    countryName, fmtBytesSafe, fmtNum, useWaf,
} from "./shared";

/** Overview tab: security summary cards, request/traffic trend,
 *  real-time QPS/traffic/latency mini charts (polled), access/block
 *  map + blocked source ranking, hourly traffic, client and
 *  status-code distributions (aaPanel Overview screenshot). */

function toTs(time) {
    if (typeof time === "number") return time > 1e12 ? Math.floor(time / 1000) : time;
    const parsed = Date.parse(time);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function Delta({current, prev, prevLabel, t, lang, goodWhenUp = false}) {
    const cur = Number(current) || 0;
    const old = Number(prev) || 0;
    if (old === 0) {
        return <div className="waf-prev">{prevLabel} {fmtNum(old, lang)}</div>;
    }
    const pct = ((cur - old) / old) * 100;
    const up = pct > 0;
    // Requests: more is good (green up / red down). Malicious requests keep
    // the original polarity: more is bad (red up / green down).
    const good = goodWhenUp ? up : !up;
    return (
        <div>
            <span className={`waf-delta ${up ? "up" : "down"} ${good ? "good" : "bad"}`}>
                {up ? "▲" : "▼"} {Math.abs(pct).toLocaleString(localeFor(lang), {maximumFractionDigits: 2})}%
            </span>{" "}
            <span className="waf-prev">{prevLabel} {fmtNum(old, lang)}</span>
        </div>
    );
}

function MiniChart({title, value, unit, data, color, lang}) {
    const rows = (data || []).map((p) => ({t: toTs(p.t), v: Number(p.v) || 0}));
    const last = rows.length ? rows[rows.length - 1].v : 0;
    return (
        <div className="waf-mini-chart">
            <div className="waf-mini-head">
                <span className="waf-legend-dot" style={{background: color}} />
                <span className="waf-mini-title">{title}</span>
                <span className="waf-mini-value">
                    {(value != null ? value : last).toLocaleString(localeFor(lang), {maximumFractionDigits: 2})}
                </span>
                <span className="waf-mini-unit">{unit}</span>
            </div>
            <ResponsiveContainer width="100%" height={86}>
                <AreaChart data={rows} margin={{top: 6, right: 4, bottom: 0, left: 0}}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]}
                        tickFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang), {hour: "2-digit", minute: "2-digit"})}
                        tickLine={false} axisLine={false} tick={AXIS_TICK} minTickGap={60} />
                    <YAxis width={36} tickLine={false} axisLine={false} tick={AXIS_TICK}
                        tickFormatter={(v) => formatNumber(v, lang)} />
                    <Tooltip contentStyle={TOOLTIP_STYLE}
                        labelFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang))}
                        formatter={(v) => [`${formatNumber(v, lang)} ${unit}`, title]} />
                    <Area type="monotone" dataKey="v" name={title} stroke={color} fill={color}
                        fillOpacity={0.16} strokeWidth={2} dot={false} isAnimationActive={false} />
                </AreaChart>
            </ResponsiveContainer>
        </div>
    );
}

export default function Overview() {
    const {t, lang, status, gotoTab, calendarSystem} = useWaf();
    const [dateMode, setDateMode] = useState("today"); // yesterday|today|custom
    const [customDate, setCustomDate] = useState("");
    const [data, setData] = useState(null);
    const [realtime, setRealtime] = useState(null);
    const [mapCountries, setMapCountries] = useState({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [updatedAt, setUpdatedAt] = useState(null);
    const seqRef = useRef(0);

    const dateParam = dateMode === "custom" ? customDate : dateMode;

    const load = useCallback(async (quiet = false) => {
        if (dateMode === "custom" && !customDate) return;
        const seq = ++seqRef.current;
        if (!quiet) setLoading(true);
        try {
            const [overview, rt, attack] = await Promise.all([
                get(`/waf/overview?date=${encodeURIComponent(dateParam)}`),
                get("/waf/realtime").catch(() => null),
                get("/waf/attack-map").catch(() => null),
            ]);
            if (seq !== seqRef.current) return;
            setData(overview || null);
            if (rt) setRealtime(rt);
            if (attack && Array.isArray(attack.countries)) {
                const values = {};
                attack.countries.forEach((c) => { values[c.code] = Number(c.blocks) || 0; });
                setMapCountries(values);
            }
            setError(null);
            setUpdatedAt(new Date());
        } catch (err) {
            if (seq !== seqRef.current) return;
            if (!quiet) setError(err.message || t("common.error"));
        } finally {
            if (seq === seqRef.current && !quiet) setLoading(false);
        }
    }, [dateMode, customDate, dateParam, t]);

    useEffect(() => { load(); }, [load]);
    // Real-time tail: poll every 10s while the tab is mounted/visible.
    useLiveRefresh(useCallback(async () => {
        try {
            const rt = await get("/waf/realtime");
            if (rt) setRealtime(rt);
        } catch (e) { /* keep the last series on a transient failure */ }
    }, []), 10000);

    const trend = useMemo(() => ((data && data.trend) || []).map((p) => ({
        ts: toTs(p.time),
        total: Number(p.total) || 0,
        after: Math.max(0, (Number(p.total) || 0) - (Number(p.blocked) || 0)),
        traffic: Number(p.traffic_bytes) || 0,
        ips: Number(p.ip_count) || 0,
    })), [data]);
    const hourly = useMemo(() => ((data && data.hourly_traffic) || []).map((p) => ({
        hour: p.hour, bytes: Number(p.bytes) || 0,
    })), [data]);
    const hourlyTotal = hourly.reduce((sum, p) => sum + p.bytes, 0);
    const clients = (data && data.clients) || [];
    const statusCodes = (data && data.status_codes) || [];
    const ranking = (data && data.blocked_ranking) || [];
    const prevLabel = dateMode === "yesterday" ? t("waf.comparedToDayBefore") : t("waf.comparedToYesterday");

    const dateTabs = (
        <div className="waf-subtabs" role="tablist" aria-label={t("waf.selectDate")}>
            <button type="button" role="tab" aria-selected={dateMode === "yesterday"}
                className={dateMode === "yesterday" ? "active" : ""}
                onClick={() => setDateMode("yesterday")}>{t("waf.yesterday")}</button>
            <button type="button" role="tab" aria-selected={dateMode === "today"}
                className={dateMode === "today" ? "active" : ""}
                onClick={() => setDateMode("today")}>{t("waf.today")}</button>
            <button type="button" role="tab" aria-selected={dateMode === "custom"}
                className={dateMode === "custom" ? "active" : ""}
                onClick={() => setDateMode("custom")}>{t("waf.selectDate")}</button>
        </div>
    );

    return (
        <div style={{display: "flex", flexDirection: "column", gap: 16}}>
            <section className="glass-card waf-card">
                <div className="waf-toolbar" style={{marginBottom: 0}}>
                    {dateTabs}
                    {dateMode === "custom" && (
                        <DatePicker value={customDate} onChange={setCustomDate} lang={lang}
                            testId="waf-overview-date" initialSystem={calendarSystem}
                            ariaLabel={t("waf.selectDate")} />
                    )}
                    <span className="spacer waf-hint" style={{margin: 0}}>
                        {updatedAt && `${t("common.lastUpdated")} ${updatedAt.toLocaleTimeString(localeFor(lang))}`}
                    </span>
                    <button type="button" className="btn-ghost" onClick={() => load()}>
                        {t("common.reload")}
                    </button>
                </div>
            </section>

            {error && <div className="glass-card waf-error" role="alert">{error}</div>}
            {status && status.log_available === false && (
                <div className="glass-card waf-warning" role="status">{t("waf.logUnavailable")}</div>
            )}

            {loading ? <SkeletonCard lines={8} /> : !data ? (
                <div className="glass-card waf-card"><EmptyState title={t("common.noData")} /></div>
            ) : (
                <>
                    <div className="waf-grid-overview">
                        <div style={{display: "flex", flexDirection: "column", gap: 16}}>
                            <section className="glass-card waf-card" aria-label={t("waf.securityOverview")}>
                                <div className="waf-card-head">
                                    <h2>{t("waf.securityOverview")}</h2>
                                    <span className={`badge ${status && status.enabled ? "badge-success" : "badge-warning"}`}>
                                        {status && status.enabled ? t("waf.protectionActive") : t("waf.protectionOff")}
                                    </span>
                                </div>
                                <div className="waf-stat-pair">
                                    <div className="waf-stat">
                                        <div className="waf-stat-label">{t("waf.requests")}</div>
                                        <div className="waf-stat-value">{fmtNum(data.requests, lang)}</div>
                                        <Delta current={data.requests} prev={data.requests_prev}
                                            prevLabel={prevLabel} t={t} lang={lang} goodWhenUp />
                                    </div>
                                    <div className="waf-stat danger">
                                        <div className="waf-stat-label">{t("waf.maliciousRequests")}</div>
                                        <div className="waf-stat-value">{fmtNum(data.malicious, lang)}</div>
                                        <Delta current={data.malicious} prev={data.malicious_prev}
                                            prevLabel={prevLabel} t={t} lang={lang} />
                                    </div>
                                </div>
                            </section>

                            <section className="glass-card waf-card" aria-label={t("waf.realtime")}>
                                <div className="waf-card-head">
                                    <h2>{t("waf.realtime")}</h2>
                                    <span className="waf-hint" style={{margin: 0}}>{t("waf.realtimeHint")}</span>
                                </div>
                                <MiniChart title={t("waf.realtimeQps")} unit={t("waf.reqPerSec")}
                                    data={realtime && realtime.qps} color="#22C55E" lang={lang} />
                                <MiniChart title={t("waf.realtimeTraffic")} unit={t("waf.kbPerSec")}
                                    data={realtime && realtime.traffic_kbps} color="#06B6D4" lang={lang} />
                                <MiniChart title={t("waf.realtimeLatency")} unit={t("waf.ms")}
                                    data={realtime && realtime.latency_ms} color="#F59E0B" lang={lang} />
                            </section>
                        </div>

                        <div style={{display: "flex", flexDirection: "column", gap: 16}}>
                            <section className="glass-card waf-card" aria-label={t("waf.requestTrend")}>
                                <div className="waf-card-head"><h2>{t("waf.requestTrend")}</h2></div>
                                <div className="waf-legend">
                                    {[
                                        [t("waf.totalRequests"), "#22C55E"],
                                        [t("waf.afterFiltering"), "#94A3B8"],
                                        [t("waf.traffic"), "#06B6D4"],
                                        [t("waf.ipCount"), "#10B981"],
                                    ].map(([label, color]) => (
                                        <span key={label} className="waf-legend-item">
                                            <span className="waf-legend-dot" style={{background: color}} />{label}
                                        </span>
                                    ))}
                                </div>
                                {trend.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                                    <ResponsiveContainer width="100%" height={260}>
                                        <ComposedChart data={trend} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                            <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]}
                                                tickFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang), {hour: "2-digit", minute: "2-digit"})}
                                                tickLine={false} axisLine={false} tick={AXIS_TICK} minTickGap={60} />
                                            <YAxis yAxisId="count" width={44} tickLine={false} axisLine={false}
                                                tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                                            <YAxis yAxisId="bytes" orientation="right" width={52} tickLine={false}
                                                axisLine={false} tick={AXIS_TICK}
                                                tickFormatter={(v) => fmtBytesSafe(v, t, lang)} />
                                            <Tooltip contentStyle={TOOLTIP_STYLE}
                                                labelFormatter={(ts) => new Date(ts * 1000).toLocaleTimeString(localeFor(lang))}
                                                formatter={(v, name) => [name === t("waf.traffic") ? fmtBytesSafe(v, t, lang) : formatNumber(v, lang), name]} />
                                            <Line yAxisId="count" type="monotone" dataKey="total" name={t("waf.totalRequests")}
                                                stroke="#22C55E" strokeWidth={2} dot={false} isAnimationActive={false} />
                                            <Line yAxisId="count" type="monotone" dataKey="after" name={t("waf.afterFiltering")}
                                                stroke="#94A3B8" strokeWidth={2} dot={false} isAnimationActive={false} />
                                            <Line yAxisId="bytes" type="monotone" dataKey="traffic" name={t("waf.traffic")}
                                                stroke="#06B6D4" strokeWidth={2} dot={false} isAnimationActive={false} />
                                            <Line yAxisId="count" type="monotone" dataKey="ips" name={t("waf.ipCount")}
                                                stroke="#10B981" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                )}
                            </section>

                            <section className="glass-card waf-card" aria-label={t("waf.accessBlockMap")}>
                                <div className="waf-card-head">
                                    <h2>{t("waf.accessBlockMap")}</h2>
                                    <button type="button" className="waf-link-btn" onClick={() => gotoTab("report")}>
                                        {t("waf.viewBlockReport")}
                                    </button>
                                </div>
                                <div className="waf-grid-map waf-grid-map-inner">
                                    <WorldMap values={mapCountries} lang={lang} t={t} />
                                    <div>
                                        <div className="waf-card-head">
                                            <h2 style={{fontSize: 14}}>{t("waf.blockedRanking")}</h2>
                                            <span className="waf-hint" style={{margin: 0}}>{t("waf.top10")}</span>
                                        </div>
                                        {ranking.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                                            <div className="waf-table-wrap">
                                                <table>
                                                    <thead>
                                                        <tr>
                                                            <th>{t("waf.reqIp")}</th>
                                                            <th>{t("waf.blocks")}</th>
                                                            <th>{t("waf.traffic")}</th>
                                                            <th>{t("waf.country")}</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {ranking.slice(0, 10).map((row, i) => (
                                                            <tr key={`${row.ip}-${i}`}>
                                                                <td className="waf-mono">{row.ip}</td>
                                                                <td>{fmtNum(row.blocks, lang)}</td>
                                                                <td>{fmtBytesSafe(row.traffic_bytes, t, lang)}</td>
                                                                <td>{countryName(row.country_code, lang)}</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </section>
                        </div>
                    </div>

                    <div className="waf-grid-3">
                        <section className="glass-card waf-card" aria-label={t("waf.hourlyTraffic")}>
                            <div className="waf-card-head">
                                <h2>{t("waf.hourlyTraffic")}</h2>
                                <span className="waf-hint" style={{margin: 0}}>
                                    {t("waf.totalTraffic")} {fmtBytesSafe(hourlyTotal, t, lang)}
                                </span>
                            </div>
                            {hourly.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                                <ResponsiveContainer width="100%" height={220}>
                                    <BarChart data={hourly} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                        <XAxis dataKey="hour" tickLine={false} axisLine={false} tick={AXIS_TICK}
                                            tickFormatter={(h) => formatNumber(h, lang)} />
                                        <YAxis width={52} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                            tickFormatter={(v) => fmtBytesSafe(v, t, lang)} />
                                        <Tooltip contentStyle={TOOLTIP_STYLE}
                                            formatter={(v) => [fmtBytesSafe(v, t, lang), t("waf.traffic")]} />
                                        <Bar dataKey="bytes" name={t("waf.traffic")} fill="#06B6D4" isAnimationActive={false} />
                                    </BarChart>
                                </ResponsiveContainer>
                            )}
                        </section>

                        <section className="glass-card waf-card" aria-label={t("waf.clientDistribution")}>
                            <div className="waf-card-head"><h2>{t("waf.clientDistribution")}</h2></div>
                            {clients.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                                <>
                                    <ResponsiveContainer width="100%" height={180}>
                                        <PieChart>
                                            <Pie data={clients} dataKey="count" nameKey="name"
                                                innerRadius={48} outerRadius={78} isAnimationActive={false}>
                                                {clients.map((c, i) => (
                                                    <Cell key={c.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                                                ))}
                                            </Pie>
                                            <Tooltip contentStyle={TOOLTIP_STYLE}
                                                formatter={(v, name) => [formatNumber(v, lang), name]} />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="waf-legend">
                                        {clients.map((c, i) => (
                                            <span key={c.name} className="waf-legend-item">
                                                <span className="waf-legend-dot"
                                                    style={{background: CHART_COLORS[i % CHART_COLORS.length]}} />
                                                {c.name}: {fmtNum(c.count, lang)}
                                            </span>
                                        ))}
                                    </div>
                                </>
                            )}
                        </section>

                        <section className="glass-card waf-card" aria-label={t("waf.statusCodeDistribution")}>
                            <div className="waf-card-head">
                                <h2>{t("waf.statusCodeDistribution")}</h2>
                                <span className="waf-hint" style={{margin: 0}}>{t("waf.sortedByCount")}</span>
                            </div>
                            {statusCodes.length === 0 ? <EmptyState title={t("common.noData")} /> : (
                                <ResponsiveContainer width="100%" height={220}>
                                    <BarChart data={statusCodes} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                        <XAxis dataKey="code" tickLine={false} axisLine={false} tick={AXIS_TICK} />
                                        <YAxis width={44} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                            tickFormatter={(v) => formatNumber(v, lang)} />
                                        <Tooltip contentStyle={TOOLTIP_STYLE}
                                            formatter={(v) => [formatNumber(v, lang), t("waf.requests")]} />
                                        <Bar dataKey="count" name={t("waf.requests")} isAnimationActive={false}>
                                            {statusCodes.map((s, i) => (
                                                <Cell key={s.code} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                                            ))}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            )}
                        </section>
                    </div>
                </>
            )}
        </div>
    );
}
