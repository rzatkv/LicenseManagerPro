"use client";
// Shared helpers for social login (Telegram / Google / GitHub) and
// passwordless phone login (v3.0.14). Used by Login, SocialCallback
// and Profile so the authorize URL, the state nonce and the phone
// shape check cannot drift apart between the three pages.
import {BASE_PATH} from "../config";

// Admin move (2026-12-15): the callback PAGE lives at
// /admin/auth/callback, but this path is the redirect URI
// REGISTERED in the Google/GitHub OAuth apps and must stay
// /auth/callback — that legacy route client-redirects to
// /admin/auth/callback preserving code/state, and the code
// exchange sends this original redirect_uri, so existing OAuth
// apps keep working with no re-registration.
export const SOCIAL_CALLBACK_PATH = "/auth/callback";

/** The redirect URI registered in the Google/GitHub OAuth app. It is
 * derived from the current origin, so it is right on any domain.
 * Next.js migration (2026-12-13): includes the deployment basePath
 * when set (the demo build), and — because trailingSlash is false —
 * has NO trailing slash, matching the registered URI exactly. */
export function getSocialRedirectUri() {
    return `${window.location.origin}${BASE_PATH}${SOCIAL_CALLBACK_PATH}`;
}

export function makeOAuthNonce() {
    try {
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    } catch (e) {
        return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    }
}

/**
 * Redirect the browser to the provider's authorize page.
 * `intent` is "login" (from the login page) or "link" (from Profile).
 * The full state string is kept in sessionStorage so the callback page
 * can verify the round-trip.
 */
export function startOAuthRedirect(provider, intent, clientId) {
    const nonce = makeOAuthNonce();
    const state = `${provider}:${intent}:${nonce}`;
    try {
        sessionStorage.setItem("lmp-oauth-state", state);
    } catch (e) {}
    const redirectUri = getSocialRedirectUri();
    let url = null;
    if (provider === "google") {
        url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent("openid email profile")}&state=${encodeURIComponent(state)}`;
    } else if (provider === "github") {
        url = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent("read:user user:email")}&state=${encodeURIComponent(state)}`;
    } else {
        return;
    }
    window.location.assign(url);
}

/**
 * A phone identifier: no "@", and 10-15 digits after stripping spaces
 * and dashes, with an optional leading "+". Iranian 09xxxxxxxxx and
 * +98xxxxxxxxx both match.
 */
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
export function normalizeIdentifierDigits(value) {
    return String(value || "").split("").map((ch) => {
        const fa = FA_DIGITS.indexOf(ch);
        if (fa >= 0) return String(fa);
        const ar = AR_DIGITS.indexOf(ch);
        if (ar >= 0) return String(ar);
        return ch;
    }).join("");
}

export function isPhoneIdentifier(value) {
    // Login audit 2026-12-14: Persian/Arabic digits and ( ) . must
    // be recognised like the backend canonicalizer does — a number
    // typed on a Persian keyboard is a phone, not an email.
    const cleaned = normalizeIdentifierDigits(value).replace(/[\s\-().]/g, "");
    return !cleaned.includes("@") && /^\+?\d{10,15}$/.test(cleaned);
}

/** Canonical phone form: a leading 0 becomes +98, the rest is kept. */
export function normalizePhone(value) {
    const cleaned = normalizeIdentifierDigits(value).replace(/[\s\-().]/g, "");
    if (/^0\d{10}$/.test(cleaned)) return `+98${cleaned.slice(1)}`;
    if (/^\d{10,15}$/.test(cleaned)) return `+${cleaned}`;
    return cleaned;
}

/**
 * Telegram auth via the programmatic Login API (v3.0.15). The Login
 * Widget IFRAME is gone: its data-onauth handler is eval()ed by
 * telegram-widget.js (__parseFunction), which the app's CSP (no
 * 'unsafe-eval') blocks — initWidget threw before the iframe was
 * ever created, so the Profile/Login Telegram row stayed empty for
 * every bot, real or demo (live-DOM measured 2026-11-29: the script
 * tag was injected and executed, window.Telegram existed, but no
 * iframe appeared and the script died with an uncaught EvalError).
 *
 * The script is therefore loaded PLAIN (no data-telegram-login
 * attributes, so initWidget finds no widgets and eval never runs),
 * and the button calls Telegram.Login.auth, which opens Telegram's
 * auth popup and hands back the signed auth object — no eval, no
 * iframe, no CSP change. The popup needs the bot's NUMERIC id
 * (from GET /auth/social-config), not the username.
 */
const TELEGRAM_WIDGET_URL = "https://telegram.org/js/telegram-widget.js?22";

let telegramScriptPromise = null;

/** Load the Telegram widget script once; resolves when window.Telegram.Login exists. */
export function ensureTelegramScript() {
    if (typeof window !== "undefined" && window.Telegram && window.Telegram.Login) {
        return Promise.resolve();
    }
    if (telegramScriptPromise) return telegramScriptPromise;
    telegramScriptPromise = new Promise((resolve, reject) => {
        // A stale tag that never loaded must not hang later retries.
        const stale = document.querySelector(`script[src="${TELEGRAM_WIDGET_URL}"]`);
        if (stale) stale.remove();
        const script = document.createElement("script");
        script.src = TELEGRAM_WIDGET_URL;
        script.async = true;
        script.onload = () => {
            if (window.Telegram && window.Telegram.Login) resolve();
            else reject(new Error("telegram script loaded without Login API"));
        };
        script.onerror = () => reject(new Error("telegram script failed to load"));
        document.head.appendChild(script);
    });
    // A failed load must not poison later retries.
    telegramScriptPromise.catch(() => {
        telegramScriptPromise = null;
    });
    return telegramScriptPromise;
}

/**
 * Open Telegram's auth popup for `botId` and call onAuth with the
 * signed auth object ({id, first_name, username, auth_date, hash}).
 * onError fires only for real failures (script load, missing bot
 * id); a popup the user simply closes calls neither callback.
 */
export async function startTelegramAuth(botId, onAuth, onError) {
    if (!botId) {
        if (onError) onError(new Error("telegram bot id missing"));
        return;
    }
    try {
        await ensureTelegramScript();
        window.Telegram.Login.auth({bot_id: botId, request_access: "write"}, (auth) => {
            if (auth) {
                try {
                    onAuth(auth);
                } catch (e) {}
            }
            // Falsy auth = the user closed the popup without signing in.
        });
    } catch (err) {
        if (onError) onError(err);
    }
}

/** Demo-mode Telegram auth payload: the demo bot does not exist, so
 * Telegram can never sign a real object for it. The demo mock accepts
 * any body for /auth/telegram/link (and /auth/telegram once linked),
 * exactly like it accepts any OAuth code for Google/GitHub. */
export function demoTelegramAuth() {
    return {
        id: 1,
        first_name: "Demo",
        username: "demo_user",
        auth_date: Math.floor(Date.now() / 1000),
        hash: "demo",
    };
}
