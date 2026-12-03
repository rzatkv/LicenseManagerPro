#!/usr/bin/env node
/**
 * Weather / season logic checks (v3.0.25) — plain node, no dependencies.
 * Imports frontend/src/utils/weather.js directly (it is pure ESM: no
 * React, no app imports) and asserts the shared contract:
 *
 * - TEHRAN_DEFAULT + PROVIDERS shapes.
 * - getSeason uses the SHAMSI MONTH directly (user spec, authoritative
 *   — NOT Gregorian solstice/equinox dates, NOT meteorological
 *   Dec–Feb): Farvardin/Ordibehesht/Khordad = spring,
 *   Tir/Mordad/Shahrivar = summer, Mehr/Aban/Azar = autumn,
 *   Dey/Bahman/Esfand = winter; southern hemisphere inverted. The
 *   Shamsi date of every test day is asserted too, so a converter
 *   drift fails loudly here instead of silently passing a wrong season.
 * - normalizeCondition mappings for all three providers (incl. the
 *   WeatherAPI thunder-precedence edge cases).
 * - resolveWeather fallback chain (stubbed fetchFn, no network).
 *
 * Usage: node scripts/check-weather.mjs
 */
import {
    PROVIDERS,
    TEHRAN_DEFAULT,
    getDayPart,
    getSeason,
    getSunTimes,
    normalizeCondition,
    parseTodOverride,
    resolveWeather,
} from "../src/utils/weather.js";
import {gregorianToJdn, jdnToJalali} from "../src/utils/calendar.js";

let failures = 0;

