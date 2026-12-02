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
