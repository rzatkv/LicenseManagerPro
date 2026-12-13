"use client";
// License Manager Pro — v3.0.19 header calendar popover (follow-ups 5-8).
//
// FULLY OFFLINE and FULLY CUSTOM (اختصاصی): date conversion is done by
// algorithms bundled here — no external calendar API, no CDN library, no
// fetch of any kind for dates, conversions or occasions. The only
// "library" is the browser's built-in Intl (offline, part of the JS
// engine), used as the authority for the Hijri (Umm al-Qura) calendar,
// which has no closed-form arithmetic — the same calendar the app
// already renders in utils/format.js (islamic-umalqura).
//
// Canonical day representation: the Julian Day Number (JDN). Every
// system converts to/from JDN, which makes switching systems and
// comparing dates trivial. The JDN convention is jalaali-js's (the
// g2d/d2g pair below); all three systems are calibrated to it, and the
// node oracle (scripts/check-calendar-offline.mjs) verifies every
// conversion against Intl over 2016-2036 (and beyond) — if any constant
// below ever drifts, the oracle catches it.
//
//   Gregorian <-> JDN: jalaali-js g2d/d2g (Fliegel-Van Flandern family).
//   Jalali    <-> JDN: jalaali-js algorithm (BREAKS table + jalCal).
//   Hijri     <-> JDN: Intl islamic-umalqura is the authority.
//     JDN -> Hijri: Intl formatToParts (exact).
//     Hijri -> JDN: the civil (Kuwaiti 30-year) algorithm gives a seed
//       within ~1 day; a local search around the seed finds the exact
//       JDN whose Intl Hijri matches. Never hardcodes a Hijri date.
//
// Week starts on Saturday in all three systems (Persian-first,
// consistent across the popover).

const CALENDAR_SYSTEMS = ["jalali", "gregorian", "hijri"];

// ---- integer helpers (jalaali-js style: truncating division) ----
function div(a, b) {
    return ~~(a / b);
}

function mod(a, b) {
    return a - ~~(a / b) * b;
}

// ---- Gregorian <-> JDN (jalaali-js g2d/d2g) ----
function gregorianToJdnRaw(gy, gm, gd) {
    let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
    d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
    return d;
}

function jdnToGregorianRaw(jdn) {
    let j = 4 * jdn + 139361631;
    j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
    const i = div(mod(j, 1461), 4) * 5 + 308;
    const gd = div(mod(i, 153), 5) + 1;
    const gm = mod(div(i, 153), 12) + 1;
    const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
    return {year: gy, month: gm, day: gd};
}

export function gregorianToJdn(date) {
    return gregorianToJdnRaw(date.year, date.month, date.day);
}

export function jdnToGregorian(jdn) {
    return jdnToGregorianRaw(jdn);
}

// ---- Jalali <-> JDN (jalaali-js) ----
const JALALI_BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

function jalCal(jy) {
    const bl = JALALI_BREAKS.length;
    const gy = jy + 621;
    let leapJ = -14;
    let jp = JALALI_BREAKS[0];
    let jm;
    let jump;
    let leap;
    let leapG;
    let march;
    let n;
    let i;
    if (jy < jp || jy >= JALALI_BREAKS[bl - 1]) throw new Error("Invalid Jalaali year " + jy);
    for (i = 1; i < bl; i += 1) {
        jm = JALALI_BREAKS[i];
        jump = jm - jp;
        if (jy < jm) break;
        leapJ += div(jump, 33) * 8 + div(mod(jump, 33), 4);
        jp = jm;
    }
    n = jy - jp;
    leapJ += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
    if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
    leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
    march = 20 + leapJ - leapG;
    if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
    leap = mod(mod(n + 1, 33) - 1, 4);
    if (leap === -1) leap = 4;
    return {leap, gy, march};
}

export function isLeapJalaliYear(jy) {
    return jalCal(jy).leap === 0;
}

export function jalaliToJdn(date) {
    const r = jalCal(date.year);
    return gregorianToJdnRaw(r.gy, 3, r.march) + (date.month - 1) * 31 - div(date.month, 7) * (date.month - 7) + date.day - 1;
}

