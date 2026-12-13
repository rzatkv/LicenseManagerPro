"use client";
import React, {createContext, useContext, useState, useEffect, useCallback, useRef} from "react";
import {get, put} from "./utils/api";
import {getCurrentUser} from "./utils/auth";
import {isValidSystem} from "./utils/calendar";

// Per-admin display calendar (v3.0.35, universal date-picker round,
// AutoDS parity): ONE setting — `calendar_system`, jalali | gregorian
// | hijri, default jalali — shared by the header calendar popover,
// the date-field picker (as its initialSystem), Settings > General
// ("Display calendar") and EVERY date display in the panel.
//
// Precedence (Agent 2's contract): the server preference wins, then
// the localStorage fallback `lmp.calendar.system`, then the legacy
// per-user `lmp-calendar-${userId}` / site-wide `lmp-calendar` keys
// (read, never written any more), then jalali. GET synthesizes
// calendar_system from the legacy `calendar` preference row when the
// new key is absent; PUT of calendar_system deletes the legacy row.
// The backend never converts on write paths: every date the panel
// sends is Gregorian ISO, stored verbatim.
//
// Distribution follows the theme provider (theme.js): a context
// seeded from localStorage for the first paint, synced from
// GET /users/me/preferences on mount and on auth change, and a
// setter that updates state + storage + PUTs — so a change in
// Settings or the popover re-renders every date display immediately,
// with no reload and no localStorage read inside any formatter.

const CalendarSystemContext = createContext(null);
export const CALENDAR_SYSTEM_STORAGE_KEY = "lmp.calendar.system";
const LEGACY_SITE_KEY = "lmp-calendar";

export function readStoredCalendarSystem() {
    try {
        const saved = localStorage.getItem(CALENDAR_SYSTEM_STORAGE_KEY);
        if (isValidSystem(saved)) return saved;
        const userId = getCurrentUser && getCurrentUser()?.id;
        if (userId != null) {
            const perUser = localStorage.getItem(`lmp-calendar-${userId}`);
            if (isValidSystem(perUser)) return perUser;
        }
        const site = localStorage.getItem(LEGACY_SITE_KEY);
        if (isValidSystem(site)) return site;
    } catch (e) { /* storage unavailable: Jalali default */ }
    return "jalali";
}

function writeStoredCalendarSystem(next) {
    try { localStorage.setItem(CALENDAR_SYSTEM_STORAGE_KEY, next); } catch (e) {}
}

// Fire-and-forget persistence for call sites outside the provider
// (the useCalendarSystem fallback below) — state + storage now, the
// server PUT in the background; a failed PUT leaves the local choice
// in place and the next sync re-reads the server value.
function persistCalendarSystem(next) {
    if (!isValidSystem(next)) return;
    writeStoredCalendarSystem(next);
    put("/users/me/preferences", {key: "calendar_system", value: next}).catch(() => {});
}

export function CalendarSystemProvider({children}) {
    const [calendarSystem, setCalendarSystemState] = useState(() => readStoredCalendarSystem());
    const userIdRef = useRef(undefined);
    const serverReadyRef = useRef(false);

    const syncFromServer = useCallback(async () => {
        const user = getCurrentUser();
        if (!user || user.id == null) {
            // Logged out: leave the cached choice alone, so the login
            // page keeps showing dates in the cached system.
            userIdRef.current = null;
            serverReadyRef.current = false;
            return;
        }
        if (userIdRef.current === user.id && serverReadyRef.current) return;
        userIdRef.current = user.id;
        serverReadyRef.current = false;
        try {
            const data = await get("/users/me/preferences");
            const prefs = (data && data.preferences) || {};
            // The backend synthesizes calendar_system from the legacy
            // `calendar` row; the frontend fallback covers a backend
            // that predates the new key.
            const saved = isValidSystem(prefs.calendar_system)
                ? prefs.calendar_system
                : (isValidSystem(prefs.calendar) ? prefs.calendar : null);
            if (saved) {
                setCalendarSystemState(saved);
                writeStoredCalendarSystem(saved);
            }
        } catch (e) {
            // Offline / backend down: keep the local cache.
        }
        serverReadyRef.current = true;
    }, []);

    useEffect(() => {
        syncFromServer();
        window.addEventListener("lmp-auth-change", syncFromServer);
        return () => window.removeEventListener("lmp-auth-change", syncFromServer);
    }, [syncFromServer]);

    const setCalendarSystem = useCallback((next) => {
        if (!isValidSystem(next)) return;
        setCalendarSystemState(next);
        persistCalendarSystem(next);
    }, []);

    return (
        <CalendarSystemContext.Provider value={{calendarSystem, setCalendarSystem}}>
            {children}
        </CalendarSystemContext.Provider>
    );
}

// Outside the provider (a page rendered standalone in a test) the
// hook degrades to the stored value + the same persist path instead
// of throwing — the theme hook throws, but dates must still render.
export function useCalendarSystem() {
    const ctx = useContext(CalendarSystemContext);
    if (ctx) return ctx;
    return {
        calendarSystem: readStoredCalendarSystem(),
        setCalendarSystem: persistCalendarSystem,
    };
}
