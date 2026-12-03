// Weather / season logic (v3.0.25) — PURE functions, no React, no app imports.
//
// This module is shared by the frontend hook (useSeasonWeather.js), the
// backend proxy (backend/services/weather.py mirrors the same mappings in
// Python) and the demo mock. It must stay importable by plain node
// (`node --check` / `node scripts/check-weather.mjs`), so: no JSX, and
// its only import is the app's own offline Jalali converter
// (./calendar.js — pure arithmetic + Intl, no fetch, no app state).

import {gregorianToJdn, jdnToJalali} from "./calendar.js";

export const TEHRAN_DEFAULT = {
    name: "Tehran",
    country: "Iran",
    countryCode: "IR",
    latitude: 35.6892,
    longitude: 51.3890,
};

export const PROVIDERS = [
    {id: "open-meteo", name: "Open-Meteo", needsKey: false, free: true},
    {id: "openweathermap", name: "OpenWeatherMap", needsKey: true, free: false},
    {id: "weatherapi", name: "WeatherAPI", needsKey: true, free: false},
];

export const PROVIDER_IDS = PROVIDERS.map((p) => p.id);

// --- Seasons ---------------------------------------------------------------

/**
 * Season for a latitude on a date, from the SHAMSI MONTH directly
 * (user spec, authoritative — supersedes any Gregorian solstice /
 * equinox computation; the AutoDS build's Dec–Feb = winter was wrong):
 *   Farvardin/Ordibehesht/Khordad (months 1–3) = spring,
 *   Tir/Mordad/Shahrivar (4–6) = summer,
 *   Mehr/Aban/Azar (7–9) = autumn,
 *   Dey/Bahman/Esfand (10–12) = winter.
 * The Shamsi month comes from the app's existing offline Jalali
 * converter (utils/calendar.js — gregorianToJdn + jdnToJalali).
 * Southern hemisphere inverted (latitude < 0: spring↔autumn,
 * summer↔winter) so the mapping stays astronomically correct outside
 * Iran. The equator (latitude 0) counts as north.
 * Today (Azar 11 / Dec 2) is AUTUMN.
 */
export function getSeason(latitude, date = new Date()) {
    const jalali = jdnToJalali(
        gregorianToJdn({
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
        }),
    );
    const month = jalali.month; // 1 = Farvardin ... 12 = Esfand
    let north;
    if (month <= 3) north = "spring";
    else if (month <= 6) north = "summer";
    else if (month <= 9) north = "autumn";
    else north = "winter";
    if (latitude >= 0) return north;
    return {winter: "summer", spring: "autumn", summer: "winter", autumn: "spring"}[north];
}

// --- Day / night cycle -------------------------------------------------------
// Solar position (NOAA solar-calculator approximation, pure arithmetic,
// no dependency): sunrise/sunset for a latitude/longitude on a date,
// and the day-part (night / sunrise / day / sunset) from the local
// time. The scene follows the admin's LOCAL time (the browser's
// timezone anchors the solar times; the latitude sets how long the
// day is), so night shows the moon and morning shows the sun, and
// the low sun + warm sky appear around the real sunrise/sunset.
// Polar day/night (sun never sets / never rises) is reported instead
// of a time — there is no sunrise/sunset to compute there.

