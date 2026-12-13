"use client";
// License Manager Pro — v3.0.19 header calendar occasions (follow-up 5).
//
// FULLY OFFLINE: fixed month-day tables, bundled here, zero network.
// Every occasion repeats on the same month-day every year, so the tables
// cover 2016-2036 (and any other year) automatically — no per-year data
// to go stale during an internet shutdown. Each entry is an i18n key
// (calendar.occasion.* in translations.js, fa + en); the lookup returns
// the keys and the component renders them in the app's current language.
//
// Lookup converts the day to ALL THREE systems and checks all three
// tables, so an occasion only needs its home system. Keys are deduped,
// so Nowruz (1 Farvardin = 21 March) shows once, not twice.

// [month, day, i18n key]
const JALALI_OCCASIONS = [
    [1, 1, "nowruz"],
    [1, 2, "nowruzHoliday"],
    [1, 3, "nowruzHoliday"],
    [1, 4, "nowruzHoliday"],
    [1, 12, "islamicRepublicDay"],
    [1, 13, "sizdahBedar"],
    [3, 14, "khomeiniDemise"],
    [3, 15, "khordad15"],
    [4, 7, "haftTir"],
    [6, 8, "shahrivar8"],
    [6, 17, "shahrivar17"],
    [8, 13, "aban13"],
    [11, 12, "bahman12"],
    [11, 22, "revolutionDay"],
    [12, 29, "oilNationalization"],
    [7, 1, "schoolStart"],
    [9, 16, "studentDay"],
];

const HIJRI_OCCASIONS = [
    [1, 1, "islamicNewYear"],
    [1, 9, "tasua"],
    [1, 10, "ashura"],
    [3, 12, "prophetBirthday"],
    [3, 17, "prophetBirthday"],
    [7, 13, "aliBirthday"],
    [7, 27, "mabath"],
    [8, 3, "husaynBirthday"],
    [8, 15, "mahdiBirthday"],
    [9, 1, "ramadanBegins"],
    [9, 21, "aliMartyrdom"],
    [10, 1, "eidAlFitr"],
    [12, 10, "eidAlAdha"],
    [12, 18, "eidAlGhadir"],
];

const GREGORIAN_OCCASIONS = [
    [1, 1, "newYear"],
    [2, 14, "valentinesDay"],
    [3, 8, "womensDay"],
    [3, 20, "happinessDay"],
    [3, 21, "nowruz"],
    [4, 22, "earthDay"],
    [4, 23, "bookDay"],
    [5, 1, "labourDay"],
    [5, 15, "familiesDay"],
    [6, 5, "environmentDay"],
    [9, 21, "peaceDay"],
    [10, 10, "mentalHealthDay"],
    [12, 10, "humanRightsDay"],
    [12, 25, "christmasDay"],
    [12, 31, "newYearsEve"],
];

// Occasion i18n keys for a JDN, in display order: Jalali, then Hijri,
// then Gregorian. `toParts` converts the JDN to one {year, month, day}
// per system — the caller passes fromJdn for each system so this file
// stays free of the conversion code.
export function occasionsForJdn(jdn, toParts) {
    const seen = new Set();
    const out = [];
    const push = (key) => {
        if (!seen.has(key)) {
            seen.add(key);
            out.push(key);
        }
    };
    const jalali = toParts("jalali", jdn);
    for (const [m, d, key] of JALALI_OCCASIONS) {
        if (jalali.month === m && jalali.day === d) push(key);
    }
    const hijri = toParts("hijri", jdn);
    for (const [m, d, key] of HIJRI_OCCASIONS) {
        if (hijri.month === m && hijri.day === d) push(key);
    }
    const gregorian = toParts("gregorian", jdn);
    for (const [m, d, key] of GREGORIAN_OCCASIONS) {
        if (gregorian.month === m && gregorian.day === d) push(key);
    }
    return out;
}

// Does this JDN have any occasion? (For the grid marker dot.)
export function hasOccasion(jdn, toParts) {
    return occasionsForJdn(jdn, toParts).length > 0;
}