export function jdnToJalali(jdn) {
    const gy = jdnToGregorianRaw(jdn).year;
    let jy = gy - 621;
    const r = jalCal(jy);
    const jdn1f = gregorianToJdnRaw(gy, 3, r.march);
    let jd;
    let jm;
    let k = jdn - jdn1f;
    if (k >= 0) {
        if (k <= 185) {
            jm = 1 + div(k, 31);
            jd = mod(k, 31) + 1;
            return {year: jy, month: jm, day: jd};
        }
        k -= 186;
    } else {
        jy -= 1;
        k += 179;
        if (r.leap === 1) k += 1;
    }
    jm = 7 + div(k, 30);
    jd = mod(k, 30) + 1;
    return {year: jy, month: jm, day: jd};
}

// ---- Hijri <-> JDN (Intl islamic-umalqura is the authority) ----
let hijriFormatter = null;
function getHijriFormatter() {
    if (!hijriFormatter) {
        hijriFormatter = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
            year: "numeric",
            month: "numeric",
            day: "numeric",
            timeZone: "UTC",
        });
    }
    return hijriFormatter;
}

export function jdnToHijri(jdn) {
    const g = jdnToGregorianRaw(jdn);
    const parts = getHijriFormatter().formatToParts(new Date(Date.UTC(g.year, g.month - 1, g.day)));
    const out = {year: 0, month: 0, day: 0};
    for (const p of parts) {
        if (p.type === "year") out.year = Number(p.value);
        else if (p.type === "month") out.month = Number(p.value);
        else if (p.type === "day") out.day = Number(p.value);
    }
    return out;
}

// Civil (Kuwaiti arithmetic, 30-year cycle) Hijri -> JDN. Within ~1 day
// of the Umm al-Qura value — used only as the search seed below.
function hijriToJdnCivil(y, m, d) {
    return d + Math.ceil(29.5 * (m - 1)) + (y - 1) * 354 + Math.floor((3 + 11 * y) / 30) + 1948439 - 1;
}

export function hijriToJdn(date) {
    const seed = hijriToJdnCivil(date.year, date.month, date.day);
    // Search outward from the civil seed for the exact JDN whose Intl
    // Hijri date matches. Umm al-Qura and civil differ by at most a day
    // or two in practice; +-5 is a wide safety margin.
    const deltas = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
    for (const delta of deltas) {
        const candidate = seed + delta;
        const h = jdnToHijri(candidate);
        if (h.year === date.year && h.month === date.month && h.day === date.day) return candidate;
    }
    return seed;
}

// ---- generic dispatch ----
export function toJdn(system, date) {
    if (system === "jalali") return jalaliToJdn(date);
    if (system === "hijri") return hijriToJdn(date);
    return gregorianToJdn(date);
}

export function fromJdn(system, jdn) {
    if (system === "jalali") return jdnToJalali(jdn);
    if (system === "hijri") return jdnToHijri(jdn);
    return jdnToGregorian(jdn);
}

export function isValidSystem(system) {
    return CALENDAR_SYSTEMS.includes(system);
}

// ---- month info ----
export function daysInMonth(system, year, month) {
    if (system === "jalali") {
        if (month >= 1 && month <= 6) return 31;
        if (month >= 7 && month <= 11) return 30;
        if (month === 12) return isLeapJalaliYear(year) ? 30 : 29;
        return 0;
    }
    if (system === "gregorian") {
        if (month === 2) {
            const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
            return leap ? 29 : 28;
        }
        return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] || 0;
    }
    // Hijri: difference between the 1st of this month and the 1st of the next.
    const next = month === 12 ? {year: year + 1, month: 1, day: 1} : {year, month: month + 1, day: 1};
    return hijriToJdn(next) - hijriToJdn({year, month, day: 1});
}

export function isValidDate(system, year, month, day) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
    if (month < 1 || month > 12 || day < 1) return false;
    return day <= daysInMonth(system, year, month);
}

