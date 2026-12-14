"use client";
import React, {createContext, useContext} from "react";
import {formatNumber, localeFor} from "../../utils/format";

/**
 * Shared helpers for the Cron page tabs (cron round): context, the
 * on/off switch, task-type / cycle human summaries and relative-time
 * formatting. Persian summaries use Persian digits throughout
 * («هر روز ساعت ۰۱:۳۰»); English stays English.
 */

export const CronContext = createContext(null);
export function useCron() {
    return useContext(CronContext);
}

export const TASK_TYPES = ["shell", "backup_database", "backup_directory", "access_url", "cut_log"];
export const CYCLE_KINDS = ["minutes", "hourly", "daily", "weekly", "monthly"];

/** On/off switch (WAF/Monitor pattern). Read-only users get a badge
 *  instead at the call site; this is only rendered for main admin. */
export function Switch({checked, onChange, disabled, label, small}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={!!checked}
            aria-label={label}
            className={`cron-switch${small ? " small" : ""}${checked ? " on" : ""}`}
            disabled={disabled}
            onClick={() => onChange(!checked)}
        >
            <span className="cron-switch-knob" />
        </button>
    );
}

/** Localized task-type label; unknown types render raw, never blank. */
export function typeLabel(type, t) {
    if (!type) return "—";
    const key = `cron.type.${type}`;
    const label = t(key);
    return label === key ? type : label;
}

/** Latin digits -> Persian digits in the Persian UI; untouched in English. */
export function localizeDigits(text, lang) {
    const str = String(text);
    if (lang !== "fa") return str;
    return str.replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

/** Zero-padded HH:MM with localized digits, e.g. ۰۱:۳۰ / 01:30. */
export function clockText(hour, minute, lang) {
    const pad = (n) => String(Number(n) || 0).padStart(2, "0");
    return localizeDigits(`${pad(hour)}:${pad(minute)}`, lang);
}

/**
 * Human execute-cycle summary (aaPanel "Execute cycle" column):
 * «هر ۵ دقیقه» / "Every 5 minutes", «هر روز ساعت ۰۱:۳۰» /
 * "Every day at 01:30", «هر هفته دوشنبه ساعت ۰۱:۳۰», «هر ماه روز ۱
 * ساعت ۰۱:۳۰», hourly «هر ساعت، دقیقه ۳۰». Missing fields fall back
 * to the contract defaults (minute/hour 0) so a partial cycle from
 * the API still renders a sentence, never "undefined".
 */
export function cycleSummary(cycle, t, lang) {
    if (!cycle || !cycle.kind) return "—";
    const num = (v) => formatNumber(Number(v) || 0, lang);
    switch (cycle.kind) {
        case "minutes": {
            const interval = Number(cycle.interval) || 1;
            if (interval === 1) return t("cron.summary.minuteOne");
            return t("cron.summary.minutes").replace("{n}", num(interval));
        }
        case "hourly":
            return t("cron.summary.hourly").replace("{m}", num(cycle.minute));
        case "daily":
            return t("cron.summary.daily")
                .replace("{time}", clockText(cycle.hour, cycle.minute, lang));
        case "weekly": {
            const dow = Number(cycle.day_of_week) || 0;
            return t("cron.summary.weekly")
                .replace("{day}", t(`cron.weekday.${dow}`))
                .replace("{time}", clockText(cycle.hour, cycle.minute, lang));
        }
        case "monthly":
            return t("cron.summary.monthly")
                .replace("{d}", num(cycle.day_of_month == null ? 1 : cycle.day_of_month))
                .replace("{time}", clockText(cycle.hour, cycle.minute, lang));
        default:
            return cycle.kind;
    }
}

/** Relative time ("in 5 minutes" / «۵ دقیقه دیگر») via Intl, so both
 *  languages read naturally. Past times render the same way. */
export function relativeTime(value, lang) {
    if (!value) return "—";
    const then = new Date(value).getTime();
    if (!Number.isFinite(then)) return String(value);
    const diffSeconds = Math.round((then - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(localeFor(lang), {numeric: "auto"});
    const abs = Math.abs(diffSeconds);
    if (abs < 3600) return rtf.format(Math.round(diffSeconds / 60), "minute");
    if (abs < 86400) return rtf.format(Math.round(diffSeconds / 3600), "hour");
    return rtf.format(Math.round(diffSeconds / 86400), "day");
}

/** Run duration: «۲ دقیقه و ۵ ثانیه» pieces joined, "2 min 5 s". */
export function durationText(seconds, t, lang) {
    if (seconds == null || !Number.isFinite(Number(seconds))) return "—";
    const total = Math.max(0, Math.round(Number(seconds)));
    const minutes = Math.floor(total / 60);
    const secs = total % 60;
    const num = (v) => formatNumber(v, lang);
    if (minutes === 0) return `${num(secs)} ${t("cron.unitSecond")}`;
    if (secs === 0) return `${num(minutes)} ${t("cron.unitMinute")}`;
    return lang === "fa"
        ? `${num(minutes)} ${t("cron.unitMinute")} و ${num(secs)} ${t("cron.unitSecond")}`
        : `${num(minutes)} ${t("cron.unitMinute")} ${num(secs)} ${t("cron.unitSecond")}`;
}
