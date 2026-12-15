// Display formatting for returned values (Reza, 2026-12-15):
// «اطلاعات تاریخ تولد که برمیگرده از جیبیت اعشار بزار و با اعداد
// فارسی نشونش بده. تمام چیزایی که برمیگرده اعدادش فارسی باشه» —
// dates render with slashes (۱۴۰۵/۰۹/۲۴) and, in the Persian UI,
// every digit in a returned value renders as a Persian digit.
// English UI keeps Latin digits. Stored/copied values stay plain —
// this is display only.
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export function jibitFaDigits(text, lang) {
    const str = String(text);
    return lang === "fa"
        ? str.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]) : str;
}
export function jibitDisplayValue(key, value, lang) {
    if (value === null || value === undefined || value === "") return "—";
    const text = String(value).trim();
    // Date fields (birthDate, registerDate, establishmentDate, …)
    // arrive as Jalali YYYYMMDD (or with separators): show slashes.
    if (/date$/i.test(String(key || ""))) {
        const digits = text.replace(/[^0-9]/g, "");
        if (/^\d{8}$/.test(digits)) {
            return jibitFaDigits(
                `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6, 8)}`,
                lang);
        }
        if (/^\d{6}$/.test(digits)) {
            return jibitFaDigits(
                `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 6)}`,
                lang);
        }
    }
    return jibitFaDigits(text, lang);
}

