"use client";
/**
 * System currency helpers (2026-12-15).
 *
 * Product period prices are whole amounts in the system currency
 * (Settings -> General: تومان/toman or ریال/rial), stored exactly as
 * entered. Switching the setting only relabels amounts — nothing is
 * ever converted here or on the backend.
 */
export const SYSTEM_CURRENCIES = ["toman", "rial"];

/** Normalize a stored setting value; unknown values fall back to toman. */
export function normalizeCurrency(value) {
    return SYSTEM_CURRENCIES.includes(value) ? value : "toman";
}

/** Grouped amount in the UI language's digits (fa: Persian digits). */
export function formatAmount(amount, lang) {
    const value = Number(amount) || 0;
    try {
        return new Intl.NumberFormat(lang === "fa" ? "fa-IR" : "en-US").format(value);
    } catch (e) {
        return String(value);
    }
}

/** "۵۰٬۰۰۰ تومان" / "50,000 Toman" — amount plus its currency label.
 * The label comes from i18n (currency.toman / currency.rial) so the
 * Persian UI stays Persian and the English UI stays English. */
export function formatPrice(amount, currency, lang, t) {
    return `${formatAmount(amount, lang)} ${t(`currency.${normalizeCurrency(currency)}`)}`;
}

/** Human file size for version files (B/KB/MB/GB, localized digits). */
export function formatFileSize(bytes, lang) {
    const value = Number(bytes) || 0;
    const units = ["B", "KB", "MB", "GB"];
    let size = value;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit += 1;
    }
    const rounded = unit === 0 ? String(size) : size.toFixed(size >= 100 ? 0 : 1);
    return `${formatAmount(Number(rounded), lang)} ${units[unit]}`;
}
