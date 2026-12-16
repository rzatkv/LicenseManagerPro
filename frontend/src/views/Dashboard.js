"use client";
import React, {useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {motion, useReducedMotion} from "framer-motion";
import {
    ResponsiveContainer,
    LineChart as RLineChart, Line,
    AreaChart as RAreaChart, Area,
    BarChart as RBarChart, Bar,
    PieChart as RPieChart, Pie, Cell,
    ComposedChart,
    XAxis, YAxis, CartesianGrid, Tooltip,
} from "recharts";
import {
    Boxes, Webhook, Server, Send,
    Users, UserPlus, Package,
    Sparkles, Zap, MessageSquare, Settings as SettingsIcon, SlidersHorizontal,
    GripVertical, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Check, X, BookOpen,
    Newspaper, ExternalLink, LayoutDashboard, ShoppingCart, Ticket,
    MessagesSquare, UserRound, Clock3, CircleDollarSign, Plus,
    HeartPulse, Globe, Landmark, ListTodo, Shuffle, Banknote,
    CheckCircle2, TriangleAlert, Trash2, MessageSquarePlus, UsersRound,
} from "lucide-react";
import {DEMO_MODE} from "../config";
import {APP_VERSION} from "../version";
import {get, put, post, del} from "../utils/api";
import {getCurrentUser, hasPermission} from "../utils/auth";
import {refreshCurrentUser} from "../utils/auth";
import {formatDateInSystem, formatDateTimeInSystem, formatDayShortInSystem, formatNumber} from "../utils/format";
import {localizeDigits} from "../utils/calendar";
import {useCalendarSystem} from "../calendarSystem";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import LiveIndicator from "../components/LiveIndicator";
import {SkeletonCard} from "../components/Skeleton";
import Modal from "../components/Modal";
import "../styles/Dashboard.css";

// v3.0.6 (security, L10): news items come from news.json, which is
// operator-controlled — but a javascript: (or data:) link would execute
// on click if it ever slipped in. Only http(s) links are rendered.
const isSafeHttpUrl = (url) =>
    typeof url === "string" && /^(https?:\/\/)/i.test(url.trim());

// v3.0.3: chart height per widget size — S/M/L must render visibly
// different chart sizes, not just different frame widths. Recharts
// draws into a ResponsiveContainer with an explicit pixel height per
// size (v3.0.4), so the svg's rendered height grows with the size at
// every viewport, including 360px.
const AXIS_TICK = {fontSize: 11, fill: "var(--muted)"};
const TOOLTIP_STYLE = {background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, color: "var(--text)", fontSize: 12};
const CHART_HEIGHT = {S: 150, M: 200, L: 280};
// v3.0.10: webhook chart height per size — the widget took no size
// prop and rendered a fixed 150px chart, so S/M/L changed nothing
// below 1024px and M/L were identical at 1024px (measured).
const WEBHOOK_HEIGHT = {S: 110, M: 150, L: 200};

/** Chart header: icon + centered title. With `action` (v3.0.6, the widget
 * collapse button) the header becomes the same 1fr/auto/1fr grid the
 * Services header already uses, so the title stays centered and the
 * action sits at the end — never overlapping the title.
 * v3.0.12: the title text lives in its own `.chart-title-label` span:
 * a bare text node inside the inline-flex title became one anonymous
 * flex item that never wrapped, and the old `auto` centre column sized
 * to max-content, so long Persian titles overflowed the card and
 * clipped at the edge in RTL. The centre column is minmax(0, auto)
 * now and the third column has a 70px floor (refresh 32 + collapse 32
 * + 6 gap), so the action always fits its track instead of spilling
 * over the title; the label wraps to at most two lines (ellipsis +
 * full text in the `title` attribute past that). */
function ChartTitle({icon, title, action}) {
    const label = typeof title === "string" ? title : "";
    return (
        <h3 className={`chart-title-with-action${action ? "" : " chart-title-no-action"}`}>
            <span className="chart-title-text">
                {icon ? <span className="chart-title-icon">{icon}</span> : null}
                <span className="chart-title-label" title={label || undefined}>{title}</span>
            </span>
            {action ? <span className="chart-title-action">{action}</span> : null}
        </h3>
    );
}

/** Webhook delivery stats widget (v2.3, Recharts line variant v3.0.4):
 * overall success rate + a row per event; the "line" type draws the
 * per-event success rate as a line chart instead of bars. */
function WebhookStatsWidget({stats, title, t, lang, size = "M", type = "bar", icon, action}) {
    const height = WEBHOOK_HEIGHT[size] || 150;
    if (!stats) return (
        <div className="chart-card">
            <ChartTitle icon={icon} title={title} action={action} />
            <p className="dashboard-empty">—</p>
        </div>
    );
    const events = Object.entries(stats.by_event || {}).sort((a, b) => b[1].total - a[1].total);
    const pctText = (v) => lang === "fa" ? `${formatNumber(v, lang)}٪` : `${formatNumber(v, lang)}%`;
    const eventLabel = (event) => {
        const key = String(event).replace(/^license\./, "");
        const label = t(`dashboard.webhookEvent.${key}`);
        return label === `dashboard.webhookEvent.${key}` ? t("dashboard.webhookEvent.unknown") : label;
    };
    const lineData = events.map(([event, e]) => ({
        event: eventLabel(event),
        pct: e.total ? Math.round((100 * e.success) / e.total) : 100,
    }));
    return (
        <div className="chart-card">
            <ChartTitle icon={icon} title={title} action={action} />
            <div className="webhook-rate">
                <span className="webhook-rate-value">{pctText(stats.success_rate)}</span>
                <span className="webhook-rate-label">{t("dashboard.webhookSuccessRate")}</span>
            </div>
            <p className="webhook-totals">
                <Check size={12} /> {formatNumber(stats.success, lang)} {t("dashboard.webhookSuccess")}
                {" · "}
                <X size={12} /> {formatNumber(stats.failed, lang)} {t("dashboard.webhookFailed")}
                {" · "}
                {formatNumber(stats.total, lang)} {t("dashboard.webhookTotal")}
            </p>
            {type === "line" ? (
                <ResponsiveContainer width="100%" height={height}>
                    <RLineChart data={lineData} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="event" interval={0} tickLine={false} axisLine={false} tick={{fontSize: 9, fill: "var(--muted)"}} />
                        <YAxis domain={[0, 100]} width={36} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => pctText(v)} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => [pctText(v), t("dashboard.webhookSuccessRate")]} />
                        <Line type="monotone" dataKey="pct" stroke="var(--accent)" strokeWidth={2} dot={{r: 3, fill: "var(--accent)"}} />
                    </RLineChart>
                </ResponsiveContainer>
            ) : (
                <ResponsiveContainer width="100%" height={height}>
                    <RBarChart data={lineData} layout="vertical" margin={{top: 4, right: 12, bottom: 4, left: 4}}>
                        <XAxis type="number" domain={[0, 100]} hide />
                        <YAxis type="category" dataKey="event" width={150} tickLine={false} axisLine={false}
                            tick={{fontSize: 10, fill: "var(--text)"}} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => [pctText(v), t("dashboard.webhookSuccessRate")]} />
                        <Bar dataKey="pct" radius={[0, 4, 4, 0]}>
                            {lineData.map((d) => (
                                <Cell key={d.event} fill={d.pct >= 90 ? "var(--success)" : d.pct >= 70 ? "var(--accent)" : "var(--danger)"} />
                            ))}
                        </Bar>
                    </RBarChart>
                </ResponsiveContainer>
            )}
        </div>
    );
}

/** Sending activity chart (v3.0, Recharts v3.0.4): per-day sent (green)
 * + failed (red) bars / lines / areas for one channel (or all). */
function SendingChart({series, title, t, lang, size = "M", type = "bar", icon, action}) {
    const height = CHART_HEIGHT[size] || 200;
    const total = series.reduce((a, d) => a + d.sent + d.failed, 0);
    const interval = Math.max(0, Math.ceil(series.length / 7) - 1);
    return (
        <div className="chart-card chart-card-wide">
            <ChartTitle icon={icon} title={title} action={action} />
            {total === 0 ? <p className="dashboard-empty">{t("dashboard.sendingNoData")}</p> : (
                <ResponsiveContainer width="100%" height={height}>
                    {type === "line" ? (
                        <RLineChart data={series} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="date" interval={interval} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                tickFormatter={(d) => localizeDigits(String(d).slice(5), lang)} />
                            <YAxis allowDecimals={false} domain={[0, "dataMax"]} width={36} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v, name) => [formatNumber(v, lang), name]} labelFormatter={(d) => localizeDigits(d, lang)} />
                            <Line type="monotone" dataKey="sent" name={t("dashboard.sendingSent")} stroke="var(--success)" strokeWidth={2} dot={false} />
                            <Line type="monotone" dataKey="failed" name={t("dashboard.sendingFailed")} stroke="var(--danger)" strokeWidth={2} dot={false} />
                        </RLineChart>
                    ) : type === "area" ? (
                        <RAreaChart data={series} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                            <defs>
                                <linearGradient id="sending-sent-fill" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor="var(--success)" stopOpacity={0.35} />
                                    <stop offset="100%" stopColor="var(--success)" stopOpacity={0.02} />
                                </linearGradient>
                                <linearGradient id="sending-failed-fill" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor="var(--danger)" stopOpacity={0.35} />
                                    <stop offset="100%" stopColor="var(--danger)" stopOpacity={0.02} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="date" interval={interval} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                tickFormatter={(d) => localizeDigits(String(d).slice(5), lang)} />
                            <YAxis allowDecimals={false} domain={[0, "dataMax"]} width={36} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v, name) => [formatNumber(v, lang), name]} labelFormatter={(d) => localizeDigits(d, lang)} />
                            <Area type="monotone" dataKey="sent" name={t("dashboard.sendingSent")} stroke="var(--success)" strokeWidth={2} fill="url(#sending-sent-fill)" dot={false} />
                            <Area type="monotone" dataKey="failed" name={t("dashboard.sendingFailed")} stroke="var(--danger)" strokeWidth={2} fill="url(#sending-failed-fill)" dot={false} />
                        </RAreaChart>
                    ) : (
                        <RBarChart data={series} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="date" interval={interval} tickLine={false} axisLine={false} tick={AXIS_TICK}
                                tickFormatter={(d) => localizeDigits(String(d).slice(5), lang)} />
                            <YAxis allowDecimals={false} domain={[0, "dataMax"]} width={36} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v, name) => [formatNumber(v, lang), name]} labelFormatter={(d) => localizeDigits(d, lang)} />
                            <Bar dataKey="sent" name={t("dashboard.sendingSent")} fill="var(--success)" radius={[3, 3, 0, 0]} maxBarSize={14} />
                            <Bar dataKey="failed" name={t("dashboard.sendingFailed")} fill="var(--danger)" radius={[3, 3, 0, 0]} maxBarSize={14} />
                        </RBarChart>
                    )}
                </ResponsiveContainer>
            )}
            <p className="chart-legend-line">
                <span className="legend-dot" style={{background: "var(--success)"}} /> {t("dashboard.sendingSent")}
                {" · "}
                <span className="legend-dot" style={{background: "var(--danger)"}} /> {t("dashboard.sendingFailed")}
            </p>
        </div>
    );
}

// --- Customizable dashboard widgets (v2.3, extended v3.0) -----------------
// v3.0.3: the dashboard is ONE single page — the tab strip is gone
// (user decision, 2026-11-26). Every block renders on the page in
// layout.order, in one unified grid (the summary renders above it,
// pinned, full-width, always open).
const WIDGET_IDS = ["webhooks", "services", "sending"];
// v3.0.11: EVERY dashboard block except the summary is a real widget
// now — the 8 sections join the same unified layout.order, the same
// S/M/L grid, the same ↑/↓/←/→ reorder and the same per-widget refresh
// as the chart widgets. The v3.0.4/v3.0.5 claim that sections "never
// get the full widget S/M/L width" is REVERSED by the user (2026-11-28):
// the 4 table sections were dry empty tables, stuck mid-page, never
// resizable and not movable — so they become widgets in the current
// glass style (not a copy of the WHMCS screenshot he sent). The
// summary stays pinned at the top, full-width, always open, with NO
// size / reorder / refresh / collapse controls (v3.0.10 rule stands;
// its density control stays as-is).
const SECTION_IDS = ["summary", "actions", "highlights", "news", "recentUsers"];
const ALL_BLOCK_IDS = ["summary", "actions", "highlights", "news", "webhooks", "services", "sending", "recentUsers"];
const SECTION_SIZES = ["compact", "normal", "roomy"];
const DEFAULT_SECTION_SIZES = {summary: "normal", actions: "normal", highlights: "normal", news: "normal", recentUsers: "normal"};
// v3.0.11: default S/M/L per block — tables need width (expiring and
// recentLicenses default L = full row; recentApiKeys/recentUsers M),
// the highlights slider and quick actions read best full-width (L),
// news M. The user can change any of them in Customize.
const DEFAULT_BLOCK_SIZES = {webhooks: "M", services: "M", sending: "M", actions: "M", highlights: "M", news: "M", recentUsers: "L"};
// v3.0.4: Grafana-style chart types per widget (Recharts supports them
// all). Services is status cards, not a chart — no type switcher there.
const CHART_TYPES = {
    webhooks: ["bar", "line"],
    sending: ["bar", "line", "area"],
};
const DEFAULT_TYPES = {webhooks: "bar", sending: "bar"};
const DEFAULT_LAYOUT = {
    order: [...ALL_BLOCK_IDS],
    sizes: {...DEFAULT_BLOCK_SIZES},
    ranges: {sending: 14},
    hidden: {},
    types: {...DEFAULT_TYPES},
    // v3.0.5: bounded section density (compact/normal/roomy) — the
    // inner-spacing control that STAYS alongside S/M/L in v3.0.11
    // (density changes padding/row height, S/M/L changes the grid
    // footprint; both persist per admin).
    sectionSizes: {...DEFAULT_SECTION_SIZES},
    // v3.0.6: collapsed widgets (id -> true) — a folded widget shows
    // only its header in place; expanded is the default (no key).
    collapsed: {},
};
// v3.0.4: the layout is PER ADMIN (same pattern as the per-admin theme
// in theme.js). The old browser-global key leaked one admin's layout
// into the next admin on the same browser; the key is now per user id
// and the backend is re-consulted on every auth change.
const LAYOUT_KEY_PREFIX = "lmp-dashboard-layout";
const LEGACY_LAYOUT_KEY = "lmp-dashboard-layout";
const RANGE_OPTIONS = [7, 14, 30, 90];
const SERVICE_REFRESH_SECONDS = 300;

