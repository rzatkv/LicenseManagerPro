"use client";
import React, {useEffect, useState, useRef} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {get, post} from "../utils/api";
import {getSocialRedirectUri} from "../utils/socialAuth";
import {consumeReturnPath, notifyAuthChange} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import "../styles/Login.css";
import {LogIn} from "lucide-react";

// OAuth callback (/admin/auth/callback; the registered
// redirect URI /auth/callback legacy-redirects here, v3.0.14): the provider redirects here
// with ?code= and ?state=provider:intent:nonce. The nonce is verified
// against the state stored in sessionStorage before the redirect; a
// mismatch means the round-trip is not ours and the login is refused.
// intent "login" exchanges the code for a JWT and enters the app;
// intent "link" exchanges it with the current JWT and returns to
// Profile. The query may also live after the "#" (some providers put
// it there) — both places are read. Next.js migration (2026-12-13):
// the demo no longer uses a HashRouter — it has real paths under the
// /LicenseManagerPro basePath — but the hash fallback stays, since
// the provider decides where the query lands, not the router.
function parseCallbackQuery() {
    const fromSearch = new URLSearchParams(window.location.search);
    if (fromSearch.get("code") || fromSearch.get("state") || fromSearch.get("error")) {
        return {
            code: fromSearch.get("code"),
            state: fromSearch.get("state"),
            error: fromSearch.get("error"),
            errorDescription: fromSearch.get("error_description"),
        };
    }
    if (window.location.hash.includes("?")) {
        const fromHash = new URLSearchParams(window.location.hash.split("?")[1]);
        return {
            code: fromHash.get("code"),
            state: fromHash.get("state"),
            error: fromHash.get("error"),
            errorDescription: fromHash.get("error_description"),
        };
    }
    return {code: null, state: null, error: null, errorDescription: null};
}

function SocialCallback() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const router = useRouter();
    const [error, setError] = useState("");
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return undefined;
        started.current = true;
        (async () => {
            const {code, state, error: providerError, errorDescription} = parseCallbackQuery();
            if (providerError) {
                setError(errorDescription || providerError);
                return;
            }
            if (!code || !state) {
                setError(t("social.missingCode"));
                return;
            }
            const [provider, intent] = String(state).split(":");
            if (provider !== "google" && provider !== "github") {
                setError(t("social.unknownProvider"));
                return;
            }
            if (intent !== "login" && intent !== "link") {
                setError(t("social.stateMismatch"));
                return;
            }
            let stored = null;
            try {
                stored = sessionStorage.getItem("lmp-oauth-state");
                sessionStorage.removeItem("lmp-oauth-state");
            } catch (e) {}
            if (!stored || stored !== state) {
                setError(t("social.stateMismatch"));
                return;
            }
            const redirectUri = getSocialRedirectUri();
            // Audit fix F2 (2026-12-13): linking a social identity
            // needs the current password as a step-up. Profile asks
            // for it before the OAuth redirect and stores it in
            // sessionStorage (same place as the state nonce, same
            // origin, cleared on tab close); the callback sends it
            // with the link exchange and removes it immediately
            // after, success or failure, so it never lingers.
            let linkPassword = null;
            try {
                linkPassword = sessionStorage.getItem("lmp-oauth-link-password");
                sessionStorage.removeItem("lmp-oauth-link-password");
            } catch (e) {}
            try {
                if (intent === "login") {
                    const data = await post(`/auth/${provider}`, {code, redirect_uri: redirectUri});
                    // Login audit 2026-12-14: a 2FA-enabled account
                    // answers with the step-up (access_token: "") —
                    // stash the temp token and let the login page
                    // render the code step instead of storing an
                    // empty token and bouncing off the route guard.
                    if (data && data.requires_2fa) {
                        try {
                            sessionStorage.setItem("lmp-pending-2fa", JSON.stringify({
                                temp_token: data.temp_token,
                                twofa_channel: data.twofa_channel || "totp",
                            }));
                        } catch (e) {}
                        router.replace("/admin/login");
                        return;
                    }
                    localStorage.setItem("token", data.access_token);
                    try {
                        const u = await get("/users/me");
                        localStorage.setItem("lmp-user", JSON.stringify({id: u.id != null ? u.id : null, email: u.email || "", role: u.role || "viewer", display_name: u.display_name || null, avatar_url: u.avatar_url || null, permissions: u.permissions || null}));
                    } catch (e) {
                        localStorage.setItem("lmp-user", JSON.stringify({email: "", role: "viewer"}));
                    }
                    notifyAuthChange();
                    router.push(consumeReturnPath());
                } else {
                    await post(`/auth/${provider}/link`, {
                        code,
                        redirect_uri: redirectUri,
                        ...(linkPassword ? {current_password: linkPassword} : {}),
                    });
                    toast.success(t("social.linkedToast"));
                    router.push("/admin/profile");
                }
            } catch (err) {
                if (err && err.status === 404) setError(t("social.noAccountLinked"));
                else setError((err && err.message) || t("social.callbackError"));
            } finally {
                if (linkPassword !== null) {
                    try {
                        sessionStorage.removeItem("lmp-oauth-link-password");
                    } catch (e) {}
                }
            }
        })();
        return undefined;
    }, [router, t, toast]);

    return (
        <div className="login-container">
            <div className="login-layout">
                <div className="login-form login-anim">
                    <h1>{t("social.callbackTitle")}</h1>
                    {error ? (
                        <>
                            <div className="error-message">{error}</div>
                            <p className="login-subtitle">
                                <Link href="/admin/login"><LogIn size={16} /> {t("login.title")}</Link>
                            </p>
                        </>
                    ) : (
                        <p className="login-subtitle">{t("common.loading")}</p>
                    )}
                </div>
            </div>
        </div>
    );
}

export default SocialCallback;