// Weekday offset of the 1st of the month in a Saturday-first grid:
// 0 = the 1st is a Saturday, 1 = Sunday, ..., 6 = Friday.
export function monthFirstWeekdayOffset(system, year, month) {
    const jdn = toJdn(system, {year, month, day: 1});
    const g = jdnToGregorianRaw(jdn);
    const jsDay = new Date(Date.UTC(g.year, g.month - 1, g.day)).getUTCDay(); // 0 Sun .. 6 Sat
    return (jsDay + 1) % 7;
}

// ---- today / Date helpers ----
// JDN of the local today (the user's own calendar day, not UTC).
export function todayJdn() {
    const now = new Date();
    return gregorianToJdnRaw(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function jdnToLocalDate(jdn) {
    const g = jdnToGregorianRaw(jdn);
    return new Date(g.year, g.month - 1, g.day, 12, 0, 0);
}

// ---- input parsing ----
// Accepts YYYY-MM-DD or YYYY/MM/DD, with Latin, Persian (۰-۹) or Arabic
// (٠-٩) digits. Returns {year, month, day} or null.
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
export function normalizeDigits(text) {
    let out = "";
    for (const ch of String(text)) {
        const fa = FA_DIGITS.indexOf(ch);
        if (fa !== -1) {
            out += String(fa);
            continue;
        }
        const ar = AR_DIGITS.indexOf(ch);
        if (ar !== -1) {
            out += String(ar);
            continue;
        }
        out += ch;
    }
    return out;
}

export function parseDateInput(text) {
    if (text == null) return null;
    const clean = normalizeDigits(String(text)).trim().replace(/\//g, "-");
    const m = /^(\d{1,4})-(\d{1,2})-(\d{1,2})$/.exec(clean);
    if (!m) return null;
    return {year: Number(m[1]), month: Number(m[2]), day: Number(m[3])};
}

// "YYYY-MM-DD" with Latin digits (for converter results).
export function formatDateParts(date) {
    const p = (n) => String(n).padStart(2, "0");
    return `${date.year}-${p(date.month)}-${p(date.day)}`;
}

// ---- universal date-picker helpers (v3.0.35 dev) --------------------
// The picker (components/DatePicker.js) needs these on top of the
// popover's engine; they live here so the picker and the popover can
// never disagree about a conversion. Nothing above is changed.

// Localize Latin digits for the UI language (fa -> Persian digits,
// everything else -> Latin). Mirrors the popover's local helper.
export function localizeDigits(text, lang) {
    if (lang !== "fa") return String(text);
    return String(text).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

// Strict Gregorian ISO "YYYY-MM-DD" -> {year, month, day} or null.
export function parseGregorianIso(value) {
    if (!value) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
    if (!m) return null;
    const date = {year: Number(m[1]), month: Number(m[2]), day: Number(m[3])};
    return isValidDate("gregorian", date.year, date.month, date.day) ? date : null;
}

// A date in any system -> Gregorian ISO. The picker ALWAYS emits this
// (the DB stores Gregorian); the display system never leaks into the
// stored value.
export function toGregorianIso(date, system) {
    return formatDateParts(fromJdn("gregorian", toJdn(system, date)));
}

// Parse typed text in the given system ("1405-09-12" / "1405/09/12",
// Latin, Persian or Arabic digits) -> Gregorian ISO, or null when the
// text is not a valid date in that system. Never throws.
export function parseTypedDate(text, system) {
    const parsed = parseDateInput(text);
    if (!parsed || !isValidSystem(system)) return null;
    if (!isValidDate(system, parsed.year, parsed.month, parsed.day)) return null;
    return toGregorianIso(parsed, system);
}

// Numeric "YYYY-MM-DD" of a Gregorian ISO, rendered in the given
// system with the UI language's digits. This is what the picker's text
// field shows: the stored value is always Gregorian, the SHOWN value
// is always in the display system (default Jalali). Unparseable input
// is returned as-is so a caller never loses what was typed.
export function formatIsoInSystem(iso, system, lang) {
    const g = parseGregorianIso(iso);
    if (!g) return iso || "";
    if (!isValidSystem(system)) system = "jalali";
    return localizeDigits(formatDateParts(fromJdn(system, gregorianToJdn(g))), lang);
}

export {CALENDAR_SYSTEMS};
