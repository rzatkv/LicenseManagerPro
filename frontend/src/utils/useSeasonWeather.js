// useSeasonWeather (v3.0.25) — season + live weather for the scene.
//
// Loads the effective location (user preference → admin default city →
// Tehran), then the live weather for it via the backend proxy
// (GET /settings/weather-current, demo mock in demo mode — both through
// utils/api.js get()). The season is always computed locally from the
// location's latitude, so the scene never goes blank: on ANY failure
// this hook returns season-only (condition null) and never throws to
// the UI.
//
// v3.0.26 — stale-condition rule (defect (c) fix): the cache is a
// PROVISIONAL paint only — a fresh fetch always replaces it on
// success. On a failed fresh fetch the hook does NOT drop to
// season-only while it still holds a FRESH last known condition for
// the SAME location (last successful fetch within CACHE_TTL_MS, i.e.
// the cache is still fresh enough): it keeps that condition, wind
// and source, and retries the live fetch after RETRY_MS (60s), not
// at the next 45-minute tick. Only when there is no known condition,
// the location changed, or the last known condition is older than
// the cache TTL does a failure fall back to season-only. The season
// itself is recomputed locally on every state change, never blank.
import {useCallback, useEffect, useRef, useState} from "react";

import {get} from "./api";
import {TEHRAN_DEFAULT, getSeason} from "./weather";

const CACHE_KEY = "lmp-weather-cache";
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const REFRESH_MS = 45 * 60 * 1000; // refresh every 45 minutes
const RETRY_MS = 60 * 1000; // retry a failed live fetch after 60s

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
        return {location, weather: cached.weather || {}, fetchedAt: cached.fetchedAt};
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
    // Epoch ms of the last successful live fetch (or of the fresh
    // cache the mount painted from) — the freshness clock for the
    // keep-last-known rule. A failed fetch never moves it backwards.
    const lastSuccessRef = useRef(null);
    const retryTimerRef = useRef(null);
    const refreshingRef = useRef(false);
    const refreshRef = useRef(null);

    const clearRetry = useCallback(() => {
        if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
        }
    }, []);

    const scheduleRetry = useCallback(() => {
        clearRetry();
        retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            if (refreshRef.current) refreshRef.current();
        }, RETRY_MS);
    }, [clearRetry]);

    // A refresh that yields NO live condition — a thrown fetch, or a
    // 200 response with {condition: null, source: 'season-only'}
    // (that is how BOTH the backend proxy and the demo mock report
    // "every provider is down": resolve_weather returns season-only
    // as data, it does not throw, so the catch below never sees it).
    // Keep the fresh last known condition for the same location and
    // retry promptly; season-only only when there is nothing known,
    // the place changed, or the last known condition is older than
    // the cache TTL. Never overwrites the cache with null.
    const keepOrSeasonOnly = useCallback((location) => {
        const freshEnough =
            lastSuccessRef.current != null &&
            Date.now() - lastSuccessRef.current <= CACHE_TTL_MS;
        setState((prev) => {
            const samePlace =
                prev.location &&
                prev.location.latitude === location.latitude &&
                prev.location.longitude === location.longitude;
            if (prev.condition != null && samePlace && freshEnough) {
                return {
                    ...prev,
                    season: getSeason(location.latitude, new Date()),
                    loading: false,
                    location,
                };
            }
            return seasonOnlyState(location);
        });
        scheduleRetry();
    }, [scheduleRetry]);

    const refresh = useCallback(async () => {
        if (refreshingRef.current) return;
        refreshingRef.current = true;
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
            if (next.condition == null && next.source === "season-only") {
                // The providers are down (reported as data, not a
                // throw): keep the fresh last known condition — do
                // NOT paint season-only over it, and do NOT poison
                // the cache with null. (A null condition with source
                // 'live' is different: the provider answered but the
                // code is unmapped — that one IS honest season-only
                // and falls through to the normal path below.)
                keepOrSeasonOnly(location);
                return;
            }
            lastSuccessRef.current = Date.now();
            clearRetry();
            writeCache(location, {
                condition: next.condition,
                windSpeedKmh: next.windSpeedKmh,
                windDirectionDeg: next.windDirectionDeg,
                source: next.source,
            });
            setState(next);
        } catch (e) {
            // A failed fresh fetch must NOT wipe a fresh last known
            // condition for the same location (v3.0.26: the old code
            // dropped straight to season-only here, so one blip left
            // the scene on leaves/no-precipitation for up to 45
            // minutes). Keep it and retry promptly; season-only only
            // when there is nothing known, the place changed, or the
            // last known condition is older than the cache TTL.
            if (!mountedRef.current) return;
            keepOrSeasonOnly(location);
        } finally {
            refreshingRef.current = false;
        }
    }, [clearRetry, keepOrSeasonOnly]);

    useEffect(() => {
        refreshRef.current = refresh;
    }, [refresh]);

    useEffect(() => {
        mountedRef.current = true;
        const cached = readCache();
        if (cached) {
            // Instant paint from the cache, then refresh in the
            // background so the mount still fetches fresh weather.
            // The cache is provisional: the refresh replaces it on
            // success, and its fetchedAt seeds the freshness clock
            // so a failed refresh can keep it while it is fresh.
            lastSuccessRef.current = cached.fetchedAt;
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
            clearRetry();
        };
    }, [refresh, clearRetry]);

    return state;
}

export default useSeasonWeather;
