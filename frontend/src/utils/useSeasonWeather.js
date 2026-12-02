// useSeasonWeather (v3.0.25) — season + live weather for the scene.
//
// Loads the effective location (user preference → admin default city →
// Tehran), then the live weather for it via the backend proxy
// (GET /settings/weather-current, demo mock in demo mode — both through
// utils/api.js get()). The season is always computed locally from the
// location's latitude, so the scene never goes blank: on ANY failure
// this hook returns season-only (condition null) and never throws to
// the UI.
import {useCallback, useEffect, useRef, useState} from "react";

import {get} from "./api";
import {TEHRAN_DEFAULT, getSeason} from "./weather";

const CACHE_KEY = "lmp-weather-cache";
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const REFRESH_MS = 45 * 60 * 1000; // refresh every 45 minutes

function isValidLocation(value) {
    if (!value || typeof value !== "object") return false;
    const {latitude, longitude} = value;
    return (
        typeof latitude === "number" &&
        Number.isFinite(latitude) &&
        latitude >= -90 &&
        latitude <= 90 &&
        typeof longitude === "number" &&
        Number.isFinite(longitude) &&
        longitude >= -180 &&
        longitude <= 180
    );
}

function normalizeLocation(value) {
    if (!isValidLocation(value)) return null;
    return {
        name: typeof value.name === "string" && value.name ? value.name : "",
        country: typeof value.country === "string" ? value.country : "",
        countryCode: typeof value.countryCode === "string" ? value.countryCode : "",
        latitude: value.latitude,
        longitude: value.longitude,
    };
}

function readCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return null;
        const cached = JSON.parse(raw);
        if (!cached || typeof cached.fetchedAt !== "number") return null;
        if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
        const location = normalizeLocation(cached.location);
        if (!location) return null;
        return {location, weather: cached.weather || {}};
    } catch (e) {
        return null;
    }
}

function writeCache(location, weather) {
    try {
        localStorage.setItem(
            CACHE_KEY,
            JSON.stringify({location, weather, fetchedAt: Date.now()}),
        );
    } catch (e) {
        // Storage full / unavailable — the weather still works, it just
        // is not cached.
    }
}

async function loadEffectiveLocation() {
    // 1. The user's own weather_location preference wins.
    try {
        const prefs = await get("/users/me/preferences");
        const mine = normalizeLocation(prefs && prefs.preferences && prefs.preferences.weather_location);
        if (mine) return mine;
    } catch (e) {
        // Fall through to the admin default city.
    }
    // 2. The admin's configured default city.
    try {
        const config = await get("/settings/weather-config");
        const city = normalizeLocation(config && config.default_city);
        if (city) return city;
    } catch (e) {
        // Fall through to Tehran.
    }
    // 3. Tehran default.
    return {...TEHRAN_DEFAULT};
}

function seasonOnlyState(location) {
    return {
        season: getSeason(location.latitude, new Date()),
        condition: null,
        windSpeedKmh: null,
        windDirectionDeg: null,
        source: "season-only",
        loading: false,
        location,
    };
}

export function useSeasonWeather() {
    const [state, setState] = useState(() => seasonOnlyState({...TEHRAN_DEFAULT}));
    const mountedRef = useRef(true);

    const refresh = useCallback(async () => {
        let location;
        try {
            location = await loadEffectiveLocation();
        } catch (e) {
            location = {...TEHRAN_DEFAULT};
        }
        try {
            const weather = await get(
                `/settings/weather-current?latitude=${location.latitude}&longitude=${location.longitude}`,
            );
            if (!mountedRef.current) return;
            const next = {
                season: getSeason(location.latitude, new Date()),
                condition: weather && weather.condition != null ? weather.condition : null,
                windSpeedKmh: weather && weather.windSpeedKmh != null ? weather.windSpeedKmh : null,
                windDirectionDeg:
                    weather && weather.windDirectionDeg != null ? weather.windDirectionDeg : null,
                source: (weather && weather.source) || "season-only",
                loading: false,
                location,
            };
            writeCache(location, {
                condition: next.condition,
                windSpeedKmh: next.windSpeedKmh,
                windDirectionDeg: next.windDirectionDeg,
                source: next.source,
            });
            setState(next);
        } catch (e) {
            // Any failure (proxy down, provider down, offline): the
            // scene still renders from the season alone.
            if (!mountedRef.current) return;
            setState(seasonOnlyState(location));
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        const cached = readCache();
        if (cached) {
            // Instant paint from the cache, then refresh in the
            // background so the mount still fetches fresh weather.
            const weather = cached.weather || {};
            setState({
                season: getSeason(cached.location.latitude, new Date()),
                condition: weather.condition != null ? weather.condition : null,
                windSpeedKmh: weather.windSpeedKmh != null ? weather.windSpeedKmh : null,
                windDirectionDeg: weather.windDirectionDeg != null ? weather.windDirectionDeg : null,
                source: weather.source || "season-only",
                loading: false,
                location: cached.location,
            });
            refresh();
        } else {
            setState((prev) => ({...prev, loading: true}));
            refresh();
        }
        const timer = setInterval(refresh, REFRESH_MS);
        return () => {
            mountedRef.current = false;
            clearInterval(timer);
        };
    }, [refresh]);

    return state;
}

export default useSeasonWeather;
