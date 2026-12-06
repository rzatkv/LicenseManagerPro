import React, {useState, useEffect, useCallback, useRef} from "react";
import {useNavigate} from "react-router-dom";
import {get, post, put, listMySessions, terminateSession, terminateOtherSessions} from "../utils/api";
import {DEMO_MODE} from "../config";
import {updateCurrentUser, logout} from "../utils/auth";
import {formatDateTimeInSystem} from "../utils/format";
import {parseUserAgent} from "../utils/sessionDevice";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {startTelegramAuth, demoTelegramAuth, startOAuthRedirect} from "../utils/socialAuth";
import {TelegramIcon, GoogleIcon, GitHubIcon} from "../components/SocialBrandIcons";
import "../styles/SocialButtons.css";
import CopyButton from "../components/CopyButton";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import CityPicker, {TEHRAN_LOCATION} from "../components/CityPicker";
import {reverseGeocode, matchDetectedLocation, formatLocationLocalized} from "../utils/locations";
import "../styles/Profile.css";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_MAX_DIMENSION = 512;
const AVATAR_SMALL_BLOB_BYTES = 100 * 1024;

// Downscale an avatar image to at most 512px on its longest side and
// re-encode it as JPEG (quality 0.85). A phone photo is 100KB-2MB, and
// avatars travel as data URLs in every profile response — the resize
// keeps them at a few dozen KB. Images that are already small are
// returned untouched, so they lose no quality to a re-encode.
function downscaleAvatar(blob) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            if (
                img.naturalWidth <= AVATAR_MAX_DIMENSION &&
                img.naturalHeight <= AVATAR_MAX_DIMENSION &&
                blob.size <= AVATAR_SMALL_BLOB_BYTES
            ) {
                resolve(blob);
                return;
            }
            const scale = Math.min(
                1,
                AVATAR_MAX_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight)
            );
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob(
                (out) => (out ? resolve(out) : reject(new Error("toBlob failed"))),
                "image/jpeg",
                0.85
            );
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("image decode failed"));
        };
        img.src = url;
    });
}

function initialsFor(name) {
    return (name || "?")
        .split(/[@\s._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0].toUpperCase())
        .join("");
}

