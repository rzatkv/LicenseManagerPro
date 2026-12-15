"use client";
import React, {useState} from "react";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import {post} from "../utils/api";
import {useLanguage} from "../i18n";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Login.css";

// Reset password (v3.0.16): public page at /reset-password?token=...,
// linked from the forgot-password email (and, in demo mode, from the
// demo token shown on the login page). The token is single-use and
// expires after 60 minutes; after a reset, 2FA (if enabled) is still
// required at the next login — that check lives in /auth/login.
function ResetPassword() {
    const {t} = useLanguage();
    const searchParams = useSearchParams();
    const token = searchParams.get("token") || "";
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError("");
        if (newPassword.length < 8) {
            setError(t("profile.passwordTooShort"));
            return;
        }
        if (newPassword !== confirmPassword) {
            setError(t("profile.passwordsMismatch"));
            return;
        }
        setBusy(true);
        try {
            await post("/auth/reset-password", {token, new_password: newPassword});
            setDone(true);
        } catch (err) {
            setError(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="login-container">
            <div className="login-top-controls">
                <ThemeToggle />
                <LanguageMenu />
            </div>
            <div className="login-layout">
                <form className="login-form login-anim" onSubmit={handleSubmit}>
                    <h1>{t("resetPassword.title")}</h1>
                    {!token ? (
                        <p className="login-subtitle">{t("resetPassword.noToken")}</p>
                    ) : done ? (
                        <>
                            <p className="login-subtitle">{t("resetPassword.done")}</p>
                            <Link href="/admin/login" style={{marginTop: 10, display: "block", textAlign: "center"}}>{t("resetPassword.backToLogin")}</Link>
                        </>
                    ) : (
                        <>
                            <p className="login-subtitle">{t("resetPassword.hint")}</p>
                            {error && <div className="error-message">{error}</div>}
                            <div className="form-group">
                                <label>{t("profile.newPassword")}:</label>
                                <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
                            </div>
                            <div className="form-group">
                                <label>{t("profile.confirmNewPassword")}:</label>
                                <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
                            </div>
                            <button type="submit" disabled={busy}>{t("resetPassword.button")}</button>
                            <Link href="/admin/login" style={{marginTop: 10, display: "block", textAlign: "center"}}>{t("resetPassword.backToLogin")}</Link>
                        </>
                    )}
                </form>
            </div>
        </div>
    );
}

export default ResetPassword;
