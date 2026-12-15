"use client";
import {API_BASE_URL, BASE_PATH, DEMO_MODE} from "../config";
// v3.0.6 (security, M7): demoData is loaded LAZILY, only in demo mode.
// It used to be a static import, so the demo mock (demo users, demo API
// keys, the demo 2FA code) shipped inside EVERY production bundle even
// though it never ran there. A dynamic import keeps it in a separate
// chunk that only the demo build loads; the main bundle carries no
// demo secrets at all.
// Audit E#5 (2026-12-13): the dynamic import ALONE did not remove the
// chunk from production builds — the bundler still emitted it. The
// demo branch in login() below therefore tests the build-time env
// literal directly (see the same note in utils/api.js): the imported
// DEMO_MODE binding stays a runtime read the minifier cannot fold,
// while the literal folds in-module and the dead branch — with its
// import — is eliminated. Do NOT "simplify" it back to DEMO_MODE.
const loadMockRequest = async () => (await import("./demoData")).mockRequest;

const USER_KEY = "lmp-user";

/** The logged-in user as stored at login: {id, email, role}. The id is
 * what the per-user theme sync (theme.js) keys on. */
export function getCurrentUser() {
    try {
        const raw = localStorage.getItem(USER_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

export function getCurrentRole() {
    const user = getCurrentUser();
    return user && user.role ? user.role : null;
}

/**
 * Permission list of the logged-in user, as returned by GET /users/me
 * (the backend resolves the user's role row into its permission keys;
 * the admin role carries "*"). Null when the backend did not send a
 * list (older backend) — callers must fail closed in that case, except
 * the admin role, which is known to hold everything.
 */
export function getCurrentPermissions() {
    const user = getCurrentUser();
    if (user && Array.isArray(user.permissions)) return user.permissions;
    return null;
}

/** True when the logged-in user holds `perm` ("*" holds everything). */
export function hasPermission(perm) {
    // Main admin sees everything: role "admin" holds "*" server-side,
    // and a stale cached permission list from an older login (before a
    // new permission key existed) must never hide new sections from
    // the main admin (Reza, 2026-12-15: کاربران/سفارش‌ها/... vanished).
    if (getCurrentRole() === "admin") return true;
    const perms = getCurrentPermissions();
    if (perms) return perms.includes("*") || perms.includes(perm);
    return false;
}

function storeUser(user) {
    try {
        // v3.0.13 fix: the cached user used to keep only id/email/role,
        // so the header avatar (ProfileMenu) could NEVER show a photo —
        // user.avatar_url was always undefined and it always fell back
        // to initials, even right after a fresh login. Keep the profile
        // fields the header renders too.
        localStorage.setItem(USER_KEY, JSON.stringify({
            id: user.id != null ? user.id : null,
            email: user.email || "",
            role: user.role || "viewer",
            display_name: user.display_name || null,
            avatar_url: user.avatar_url || null,
            // Permission keys from GET /users/me (admin: ["*"]) — the
            // route/menu guards read them via hasPermission(). Kept
            // only when the backend sent a list; otherwise the cached
            // user keeps no stale list.
            ...(Array.isArray(user.permissions) ? {permissions: user.permissions} : {}),
        }));
    } catch (e) {}
}

/** Merge new profile fields (display name, avatar, …) into the cached
 * user after a profile save, so the header avatar updates without a
 * re-login. Dispatches "lmp-user-change", which ProfileMenu listens
 * for; other screens re-read the cached user on their next render. */
export function updateCurrentUser(patch) {
    const current = getCurrentUser() || {};
    storeUser({...current, ...patch});
    try { window.dispatchEvent(new Event("lmp-user-change")); } catch (e) {}
}

/** Tell the app (theme provider, …) the logged-in user changed, so
 * per-user state (theme) reloads from the backend for the new user.
 * Exported for Login.js finishLogin: the real-mode login paths all
 * complete through finishLogin (not through login()), so the event
 * must fire there too — v3.0.17: without it the per-admin theme never
 * loaded after a real login and the theme fell back to the default. */
export function notifyAuthChange() {
    try { window.dispatchEvent(new Event("lmp-auth-change")); } catch (e) {}
}

/**
 * Login and store the token plus the user's email/role (from /users/me,
 * which the backend returns for the authenticated user).
 *
 * @param {object|null} captcha v3.0: captcha payload for the login request
 *   ({captcha_challenge_id, captcha_answer} for custom models, or
 *   {captcha_token} for reCAPTCHA) — verified server-side before the
 *   password is checked. Null when captcha is off.
 * @throws {Error} with `requires2fa` set when the second factor is
 *   pending (tempToken, twofaChannel, demoCode attached).
 */
/** Re-fetch /users/me and re-store the cached user. Used when the
 * cached user is missing its id: a login whose /users/me call failed
 * (backend briefly down) stores id=null, and without an id the
 * per-admin layout/theme keys collapse to the shared legacy key while
 * the backend PUTs are gated off — so per-admin storage silently
 * stops working. Returns the (possibly refreshed) cached user. */
export async function refreshCurrentUser() {
    if (DEMO_MODE) return getCurrentUser();
    const token = localStorage.getItem("token");
    if (!token) return getCurrentUser();
    try {
        const me = await fetch(`${API_BASE_URL}/users/me`, {
            headers: {Authorization: `Bearer ${token}`},
        });
        // An expired session here returns to login like everywhere
        // else (2026-12-14) instead of silently keeping cached data.
        await checkSessionResponse(me);
        if (!me.ok) return getCurrentUser();
        storeUser(await me.json());
    } catch (e) {}
    return getCurrentUser();
}

export const login = async (email, password, captcha) => {
    if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
        // Demo: go through the mock login so the captcha is actually
        // verified (the mock fails closed on a wrong/missing answer when
        // captcha is on) and 2FA is honoured. No seed user has TOTP on,
        // so the plain demo login still lands straight on the dashboard.
        const data = await (await loadMockRequest())("POST", "/auth/login", {email, password, ...(captcha || {})});
        if (data.requires_2fa) {
            const err = new Error("Two-factor authentication required");
            err.requires2fa = true;
            err.tempToken = data.temp_token;
            err.twofaChannel = data.twofa_channel;
            err.demoCode = data.demo_code;
            throw err;
        }
        localStorage.setItem("token", data.access_token || "demo-token");
        const me = await (await loadMockRequest())("GET", "/users/me");
        // v3.0.13 fix: pass the whole profile (incl. avatar_url) to
        // storeUser — the old literal kept only id/email/role, so a
        // fresh login always dropped the avatar and the header fell
        // back to initials.
        storeUser({id: me.id, email: me.email || email, role: me.role || "admin", display_name: me.display_name || null, avatar_url: me.avatar_url || null, permissions: me.permissions || null});
        notifyAuthChange();
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/auth/login`, {
            method: "POST", headers: {
                "Content-Type": "application/json",
            }, body: JSON.stringify({email, password, ...(captcha || {})}),
        });

        if (!response.ok) {
            throw new Error("Invalid credentials");
        }

        const data = await response.json();
        localStorage.setItem("token", data.access_token);
        // Role comes from /users/me (login response carries no role).
        try {
            const me = await fetch(`${API_BASE_URL}/users/me`, {
                headers: {Authorization: `Bearer ${data.access_token}`},
            });
            if (me.ok) {
                storeUser(await me.json());
            } else {
                storeUser({id: null, email, role: "viewer"});
            }
        } catch (e) {
            storeUser({id: null, email, role: "viewer"});
        }
        notifyAuthChange();
    } catch (error) {
        console.error("Login failed:", error);
        throw error;
    }
};

// --- Session expiry (2026-12-14) -------------------------------------
// Reza's bug: when the JWT expired, pages toasted the raw backend
// detail ("Token has expired") and stayed put, while other pages
// kept showing cached data. Now every API path funnels a session
// 401 through handleSessionExpired(): clear the session and return
// to the login page automatically, remembering where the user was
// so a fresh login lands back there. Only the backend's session
// details count — a wrong password / 2FA code / IPPanel upstream
// 401 must never log the user out.
const SESSION_EXPIRED_DETAILS = new Set([
    "Token has expired",
    "Invalid token",
    "Not authenticated",
    "User not found or inactive",
]);
const RETURN_TO_KEY = "lmp-return-to";
let sessionExpiryHandled = false;

/** True when this 401 means "your session is gone" (not a bad
 * password/code/upstream key). Requires a stored token: a 401 on
 * the login page itself is a credential error, not an expiry. */
export function isSessionExpiredDetail(status, detail) {
    return (
        status === 401 &&
        typeof detail === "string" &&
        SESSION_EXPIRED_DETAILS.has(detail) &&
        !!localStorage.getItem("token")
    );
}

/** Clear the session and go to the login page, preserving the
 * current path as the post-login return target. Idempotent: the
 * many parallel polls that 401 at once trigger one redirect. */
export function handleSessionExpired() {
    if (sessionExpiryHandled) return;
    sessionExpiryHandled = true;
    try {
        const here = window.location.pathname.startsWith(BASE_PATH)
            ? window.location.pathname.slice(BASE_PATH.length) || "/"
            : window.location.pathname;
        if (here.startsWith("/admin/") && !here.startsWith("/admin/auth") && here !== "/admin/login" && here !== "/admin/reset-password") {
            sessionStorage.setItem(
                RETURN_TO_KEY,
                here + window.location.search
            );
        }
    } catch (e) {}
    localStorage.removeItem("token");
    localStorage.removeItem(USER_KEY);
    notifyAuthChange();
    window.location.replace(`${BASE_PATH}/admin/login`);
}

/** For the direct-fetch call sites that bypass utils/api.js
 * (Database export, Downloads, IPPanel upload): if the response is
 * a session 401, redirect to login and never resolve — the page is
 * unloading, and resolving/rejecting would let the caller toast a
 * raw expiry error first. Otherwise resolves immediately. */
export async function checkSessionResponse(response) {
    if (!response || response.status !== 401) return;
    let detail = null;
    try {
        const body = await response.clone().json();
        detail = body && body.detail;
    } catch (e) {}
    if (isSessionExpiredDetail(response.status, detail)) {
        handleSessionExpired();
        await new Promise(() => {});
    }
}

/** The path to land on after login: where the session expired, or
 * the dashboard. Consumed once; only same-app absolute paths. */
export function consumeReturnPath() {
    try {
        const target = sessionStorage.getItem(RETURN_TO_KEY);
        sessionStorage.removeItem(RETURN_TO_KEY);
        if (
            target &&
            target.startsWith("/admin/") &&
            !target.startsWith("/admin/auth") &&
            target !== "/admin/login" &&
            target !== "/admin/reset-password"
        ) {
            return target;
        }
    } catch (e) {}
    return "/admin/dashboard";
}

/** Decode a JWT's exp (seconds) without verifying — client-side
 * expiry awareness only; the backend still enforces everything.
 * Null for non-JWT tokens (the demo token). */
function tokenExpirySeconds(token) {
    try {
        const parts = String(token).split(".");
        if (parts.length !== 3) return null;
        const payload = JSON.parse(
            atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
        );
        return typeof payload.exp === "number" ? payload.exp : null;
    } catch (e) {
        return null;
    }
}

export const logout = () => {
    // Login audit 2026-12-14: revoke server-side too (token_version
    // bump) — clearing localStorage alone left a copied token valid.
    // Best-effort fire-and-forget; local logout never waits on it.
    const token = localStorage.getItem("token");
    if (token && process.env.NEXT_PUBLIC_DEMO_MODE !== "true") {
        try {
            fetch(`${API_BASE_URL}/auth/logout`, {
                method: "POST",
                headers: {Authorization: `Bearer ${token}`},
                keepalive: true,
            }).catch(() => {});
        } catch (e) {}
    }
    localStorage.removeItem("token");
    localStorage.removeItem(USER_KEY);
    try { sessionStorage.removeItem(RETURN_TO_KEY); } catch (e) {}
    notifyAuthChange();
};

export const isAuthenticated = () => {
    // Next.js migration (2026-12-13): guard for the static-export
    // prerender, where localStorage does not exist — unauthenticated
    // on the server, the client re-checks after mount.
    // Session expiry (2026-12-14): a stored-but-expired JWT counts
    // as logged out, so route guards send the user to login instead
    // of rendering pages full of cached data. Non-JWT tokens (the
    // demo token) keep the old presence-only behaviour.
    try {
        const token = localStorage.getItem("token");
        if (!token) return false;
        const exp = tokenExpirySeconds(token);
        if (exp !== null && exp * 1000 <= Date.now()) return false;
        return true;
    } catch (e) {
        return false;
    }
};