const _RAD = Math.PI / 180;
const _julianDay = (date) => date.getTime() / 86400000 + 2440587.5;
const _julianCentury = (jd) => (jd - 2451545) / 36525;
const _geomMeanLongSun = (t) => {
    const l = 280.46646 + t * (36000.76983 + t * 0.0003032);
    return ((l % 360) + 360) % 360;
};
const _geomMeanAnomSun = (t) => 357.52911 + t * (35999.05029 - 0.0001537 * t);
const _eccentEarthOrbit = (t) => 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
function _sunEqOfCtr(t) {
    const m = _geomMeanAnomSun(t);
    return (
        Math.sin(m * _RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
        Math.sin(2 * m * _RAD) * (0.019993 - 0.000101 * t) +
        Math.sin(3 * m * _RAD) * 0.000289
    );
}
const _sunTrueLong = (t) => _geomMeanLongSun(t) + _sunEqOfCtr(t);
const _sunAppLong = (t) => _sunTrueLong(t) - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * t) * _RAD);
function _meanObliqEcliptic(t) {
    return 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
}
const _obliqCorr = (t) => _meanObliqEcliptic(t) + 0.00256 * Math.cos((125.04 - 1934.136 * t) * _RAD);
const _sunDeclin = (t) => Math.asin(Math.sin(_obliqCorr(t) * _RAD) * Math.sin(_sunAppLong(t) * _RAD)) / _RAD;
const _varY = (t) => {
    const e = _obliqCorr(t);
    return Math.tan((e / 2) * _RAD) * Math.tan((e / 2) * _RAD);
};
function _eqOfTime(t) {
    const l0 = _geomMeanLongSun(t);
    const e = _eccentEarthOrbit(t);
    const m = _geomMeanAnomSun(t);
    const y = _varY(t);
    const eq =
        y * Math.sin(2 * l0 * _RAD) -
        2 * e * Math.sin(m * _RAD) +
        4 * e * y * Math.sin(m * _RAD) * Math.cos(2 * l0 * _RAD) -
        0.5 * y * y * Math.sin(4 * l0 * _RAD) -
        1.25 * e * e * Math.sin(2 * m * _RAD);
    return (eq / _RAD) * 4; // minutes
}
// Hour angle at sunrise/sunset (degrees) for the 90.833° zenith
// (upper limb + refraction). null = the sun never crosses the
// horizon that day: cosH > 1 is polar night, cosH < -1 polar day.
function _hourAngleSunrise(latitude, declin) {
    const cosH =
        (Math.cos(90.833 * _RAD) - Math.sin(latitude * _RAD) * Math.sin(declin * _RAD)) /
        (Math.cos(latitude * _RAD) * Math.cos(declin * _RAD));
    if (cosH > 1) return {ha: null, polar: "night"};
    if (cosH < -1) return {ha: null, polar: "day"};
    return {ha: Math.acos(cosH) / _RAD, polar: null};
}

/**
 * Sunrise/sunset for a place on a date, as local Dates (the browser's
 * timezone). Returns {sunrise, sunset, polar} — sunrise/sunset are
 * null when the sun never rises/sets that day, and polar is "day"
 * (midnight sun) or "night" (polar night) in that case, else null.
 * Invalid coordinates return all-null with polar null (the caller
 * falls back to hour ranges).
 */
export function getSunTimes(latitude, longitude, date = new Date()) {
    const bad = {sunrise: null, sunset: null, polar: null};
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90) return bad;
    if (typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return bad;
    // Solar position at local noon anchors the day (NOAA).
    const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0);
    const t = _julianCentury(_julianDay(noon));
    const eqTime = _eqOfTime(t);
    const declin = _sunDeclin(t);
    const {ha, polar} = _hourAngleSunrise(latitude, declin);
    if (ha === null) return {sunrise: null, sunset: null, polar};
    // Solar noon, minutes from local midnight: 720 - 4*longitude
    // - eqTime + minutes-east-of-UTC.
    const tzMin = -date.getTimezoneOffset();
    const noonMin = 720 - 4 * longitude - eqTime + tzMin;
    const base = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0);
    return {
        sunrise: new Date(base.getTime() + (noonMin - ha * 4) * 60000),
        sunset: new Date(base.getTime() + (noonMin + ha * 4) * 60000),
        polar: null,
    };
}

// Dawn/dusk windows around the computed sunrise/sunset: the sun is
// LOW and the sky is warm for 30 min before to 45 min after
// sunrise, and 45 min before to 30 min after sunset.
const SUNRISE_BEFORE_MS = 30 * 60 * 1000;
const SUNRISE_AFTER_MS = 45 * 60 * 1000;
const SUNSET_BEFORE_MS = 45 * 60 * 1000;
const SUNSET_AFTER_MS = 30 * 60 * 1000;

