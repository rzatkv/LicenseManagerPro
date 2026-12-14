"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
    ResponsiveContainer,
    LineChart, Line,
    AreaChart, Area,
    XAxis, YAxis, CartesianGrid, Tooltip, Brush,
} from "recharts";
import {get, post, put} from "../utils/api";
import {getCurrentRole} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {formatDateTimeInSystem, formatDayShortInSystem, formatNumber, localeFor} from "../utils/format";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import DatePicker from "../components/DatePicker";
import EmptyState from "../components/EmptyState";
import {SkeletonCard} from "../components/Skeleton";
import "../styles/Monitor.css";

/**
 * System Monitor page (monitor round): aaPanel-style resource history —
 * load average, CPU %, memory %, disk I/O (KB/s + IOPS), network I/O
 * per interface and swap %, over Yesterday / Today / Last 7 days /
 * Custom ranges (one shared range state; the tabs render on every
 * chart card like aaPanel and stay in sync). The top bar carries the
 * monitoring on/off toggle, the retention ("days to save") setting,
 * the stored data size and clear-data — main-admin only, matching the
 * server-side rule; everyone else with monitor:read sees the status
 * read-only. Today auto-refreshes every 60s (useLiveRefresh pauses
 * while the tab is hidden).
 */

const AXIS_TICK = {fontSize: 11, fill: "var(--muted)"};
const TOOLTIP_STYLE = {
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    color: "var(--text)",
    fontSize: 12,
    padding: "8px 12px",
};
const COLORS = {
    load1: "#6D5DF6", load5: "#06B6D4", load15: "#F59E0B",
    cpu: "#6D5DF6", memory: "#10B981", swap: "#F59E0B",
    diskRead: "#06B6D4", diskWrite: "#EC4899",
    iopsRead: "#F59E0B", iopsWrite: "#F43F5E",
    netUp: "#10B981", netDown: "#6D5DF6",
};
const RANGES = ["yesterday", "today", "last7", "custom"];
const DAY = 86400;

/** Local-midnight unix seconds for the day containing `date`. */
function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
}