function layoutKeyFor(userId) {
    return userId != null ? `${LAYOUT_KEY_PREFIX}-${userId}` : LEGACY_LAYOUT_KEY;
}

/** Keep only the known, well-formed parts of a stored layout (unknown
 * widget ids, sizes, ranges and chart types fall back to defaults, so
 * a saved layout from an older version keeps working). */
function normalizeLayout(saved) {
    if (!saved || !Array.isArray(saved.order)) return null;
    const types = {...DEFAULT_TYPES};
    for (const [id, ty] of Object.entries(saved.types || {})) {
        if (CHART_TYPES[id] && CHART_TYPES[id].includes(ty)) types[id] = ty;
    }
    // v3.0.5: bounded section density — unknown ids/values fall back to
    // normal, so layouts saved before v3.0.5 keep working unchanged.
    const sectionSizes = {...DEFAULT_SECTION_SIZES};
    for (const [id, sz] of Object.entries(saved.sectionSizes || {})) {
        if (SECTION_IDS.includes(id) && SECTION_SIZES.includes(sz)) sectionSizes[id] = sz;
    }
    // v3.0.6: collapsed widgets — unknown ids are dropped, non-boolean
    // values ignored, so layouts saved before v3.0.6 keep working.
    // v3.0.9: sections collapse too — the same filter covers them.
    // v3.0.10: the SUMMARY section never collapses — a stale
    // collapsed.summary=true from v3.0.9 is dropped here on load and
    // never re-saved, so the summary is always expanded.
    const collapsed = {};
    for (const [id, v] of Object.entries(saved.collapsed || {})) {
        if (id === "summary") continue;
        if ((WIDGET_IDS.includes(id) || SECTION_IDS.includes(id)) && v === true) collapsed[id] = true;
    }
    // v3.0.11: the order holds ALL 16 blocks now. Layouts saved before
    // v3.0.11 hold only the 8 chart widgets — the sections are appended
    // in their current fixed order (summary first, pinned at the top
    // of the page), so an old layout loads as the full order with no
    // crash and no visible change. Unknown ids are dropped.
    const order = [...new Set(saved.order)].filter((id) => ALL_BLOCK_IDS.includes(id));
    for (const id of ALL_BLOCK_IDS) if (!order.includes(id)) order.push(id);
    const pinnedOrder = ["summary", ...order.filter((id) => id !== "summary")];
    // v3.0.11: S/M/L covers every block now (sections join the same
    // map); unknown ids/values fall back to the per-block defaults.
    const sizes = {...DEFAULT_BLOCK_SIZES};
    for (const [id, sz] of Object.entries(saved.sizes || {})) {
        if (ALL_BLOCK_IDS.includes(id) && ["S", "M", "L"].includes(sz)) sizes[id] = sz;
    }
    return {
        order: pinnedOrder,
        sizes,
        ranges: {sending: (saved.ranges && saved.ranges.sending) || DEFAULT_LAYOUT.ranges.sending},
        hidden: {...(saved.hidden || {})},
        types,
        sectionSizes,
        collapsed,
    };
}

function readLayout(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        return normalizeLayout(JSON.parse(raw));
    } catch (e) {
        return null;
    }
}

// v3.0.4: one lucide icon per dashboard element (the single icon
// source on this page). Stroke-based, currentColor, 24px outline.
const WIDGET_ICONS = {
    webhooks: <Webhook size={16} />,
    services: <Server size={16} />,
    sending: <Send size={16} />,
};
const SUMMARY_ICONS = [
    <ShoppingCart key="orders" size={20} />,
    <Ticket key="tickets" size={20} />,
    <Users key="customers" size={20} />,
    <Package key="products" size={20} />,
];
const SECTION_ICONS = {
    recentUsers: <Users size={16} />,
    news: <Newspaper size={16} />,
};