/**
 * Day-part for a place at a moment: "night" | "sunrise" | "day" |
 * "sunset". From the computed sunrise/sunset when available;
 * otherwise hour ranges (night 19:00–06:00, sunrise 06:00–07:00,
 * sunset 17:00–19:00, day otherwise) — and polar day/night map
 * straight to "day"/"night".
 *
 * The sun times are checked for yesterday, today and tomorrow:
 * when the browser timezone is far from the location's longitude
 * the solar noon can sit near local midnight, so a "day" straddles
 * midnight (sunrise on the previous calendar day, sunset on this
 * one) — checking only today's pair would call the small hours
 * "night" while the sun is actually up.
 */
export function getDayPart(latitude, longitude, date = new Date()) {
    const {polar} = getSunTimes(latitude, longitude, date);
    if (polar === "day") return "day";
    if (polar === "night") return "night";
    const t = date.getTime();
    const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const events = [];
    for (const offset of [-86400000, 0, 86400000]) {
        const s = getSunTimes(latitude, longitude, new Date(dayStart + offset));
        if (s.sunrise && s.sunset) {
            events.push({at: s.sunrise.getTime(), kind: "rise"}, {at: s.sunset.getTime(), kind: "set"});
        }
    }
    if (events.length > 0) {
        for (const e of events) {
            if (e.kind === "rise" && t >= e.at - SUNRISE_BEFORE_MS && t <= e.at + SUNRISE_AFTER_MS) return "sunrise";
            if (e.kind === "set" && t >= e.at - SUNSET_BEFORE_MS && t <= e.at + SUNSET_AFTER_MS) return "sunset";
        }
        // Outside every dawn/dusk window: the sun is up iff the most
        // recent event before now is a sunrise.
        let latest = null;
        for (const e of events) {
            if (e.at <= t && (!latest || e.at > latest.at)) latest = e;
        }
        if (latest) return latest.kind === "rise" ? "day" : "night";
    }
    const h = date.getHours();
    if (h >= 19 || h < 6) return "night";
    if (h >= 6 && h < 7) return "sunrise";
    if (h >= 17 && h < 19) return "sunset";
    return "day";
}

// --- Time-of-day override (live checks) -------------------------------------
/**
 * Hidden time-of-day override for live checks: `?tod=night|day|sunrise|sunset`
 * in the query string BEFORE the hash (e.g.
 * …/LicenseManagerPro/?tod=night#/dashboard — the same placement AutoDS
 * uses, because a query after the hash belongs to the route, not the page).
 * Returns the day-part or null when absent/invalid. It NEVER changes the
 * default behaviour: without the override the scene follows the real clock.
 * Pure function of the search string, so it is unit-testable here.
 */
export function parseTodOverride(search) {
    if (typeof search !== "string" || !search) return null;
    // location.search never contains the hash, but a full query
    // string might — strip from "#" onward first so "?tod=night
    // #/dashboard" still parses as night.
    const query = search.split("#")[0];
    if (!query) return null;
    let params;
    try {
        params = new URLSearchParams(query.startsWith("?") ? query : `?${query}`);
    } catch (e) {
        return null;
    }
    const tod = (params.get("tod") || "").trim().toLowerCase();
    return tod === "night" || tod === "day" || tod === "sunrise" || tod === "sunset" ? tod : null;
}

/* Hidden wind override for live checks: `?wind=<km/h>` in the query
 * string BEFORE the hash (same placement as ?tod=). Forces the wind
 * speed the tree sway follows, so the calm/windy sway can be checked
 * at any hour regardless of the live weather. Returns the km/h
 * number clamped to 0–120, or null when absent/invalid. It NEVER
 * changes the default behaviour: without the override the sway
 * follows the live wind_speed_10m. Pure function of the search
 * string, so it is unit-testable here. */
export function parseWindOverride(search) {
    if (typeof search !== "string" || !search) return null;
    const query = search.split("#")[0];
    if (!query) return null;
    let params;
    try {
        params = new URLSearchParams(query.startsWith("?") ? query : `?${query}`);
    } catch (e) {
        return null;
    }
    const raw = (params.get("wind") || "").trim();
    if (raw === "") return null;
    const v = Number(raw);
    if (!Number.isFinite(v)) return null;
    return Math.max(0, Math.min(120, v));
}

