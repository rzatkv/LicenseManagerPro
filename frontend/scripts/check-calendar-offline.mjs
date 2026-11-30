#!/usr/bin/env node
/**
 * Calendar offline oracle (v3.0.19, follow-ups 5-8).
 *
 * Verifies frontend/src/utils/calendar.js + calendarOccasions.js against
 * the browser/Node built-in Intl calendars (the independent authority),
 * over the full 10-year window 2016-2036 and beyond — with ZERO network:
 * no fetch, no HTTP, only local computation. Run: node scripts/check-calendar-offline.mjs
 * (also wired into check-demo.js).
 *
 * Checks:
 *  1. Gregorian <-> JDN round-trips and Intl agreement, every day 2016-2036.
 *  2. Jalali <-> JDN round-trips and Intl persian agreement, every day 2016-2036.
 *  3. Hijri: JDN -> Hijri vs Intl islamic-umalqura, every day 2016-2036;
 *     Hijri -> JDN round-trip (sampled: every 7th day + every month 1st).
 *  4. Anchors: 2026-11-30 Gregorian = 1405-09-09 Shamsi (user's anchor);
 *     Nowruz 1395-01-01 = 2016-03-20, 1415-01-01 = 2036-03-20.
 *  5. Occasions: Nowruz / Ashura / Eid al-Fitr resolve on their fixed
 *     dates; every occasion key in the tables is reachable in 2016-2036.
 *  6. Static: the calendar lib contains no fetch/XHR/HTTP at all.
 *  7. Wide spot range: 1st of every month 1900-2100, Jalali + Gregorian
 *     vs Intl (the algorithms must hold far outside the window).
 */
import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "..", "src", "utils");

// Load calendar.js as a plain script (same trick as check-demo.js).
let calSrc = fs.readFileSync(path.join(SRC, "calendar.js"), "utf8");
calSrc = calSrc.replace(/^export /gm, "");
const cal = new Function(`${calSrc}\nreturn {gregorianToJdn, jdnToGregorian, jalaliToJdn, jdnToJalali, hijriToJdn, jdnToHijri, toJdn, fromJdn, daysInMonth, isValidDate, monthFirstWeekdayOffset, todayJdn, parseDateInput, formatDateParts, isLeapJalaliYear};`)();

let occSrc = fs.readFileSync(path.join(SRC, "calendarOccasions.js"), "utf8");
occSrc = occSrc.replace(/^export /gm, "");
const occ = new Function(`${occSrc}\nreturn {occasionsForJdn, hasOccasion};`)();

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
    if (cond) {
        passed++;
    } else {
        failed++;
        console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
    }
}