function Dashboard() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const reduceMotion = useReducedMotion();
    const [summary, setSummary] = useState(null);
    const [users, setUsers] = useState([]);
    const [webhookStats, setWebhookStats] = useState(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    // Live auto-refresh (v3.0.11): time of the last successful fetchAll.
    const [lastUpdated, setLastUpdated] = useState(null);
    const [slide, setSlide] = useState(0);
    const [paused, setPaused] = useState(false);
    // Panel news (v3.0.5): items from GET /api/news (the repo-root
    // news.json). Never breaks the dashboard when the call fails.
    const [newsItems, setNewsItems] = useState([]);
    // v3.0.37: the news widget must not show "no news" while the
    // fetch is still in flight — the initial [] rendered the empty
    // state on every slow load (the transient 0-items-on-reload seen
    // once in v3.0.34: the grid renders as soon as the mock data
    // lands, while the GitHub news fetch can still be pending for
    // seconds). Loading shows a loading line; the empty state only
    // shows once the fetch has settled with zero items.
    const [newsLoading, setNewsLoading] = useState(true);
    // Customizable widgets (v2.3): order, size (S/M/L), chart range,
    // chart type and visibility persist per user (localStorage first,
    // backend too).
    const [layout, setLayout] = useState(() => readLayout(layoutKeyFor(getCurrentUser()?.id)) || DEFAULT_LAYOUT);
    const layoutKeyRef = useRef(layoutKeyFor(getCurrentUser()?.id));
    // v3.0.24 drag-and-drop state (hooks must sit above the early
    // returns with the rest of the state): draggingId is the block
    // being dragged; dragOver is the drop target + insertion side.
    const [draggingId, setDraggingId] = useState(null);
    const [dragOver, setDragOver] = useState(null);
    const dragOverRef = useRef(null);
    // The element the mouse was pressed on when the current drag
    // gesture began (see onDragStart below for why a ref is needed).
    const dragOriginRef = useRef(null);
    // v3.0.24 (touch): the live touch-drag session, if any — Pointer
    // Events, because HTML5 drag-and-drop never fires on touch
    // screens. The session lives in a ref (no re-render per move);
    // draggingId/dragOver state are reused, so the dragged card fades
    // and the insertion line shows exactly as for a mouse drag.
    const touchDragRef = useRef(null);
    // Same guard as the theme provider: the mount-time PUT must stay
    // silent until the server layout for THIS user has loaded, or it
    // would clobber the server layout with local defaults.
    const layoutServerReadyRef = useRef(false);
    const [customizing, setCustomizing] = useState(false);
    const [gearOpen, setGearOpen] = useState(false);
    // Dariush widgets (Reza 2026-12-16): full-width widget grid in
    // his WHMCS Dariush design — NO shortcuts/system-info side
    // column (deleted on his correction; widgets only). Per-card
    // collapse + hide (close tool, restored from the gear modal),
    // each widget lazy-fetches its own real data with a catch and
    // hides itself when its permission/data source is unavailable.
    const [dariushCollapsed, setDariushCollapsed] = useState({});
    const [dariushHidden, setDariushHidden] = useState(() => {
        try { return JSON.parse(localStorage.getItem(`lmp-dariush-hidden-${getCurrentUser()?.id}`) || "{}") || {}; }
        catch (e) { return {}; }
    });
    useEffect(() => {
        try { localStorage.setItem(`lmp-dariush-hidden-${getCurrentUser()?.id}`, JSON.stringify(dariushHidden)); } catch (e) {}
    }, [dariushHidden]);
    const [overviewPeriod, setOverviewPeriod] = useState("month");
    const [overview, setOverview] = useState(null);
    const [automation, setAutomation] = useState(null);
    const [todos, setTodos] = useState(null);
    const [todoTitle, setTodoTitle] = useState("");
    const [auditItems, setAuditItems] = useState(null);
    const [monitorLatest, setMonitorLatest] = useState(null);
    const [networkIfaces, setNetworkIfaces] = useState(null);
    const [staffAssignees, setStaffAssignees] = useState(null);
    // v3.0.11: per-widget refresh — refreshing[id] spins ONLY that
    // block's refresh icon; refreshError[id] shows a brief error state
    // on that block (cleared after 4s), never a page crash. The ref
    // guards double-clicks without re-creating the refresh callback.
    const [refreshing, setRefreshing] = useState({});
    const [refreshError, setRefreshError] = useState({});
    const refreshingRef = useRef({});
    // Service status (v3.0): lazy, non-blocking — fetched once on mount,
    // never before the dashboard renders (v3.0.3: no tabs, so the fetch
    // is no longer tied to opening a Services tab).
    const [serviceStatus, setServiceStatus] = useState(null);
    const [serviceLoading, setServiceLoading] = useState(false);
    const [serviceCheckedAt, setServiceCheckedAt] = useState(null);
    const [serviceCountdown, setServiceCountdown] = useState(SERVICE_REFRESH_SECONDS);
    // IPPanel SMS balance (v3.0): same lazy pattern — fetched only on
    // the Services tab, never blocks the dashboard render. The backend
    // caches the credit ~5 minutes; refresh=true forces a live call.
    const [smsBalance, setSmsBalance] = useState(null);
    const [smsBalanceLoading, setSmsBalanceLoading] = useState(false);
    // Sending charts (v3.0): lazy too — fetched only on the Sending tab.
    const [sendingStats, setSendingStats] = useState(null);
    const [sendingLoading, setSendingLoading] = useState(false);
    const [sendingChannel, setSendingChannel] = useState("total");
    const router = useRouter();

    const isVisible = (id) => !layout.hidden[id];
    // v3.0.11: the unified grid list — every visible non-summary
    // block in layout.order (chart widgets AND sections). The summary
    // is pinned above the grid and never appears here.
    const gridBlocks = useMemo(() => layout.order.filter((id) =>
        id !== "summary" && !layout.hidden[id]
        // Recent users reads GET /users (users:write): without the
        // permission the block would only ever show its empty state.
        && (id !== "recentUsers" || hasPermission("users:write"))), [layout]);

    // Load the logged-in admin's layout on mount and whenever the auth
    // state changes (login as another admin, logout): the local
    // per-user cache paints first, the backend is the source of truth.
    // A second admin on the same browser never inherits the first
    // one's layout, and a logged-out dashboard resets to defaults.
    const syncLayoutFromServer = useCallback(async () => {
        let user = getCurrentUser();
        if (user && user.id == null) {
            // Repair a cached user left without an id by a login whose
            // /users/me call failed: without an id the per-admin keys
            // collapse to the shared legacy key and the backend PUTs
            // are gated off, so per-admin storage silently stops.
            await refreshCurrentUser();
            user = getCurrentUser();
        }
        const key = layoutKeyFor(user?.id);
        layoutKeyRef.current = key;
        layoutServerReadyRef.current = false;
        if (!user || user.id == null) {
            setLayout(DEFAULT_LAYOUT);
            layoutServerReadyRef.current = true;
            return;
        }
        const local = readLayout(key);
        if (local) setLayout(local);
        try {
            const data = await get("/users/me/preferences");
            const saved = normalizeLayout(data && data.preferences && data.preferences.dashboard);
            if (saved) setLayout(saved);
        } catch (e) {
            // Offline / backend down: keep the local cache.
        }
        layoutServerReadyRef.current = true;
        // The old browser-global key is retired (v3.0.4: per-admin
        // layouts); drop it once so a second admin on this browser
        // never inherits it.
        try { localStorage.removeItem(LEGACY_LAYOUT_KEY); } catch (e) {}
    }, []);
    useEffect(() => {
        syncLayoutFromServer();
        window.addEventListener("lmp-auth-change", syncLayoutFromServer);
        return () => window.removeEventListener("lmp-auth-change", syncLayoutFromServer);
    }, [syncLayoutFromServer]);

    // Persist every layout change (local per-user key + backend,
    // fire-and-forget). The backend PUT stays silent until the server
    // layout for this user has loaded (see layoutServerReadyRef).
    useEffect(() => {
        try { localStorage.setItem(layoutKeyRef.current, JSON.stringify(layout)); } catch (e) {}
        if (layoutServerReadyRef.current && getCurrentUser() && getCurrentUser().id != null) {
            put("/users/me/preferences", {key: "dashboard", value: layout}).catch(() => {});
        }
    }, [layout]);

    // Service status: fetch on demand (tab opens or manual re-check).
    // v3.0.11: returns false on failure and, in quiet mode, skips the
    // global toast — the per-widget refresh shows the error on the
    // block instead.
    const fetchServiceStatus = useCallback(async ({quiet = false} = {}) => {
        setServiceLoading(true);
        try {
            const data = await get("/system/service-status");
            setServiceStatus(Array.isArray(data.services) ? data.services : []);
            setServiceCheckedAt(data.checked_at || new Date().toISOString());
            setServiceCountdown(SERVICE_REFRESH_SECONDS);
            return true;
        } catch (err) {
            setServiceStatus([]);
            if (!quiet) toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setServiceLoading(false);
        }
    }, [toast, t]);
    useEffect(() => {
        if (serviceStatus === null) fetchServiceStatus();
    }, [serviceStatus, fetchServiceStatus]);
    // SMS balance: fetch on demand with the service status (same trigger
    // as the service status); a failed fetch degrades to the
    // "unavailable" state instead of spinning forever.
    const fetchSmsBalance = useCallback(async (refresh = false) => {
        setSmsBalanceLoading(true);
        try {
            const data = await get(refresh ? "/sms/balance?refresh=1" : "/sms/balance");
            setSmsBalance(data || {available: false, error: "unavailable"});
        } catch (err) {
            setSmsBalance({available: false, error: "unavailable"});
        } finally {
            setSmsBalanceLoading(false);
        }
    }, []);
    useEffect(() => {
        if (smsBalance === null) fetchSmsBalance();
    }, [smsBalance, fetchSmsBalance]);
    // Auto-refresh every 5 minutes while the dashboard is mounted, with
    // a visible countdown; the page never waits for a check. The SMS
    // balance refreshes on the same tick (the backend caches the credit
    // ~5 minutes, so this costs no extra live call).
    useEffect(() => {
        const id = setInterval(() => {
            setServiceCountdown((c) => {
                if (c <= 1) {
                    fetchServiceStatus();
                    fetchSmsBalance();
                    return SERVICE_REFRESH_SECONDS;
                }
                return c - 1;
            });
        }, 1000);
        return () => clearInterval(id);
    }, [fetchServiceStatus, fetchSmsBalance]);

    // Sending stats: fetch on mount and whenever the range changes (the
    // channel switch is client-side only). v3.0.11: extracted to a
    // callback so the per-widget refresh button can re-fetch it;
    // returns false on failure so refreshBlock can show the block
    // error state.
    const fetchSendingStats = useCallback(async () => {
        setSendingLoading(true);
        try {
            const d = await get(`/system/sending-stats?days=${layout.ranges.sending}`);
            setSendingStats(d && d.series ? d.series : null);
            return true;
        } catch (e) {
            setSendingStats(null);
            return false;
        } finally {
            setSendingLoading(false);
        }
    }, [layout.ranges.sending]);
    useEffect(() => { fetchSendingStats(); }, [fetchSendingStats]);

    const slides = useMemo(() => [
        // v3.0.5: slide 1 renders the CURRENT version from the shared
        // constant (frontend/src/version.js) — the old hard-coded
        // "New in v2.3" text in the translation string could never go
        // stale again; the {version} placeholder is filled here.
        {title: t("dashboard.slide1Title").replace("{version}", APP_VERSION), text: t("dashboard.slide1Text").replace("{version}", APP_VERSION)},
        {title: t("dashboard.slide2Title"), text: t("dashboard.slide2Text")},
        {title: t("dashboard.slide3Title"), text: t("dashboard.slide3Text")},
    ], [t]);

    useEffect(() => {
        if (paused) return;
        const id = setInterval(() => setSlide((s) => (s + 1) % slides.length), 5000);
        return () => clearInterval(id);
    }, [paused, slides.length]);

    // v3.0.11: quiet mode is the per-widget refresh path — it reloads
    // the same data without the page-level skeleton and without the
    // global error toast; the caller shows the error on the block
    // instead (refreshBlock rethrows). A 401 still navigates away.
    const fetchAll = useCallback(async ({quiet = false} = {}) => {
        if (!quiet) setLoading(true);
        try {
            const [summaryData, usersData, webhookData] = await Promise.all([
                get("/dashboard/summary"),
                // GET /users needs users:write, which no built-in
                // non-admin role holds — unguarded, it 403'd the
                // whole dashboard for manager/support/viewer
                // (audit 2026-12-16). Only fetch it with the
                // permission, and never let it sink the page.
                hasPermission("users:write") ? get("/users").catch(() => []) : Promise.resolve([]),
                get("/dashboard/webhook-stats").catch(() => null),
            ]);
            setSummary(summaryData && typeof summaryData === "object" ? summaryData : {usersCount: 0, productsCount: 0});
            setUsers(Array.isArray(usersData) ? usersData : []);
            setWebhookStats(webhookData);
            setError("");
            setLastUpdated(new Date());
        } catch (err) {
            if (err.status === 401) { router.push("/admin/login"); return; }
            if (quiet) throw err;
            setError(err.message || t("common.failedFetch"));
            toast.error(err.message || t("common.failedFetch"));
        } finally {
            if (!quiet) setLoading(false);
        }
    }, [router, t, toast]);

    useEffect(() => { fetchAll(); }, [fetchAll]);

    // Dariush widgets: lazy, permission-gated, each with its own
    // catch — a 403/failure hides that one widget (false sentinel),
    // never the dashboard. Summary-driven widgets (billing,
    // support, client activity) need no extra fetch.
    const fetchDariush = useCallback(async () => {
        const jobs = [
            get("/dashboard/automation")
                .then((d) => setAutomation(d && Array.isArray(d.metrics) ? d : false))
                .catch(() => setAutomation(false)),
            get("/todos")
                .then((d) => setTodos(Array.isArray(d) ? d : false))
                .catch(() => setTodos(false)),
        ];
        if (hasPermission("audit:read")) {
            jobs.push(get("/audit-logs?limit=10")
                .then((d) => setAuditItems(Array.isArray(d) ? d : (Array.isArray(d?.items) ? d.items : false)))
                .catch(() => setAuditItems(false)));
        }
        if (hasPermission("monitor:read")) {
            jobs.push(get("/monitor/status")
                .then((d) => setMonitorLatest(d?.latest || false))
                .catch(() => setMonitorLatest(false)));
        }
        if (hasPermission("network:read")) {
            jobs.push(get("/network/interfaces")
                .then((d) => setNetworkIfaces(Array.isArray(d?.interfaces) ? d.interfaces : false))
                .catch(() => setNetworkIfaces(false)));
        }
        if (!hasPermission("users:write") && hasPermission("tickets:read")) {
            jobs.push(get("/tickets/assignees")
                .then((d) => setStaffAssignees(Array.isArray(d) ? d : false))
                .catch(() => setStaffAssignees(false)));
        }
        await Promise.all(jobs);
    }, []);
    useEffect(() => { fetchDariush(); }, [fetchDariush]);
    const fetchOverview = useCallback(async (period) => {
        try {
            const d = await get(`/dashboard/overview?period=${period}`);
            setOverview(d && Array.isArray(d.points) ? d : false);
        } catch (e) {
            setOverview(false);
        }
    }, []);
    useEffect(() => { fetchOverview(overviewPeriod); }, [fetchOverview, overviewPeriod]);

    // Live auto-refresh (v3.0.11): re-run fetchAll quietly every 60s
    // while the dashboard is mounted; pauses while the tab is hidden.
    // fetchAll({quiet: true}) never shows a skeleton, never toasts on a
    // failed tick, and never touches modals, filters or layout state.
    useLiveRefresh(() => fetchAll({quiet: true}));

    // Panel news (v3.0.5): in demo mode the live news.json is read
    // straight from GitHub, so editing the file publishes news to demo
    // users too; any failure falls back to the mock (seeded items that
    // mirror the file). The real backend reads the same file from the
    // repo root. News must never break the dashboard.
    // v3.0.11: extracted to a callback so the per-widget refresh
    // button can re-fetch it.
    // 403 root fix (2026-12-12): the demo fetch used to try the GitHub
    // API contents route FIRST — one anonymous call (60/hour per IP)
    // per dashboard load, and the API route is also what the server's
    // repair/update checks use, so the shared IP hit the quota and
    // everything 403d. The browser NEVER calls the GitHub API host now:
    // demo mode reads the raw route only (quota-free; a few minutes
    // of raw caching is acceptable for news), and the live panel
    // reads GET /news from its own backend (which itself fetches raw
    // first, cached, with the local file as fallback).
    const fetchNews = useCallback(async () => {
        setNewsLoading(true);
        try {
            if (DEMO_MODE) {
                try {
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 4000);
                    const res = await fetch("https://raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/news.json", {
                        signal: ctrl.signal,
                        cache: "no-store",
                    });
                    clearTimeout(timer);
                    if (res.ok) {
                        const data = await res.json();
                        if (data && Array.isArray(data.items)) { setNewsItems(data.items); return; }
                    }
                } catch (e) { /* raw route failed, then the mock */ }
            }
            try {
                const data = await get("/news");
                if (data && Array.isArray(data.items)) setNewsItems(data.items);
            } catch (e) { /* news must never break the dashboard */ }
        } finally {
            setNewsLoading(false);
        }
    }, []);
    useEffect(() => { fetchNews(); }, [fetchNews]);

    // v3.0.19: widget list caps are admin settings (Settings ->
    // Widget settings) — the news widget renders EXACTLY
    // widgetNewsVisible items (v3.0.19 fix: it used to render all
    // items and only cap the height, so short items 3-4 peeked into
    // view while scrolling); every other list widget renders in full
    // and its height is capped by measured rows, the rest scrolling
    // inside the widget. Site-wide, so every admin sees the same
    // caps. Defaults 2 / 5 when the setting is missing (old
    // installs, old demo data); out-of-range values are clamped.
    const [widgetNewsVisible, setWidgetNewsVisible] = useState(2);
    const [widgetListRows, setWidgetListRows] = useState(5);
    useEffect(() => {
        (async () => {
            try {
                const s = await get("/settings");
                const n = parseInt(s?.widget_news_visible, 10);
                if (Number.isFinite(n)) setWidgetNewsVisible(Math.min(10, Math.max(1, n)));
                const m = parseInt(s?.widget_list_rows, 10);
                if (Number.isFinite(m)) setWidgetListRows(Math.min(20, Math.max(1, m)));
            } catch (e) { /* caps stay at the defaults */ }
        })();
    }, []);

    // v3.0.11: per-widget refresh — one block's icon spins while its
    // data reloads; only that block's icon, never the page skeleton.
    // In demo mode the mock returns the same static data, so refresh
    // spins and re-renders with unchanged data (honest: the mock has
    // no live data to change). Highlights/actions have no data source —
    // the button spins briefly and settles. Errors show on the block
    // only, never as a page crash or a global toast.
    const refreshBlock = useCallback(async (id) => {
        if (refreshingRef.current[id]) return;
        refreshingRef.current[id] = true;
        setRefreshing((p) => ({...p, [id]: true}));
        setRefreshError((p) => ({...p, [id]: ""}));
        try {
            if (id === "services") {
                const ok = await fetchServiceStatus({quiet: true});
                await fetchSmsBalance(true);
                if (!ok) throw new Error(t("common.failedFetch"));
            } else if (id === "sending") {
                const ok = await fetchSendingStats();
                if (!ok) throw new Error(t("common.failedFetch"));
            } else if (id === "news") {
                await fetchNews();
            } else if (id === "highlights" || id === "actions") {
                await new Promise((r) => setTimeout(r, 600));
            } else {
                await fetchAll({quiet: true});
            }
        } catch (e) {
            setRefreshError((p) => ({...p, [id]: e.message || t("common.failedFetch")}));
            setTimeout(() => setRefreshError((p) => ({...p, [id]: ""})), 4000);
        } finally {
            refreshingRef.current[id] = false;
            setRefreshing((p) => ({...p, [id]: false}));
        }
    }, [fetchServiceStatus, fetchSmsBalance, fetchSendingStats, fetchNews, fetchAll, t]);

    // The refresh button itself: visible always (not only in customize
    // mode), next to the collapse chevron in every non-summary block
    // header. data-refresh-block is the verify script's hook.
    const refreshBtnFor = (id) => (
        <button
            type="button"
            className={`widget-refresh-btn${refreshing[id] ? " spinning" : ""}`}
            aria-label={t("dashboard.refresh")}
            title={t("dashboard.refresh")}
            data-refresh-block={id}
            disabled={!!refreshing[id]}
            onClick={() => refreshBlock(id)}
        >
            <RefreshCw size={16} />
        </button>
    );

    const recentUsers = [...(Array.isArray(users) ? users : [])].sort((a, b) => (b.id || 0) - (a.id || 0));

    // v3.0.19: cap the TABLE list heights by MEASURED rows. The cap
    // is a COUNT (M table rows); rows have different heights across
    // languages, densities and sizes, so no fixed pixel cap can show
    // exactly M — the cap is measured instead: the container's
    // max-height is set to the exact distance from its top to the
    // bottom of the Mth row (rects, so gaps, padding and borders are
    // included for free; + scrollTop so a scrolled list still measures
    // its content height). Fewer rows than the cap: no cap at all, the
    // widget ends after its content. The news widget is NOT capped
    // here any more — it renders exactly widgetNewsVisible items
    // (slice in the render below), so there is nothing to scroll.
    // Re-applied after every render that changes the lists, the caps,
    // the layout (collapse/size/density/order), the language — and on
    // resize.
    const applyListCaps = useCallback(() => {
        const capList = (container, items, count) => {
            if (!container || !items || items.length === 0) return;
            if (items.length > count) {
                const top = container.getBoundingClientRect().top;
                const bottom = items[Math.min(count, items.length) - 1].getBoundingClientRect().bottom;
                container.style.maxHeight = `${Math.max(0, bottom - top + container.scrollTop)}px`;
                container.style.overflowY = "auto";
            } else {
                container.style.maxHeight = "";
                container.style.overflowY = "";
            }
        };
        for (const id of ["recentUsers"]) {
            const wrap = document.querySelector(`[data-block="${id}"] .table-wrap`);
            if (!wrap) continue;
            capList(wrap, wrap.querySelectorAll("table.rich-table tbody tr"), widgetListRows);
        }
    }, [widgetListRows]);
    useLayoutEffect(() => { applyListCaps(); }, [applyListCaps, newsItems, recentUsers, layout, lang]);
    useEffect(() => {
        window.addEventListener("resize", applyListCaps);
        return () => window.removeEventListener("resize", applyListCaps);
    }, [applyListCaps]);

    if (error && !summary) {
        return (
            <div className="dashboard-container page-enter">
                <div className="glass-card error-boundary">
                    <h1 className="gradient-text">{t("common.errorTitle")}</h1>
                    <p style={{color: "var(--muted)"}}>{error}</p>
                    <button onClick={fetchAll}>{t("common.retry")}</button>
                </div>
            </div>
        );
    }

    if (loading || !summary) {
        return (
            <div className="dashboard-container page-enter">
                <h1 className="gradient-text">{t("dashboard.title")}</h1>
                <SkeletonCard lines={2} />
                {isVisible("summary") && (
                <div className="dashboard-summary">
                    {[0, 1, 2, 3].map((i) => <SkeletonCard key={i} lines={2} />)}
                </div>
                )}
                <SkeletonCard lines={4} />
            </div>
        );
    }


    // Entrance animation (framer-motion, v3.0.4): cards fade/slide in
    // with a small stagger; disabled entirely when the user prefers
    // reduced motion. The old CSS stagger classes stay out of the
    // motion-wrapped elements so the two systems never fight.
    const cardMotion = (delay) => reduceMotion
        ? {}
        : {initial: {opacity: 0, y: 14}, animate: {opacity: 1, y: 0}, transition: {duration: 0.35, delay}};

    // Chart-type switcher (v3.0.4, Grafana-style): small tappable pills
    // under the chart; the choice persists per widget in the layout.
    // Services has none — it is status cards, not a chart.
    const typeControl = (id) => {
        const options = CHART_TYPES[id];
        if (!options) return null;
        const current = layout.types[id] || DEFAULT_TYPES[id];
        return (
            <div className="chart-type-row" role="group" aria-label={t("dashboard.chartType")}>
                <span className="chart-range-label">{t("dashboard.chartType")}</span>
                {options.map((ty) => (
                    <button
                        key={ty}
                        type="button"
                        className={current === ty ? "chart-type-btn active" : "chart-type-btn"}
                        aria-pressed={current === ty}
                        onClick={() => setLayout((prev) => ({...prev, types: {...prev.types, [id]: ty}}))}
                    >
                        {t(`dashboard.chartType.${ty}`)}
                    </button>
                ))}
            </div>
        );
    };

    // v3.0.5: bounded section size (density) — shown on each section while
    // customizing. Density only changes padding/row height, never the
    // section width: sections are not widgets, so they never get S/M/L.
    const sectionDensityClass = (id) => `section-density-${(layout.sectionSizes && layout.sectionSizes[id]) || "normal"}`;
    // v3.0.9: collapse for EVERY dashboard block — the same 32px
    // chevron + per-admin persisted layout.collapsed[id] the chart
    // widgets got in v3.0.6, extended to the 8 sections (summary,
    // actions, highlights, news, expiring, recent licenses/API keys/
    // users). Sections stay visibility-only for S/M/L (v3.0.4 rule);
    // collapse is separate from visibility and from size. A collapsed
    // block shows only its title row + expand chevron; the state
    // persists like any other layout field (localStorage +
    // /users/me/preferences) and survives a reload.
    // v3.0.10: the summary never collapses — isCollapsed("summary")
    // is always false even if a stale flag somehow reaches state.
    const isCollapsed = (id) => id !== "summary" && !!(layout.collapsed && layout.collapsed[id]);
    const toggleCollapse = (id) => setLayout((prev) => ({...prev, collapsed: {...(prev.collapsed || {}), [id]: !prev.collapsed[id]}}));
    const collapseBtnFor = (id, extraClass) => {
        const collapsed = isCollapsed(id);
        return (
            <button
                type="button"
                className={`widget-collapse-btn${extraClass ? ` ${extraClass}` : ""}${collapsed ? " collapsed" : ""}`}
                aria-expanded={!collapsed}
                aria-label={collapsed ? t("dashboard.expand") : t("dashboard.collapse")}
                title={collapsed ? t("dashboard.expand") : t("dashboard.collapse")}
                data-collapse-section={id}
                onClick={() => toggleCollapse(id)}
            >
                <ChevronDown size={16} />
            </button>
        );
    };
    const sectionDensityControl = (id) => {
        if (!customizing || isCollapsed(id)) return null;
        const current = (layout.sectionSizes && layout.sectionSizes[id]) || "normal";
        // v3.0.12: every body control sits in a raised card — the
        // density pills are a per-block setting, so they get one.
        // The summary never collapses, so its card stays visible;
        // for sections the caller renders this inside the
        // collapsible body, so collapsing hides it with the block.
        return (
            <div className="widget-controls-card section-density-card">
            <div className="section-density-control" role="group" aria-label={t("dashboard.sectionSize")}>
                <span className="widget-control-label">{t("dashboard.sectionSize")}</span>
                {SECTION_SIZES.map((sz) => (
                    <button
                        key={sz}
                        type="button"
                        className={current === sz ? "widget-size-btn active" : "widget-size-btn"}
                        aria-pressed={current === sz}
                        data-size-value={sz}
                        onClick={() => setLayout((prev) => ({...prev, sectionSizes: {...(prev.sectionSizes || {}), [id]: sz}}))}
                    >
                        {t(`dashboard.sectionSize${sz === "compact" ? "Compact" : sz === "roomy" ? "Roomy" : "Normal"}`)}
                    </button>
                ))}
            </div>
            </div>
        );
    };

    // v3.0.11: shared block helpers — one title, one move and one drag
    // implementation for chart widgets AND sections (they are all
    // widgets now). The summary is never passed here: it is pinned,
    // has no size/reorder/refresh/collapse controls.
    const blockTitle = (id) => {
        switch (id) {
            case "webhooks": return t("dashboard.webhookStats");
            case "services": return t("dashboard.serviceStatusTitle");
            case "sending": return t(`dashboard.sendingChannel.${sendingChannel}`);
            case "actions": return t("dashboard.quickActions");
            case "highlights": return t("dashboard.sections.highlights");
            case "news": return t("news.title");
            case "recentUsers": return t("dashboard.recentUsers");
            default: return id;
        }
    };
    // Visible non-summary blocks in grid order — the list every move
    // operates on (the summary is pinned above the grid, hidden blocks
    // are not on screen).
    const gridBlockIds = () => layout.order.filter((x) => x !== "summary" && !layout.hidden[x]);
    // Grid columns at click time (same breakpoints as Dashboard.css):
    // 1 column below 1024px, 2 at >=1024px, 3 at >=1440px.
    const gridColumns = () => (typeof window === "undefined" ? 1 : window.innerWidth >= 1440 ? 3 : window.innerWidth >= 1024 ? 2 : 1);
    // Four-directional move (v3.0.11, user 2026-11-28 09:03): ←/→ swap
    // with the adjacent block in the row, ↑/↓ with the block one row
    // above/below (offset = column count). Edge moves are no-ops; the
    // buttons disable themselves there (see moveEnabled).
    const moveBlock = (id, dir) => {
        const ids = gridBlockIds();
        const pos = ids.indexOf(id);
        if (pos < 0) return;
        const cols = gridColumns();
        let target = -1;
        if (dir === "left" && pos % cols !== 0) target = pos - 1;
        if (dir === "right" && (pos + 1) % cols !== 0 && pos + 1 < ids.length) target = pos + 1;
        if (dir === "up" && pos >= cols) target = pos - cols;
        if (dir === "down" && pos + cols < ids.length) target = pos + cols;
        if (target < 0) return;
        setLayout((prev) => {
            const order = [...prev.order];
            const a = order.indexOf(ids[pos]);
            const b = order.indexOf(ids[target]);
            if (a < 0 || b < 0) return prev;
            [order[a], order[b]] = [order[b], order[a]];
            return {...prev, order};
        });
    };
    const moveEnabled = (id, dir) => {
        const ids = gridBlockIds();
        const pos = ids.indexOf(id);
        if (pos < 0) return false;
        const cols = gridColumns();
        if (dir === "left") return pos % cols !== 0;
        if (dir === "right") return (pos + 1) % cols !== 0 && pos + 1 < ids.length;
        if (dir === "up") return pos >= cols;
        if (dir === "down") return pos + cols < ids.length;
        return false;
    };
    // v3.0.24: drag-and-drop — the widget HEADER is the drag handle,
    // always, not only in customize mode (user 2026-12-10: widgets
    // must be arrangeable with the mouse however he wants). The old
    // grip-only drag (v3.0.11) stays as an extra handle in customize
    // mode, but the header is the handle the user can actually find.
    // draggingId is the block being dragged; dragOver is the drop
    // target + insertion side ("before"/"after"). The indicator also
    // lives in a ref, so onDrop reads the position the last dragover
    // computed even if the setState re-render has not landed yet.
    // (The state hooks live with the other layout state above the
    // early returns; only the helpers sit here.)
    const setDropIndicator = (id, pos) => {
        const cur = dragOverRef.current;
        if (cur && cur.id === id && cur.pos === pos) return;
        if (!cur && !pos) return;
        dragOverRef.current = pos ? {id, pos} : null;
        setDragOver(pos ? {id, pos} : null);
    };
    // A drag may start from a widget header — the section header
    // (.block-head), a chart title (h3 inside .chart-card), the
    // services header, or the customize-mode grip — and never from a
    // button/link/input (so refresh, collapse, size, move and chart
    // controls keep working) and never from the body (so text
    // selection, chart tooltips and list scrolling are untouched).
    // The wrapper is draggable; onDragStart cancels any drag that
    // did not start in a header zone. The origin is read from a
    // mousedown ref, NOT from e.target in dragstart: Chromium fires
    // dragstart on the draggable element (the wrapper) itself, so
    // e.target there is always the wrapper and can never tell where
    // the mouse was pressed (that cancelled every header drag until
    // this was found). The mousedown that begins a drag always fires
    // first, so the ref is fresh at dragstart time; it is cleared in
    // onDragEnd/onDrop.
    const DRAG_HEADER_SELECTOR = ".block-head, .chart-card h3, .service-status-header, .widget-drag-handle";
    const isDragOrigin = (target) => {
        if (!target || !target.closest) return false;
        if (target.closest("button, a, input, select, textarea, [contenteditable]")) return false;
        return !!target.closest(DRAG_HEADER_SELECTOR);
    };
    // Insertion side from the pointer position inside the drop
    // target: the pointer's offset from the card centre decides the
    // side, on the axis it deviates most on. The inline axis is
    // flipped in RTL (inline-start is the right edge), so "before"
    // always means earlier in reading/DOM order in both directions —
    // the drop lands where the line is drawn, never mirrored.
    const dropPosition = (card, clientX, clientY) => {
        if (!card || !card.getBoundingClientRect) return null;
        const r = card.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        const rtl = (typeof window !== "undefined" && window.getComputedStyle(card).direction === "rtl");
        const fx = (clientX - r.left) / r.width;
        const fy = (clientY - r.top) / r.height;
        const inline = rtl ? 1 - fx : fx;
        const dx = (inline - 0.5) * 2;
        const dy = (fy - 0.5) * 2;
        if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "before" : "after";
        return dy < 0 ? "before" : "after";
    };
    // Shared by the mouse onDrop and the touch pointerup: move
    // `dragged` before/after `targetId` in layout.order. The guards
    // mirror onDrop (never move the pinned summary; never a self
    // drop). Persistence is unchanged: setLayout writes per-admin to
    // localStorage + PUT /users/me/preferences.
    const insertWidget = (dragged, targetId, pos) => {
        if (!dragged || !targetId || dragged === targetId || dragged === "summary") return;
        setLayout((prev) => {
            const order = prev.order.filter((x) => x !== dragged);
            const idx = order.indexOf(targetId);
            if (idx < 0) return prev;
            order.splice(pos === "after" ? idx + 1 : idx, 0, dragged);
            return {...prev, order};
        });
    };
    // Touch drag (Pointer Events) — see the onPointer* handlers in
    // blockDragProps below. A touch that never moves past this many
    // pixels is a tap, not a drag: nothing moves and the click is
    // not swallowed.
    const TOUCH_MOVE_THRESHOLD = 8;
    // The [data-block] card under a touch point, if any.
    const touchTargetAt = (clientX, clientY) => {
        if (typeof document === "undefined" || !document.elementFromPoint) return null;
        const el = document.elementFromPoint(clientX, clientY);
        return el && el.closest ? el.closest("[data-block]") : null;
    };
    const clearTouchDrag = () => {
        touchDragRef.current = null;
        setDraggingId(null);
        setDropIndicator(null, null);
        dragOriginRef.current = null;
    };
    const blockDragProps = (id) => ({
        draggable: true,
        onMouseDown: (e) => { dragOriginRef.current = e.target; },
        onDragStart: (e) => {
            if (!isDragOrigin(dragOriginRef.current)) { e.preventDefault(); dragOriginRef.current = null; return; }
            e.dataTransfer.setData("text/plain", id);
            e.dataTransfer.effectAllowed = "move";
            setDraggingId(id);
            // Drag the whole block card as the ghost image, not the
            // tiny grip (guarded: setDragImage throws in some heads).
            try {
                const card = e.currentTarget.closest("[data-block]");
                if (card) e.dataTransfer.setDragImage(card, 20, 20);
            } catch (err) { /* default ghost image */ }
        },
        onDragEnd: () => {
            setDraggingId(null);
            setDropIndicator(null, null);
            dragOriginRef.current = null;
        },
        onDragEnter: (e) => {
            e.preventDefault();
            const pos = dropPosition(e.currentTarget, e.clientX, e.clientY);
            if (pos) setDropIndicator(id, pos);
        },
        onDragOver: (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const pos = dropPosition(e.currentTarget, e.clientX, e.clientY);
            if (pos) setDropIndicator(id, pos);
        },
        onDragLeave: (e) => {
            // Only clear when the pointer really leaves the card —
            // moving between children fires dragleave too, and
            // relatedTarget inside the card means "still here".
            if (e.currentTarget.contains(e.relatedTarget)) return;
            if (dragOverRef.current && dragOverRef.current.id === id) setDropIndicator(null, null);
        },
        onDrop: (e) => {
            e.preventDefault();
            const dragged = e.dataTransfer.getData("text/plain");
            setDraggingId(null);
            setDropIndicator(null, null);
            dragOriginRef.current = null;
            if (!dragged || dragged === id || dragged === "summary") return;
            const pos = (dragOverRef.current && dragOverRef.current.id === id) ? dragOverRef.current.pos : "before";
            insertWidget(dragged, id, pos);
        },
        // --- Touch drag (Pointer Events) ---
        // HTML5 drag-and-drop never fires on touch screens, so finger
        // drags use Pointer Events. Mouse pointers are ignored here —
        // the mouse keeps its HTML5 path untouched. A drag starts only
        // from a header zone (same isDragOrigin guard as the mouse)
        // and only after the finger moves past TOUCH_MOVE_THRESHOLD.
        // While dragging, the same draggingId/dragOver state drives
        // the fade + insertion line, and the drop reuses insertWidget,
        // so a touch move persists exactly like a mouse move.
        // touch-action: none on the header (Dashboard.css) stops the
        // browser scrolling the page from the handle mid-drag; the
        // card body still scrolls normally. The compatibility click
        // after a touch drag lands on the nearest common ancestor of
        // the touchstart/touchend points (the grid/card), never on a
        // button — a drag never starts on a button — so no click
        // guard is needed and taps keep working.
        onPointerDown: (e) => {
            if (e.pointerType === "mouse") return;
            if (!isDragOrigin(e.target)) return;
            if (id === "summary") return;
            touchDragRef.current = {id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false};
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* pointer capture unsupported */ }
        },
        onPointerMove: (e) => {
            const s = touchDragRef.current;
            if (!s || s.id !== id || s.pointerId !== e.pointerId) return;
            if (!s.active) {
                if (Math.hypot(e.clientX - s.startX, e.clientY - s.startY) <= TOUCH_MOVE_THRESHOLD) return;
                s.active = true;
                setDraggingId(id);
            }
            const card = touchTargetAt(e.clientX, e.clientY);
            if (!card || card.dataset.block === id) {
                // Finger over the dragged card itself (or nowhere):
                // clear the indicator rather than pointing at ourselves.
                if (dragOverRef.current) setDropIndicator(null, null);
                return;
            }
            const pos = dropPosition(card, e.clientX, e.clientY);
            if (pos) setDropIndicator(card.dataset.block, pos);
        },
        onPointerUp: (e) => {
            const s = touchDragRef.current;
            if (!s || s.id !== id || s.pointerId !== e.pointerId) return;
            if (!s.active) { clearTouchDrag(); return; }
            // Drop where the finger lifted: prefer the live indicator,
            // recompute at the lift point if the last move left none.
            let targetId = dragOverRef.current ? dragOverRef.current.id : null;
            let pos = dragOverRef.current ? dragOverRef.current.pos : null;
            if (!targetId) {
                const card = touchTargetAt(e.clientX, e.clientY);
                if (card && card.dataset.block !== id) {
                    targetId = card.dataset.block;
                    pos = dropPosition(card, e.clientX, e.clientY) || "before";
                }
            }
            clearTouchDrag();
            if (targetId) insertWidget(id, targetId, pos || "before");
        },
        onPointerCancel: (e) => {
            const s = touchDragRef.current;
            if (!s || s.id !== id || s.pointerId !== e.pointerId) return;
            clearTouchDrag();
        },
    });
    const dragHandleProps = (id) => ({
        draggable: customizing,
        onDragStart: (e) => {
            e.dataTransfer.setData("text/plain", id);
            e.dataTransfer.effectAllowed = "move";
            // Drag the whole block card as the ghost image, not the
            // tiny grip (guarded: setDragImage throws in some heads).
            try {
                const card = e.currentTarget.closest("[data-block]");
                if (card) e.dataTransfer.setDragImage(card, 20, 20);
            } catch (err) { /* default ghost image */ }
        },
    });
    // Customize-mode controls shared by every non-summary block: the
    // S/M/L size pills + the four move buttons (← → ↑ ↓) + the drag
    // grip. Density stays as the separate inner-spacing control
    // (sectionDensityControl). data-size-block / data-move-block are
    // the verify script's hooks.
    // v3.0.12: the bar lives INSIDE the collapsible body, in its own
    // raised card — it is NOT available on a collapsed widget (user
    // 2026-11-28 12:13, reversing the v3.0.6 exception): expand the
    // widget first, then resize/move it. The caller renders this
    // inside the expanded branch / block-body only.
    const blockControls = (id) => {
        if (!customizing) return null;
        const size = layout.sizes[id] || "M";
        const dirIcon = {left: <ChevronLeft size={16} />, right: <ChevronRight size={16} />, up: <ChevronUp size={16} />, down: <ChevronDown size={16} />};
        const dirLabel = {left: t("dashboard.moveLeft"), right: t("dashboard.moveRight"), up: t("dashboard.moveUp"), down: t("dashboard.moveDown")};
        return (
            <div className="widget-controls-card widget-customize-card">
            <div className="widget-controls">
                <span className="widget-drag-handle" title={t("dashboard.customize")} data-drag-handle={id} {...dragHandleProps(id)}><GripVertical size={16} /></span>
                <span className="widget-control-group">
                    <span className="widget-control-label">{t("dashboard.size")}</span>
                    {["S", "M", "L"].map((s) => (
                        <button
                            key={s}
                            type="button"
                            className={size === s ? "widget-size-btn active" : "widget-size-btn"}
                            aria-pressed={size === s}
                            data-size-block={id}
                            data-size-value={s}
                            onClick={() => setLayout((prev) => ({...prev, sizes: {...prev.sizes, [id]: s}}))}
                        >
                            {t(`dashboard.size${s}`)}
                        </button>
                    ))}
                </span>
                <span className="widget-control-group">
                    {["left", "right", "up", "down"].map((dir) => (
                        <button
                            key={dir}
                            type="button"
                            className="widget-move-btn"
                            disabled={!moveEnabled(id, dir)}
                            onClick={() => moveBlock(id, dir)}
                            title={dirLabel[dir]}
                            aria-label={dirLabel[dir]}
                            data-move-block={id}
                            data-move-dir={dir}
                        >
                            {dirIcon[dir]}
                        </button>
                    ))}
                </span>
            </div>
            </div>
        );
    };

    // One widget card, with its own range control directly underneath the
    // chart (v3.0: per-chart ranges, independent, persisted in the layout).
    const renderWidget = (id, index) => {
        const size = layout.sizes[id] || "M";
        const chartType = layout.types[id] || DEFAULT_TYPES[id];
        // v3.0.6: collapsible widgets — each widget folds to its header
        // in place. The state lives in the layout like size/order/type,
        // so it persists per admin (localStorage + /users/me/preferences)
        // and survives a reload.
        // v3.0.12: the size/reorder bar (blockControls) and the
        // chart-type/range controls all live INSIDE the collapsible
        // body, each in a raised card — collapsing the widget hides
        // them with it. Only refresh + collapse stay in the header.
        // v3.0.9: the chevron + toggle live in the shared collapseBtnFor
        // helper above (sections use it too).
        const collapsed = isCollapsed(id);
        // v3.0.11: title, move and drag live in the shared block
        // helpers above — widgets and sections move the same way now.
        // Refresh + collapse sit together in the chart header action
        // slot (the title stays exactly centered — see
        // .chart-title-action in Dashboard.css).
        const collapseBtn = collapseBtnFor(id);
        const headerAction = (
            <span className="widget-header-actions">
                {refreshBtnFor(id)}
                {collapseBtn}
            </span>
        );
        const rangeControl = (rangeKey, options, unitKey) => (
            <div className="chart-range" role="group" aria-label={t("dashboard.range")}>
                <span className="chart-range-label">{t("dashboard.range")}</span>
                {options.map((d) => (
                    <button
                        key={d}
                        type="button"
                        className={layout.ranges[rangeKey] === d ? "chart-range-btn active" : "chart-range-btn"}
                        aria-pressed={layout.ranges[rangeKey] === d}
                        onClick={() => setLayout((prev) => ({...prev, ranges: {...prev.ranges, [rangeKey]: d}}))}
                    >
                        {formatNumber(d, lang)} {t(unitKey)}
                    </button>
                ))}
            </div>
        );
        return (
            <motion.div
                key={id}
                className={`dashboard-widget widget-size-${size.toLowerCase()}${customizing ? " widget-customizing" : ""}${collapsed ? " widget-collapsed" : ""}${draggingId === id ? " dragging" : ""}${dragOver && dragOver.id === id ? ` drop-${dragOver.pos}` : ""}`}
                data-block={id}
                {...blockDragProps(id)}
                {...cardMotion(Math.min(index * 0.05, 0.4))}
            >
                {refreshError[id] && <p className="block-refresh-error">{refreshError[id]}</p>}
                {collapsed ? (
                    <div className="widget-collapsed-head">
                        <span className="chart-title-icon">{WIDGET_ICONS[id]}</span>
                        <span className="widget-collapsed-title" title={blockTitle(id)}>{blockTitle(id)}</span>
                        {refreshBtnFor(id)}
                        {collapseBtn}
                    </div>
                ) : (
                <>
                {/* v3.0.12: customize bar inside the body — hidden while
                    collapsed; expand first, then resize/move. */}
                {blockControls(id)}
                {id === "webhooks" && (
                    <>
                        <WebhookStatsWidget stats={webhookStats} title={t("dashboard.webhookStats")} t={t} lang={lang} size={size} type={chartType} icon={WIDGET_ICONS.webhooks} action={headerAction} />
                        <div className="widget-controls-card">
                        {typeControl("webhooks")}
                        </div>
                    </>
                )}
                {/* v3.0.1: Services and Sending are real widgets now — they
                    used to be plain cards in their tabs, so Custom showed
                    no controls on those tabs at all. Same content, now
                    wrapped in the widget card with drag + size + ↑/↓. */}
                {id === "services" && (
                    <>
                    <div className="chart-card service-status-card">
                        <div className="service-status-header" title={t("dashboard.dragToMove")}>
                            <h3><span className="chart-title-icon">{WIDGET_ICONS.services}</span><span className="chart-title-label" title={t("dashboard.serviceStatusTitle")}>{t("dashboard.serviceStatusTitle")}</span></h3>
                            <div className="service-status-actions">
                                {/* v3.0.11: the Services re-check IS this widget's
                                    per-widget refresh — same handler, spinner
                                    and data-refresh-block hook as every other
                                    block (it also re-checks the SMS balance). */}
                                <button type="button" className={`btn-ghost btn-icon${refreshing[id] ? " spinning" : ""}`} aria-label={t("dashboard.refresh")} title={t("dashboard.refresh")} data-refresh-block={id} onClick={() => refreshBlock(id)} disabled={serviceLoading || !!refreshing[id]}>
                                    <RefreshCw size={16} />
                                </button>
                                {collapseBtn}
                            </div>
                        </div>
                        {serviceLoading && serviceStatus === null ? (
                            <SkeletonCard lines={5} />
                        ) : (
                            <>
                                <ul className="service-status-list">
                                    {(serviceStatus || []).map((s) => (
                                        <li key={s.key} className="service-status-row">
                                            <span className="service-status-dot" style={{background: statusDot(s.status)}} />
                                            <span className="service-status-label">{t(`dashboard.serviceLabel.${s.key}`) === `dashboard.serviceLabel.${s.key}` ? s.label : t(`dashboard.serviceLabel.${s.key}`)}</span>
                                            <span className="service-status-detail">{serviceDetail(s)}</span>
                                            <span className="service-status-state">{t(`dashboard.serviceStatus.${s.status}`)}</span>
                                        </li>
                                    ))}
                                </ul>
                                <p className="service-status-meta">
                                    {serviceCheckedAt
                                        ? `${t("dashboard.serviceLastChecked")}: ${formatDateTimeInSystem(serviceCheckedAt, calendarSystem, lang)} · ${t("dashboard.serviceNextCheck")}: ${countdownText()}`
                                        : t("dashboard.serviceNeverChecked")}
                                </p>
                            </>
                        )}
                    </div>
                    <div className="chart-card sms-balance-card">
                        {smsBalanceLoading && smsBalance === null ? (
                            <SkeletonCard lines={1} />
                        ) : (
                            <>
                                <div className="sms-balance-row">
                                    <h3><span className="chart-title-icon"><MessageSquare size={16} /></span>{t("dashboard.smsBalanceTitle")}</h3>
                                    <button type="button" className="btn-ghost btn-icon sms-balance-recheck" aria-label={t("dashboard.serviceRecheck")} title={t("dashboard.serviceRecheck")} onClick={() => fetchSmsBalance(true)} disabled={smsBalanceLoading}>
                                        <RefreshCw size={16} />
                                    </button>
                                </div>
                                {smsBalance && smsBalance.available ? (
                                    <>
                                        <p className="sms-balance-value">
                                            {Number(smsBalance.credit).toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}
                                            {" "}
                                            <span className="sms-balance-unit">{t("dashboard.smsBalanceUnit")}</span>
                                            {smsBalance.demo ? <span className="demo-badge">{t("dashboard.demoBadge")}</span> : null}
                                        </p>
                                        <p className="sms-balance-meta">
                                            {smsBalance.checked_at
                                                ? `${t("dashboard.serviceLastChecked")}: ${formatDateTimeInSystem(smsBalance.checked_at, calendarSystem, lang)}`
                                                : t("dashboard.serviceNeverChecked")}
                                        </p>
                                    </>
                                ) : (
                                    <p className="sms-balance-empty">
                                        {t(smsBalance && smsBalance.error === "not_configured"
                                            ? "dashboard.smsBalanceNotConfigured"
                                            : "dashboard.smsBalanceUnavailable")}
                                    </p>
                                )}
                            </>
                        )}
                    </div>
                    </>
                )}
                {id === "sending" && (
                    <div className="sending-tab">
                        {/* v3.0.12: the channel switcher is a body control —
                            it gets its own raised card like type/range. */}
                        <div className="widget-controls-card">
                        <div className="chart-channel-row" role="group" aria-label={t("dashboard.sendingChannel")}>
                            {["total", "email", "sms", "telegram"].map((ch) => (
                                <button
                                    key={ch}
                                    type="button"
                                    className={sendingChannel === ch ? "chart-range-btn active" : "chart-range-btn"}
                                    aria-pressed={sendingChannel === ch}
                                    onClick={() => setSendingChannel(ch)}
                                >
                                    {t(`dashboard.sendingChannel.${ch}`)}
                                </button>
                            ))}
                        </div>
                        </div>
                        {sendingLoading && !sendingStats ? (
                            <SkeletonCard lines={4} />
                        ) : (
                            <>
                                <SendingChart
                                    series={(sendingStats && sendingStats[sendingChannel]) || []}
                                    title={`${t(`dashboard.sendingChannel.${sendingChannel}`)} · ${formatNumber(layout.ranges.sending, lang)} ${t("common.days")}`}
                                    t={t}
                                    lang={lang}
                                    size={size}
                                    type={chartType}
                                    icon={WIDGET_ICONS.sending}
                                    action={headerAction}
                                />
                                <div className="widget-controls-card">
                                {typeControl("sending")}
                                <div className="chart-range" role="group" aria-label={t("dashboard.range")}>
                                    <span className="chart-range-label">{t("dashboard.range")}</span>
                                    {RANGE_OPTIONS.map((d) => (
                                        <button
                                            key={d}
                                            type="button"
                                            className={layout.ranges.sending === d ? "chart-range-btn active" : "chart-range-btn"}
                                            aria-pressed={layout.ranges.sending === d}
                                            onClick={() => setLayout((prev) => ({...prev, ranges: {...prev.ranges, sending: d}}))}
                                        >
                                            {formatNumber(d, lang)} {t("common.days")}
                                        </button>
                                    ))}
                                </div>
                                </div>
                            </>
                        )}
                    </div>
                )}
                </>
                )}
            </motion.div>
        );
    };

    // v3.0.11: sections render as real widgets now — the same glass
    // card, header chrome (icon + centered title + count badge +
    // refresh + collapse), S/M/L + ↑/↓/←/→ controls and drag handle
    // as the chart widgets, in the current dashboard style. The 4
    // table sections get rich rows (copy buttons, coloured chips and
    // pills, avatars) instead of dry plain tables. Same data, richer
    // rows — every field below comes from the real /api/dashboard
    // response or the demo mock; nothing is invented.
    const userInitials = (user) => {
        const name = String((user && (user.display_name || user.email)) || "?").trim();
        const parts = name.split(/[\s@._-]+/).filter(Boolean);
        return (parts.slice(0, 2).map((p) => p[0]).join("") || "?").toUpperCase();
    };
    const renderSection = (id, index) => {
        const size = layout.sizes[id] || "M";
        const collapsed = isCollapsed(id);
        const collapseBtn = collapseBtnFor(id, "section-collapse-btn");
        // Header count badge for the blocks that have a meaningful
        // count (the 4 tables + news).
        const countFor = {recentUsers: recentUsers.length, news: newsLoading ? undefined : newsItems.length};
        const count = countFor[id];
        const iconFor = {actions: <Zap size={16} />, highlights: <Sparkles size={16} />, news: SECTION_ICONS.news, recentUsers: SECTION_ICONS.recentUsers};
        const emptyIconFor = {recentUsers: <Users size={28} />};
        const emptyTextFor = {recentUsers: t("dashboard.noUsers")};
        return (
            <motion.div
                key={id}
                className={`dashboard-block widget-size-${size.toLowerCase()} ${sectionDensityClass(id)}${customizing ? " widget-customizing" : ""}${collapsed ? " widget-collapsed" : ""}${draggingId === id ? " dragging" : ""}${dragOver && dragOver.id === id ? ` drop-${dragOver.pos}` : ""}`}
                data-block={id}
                {...blockDragProps(id)}
                {...cardMotion(Math.min(index * 0.05, 0.4))}
            >
                <div className="block-head" title={t("dashboard.dragToMove")}>
                    <span className="block-head-title">
                        <span className="chart-title-icon">{iconFor[id]}</span>
                        <span className="chart-title-label" title={blockTitle(id)}>{blockTitle(id)}</span>
                        {count !== undefined && <span className="count-badge" data-count-badge={id}>{formatNumber(count, lang)}</span>}
                    </span>
                    <span className="block-head-actions">
                        {refreshBtnFor(id)}
                        {collapseBtn}
                    </span>
                </div>
                {refreshError[id] && <p className="block-refresh-error">{refreshError[id]}</p>}
                {!collapsed && (
                <div className="block-body">
                {/* v3.0.12: customize bar + density control inside the
                    body, each in a raised card — hidden while collapsed;
                    expand first, then resize/move. */}
                {blockControls(id)}
                {sectionDensityControl(id)}
                {id === "actions" && (
                    <div className="action-buttons">
                        <Link className="action-btn" href="/admin/users"><UserPlus size={16} />{t("dashboard.addUser")}</Link>
                        <Link className="action-btn" href="/admin/products"><Boxes size={16} />{t("nav.products")}</Link>
                        <Link className="action-btn" href="/admin/docs"><BookOpen size={16} />{t("nav.apiDocs")}</Link>
                        <Link className="action-btn" href="/admin/settings"><SettingsIcon size={16} />{t("dashboard.settings")}</Link>
                    </div>
                )}
                {id === "highlights" && (
                    <div className="highlights-slider" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
                        <div className="slide slide-fade" key={slide}>
                            <h3><Sparkles size={16} />{slides[slide].title}</h3>
                            <p>{slides[slide].text}</p>
                        </div>
                        <div className="slider-dots">
                            {slides.map((_, i) => (
                                <button key={i} className={`slider-dot${i === slide ? " active" : ""}`} aria-label={`${t("dashboard.slide")} ${formatNumber(i + 1, lang)}`} onClick={() => setSlide(i)} />
                            ))}
                        </div>
                    </div>
                )}
                {id === "news" && (
                    <>
                    {newsLoading ? (
                        <p className="dashboard-empty table-empty"><Newspaper size={28} />{t("common.loading")}</p>
                    ) : newsItems.length === 0 ? (
                        <p className="dashboard-empty table-empty"><Newspaper size={28} />{t("news.empty")}</p>
                    ) : (
                        <ul className="news-list">
                            {newsItems.slice(0, widgetNewsVisible).map((item) => {
                                const title = (lang === "fa" ? item.title?.fa : item.title?.en) || item.title?.en || item.title?.fa || "";
                                const body = (lang === "fa" ? item.body?.fa : item.body?.en) || item.body?.en || item.body?.fa || "";
                                return (
                                    <li key={item.id} className="news-item">
                                        <div className="news-item-head">
                                            <span className="news-item-title">{title}</span>
                                            {item.date ? <span className="news-item-date">{formatDateInSystem(item.date, calendarSystem, lang)}</span> : null}
                                        </div>
                                        {body ? <p className="news-item-body">{body}</p> : null}
                                        {isSafeHttpUrl(item.link) ? <a className="news-item-link" href={item.link} target="_blank" rel="noreferrer">{t("news.readMore")} <ExternalLink size={14} /></a> : null}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    </>
                )}
                {id === "recentUsers" && (
                    <>
                    {recentUsers.length === 0 ? (
                        <p className="dashboard-empty table-empty">{emptyIconFor.recentUsers}{emptyTextFor.recentUsers}</p>
                    ) : (
                        <div className="table-wrap">
                        <table className="rich-table">
                            <thead><tr><th>{t("common.email")}</th><th>{t("common.role")}</th></tr></thead>
                            <tbody>{recentUsers.map((user) => (
                                <tr key={user.id}>
                                    <td><span className="user-cell"><span className="user-avatar">{userInitials(user)}</span><span className="user-email">{user.email}</span></span></td>
                                    <td><span className={`role-chip role-${user.role}`}>{t(`roles.${user.role}`) === `roles.${user.role}` ? user.role : t(`roles.${user.role}`)}</span></td>
                                </tr>
                            ))}</tbody>
                        </table>
                        </div>
                    )}
                    <p className="block-view-all"><Link className="action-btn block-view-all-btn" href="/admin/users">{t("dashboard.viewAll")} {t("nav.users")}</Link></p>
                    </>
                )}
                </div>
                )}
            </motion.div>
        );
    };

    // Backend/demo service details are English strings; in fa only a
    // mapped Persian detail is shown, never the raw English.
    const serviceDetail = (s) => {
        const raw = String(s.detail || "");
        if (lang !== "fa" || !raw) return raw;
        const credit = raw.match(/credit ([\d,]+)/i);
        if (credit) return `${t("dashboard.serviceDetail.credit")}: ${localizeDigits(credit[1], lang)}`;
        const host = raw.match(/Connected to (\S+)/i);
        if (host) return `${t("dashboard.serviceDetail.connectedTo")} ${host[1]}`;
        if (/^@/.test(raw)) return raw;
        const http = raw.match(/HTTP (\d+)/i);
        if (http) return `${t("dashboard.serviceDetail.httpError")} ${localizeDigits(http[1], lang)}`;
        const known = [
            [/Could not reach the SMS/i, "dashboard.serviceDetail.smsUnreachable"],
            [/No target chat/i, "dashboard.serviceDetail.noTargetChat"],
            [/Telegram rejected/i, "dashboard.serviceDetail.telegramAuth"],
            [/Could not reach Telegram/i, "dashboard.serviceDetail.telegramUnreachable"],
            [/Could not reach GitHub/i, "dashboard.serviceDetail.githubUnreachable"],
            [/Query answered/i, "dashboard.serviceDetail.queryAnswered"],
            [/Could not reach the database/i, "dashboard.serviceDetail.dbUnreachable"],
            [/No SMTP host/i, "dashboard.serviceDetail.noSmtp"],
            [/SMTP login rejected/i, "dashboard.serviceDetail.smtpAuth"],
            [/Could not reach the SMTP/i, "dashboard.serviceDetail.smtpUnreachable"],
            [/No SMS provider|SMS provider not configured/i, "dashboard.serviceDetail.noSms"],
            [/API key missing/i, "dashboard.serviceDetail.smsKeyMissing"],
            [/rejected the API key/i, "dashboard.serviceDetail.smsAuth"],
            [/reachable/i, "dashboard.serviceDetail.reachable"],
            [/Bot OK/i, "dashboard.serviceDetail.botOk"],
            [/No bot token/i, "dashboard.serviceDetail.noBotToken"],
            [/rate.?limit/i, "dashboard.serviceDetail.rateLimited"],
        ];
        for (const [re, key] of known) if (re.test(raw)) return t(key);
        return "";
    };

    const countdownText = () => {
        const m = Math.floor(serviceCountdown / 60);
        const s = serviceCountdown % 60;
        return localizeDigits(`${m}:${String(s).padStart(2, "0")}`, lang);
    };

    const statusDot = (status) => ({
        connected: "var(--success)",
        not_configured: "var(--muted-2)",
        auth_failed: "var(--warning)",
        degraded: "var(--warning)",
        unreachable: "var(--danger)",
    }[status] || "var(--muted-2)");

    return (
        <div className="dashboard-container page-enter">
            <div className="dashboard-header">
                <span className="dashboard-title gradient-text">{t("dashboard.title")}</span>
                <div className="dashboard-header-actions">
                    <LiveIndicator lastUpdated={lastUpdated} />
                    <button
                        type="button"
                        className="btn-ghost dashboard-gear-btn"
                        aria-label={t("dashboard.widgetVisibility")}
                        title={t("dashboard.widgetVisibility")}
                        onClick={() => setGearOpen(true)}
                    >
                        <SettingsIcon size={18} />
                    </button>
                    <button
                        type="button"
                        className="btn-ghost dashboard-customize-btn"
                        aria-pressed={customizing}
                        aria-label={customizing ? t("dashboard.doneCustomizing") : t("dashboard.customize")}
                        title={customizing ? t("dashboard.doneCustomizing") : t("dashboard.customize")}
                        onClick={() => setCustomizing((v) => !v)}
                    >
                        <SlidersHorizontal size={16} />
                        <span className="dashboard-customize-label">{customizing ? t("dashboard.doneCustomizing") : t("dashboard.customize")}</span>
                    </button>
                </div>
            </div>

            {/* v3.0.3: one single page, no tab strip — every section
                renders in order; the page scrolls when content does
                not fit (safety net), never clips. */}
            {/* No financial card: this is not a financial system (v2.3) —
                the Estimated MRR card was removed entirely. */}
            {isVisible("summary") && (
            <>
            {sectionDensityControl("summary")}
            {/* v3.0.10: no collapse chevron on the summary — it is always
                expanded. The other 15 blocks keep theirs. */}
            <div className="section-head">
                <span className="section-head-title"><LayoutDashboard size={16} />{t("dashboard.sections.summary")}</span>
            </div>
            <div className={`dashboard-summary ${sectionDensityClass("summary")}`}>
                {[
                    {label: t("dashboard.orders"), value: summary.ordersCount ?? 0, variant: "green", to: "/admin/orders", card: "orders"},
                    {label: t("nav.tickets"), caption: t("orders.status.pending"), value: summary.pendingTicketsCount ?? 0, variant: "blue", to: "/admin/tickets", card: "tickets"},
                    {label: t("nav.customers"), value: summary.customersCount ?? 0, variant: "rose", to: "/admin/customers", card: "customers"},
                    {label: t("nav.products"), caption: t("dashboard.activeServices"), value: summary.activeServicesCount ?? 0, variant: "violet", to: "/admin/products", card: "products"},
                ].map((box, i) => (
                    <Link key={box.label} href={box.to} className="summary-box-link" data-summary-card={box.card} aria-label={`${box.label}: ${Number(box.value || 0).toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}`}>
                        <motion.div className={`summary-box glass-card summary-box--${box.variant}`} {...cardMotion(i * 0.07)}>
                            <span className="summary-icon">{SUMMARY_ICONS[i]}</span>
                            <span className="summary-text"><h2>{box.label}</h2><p>{Number(box.value || 0).toLocaleString(lang === "fa" ? "fa-IR" : "en-US")}</p>{box.caption && <span className="summary-caption">{box.caption}</span>}</span>
                            <span className="summary-deco" aria-hidden="true">{SUMMARY_ICONS[i]}</span>
                        </motion.div>
                    </Link>
                ))}
            </div>
            </>
            )}

            {/* Dariush widgets (Reza 2026-12-16): his WHMCS Dariush
                homepage widgets rebuilt in React —
                a full-width 3-column panel grid (1/2-column spans,
                equal-height rows) in Dariush weight order. NO
                shortcuts/system-info side column: he deleted it —
                widgets only. The four stat cards above stay
                untouched; the existing customizable grid continues
                below. Every value is real (summary aggregates or a
                lazy permission-gated fetch); a widget with no
                permission/data source hides itself. */}
            {(() => {
                const num = (v) => Number(v || 0).toLocaleString(lang === "fa" ? "fa-IR" : "en-US");
                const money = (v) => `${num(v)} ${t(`currency.${summary.currency || "toman"}`)}`;
                const relTime = (iso) => {
                    if (!iso) return "—";
                    const diff = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
                    if (!Number.isFinite(diff)) return "—";
                    if (diff < 60) return t("dashboard.relNow");
                    if (diff < 3600) return t("dashboard.relMinutes").replace("{n}", num(Math.floor(diff / 60)));
                    if (diff < 86400) return t("dashboard.relHours").replace("{n}", num(Math.floor(diff / 3600)));
                    return t("dashboard.relDays").replace("{n}", num(Math.floor(diff / 86400)));
                };
                const refreshDariush = () => {
                    fetchAll({quiet: true}).catch(() => {});
                    fetchDariush();
                    fetchOverview(overviewPeriod);
                    fetchServiceStatus({quiet: true});
                };
                const panel = (id, icon, title, span, body) => {
                    if (dariushHidden[id]) return null;
                    const collapsed = !!dariushCollapsed[id];
                    return (
                        <section key={id} className={`dariush-card dariush-span-${span}`} data-dariush-widget={id}>
                            <div className="dariush-head">
                                <h3 className="dariush-title">{icon}<span>{title}</span></h3>
                                <span className="dariush-tools">
                                    <button type="button" aria-label={t("dashboard.refresh")} title={t("dashboard.refresh")} onClick={refreshDariush}><RefreshCw size={14} /></button>
                                    <button type="button" aria-label={title} aria-expanded={!collapsed} onClick={() => setDariushCollapsed((prev) => ({...prev, [id]: !prev[id]}))}>{collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>
                                    <button type="button" aria-label={t("dashboard.hideWidget")} title={t("dashboard.hideWidget")} onClick={() => setDariushHidden((prev) => ({...prev, [id]: true}))}><X size={14} /></button>
                                </span>
                            </div>
                            {!collapsed && <div className="dariush-body">{body}</div>}
                        </section>
                    );
                };
                const iconStat = (color, icon, label, value, unit, href) => {
                    const inner = (<>
                        <span className={`dariush-icon-holder dariush-c-${color}`}>{icon}</span>
                        <span className="dariush-icon-data">
                            <span className="dariush-icon-note">{label}</span>
                            <span className="dariush-icon-number"><b className={`dariush-c-${color}`}>{value}</b> <span className="dariush-icon-unit">{unit}</span></span>
                        </span>
                    </>);
                    return href
                        ? <Link className="dariush-icon-item" href={href}>{inner}</Link>
                        : <div className="dariush-icon-item">{inner}</div>;
                };
                const sparkline = (series, stroke, fill) => {
                    const max = Math.max(1, ...series);
                    const pts = series.map((v, i) => `${(i * 120) / Math.max(1, series.length - 1)},${30 - (v / max) * 26}`);
                    return (
                        <svg className="dariush-spark" viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
                            <polygon points={`0,32 ${pts.join(" ")} 120,32`} fill={fill} />
                            <polyline points={pts.join(" ")} fill="none" stroke={stroke} strokeWidth="2" />
                        </svg>
                    );
                };
                const automationMeta = {
                    invoicesCreated: {label: t("dashboard.invoicesCreated"), color: "blue", stroke: "rgba(64,186,189,0.7)", fill: "rgba(64,186,189,0.2)"},
                    ordersCreated: {label: t("dashboard.ordersCreated"), color: "green", stroke: "rgba(132,217,145,0.7)", fill: "rgba(132,217,145,0.2)"},
                    ticketsCreated: {label: t("dashboard.ticketsCreated"), color: "pink", stroke: "rgba(234,83,149,0.7)", fill: "rgba(234,83,149,0.2)"},
                    ticketsClosed: {label: t("dashboard.ticketsClosed"), color: "orange", stroke: "rgba(248,161,63,0.7)", fill: "rgba(248,161,63,0.2)"},
                    customersCreated: {label: t("dashboard.customersCreated"), color: "grey", stroke: "rgba(120,120,120,0.7)", fill: "rgba(120,120,120,0.2)"},
                    servicesActivated: {label: t("dashboard.overviewServices"), color: "purple", stroke: "rgba(144,31,197,0.7)", fill: "rgba(144,31,197,0.2)"},
                };
                const auditLabel = (item) => {
                    const entityKey = `dashboard.entity.${item.entity || "other"}`;
                    const entity = t(entityKey) === entityKey ? t("dashboard.entity.other") : t(entityKey);
                    const verbRaw = String(item.action || "").split(".").pop();
                    const verbKey = `dashboard.auditVerb.${verbRaw}`;
                    if (t(verbKey) === verbKey) {
                        return lang === "fa" ? `${t("dashboard.auditVerb.other")} ${entity}` : `${t("dashboard.auditVerb.other")} ${entity}`;
                    }
                    return lang === "fa" ? `${entity} ${t(verbKey)}` : `${t(verbKey)} ${entity}`;
                };
                const healthServices = Array.isArray(serviceStatus) ? serviceStatus : [];
                const healthSuccess = healthServices.filter((s) => s.status === "connected").length;
                const healthWarnings = healthServices.filter((s) => ["not_configured", "degraded"].includes(s.status)).length;
                const healthDanger = healthServices.filter((s) => ["auth_failed", "unreachable"].includes(s.status)).length;
                const healthScore = healthSuccess + healthDanger > 0
                    ? Math.round((100 * healthSuccess) / (healthSuccess + healthDanger)) : null;
                const staffList = hasPermission("users:write")
                    ? [...users].sort((a, b) => new Date(b.last_login_at || 0) - new Date(a.last_login_at || 0))
                    : (Array.isArray(staffAssignees) ? staffAssignees : []);
                const todoSubmit = async () => {
                    const title = todoTitle.trim();
                    if (!title) return;
                    try {
                        await post("/todos", {title});
                        setTodoTitle("");
                        const d = await get("/todos");
                        if (Array.isArray(d)) setTodos(d);
                    } catch (e) { toast.error(e.message || t("common.error")); }
                };
                const todoToggle = async (item) => {
                    // Optimistic: the checkbox flips immediately, the
                    // PUT confirms (and reverts on failure).
                    setTodos((prev) => Array.isArray(prev) ? prev.map((x) => x.id === item.id ? {...x, done: !item.done} : x) : prev);
                    try {
                        const updated = await put(`/todos/${item.id}`, {done: !item.done});
                        setTodos((prev) => Array.isArray(prev) ? prev.map((x) => x.id === item.id ? {...x, ...updated} : x) : prev);
                    } catch (e) {
                        setTodos((prev) => Array.isArray(prev) ? prev.map((x) => x.id === item.id ? {...x, done: item.done} : x) : prev);
                        toast.error(e.message || t("common.error"));
                    }
                };
                const todoDelete = async (item) => {
                    try {
                        await del(`/todos/${item.id}`);
                        setTodos((prev) => Array.isArray(prev) ? prev.filter((x) => x.id !== item.id) : prev);
                    } catch (e) { toast.error(e.message || t("common.error")); }
                };
                const overviewTick = (label) => {
                    if (overviewPeriod === "today") return localizeDigits(`${label}:00`, lang);
                    if (overviewPeriod === "month") return formatDayShortInSystem(new Date(`${label}T00:00:00`), calendarSystem, lang);
                    return formatDateInSystem(label, calendarSystem, lang);
                };
                return (
                <div className="dariush-area">
                    <div className="dariush-grid">
                        {panel("billing", <Banknote size={16} />, t("dashboard.billing"), 1, (
                            <div className="dariush-billing-grid">
                                <div><span className="dariush-amount dariush-c-green">{money(summary.billingToday)}</span><span className="dariush-note">{t("dashboard.billingToday")}</span></div>
                                <div><span className="dariush-amount dariush-c-orange">{money(summary.billingMonth)}</span><span className="dariush-note">{t("dashboard.billingMonth")}</span></div>
                                <div className="dariush-bordered-top"><span className="dariush-amount dariush-c-pink">{money(summary.billingYear)}</span><span className="dariush-note">{t("dashboard.billingYear")}</span></div>
                                <div className="dariush-bordered-top"><span className="dariush-amount">{money(summary.billingTotal)}</span><span className="dariush-note">{t("dashboard.billingTotal")}</span></div>
                            </div>
                        ))}
                        {panel("support", <MessagesSquare size={16} />, t("dashboard.support"), 2, (<>
                            <div className="dariush-icon-stats">
                                {iconStat("blue", <MessagesSquare size={44} />, t("dashboard.awaitingReply"), num(summary.ticketsAwaitingReply), t("dashboard.ticketsUnit"), hasPermission("tickets:read") ? "/admin/tickets" : null)}
                                {iconStat("pink", <MessageSquarePlus size={44} />, t("dashboard.assignedToMe"), num(summary.ticketsAssignedToMe), t("dashboard.ticketsUnit"), hasPermission("tickets:read") ? "/admin/tickets" : null)}
                            </div>
                            {hasPermission("tickets:read") && ((summary.recentTickets || []).length > 0 ? (
                                <div className="dariush-zebra">
                                    {summary.recentTickets.map((ticket) => (
                                        <div key={ticket.id} className="dariush-zebra-row">
                                            <span className="dariush-zebra-time dariush-c-blue">{relTime(ticket.last_reply_at || ticket.created_at)}</span>
                                            <Link href="/admin/tickets" className="dariush-zebra-main">#{num(ticket.id)} - {ticket.subject}</Link>
                                        </div>
                                    ))}
                                </div>
                            ) : <p className="dariush-empty">{t("dashboard.noTicketsAwaiting")}</p>)}
                            {hasPermission("tickets:read") && (
                            <div className="dariush-footer-links">
                                <Link href="/admin/tickets" className="dariush-link-blue">{t("dashboard.viewAllTickets")}</Link>
                                <Link href="/admin/tickets" className="dariush-link-orange">{t("dashboard.viewMyTickets")}</Link>
                                <Link href="/admin/tickets" className="dariush-link-green">{t("dashboard.openNewTicket")}</Link>
                            </div>
                            )}
                        </>))}
                        {panel("clientActivity", <Users size={16} />, t("dashboard.customerActivity"), 2, (<>
                            <div className="dariush-icon-stats">
                                {iconStat("orange", <UsersRound size={44} />, t("dashboard.activeCustomers"), num(summary.activeCustomersCount), t("dashboard.activeUnit"), hasPermission("customers:read") ? "/admin/customers" : null)}
                                {iconStat("green", <UserRound size={44} />, t("dashboard.onlineCustomers"), summary.onlineCustomersLastHour == null ? "—" : num(summary.onlineCustomersLastHour), t("dashboard.lastHour"), null)}
                            </div>
                            {(summary.recentCustomers || []).length > 0 && (
                                <div className="dariush-zebra dariush-zebra--scroll">
                                    {summary.recentCustomers.map((customer) => (
                                        <div key={customer.id} className="dariush-zebra-row">
                                            <span className="dariush-zebra-time dariush-c-magenta">{relTime(customer.created_at)}</span>
                                            <Link href="/admin/customers" className="dariush-zebra-main">
                                                {customer.name}{customer.company_name ? ` (${customer.company_name})` : ""}
                                            </Link>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>))}
                        {automation !== false && panel("automation", <Clock3 size={16} />, t("dashboard.automationOverview"), 1, automation ? (<>
                            <div className="dariush-automation-grid">
                                {automation.metrics.map((metric) => {
                                    const meta = automationMeta[metric.key] || {label: metric.key, color: "grey", stroke: "#888", fill: "rgba(120,120,120,0.2)"};
                                    return (
                                        <div key={metric.key} className="dariush-automation-cell">
                                            {sparkline(metric.series || [], meta.stroke, meta.fill)}
                                            <span className="dariush-automation-label">{meta.label}</span>
                                            <b className={`dariush-automation-figure dariush-c-${meta.color}`}>{num(metric.today)}</b>
                                        </div>
                                    );
                                })}
                            </div>
                            <p className="dariush-automation-footer">
                                <CheckCircle2 size={14} />
                                {automation.last_activity_at
                                    ? `${t("dashboard.automationLastActivity")}: ${relTime(automation.last_activity_at)}`
                                    : t("dashboard.automationNever")}
                            </p>
                        </>) : <p className="dariush-empty">{t("common.loading")}</p>)}
                        {overview !== false && panel("overview", <Landmark size={16} />, t("dashboard.overviewTitle"), 2, (<>
                            <div className="dariush-period-chooser" role="group">
                                {[["today", t("dashboard.billingToday")], ["month", t("dashboard.billingMonth")], ["year", t("dashboard.billingYear")]].map(([value, label]) => (
                                    <button key={value} type="button" className={overviewPeriod === value ? "dariush-period-btn active" : "dariush-period-btn"} aria-pressed={overviewPeriod === value} onClick={() => setOverviewPeriod(value)}>{label}</button>
                                ))}
                            </div>
                            {overview ? (
                            <ResponsiveContainer width="100%" height={260}>
                                <ComposedChart data={overview.points} margin={{top: 8, right: 8, bottom: 4, left: 0}}>
                                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                                    <XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={overviewTick} />
                                    <YAxis yAxisId="count" allowDecimals={false} domain={[0, "dataMax"]} width={36} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                                    <YAxis yAxisId="income" orientation={lang === "fa" ? "left" : "right"} domain={[0, "dataMax"]} width={68} tickLine={false} axisLine={false} tick={AXIS_TICK} tickFormatter={(v) => formatNumber(v, lang)} />
                                    <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={overviewTick}
                                        formatter={(v, name) => [name === t("dashboard.overviewIncome") ? money(v) : formatNumber(v, lang), name]} />
                                    <Bar yAxisId="count" dataKey="services" name={t("dashboard.overviewServices")} fill="rgba(51,92,249,0.5)" stroke="rgba(51,92,249,1)" maxBarSize={18} />
                                    <Line yAxisId="count" type="monotone" dataKey="orders" name={t("dashboard.overviewOrders")} stroke="rgba(150,150,150,1)" strokeWidth={2} dot={false} />
                                    <Line yAxisId="income" type="monotone" dataKey="income" name={t("dashboard.overviewIncome")} stroke="rgba(93,197,96,1)" strokeWidth={2} dot={false} />
                                </ComposedChart>
                            </ResponsiveContainer>
                            ) : <p className="dariush-empty">{t("common.loading")}</p>}
                            <p className="chart-legend-line">
                                <span className="legend-dot" style={{background: "rgba(150,150,150,1)"}} /> {t("dashboard.overviewOrders")}
                                {" · "}
                                <span className="legend-dot" style={{background: "rgba(51,92,249,0.7)"}} /> {t("dashboard.overviewServices")}
                                {" · "}
                                <span className="legend-dot" style={{background: "rgba(93,197,96,1)"}} /> {t("dashboard.overviewIncome")}
                            </p>
                        </>))}
                        {todos !== false && panel("todo", <ListTodo size={16} />, t("dashboard.todoTitle"), 1, (<>
                            {todos === null ? <p className="dariush-empty">{t("common.loading")}</p> : todos.length === 0 ? (
                                <p className="dariush-empty">{t("dashboard.todoEmpty")}</p>
                            ) : (
                                <div className="dariush-todo-list">
                                    {todos.map((item) => (
                                        <div key={item.id} className={`dariush-todo-item${item.done ? " done" : ""}`}>
                                            <label>
                                                <input type="checkbox" checked={!!item.done} onChange={() => todoToggle(item)} />
                                                <span>{item.title}</span>
                                            </label>
                                            <button type="button" className="dariush-todo-delete" aria-label={t("dashboard.todoDelete")} title={t("dashboard.todoDelete")} onClick={() => todoDelete(item)}><Trash2 size={14} /></button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="dariush-todo-add">
                                <input value={todoTitle} placeholder={t("dashboard.todoPlaceholder")} aria-label={t("dashboard.todoPlaceholder")}
                                    onChange={(e) => setTodoTitle(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === "Enter") todoSubmit(); }} />
                                <button type="button" onClick={todoSubmit}><Plus size={14} />{t("common.add")}</button>
                            </div>
                        </>))}
                        {hasPermission("audit:read") && auditItems !== false && panel("activity", <Shuffle size={16} />, t("dashboard.activityTitle"), 2,
                            auditItems === null ? <p className="dariush-empty">{t("common.loading")}</p>
                            : auditItems.length === 0 ? <p className="dariush-empty">{t("dashboard.activityEmpty")}</p>
                            : (
                            <div className="dariush-feed">
                                {auditItems.map((item) => (
                                    <div key={item.id} className="dariush-feed-item">
                                        <span className="dariush-feed-time">{relTime(item.created_at)}</span>
                                        <strong>{item.actor_email === "system" ? t("dashboard.systemActor") : item.actor_email}</strong>
                                        <span className="dariush-feed-text">
                                            {auditLabel(item)}
                                            {item.result && item.result !== "success" && <span className="dariush-feed-fail" title={t("common.error")}> ✕</span>}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ))}
                        {(healthServices.length > 0 || (monitorLatest && typeof monitorLatest === "object")) && panel("health", <HeartPulse size={16} />, t("dashboard.healthTitle"), 1, (<>
                            <div className="dariush-health-top">
                                <div className="dariush-icon-item">
                                    <span className={`dariush-icon-holder ${healthScore != null && healthScore < 50 ? "dariush-c-pink" : "dariush-c-green"}`}><HeartPulse size={40} /></span>
                                    <span className="dariush-icon-data">
                                        <span className="dariush-icon-note">{t("dashboard.healthScore")}</span>
                                        <span className="dariush-icon-number">
                                            <b className={healthScore != null && healthScore < 50 ? "dariush-c-pink" : "dariush-c-green"}>
                                                {healthScore == null ? "—" : (healthScore >= 50 ? t("dashboard.healthGood") : t("dashboard.healthBad"))}
                                            </b>
                                            {healthScore != null && <span className="dariush-icon-unit"> <bdi>{num(healthScore)}{lang === "fa" ? "٪" : "%"}</bdi></span>}
                                        </span>
                                    </span>
                                </div>
                                {hasPermission("monitor:read") && (
                                    <Link href="/admin/monitor" className="dariush-health-link">
                                        {lang === "fa" ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}{t("dashboard.healthViewIssues")}
                                    </Link>
                                )}
                            </div>
                            {healthScore != null && (
                            <div className="dariush-progress" role="progressbar" aria-valuenow={healthScore} aria-valuemin={0} aria-valuemax={100}>
                                <div className={`dariush-progress-bar${healthScore < 50 ? " bad" : ""}`} style={{width: `${healthScore}%`}} />
                            </div>
                            )}
                            <div className="dariush-health-counts">
                                <span><TriangleAlert size={14} /> {num(healthWarnings)} {t("dashboard.healthWarnings")}</span>
                                <span className="dariush-c-magenta"><X size={14} /> {num(healthDanger)} {t("dashboard.healthCritical")}</span>
                            </div>
                            {monitorLatest && typeof monitorLatest === "object" && (
                            <div className="dariush-monitor-bars">
                                {[["monitor.cpu", monitorLatest.cpu_percent], ["monitor.memory", monitorLatest.memory_percent], ["dashboard.swap", monitorLatest.swap_percent]]
                                    .filter(([, v]) => typeof v === "number")
                                    .map(([labelKey, value]) => (
                                    <div key={labelKey} className="dariush-monitor-row">
                                        <span className="dariush-monitor-label">{t(labelKey)}</span>
                                        <span className="dariush-progress dariush-progress--small">
                                            <span className="dariush-progress-bar" style={{width: `${Math.min(100, Math.max(0, value))}%`}} />
                                        </span>
                                        <span className="dariush-monitor-value">{num(Math.round(value))}{lang === "fa" ? "٪" : "%"}</span>
                                    </div>
                                ))}
                            </div>
                            )}
                        </>))}
                        {staffList.length > 0 && panel("staff", <UserRound size={16} />, t("dashboard.staffTitle"), 1, (
                            <div className="dariush-staff-grid">
                                {staffList.slice(0, 8).map((member) => (
                                    <div key={member.id} className="dariush-staff-tile">
                                        {member.avatar_url
                                            ? <img src={member.avatar_url} alt="" width={60} height={60} />
                                            : <span className="dariush-staff-avatar">{userInitials(member)}</span>}
                                        <span className="dariush-staff-name">{member.display_name || member.name || member.email}</span>
                                        <span className="dariush-staff-note">
                                            {member.last_login_at !== undefined
                                                ? (member.last_login_at ? `${t("dashboard.staffLastLogin")}: ${relTime(member.last_login_at)}` : t("dashboard.staffNever"))
                                                : member.email}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ))}
                        {hasPermission("network:read") && networkIfaces !== false && panel("network", <Globe size={16} />, t("dashboard.networkTitle"), 2,
                            networkIfaces === null ? <p className="dariush-empty">{t("common.loading")}</p>
                            : networkIfaces.length === 0 ? <p className="dariush-empty">{t("dashboard.networkEmpty")}</p>
                            : (
                            <div className="dariush-network-list">
                                {networkIfaces.map((iface) => {
                                    const address = iface.ipv4?.[0]?.address || iface.ipv6?.[0]?.address || "—";
                                    const online = iface.state === "up";
                                    return (
                                        <div key={iface.name} className="dariush-network-row">
                                            <div className="dariush-network-name">
                                                <span className="dariush-network-iface" dir="ltr">{iface.name}</span>
                                                <span className="dariush-network-address" dir="ltr">{address}</span>
                                            </div>
                                            <div className="dariush-network-stats">
                                                <div><span className={`dariush-network-value ${online ? "dariush-c-green" : "dariush-c-pink"}`}>{online ? t("dashboard.networkOnline") : t("dashboard.networkOffline")}</span><span className="dariush-network-label">{t("network.state")}</span></div>
                                                <div><span className="dariush-network-value" dir="ltr">{iface.gateway || "—"}</span><span className="dariush-network-label">{t("network.gateway")}</span></div>
                                                <div><span className="dariush-network-value dariush-c-cyan">{iface.mtu != null ? num(iface.mtu) : "—"}</span><span className="dariush-network-label">{t("network.mtu")}</span></div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                </div>
                );
            })()}

            {/* v3.0.11: ONE unified grid in layout.order — chart widgets
                and sections are all widgets now (the summary renders
                above, pinned). */}
            {gridBlocks.length > 0 && (
            <div className="charts-row">
                {gridBlocks.map((id, i) => WIDGET_IDS.includes(id) ? renderWidget(id, i) : renderSection(id, i))}
            </div>
            )}

            {/* Widget visibility popup (v3.0.4): every dashboard block —
                the 8 chart widgets plus the 8 sections — with a quick
                on/off toggle; takes effect immediately and persists
                with the widget preferences. v3.0.11: listed in the
                unified layout order (summary first, pinned). */}
            <Modal open={gearOpen} onClose={() => setGearOpen(false)} title={t("dashboard.widgetVisibility")}>
                <ul className="widget-visibility-list">
                    {ALL_BLOCK_IDS.map((id) => (
                        <li key={id} className="widget-visibility-row">
                            <span>{WIDGET_IDS.includes(id) ? t(`dashboard.widgets.${id}`) : t(`dashboard.sections.${id}`)}</span>
                            <button
                                type="button"
                                className={isVisible(id) ? "widget-switch on" : "widget-switch"}
                                role="switch"
                                aria-checked={isVisible(id)}
                                aria-label={WIDGET_IDS.includes(id) ? t(`dashboard.widgets.${id}`) : t(`dashboard.sections.${id}`)}
                                onClick={() => setLayout((prev) => ({
                                    ...prev,
                                    hidden: {...prev.hidden, [id]: !prev.hidden[id] ? true : false},
                                }))}
                            >
                                <span className="widget-knob" />
                            </button>
                        </li>
                    ))}
                </ul>
                <ul className="widget-visibility-list">
                    {[
                        ["billing", t("dashboard.billing")],
                        ["support", t("dashboard.support")],
                        ["clientActivity", t("dashboard.customerActivity")],
                        ["automation", t("dashboard.automationOverview")],
                        ["overview", t("dashboard.overviewTitle")],
                        ["todo", t("dashboard.todoTitle")],
                        ["activity", t("dashboard.activityTitle")],
                        ["health", t("dashboard.healthTitle")],
                        ["staff", t("dashboard.staffTitle")],
                        ["network", t("dashboard.networkTitle")],
                    ].map(([id, label]) => (
                        <li key={id} className="widget-visibility-row">
                            <span>{label}</span>
                            <button
                                type="button"
                                className={!dariushHidden[id] ? "widget-switch on" : "widget-switch"}
                                role="switch"
                                aria-checked={!dariushHidden[id]}
                                aria-label={label}
                                onClick={() => setDariushHidden((prev) => ({...prev, [id]: !prev[id]}))}
                            >
                                <span className="widget-knob" />
                            </button>
                        </li>
                    ))}
                </ul>
                <p className="modal-hint">{t("dashboard.widgetVisibilityHint")}</p>
            </Modal>
        </div>
    );
}

export default Dashboard;