// --- Condition normalisation -----------------------------------------------
// Condition: 'snow' | 'rain' | 'cloudy' | 'sunny' | 'storm' | null
// (null = unknown code — the caller falls back to season-only).

// Open-Meteo WMO weather_code (authoritative mapping, shared contract).
const WMO_SUNNY = new Set([0]);
const WMO_CLOUDY = new Set([1, 2, 45, 48, 3]);
const WMO_RAIN = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82]);
const WMO_SNOW = new Set([71, 73, 75, 77, 85, 86]);
const WMO_STORM = new Set([95, 96, 99]);

// WeatherAPI condition.code. Thunder codes take precedence over
// rain/snow (1273/1276 are rain+thunder, 1282 is snow+thunder).
const WEATHERAPI_STORM = new Set([1087, 1273, 1276, 1282]);
const WEATHERAPI_SUNNY = new Set([1000]);
const WEATHERAPI_CLOUDY = new Set([1003, 1006, 1009, 1030, 1135, 1147]);
const WEATHERAPI_RAIN = new Set([
    1063, 1150, 1153, 1168, 1171, 1180, 1183, 1186, 1189, 1192, 1195, 1198,
    1201, 1240, 1243, 1246, 1273, 1276,
]);
const WEATHERAPI_SNOW = new Set([
    1066, 1069, 1072, 1114, 1117, 1204, 1207, 1210, 1213, 1216, 1219, 1222,
    1225, 1237, 1249, 1252, 1255, 1258, 1261, 1264, 1279, 1282,
]);

function _codeFromRaw(raw, field) {
    if (typeof raw === "number") return raw;
    if (raw && typeof raw === "object" && typeof raw[field] === "number") return raw[field];
    return null;
}

/**
 * Map one provider's raw condition code to a shared condition.
 * `raw` is the numeric code, or the provider's raw weather object
 * ({weather_code} / {id} / {code}). Unknown codes return null.
 */
export function normalizeCondition(providerId, raw) {
    if (providerId === "open-meteo") {
        const code = _codeFromRaw(raw, "weather_code");
        if (code === null) return null;
        if (WMO_SUNNY.has(code)) return "sunny";
        if (WMO_CLOUDY.has(code)) return "cloudy";
        if (WMO_RAIN.has(code)) return "rain";
        if (WMO_SNOW.has(code)) return "snow";
        if (WMO_STORM.has(code)) return "storm";
        return null;
    }
    if (providerId === "openweathermap") {
        const code = _codeFromRaw(raw, "id");
        if (code === null) return null;
        if (code >= 200 && code <= 232) return "storm";
        if ((code >= 300 && code <= 321) || (code >= 500 && code <= 531)) return "rain";
        if (code >= 600 && code <= 622) return "snow";
        if ((code >= 701 && code <= 781) || (code >= 801 && code <= 804)) return "cloudy";
        if (code === 800) return "sunny";
        return null;
    }
    if (providerId === "weatherapi") {
        const code = _codeFromRaw(raw, "code");
        if (code === null) return null;
        if (WEATHERAPI_STORM.has(code)) return "storm";
        if (WEATHERAPI_SUNNY.has(code)) return "sunny";
        if (WEATHERAPI_CLOUDY.has(code)) return "cloudy";
        if (WEATHERAPI_RAIN.has(code)) return "rain";
        if (WEATHERAPI_SNOW.has(code)) return "snow";
        return null;
    }
    return null;
}

// --- Direct provider calls -------------------------------------------------
// Used by the backend proxy and the demo mock. Throws on any failure
// (network, non-2xx, malformed payload) — the caller owns the fallback.

function _num(value, fallback = null) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

