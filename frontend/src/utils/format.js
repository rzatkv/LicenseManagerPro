"use client";
// Locale-aware date formatting for table cells and chart labels.
// The backend stores ISO timestamps; the UI must never show them raw.
// fa -> "fa-IR" (Persian digits and month names), everything else -> "en-US".
// Calendar (v3.0): the admin picks Gregorian / Jalali / Hijri; v3.0.35
// the per-admin `calendar_system` preference is the source of truth
// (localStorage fallback "lmp.calendar.system", see calendarSystem.js),
// and the site-wide Settings `date_calendar` ("lmp-calendar") is only
// the fallback for an admin who never picked one. Intl renders each
// calendar:
//   gregorian -> -u-ca-gregory, jalali -> -u-ca-persian,
//   hijri -> -u-ca-islamic-umalqura.

export function localeFor(lang) {
    return lang === "fa" ? "fa-IR" : "en-US";
}

export function calendarFor() {
    try {
        // Per-admin choice first (v3.0.35 precedence), then the
        // site-wide Settings choice.
        const perAdmin = typeof localStorage !== "undefined" ? localStorage.getItem("lmp.calendar.system") : null;
        if (perAdmin === "jalali") return "persian";
        if (perAdmin === "hijri") return "islamic-umalqura";
        if (perAdmin === "gregorian") return "gregory";
        const stored = typeof localStorage !== "undefined" ? localStorage.getItem("lmp-calendar") : null;
        if (stored === "jalali") return "persian";
        if (stored === "hijri") return "islamic-umalqura";
        if (stored === "gregorian") return "gregory";
    } catch (e) { /* storage unavailable: Jalali default */ }
    // v3.0.19 fix: no stored choice yet -> Jalali (Shamsi) default.
    return "persian";
}

function calendarLocale(lang) {
    return `${localeFor(lang)}-u-ca-${calendarFor()}`;
}

// The display system as an explicit value ("jalali" | "gregorian" |
// "hijri", default "jalali") — the per-admin `calendar_system`
// fallback key ("lmp.calendar.system") first, then the site-wide
// Settings choice ("lmp-calendar"). Call sites that take the system
// as a parameter (the universal date picker, Agent 3's display pass)
// use formatDateInSystem/formatDateTimeInSystem with this value
// instead of reading storage inside the formatter.
export function displayCalendarSystem() {
    try {
        const perAdmin = typeof localStorage !== "undefined" ? localStorage.getItem("lmp.calendar.system") : null;
        if (perAdmin === "jalali" || perAdmin === "gregorian" || perAdmin === "hijri") return perAdmin;
        const stored = typeof localStorage !== "undefined" ? localStorage.getItem("lmp-calendar") : null;
        if (stored === "jalali" || stored === "gregorian" || stored === "hijri") return stored;
    } catch (e) { /* storage unavailable: Jalali default */ }
    return "jalali";
}

function intlCalendarFor(system) {
    if (system === "hijri") return "islamic-umalqura";
    if (system === "gregorian") return "gregory";
    return "persian";
}

function calendarLocaleFor(lang, system) {
    return `${localeFor(lang)}-u-ca-${intlCalendarFor(system)}`;
}

function parseDate(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

// Short date in an EXPLICIT display system, e.g. "۴ آذر ۱۴۰۵" (jalali)
// / "Dec 3, 2026" (gregorian). Empty -> "—", unparseable -> the raw
// string (never blank, never a crash). The system is a parameter on
// purpose: no localStorage read inside the formatter, so a seeded /
// programmatically set value renders in the display system on the
// FIRST render, not as raw Gregorian ISO (AutoDS parent-live-check
// lesson — the picker text must go through this too).
export function formatDateInSystem(value, system, lang) {
    if (!value) return "—";
    const d = parseDate(value);
    if (!d) return String(value);
    return d.toLocaleDateString(calendarLocaleFor(lang, system), {
        year: "numeric",
        month: "short",
        day: "numeric",
    });
}

// Date + time in an EXPLICIT display system (same contract as above).
export function formatDateTimeInSystem(value, system, lang) {
    if (!value) return "—";
    const d = parseDate(value);
    if (!d) return String(value);
    return d.toLocaleString(calendarLocaleFor(lang, system), {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
}

// Short date, e.g. "Nov 25, 2026" / "۴ آذر ۱۴۰۵".
export function formatDate(value, lang) {
    const d = parseDate(value);
    if (!d) return value ? String(value) : "";
    return d.toLocaleDateString(calendarLocale(lang), {
        year: "numeric",
        month: "short",
        day: "numeric",
    });
}

// Date + time, e.g. "Nov 25, 2026, 10:24 AM".
export function formatDateTime(value, lang) {
    const d = parseDate(value);
    if (!d) return value ? String(value) : "";
    return d.toLocaleString(calendarLocale(lang), {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
}

// Grouped number, e.g. "۱٬۲۵۰٬۰۰۰" (fa) / "1,250,000" (en).
// Null / non-numeric renders as an em dash, never as 0.
export function formatNumber(value, lang) {
    if (value === null || value === undefined || value === "") return "—";
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString(localeFor(lang)) : String(value);
}

// Currency amount with a localized unit label, e.g. "۱٬۲۵۰٬۰۰۰ ریال"
// (fa) / "1,250,000 Rials" (en). The "rial" label matches the
// dashboard SMS-balance unit (dashboard.smsBalanceUnit); unknown
// units render raw after the amount, and a missing unit is omitted.
export function formatCurrency(value, unit, lang) {
    const amount = formatNumber(value, lang);
    const u = String(unit || "").trim().toLowerCase();
    const label = u === "rial" ? (lang === "fa" ? "ریال" : "Rials") : String(unit || "").trim();
    return label ? `${amount} ${label}` : amount;
}

// Short month name for chart labels, in an EXPLICIT display system.
export function formatMonthShortInSystem(date, system, lang) {
    return date.toLocaleDateString(calendarLocaleFor(lang, system), {month: "short"});
}

// Short day label for the 14-day trend chart, in an EXPLICIT display
// system, e.g. "Nov 25" / "۴ آذر".
export function formatDayShortInSystem(date, system, lang) {
    return date.toLocaleDateString(calendarLocaleFor(lang, system), {month: "short", day: "numeric"});
}

// Short month name for chart labels, in the current language.
export function formatMonthShort(date, lang) {
    return date.toLocaleDateString(calendarLocale(lang), {month: "short"});
}

// Short day label for the 14-day trend chart, e.g. "Nov 25" / "۴ آذر".
export function formatDayShort(date, lang) {
    return date.toLocaleDateString(calendarLocale(lang), {month: "short", day: "numeric"});
}
