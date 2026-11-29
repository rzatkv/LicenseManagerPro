import React, {useState, useEffect, useRef, useCallback} from "react";
import {useNavigate} from "react-router-dom";
import {login as loginRequest} from "../utils/auth";
import {get, post} from "../utils/api";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {useLanguage} from "../i18n";
import {isPhoneIdentifier, startTelegramAuth, demoTelegramAuth, startOAuthRedirect} from "../utils/socialAuth";
import {TelegramIcon, GoogleIcon, GitHubIcon} from "../components/SocialBrandIcons";
import "../styles/SocialButtons.css";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import "../styles/Login.css";
import {LogIn, ShieldCheck} from "lucide-react";

function Login() {
    const {t} = useLanguage();
    const [identifier, setIdentifier] = useState(DEMO_MODE ? "demo@demo.com" : "");
    const [password, setPassword] = useState(DEMO_MODE ? "demo1234" : "");
    const [error, setError] = useState("");
    // v3.0.14: social login config (public) + phone-login code step.
    const [socialConfig, setSocialConfig] = useState(null);
    const [telegramWidgetError, setTelegramWidgetError] = useState(false);
    const [phoneCode, setPhoneCode] = useState("");
    const [phoneDestination, setPhoneDestination] = useState("");
    const [phoneDemoCode, setPhoneDemoCode] = useState("");
    const [phoneBusy, setPhoneBusy] = useState(false);
    const [phoneResent, setPhoneResent] = useState(false);
    const [siteName, setSiteName] = useState("License Manager Pro");
    const [logoUrl, setLogoUrl] = useState("./logo.svg");
    // Second login step (TOTP 2FA): shown only when the backend answers
    // the first step with {requires_2fa: true, temp_token}.
    const [step, setStep] = useState("credentials");
    const [tempToken, setTempToken] = useState("");
    const [code, setCode] = useState("");
    // v3.0: the 2FA channel (totp/email/sms) comes back with requires_2fa;
    // the hint below the code box follows it. demoCode is demo-only: the
    // mock returns the demo 2FA code so the flow is testable (the Profile
    // page already publishes it).
    const [twofaChannel, setTwofaChannel] = useState("totp");
    const [demoCode, setDemoCode] = useState("");
    // v3.0.14: resend the login code for the email/SMS channel.
    const [resendBusy, setResendBusy] = useState(false);
    const [resendSent, setResendSent] = useState(false);
    // v3.0.16: forgot password — the backend always answers 200 (no
    // enumeration); in demo mode the mock returns the reset token so
    // the flow is testable without real email.
    const [showForgot, setShowForgot] = useState(false);
    const [forgotEmail, setForgotEmail] = useState("");
    const [forgotSent, setForgotSent] = useState(false);
    const [forgotDemoToken, setForgotDemoToken] = useState("");
    const [forgotBusy, setForgotBusy] = useState(false);
    // v3.0 maintenance: public status; when on, visitors see the
    // maintenance page (custom message) and admins sign in via the form.
    const [maintenance, setMaintenance] = useState(null);
    const [showMaintenanceLogin, setShowMaintenanceLogin] = useState(false);
    // v3.0 captcha: public config + one single-use custom challenge.
    const [captchaConfig, setCaptchaConfig] = useState(null);
    const [challenge, setChallenge] = useState(null);
    const [captchaAnswer, setCaptchaAnswer] = useState("");
    const [recaptchaState, setRecaptchaState] = useState("idle");
    const recaptchaBoxRef = useRef(null);
    const recaptchaWidgetId = useRef(null);
    const navigate = useNavigate();

    // Hero slides (v2.3 flagship login): rotating feature lines with a
    // smooth crossfade. Pure CSS/JS animation — no video asset, so the
    // demo bundle stays small and the offline demo keeps working.
    // Auto-advance pauses on hover/focus and is disabled entirely when
    // the user prefers reduced motion.
    const heroSlides = ["login.hero.1", "login.hero.2", "login.hero.3", "login.hero.4"];
    const [slide, setSlide] = useState(0);
    const [heroPaused, setHeroPaused] = useState(false);
    useEffect(() => {
        if (heroPaused) return undefined;
        if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
        const id = setInterval(() => setSlide((s) => (s + 1) % heroSlides.length), 5000);
        return () => clearInterval(id);
    }, [heroPaused, heroSlides.length]);

    // Branding: best-effort only — the settings endpoint needs auth, so
    // before login this fails quietly in real mode and the defaults render.
    // (In demo mode the mock answers without auth.)
    useEffect(() => {
        let cancelled = false;
        get("/settings")
            .then((data) => {
                if (cancelled || !data) return;
                if (data.site_name) setSiteName(data.site_name);
                if (data.logo_url) setLogoUrl(data.logo_url);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    // Social config (public, v3.0.14): which providers are configured.
    // Fails quietly — no config means no social buttons.
    useEffect(() => {
        let cancelled = false;
        get("/auth/social-config")
            .then((data) => { if (!cancelled && data) setSocialConfig(data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    // Maintenance status (public, v3.0) + captcha config (public, v3.0).
    // Both fail quietly: no maintenance info means normal login, and no
    // captcha config means captcha off (the server is the authority —
    // the login still fails closed server-side if captcha is on).
    useEffect(() => {
        let cancelled = false;
        get("/system/maintenance")
            .then((data) => { if (!cancelled && data) setMaintenance(data); })
            .catch(() => {});
        get("/captcha/config")
            .then((data) => { if (!cancelled && data) setCaptchaConfig(data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const fetchChallenge = useCallback(() => {
        setChallenge(null);
        setCaptchaAnswer("");
        post("/captcha/challenge", {})
            .then((data) => { if (data) setChallenge(data); })
            .catch(() => {});
    }, []);

    // Custom captcha: mint one single-use challenge when the config says so.
    useEffect(() => {
        if (captchaConfig && captchaConfig.type === "custom") fetchChallenge();
    }, [captchaConfig, fetchChallenge]);

    // Google reCAPTCHA (v2 checkbox / v3 invisible): load the Google
    // script on demand. If it fails (offline, blocked, bad site key) the
    // page keeps working — the login attempt fails closed server-side
    // with a clear error instead of crashing the page.
    useEffect(() => {
        if (!captchaConfig || (captchaConfig.type !== "recaptcha-v2" && captchaConfig.type !== "recaptcha-v3")) return undefined;
        if (!captchaConfig.site_key) { setRecaptchaState("failed"); return undefined; }
        if (window.grecaptcha) { setRecaptchaState("ready"); return undefined; }
        setRecaptchaState("loading");
        const script = document.createElement("script");
        script.src = captchaConfig.type === "recaptcha-v3"
            ? `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(captchaConfig.site_key)}`
            : "https://www.google.com/recaptcha/api.js";
        script.async = true;
        script.defer = true;
        script.onload = () => setRecaptchaState("ready");
        script.onerror = () => setRecaptchaState("failed");
        document.head.appendChild(script);
        return () => { /* keep the script for the session: reCAPTCHA is global */ };
    }, [captchaConfig]);

    // reCAPTCHA v2 checkbox: render the widget once the script is ready.
    useEffect(() => {
        if (!captchaConfig || captchaConfig.type !== "recaptcha-v2") return undefined;
        if (recaptchaState !== "ready" || !window.grecaptcha || !recaptchaBoxRef.current) return undefined;
        if (recaptchaWidgetId.current !== null) return undefined;
        try {
            recaptchaWidgetId.current = window.grecaptcha.render(recaptchaBoxRef.current, {
                sitekey: captchaConfig.site_key,
            });
        } catch (e) {
            setRecaptchaState("failed");
        }
        return undefined;
    }, [captchaConfig, recaptchaState]);

    // Store the JWT and the user's email/role exactly as utils/auth.js
    // login() does (same localStorage keys), then enter the app.
    // Uses get() so it works in demo mode too (mock /users/me).
    const finishLogin = async (token) => {
        localStorage.setItem("token", token);
        try {
            const u = await get("/users/me");
            localStorage.setItem("lmp-user", JSON.stringify({id: u.id != null ? u.id : null, email: u.email || identifier, role: u.role || "viewer", display_name: u.display_name || null, avatar_url: u.avatar_url || null}));
        } catch (e) {
            localStorage.setItem("lmp-user", JSON.stringify({email: identifier, role: "viewer"}));
        }
        navigate("/dashboard");
    };

    // Telegram login (v3.0.15): the button (not the widget iframe —
    // its data-onauth eval is blocked by the CSP, see socialAuth.js)
    // opens Telegram's auth popup and hands us the signed object;
    // the backend verifies the hash and returns a JWT (or 404 when no
    // account is linked yet — the user must link it from Profile first).
    // In the demo the bot does not exist, so the demo payload goes
    // straight to the same endpoint.
    const handleTelegramAuth = async (auth) => {
        setError("");
        try {
            const data = await post("/auth/telegram", auth);
            await finishLogin(data.access_token);
        } catch (err) {
            if (err && err.status === 404) setError(t("social.noAccountLinked"));
            else setError((err && err.message) || t("login.invalid"));
        }
    };

    const handleTelegramButton = () => {
        setTelegramWidgetError(false);
        if (DEMO_MODE) {
            handleTelegramAuth(demoTelegramAuth());
            return;
        }
        if (!socialConfig || !socialConfig.telegram_bot_id) {
            setTelegramWidgetError(true);
            return;
        }
        startTelegramAuth(
            socialConfig.telegram_bot_id,
            (auth) => handleTelegramAuth(auth),
            () => setTelegramWidgetError(true),
        );
    };

    // Phone login (v3.0.14): request a 6-digit SMS code, then verify it.
    // The backend's error detail is shown as-is (SMS not configured,
    // no account for this number, …) instead of a generic message.
    const sendPhoneCode = async () => {
        setError("");
        setPhoneBusy(true);
        try {
            const data = await post("/auth/phone/request-code", {phone: identifier.trim()});
            setPhoneDestination(data.destination || "");
            setPhoneDemoCode(data.demo_code || "");
            setPhoneCode("");
            setPhoneResent(step === "phone");
            setStep("phone");
        } catch (err) {
            setError((err && err.message) || t("login.invalid"));
        } finally {
            setPhoneBusy(false);
        }
    };

    const handleVerifyPhoneCode = async (e) => {
        e.preventDefault();
        setError("");
        try {
            const data = await post("/auth/phone/verify", {phone: identifier.trim(), code: phoneCode.trim()});
            await finishLogin(data.access_token);
        } catch (err) {
            setError((err && err.message) || t("twofa.invalidCode"));
        }
    };

    // Captcha payload for the login request (v3.0): custom models send the
    // single-use challenge id + answer; reCAPTCHA sends the token. Returns
    // null when captcha is off. For v3 the token is minted here, at submit.
    const captchaPayload = async () => {
        if (!captchaConfig || captchaConfig.type === "off") return null;
        if (captchaConfig.type === "custom") {
            return {captcha_challenge_id: challenge ? challenge.challenge_id : null, captcha_answer: captchaAnswer};
        }
        if (captchaConfig.type === "recaptcha-v2") {
            let token = "";
            try { token = window.grecaptcha && recaptchaWidgetId.current !== null ? window.grecaptcha.getResponse(recaptchaWidgetId.current) : ""; } catch (e) {}
            return {captcha_token: token};
        }
        // reCAPTCHA v3: invisible, score-based; no token without the script.
        if (window.grecaptcha && recaptchaState === "ready") {
            try {
                const token = await window.grecaptcha.execute(captchaConfig.site_key, {action: "login"});
                return {captcha_token: token};
            } catch (e) { return {captcha_token: ""}; }
        }
        return {captcha_token: ""};
    };

    const refreshChallengeAfterFailure = () => {
        if (captchaConfig && captchaConfig.type === "custom") fetchChallenge();
        if (captchaConfig && captchaConfig.type === "recaptcha-v2" && window.grecaptcha && recaptchaWidgetId.current !== null) {
            try { window.grecaptcha.reset(recaptchaWidgetId.current); } catch (e) {}
        }
    };

    const enterTwofaStep = (temp_token, channel, demo_code) => {
        setTempToken(temp_token);
        setTwofaChannel(channel || "totp");
        setDemoCode(demo_code || "");
        setCode("");
        setResendSent(false);
        setStep("2fa");
    };

    // v3.0.14: a login that fails because the 2FA code could not be
    // sent (SMS/email not configured, or no phone number) must surface
    // that detail instead of the generic "invalid credentials" message.
    const isTwofaSendFailure = (message) =>
        /(sms|email).*not configured|no phone number/i.test(message || "");
    const loginErrorMessage = (err) => {
        if (err && /captcha/i.test(err.message || "")) return t("captcha.failed");
        if (err && isTwofaSendFailure(err.message)) return err.message;
        return t("login.invalid");
    };

    const handleResendLogin2fa = async () => {
        setResendBusy(true);
        setError("");
        try {
            await post("/auth/2fa/resend-login", {temp_token: tempToken});
            setResendSent(true);
        } catch (err) {
            setError(err.message || t("twofa.invalidCode"));
        } finally {
            setResendBusy(false);
        }
    };

    const handleLogin = async (e) => {
        e.preventDefault();
        setError("");
        // Phone identifier: no password — send an SMS code instead.
        if (isPhoneIdentifier(identifier)) {
            await sendPhoneCode();
            return;
        }
        const captcha = await captchaPayload();
        // Demo mode: the mock login verifies the captcha server-side.
        if (DEMO_MODE) {
            try {
                await loginRequest(identifier, password, captcha);
                navigate("/dashboard");
            } catch (err) {
                if (err && err.requires2fa) {
                    enterTwofaStep(err.tempToken, err.twofaChannel, err.demoCode);
                    return;
                }
                setError(loginErrorMessage(err));
                refreshChallengeAfterFailure();
            }
            return;
        }
        try {
            const response = await fetch(`${API_BASE_URL}/auth/login`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({email: identifier, password, ...(captcha || {})}),
            });
            if (!response.ok) {
                let detail = "";
                try { detail = (await response.json()).detail || ""; } catch (e) {}
                throw new Error(detail || "Invalid credentials");
            }
            const data = await response.json();
            if (data.requires_2fa) {
                // No access token yet: the temp token is exchanged for a
                // JWT at /auth/verify-2fa. No way to skip this step.
                enterTwofaStep(data.temp_token, data.twofa_channel, "");
                return;
            }
            await finishLogin(data.access_token);
        } catch (err) {
            setError(loginErrorMessage(err));
            refreshChallengeAfterFailure();
        }
    };

    // Forgot password (v3.0.16): the backend always answers 200 so
    // the response never reveals whether the email exists; in demo
    // mode the mock returns the reset token for the test flow.
    const handleForgotPassword = async () => {
        setForgotBusy(true);
        try {
            const data = await post("/auth/forgot-password", {email: forgotEmail.trim()});
            setForgotSent(true);
            setForgotDemoToken((data && data.demo_token) || "");
        } catch (err) {
            setError(err.message || t("common.error"));
        } finally {
            setForgotBusy(false);
        }
    };

    const handleVerify2fa = async (e) => {
        e.preventDefault();
        setError("");
        try {
            const data = await post("/auth/verify-2fa", {temp_token: tempToken, code: code.trim()});
            await finishLogin(data.access_token);
        } catch (err) {
            setError(t("twofa.invalidCode"));
        }
    };

    const backToCredentials = () => {
        setStep("credentials");
        setTempToken("");
        setCode("");
        setError("");
        setResendSent(false);
        setPhoneCode("");
        setPhoneDestination("");
        setPhoneDemoCode("");
        setPhoneResent(false);
    };

    const twofaHintKey = twofaChannel === "email" ? "twofa.emailHint" : twofaChannel === "sms" ? "twofa.smsHint" : "twofa.loginHint";

    return (
        <div className="login-container">
            {/* Floating gradient orbs (decorative, GPU-friendly drift). */}
            <div className="login-orbs" aria-hidden="true">
                <span className="login-orb login-orb-1" />
                <span className="login-orb login-orb-2" />
                <span className="login-orb login-orb-3" />
            </div>
            {/* Same controls as the app header (ThemeToggle + LanguageMenu):
                the old native <select> pair looked nothing like the header
                and its wide pills overlapped the hero logo on short phone
                viewports (v2.3.1 defect). */}
            <div className="login-top-controls">
                <ThemeToggle />
                <LanguageMenu />
            </div>
            {maintenance && maintenance.enabled && !showMaintenanceLogin ? (
                <div className="login-layout">
                    <div className="login-form login-anim maintenance-card">
                        <img src={logoUrl} alt={siteName} className="login-logo" />
                        <h1>{t("maintenance.title")}</h1>
                        <p className="login-subtitle">{maintenance.message || t("maintenance.defaultMessage")}</p>
                        <button type="button" onClick={() => setShowMaintenanceLogin(true)}>{t("maintenance.adminLogin")}</button>
                    </div>
                </div>
            ) : (
            <div className="login-layout">
                <div
                    className="login-hero"
                    onMouseEnter={() => setHeroPaused(true)}
                    onMouseLeave={() => setHeroPaused(false)}
                    onFocus={() => setHeroPaused(true)}
                    onBlur={() => setHeroPaused(false)}
                >
                    <img src={logoUrl} alt="" className="login-hero-logo" />
                    <div className="login-hero-slides" aria-live="polite">
                        {heroSlides.map((key, i) => (
                            <p key={key} className={i === slide ? "login-hero-slide active" : "login-hero-slide"}>
                                {t(key)}
                            </p>
                        ))}
                    </div>
                    <div className="login-hero-dots">
                        {heroSlides.map((key, i) => (
                            <button
                                key={key}
                                type="button"
                                className={i === slide ? "login-hero-dot active" : "login-hero-dot"}
                                aria-label={`${i + 1} / ${heroSlides.length}`}
                                onClick={() => setSlide(i)}
                            />
                        ))}
                    </div>
                </div>
            {step === "2fa" ? (
                <form className="login-form login-anim" onSubmit={handleVerify2fa}>
                    <img src={logoUrl} alt={siteName} className="login-logo" />
                    <h1>{t("login.twoFactorTitle")}</h1>
                    <p className="login-subtitle">{t(twofaHintKey)}</p>
                    {demoCode && <p className="login-subtitle">{t("twofa.demoCode")}: {demoCode}</p>}
                    {error && <div className="error-message">{error}</div>}
                    <div className="form-group">
                        <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            pattern="[0-9]*"
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
                            aria-label={t("twofa.loginHint")}
                            autoFocus
                            required
                        />
                    </div>
                    <button type="submit"><ShieldCheck size={18} />{t("twofa.verify")}</button>
                    {(twofaChannel === "email" || twofaChannel === "sms") && (
                        <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={handleResendLogin2fa} disabled={resendBusy}>{t("twofa.resend")}</button>
                    )}
                    {resendSent && <p className="login-subtitle">{t("twofa.codeSent")}</p>}
                    <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={backToCredentials}>{t("common.back")}</button>
                </form>
            ) : step === "phone" ? (
                <form className="login-form login-anim" onSubmit={handleVerifyPhoneCode}>
                    <img src={logoUrl} alt={siteName} className="login-logo" />
                    <h1>{t("login.phoneCodeTitle")}</h1>
                    <p className="login-subtitle">{phoneDestination ? t("twofa.codeSentTo").replace("{destination}", phoneDestination) : t("login.phoneCodeHint")}</p>
                    {phoneDemoCode && <p className="login-subtitle">{t("twofa.demoCode")}: {phoneDemoCode}</p>}
                    <p className="login-subtitle">{t("login.codeExpires")}</p>
                    {error && <div className="error-message">{error}</div>}
                    <div className="form-group">
                        <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            pattern="[0-9]*"
                            value={phoneCode}
                            onChange={(e) => setPhoneCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
                            aria-label={t("login.phoneCodeTitle")}
                            autoFocus
                            required
                        />
                    </div>
                    <button type="submit" disabled={phoneBusy}><ShieldCheck size={18} />{t("login.verifyAndLogin")}</button>
                    <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={sendPhoneCode} disabled={phoneBusy}>{t("login.resendCode")}</button>
                    {phoneResent && <p className="login-subtitle">{t("twofa.codeSent")}</p>}
                    <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={backToCredentials}>{t("common.back")}</button>
                </form>
            ) : (
                <form className="login-form login-anim" onSubmit={handleLogin}>
                    <img src={logoUrl} alt={siteName} className="login-logo" />
                    <h1>{siteName}</h1>
                    <p className="login-subtitle">{t("login.subtitle")}</p>
                    {DEMO_MODE && (
                        <div className="demo-notice" style={{marginBottom: 12}}>
                            {t("login.demoNotice")}
                        </div>
                    )}
                    {error && <div className="error-message">{error}</div>}
                    <div className="form-group">
                        <label>{t("login.emailOrPhone")}:</label>
                        <input type="text" autoComplete="username" placeholder={t("login.identifierPlaceholder")} value={identifier} onChange={(e) => setIdentifier(e.target.value)} required />
                    </div>
                    {!isPhoneIdentifier(identifier) && (
                    <div className="form-group">
                        <label>{t("login.password")}:</label>
                        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                    </div>
                    )}
                    {captchaConfig && captchaConfig.type === "custom" && (
                        <div className="form-group captcha-box">
                            <label>{t("captcha.title")}:</label>
                            {challenge ? (
                                <>
                                    <p className="captcha-prompt">{t(`captcha.prompt.${challenge.model}`)}</p>
                                    <p className="captcha-display" aria-label={t(`captcha.prompt.${challenge.model}`)}>{challenge.display}</p>
                                    <div className="captcha-row">
                                        <input
                                            type="text"
                                            value={captchaAnswer}
                                            onChange={(e) => setCaptchaAnswer(e.target.value)}
                                            placeholder={t("captcha.answerPlaceholder")}
                                            autoComplete="off"
                                            required
                                        />
                                        <button type="button" className="btn-ghost" onClick={fetchChallenge}>{t("captcha.refresh")}</button>
                                    </div>
                                </>
                            ) : (
                                <p className="login-subtitle">{t("common.loading")}</p>
                            )}
                        </div>
                    )}
                    {captchaConfig && captchaConfig.type === "recaptcha-v2" && (
                        <div className="form-group captcha-box">
                            <label>{t("captcha.title")}:</label>
                            {recaptchaState === "failed" ? (
                                <p className="login-subtitle">{t("captcha.loadFailed")}</p>
                            ) : (
                                <>
                                    <div ref={recaptchaBoxRef} />
                                    <p className="login-subtitle">{t("captcha.v2hint")}</p>
                                </>
                            )}
                        </div>
                    )}
                    {captchaConfig && captchaConfig.type === "recaptcha-v3" && (
                        <div className="form-group captcha-box">
                            {recaptchaState === "failed" ? (
                                <p className="login-subtitle">{t("captcha.loadFailed")}</p>
                            ) : (
                                <p className="login-subtitle">{t("captcha.v3hint")}</p>
                            )}
                        </div>
                    )}
                    <button type="submit" disabled={phoneBusy}><LogIn size={18} />{isPhoneIdentifier(identifier) ? t("login.sendCode") : t("login.button")}</button>
                    {!isPhoneIdentifier(identifier) && (
                        <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={() => setShowForgot((v) => !v)}>{t("login.forgotPassword")}</button>
                    )}
                    {showForgot && !isPhoneIdentifier(identifier) && (
                        <div className="form-group" style={{marginTop: 10}}>
                            <label>{t("login.email")}:</label>
                            <input type="email" autoComplete="email" value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} placeholder={t("login.identifierPlaceholder")} />
                            <button type="button" style={{marginTop: 10, width: "100%"}} onClick={handleForgotPassword} disabled={forgotBusy || !forgotEmail.trim()}>{t("login.sendResetLink")}</button>
                            {forgotSent && <p className="login-subtitle">{t("login.resetLinkSent")}</p>}
                            {forgotDemoToken && (
                                <p className="login-subtitle">
                                    {t("login.demoResetToken")}: <a href={`#/reset-password?token=${encodeURIComponent(forgotDemoToken)}`}>{forgotDemoToken}</a>
                                </p>
                            )}
                        </div>
                    )}
                    {maintenance && maintenance.enabled && (
                        <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={() => setShowMaintenanceLogin(false)}>{t("maintenance.back")}</button>
                    )}
                    {socialConfig && (socialConfig.telegram_bot_username || socialConfig.google_client_id || socialConfig.github_client_id) && (
                        <div className="social-login">
                            <div className="social-divider"><span>{t("login.socialTitle")}</span></div>
                            <div className="social-row">
                                {socialConfig.google_client_id && (
                                    <button type="button" className="social-btn social-btn-google" onClick={() => startOAuthRedirect("google", "login", socialConfig.google_client_id)}><GoogleIcon /> {t("login.socialGoogle")}</button>
                                )}
                                {socialConfig.github_client_id && (
                                    <button type="button" className="social-btn social-btn-github" onClick={() => startOAuthRedirect("github", "login", socialConfig.github_client_id)}><GitHubIcon /> {t("login.socialGitHub")}</button>
                                )}
                                {socialConfig.telegram_bot_username && (
                                    <button type="button" className="social-btn social-btn-telegram" onClick={handleTelegramButton}><TelegramIcon /> {t("login.socialTelegram")}</button>
                                )}
                                {telegramWidgetError && <p className="login-subtitle">{t("social.telegramWidgetFailed")}</p>}
                            </div>
                        </div>
                    )}
                </form>
            )}
            </div>
            )}
        </div>
    );
}

export default Login;