/** Current user's profile: display name + avatar, and TOTP 2FA setup. */
function Profile() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const navigate = useNavigate();
    const [me, setMe] = useState(null);
    const [loading, setLoading] = useState(true);
    const [displayName, setDisplayName] = useState("");
    const [phone, setPhone] = useState("");
    const [avatarUrl, setAvatarUrl] = useState(null);
    // True while a picked photo is being downscaled / read: the Save
    // button stays disabled until the preview is ready, so a fast click
    // cannot save the previous (stale) avatar value.
    const [avatarProcessing, setAvatarProcessing] = useState(false);
    const [saving, setSaving] = useState(false);
    const fileInputRef = useRef(null);

    // 2FA state. Backup codes live in component state only, never in storage.
    const [twofa, setTwofa] = useState(null);
    const [setup, setSetup] = useState(null);
    const [verifyCode, setVerifyCode] = useState("");
    const [backupCodes, setBackupCodes] = useState([]);
    const [busy2fa, setBusy2fa] = useState(false);
    const [showDisable, setShowDisable] = useState(false);
    const [disablePassword, setDisablePassword] = useState("");
    const [disableCode, setDisableCode] = useState("");
    // v3.0.16: regenerate backup codes (confirm with a current TOTP
    // code — never a backup code — then the fresh set shows in the
    // same backup-codes box as the enable flow).
    const [showRegenerate, setShowRegenerate] = useState(false);
    const [regenCode, setRegenCode] = useState("");

    // Change password (v3.0.16): current + new + confirm, posts
    // /auth/change-password.
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [busyPw, setBusyPw] = useState(false);

    // Change password (v3.0.19 follow-up 10): the form no longer lives
    // inline — the grid cell holds a gradient trigger card, and the
    // form opens in a portaled modal. The trigger ref returns focus
    // to the card when the modal closes.
    const [pwOpen, setPwOpen] = useState(false);
    const pwTriggerRef = useRef(null);
    const closePwModal = () => {
        setPwOpen(false);
        if (pwTriggerRef.current) pwTriggerRef.current.focus();
    };
    // Focus stays inside the modal while it is open: Tab from the last
    // focusable wraps to the first (the ×), Shift+Tab from the first
    // wraps to the last. The × is part of the trap (it lives in the
    // same .modal-card).
    const trapTabInModal = (e) => {
        if (e.key !== "Tab") return;
        const card = e.currentTarget.closest(".modal-card");
        if (!card) return;
        const focusables = [...card.querySelectorAll("button:not([disabled]), input:not([disabled]), select, textarea, a[href], [tabindex]:not([tabindex='-1'])")].filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    };

    // Connected accounts (v3.0.14): per-provider linked status + the
    // Telegram bot username (for the Login Widget) come from the API.
    const [socialLinks, setSocialLinks] = useState(null);
    const [socialConfig, setSocialConfig] = useState(null);
    const [socialBusy, setSocialBusy] = useState("");

    // Weather location (v3.0.25, seasonal background): the admin's own
    // city, stored as the "weather_location" preference (null = use the
    // Settings default). weatherDefault is the panel default from
    // GET /settings/weather-config — read-only here, only shown so the
    // hint can say which city is effectively in use.
    const [weatherLocation, setWeatherLocation] = useState(null);
    const [weatherDefault, setWeatherDefault] = useState(null);
    const [weatherLoaded, setWeatherLoaded] = useState(false);
    const [savingWeather, setSavingWeather] = useState(false);
    const [detectingWeather, setDetectingWeather] = useState(false);

    // Active sessions (v3.0.39, Telegram-style Devices): the user's
    // own signed-in devices. `confirmEnd` is null, "others", or
    // {id, isCurrent} for a single session.
    const [sessions, setSessions] = useState([]);
    const [sessionsLoading, setSessionsLoading] = useState(true);
    const [busySessionId, setBusySessionId] = useState(null);
    const [confirmEnd, setConfirmEnd] = useState(null);

    const fetchSocialLinks = useCallback(async () => {
        try {
            setSocialLinks(await get("/auth/social-links"));
        } catch (err) {
            setSocialLinks(null);
        }
    }, []);

    const fetchSocialConfig = useCallback(async () => {
        try {
            setSocialConfig(await get("/auth/social-config"));
        } catch (err) {
            setSocialConfig(null);
        }
    }, []);

    const fetchMe = useCallback(async () => {
        setLoading(true);
        try {
            const data = await get("/users/me");
            setMe(data);
            setDisplayName(data.display_name || "");
            setPhone(data.phone || "");
            setAvatarUrl(data.avatar_url || null);
            // Sync the cached user (header avatar + name) with the
            // fresh profile, so the header shows the photo even if the
            // cached copy predates it.
            updateCurrentUser({display_name: data.display_name || null, avatar_url: data.avatar_url || null});
        } catch (err) {
            toast.error(err.message || t("common.failedFetch"));
            setMe(null);
        } finally {
            setLoading(false);
        }
    }, [toast, t]);

    const fetchTwofaStatus = useCallback(async () => {
        try {
            const data = await get("/auth/2fa/status");
            setTwofa(data);
        } catch (err) {
            // Demo mock has no 2FA routes yet: stay in the disabled state
            // and let the setup button surface the error if pressed.
            setTwofa(null);
        }
    }, []);

    const fetchWeatherLocation = useCallback(async () => {
        try {
            const data = await get("/users/me/preferences");
            const loc = data && data.preferences && data.preferences.weather_location;
            setWeatherLocation(loc || null);
        } catch (err) {
            setWeatherLocation(null);
        } finally {
            setWeatherLoaded(true);
        }
        // The panel default is only a hint here — a non-admin may not
        // be able to read the weather config, so a failure just means
        // the hint falls back to Tehran.
        try {
            const cfg = await get("/settings/weather-config");
            setWeatherDefault(cfg && cfg.default_city ? cfg.default_city : null);
        } catch (err) {
            setWeatherDefault(null);
        }
    }, []);

    const fetchMySessions = useCallback(async (quiet) => {
        if (!quiet) setSessionsLoading(true);
        try {
            const data = await listMySessions();
            const list = Array.isArray(data && data.sessions) ? [...data.sessions] : [];
            // Current session first, then most recently active.
            list.sort((a, b) => ((b.is_current ? 1 : 0) - (a.is_current ? 1 : 0))
                || (new Date(b.last_active_at || 0) - new Date(a.last_active_at || 0)));
            setSessions(list);
        } catch (err) {
            toast.error(err.message || t("common.failedFetch"));
            setSessions([]);
        } finally {
            setSessionsLoading(false);
        }
    }, [toast, t]);

    // Terminating the CURRENT session signs the user out here too:
    // the token is cleared and the app goes back to the login page.
    const handleEndSession = async (id, isCurrent) => {
        setBusySessionId(id);
        try {
            await terminateSession(id);
            if (isCurrent) {
                logout();
                navigate("/");
                return;
            }
            toast.success(t("sessions.terminated"));
            await fetchMySessions(true);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusySessionId(null);
        }
    };

    const handleEndOthers = async () => {
        setBusySessionId("others");
        try {
            const data = await terminateOtherSessions();
            const count = data && typeof data.deleted === "number" ? data.deleted : null;
            toast.success(count != null
                ? t("sessions.othersTerminated").replace("{count}", String(count))
                : t("sessions.terminated"));
            await fetchMySessions(true);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusySessionId(null);
        }
    };

    useEffect(() => {
        fetchMe();
        fetchTwofaStatus();
        fetchSocialLinks();
        fetchSocialConfig();
        fetchWeatherLocation();
        fetchMySessions();
    }, [fetchMe, fetchTwofaStatus, fetchSocialLinks, fetchSocialConfig, fetchWeatherLocation, fetchMySessions]);

    // Weather location save (v3.0.25): the picker value goes to the
    // per-admin preference; clearing it (null) means "use the Settings
    // default", so the save sends null, never a city. `loc` lets the
    // GPS detect flow save the detected location in the same call
    // (state updates are async, so the detect handler passes it in).
    const handleSaveWeather = async (loc) => {
        const value = loc === undefined ? weatherLocation : loc;
        setSavingWeather(true);
        try {
            await put("/users/me/preferences", {key: "weather_location", value});
            toast.success(t("profile.saved"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSavingWeather(false);
        }
    };

    // GPS auto-detect (v3.0.25, Profile only): ON TAP ONLY, never on
    // page load. Browser geolocation (permission via the browser
    // prompt) -> Nominatim reverse-geocode (free, no key) -> match
    // against the bundled dataset -> fill the dropdowns, save via the
    // same preference PUT, and show the result. On ANY failure a
    // distinct message says what failed, nothing is saved, and the
    // dropdowns stay for manual selection. The `typeof navigator`
    // guard keeps this node-safe (check-demo imports no browser APIs).
    const handleDetectWeatherLocation = () => {
        if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
            toast.error(t("profile.weather.detectUnsupported"));
            return;
        }
        setDetectingWeather(true);
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                try {
                    const lat = pos && pos.coords ? pos.coords.latitude : NaN;
                    const lon = pos && pos.coords ? pos.coords.longitude : NaN;
                    const detected = await reverseGeocode(lat, lon);
                    const loc = detected ? matchDetectedLocation(detected, lat, lon) : null;
                    if (!loc) {
                        toast.error(t("profile.weather.detectLookupFailed"));
                        return;
                    }
                    setWeatherLocation(loc);
                    await handleSaveWeather(loc);
                    toast.success(t("profile.weather.detected").replace("{city}", formatLocationLocalized(loc, lang)));
                } catch (err) {
                    toast.error(t("profile.weather.detectLookupFailed"));
                } finally {
                    setDetectingWeather(false);
                }
            },
            (err) => {
                setDetectingWeather(false);
                if (err && err.code === 1) {
                    toast.error(t("profile.weather.detectPermissionDenied"));
                } else if (err && err.code === 3) {
                    toast.error(t("profile.weather.detectTimeout"));
                } else {
                    toast.error(t("profile.weather.detectUnavailable"));
                }
            },
            {timeout: 15000, maximumAge: 60000}
        );
    };

    const handleSave = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            const updated = await put("/users/me", {
                display_name: displayName,
                phone: phone.trim(),
                avatar_url: avatarUrl || "",
            });
            setMe(updated);
            setDisplayName(updated.display_name || "");
            setPhone(updated.phone || "");
            setAvatarUrl(updated.avatar_url || null);
            // Update the cached user so the header avatar changes
            // immediately — without this the header kept showing the
            // initials from login time.
            updateCurrentUser({display_name: updated.display_name || null, avatar_url: updated.avatar_url || null});
            toast.success(t("profile.saved"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    /** Validate magic bytes (never trust extension or MIME alone), then
     * read the file as a data URL for the avatar preview / save. */
    const handleAvatarFile = async (file) => {
        if (!file) return;
        if (file.size > MAX_AVATAR_BYTES) {
            toast.error(t("profile.avatarTooBig"));
            return;
        }
        let buffer;
        try {
            buffer = await file.arrayBuffer();
        } catch (err) {
            toast.error(t("common.error"));
            return;
        }
        const b = new Uint8Array(buffer);
        const isPng = b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
        const isJpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
        const isWebp =
            b.length >= 12 &&
            b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
            b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
        if (!isPng && !isJpeg && !isWebp) {
            toast.error(t("profile.avatarBadType"));
            return;
        }
        const reader = new FileReader();
        reader.onload = () => { setAvatarUrl(String(reader.result)); setAvatarProcessing(false); };
        reader.onerror = () => { toast.error(t("common.error")); setAvatarProcessing(false); };
        // The Blob MUST carry the MIME detected from the magic bytes:
        // a typeless Blob produces a data:application/octet-stream URL,
        // which the backend rejects ("SVG is not allowed") even for a
        // perfectly valid PNG/JPEG/WebP file.
        const mime = isPng ? "image/png" : isJpeg ? "image/jpeg" : "image/webp";
        const original = new Blob([buffer], {type: mime});
        // Downscale to at most 512px and re-encode as JPEG: a phone photo
        // is 100KB-2MB, and avatars are stored as data URLs — a
        // full-resolution photo bloats every profile response, and it
        // used to overflow the old 64KB TEXT column (500 on save).
        // Falls back to the original data URL if the resize fails.
        setAvatarProcessing(true);
        let resized;
        try {
            resized = await downscaleAvatar(original);
        } catch (err) {
            resized = original;
        }
        reader.readAsDataURL(resized);
    };

    const handleRemoveAvatar = async () => {
        // Backend clears the avatar on an empty avatar_url.
        setAvatarUrl("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        try {
            const updated = await put("/users/me", {avatar_url: ""});
            setMe(updated);
            setAvatarUrl(updated.avatar_url || null);
            updateCurrentUser({avatar_url: null});
            toast.success(t("profile.saved"));
        } catch (err) {
            setAvatarUrl(me.avatar_url || null);
            toast.error(err.message || t("common.error"));
        }
    };

    const handleSetup2fa = async () => {
        setBusy2fa(true);
        try {
            const data = await post("/auth/2fa/setup", {});
            setSetup(data);
            setBackupCodes([]);
            setVerifyCode("");
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy2fa(false);
        }
    };

    // v3.0.14: resend the setup/disable code for the email/SMS channel
    // (POST /auth/2fa/resend). The backend 400s for totp, where there
    // is no code to resend.
    const handleResend2fa = async () => {
        setBusy2fa(true);
        try {
            await post("/auth/2fa/resend", {});
            toast.success(t("twofa.codeSent"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy2fa(false);
        }
    };

    const handleVerify2fa = async () => {
        const code = verifyCode.trim();
        if (code.length < 6) {
            toast.error(t("twofa.invalidCode"));
            return;
        }
        setBusy2fa(true);
        try {
            const data = await post("/auth/2fa/verify", {code});
            setBackupCodes(Array.isArray(data.backup_codes) ? data.backup_codes : []);
            setSetup(null);
            setVerifyCode("");
            await fetchTwofaStatus();
            toast.success(t("profile.enabled"));
        } catch (err) {
            toast.error(err.message || t("twofa.invalidCode"));
        } finally {
            setBusy2fa(false);
        }
    };

    const handleRegenerate2fa = async () => {
        const code = regenCode.trim();
        if (code.length < 6) {
            toast.error(t("twofa.invalidCode"));
            return;
        }
        setBusy2fa(true);
        try {
            const data = await post("/auth/2fa/regenerate", {code});
            setBackupCodes(Array.isArray(data.backup_codes) ? data.backup_codes : []);
            setShowRegenerate(false);
            setRegenCode("");
            await fetchTwofaStatus();
            toast.success(t("profile.backupCodesRegenerated"));
        } catch (err) {
            toast.error(err.message || t("twofa.invalidCode"));
        } finally {
            setBusy2fa(false);
        }
    };

    const handleDisable2fa = async () => {
        const code = disableCode.trim();
        if (!disablePassword || code.length < 6) {
            toast.error(t("twofa.invalidCode"));
            return;
        }
        setBusy2fa(true);
        try {
            await post("/auth/2fa/disable", {password: disablePassword, code});
            setTwofa({enabled: false, backup_codes_remaining: 0});
            setShowDisable(false);
            setDisablePassword("");
            setDisableCode("");
            setBackupCodes([]);
            toast.success(t("profile.disabled"));
        } catch (err) {
            toast.error(err.message || t("twofa.invalidCode"));
        } finally {
            setBusy2fa(false);
        }
    };

    // Change password (v3.0.16): the backend requires the current
    // password and enforces the min-8 policy; the mismatch check
    // runs client-side so the user gets it before the round trip.
    const handleChangePassword = async () => {
        if (newPassword.length < 8) {
            toast.error(t("profile.passwordTooShort"));
            return;
        }
        if (newPassword !== confirmPassword) {
            toast.error(t("profile.passwordsMismatch"));
            return;
        }
        setBusyPw(true);
        try {
            await post("/auth/change-password", {current_password: currentPassword, new_password: newPassword});
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            toast.success(t("profile.passwordChanged"));
            // The form lives in a popup (v3.0.19 follow-up 10): a
            // successful change closes it; the toast confirms it.
            setPwOpen(false);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusyPw(false);
        }
    };

    // Connected accounts (v3.0.14): Google/GitHub link through the
    // same OAuth redirect as login, with intent "link". Telegram links
    // through the Login API behind a brand button (v3.0.15) — the
    // widget iframe is gone (see socialAuth.js: its data-onauth eval
    // is blocked by the CSP, so the widget never rendered).
    const handleLinkSocial = (provider) => {
        const clientId = socialConfig && socialConfig[`${provider}_client_id`];
        if (!clientId) {
            toast.error(t("common.error"));
            return;
        }
        startOAuthRedirect(provider, "link", clientId);
    };

    const handleUnlinkSocial = async (provider) => {
        setSocialBusy(provider);
        try {
            await post(`/auth/${provider}/unlink`, {});
            await fetchSocialLinks();
            toast.success(t("social.unlinkedToast"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSocialBusy("");
        }
    };

    const handleTelegramLink = async (auth) => {
        setSocialBusy("telegram");
        try {
            await post("/auth/telegram/link", auth);
            await fetchSocialLinks();
            toast.success(t("social.linkedToast"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSocialBusy("");
        }
    };

    // Telegram link button (v3.0.15): in the demo the bot does not
    // exist, so the link posts the demo payload straight to the same
    // endpoint; with a real bot the auth popup returns the signed
    // object and it goes to the same endpoint.
    const handleTelegramButton = () => {
        if (socialBusy) return;
        if (DEMO_MODE) {
            handleTelegramLink(demoTelegramAuth());
            return;
        }
        if (!socialConfig || !socialConfig.telegram_bot_id) {
            toast.error(t("social.telegramNotConfigured"));
            return;
        }
        setSocialBusy("telegram");
        startTelegramAuth(
            socialConfig.telegram_bot_id,
            (auth) => handleTelegramLink(auth),
            () => {
                setSocialBusy("");
                toast.error(t("social.telegramWidgetFailed"));
            },
        );
    };

    const name = displayName || (me && me.email) || "";
    const roleLabel = me && me.role ? t(`roles.${me.role}`) : "";
    const twofaEnabled = !!(twofa && twofa.enabled);
    // Which city the seasonal background effectively uses (v3.0.25):
    // the admin's own city wins, else the panel default, else Tehran.
    const effectiveWeatherCity = weatherLocation || weatherDefault || TEHRAN_LOCATION;
    const effectiveWeatherText = weatherLocation
        ? t("profile.weather.effectiveMine").replace("{city}", formatLocationLocalized(effectiveWeatherCity, lang))
        : weatherDefault
            ? t("profile.weather.effectiveDefault").replace("{city}", formatLocationLocalized(effectiveWeatherCity, lang))
            : t("profile.weather.effectiveTehran");

    return (
        <div className="profile-container page-enter">
            <h1 className="gradient-text">{t("profile.title")}</h1>

            {loading ? (
                <p className="profile-loading">{t("common.loading")}</p>
            ) : !me ? (
                <p className="profile-loading">{t("common.failedFetch")}</p>
            ) : (
                <div className="profile-cards">
                    <div className="profile-col">
                        <section className="glass-card profile-card" aria-label={t("profile.title")}>
                            <h2>{t("profile.account")}</h2>

                            <div className="avatar-row">
                                <button
                                    type="button"
                                    className="avatar-preview"
                                    onClick={() => fileInputRef.current && fileInputRef.current.click()}
                                    aria-label={t("profile.avatar")}
                                    title={t("profile.avatar")}
                                >
                                    {avatarUrl ? (
                                        <img src={avatarUrl} alt="" />
                                    ) : (
                                        <span className="avatar-initials" aria-hidden="true">
                                            {initialsFor(name)}
                                        </span>
                                    )}
                                </button>
                                <div className="avatar-actions">
                                    <button
                                        type="button"
                                        className="btn-ghost"
                                        onClick={() => fileInputRef.current && fileInputRef.current.click()}
                                    >
                                        {t("profile.avatar")}
                                    </button>
                                    {avatarUrl && (
                                        <button type="button" className="btn-ghost" onClick={handleRemoveAvatar}>
                                            {t("profile.avatarRemove")}
                                        </button>
                                    )}
                                </div>
                            </div>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="avatar-file-input"
                                onChange={(e) => {
                                    handleAvatarFile(e.target.files && e.target.files[0]);
                                    e.target.value = "";
                                }}
                            />
                            <p className="hint">{t("profile.avatarHint")}</p>

                            <form className="profile-form" onSubmit={handleSave}>
                                <label className="field-label" htmlFor="profile-display-name">
                                    {t("profile.displayName")}
                                </label>
                                <input
                                    id="profile-display-name"
                                    type="text"
                                    placeholder={t("profile.displayNamePlaceholder")}
                                    value={displayName}
                                    onChange={(e) => setDisplayName(e.target.value)}
                                />
                                <label className="field-label" htmlFor="profile-phone">
                                    {t("profile.phone")}
                                </label>
                                <input
                                    id="profile-phone"
                                    type="tel"
                                    autoComplete="tel"
                                    placeholder="+989000000000"
                                    value={phone}
                                    onChange={(e) => setPhone(e.target.value)}
                                />
                                <label className="field-label" htmlFor="profile-email">
                                    {t("profile.email")}
                                </label>
                                <input id="profile-email" type="email" value={me.email || ""} readOnly />
                                <label className="field-label" htmlFor="profile-role">
                                    {t("profile.role")}
                                </label>
                                <input
                                    id="profile-role"
                                    type="text"
                                    value={roleLabel === `roles.${me.role}` ? me.role : roleLabel}
                                    readOnly
                                />
                                <div className="readonly-row">
                                    <span className="field-label">{t("profile.lastLogin")}</span>
                                    <span>
                                        {me.last_login_at
                                            ? formatDateTimeInSystem(me.last_login_at, calendarSystem, lang)
                                            : t("common.never")}
                                    </span>
                                </div>
                                <div className="form-row">
                                    <button type="submit" disabled={saving || avatarProcessing}>
                                        {t("common.save")}
                                    </button>
                                </div>
                            </form>
                        </section>
                        {/* v3.0.19 (follow-up 10): the change-password
                            form moved into a popup — this cell holds a
                            gradient trigger card instead of the inline
                            form. Same grid cell (column 1, row 2 on
                            desktop); the form itself is unchanged and
                            lives in the <Modal> below. */}
                        <button
                            type="button"
                            ref={pwTriggerRef}
                            className="glass-card profile-card profile-password-trigger"
                            aria-label={t("profile.changePassword")}
                            onClick={() => setPwOpen(true)}
                        >
                            <span className="profile-password-trigger-icon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
                            </span>
                            <span className="profile-password-trigger-text">
                                <span className="profile-password-trigger-title">{t("profile.changePassword")}</span>
                                <span className="profile-password-trigger-hint">{t("profile.changePasswordHint")}</span>
                            </span>
                            <span className="profile-password-trigger-arrow" aria-hidden="true">›</span>
                        </button>
                    </div>
                    <div className="profile-col">
                        <section className="glass-card profile-card" aria-label={t("profile.twoFactor")}>
                            <h2>{t("profile.twoFactor")}</h2>
                            <p className="twofa-status">
                                <span className={`twofa-badge ${twofaEnabled ? "twofa-badge-on" : "twofa-badge-off"}`}>
                                    {twofaEnabled ? t("profile.twoFactorEnabled") : t("profile.twoFactorDisabled")}
                                </span>
                                <span>{twofaEnabled ? t("profile.enabled") : t("profile.disabled")}</span>
                            </p>

                            {!twofaEnabled && !setup && backupCodes.length === 0 && (
                                <button type="button" onClick={handleSetup2fa} disabled={busy2fa}>
                                    {t("profile.twoFactorSetup")}
                                </button>
                            )}

                            {/* v3.0.1: the 2FA setup (QR + code + Confirm/Cancel)
                                opens in the animated Modal — inline it pushed
                                the whole profile card down the page on phones.
                                Verify success clears `setup`, closing the
                                popup; Cancel does the same. */}
                            <Modal open={!twofaEnabled && !!setup} title={t("profile.twoFactorSetup")} onClose={() => { setSetup(null); setVerifyCode(""); }}>
                            {!twofaEnabled && setup && setup.code_sent ? (
                                <div className="twofa-setup">
                                    <p>{setup.destination ? t("twofa.codeSentTo").replace("{destination}", setup.destination) : t("twofa.codeSent")}</p>
                                    {setup.demo_code && (
                                        <p className="hint-box">{t("profile.demo2faNote").replace("{code}", setup.demo_code || "")}</p>
                                    )}
                                    <p>{t("twofa.enterCode")}</p>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        placeholder={t("profile.codePlaceholder")}
                                        value={verifyCode}
                                        onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                    />
                                    <div className="form-row">
                                        <button type="button" onClick={handleVerify2fa} disabled={busy2fa}>
                                            {t("profile.verifyEnable")}
                                        </button>
                                        <button type="button" className="btn-ghost" onClick={handleResend2fa} disabled={busy2fa}>
                                            {t("twofa.resend")}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-ghost"
                                            onClick={() => {
                                                setSetup(null);
                                                setVerifyCode("");
                                            }}
                                        >
                                            {t("common.cancel")}
                                        </button>
                                    </div>
                                </div>
                            ) : !twofaEnabled && setup && (
                                <div className="twofa-setup">
                                    <p>{t("profile.scanQr")}</p>
                                    {setup.qr_data_url && (
                                        <img className="twofa-qr" src={setup.qr_data_url} alt="QR" />
                                    )}
                                    <p>{t("profile.manualKey")}</p>
                                    <p className="twofa-secret">
                                        <code>{setup.secret}</code>
                                        <CopyButton text={setup.secret} />
                                    </p>
                                    {setup.demo_secret && (
                                        <p className="hint-box">{t("profile.demo2faNote").replace("{code}", setup.demo_code || "")}</p>
                                    )}
                                    <p>{t("profile.enterCode")}</p>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        placeholder={t("profile.codePlaceholder")}
                                        value={verifyCode}
                                        onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                    />
                                    <div className="form-row">
                                        <button type="button" onClick={handleVerify2fa} disabled={busy2fa}>
                                            {t("profile.verifyEnable")}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn-ghost"
                                            onClick={() => {
                                                setSetup(null);
                                                setVerifyCode("");
                                            }}
                                        >
                                            {t("common.cancel")}
                                        </button>
                                    </div>
                                </div>
                            )}
                            </Modal>

                            {/* v3.0.16: the box shows whenever codes exist —
                                the old `{!twofaEnabled && ...}` condition hid
                                it exactly when it mattered: handleVerify2fa
                                sets the codes, then fetchTwofaStatus flips
                                twofaEnabled on, so the box never rendered.
                                The codes stay visible until dismissed. */}
                            {backupCodes.length > 0 && (
                                <div className="backup-codes-box">
                                    <h3>{t("profile.backupCodes")} <CopyButton text={backupCodes.join("\n")} label={t("common.copy")} /></h3>
                                    <p className="hint">{t("profile.backupCodesHint")}</p>
                                    <ul className="backup-codes-list">
                                        {backupCodes.map((code) => (
                                            <li key={code}>
                                                <code>{code}</code>
                                            </li>
                                        ))}
                                    </ul>
                                    <div className="form-row">
                                        <button type="button" className="btn-ghost" onClick={() => setBackupCodes([])}>
                                            {t("profile.backupCodesSaved")}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {twofaEnabled && (
                                <div className="twofa-enabled">
                                    <p>
                                        {t("profile.backupCodes")}: {twofa.backup_codes_remaining ?? 0}
                                    </p>
                                    {/* v3.0.16: regenerate backup codes — a
                                        current TOTP code (or the delivered
                                        code on email/sms) confirms; the fresh
                                        set shows in the backup-codes box. */}
                                    {!showRegenerate ? (
                                        <div className="form-row">
                                            <button type="button" className="btn-ghost" onClick={() => { setShowRegenerate(true); setShowDisable(false); }} disabled={busy2fa}>
                                                {t("profile.regenerateBackupCodes")}
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="twofa-regenerate">
                                            <p className="hint">{t("profile.regenerateBackupCodesHint")}</p>
                                            {(twofa.channel === "email" || twofa.channel === "sms") && (
                                                <div className="form-row">
                                                    <button type="button" className="btn-ghost" onClick={handleResend2fa} disabled={busy2fa}>
                                                        {t("twofa.sendCode")}
                                                    </button>
                                                </div>
                                            )}
                                            <label className="field-label" htmlFor="regen-code">
                                                {t("profile.twoFactor")}
                                            </label>
                                            <input
                                                id="regen-code"
                                                type="text"
                                                inputMode="numeric"
                                                autoComplete="one-time-code"
                                                placeholder={t("profile.codePlaceholder")}
                                                value={regenCode}
                                                onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                            />
                                            <div className="form-row">
                                                <button type="button" onClick={handleRegenerate2fa} disabled={busy2fa}>
                                                    {t("profile.regenerateBackupCodes")}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn-ghost"
                                                    onClick={() => {
                                                        setShowRegenerate(false);
                                                        setRegenCode("");
                                                    }}
                                                >
                                                    {t("common.cancel")}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                    {!showDisable ? (
                                        <button type="button" className="btn-danger" onClick={() => { setShowDisable(true); setShowRegenerate(false); }}>
                                            {t("profile.disable2fa")}
                                        </button>
                                    ) : (
                                        <div className="twofa-disable">
                                            <label className="field-label" htmlFor="disable-password">
                                                {t("profile.currentPassword")}
                                            </label>
                                            <input
                                                id="disable-password"
                                                type="password"
                                                autoComplete="current-password"
                                                value={disablePassword}
                                                onChange={(e) => setDisablePassword(e.target.value)}
                                            />
                                            <label className="field-label" htmlFor="disable-code">
                                                {t("profile.twoFactor")}
                                            </label>
                                            <input
                                                id="disable-code"
                                                type="text"
                                                inputMode="numeric"
                                                autoComplete="one-time-code"
                                                placeholder={t("profile.codePlaceholder")}
                                                value={disableCode}
                                                onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                            />
                                            {(twofa.channel === "email" || twofa.channel === "sms") && (
                                                <>
                                                    <p className="hint">{t("twofa.disableViaCode")}</p>
                                                    <div className="form-row">
                                                        <button type="button" className="btn-ghost" onClick={handleResend2fa} disabled={busy2fa}>
                                                            {t("twofa.sendCode")}
                                                        </button>
                                                    </div>
                                                </>
                                            )}
                                            <div className="form-row">
                                                <button type="button" className="btn-danger" onClick={handleDisable2fa} disabled={busy2fa}>
                                                    {t("profile.disable2fa")}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn-ghost"
                                                    onClick={() => {
                                                        setShowDisable(false);
                                                        setDisablePassword("");
                                                        setDisableCode("");
                                                    }}
                                                >
                                                    {t("common.cancel")}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </section>
                        <section className="glass-card profile-card" aria-label={t("profile.connectedAccounts")}>
                            <h2>{t("profile.connectedAccounts")}</h2>
                            <p className="hint">{t("profile.connectedAccountsHint")}</p>
                            {!socialLinks ? (
                                <p className="profile-loading">{t("common.loading")}</p>
                            ) : (
                                ["google", "github", "telegram"].map((provider) => {
                                    const linked = !!socialLinks[`${provider}_linked`];
                                    return (
                                        <div key={provider} className="social-row">
                                            <span className="social-provider">
                                                {t(`social.${provider}`)}
                                                <span className={`twofa-badge ${linked ? "twofa-badge-on" : "twofa-badge-off"}`}>
                                                    {linked ? t("social.linked") : t("social.unlinked")}
                                                </span>
                                            </span>
                                            {linked ? (
                                                <button type="button" className="btn-ghost" onClick={() => handleUnlinkSocial(provider)} disabled={socialBusy === provider}>
                                                    {t("social.unlink")}
                                                </button>
                                            ) : provider === "telegram" ? (
                                                socialConfig && socialConfig.telegram_bot_username ? (
                                                    <button type="button" className="social-btn social-btn-telegram" onClick={handleTelegramButton} disabled={socialBusy === provider}>
                                                        <TelegramIcon /> {t("social.link")}
                                                    </button>
                                                ) : (
                                                    <span className="hint">{t("social.telegramNotConfigured")}</span>
                                                )
                                            ) : (
                                                <button type="button" className={`social-btn social-btn-${provider}`} onClick={() => handleLinkSocial(provider)} disabled={socialBusy === provider || !socialConfig || !socialConfig[`${provider}_client_id`]}>
                                                    {provider === "google" ? <GoogleIcon /> : <GitHubIcon />} {t("social.link")}
                                                </button>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </section>
                        {/* Weather location (v3.0.25): the admin's own
                            city for the seasonal background. Saving
                            null clears it back to the panel default. */}
                        <section className="glass-card profile-card" aria-label={t("profile.weather.title")}>
                            <h2>{t("profile.weather.title")}</h2>
                            <p className="hint">{t("profile.weather.desc")}</p>
                            <CityPicker value={weatherLocation} onChange={setWeatherLocation} lang={lang} inputId="profile-weather-city" />
                            <p className="hint">{effectiveWeatherText}</p>
                            <div className="form-row">
                                <button type="button" onClick={() => handleSaveWeather()} disabled={savingWeather || !weatherLoaded}>
                                    {t("common.save")}
                                </button>
                                <button type="button" className="btn-ghost" onClick={handleDetectWeatherLocation} disabled={detectingWeather || savingWeather || !weatherLoaded}>
                                    {detectingWeather ? t("profile.weather.detecting") : t("profile.weather.detect")}
                                </button>
                                {weatherLocation && (
                                    <button type="button" className="btn-ghost" onClick={() => setWeatherLocation(null)} disabled={savingWeather}>
                                        {t("profile.weather.clear")}
                                    </button>
                                )}
                            </div>
                        </section>
                        {/* Active sessions (v3.0.39): Telegram Settings ->
                            Devices style — current session first with the
                            "this device" badge; a location shows only
                            when the API returned one, else the IP alone. */}
                        <section className="glass-card profile-card" aria-label={t("sessions.title")}>
                            <h2>{t("sessions.title")}</h2>
                            <p className="hint">{t("sessions.hint")}</p>
                            {sessionsLoading ? (
                                <p className="profile-loading">{t("common.loading")}</p>
                            ) : sessions.length === 0 ? (
                                <p className="profile-loading">{t("sessions.noSessions")}</p>
                            ) : (
                                <ul className="session-list">
                                    {sessions.map((s) => {
                                        const dev = parseUserAgent(s.user_agent, lang);
                                        return (
                                            <li key={s.id} className="session-row">
                                                <div className="session-main">
                                                    <span className="session-device">
                                                        {dev.device}
                                                        {s.is_current && (
                                                            <span className="twofa-badge twofa-badge-on">{t("sessions.thisDevice")}</span>
                                                        )}
                                                    </span>
                                                    <span className="session-meta" dir="ltr">
                                                        {s.ip}{s.location ? ` · ${s.location}` : ""}
                                                    </span>
                                                    <span className="session-meta">
                                                        {t("sessions.loginAt")}: {s.created_at ? formatDateTimeInSystem(s.created_at, calendarSystem, lang) : "—"}
                                                    </span>
                                                    <span className="session-meta">
                                                        {t("sessions.lastActive")}: {s.last_active_at ? formatDateTimeInSystem(s.last_active_at, calendarSystem, lang) : "—"}
                                                    </span>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="btn-ghost"
                                                    onClick={() => setConfirmEnd({id: s.id, isCurrent: !!s.is_current})}
                                                    disabled={busySessionId === s.id}
                                                >
                                                    {t("sessions.endSession")}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                            {sessions.length > 1 && (
                                <div className="form-row">
                                    <button type="button" className="btn-danger" onClick={() => setConfirmEnd("others")} disabled={busySessionId === "others"}>
                                        {t("sessions.endOthers")}
                                    </button>
                                </div>
                            )}
                        </section>
                    </div>
                </div>
            )}
            {/* Change-password popup (v3.0.19 follow-up 10): the form
                itself is UNCHANGED — current / new / confirm, the same
                validation, API call and toasts — only its container
                moved from the inline card into this portaled modal
                (backdrop + Escape + × close it; Tab is trapped inside;
                opening focuses the current-password field). */}
            <Modal open={pwOpen} title={t("profile.changePassword")} onClose={closePwModal}>
                <div className="profile-password-form" onKeyDown={trapTabInModal}>
                    <label className="field-label" htmlFor="profile-current-password">
                        {t("profile.currentPassword")}
                    </label>
                    <input
                        id="profile-current-password"
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        autoComplete="current-password"
                        autoFocus
                    />
                    <label className="field-label" htmlFor="profile-new-password">
                        {t("profile.newPassword")}
                    </label>
                    <input
                        id="profile-new-password"
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        autoComplete="new-password"
                    />
                    <label className="field-label" htmlFor="profile-confirm-password">
                        {t("profile.confirmNewPassword")}
                    </label>
                    <input
                        id="profile-confirm-password"
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                    />
                    <div className="form-row">
                        <button type="button" onClick={handleChangePassword} disabled={busyPw || !currentPassword || !newPassword || !confirmPassword}>
                            {t("profile.changePassword")}
                        </button>
                    </div>
                </div>
            </Modal>
            {/* Active sessions (v3.0.39): one confirm covers both ends —
                a single session (current-session wording when it is this
                device) and "all other sessions". */}
            <ConfirmModal
                open={confirmEnd !== null}
                message={
                    confirmEnd === "others"
                        ? t("sessions.endOthersConfirm")
                        : confirmEnd && confirmEnd.isCurrent
                            ? t("sessions.endCurrentConfirm")
                            : t("sessions.endSessionConfirm")
                }
                confirmLabel={t("sessions.endSession")}
                onConfirm={() => {
                    const target = confirmEnd;
                    setConfirmEnd(null);
                    if (target === "others") handleEndOthers();
                    else if (target) handleEndSession(target.id, target.isCurrent);
                }}
                onCancel={() => setConfirmEnd(null)}
            />
        </div>
    );
}

export default Profile;