export async function fetchWeather(providerId, location, apiKey) {
    const {latitude, longitude} = location;
    if (providerId === "open-meteo") {
        const url =
            `https://api.open-meteo.com/v1/forecast?latitude=${latitude}` +
            `&longitude=${longitude}&current=weather_code,temperature_2m,wind_speed_10m,wind_direction_10m`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Open-Meteo request failed: ${res.status}`);
        const data = await res.json();
        const current = data && data.current;
        if (!current || typeof current.weather_code !== "number") {
            throw new Error("Open-Meteo response has no current weather_code");
        }
        return {
            condition: normalizeCondition("open-meteo", current.weather_code),
            temperatureC: _num(current.temperature_2m),
            windSpeedKmh: _num(current.wind_speed_10m),
            windDirectionDeg: _num(current.wind_direction_10m),
        };
    }
    if (providerId === "openweathermap") {
        if (!apiKey) throw new Error("OpenWeatherMap needs an API key");
        const url =
            `https://api.openweathermap.org/data/2.5/weather?lat=${latitude}` +
            `&lon=${longitude}&appid=${encodeURIComponent(apiKey)}&units=metric`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`OpenWeatherMap request failed: ${res.status}`);
        const data = await res.json();
        const weather = Array.isArray(data.weather) ? data.weather[0] : null;
        if (!weather || typeof weather.id !== "number") {
            throw new Error("OpenWeatherMap response has no weather id");
        }
        const windSpeedMs = _num(data.wind && data.wind.speed);
        return {
            condition: normalizeCondition("openweathermap", weather.id),
            temperatureC: _num(data.main && data.main.temp),
            // wind.speed is m/s; the shared shape is km/h.
            windSpeedKmh: windSpeedMs === null ? null : windSpeedMs * 3.6,
            windDirectionDeg: _num(data.wind && data.wind.deg),
        };
    }
    if (providerId === "weatherapi") {
        if (!apiKey) throw new Error("WeatherAPI needs an API key");
        const url =
            `https://api.weatherapi.com/v1/current.json?key=${encodeURIComponent(apiKey)}` +
            `&q=${latitude},${longitude}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`WeatherAPI request failed: ${res.status}`);
        const data = await res.json();
        const current = data && data.current;
        if (!current || !current.condition || typeof current.condition.code !== "number") {
            throw new Error("WeatherAPI response has no current condition code");
        }
        return {
            condition: normalizeCondition("weatherapi", current.condition.code),
            temperatureC: _num(current.temp_c),
            windSpeedKmh: _num(current.wind_kph),
            windDirectionDeg: _num(current.wind_degree),
        };
    }
    throw new Error(`Unknown weather provider: ${providerId}`);
}

// --- Fallback chain ----------------------------------------------------------

/**
 * Resolve live weather with the fallback chain: the configured provider,
 * then Open-Meteo, then season-only ({condition: null,
 * source: 'season-only'}). Never throws.
 */
export async function resolveWeather(providerId, location, apiKey, fetchFn = fetchWeather) {
    const attempts = [];
    if (providerId && providerId !== "open-meteo") attempts.push(providerId);
    attempts.push("open-meteo");
    for (const id of attempts) {
        try {
            const result = await fetchFn(id, location, apiKey);
            return {
                condition: result.condition,
                temperatureC: result.temperatureC ?? null,
                windSpeedKmh: result.windSpeedKmh ?? null,
                windDirectionDeg: result.windDirectionDeg ?? null,
                provider: id,
                source: id === "open-meteo" && providerId && providerId !== "open-meteo"
                    ? "fallback-open-meteo"
                    : "live",
            };
        } catch (e) {
            // Try the next provider in the chain.
        }
    }
    return {
        condition: null,
        temperatureC: null,
        windSpeedKmh: null,
        windDirectionDeg: null,
        provider: providerId || "open-meteo",
        source: "season-only",
    };
}

// --- City search (Open-Meteo geocoding) --------------------------------------

export async function searchCities(query, lang = "en") {
    const q = (query || "").trim();
    if (!q) return [];
    const language = lang === "fa" ? "fa" : "en";
    const url =
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}` +
        `&count=8&language=${language}&format=json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`City search failed: ${res.status}`);
    const data = await res.json();
    return (data.results || []).map((r) => ({
        name: r.name,
        country: r.country || "",
        countryCode: r.country_code || "",
        latitude: r.latitude,
        longitude: r.longitude,
    }));
}