function check(actual, expected, label) {
    if (actual !== expected) {
        failures += 1;
        console.error(`FAIL: ${label}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
    }
}

// Local-time dates (month/day are what getSeason reads; ISO strings
// would shift a day under some timezones).
const d = (month, day, year = 2026) => new Date(year, month - 1, day);
const TEHRAN_LAT = 35.6892;
const SYDNEY_LAT = -33.86;

// --- shared shapes ---------------------------------------------------------
check(
    JSON.stringify(TEHRAN_DEFAULT),
    JSON.stringify({name: "Tehran", country: "Iran", countryCode: "IR", latitude: 35.6892, longitude: 51.3890}),
    "TEHRAN_DEFAULT",
);
check(PROVIDERS.length, 3, "PROVIDERS length");
check(PROVIDERS[0].id, "open-meteo", "PROVIDERS[0]");
check(PROVIDERS[0].needsKey, false, "open-meteo needsKey");
check(PROVIDERS[1].id, "openweathermap", "PROVIDERS[1]");
check(PROVIDERS[1].needsKey, true, "openweathermap needsKey");
check(PROVIDERS[2].id, "weatherapi", "PROVIDERS[2]");

// --- seasons: SHAMSI month mapping (authoritative spec) --------------------
// Farvardin/Ordibehesht/Khordad (1–3) = spring; Tir/Mordad/Shahrivar
// (4–6) = summer; Mehr/Aban/Azar (7–9) = autumn; Dey/Bahman/Esfand
// (10–12) = winter. The Shamsi date of each Gregorian test day is
// asserted first (via the same calendar.js converter getSeason uses),
// so a converter drift fails here instead of silently passing a wrong
// season.
const SHAMSI_MONTHS = [
    "Farvardin", "Ordibehesht", "Khordad", "Tir", "Mordad", "Shahrivar",
    "Mehr", "Aban", "Azar", "Dey", "Bahman", "Esfand",
];

function checkSeason(lat, year, month, day, shamsiMonth, shamsiDay, expected, label) {
    const jalali = jdnToJalali(gregorianToJdn({year, month, day}));
    check(jalali.month, shamsiMonth, `${label}: Shamsi month`);
    check(jalali.day, shamsiDay, `${label}: Shamsi day (${SHAMSI_MONTHS[shamsiMonth - 1]})`);
    check(getSeason(lat, d(month, day, year)), expected, label);
}

// Northern hemisphere — every Shamsi boundary from the spec.
checkSeason(TEHRAN_LAT, 2026, 12, 2, 9, 11, "autumn", "Azar 11 (Dec 2, today) = autumn");
checkSeason(TEHRAN_LAT, 2026, 12, 21, 9, 30, "autumn", "Azar 30 = autumn");
checkSeason(TEHRAN_LAT, 2026, 12, 22, 10, 1, "winter", "Dey 1 = winter");
checkSeason(TEHRAN_LAT, 2027, 3, 20, 12, 29, "winter", "Esfand 29 = winter");
checkSeason(TEHRAN_LAT, 2026, 3, 21, 1, 1, "spring", "Farvardin 1 = spring");
checkSeason(TEHRAN_LAT, 2026, 6, 21, 3, 31, "spring", "Khordad 31 = spring");
checkSeason(TEHRAN_LAT, 2026, 6, 22, 4, 1, "summer", "Tir 1 = summer");
checkSeason(TEHRAN_LAT, 2026, 9, 22, 6, 31, "summer", "Shahrivar 31 = summer");
checkSeason(TEHRAN_LAT, 2026, 9, 23, 7, 1, "autumn", "Mehr 1 = autumn");
// Mid-season spot checks (north).
check(getSeason(TEHRAN_LAT, d(1, 15)), "winter", "Jan 15 (Dey 26) = winter");
check(getSeason(TEHRAN_LAT, d(4, 15)), "spring", "Apr 15 (Farvardin 26) = spring");
check(getSeason(TEHRAN_LAT, d(7, 15)), "summer", "Jul 15 (Tir 24) = summer");
check(getSeason(TEHRAN_LAT, d(10, 15)), "autumn", "Oct 15 (Mehr 23) = autumn");
// The equator counts as north.
check(getSeason(0, d(12, 2)), "autumn", "equator Dec 2 = autumn");

// --- seasons: southern hemisphere inversion (Sydney, -33.86) --------------
check(getSeason(SYDNEY_LAT, d(12, 2)), "spring", "Sydney Azar 11 = spring (autumn inverted)");
check(getSeason(SYDNEY_LAT, d(12, 22)), "summer", "Sydney Dey 1 = summer (winter inverted)");
check(getSeason(SYDNEY_LAT, d(3, 21)), "autumn", "Sydney Farvardin 1 = autumn (spring inverted)");
check(getSeason(SYDNEY_LAT, d(6, 22)), "winter", "Sydney Tir 1 = winter (summer inverted)");
check(getSeason(SYDNEY_LAT, d(1, 15)), "summer", "Sydney Jan 15 = summer");
check(getSeason(SYDNEY_LAT, d(7, 15)), "winter", "Sydney Jul 15 = winter");

// --- condition normalisation -----------------------------------------------
check(normalizeCondition("open-meteo", 0), "sunny", "WMO 0 sunny");
check(normalizeCondition("open-meteo", 3), "cloudy", "WMO 3 cloudy");
check(normalizeCondition("open-meteo", 61), "rain", "WMO 61 rain");
check(normalizeCondition("open-meteo", 71), "snow", "WMO 71 snow");
check(normalizeCondition("open-meteo", 95), "storm", "WMO 95 storm");
check(normalizeCondition("open-meteo", 4), null, "WMO 4 unknown -> null");
check(normalizeCondition("open-meteo", {weather_code: 1}), "cloudy", "WMO object form");
check(normalizeCondition("openweathermap", 800), "sunny", "OWM 800 sunny");
check(normalizeCondition("openweathermap", 200), "storm", "OWM 200 storm");
check(normalizeCondition("openweathermap", 500), "rain", "OWM 500 rain");
check(normalizeCondition("openweathermap", 600), "snow", "OWM 600 snow");
check(normalizeCondition("openweathermap", 801), "cloudy", "OWM 801 cloudy");
check(normalizeCondition("openweathermap", 900), null, "OWM 900 unknown -> null");
check(normalizeCondition("weatherapi", 1000), "sunny", "WeatherAPI 1000 sunny");
check(normalizeCondition("weatherapi", 1003), "cloudy", "WeatherAPI 1003 cloudy");
check(normalizeCondition("weatherapi", 1180), "rain", "WeatherAPI 1180 rain");
check(normalizeCondition("weatherapi", 1210), "snow", "WeatherAPI 1210 snow");
// Thunder takes precedence over rain/snow.
check(normalizeCondition("weatherapi", 1273), "storm", "WeatherAPI 1273 thunder, not rain");
check(normalizeCondition("weatherapi", 1276), "storm", "WeatherAPI 1276 thunder, not rain");
check(normalizeCondition("weatherapi", 1282), "storm", "WeatherAPI 1282 thunder, not snow");
check(normalizeCondition("weatherapi", 1087), "storm", "WeatherAPI 1087 storm");
check(normalizeCondition("weatherapi", 1279), "snow", "WeatherAPI 1279 snow");
check(normalizeCondition("weatherapi", 9999), null, "WeatherAPI unknown -> null");

// --- fallback chain (stubbed fetch, no network) -----------------------------
const alwaysFail = async () => {
    throw new Error("down");
};
const failSelected = async (id) => {
    if (id === "openweathermap") throw new Error("down");
    return {condition: "rain", temperatureC: 10, windSpeedKmh: 5, windDirectionDeg: 90};
};

const rAllFail = await resolveWeather("openweathermap", TEHRAN_DEFAULT, "K", alwaysFail);
check(rAllFail.condition, null, "resolve: all fail -> condition null");
check(rAllFail.source, "season-only", "resolve: all fail -> season-only");
const rFallback = await resolveWeather("openweathermap", TEHRAN_DEFAULT, "K", failSelected);
check(rFallback.condition, "rain", "resolve: fallback -> rain");
check(rFallback.source, "fallback-open-meteo", "resolve: fallback -> fallback-open-meteo");
check(rFallback.provider, "open-meteo", "resolve: fallback -> provider open-meteo");
const rLive = await resolveWeather("open-meteo", TEHRAN_DEFAULT, null, failSelected);
check(rLive.source, "live", "resolve: open-meteo direct -> live");
check(rLive.provider, "open-meteo", "resolve: open-meteo direct -> provider");

// --- day / night cycle (v3.0.27) -------------------------------------------
// TZ-independent: every assertion is built from the local-time
// constructor or from the computed sunrise/sunset themselves, so the
// checks hold in any timezone the runner happens to be in.
const dh = (h, m = 0) => new Date(2026, 11, 2, h, m, 0);
const tehranSun = getSunTimes(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, dh(12));
check(tehranSun.sunrise instanceof Date, true, "Tehran Dec 2 has a sunrise");
check(tehranSun.sunset instanceof Date, true, "Tehran Dec 2 has a sunset");
check(tehranSun.polar, null, "Tehran Dec 2 is not polar");
const tehranDayMin = Math.round((tehranSun.sunset - tehranSun.sunrise) / 60000);
check(tehranDayMin >= 584 && tehranDayMin <= 604, true, `Tehran Dec 2 day length ~594 min (got ${tehranDayMin})`);
check(getDayPart(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, new Date(tehranSun.sunrise.getTime() + 10 * 60000)), "sunrise", "10 min after sunrise = sunrise");
check(getDayPart(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, new Date(tehranSun.sunset.getTime() - 10 * 60000)), "sunset", "10 min before sunset = sunset");
check(getDayPart(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, new Date((tehranSun.sunrise.getTime() + tehranSun.sunset.getTime()) / 2)), "day", "solar noon = day");
check(getDayPart(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, new Date(tehranSun.sunset.getTime() + 60 * 60000)), "night", "1h after sunset = night");
check(getDayPart(TEHRAN_DEFAULT.latitude, TEHRAN_DEFAULT.longitude, new Date(tehranSun.sunrise.getTime() - 60 * 60000)), "night", "1h before sunrise = night");
const sydneySun = getSunTimes(SYDNEY_LAT, 151.21, dh(12));
check(Math.round((sydneySun.sunset - sydneySun.sunrise) / 60000) > 780, true, "Sydney Dec 2 day is long (>13h, southern summer)");
check(getDayPart(78, 15, new Date(2026, 5, 21, 12)), "day", "78N Jun 21 = polar day");

// --- ?tod= override (v3.0.28, live checks) ----------------------------------
// Hidden override: the live check could not verify night/day/sunset at
// 07:00 because the scene follows real time and ?time=/?hour=/?scene=/
// ?phase= did nothing. The override is read from the query BEFORE the
// hash (AutoDS placement); anything else is ignored, never the clock.
check(parseTodOverride("?tod=night"), "night", "?tod=night");
check(parseTodOverride("?tod=day"), "day", "?tod=day");
check(parseTodOverride("?tod=sunrise"), "sunrise", "?tod=sunrise");
check(parseTodOverride("?tod=sunset"), "sunset", "?tod=sunset");
check(parseTodOverride("?tod=NIGHT"), "night", "?tod=NIGHT (case-insensitive)");
check(parseTodOverride("?tod=night#/dashboard"), "night", "?tod=night before hash");
check(parseTodOverride(""), null, "no query = no override");
check(parseTodOverride("?tod=dusk"), null, "unknown value ignored");
check(parseTodOverride("?tod="), null, "empty value ignored");
check(parseTodOverride("?hour=23"), null, "?hour= is not the override");
check(parseTodOverride("?time=night"), null, "?time= is not the override");
check(parseTodOverride(null), null, "null = no override");
check(getDayPart(78, 15, new Date(2026, 11, 21, 12)), "night", "78N Dec 21 = polar night");
const badSun = getSunTimes(200, 0, dh(12));
check(badSun.sunrise, null, "invalid latitude -> no sunrise");
check(badSun.sunset, null, "invalid latitude -> no sunset");
check(getDayPart(200, 0, dh(22)), "night", "invalid coords fall back to hour ranges (22:00 night)");
check(getDayPart(200, 0, dh(12)), "day", "invalid coords fall back to hour ranges (noon day)");

if (failures > 0) {
    console.error(`check-weather: ${failures} failure(s)`);
    process.exit(1);
}
console.log("check-weather: all checks passed");