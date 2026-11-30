// Locale-aware date formatting for table cells and chart labels.
// The backend stores ISO timestamps; the UI must never show them raw.
// fa -> "fa-IR" (Persian digits and month names), everything else -> "en-US".
// Calendar (v3.0): the admin picks Gregorian / Jalali / Hijri in Settings
// (General tab); the choice is stored in localStorage under "lmp-calendar"
// and read here on EVERY call, so saving the setting takes effect
// immediately with no reload. Intl renders each calendar:
//   gregorian -> -u-ca-gregory, jalali -> -u-ca-persian,
//   hijri -> -u-ca-islamic-umalqura.

export function localeFor(lang) {
    return lang === "fa" ? "fa-IR" : "en-US";
}

export function calendarFor() {
    try {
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

function parseDate(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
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

// Short month name for chart labels, in the current language.
export function formatMonthShort(date, lang) {
    return date.toLocaleDateString(calendarLocale(lang), {month: "short"});
}

// Short day label for the 14-day trend chart, e.g. "Nov 25" / "۴ آذر".
export function formatDayShort(date, lang) {
    return date.toLocaleDateString(calendarLocale(lang), {month: "short", day: "numeric"});
}
