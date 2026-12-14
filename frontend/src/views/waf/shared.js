"use client";
import React, {createContext, useContext, useMemo} from "react";
import {formatNumber, localeFor} from "../../utils/format";
import {WORLD_CENTROIDS, WORLD_PATHS, WORLD_VIEWBOX} from "./worldMap";

/**
 * Shared helpers for the WAF page tabs (waf round): context, switch,
 * country/reason labels, byte formatting, client-side downloads,
 * pagination and the inline SVG world map (Natural Earth paths from
 * worldMap.js — no external tiles/CDN).
 */

export const WafContext = createContext(null);
export function useWaf() {
    return useContext(WafContext);
}

export const AXIS_TICK = {fontSize: 11, fill: "var(--muted)"};
export const TOOLTIP_STYLE = {
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    color: "var(--text)",
    fontSize: 12,
    padding: "8px 12px",
};
export const CHART_COLORS = ["#22C55E", "#6D5DF6", "#06B6D4", "#F59E0B", "#EC4899", "#F43F5E", "#10B981", "#8B5CF6"];

/** On/off switch (Monitor pattern). Read-only users get a badge instead
 *  at the call site; this component is only rendered for main admin. */
export function Switch({checked, onChange, disabled, label, small}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={!!checked}
            aria-label={label}
            className={`waf-switch${small ? " small" : ""}${checked ? " on" : ""}`}
            disabled={disabled}
            onClick={() => onChange(!checked)}
        >
            <span className="waf-switch-knob" />
        </button>
    );
}

/** Enabled/disabled badge for read-only (waf:read, non-main-admin) users. */
export function StateBadge({on, t}) {
    return (
        <span className={`badge ${on ? "badge-success" : "badge-warning"}`}>
            {on ? t("waf.stateEnabled") : t("waf.stateDisabled")}
        </span>
    );
}

/** Localized country name via Intl.DisplayNames (fa/en); raw code fallback. */
export function countryName(code, lang) {
    if (!code) return "—";
    try {
        const names = new Intl.DisplayNames([lang === "fa" ? "fa" : "en"], {type: "region"});
        return names.of(String(code).toUpperCase()) || code;
    } catch (e) {
        return code;
    }
}

/** i18n key for a WAF block reason (contract reason strings). */
export function reasonLabel(reason, t) {
    if (!reason) return "—";
    const key = `waf.reason.${reason}`;
    const label = t(key);
    return label === key ? reason : label;
}

/** Human-readable byte size with localized unit + digits. */
export function formatBytes(bytes, t, lang) {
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

export const fmtBytesSafe = formatBytes;

export function fmtNum(value, lang) {
    return formatNumber(Number(value) || 0, lang);
}

/** Download text as a file (list export, config export, CSV export). */
export function downloadText(filename, text, type = "text/plain;charset=utf-8") {
    const blob = new Blob([text], {type});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

/** Simple prev/next pagination with total (aaPanel-style footer). */
export function Pagination({page, total, perPage, onPage, t, lang}) {
    const pages = Math.max(1, Math.ceil((total || 0) / perPage));
    if (total == null) return null;
    return (
        <div className="waf-pagination">
            <span className="waf-page-info">
                {t("waf.totalItems").replace("{n}", fmtNum(total, lang))}
            </span>
            <button type="button" className="btn-ghost" disabled={page <= 1}
                onClick={() => onPage(page - 1)}>
                {t("common.previous")}
            </button>
            <span>{fmtNum(page, lang)} / {fmtNum(pages, lang)}</span>
            <button type="button" className="btn-ghost" disabled={page >= pages}
                onClick={() => onPage(page + 1)}>
                {t("common.next")}
            </button>
        </div>
    );
}

/**
 * Inline SVG world map: countries shaded green by value (blocks or
 * requests), optional red centroid markers for top attackers and a
 * green protected-origin marker (Iran — the panel's home country).
 * `values` is {alpha2: number}; `markers` is [{code, label}].
 */
export function WorldMap({values = {}, markers = [], originCode = "IR", lang, t}) {
    const max = useMemo(
        () => Math.max(1, ...Object.values(values).map((v) => Number(v) || 0)),
        [values],
    );
    const fillFor = (code) => {
        const v = Number(values[code]) || 0;
        if (v <= 0) return "var(--surface-2)";
        const ratio = Math.sqrt(v / max);
        // Light -> strong green like the aaPanel map.
        const light = 88 - Math.round(ratio * 46);
        return `hsl(142 65% ${light}%)`;
    };
    const origin = WORLD_CENTROIDS[originCode];
    return (
        <div>
            <svg className="waf-map-svg" viewBox={WORLD_VIEWBOX} role="img"
                aria-label={t("waf.tabAttackMap")} dir="ltr">
                {Object.entries(WORLD_PATHS).map(([code, d]) => (
                    <path key={code} d={d} fill={fillFor(code)}>
                        <title>{countryName(code, lang)}{values[code] ? `: ${fmtNum(values[code], lang)}` : ""}</title>
                    </path>
                ))}
                {markers.map((m, i) => {
                    const c = WORLD_CENTROIDS[m.code];
                    if (!c) return null;
                    return (
                        <g key={`${m.code}-${i}`}>
                            <circle cx={c[0]} cy={c[1]} r="11" fill="#EF4444" fillOpacity="0.18" />
                            <circle cx={c[0]} cy={c[1]} r="4.5" fill="#EF4444">
                                <title>{m.label || countryName(m.code, lang)}</title>
                            </circle>
                        </g>
                    );
                })}
                {origin && (
                    <g>
                        <circle cx={origin[0]} cy={origin[1]} r="11" fill="#22C55E" fillOpacity="0.2" />
                        <circle cx={origin[0]} cy={origin[1]} r="5" fill="#16A34A" stroke="#fff" strokeWidth="1.5">
                            <title>{t("waf.protectedOrigin")}</title>
                        </circle>
                    </g>
                )}
            </svg>
            <div className="waf-legend">
                <span className="waf-legend-item">{t("waf.mapLow")}</span>
                <span className="waf-legend-dot" style={{background: "hsl(142 65% 82%)"}} />
                <span className="waf-legend-dot" style={{background: "hsl(142 65% 62%)"}} />
                <span className="waf-legend-dot" style={{background: "hsl(142 65% 42%)"}} />
                <span className="waf-legend-item">{t("waf.mapHigh")}</span>
                <span className="waf-legend-item">
                    <span className="waf-legend-dot" style={{background: "#EF4444"}} />
                    {t("waf.attackSource")}
                </span>
                <span className="waf-legend-item">
                    <span className="waf-legend-dot" style={{background: "#16A34A"}} />
                    {t("waf.protectedOrigin")}
                </span>
            </div>
        </div>
    );
}
