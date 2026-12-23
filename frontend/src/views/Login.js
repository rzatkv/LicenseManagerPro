"use client";
import React, {useState, useEffect, useRef, useCallback} from "react";
import {useRouter} from "next/navigation";
import {login as loginRequest, notifyAuthChange, consumeReturnPath} from "../utils/auth";
import {get, post} from "../utils/api";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {isPhoneIdentifier, normalizeIdentifierDigits, startTelegramAuth, demoTelegramAuth, startOAuthRedirect} from "../utils/socialAuth";
import {TelegramIcon, GoogleIcon, GitHubIcon} from "../components/SocialBrandIcons";
import "../styles/SocialButtons.css";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import Modal from "../components/Modal";
import {applyBranding, resolveLogoUrl, resolveSiteName, BRANDING_CHANGED_EVENT, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import "../styles/Login.css";
import {LogIn, ShieldCheck} from "lucide-react";
import Link from "next/link";
import OtpInput from "../components/OtpInput";

// OTP page visual (12-13 redesign): a static SVG phone mockup —
// glass body, message bubble, and a row of mini boxes mirroring
// the real code length — so the step reads as a phone verification
// screen. No animation; colours come from the theme variables so
// it works in light + dark.
function PhoneOtpVisual({boxCount = 6}) {
    const count = Number.isInteger(boxCount) && boxCount >= 5 && boxCount <= 8 ? boxCount : 6;
    const boxW = 6;
    const boxGap = 2;
    const rowW = count * boxW + (count - 1) * boxGap;
    const rowX = 66 - rowW / 2;
    return (
        <div className="login-otp-visual" aria-hidden="true">
            <svg viewBox="0 0 132 176" role="img">
                <rect className="otp-phone-body" x="24" y="4" width="84" height="168" rx="18" />
                <rect className="otp-phone-screen" x="31" y="18" width="70" height="140" rx="12" />
                <rect className="otp-phone-speaker" x="58" y="10" width="16" height="3" rx="1.5" />
                <rect className="otp-phone-bubble" x="39" y="36" width="54" height="30" rx="10" />
                <circle className="otp-phone-bubble-dot" cx="52" cy="51" r="3" />
                <circle className="otp-phone-bubble-dot" cx="66" cy="51" r="3" />
                <circle className="otp-phone-bubble-dot" cx="80" cy="51" r="3" />
                {Array.from({length: count}, (_, i) => (
                    <rect key={i} className="otp-phone-minibox" x={rowX + i * (boxW + boxGap)} y="86" width={boxW} height="9" rx="2" />
                ))}
                <rect className="otp-phone-home" x="58" y="164" width="16" height="3" rx="1.5" />
            </svg>
        </div>
    );
}

function Login() {
    const {t, lang} = useLanguage();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const [identifier, setIdentifier] = useState(DEMO_MODE ? "demo@demo.com" : "");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    // v3.0.14: social login config (public) + phone-login code step.
    const [socialConfig, setSocialConfig] = useState(null);
    const [telegramWidgetError, setTelegramWidgetError] = useState(false);
    const [phoneCode, setPhoneCode] = useState("");
    const [phoneDestination, setPhoneDestination] = useState("");
    const [phoneDemoCode, setPhoneDemoCode] = useState("");
    const [phoneBusy, setPhoneBusy] = useState(false);
    const [phoneResent, setPhoneResent] = useState(false);
    // Phone-login OTP round: live expiry countdown, OTP status
    // (idle/success/error drives the digit-box colours) and the
    // guards for the auto-verify-on-complete behaviour.
    const [phoneExpiresAt, setPhoneExpiresAt] = useState(null);
    const [phoneSecondsLeft, setPhoneSecondsLeft] = useState(null);
    // OTP round: the code's total validity (from the send response)
    // so the ring timer can show the remaining fraction.
    const [phoneTotalSeconds, setPhoneTotalSeconds] = useState(null);
    const [phoneExpired, setPhoneExpired] = useState(false);
    const [phoneOtpStatus, setPhoneOtpStatus] = useState("idle");
    const [phoneFocusTick, setPhoneFocusTick] = useState(0);
    // OTP round: the code length + resend policy come from the
    // request-code response (login-SMS settings); the defaults
    // preserve today's behaviour (6 digits, 3 resends).
    const [phoneCodeLength, setPhoneCodeLength] = useState(6);
    const [phoneResendsRemaining, setPhoneResendsRemaining] = useState(null);
    // Resend cooldown + resend block, each ticking once a second
    // while the phone step is shown (see the countdown effect).
    const [phoneCooldownUntil, setPhoneCooldownUntil] = useState(null);
    const [phoneCooldownLeft, setPhoneCooldownLeft] = useState(0);
    const [phoneBlockedUntil, setPhoneBlockedUntil] = useState(null);
    const [phoneBlockedLeft, setPhoneBlockedLeft] = useState(0);
    const otpInputRef = useRef(null);
    const phoneVerifyRef = useRef(false);
    // No-branding-flash (Next.js migration, 2026-12-13): branding
    // state seeds from the localStorage cache written on the last
    // fetch/save, so a repeat visit renders the CONFIGURED name/logo
    // on the first paint instead of the factory defaults. On a
    // first-ever visit (no cache) the brand blocks stay neutral
    // (brandingReady false) until the fetch below settles — the
    // default is never rendered as if it were the configuration.
    const [siteName, setSiteName] = useState(() => readBrandingCache()?.siteName || "License Manager Pro");
    const [siteNameFa, setSiteNameFa] = useState(() => readBrandingCache()?.siteNameFa || "");
    const [siteNameEn, setSiteNameEn] = useState(() => readBrandingCache()?.siteNameEn || "");
    // Per-language display name (v3.0.20): fa only in Persian, en in
    // every other language (resolveSiteName).
    const displayName = resolveSiteName({siteName, siteNameFa, siteNameEn}, lang);
    const [logoUrl, setLogoUrl] = useState(() => readBrandingCache()?.logoUrl || "./logo.svg");
    const [logoUrlLight, setLogoUrlLight] = useState(() => readBrandingCache()?.logoUrlLight || "");
    const [logoUrlDark, setLogoUrlDark] = useState(() => readBrandingCache()?.logoUrlDark || "");
    const [siteMetaDescription, setSiteMetaDescription] = useState(() => readBrandingCache()?.siteMetaDescription || "");
    const [brandingReady, setBrandingReady] = useState(() => readBrandingCache() !== null);
    // The logo shown follows the active theme (v3.0.17, dual logos).
    const resolvedLogo = resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark);
    // Brand element that stays NEUTRAL (same box, invisible) until
    // the branding is known — no default logo/name is ever shown.
    const brandImg = (className, alt) => brandingReady
        ? <img src={resolvedLogo} alt={alt} className={className} />
        : <span className={`${className} login-logo--pending`} aria-hidden="true" />;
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
    // v3.0.17: the form lives in a popup (Modal) over the login page,
    // not inline — the inline form grew the page and needed scrolling.
    const [showForgot, setShowForgot] = useState(false);
    const [forgotEmail, setForgotEmail] = useState("");
    const [forgotSent, setForgotSent] = useState(false);
    const [forgotDemoToken, setForgotDemoToken] = useState("");
    const [forgotBusy, setForgotBusy] = useState(false);
    const [forgotError, setForgotError] = useState("");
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
    const router = useRouter();
    // Login audit 2026-12-14: an OAuth login that needs the 2FA
    // step-up lands here with the temp token stashed by
    // SocialCallback (sessionStorage, consumed once).
    useEffect(() => {
        try {
            const raw = sessionStorage.getItem("lmp-pending-2fa");
            if (!raw) return;
            sessionStorage.removeItem("lmp-pending-2fa");
            const pending = JSON.parse(raw);
            if (pending && pending.temp_token) {
                setTempToken(pending.temp_token);
                setTwofaChannel(pending.twofa_channel || "totp");
                setStep("2fa");
            }
        } catch (e) {}
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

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

    // Branding: the public endpoint (v3.0.17) — GET /settings needs
    // auth, so before login it fails quietly and only the defaults
    // render; the public branding endpoint answers without auth in
    // real mode too (in demo mode the mock answers either way).
    // v3.0.18: the fetch is shared, because the page refetches when
    // it regains focus or becomes visible again — a change made in
    // another tab (Settings open elsewhere) cannot reach this page
    // via the window event, which does not cross tabs. A Settings
    // save in THIS window broadcasts lmp:branding-changed, and the
    // login page now listens to it (Layout already did) and updates
    // its name/logo — and therefore the tab title/favicon via the
    // applyBranding effect below — immediately, no reload.
    const lastBrandingFetch = useRef(0);
    const fetchBranding = useCallback(() => {
        lastBrandingFetch.current = Date.now();
        let cancelled = false;
        get("/auth/branding")
            .then((data) => {
                if (cancelled || !data) return;
                if (data.site_name !== undefined) setSiteName(data.site_name || "");
                if (data.site_name_fa !== undefined) setSiteNameFa(data.site_name_fa || "");
                if (data.site_name_en !== undefined) setSiteNameEn(data.site_name_en || "");
                if (data.logo_url !== undefined) setLogoUrl(data.logo_url || "");
                if (data.logo_url_light !== undefined) setLogoUrlLight(data.logo_url_light || "");
                if (data.logo_url_dark !== undefined) setLogoUrlDark(data.logo_url_dark || "");
                if (data.site_meta_description !== undefined) setSiteMetaDescription(data.site_meta_description || "");
                // No-branding-flash: refresh the pre-paint cache so
                // the NEXT load already knows this branding.
                writeBrandingCache(brandingPayloadToCache(data), {replace: true});
                setBrandingReady(true);
            })
            .catch(() => { setBrandingReady(true); });
        return () => { cancelled = true; };
    }, []);
    useEffect(() => fetchBranding(), [fetchBranding]);

    // Audit E#5 (2026-12-13): the demo password used to be a literal
    // in this file and inside the demoNotice translation — both
    // shipped in the production bundle although demo mode never runs
    // there. The password now lives only in utils/demoData.js (excluded from non-demo builds by
    // next.config.js) and is loaded lazily here, in demo mode only,
    // to prefill the password field and fill the demo notice. The
    // prefill only fills an untouched field, so a fast typist never
    // loses what they typed.
    const [demoPassword, setDemoPassword] = useState("");
    useEffect(() => {
        // Audit E#5: the direct env literal (not the imported DEMO_MODE
        // binding — see utils/api.js) so the bundler folds this branch
        // dead in production builds and the demoData import below is
        // eliminated from the bundle.
        if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") return undefined;
        let cancelled = false;
        import("../utils/demoData")
            .then((m) => {
                if (cancelled || !m.DEMO_PASSWORD) return;
                setDemoPassword(m.DEMO_PASSWORD);
                setPassword((prev) => prev || m.DEMO_PASSWORD);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);
    useEffect(() => {
        const onBrandingChanged = (event) => {
            const detail = (event && event.detail) || {};
            if (detail.siteName !== undefined) setSiteName(detail.siteName || "");
            if (detail.siteNameFa !== undefined) setSiteNameFa(detail.siteNameFa || "");
            if (detail.siteNameEn !== undefined) setSiteNameEn(detail.siteNameEn || "");
            if (detail.logoUrl !== undefined) setLogoUrl(detail.logoUrl || "");
            if (detail.logoUrlLight !== undefined) setLogoUrlLight(detail.logoUrlLight || "");
            if (detail.logoUrlDark !== undefined) setLogoUrlDark(detail.logoUrlDark || "");
            if (detail.siteMetaDescription !== undefined) setSiteMetaDescription(detail.siteMetaDescription || "");
            writeBrandingCache({
                siteName: detail.siteName, siteNameFa: detail.siteNameFa,
                siteNameEn: detail.siteNameEn, logoUrl: detail.logoUrl,
                logoUrlLight: detail.logoUrlLight, logoUrlDark: detail.logoUrlDark,
                siteMetaDescription: detail.siteMetaDescription,
            });
            setBrandingReady(true);
        };
        window.addEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
        return () => window.removeEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
    }, []);
    // Refetch when the tab comes back to the foreground. Throttled
    // to one refetch per 3s so rapid focus/blur cycles do not spam
    // the API (the mount fetch already ran, so an immediate focus
    // after load is a no-op by design).
    useEffect(() => {
        const refetch = () => {
            if (Date.now() - lastBrandingFetch.current < 3000) return;
            fetchBranding();
        };
        const onVisibility = () => { if (document.visibilityState === "visible") refetch(); };
        window.addEventListener("focus", refetch);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("focus", refetch);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [fetchBranding]);

    // v3.0.17: the login page has no Layout, so it keeps the tab
    // title + favicon in sync with the branding itself. The title
    // follows the per-language display name (v3.0.20), so switching
    // the UI language re-titles the tab too. The meta description
    // follows the site_meta_description setting (runtime update —
    // the static shell only carries the factory default).
    useEffect(() => {
        applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
    }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);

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
    // v3.0.17: dispatch the auth-change event like login() does — the
    // per-admin theme (and dashboard layout) reload from the backend
    // on this event, and every real-mode login path (password, phone,
    // Telegram, 2FA) completes through finishLogin. Without it the
    // theme never loaded after a real login and fell back to default.
    const finishLogin = async (token) => {
        // Login audit 2026-12-14: never store an empty token (the
        // 2FA step-up response carries access_token: "" — storing it
        // bounced the user back to login with no error), and keep
        // `permissions` in the cached user or custom-role users lose
        // every permission-gated page after a real login.
        if (!token) {
            setError(t("login.invalid"));
            return;
        }
        localStorage.setItem("token", token);
        try {
            const u = await get("/users/me");
            localStorage.setItem("lmp-user", JSON.stringify({id: u.id != null ? u.id : null, email: u.email || identifier, role: u.role || "viewer", display_name: u.display_name || null, avatar_url: u.avatar_url || null, permissions: u.permissions || null}));
        } catch (e) {
            localStorage.setItem("lmp-user", JSON.stringify({email: identifier, role: "viewer"}));
        }
        notifyAuthChange();
        router.push(consumeReturnPath());
    };

    // Shared first-factor response handling (login audit 2026-12-14):
    // password, phone and Telegram logins ALL can answer with the
    // 2FA step-up; only the password path used to honour it, so
    // 2FA-enabled users looped back to login on the other paths.
    const handleAuthResponse = async (data) => {
        if (data && data.requires_2fa) {
            enterTwofaStep(data.temp_token, data.twofa_channel, data.demo_code || "");
            return true;
        }
        await finishLogin(data && data.access_token);
        return false;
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
            await handleAuthResponse(data);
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

    // Phone login (v3.0.14): request an SMS code, then verify it.
    // The backend's error detail is shown as-is (SMS not configured,
    // no account for this number, …) instead of a generic message.
    // OTP round: every successful send (initial + resend) starts a
    // countdown from data.expires_in (fallback 300s); on resend the
    // code is cleared, the timer resets and the first box is focused.
    const formatCountdown = (totalSeconds) => {
        const seconds = Math.max(0, totalSeconds || 0);
        const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
        if (lang === "fa") return text.replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
        return text;
    };

    // Plain numbers in Persian digits for fa (code length, …).
    const formatDigits = (n) => {
        const text = String(n);
        if (lang === "fa") return text.replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
        return text;
    };

    const sendPhoneCode = async () => {
        setError("");
        setPhoneBusy(true);
        try {
            const data = await post("/auth/phone/request-code", {phone: identifier.trim()});
            const expiresIn = (data && Number(data.expires_in)) || 300;
            setPhoneDestination(data.destination || "");
            setPhoneDemoCode(data.demo_code || "");
            setPhoneCode("");
            setPhoneOtpStatus("idle");
            setPhoneExpired(false);
            setPhoneExpiresAt(Date.now() + expiresIn * 1000);
            setPhoneSecondsLeft(expiresIn);
            setPhoneTotalSeconds(expiresIn);
            // The code length + resend policy come from the response
            // (login-SMS settings); defaults preserve today's
            // behaviour. Every successful send starts the cooldown.
            setPhoneCodeLength((data && Number(data.code_length)) || 6);
            setPhoneResendsRemaining(data && data.resends_remaining != null ? Number(data.resends_remaining) : null);
            const cooldown = (data && Number(data.resend_cooldown_seconds)) || 0;
            setPhoneCooldownUntil(cooldown > 0 ? Date.now() + cooldown * 1000 : null);
            setPhoneCooldownLeft(cooldown);
            // A successful send clears any earlier block state.
            setPhoneBlockedUntil(null);
            setPhoneBlockedLeft(0);
            phoneVerifyRef.current = false;
            setPhoneResent(step === "phone");
            setStep("phone");
            // Initial send: the phone step mounts fresh and OtpInput
            // auto-focuses its first box. Resend: focus it explicitly.
            if (step === "phone") setPhoneFocusTick((n) => n + 1);
        } catch (err) {
            // 429 with a dict detail: cooldown vs blocked are told
            // apart by err.detail.error; both carry the same
            // retry_after_seconds countdown field.
            const detail = (err && err.detail) || {};
            if (err && err.status === 429 && detail.retry_after_seconds != null) {
                const retryAfter = Number(detail.retry_after_seconds) || 0;
                if (detail.error === "blocked") {
                    setPhoneBlockedUntil(Date.now() + retryAfter * 1000);
                    setPhoneBlockedLeft(retryAfter);
                    // The pending code was invalidated server-side,
                    // so the boxes must not accept (or verify) it.
                    setPhoneCode("");
                    setPhoneOtpStatus("idle");
                } else {
                    setPhoneCooldownUntil(Date.now() + retryAfter * 1000);
                    setPhoneCooldownLeft(retryAfter);
                    setError((err && err.message) || t("login.invalid"));
                }
            } else {
                setError((err && err.message) || t("login.invalid"));
            }
        } finally {
            setPhoneBusy(false);
        }
    };

    // Live countdown: ticks once a second while the phone step is
    // shown; at 0:00 the code is expired (boxes + verify disabled).
    // Expiry also resets the resend state server-side (fresh cycle,
    // cooldown cleared), so the UI cooldown is cleared here too —
    // otherwise a short TTL could leave the resend button disabled
    // while the server already allows an immediate send.
    useEffect(() => {
        if (step !== "phone" || !phoneExpiresAt || phoneExpired) return undefined;
        const tick = () => {
            const remaining = Math.max(0, Math.ceil((phoneExpiresAt - Date.now()) / 1000));
            setPhoneSecondsLeft(remaining);
            if (remaining <= 0) {
                setPhoneExpired(true);
                setPhoneCooldownUntil(null);
                setPhoneCooldownLeft(0);
            }
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [step, phoneExpiresAt, phoneExpired]);

    // Resend cooldown + block countdowns: tick once a second while
    // the phone step is shown. When the block reaches zero the state
    // clears and a fresh code can be requested — never auto-requested,
    // the user presses resend. When the cooldown reaches zero the
    // resend button simply re-enables.
    useEffect(() => {
        if (step !== "phone") return undefined;
        if (!phoneCooldownUntil && !phoneBlockedUntil) return undefined;
        const tick = () => {
            if (phoneCooldownUntil) {
                const left = Math.max(0, Math.ceil((phoneCooldownUntil - Date.now()) / 1000));
                setPhoneCooldownLeft(left);
                if (left <= 0) setPhoneCooldownUntil(null);
            }
            if (phoneBlockedUntil) {
                const left = Math.max(0, Math.ceil((phoneBlockedUntil - Date.now()) / 1000));
                setPhoneBlockedLeft(left);
                if (left <= 0) {
                    setPhoneBlockedUntil(null);
                    setPhoneBlockedLeft(0);
                }
            }
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [step, phoneCooldownUntil, phoneBlockedUntil]);

    // Verify one code exactly once: phoneVerifyRef is set synchronously
    // before the first await, so neither the auto-verify effect nor a
    // form submit can start a second request while one is in flight.
    const verifyPhoneCode = async (codeToVerify) => {
        if (phoneVerifyRef.current) return;
        phoneVerifyRef.current = true;
        setPhoneBusy(true);
        setError("");
        try {
            const data = await post("/auth/phone/verify", {phone: identifier.trim(), code: codeToVerify.trim()});
            // Success: show the green boxes briefly, then finish —
            // or enter the 2FA step when the account has it enabled
            // (audit F1 step-up; login audit 2026-12-14).
            setPhoneOtpStatus("success");
            await new Promise((resolve) => setTimeout(resolve, 350));
            await handleAuthResponse(data);
        } catch (err) {
            // Failure: red boxes, backend error as-is, clear the code,
            // focus the first box and allow an immediate retry.
            setPhoneOtpStatus("error");
            setError((err && err.message) || t("twofa.invalidCode"));
            setPhoneCode("");
            setPhoneFocusTick((n) => n + 1);
        } finally {
            phoneVerifyRef.current = false;
            setPhoneBusy(false);
        }
    };

    // Auto-verify: once all boxes are filled, verify once. Guarded
    // by phoneBusy + phoneVerifyRef (no double-fire), by
    // phoneExpired (never verify an expired code) and by the block
    // (the pending code was invalidated server-side).
    useEffect(() => {
        if (step !== "phone" || phoneExpired || phoneBlockedLeft > 0 || phoneBusy || phoneVerifyRef.current) return;
        if (phoneCode.length === phoneCodeLength) verifyPhoneCode(phoneCode);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phoneCode, step, phoneExpired, phoneBlockedLeft, phoneBusy, phoneCodeLength]);

    const handlePhoneCodeChange = (next) => {
        setPhoneCode(next);
        // A fresh attempt clears the red error state.
        if (phoneOtpStatus === "error") setPhoneOtpStatus("idle");
    };

    const handleVerifyPhoneCode = async (e) => {
        e.preventDefault();
        if (phoneExpired || phoneBlockedLeft > 0 || phoneBusy || phoneCode.length !== phoneCodeLength) return;
        await verifyPhoneCode(phoneCode);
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
            const detail = (err && (err.detail || err.message)) || "";
            if (err && err.status === 401 && /2FA session/i.test(String(detail))) {
                backToCredentials();
                setError(t("twofa.sessionExpired"));
            } else {
                setError(t("twofa.invalidCode"));
            }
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
                router.push(consumeReturnPath());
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
                body: JSON.stringify({email: identifier.trim(), password, ...(captcha || {})}),
            });
            if (!response.ok) {
                let detail = "";
                try { detail = (await response.json()).detail || ""; } catch (e) {}
                throw new Error(detail || "Invalid credentials");
            }
            const data = await response.json();
            // No access token yet on requires_2fa: the temp token is
            // exchanged for a JWT at /auth/verify-2fa. No way to skip.
            await handleAuthResponse(data);
        } catch (err) {
            setError(loginErrorMessage(err));
            refreshChallengeAfterFailure();
        }
    };

    // Forgot password (v3.0.16, popup in v3.0.17): the backend always
    // answers 200 so the response never reveals whether the email
    // exists; in demo mode the mock returns the reset token for the
    // test flow. The error lives in the popup itself — the login form
    // behind it cannot show it while the popup is open.
    const handleForgotPassword = async (e) => {
        if (e) e.preventDefault();
        setForgotError("");
        setForgotBusy(true);
        try {
            const data = await post("/auth/forgot-password", {email: forgotEmail.trim()});
            setForgotSent(true);
            setForgotDemoToken((data && data.demo_token) || "");
        } catch (err) {
            setForgotError(err.message || t("common.error"));
        } finally {
            setForgotBusy(false);
        }
    };

    // Closing the popup resets the form, so every open starts fresh.
    const closeForgotModal = () => {
        setShowForgot(false);
        setForgotEmail("");
        setForgotSent(false);
        setForgotDemoToken("");
        setForgotError("");
    };

    const handleVerify2fa = async (e) => {
        e.preventDefault();
        setError("");
        try {
            const data = await post("/auth/verify-2fa", {temp_token: tempToken, code: code.trim()});
            await finishLogin(data.access_token);
        } catch (err) {
            // Login audit 2026-12-14: an expired temp token (5 min)
            // is not an "invalid code" — retrying can never succeed.
            // Say so and return to the credentials step.
            const detail = (err && (err.detail || err.message)) || "";
            if (err && err.status === 401 && /2FA session/i.test(String(detail))) {
                backToCredentials();
                setError(t("twofa.sessionExpired"));
            } else if (err && err.status === 429) {
                setError(t("twofa.tooManyAttempts"));
            } else {
                setError(t("twofa.invalidCode"));
            }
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
        setPhoneExpiresAt(null);
        setPhoneSecondsLeft(null);
        setPhoneTotalSeconds(null);
        setPhoneExpired(false);
        setPhoneOtpStatus("idle");
        setPhoneCodeLength(6);
        setPhoneResendsRemaining(null);
        setPhoneCooldownUntil(null);
        setPhoneCooldownLeft(0);
        setPhoneBlockedUntil(null);
        setPhoneBlockedLeft(0);
        // Login audit 2026-12-14: the custom captcha challenge is
        // single-use and was consumed by the first step — fetch a
        // fresh one, and let the reCAPTCHA widget re-render.
        refreshChallengeAfterFailure();
        setCaptchaAnswer("");
    };

    const twofaHintKey = twofaChannel === "email" ? "twofa.emailHint" : twofaChannel === "sms" ? "twofa.smsHint" : "twofa.loginHint";

    // OTP round: circular validity timer — the ring depletes as the
    // code runs out (a functional progress indicator, not decoration;
    // it updates once a second from state, with no CSS animation).
    const OTP_RING_R = 34;
    const OTP_RING_C = 2 * Math.PI * OTP_RING_R;
    const otpRingTotal = phoneTotalSeconds || 300;
    const otpRingLeft = phoneSecondsLeft ?? otpRingTotal;
    const otpRingFraction = Math.max(0, Math.min(1, otpRingLeft / otpRingTotal));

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
                        {brandImg("login-logo", displayName)}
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
                    {brandImg("login-hero-logo", "")}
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
                    {brandImg("login-logo", displayName)}
                    <h1>{t("login.twoFactorTitle")}</h1>
                    <p className="login-subtitle">{t(twofaHintKey)}</p>
                    {demoCode && <p className="login-subtitle">{t("twofa.demoCode")}: {demoCode}</p>}
                    {error && <div className="error-message">{error}</div>}
                    <div className="form-group">
                        <input
                            type="text"
                            autoComplete="one-time-code"
                            maxLength={16}
                            value={code}
                            onChange={(e) => setCode(normalizeIdentifierDigits(e.target.value.replace(/[^0-9A-Za-z۰-۹٠-٩-]/g, "")).toUpperCase().slice(0, 16))}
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
                    {brandImg("login-logo", displayName)}
                    <h1>{t("login.phoneCodeTitle")}</h1>
                    <p className="login-subtitle">{phoneDestination ? t("login.phoneCodeSentTo").replace("{digits}", formatDigits(phoneCodeLength)).replace("{destination}", phoneDestination) : t("login.phoneCodeHint").replace("{digits}", formatDigits(phoneCodeLength))}</p>
                    {phoneDemoCode && <p className="login-subtitle">{t("twofa.demoCode")}: {phoneDemoCode}</p>}
                    <PhoneOtpVisual boxCount={phoneCodeLength} />
                    {phoneBlockedLeft > 0 ? (
                        <p className="login-subtitle login-otp-expired">{t("login.blockedMessage").replace("{time}", formatCountdown(phoneBlockedLeft))}</p>
                    ) : phoneExpired ? (
                        <p className="login-subtitle login-otp-expired">{t("login.codeExpired")}</p>
                    ) : (
                        <div className="login-otp-ring-wrap">
                            <div className="login-otp-ring">
                                <svg viewBox="0 0 80 80" aria-hidden="true">
                                    <circle className="login-otp-ring__track" cx="40" cy="40" r={OTP_RING_R} />
                                    <circle className={otpRingFraction <= 0.25 ? "login-otp-ring__value login-otp-ring__value--low" : "login-otp-ring__value"} cx="40" cy="40" r={OTP_RING_R} strokeDasharray={OTP_RING_C} strokeDashoffset={OTP_RING_C * (1 - otpRingFraction)} />
                                </svg>
                                <span className="login-otp-ring__time">{formatCountdown(phoneSecondsLeft ?? 300)}</span>
                            </div>
                            <span className="login-otp-ring__label">{t("login.timeRemaining")}</span>
                        </div>
                    )}
                    {error && <div className="error-message">{error}</div>}
                    <div className="form-group">
                        <OtpInput ref={otpInputRef} value={phoneCode} onChange={handlePhoneCodeChange} disabled={phoneBusy || phoneExpired || phoneBlockedLeft > 0} status={phoneOtpStatus} autoFocus focusTick={phoneFocusTick} length={phoneCodeLength} />
                    </div>
                    <button type="submit" disabled={phoneBusy || phoneExpired || phoneBlockedLeft > 0 || phoneCode.length !== phoneCodeLength}><ShieldCheck size={18} />{t("login.verifyAndLogin")}</button>
                    <button type="button" className={phoneExpired ? "login-resend-emphasis" : undefined} style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={sendPhoneCode} disabled={phoneBusy || phoneCooldownLeft > 0 || phoneBlockedLeft > 0}>{phoneCooldownLeft > 0 ? t("login.resendIn").replace("{time}", formatCountdown(phoneCooldownLeft)) : t("login.resendCode")}</button>
                    {phoneResendsRemaining === 0 && phoneBlockedLeft <= 0 && <p className="login-subtitle">{t("login.resendLastWarning")}</p>}
                    {phoneResent && <p className="login-subtitle">{t("twofa.codeSent")}</p>}
                    <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={backToCredentials}>{t("common.back")}</button>
                </form>
            ) : (
                <>
                <form className="login-form login-anim" onSubmit={handleLogin}>
                    {brandImg("login-logo", displayName)}
                    {brandingReady ? <h1>{displayName}</h1> : <h1 className="login-name--pending" aria-hidden="true">{"\u00a0"}</h1>}
                    <p className="login-subtitle">{t("login.subtitle")}</p>
                    {DEMO_MODE && demoPassword && (
                        <div className="demo-notice" style={{marginBottom: 12}}>
                            {t("login.demoNotice").replace("{demoPassword}", demoPassword)}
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
                        <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={() => setShowForgot(true)}>{t("login.forgotPassword")}</button>
                    )}
                    {maintenance && maintenance.enabled && (
                        <button type="button" style={{background: "none", backgroundColor: "transparent", boxShadow: "none", color: "var(--muted)", marginTop: 10, width: "100%"}} onClick={() => setShowMaintenanceLogin(false)}>{t("maintenance.back")}</button>
                    )}
                </form>
                {/* Social login (v3.0.17): its own panel beside the login
                    form on wide screens — the three stacked buttons used
                    to live inside the form and pushed the page past the
                    viewport. Same condition and buttons, only the
                    placement changed; auth logic is untouched. On phones
                    the panel stacks below the form (see Login.css).
                    v3.0.18: the panel itself was restyled (gradient top
                    bar, wider card, gradient heading, taller buttons
                    with hover lift) — same JSX, prettier CSS. */}
                {socialConfig && (socialConfig.telegram_bot_username || socialConfig.google_client_id || socialConfig.github_client_id) && (
                    <div className="social-panel glass-card login-anim">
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
                {/* Forgot password (v3.0.17): a popup over the login
                    page, portaled to document.body by the shared Modal
                    — the login page never grows for it, and it closes
                    with ×, Escape or a backdrop tap. The emailed-link
                    reset page stays a separate page. */}
                <Modal open={showForgot} title={t("login.forgotPassword")} onClose={closeForgotModal}>
                    <form className="forgot-modal-body" onSubmit={handleForgotPassword}>
                        <div className="form-group">
                            <label>{t("login.email")}:</label>
                            <input type="email" autoComplete="email" value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} placeholder={t("login.identifierPlaceholder")} autoFocus required />
                        </div>
                        {forgotError && <div className="error-message">{forgotError}</div>}
                        <button type="submit" disabled={forgotBusy || !forgotEmail.trim()}>{t("login.sendResetLink")}</button>
                        {forgotSent && <p className="login-subtitle">{t("login.resetLinkSent")}</p>}
                        {forgotDemoToken && (
                            <p className="login-subtitle">
                                {/* Audit E#6 (2026-12-13): the demo reset
                                    link used to be a hash fragment
                                    (`#/reset-password?token=...`), a
                                    leftover from the HashRouter demo —
                                    dead under App Router. It is now a
                                    real route (next/link also applies
                                    the demo basePath). */}
                                {t("login.demoResetToken")}: <Link href={`/admin/reset-password?token=${encodeURIComponent(forgotDemoToken)}`}>{forgotDemoToken}</Link>
                            </p>
                        )}
                    </form>
                </Modal>
                </>
            )}
            </div>
            )}
        </div>
    );
}

export default Login;
