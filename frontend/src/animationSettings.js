import React, {createContext, useContext, useState, useEffect, useCallback, useRef} from "react";
import {get, put} from "./utils/api";
import {getCurrentUser} from "./utils/auth";

// Animation parts (v3.0.36, animation-settings round): ONE setting —
// `animation_parts`, a flat dict with one boolean per backdrop/login
// animation part — shared by AppBackdrop, the login page and the new
// Settings > Animation tab, so they can never disagree. ALL default
// ON (true) when unset; a partial dict leaves the missing parts on.
//
//   scene       seasonal scene strip (mountains/trees/ground/puddle/snowmen)
//   sway        tree sway animation (trees render static when off)
//   aurora      night aurora curtains
//   clouds      drifting clouds
//   sunMoon     sun + low sun + moon + both star fields
//   snow        falling snowflakes
//   rain        falling rain streaks
//   leaves      falling autumn leaves
//   petals      falling spring petals
//   wind        wind streaks (very windy only)
//   accents     static seasonal accent marks on cards/buttons
//   accentCycle living leaf slide-off/land cycle on buttons
//   loginOrbs   glowing orbs behind the login form
//   loginHero   login hero headline rotation (first slide stays static)
//
// Precedence (calendar-system contract): the server preference wins,
// then the localStorage fallback `lmp.animation.parts`, then all on.
// GET returns the stored dict verbatim; the merge over the defaults
// happens here (and in the backend resolve_animation_parts), never
// on write. Distribution follows the theme/calendar providers: a
// context seeded from localStorage for the first paint, synced from
// GET /users/me/preferences on mount and on auth change, and a
// setter that updates state + storage + PUTs — so a toggle in
// Settings re-renders the backdrop immediately, with no reload.

const AnimationSettingsContext = createContext(null);
export const ANIMATION_PARTS_STORAGE_KEY = "lmp.animation.parts";
export const ANIMATION_PARTS_KEY = "animation_parts";

export const ANIMATION_PART_KEYS = [
    "scene", "sway", "aurora", "clouds", "sunMoon",
    "snow", "rain", "leaves", "petals", "wind",
    "accents", "accentCycle", "loginOrbs", "loginHero",
];

// THE default object (all true), defined in this one place and
// shared by the provider, AppBackdrop gating and the demo seed —
// never re-declared anywhere else.
export const DEFAULT_ANIMATION_PARTS = Object.freeze({
    scene: true, sway: true, aurora: true, clouds: true, sunMoon: true,
    snow: true, rain: true, leaves: true, petals: true, wind: true,
    accents: true, accentCycle: true, loginOrbs: true, loginHero: true,
});

// Merge a stored (possibly partial, possibly malformed) value over
// the defaults: known keys with real bools win, everything else
// stays on. Used by the provider, the storage read and the hook
// fallback, so every reader agrees.
export function resolveAnimationParts(stored) {
    const merged = {...DEFAULT_ANIMATION_PARTS};
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        for (const key of ANIMATION_PART_KEYS) {
            if (typeof stored[key] === "boolean") merged[key] = stored[key];
        }
    }
    return merged;
}

export function readStoredAnimationParts() {
    try {
        const saved = localStorage.getItem(ANIMATION_PARTS_STORAGE_KEY);
        if (saved) return resolveAnimationParts(JSON.parse(saved));
    } catch (e) { /* storage unavailable / corrupt: all on */ }
    return {...DEFAULT_ANIMATION_PARTS};
}

function writeStoredAnimationParts(next) {
    try { localStorage.setItem(ANIMATION_PARTS_STORAGE_KEY, JSON.stringify(next)); } catch (e) {}
}

// Fire-and-forget persistence for call sites outside the provider
// (the useAnimationSettings fallback below) — state + storage now,
// the server PUT in the background; a failed PUT leaves the local
// choice in place and the next sync re-reads the server value.
function persistAnimationParts(next) {
    const merged = resolveAnimationParts(next);
    writeStoredAnimationParts(merged);
    put("/users/me/preferences", {key: ANIMATION_PARTS_KEY, value: merged}).catch(() => {});
}

export function AnimationSettingsProvider({children}) {
    const [animationParts, setAnimationPartsState] = useState(() => readStoredAnimationParts());
    const userIdRef = useRef(undefined);
    const serverReadyRef = useRef(false);

    const syncFromServer = useCallback(async () => {
        const user = getCurrentUser();
        if (!user || user.id == null) {
            // Logged out: leave the cached choice alone, so the login
            // page keeps the cached parts (orbs / hero) as set.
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
            if (prefs.animation_parts !== undefined) {
                const merged = resolveAnimationParts(prefs.animation_parts);
                setAnimationPartsState(merged);
                writeStoredAnimationParts(merged);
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

    const setAnimationParts = useCallback((next) => {
        const merged = resolveAnimationParts(next);
        setAnimationPartsState(merged);
        persistAnimationParts(merged);
    }, []);

    return (
        <AnimationSettingsContext.Provider value={{animationParts, setAnimationParts}}>
            {children}
        </AnimationSettingsContext.Provider>
    );
}

// Outside the provider (a page rendered standalone in a test) the
// hook degrades to the stored value + the same persist path instead
// of throwing — the calendar hook does the same, and the backdrop
// mounts on the login page before any provider could wrap it.
export function useAnimationSettings() {
    const ctx = useContext(AnimationSettingsContext);
    if (ctx) return ctx;
    return {
        animationParts: readStoredAnimationParts(),
        setAnimationParts: persistAnimationParts,
    };
}
