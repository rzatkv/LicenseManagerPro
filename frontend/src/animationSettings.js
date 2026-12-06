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
// Animation scope (v3.0.39, animation-scope round): "global" (one
// shared parts dict for everyone, admin-chosen) or "per_admin"
// (each admin's own parts, the v3.0.36 behaviour). Default "global".
// The scope itself is a system setting (PUT /settings/animation_scope,
// admin only); the global parts live in the system setting
// "animation_parts_global" (JSON-string value, admin only).
export const ANIMATION_SCOPE_STORAGE_KEY = "lmp.animation.scope";
export const ANIMATION_SCOPE_KEY = "animation_scope";
export const ANIMATION_PARTS_GLOBAL_KEY = "animation_parts_global";
export const ANIMATION_SCOPES = ["global", "per_admin"];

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

export function readStoredAnimationScope() {
    try {
        const saved = localStorage.getItem(ANIMATION_SCOPE_STORAGE_KEY);
        if (saved === "global" || saved === "per_admin") return saved;
    } catch (e) { /* storage unavailable / corrupt: global default */ }
    return "global";
}

function writeStoredAnimationScope(scope) {
    try { localStorage.setItem(ANIMATION_SCOPE_STORAGE_KEY, scope); } catch (e) {}
}

// Fire-and-forget persistence for call sites outside the provider
// (the useAnimationSettings fallback below) — state + storage now,
// the server PUT in the background; a failed PUT leaves the local
// choice in place and the next sync re-reads the server value.
// The write is routed by the current scope: "global" writes the
// shared system setting, "per_admin" the user's own preference.
function persistAnimationParts(next, scope) {
    const merged = resolveAnimationParts(next);
    writeStoredAnimationParts(merged);
    const effectiveScope = scope || readStoredAnimationScope();
    if (effectiveScope === "global") {
        put("/settings/animation_parts_global", {key: ANIMATION_PARTS_GLOBAL_KEY, value: JSON.stringify(merged)}).catch(() => {});
    } else {
        put("/users/me/preferences", {key: ANIMATION_PARTS_KEY, value: merged}).catch(() => {});
    }
}

// Same fire-and-forget shape for the scope itself (admin only;
// the backend rejects non-admins with 403).
function persistAnimationScope(scope) {
    if (scope !== "global" && scope !== "per_admin") return;
    writeStoredAnimationScope(scope);
    put("/settings/animation_scope", {key: ANIMATION_SCOPE_KEY, value: scope}).catch(() => {});
}

export function AnimationSettingsProvider({children}) {
    const [animationParts, setAnimationPartsState] = useState(() => readStoredAnimationParts());
    const [animationScope, setAnimationScopeState] = useState(() => readStoredAnimationScope());
    const userIdRef = useRef(undefined);
    const serverReadyRef = useRef(false);

    const syncFromServer = useCallback(async (force) => {
        const user = getCurrentUser();
        if (!user || user.id == null) {
            // Logged out: leave the cached choice alone, so the login
            // page keeps the cached parts (orbs / hero) as set.
            userIdRef.current = null;
            serverReadyRef.current = false;
            return;
        }
        if (!force && userIdRef.current === user.id && serverReadyRef.current) return;
        userIdRef.current = user.id;
        serverReadyRef.current = false;
        try {
            const data = await get("/users/me/preferences");
            const prefs = (data && data.preferences) || {};
            // GET synthesizes the scope + the EFFECTIVE parts (global
            // store in global mode, the user's own parts in per_admin
            // mode) — the localStorage cache holds the effective set.
            if (prefs.animation_scope === "global" || prefs.animation_scope === "per_admin") {
                setAnimationScopeState(prefs.animation_scope);
                writeStoredAnimationScope(prefs.animation_scope);
            }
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
        // The listener must call with no args: the raw event object
        // would be truthy and read as `force`.
        const onAuthChange = () => syncFromServer();
        window.addEventListener("lmp-auth-change", onAuthChange);
        return () => window.removeEventListener("lmp-auth-change", onAuthChange);
    }, [syncFromServer]);

    const setAnimationParts = useCallback((next) => {
        const merged = resolveAnimationParts(next);
        setAnimationPartsState(merged);
        persistAnimationParts(merged, animationScope);
    }, [animationScope]);

    // Admin-only: flip the scope, then re-sync so the effective
    // parts switch to the other stored config (both are preserved
    // server-side, so flipping back restores).
    const setAnimationScope = useCallback(async (scope) => {
        if (scope !== "global" && scope !== "per_admin") return;
        setAnimationScopeState(scope);
        writeStoredAnimationScope(scope);
        try {
            await put("/settings/animation_scope", {key: ANIMATION_SCOPE_KEY, value: scope});
        } catch (e) {
            // Non-admin / offline: keep the local choice; the next
            // sync re-reads the server value.
        }
        syncFromServer(true);
    }, [syncFromServer]);

    return (
        <AnimationSettingsContext.Provider value={{animationParts, setAnimationParts, animationScope, setAnimationScope}}>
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
        animationScope: readStoredAnimationScope(),
        setAnimationScope: persistAnimationScope,
    };
}