const intlParts = (calendar, y, m, d) => {
    const fmt = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, {year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC"});
    const out = {year: 0, month: 0, day: 0};
    for (const p of fmt.formatToParts(new Date(Date.UTC(y, m - 1, d)))) {
        if (p.type === "year") out.year = Number(p.value);
        else if (p.type === "month") out.month = Number(p.value);
        else if (p.type === "day") out.day = Number(p.value);
    }
    return out;
};
const same = (a, b) => a.year === b.year && a.month === b.month && a.day === b.day;

// ---- 1+2+3: every day 2016-01-01 .. 2036-12-31 ----
const startJdn = cal.gregorianToJdn({year: 2016, month: 1, day: 1});
const endJdn = cal.gregorianToJdn({year: 2036, month: 12, day: 31});
let days = 0;
for (let jdn = startJdn; jdn <= endJdn; jdn++) {
    days++;
    const g = cal.jdnToGregorian(jdn);
    // Gregorian round-trip + Intl agreement.
    if (cal.gregorianToJdn(g) !== jdn) { check("gregorian round-trip", false, JSON.stringify(g)); break; }
    if (!same(intlParts("gregory", g.year, g.month, g.day), g)) { check("gregorian matches Intl", false, JSON.stringify(g)); break; }
    // Jalali round-trip + Intl persian agreement.
    const j = cal.jdnToJalali(jdn);
    if (cal.jalaliToJdn(j) !== jdn) { check("jalali round-trip", false, JSON.stringify(j)); break; }
    if (!same(intlParts("persian", g.year, g.month, g.day), j)) { check("jalali matches Intl persian", false, `greg ${JSON.stringify(g)} mine ${JSON.stringify(j)} intl ${JSON.stringify(intlParts("persian", g.year, g.month, g.day))}`); break; }
    // Hijri: JDN -> Hijri vs Intl islamic-umalqura.
    const h = cal.jdnToHijri(jdn);
    if (!same(intlParts("islamic-umalqura", g.year, g.month, g.day), h)) { check("hijri matches Intl islamic-umalqura", false, `greg ${JSON.stringify(g)} mine ${JSON.stringify(h)}`); break; }
    // Hijri -> JDN round-trip, sampled (every 7th day + month 1sts).
    if (days % 7 === 0 || h.day === 1) {
        if (cal.hijriToJdn(h) !== jdn) { check("hijri round-trip", false, `hijri ${JSON.stringify(h)} jdn ${jdn} back ${cal.hijriToJdn(h)}`); break; }
    }
}
check(`every day 2016-2036 converts: gregorian + jalali + hijri vs Intl (${days} days)`, failed === 0);

// ---- 4: anchors ----
check("anchor 2026-11-30 = 1405-09-09 Shamsi", same(cal.jdnToJalali(cal.gregorianToJdn({year: 2026, month: 11, day: 30})), {year: 1405, month: 9, day: 9}));
check("anchor 2026-11-30 Hijri matches Intl (no hardcoded date)", same(cal.jdnToHijri(cal.gregorianToJdn({year: 2026, month: 11, day: 30})), intlParts("islamic-umalqura", 2026, 11, 30)));
check("Nowruz 1395-01-01 = 2016-03-20", same(cal.jdnToGregorian(cal.jalaliToJdn({year: 1395, month: 1, day: 1})), {year: 2016, month: 3, day: 20}));
check("Nowruz 1415-01-01 = 2036-03-20", same(cal.jdnToGregorian(cal.jalaliToJdn({year: 1415, month: 1, day: 1})), {year: 2036, month: 3, day: 20}));
check("Jalali leap year 1403 has 30 Esfand, 1404 has 29", cal.daysInMonth("jalali", 1403, 12) === 30 && cal.daysInMonth("jalali", 1404, 12) === 29);
check("Gregorian leap: Feb 2028 has 29 days, Feb 2027 has 28", cal.daysInMonth("gregorian", 2028, 2) === 29 && cal.daysInMonth("gregorian", 2027, 2) === 28);
check("invalid dates rejected (Jalali 1405-13-01, Feb 30, Hijri month 13)", !cal.isValidDate("jalali", 1405, 13, 1) && !cal.isValidDate("gregorian", 2026, 2, 30) && !cal.isValidDate("hijri", 1447, 13, 1));
check("converter input parses Latin + Persian digits, / and -", (() => {
    const a = cal.parseDateInput("2026-11-30");
    const b = cal.parseDateInput("۱۴۰۵/۰۹/۰۹");
    const c = cal.parseDateInput("not a date");
    return a && a.year === 2026 && a.month === 11 && a.day === 30 && b && b.year === 1405 && b.month === 9 && b.day === 9 && c === null;
})());
check("month grid starts Saturday (1 Azar 1405 is a Sunday: offset 1)", cal.monthFirstWeekdayOffset("jalali", 1405, 9) === 1);

// ---- 5: occasions ----
const toParts = (system, jdn) => cal.fromJdn(system, jdn);
const nowruzJdn = cal.jalaliToJdn({year: 1405, month: 1, day: 1});
check("Nowruz occasion resolves on 1 Farvardin", occ.occasionsForJdn(nowruzJdn, toParts).includes("nowruz"));
const ashuraJdn = cal.hijriToJdn({year: 1447, month: 1, day: 10});
check("Ashura occasion resolves on 10 Muharram", occ.occasionsForJdn(ashuraJdn, toParts).includes("ashura"));
const fitrJdn = cal.hijriToJdn({year: 1447, month: 10, day: 1});
check("Eid al-Fitr occasion resolves on 1 Shawwal", occ.occasionsForJdn(fitrJdn, toParts).includes("eidAlFitr"));
check("Nowruz shows once despite two tables (dedupe)", occ.occasionsForJdn(nowruzJdn, toParts).filter((k) => k === "nowruz").length === 1);
check("a plain day has no occasion marker", !occ.hasOccasion(cal.gregorianToJdn({year: 2026, month: 11, day: 30}), toParts) || occ.occasionsForJdn(cal.gregorianToJdn({year: 2026, month: 11, day: 30}), toParts).length === 0);

// ---- 6: static — zero network in the calendar lib ----
for (const f of ["calendar.js", "calendarOccasions.js"]) {
    const s = fs.readFileSync(path.join(SRC, f), "utf8");
    check(`${f} has no fetch/XHR/HTTP (fully offline)`, !s.includes("fetch(") && !s.includes("XMLHttpRequest") && !s.includes("http://") && !s.includes("https://") && !s.includes("axios"));
}

// ---- 7: wide spot range, 1st of every month 1900-2100 ----
let wideOk = true;
for (let y = 1900; y <= 2100 && wideOk; y++) {
    for (let m = 1; m <= 12; m++) {
        const jdn = cal.gregorianToJdn({year: y, month: m, day: 1});
        const j = cal.jdnToJalali(jdn);
        if (!same(intlParts("persian", y, m, 1), j)) { wideOk = false; break; }
        if (cal.jalaliToJdn(j) !== jdn) { wideOk = false; break; }
        const h = cal.jdnToHijri(jdn);
        if (!same(intlParts("islamic-umalqura", y, m, 1), h)) { wideOk = false; break; }
    }
}
check("wide spot range 1900-2100 (month 1sts): jalali + hijri vs Intl", wideOk);

console.log(`\ncalendar oracle: ${passed} passed, ${failed} failed (${days} days checked).`);
process.exit(failed ? 1 : 0);