/** Gregorian ISO day (YYYY-MM-DD, local) for the DatePicker values. */
function isoDay(unixSeconds) {
    const d = new Date(unixSeconds * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** [from, to] unix seconds for a range tab (custom uses the picked days). */
function rangeBounds(range, custom) {
    const now = Math.floor(Date.now() / 1000);
    const todayStart = startOfDay(new Date());
    if (range === "yesterday") return [todayStart - DAY, todayStart];
    if (range === "last7") return [todayStart - 6 * DAY, now];
    if (range === "custom" && custom && custom.from && custom.to) {
        const from = Math.floor(new Date(`${custom.from}T00:00:00`).getTime() / 1000);
        const to = Math.floor(new Date(`${custom.to}T23:59:59`).getTime() / 1000);
        if (Number.isFinite(from) && Number.isFinite(to) && to > from) return [from, to];
    }
    return [todayStart, now];
}

/**
 * Bucket-average the series down to at most `max` points for rendering
 * (a 7-day 1-minute series is ~10k points × 6 charts — recharts would
 * crawl). Values are averaged, the timestamp is the bucket's first.
 */
function downsample(points, max = 600) {
    if (points.length <= max) return points;
    const size = Math.ceil(points.length / max);
    const out = [];
    for (let i = 0; i < points.length; i += size) {
        const chunk = points.slice(i, i + size);
        const avg = (key) => chunk.reduce((sum, p) => sum + (Number(p[key]) || 0), 0) / chunk.length;
        const network = {};
        const names = new Set();
        chunk.forEach((p) => Object.keys(p.network || {}).forEach((n) => names.add(n)));
        names.forEach((name) => {
            network[name] = {
                up_kbps: chunk.reduce((s, p) => s + (Number(p.network && p.network[name] && p.network[name].up_kbps) || 0), 0) / chunk.length,
                down_kbps: chunk.reduce((s, p) => s + (Number(p.network && p.network[name] && p.network[name].down_kbps) || 0), 0) / chunk.length,
            };
        });
        out.push({
            ts: chunk[0].ts,
            load1: avg("load1"), load5: avg("load5"), load15: avg("load15"),
            cpu_percent: avg("cpu_percent"), memory_percent: avg("memory_percent"),
            swap_percent: avg("swap_percent"),
            disk_read_kbps: avg("disk_read_kbps"), disk_write_kbps: avg("disk_write_kbps"),
            disk_read_iops: avg("disk_read_iops"), disk_write_iops: avg("disk_write_iops"),
            network,
        });
    }
    return out;
}

/** Human-readable byte size with localized unit + digits. */
function formatBytes(bytes, t, lang) {
    const units = ["monitor.unitByte", "monitor.unitKB", "monitor.unitMB", "monitor.unitGB", "monitor.unitTB"];
    let value = Number(bytes) || 0;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    const text = value.toLocaleString(localeFor(lang), {maximumFractionDigits: unit === 0 ? 0 : 2});
    return `${text} ${t(units[unit])}`;
}

function Monitor() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const isMainAdmin = getCurrentRole() === "admin";

    const [status, setStatus] = useState(null);
    const [points, setPoints] = useState([]);
    const [interfaces, setInterfaces] = useState([]);
    const [range, setRange] = useState("today");
    const [custom, setCustom] = useState(null); // {from, to} ISO days
    const [iface, setIface] = useState("all");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [retention, setRetention] = useState("");
    const [saving, setSaving] = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [customOpen, setCustomOpen] = useState(false);
    const [customDraft, setCustomDraft] = useState({from: "", to: ""});
    const seqRef = useRef(0);

    // Bounds are state, recomputed on every load: the Today (and
    // Last-7-days) window must grow with the clock, or the 60s
    // auto-refresh would keep fetching up to the mount-time `to` and
    // new samples would fall outside the chart domain.
    const [bounds, setBounds] = useState(() => rangeBounds("today", null));
    const rangeRef = useRef(range);
    rangeRef.current = range;
    const customRef = useRef(custom);
    customRef.current = custom;

    const load = useCallback(async (quiet = false) => {
        const seq = ++seqRef.current;
        const [from, to] = rangeBounds(rangeRef.current, customRef.current);
        setBounds([from, to]);
        if (!quiet) setLoading(true);
        try {
            const [st, history] = await Promise.all([
                get("/monitor/status"),
                get(`/monitor/history?from=${from}&to=${to}`),
            ]);
            if (seq !== seqRef.current) return; // a newer load won
            setStatus(st || null);
            if (st && st.retention_days != null) setRetention(String(st.retention_days));
            setPoints(history && Array.isArray(history.points) ? history.points : []);
            const names = (history && history.interfaces) || (st && st.interfaces) || [];
            setInterfaces(Array.isArray(names) ? names : []);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            if (!quiet) setError(err.message || t("common.error"));
        } finally {
            if (seq === seqRef.current && !quiet) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load, range, custom]);
    // Live tail: only the Today range grows; the hook pauses while the
    // tab is hidden and ticks once when it becomes visible again.
    useLiveRefresh(useCallback(() => {
        if (range === "today") return load(true);
        return undefined;
    }, [range, load]));

    // Keep the interface selector valid when the list changes.
    useEffect(() => {
        if (iface !== "all" && interfaces.length > 0 && !interfaces.includes(iface)) setIface("all");
    }, [interfaces, iface]);

    const rows = useMemo(() => downsample(points).map((p) => {
        let up = 0;
        let down = 0;
        const net = p.network || {};
        if (iface === "all") {
            Object.values(net).forEach((v) => {
                up += Number(v && v.up_kbps) || 0;
                down += Number(v && v.down_kbps) || 0;
            });
        } else if (net[iface]) {
            up = Number(net[iface].up_kbps) || 0;
            down = Number(net[iface].down_kbps) || 0;
        }
        return {...p, net_up_kbps: up, net_down_kbps: down};
    }), [points, iface]);

    const spanDays = (bounds[1] - bounds[0]) / DAY;
    const tickTime = useCallback((ts) => {
        const d = new Date(ts * 1000);
        if (spanDays > 2) return formatDayShortInSystem(d, calendarSystem, lang);
        return d.toLocaleTimeString(localeFor(lang), {hour: "2-digit", minute: "2-digit"});
    }, [spanDays, calendarSystem, lang]);

    const formatValue = useCallback((value) => (
        (Number(value) || 0).toLocaleString(localeFor(lang), {maximumFractionDigits: 2})
    ), [lang]);

    /** Tooltip: formatted time (panel calendar) + values with units. */
    const renderTooltip = useCallback(({active, payload, label, units}) => {
        if (!active || !payload || payload.length === 0) return null;
        return (
            <div style={TOOLTIP_STYLE} dir={lang === "fa" ? "rtl" : "ltr"}>
                <div className="monitor-tooltip-time">
                    {formatDateTimeInSystem(new Date(label * 1000), calendarSystem, lang)}
                </div>
                {payload.map((entry) => (
                    <div key={entry.dataKey} className="monitor-tooltip-row">
                        <span className="monitor-legend-dot" style={{background: entry.color || entry.stroke}} />
                        <span>{entry.name}: </span>
                        <strong>{formatValue(entry.value)}{units && units[entry.dataKey] ? ` ${units[entry.dataKey]}` : ""}</strong>
                    </div>
                ))}
            </div>
        );
    }, [calendarSystem, lang, formatValue]);

    const pickRange = (next) => {
        if (next === "custom") {
            const [from, to] = bounds;
            setCustomDraft(custom || {from: isoDay(from), to: isoDay(to)});
            setCustomOpen(true);
            return;
        }
        setRange(next);
    };

    const applyCustom = (e) => {
        e.preventDefault();
        if (!customDraft.from || !customDraft.to || customDraft.from > customDraft.to) {
            toast.error(t("monitor.customInvalid"));
            return;
        }
        setCustom({...customDraft});
        setRange("custom");
        setCustomOpen(false);
    };

    const saveSettings = async (payload) => {
        setSaving(true);
        try {
            const st = await put("/monitor/settings", payload);
            if (st) {
                setStatus(st);
                if (st.retention_days != null) setRetention(String(st.retention_days));
            }
            toast.success(t("monitor.settingsSaved"));
            load(true);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const applyRetention = () => {
        const days = Number(retention);
        if (!Number.isInteger(days) || days < 1) {
            toast.error(t("monitor.retentionInvalid"));
            return;
        }
        saveSettings({retention_days: days});
    };

    const clearData = async () => {
        setConfirmClear(false);
        setSaving(true);
        try {
            await post("/monitor/clear", {});
            toast.success(t("monitor.cleared"));
            await load(true);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const rangeTabs = (
        <div className="monitor-range-tabs" role="tablist" aria-label={t("monitor.title")}>
            {RANGES.map((r) => (
                <button
                    key={r}
                    type="button"
                    role="tab"
                    aria-selected={range === r}
                    className={range === r ? "active" : ""}
                    onClick={() => pickRange(r)}
                >
                    {t(`monitor.${r === "last7" ? "last7Days" : r}`)}
                </button>
            ))}
        </div>
    );

    const legend = (items) => (
        <div className="monitor-legend">
            {items.map((item) => (
                <span key={item.label} className="monitor-legend-item">
                    <span className="monitor-legend-dot" style={{background: item.color}} />
                    {item.label}
                </span>
            ))}
        </div>
    );

    const xAxis = (
        <XAxis
            type="number"
            dataKey="ts"
            domain={[bounds[0], bounds[1]]}
            tickFormatter={tickTime}
            tickLine={false}
            axisLine={false}
            tick={AXIS_TICK}
            minTickGap={70}
        />
    );

    // aaPanel-style zoom slider under every chart (Reza's screenshot).
    const zoomBrush = (
        <Brush dataKey="ts" height={22} travellerWidth={8}
            stroke="var(--primary, #7c6cf0)" fill="transparent"
            tickFormatter={tickTime} />
    );

    const chartCard = ({title, legendItems, extra, children, className}) => (
        <section className={`glass-card monitor-chart-card${className ? ` ${className}` : ""}`} aria-label={title}>
            <div className="monitor-chart-head">
                <h2>{title}</h2>
                {extra}
                {rangeTabs}
            </div>
            {legendItems && legend(legendItems)}
            {children}
        </section>
    );

    const percentChart = (dataKey, name, color) => (
        <ResponsiveContainer width="100%" height={248}>
            <AreaChart data={rows} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                {xAxis}
                <YAxis domain={[0, 100]} width={40} tickLine={false} axisLine={false} tick={AXIS_TICK}
                    tickFormatter={(v) => formatValue(v)} />
                <Tooltip content={renderTooltip} units={{[dataKey]: t("monitor.percent")}} />
                <Area type="monotone" dataKey={dataKey} name={name} stroke={color} fill={color}
                    fillOpacity={0.18} strokeWidth={2} dot={false} isAnimationActive={false} />
                {zoomBrush}
            </AreaChart>
        </ResponsiveContainer>
    );

    const hasData = rows.length > 0;

    return (
        <div className="monitor-container page-enter">
            <h1 className="gradient-text">{t("monitor.title")}</h1>

            <section className="glass-card monitor-topbar" aria-label={t("monitor.title")}>
                <div className="monitor-topbar-item">
                    <span className="monitor-topbar-label">{t("monitor.monitoring")}</span>
                    {isMainAdmin ? (
                        <button
                            type="button"
                            role="switch"
                            aria-checked={!!(status && status.enabled)}
                            aria-label={t("monitor.monitoring")}
                            className={`monitor-switch${status && status.enabled ? " on" : ""}`}
                            disabled={!status || saving}
                            onClick={() => status && saveSettings({enabled: !status.enabled})}
                        >
                            <span className="monitor-switch-knob" />
                        </button>
                    ) : (
                        <span className={`badge ${status && status.enabled ? "badge-success" : "badge-warning"}`}>
                            {status && status.enabled ? t("monitor.enabled") : t("monitor.disabled")}
                        </span>
                    )}
                    {isMainAdmin && status && (
                        <span className="monitor-topbar-state">
                            {status.enabled ? t("monitor.enabled") : t("monitor.disabled")}
                        </span>
                    )}
                </div>

                <div className="monitor-topbar-item">
                    <label className="monitor-topbar-label" htmlFor="monitor-retention">{t("monitor.daysToSave")}</label>
                    {isMainAdmin ? (
                        <>
                            <input
                                id="monitor-retention"
                                type="number"
                                min="1"
                                dir="ltr"
                                className="monitor-retention-input"
                                value={retention}
                                disabled={!status || saving}
                                onChange={(e) => setRetention(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter") applyRetention(); }}
                            />
                            <button type="button" disabled={!status || saving} onClick={applyRetention}>
                                {t("monitor.apply")}
                            </button>
                        </>
                    ) : (
                        <strong>{status ? formatNumber(status.retention_days, lang) : "—"}</strong>
                    )}
                </div>

                <div className="monitor-topbar-item">
                    <span className="monitor-topbar-label">{t("monitor.dataSize")}</span>
                    <strong>{status ? formatBytes(status.data_size_bytes, t, lang) : "—"}</strong>
                    {status && status.sample_count != null && (
                        <span className="monitor-topbar-state">
                            ({formatNumber(status.sample_count, lang)} {t("monitor.samples")})
                        </span>
                    )}
                </div>

                {isMainAdmin && (
                    <div className="monitor-topbar-item monitor-topbar-clear">
                        <button type="button" className="btn-danger" disabled={!status || saving}
                            onClick={() => setConfirmClear(true)}>
                            {t("monitor.clearData")}
                        </button>
                    </div>
                )}
            </section>

            {status && !status.enabled && (
                <div className="glass-card monitor-disabled-note" role="status">{t("monitor.disabledHint")}</div>
            )}
            {error && <div className="glass-card monitor-error" role="alert">{error}</div>}

            {loading ? (
                <SkeletonCard lines={6} />
            ) : !hasData ? (
                <div className="glass-card monitor-empty">
                    <EmptyState title={t("monitor.empty")} />
                    <div className="monitor-empty-tabs">{rangeTabs}</div>
                </div>
            ) : (
                <>
                    {chartCard({
                        title: t("monitor.loadAverage"),
                        legendItems: [
                            {label: t("monitor.load1"), color: COLORS.load1},
                            {label: t("monitor.load5"), color: COLORS.load5},
                            {label: t("monitor.load15"), color: COLORS.load15},
                        ],
                        children: (
                            <ResponsiveContainer width="100%" height={268}>
                                <LineChart data={rows} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                    {xAxis}
                                    <YAxis domain={[0, "auto"]} width={40} tickLine={false} axisLine={false}
                                        tick={AXIS_TICK} tickFormatter={(v) => formatValue(v)} />
                                    <Tooltip content={renderTooltip} units={{}} />
                                    <Line type="monotone" dataKey="load1" name={t("monitor.load1")}
                                        stroke={COLORS.load1} strokeWidth={2} dot={false} isAnimationActive={false} />
                                    <Line type="monotone" dataKey="load5" name={t("monitor.load5")}
                                        stroke={COLORS.load5} strokeWidth={2} dot={false} isAnimationActive={false} />
                                    <Line type="monotone" dataKey="load15" name={t("monitor.load15")}
                                        stroke={COLORS.load15} strokeWidth={2} dot={false} isAnimationActive={false} />
                                    {zoomBrush}
                                </LineChart>
                            </ResponsiveContainer>
                        ),
                    })}

                    <div className="monitor-chart-row">
                        {chartCard({
                            title: t("monitor.cpu"),
                            legendItems: [{label: `${t("monitor.cpu")} (${t("monitor.percent")})`, color: COLORS.cpu}],
                            children: percentChart("cpu_percent", t("monitor.cpu"), COLORS.cpu),
                        })}
                        {chartCard({
                            title: t("monitor.memory"),
                            legendItems: [{label: `${t("monitor.memory")} (${t("monitor.percent")})`, color: COLORS.memory}],
                            children: percentChart("memory_percent", t("monitor.memory"), COLORS.memory),
                        })}
                    </div>

                    {chartCard({
                        title: t("monitor.diskIo"),
                        legendItems: [
                            {label: `${t("monitor.read")} (${t("monitor.kbps")})`, color: COLORS.diskRead},
                            {label: `${t("monitor.write")} (${t("monitor.kbps")})`, color: COLORS.diskWrite},
                            {label: `${t("monitor.read")} (${t("monitor.iops")})`, color: COLORS.iopsRead},
                            {label: `${t("monitor.write")} (${t("monitor.iops")})`, color: COLORS.iopsWrite},
                        ],
                        children: (
                            <ResponsiveContainer width="100%" height={268}>
                                <LineChart data={rows} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                    {xAxis}
                                    <YAxis yAxisId="kbps" orientation="left" domain={[0, "auto"]} width={52}
                                        tickLine={false} axisLine={false} tick={AXIS_TICK}
                                        tickFormatter={(v) => formatValue(v)}
                                        label={{value: t("monitor.kbps"), angle: -90, position: "insideLeft", fill: "var(--muted)", fontSize: 11}} />
                                    <YAxis yAxisId="iops" orientation="right" domain={[0, "auto"]} width={52}
                                        tickLine={false} axisLine={false} tick={AXIS_TICK}
                                        tickFormatter={(v) => formatValue(v)}
                                        label={{value: t("monitor.iops"), angle: 90, position: "insideRight", fill: "var(--muted)", fontSize: 11}} />
                                    <Tooltip content={renderTooltip} units={{
                                        disk_read_kbps: t("monitor.kbps"), disk_write_kbps: t("monitor.kbps"),
                                        disk_read_iops: t("monitor.iops"), disk_write_iops: t("monitor.iops"),
                                    }} />
                                    <Line yAxisId="kbps" type="monotone" dataKey="disk_read_kbps"
                                        name={`${t("monitor.read")} (${t("monitor.kbps")})`}
                                        stroke={COLORS.diskRead} strokeWidth={2} dot={false} isAnimationActive={false} />
                                    <Line yAxisId="kbps" type="monotone" dataKey="disk_write_kbps"
                                        name={`${t("monitor.write")} (${t("monitor.kbps")})`}
                                        stroke={COLORS.diskWrite} strokeWidth={2} dot={false} isAnimationActive={false} />
                                    <Line yAxisId="iops" type="monotone" dataKey="disk_read_iops"
                                        name={`${t("monitor.read")} (${t("monitor.iops")})`}
                                        stroke={COLORS.iopsRead} strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                                    <Line yAxisId="iops" type="monotone" dataKey="disk_write_iops"
                                        name={`${t("monitor.write")} (${t("monitor.iops")})`}
                                        stroke={COLORS.iopsWrite} strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                                    {zoomBrush}
                                </LineChart>
                            </ResponsiveContainer>
                        ),
                    })}

                    {chartCard({
                        title: t("monitor.networkIo"),
                        legendItems: [
                            {label: `${t("monitor.upstream")} (${t("monitor.kbps")})`, color: COLORS.netUp},
                            {label: `${t("monitor.downstream")} (${t("monitor.kbps")})`, color: COLORS.netDown},
                        ],
                        extra: (
                            <label className="monitor-iface-select">
                                <span>{t("monitor.interface")}</span>
                                <select value={iface} onChange={(e) => setIface(e.target.value)}>
                                    <option value="all">{t("monitor.allInterfaces")}</option>
                                    {interfaces.map((name) => (
                                        <option key={name} value={name}>{name}</option>
                                    ))}
                                </select>
                            </label>
                        ),
                        children: (
                            <ResponsiveContainer width="100%" height={268}>
                                <AreaChart data={rows} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                    {xAxis}
                                    <YAxis domain={[0, "auto"]} width={52} tickLine={false} axisLine={false}
                                        tick={AXIS_TICK} tickFormatter={(v) => formatValue(v)}
                                        label={{value: t("monitor.kbps"), angle: -90, position: "insideLeft", fill: "var(--muted)", fontSize: 11}} />
                                    <Tooltip content={renderTooltip} units={{
                                        net_up_kbps: t("monitor.kbps"), net_down_kbps: t("monitor.kbps"),
                                    }} />
                                    <Area type="monotone" dataKey="net_up_kbps" name={t("monitor.upstream")}
                                        stroke={COLORS.netUp} fill={COLORS.netUp} fillOpacity={0.18}
                                        strokeWidth={2} dot={false} isAnimationActive={false} />
                                    <Area type="monotone" dataKey="net_down_kbps" name={t("monitor.downstream")}
                                        stroke={COLORS.netDown} fill={COLORS.netDown} fillOpacity={0.18}
                                        strokeWidth={2} dot={false} isAnimationActive={false} />
                                    {zoomBrush}
                                </AreaChart>
                            </ResponsiveContainer>
                        ),
                    })}

                    {chartCard({
                        title: t("monitor.swap"),
                        legendItems: [{label: `${t("monitor.swap")} (${t("monitor.percent")})`, color: COLORS.swap}],
                        children: percentChart("swap_percent", t("monitor.swap"), COLORS.swap),
                    })}
                </>
            )}

            <Modal open={customOpen} title={t("monitor.customTitle")} onClose={() => setCustomOpen(false)}>
                <form className="monitor-custom-form" onSubmit={applyCustom}>
                    <label>
                        {t("monitor.fromDate")}
                        <DatePicker
                            value={customDraft.from}
                            onChange={(value) => setCustomDraft((d) => ({...d, from: value}))}
                            lang={lang}
                            testId="monitor-custom-from"
                            initialSystem={calendarSystem}
                            ariaLabel={t("monitor.fromDate")}
                        />
                    </label>
                    <label>
                        {t("monitor.toDate")}
                        <DatePicker
                            value={customDraft.to}
                            onChange={(value) => setCustomDraft((d) => ({...d, to: value}))}
                            lang={lang}
                            testId="monitor-custom-to"
                            initialSystem={calendarSystem}
                            ariaLabel={t("monitor.toDate")}
                        />
                    </label>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setCustomOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit">{t("monitor.apply")}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={confirmClear}
                title={t("monitor.clearData")}
                message={t("monitor.clearConfirm")}
                confirmLabel={t("monitor.clearData")}
                onConfirm={clearData}
                onCancel={() => setConfirmClear(false)}
            />
        </div>
    );
}

export default Monitor;
