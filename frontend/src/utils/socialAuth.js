// Shared helpers for social login (Telegram / Google / GitHub) and
// passwordless phone login (v3.0.14). Used by Login, SocialCallback
// and Profile so the authorize URL, the state nonce and the phone
// shape check cannot drift apart between the three pages.

export const SOCIAL_CALLBACK_PATH = "/auth/callback";

/** The redirect URI registered in the Google/GitHub OAuth app. It is
 * derived from the current origin, so it is right on any domain. */
export function getSocialRedirectUri() {
    return `${window.location.origin}${SOCIAL_CALLBACK_PATH}`;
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
export function isPhoneIdentifier(value) {
    const cleaned = String(value || "").replace(/[\s-]/g, "");
    return !cleaned.includes("@") && /^\+?\d{10,15}$/.test(cleaned);
}

/** Canonical phone form: a leading 0 becomes +98, the rest is kept. */
export function normalizePhone(value) {
    const cleaned = String(value || "").replace(/[\s-]/g, "");
    if (/^0\d{10}$/.test(cleaned)) return `+98${cleaned.slice(1)}`;
    if (/^\d{10,15}$/.test(cleaned)) return `+${cleaned}`;
    return cleaned;
}

/**
 * Render the Telegram Login Widget into `container` for `botUsername`.
 * The widget calls the global function named in data-onauth with the
 * auth object, so a stable global is installed that forwards to the
 * latest `onAuth`. Returns a cleanup that removes the script tag.
 * `onError` fires when the widget script itself fails to load.
 */
export function loadTelegramWidget(container, botUsername, onAuth, onError) {
    if (!container || !botUsername) return () => {};
    container.innerHTML = "";
    window.__lmpTelegramAuth = (user) => {
        try {
            onAuth(user);
        } catch (e) {}
    };
    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-widget.js?22";
    script.async = true;
    script.setAttribute("data-telegram-login", botUsername);
    script.setAttribute("data-size", "large");
    script.setAttribute("data-onauth", "__lmpTelegramAuth(user)");
    script.setAttribute("data-request-access", "write");
    script.onerror = () => {
        if (onError) onError();
    };
    container.appendChild(script);
    return () => {
        try {
            container.removeChild(script);
        } catch (e) {}
    };
}
