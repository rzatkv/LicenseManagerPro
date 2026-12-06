import React, {useState, useEffect, useCallback, useRef} from "react";
import {useSearchParams, Link} from "react-router-dom";
import {get, put, post, postForm, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useAnimationSettings, ANIMATION_PART_KEYS} from "../animationSettings";
import {useTheme, THEME_PRESETS, DEFAULT_CUSTOM} from "../theme";
import {useToast} from "../components/Toast";
import ConfirmModal from "../components/ConfirmModal";
import ToggleSwitch from "../components/ToggleSwitch";
import {DEMO_MODE} from "../config";
import {getCurrentRole} from "../utils/auth";
import {notifyBrandingChanged, resolveLogoUrl} from "../utils/branding";
import TabDropdown from "../components/TabDropdown";
import CityPicker, {TEHRAN_LOCATION} from "../components/CityPicker";
import {formatLocationLocalized} from "../utils/locations";
import {ShieldCheck, Gauge, Shield, Wrench, KeyRound, Filter, Ban, Image, Globe, Palette, MessageSquare, Mail, FileText, Send} from "lucide-react";
import {LanguagesPanel} from "./Languages";
import "../styles/Settings.css";

// Settings tabs (v3.0): general, language picker, language management,
// theme, security (with sub-tabs), SMS, Email, Telegram. The old
// "advanced" tab (generic key/value table + add-setting form + delete
// buttons) is GONE: settings are predefined, never created or deleted,
// and version / last-updated are not shown here at all (About only).
const TABS = ["general", "language", "languages", "theme", "widgets", "weather", "animation", "security", "sms", "email", "telegram", "google", "github"];
// v3.0.16: Google and GitHub OAuth each have their own settings tab now
// (they used to live inside the Telegram tab). The OAuth tabs are
// main-admin-only, like the cards were — non-main admins never see them.
// v3.0.25: the weather tab is main-admin-only too.
const SECURITY_SUBTABS = ["license", "rate", "bruteforce", "captcha", "maintenance", "twofa", "strip"];
const SECURITY_SUBTAB_ICONS = {
  license: <ShieldCheck size={16} />,
  rate: <Gauge size={16} />,
  bruteforce: <Ban size={16} />,
  captcha: <Shield size={16} />,
  maintenance: <Wrench size={16} />,
  twofa: <KeyRound size={16} />,
  strip: <Filter size={16} />,
};
const SMS_PROVIDERS = ["ippanel"];
const SMS_PROVIDER_FIELDS = {
    ippanel: ["api_key", "sender"],
};
// Weather providers (v3.0.25, seasonal background): open-meteo is free
// and needs no key; the other two need an API key the admin gets from
// the provider themselves.
const WEATHER_PROVIDERS = [
    {id: "open-meteo", name: "Open-Meteo", needsKey: false},
    {id: "openweathermap", name: "OpenWeatherMap", needsKey: true},
    {id: "weatherapi", name: "WeatherAPI", needsKey: true},
];
const WEATHER_TEST_ERRORS = {invalid_key: "errorInvalidKey", unreachable: "errorUnreachable", no_key: "errorNoKey", unknown: "errorUnknown"};
const NOTIFY_EVENTS = ["license_created", "license_reissued", "license_expiring", "license_expired", "webhook_failed", "webhook_blocked", "user_created", "api_key_expiring"];
// v3.0.7: context variables each event provides to its SMS/Telegram
// templates (mirrors backend NOTIFY_TEXT_VARIABLES). {title} and
// {message} are always available on top of these.
const NOTIFY_TEXT_VARIABLES = {
    license_created: ["license_key", "product_name", "expiry_date", "user_email"],
    license_reissued: ["license_key", "product_name", "expiry_date", "user_email"],
    license_expiring: ["license_key", "product_name", "expiry_date", "days_left", "user_email"],
    license_expired: ["license_key", "product_name", "expiry_date", "user_email"],
    webhook_failed: [],
    webhook_blocked: [],
    user_created: ["user_email", "role"],
    api_key_expiring: [],
};
// v3.0.7: defaults reproduce the pre-v3.0.7 hardcoded output exactly.
const DEFAULT_NOTIFY_TEXT = {sms: "{title}: {message}", telegram: "{title}\n{message}"};
const TEMPLATE_NAMES = ["twofa_code", "license_created", "license_renewed", "license_expiring", "license_expired", "user_created"];
const TEMPLATE_VARIABLES = {
    twofa_code: ["code"],
    license_created: ["license_key", "product_name", "expiry_date", "client_name"],
    license_renewed: ["license_key", "product_name", "expiry_date", "client_name"],
    license_expiring: ["license_key", "product_name", "expiry_date", "days_left", "client_name"],
    license_expired: ["license_key", "product_name", "expiry_date", "client_name"],
    user_created: ["site_name", "user_email", "role", "client_name"],
};
const TEMPLATE_SAMPLES = {
    // v3.0.6 (security, M7): the sample 2FA code must not equal the
    // demo code — a reader grepping the bundle for it would otherwise
    // mistake a template preview for a credential.
    code: "482917",
    license_key: "XXXX-XXXX-XXXX-XXXX",
    product_name: "محصول نمونه",
    expiry_date: "۱۴۰۵/۰۹/۰۶",
    days_left: "۷",
    site_name: "License Manager Pro",
    user_email: "client@example.com",
    role: "مدیر",
    client_name: "علی رضایی",
    title: "License created",
    message: "License LIC-DEMO-1234-5678 for CloudPanel Pro was created.",
};
// v3.0.8: %alias% -> canonical key (mirror of backend
// template_render VARIABLE_ALIASES), and the display name for a
// canonical variable (the % alias when one exists, else the name
// itself). The contract test pins the samples against the backend.
const TEMPLATE_VAR_ALIASES = {client: "client_name", license: "license_key", product: "product_name", expiry: "expiry_date", days: "days_left", email: "user_email"};
const VAR_DISPLAY = {client_name: "client", license_key: "license", product_name: "product", expiry_date: "expiry", days_left: "days", user_email: "email"};
const varDisplay = (canonical) => VAR_DISPLAY[canonical] || canonical;

// v3.0.8: variable guide — every template variable as a chip with its
// sample value. Click a chip to insert %var% into the field.
function VariableGuide({vars, onInsert, target}) {
    const {t} = useLanguage();
    return (
        <div className="var-guide" data-var-guide={target}>
            <div className="var-guide-title">{t("settings.notifyVarGuideTitle")}</div>
            <div className="var-guide-chips">
                {vars.map((name) => {
                    const key = TEMPLATE_VAR_ALIASES[name] || name;
                    const sample = TEMPLATE_SAMPLES[key];
                    return (
                        <button
                            key={name}
                            type="button"
                            className="var-chip"
                            data-var-chip={name}
                            data-var-target={target}
                            title={sample !== undefined ? `${name}: ${sample}` : name}
                            onClick={() => onInsert(`%${name}%`)}
                        >
                            <span className="var-chip-name">%{name}%</span>
                            {sample !== undefined && <span className="var-chip-sample">{sample}</span>}
                        </button>
                    );
                })}
            </div>
            <p className="hint">{t("settings.notifyVarGuideHint")}</p>
        </div>
    );
}

// Raster magic bytes (v2.3 security): the logo must be a real PNG/JPEG/
// WebP file, never an SVG (it can carry scripts) and never just an
// extension claim. Same check as the Profile avatar upload.
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
// A logo is shown at ~40px in the header, so 192px is plenty. Anything
// already that small (and small in bytes) is kept as-is; larger files are
// downscaled before upload, so the stored data URL stays ~10-30KB — the
// old code sent the full file (up to 2MB) as a data URL and the backend
// rejected it at 500 chars. Unlike the avatar downscale, the MIME is
// preserved (a PNG logo keeps its transparency — no white background).
const LOGO_MAX_DIMENSION = 192;
const LOGO_SMALL_BLOB_BYTES = 100 * 1024;
// Decode a data:image/...;base64,... URL to a Blob WITHOUT fetch():
// the app's CSP (connect-src) blocks fetch(data:...) — "Fetch API
// cannot load data:..." — so the base64 is decoded directly with
// atob. Returns null when the value is not a valid image data URL.
// (Used to migrate a stored data URL to a file on save.)
function dataUrlToBlob(value) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(value || "").trim());
    if (!match) return null;
    try {
        const bin = atob(match[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], {type: match[1]});
    } catch (e) {
        return null;
    }
}

function downscaleLogo(blob, mime) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        // v3.0.20 (item 5, root cause): this MUST be window.Image.
        // This module imports {Image} from lucide-react (the icon
        // used in the branding card heading), which shadows the DOM
        // global — plain `new Image()` constructed the lucide icon
        // and threw, so the catch in handleLogoUpload silently fell
        // back to the ORIGINAL file as a data URL for every upload.
        const img = new window.Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            if (
                img.naturalWidth <= LOGO_MAX_DIMENSION &&
                img.naturalHeight <= LOGO_MAX_DIMENSION &&
                blob.size <= LOGO_SMALL_BLOB_BYTES
            ) {
                resolve(blob);
                return;
            }
            const scale = Math.min(
                1,
                LOGO_MAX_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight)
            );
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob(
                (out) => (out ? resolve(out) : reject(new Error("toBlob failed"))),
                mime,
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
function logoFileIsRaster(file, bytes) {
    if (file.type === "image/png") return bytes[0] === 0x89 && bytes[1] === 0x50;
    if (file.type === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8;
    if (file.type === "image/webp") {
        return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45;
    }
    // v3.0.23: SVG is accepted too (the three logo inputs list
    // image/svg+xml). SVG is text, not raster — the magic-bytes check
    // is replaced by a leading-markup check: an XML prolog or an
    // <svg> root within the first bytes. The downscale step below
    // loads it through window.Image like any other logo; if the SVG
    // has no decodable raster size the downscale rejects and the
    // original file is uploaded as-is (same fallback as raster).
    if (file.type === "image/svg+xml") {
        try {
            const head = new TextDecoder().decode(bytes.slice(0, 512)).trim();
            return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
        } catch (e) {
            return false;
        }
    }
    return false;
}

// Frontend mirror of the backend hostname check (settings.py):
// labels of alphanumerics/hyphens, no scheme/port/path/underscore;
// empty means "use the request host".
function isValidHostname(v) {
    if (!v) return true;
    if (v.length > 253) return false;
    return /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/.test(v);
}

// Display calendar (v3.0.35, universal date-picker round, AutoDS
// parity): the per-admin `calendar_system` preference — Shamsi /
// Gregorian / Hijri — that every date display in the panel follows
// (and the date-field picker uses as its initial system). This is NOT
// the site-wide `date_calendar` dropdown below, which stays untouched:
// the per-admin choice takes precedence over it. The switch applies
// immediately (PUT /api/users/me/preferences + the localStorage
// fallback `lmp.calendar.system`, via the calendar-system provider),
// like the theme switch — no save button.
function DisplayCalendarSection() {
    const {t} = useLanguage();
    const {calendarSystem, setCalendarSystem} = useCalendarSystem();
    return (
        <div className="glass-card settings-section" data-testid="display-calendar-section">
            <h3>{t("displayCalendar")}</h3>
            <p className="hint">{t("displayCalendarHint")}</p>
            <div className="segmented" role="group" aria-label={t("displayCalendar")}>
                {["jalali", "gregorian", "hijri"].map((s) => (
                    <button
                        key={s}
                        type="button"
                        className={calendarSystem === s ? "segmented-btn active" : "segmented-btn"}
                        aria-pressed={calendarSystem === s}
                        data-testid={`display-calendar-${s}`}
                        onClick={() => setCalendarSystem(s)}
                    >
                        {t(`calendar.system.${s}`)}
                    </button>
                ))}
            </div>
        </div>
    );
}

// Animation parts (v3.0.36, animation-settings round): the per-admin
// `animation_parts` preference — one toggle per backdrop/login
// animation part, all on by default. Each toggle applies immediately
// (PUT /api/users/me/preferences + the localStorage fallback
// `lmp.animation.parts`, via the animation-settings provider), like
// the display-calendar switch — no save button.
// v3.0.39 (animation scope): the admin picks whether the parts are
// "global" (one shared set for everyone — the admin's toggles edit
// the global set) or "per_admin" (each admin's own set). In global
// mode a non-admin sees the toggles disabled with a note.
function AnimationSettingsSection() {
    const {t} = useLanguage();
    const {animationParts, setAnimationParts, animationScope, setAnimationScope} = useAnimationSettings();
    const isMainAdmin = getCurrentRole() === "admin";
    const togglesDisabled = animationScope === "global" && !isMainAdmin;
    return (
        <div className="glass-card settings-section" data-testid="animation-settings-section">
            <h3>{t("settings.animation.title")}</h3>
            <p className="hint">{t("settings.animation.hint")}</p>
            {isMainAdmin && (
                <div>
                    <label className="settings-field">
                        {t("settings.animation.scopeLabel")}
                    </label>
                    <div>
                        <label className="settings-radio-row">
                            <input
                                type="radio"
                                name="animation-scope"
                                data-testid="animation-scope-global"
                                checked={animationScope === "global"}
                                onChange={() => setAnimationScope("global")}
                            />
                            <span>{t("settings.animation.scopeGlobal")}</span>
                        </label>
                        <label className="settings-radio-row">
                            <input
                                type="radio"
                                name="animation-scope"
                                data-testid="animation-scope-per-admin"
                                checked={animationScope === "per_admin"}
                                onChange={() => setAnimationScope("per_admin")}
                            />
                            <span>{t("settings.animation.scopePerAdmin")}</span>
                        </label>
                    </div>
                </div>
            )}
            {togglesDisabled && (
                <p className="hint" data-testid="animation-global-note">{t("settings.animation.globalNote")}</p>
            )}
            <div className="security-toggles">
                {ANIMATION_PART_KEYS.map((key) => (
                    <ToggleSwitch
                        key={key}
                        checked={animationParts[key] !== false}
                        onChange={(v) => setAnimationParts({...animationParts, [key]: v})}
                        label={t(`settings.animation.${key}`)}
                        hint={t(`settings.animation.${key}Hint`)}
                        disabled={togglesDisabled}
                    />
                ))}
            </div>
        </div>
    );
}

function Settings() {
    const {t, lang, setLang, available} = useLanguage();
    const {mode, resolved, setMode, preset, setPreset, custom, setCustom} = useTheme();
    const {toast} = useToast();
    const [searchParams] = useSearchParams();
    // v3.0.4: the 2FA MODEL (which delivery channel is used) is a global
    // policy set ONLY by the main admin (role admin). Non-main admins
    // see the channel disabled with a note, and the save skips it —
    // the backend also rejects their PUT with 403.
    const isMainAdmin = getCurrentRole() === "admin";
    // v3.0.16: the Google/GitHub OAuth tabs are main-admin-only.
    // v3.0.25: the weather tab is main-admin-only too.
    const visibleTabs = isMainAdmin ? TABS : TABS.filter((id) => id !== "google" && id !== "github" && id !== "weather");
    const [tab, setTab] = useState(() => {
        const q = searchParams.get("tab");
        return TABS.includes(q) ? q : "general";
    });
    // Deep links (?tab=security, ?tab=email, ...) must switch the tab
    // even when the Settings page is already mounted (v3.0.4 fix: the
    // useState initializer above only reads the param once, so a
    // hash-only navigation to a different ?tab= silently did nothing).
    // Clicking a tab calls setTab without changing the URL, so this
    // effect never fights the user's own tab clicks.
    useEffect(() => {
        const q = searchParams.get("tab");
        if (TABS.includes(q)) setTab(q);
    }, [searchParams]);
    const [securityTab, setSecurityTab] = useState("license");
    const [, setSettings] = useState({});
    const [loaded, setLoaded] = useState(false);

    // --- General form (local state; ONE save button persists all) -------
    const [general, setGeneral] = useState({
        site_name_fa: "", site_name_en: "", logo_url: "", logo_url_light: "", logo_url_dark: "", panel_domain: "",
        date_calendar: "jalali", system_encoding: "utf-8", product_notes_enabled: "on",
    });
    // --- Widget settings (v3.0.19): the news widget renders exactly
    // news_visible items; the other list widgets show list_rows rows
    // and scroll internally. Site-wide admin settings, defaults 2 / 5
    // (the Dashboard reads them on mount).
    const [widgets, setWidgets] = useState({news_visible: "2", list_rows: "5"});
    // --- Security form ---------------------------------------------------
    const [security, setSecurity] = useState(null);
    const [securityError, setSecurityError] = useState("");
    const [rateLimit, setRateLimit] = useState("1000");
    const [captcha, setCaptcha] = useState({type: "off", model: "math", site_key: "", secret_key: "", v3_threshold: 0.5, secret_configured: false});
    const [maintenance, setMaintenance] = useState({mode: "off", message: ""});
    const [twofaChannel, setTwofaChannel] = useState("totp");
    // v3.0.14: IPPanel pattern code + variable name for 2FA SMS codes
    // (sms channel only; blank variable means "code").
    const [twofaSmsPattern, setTwofaSmsPattern] = useState("");
    const [twofaSmsPatternVar, setTwofaSmsPatternVar] = useState("");
    // v3.0.16: brute-force protection — admin-set threshold + ban
    // duration (main-admin-only, like the 2FA model) + the live list
    // of banned IPs with a manual unban.
    const [bruteforceMaxAttempts, setBruteforceMaxAttempts] = useState("5");
    const [bruteforceBanMinutes, setBruteforceBanMinutes] = useState("15");
    const [bannedIps, setBannedIps] = useState([]);
    const [strip4byte, setStrip4byte] = useState("on");
    // --- SMS / Email / Telegram forms ------------------------------------
    const [sms, setSms] = useState({active_provider: "", providers: {}});
    const [email, setEmail] = useState({smtp_host: "", smtp_port: 587, encryption: "tls", username: "", password: "", from_address: "", from_name: "", signature: "", templates: {}});
    const [telegram, setTelegram] = useState({bot_token: "", chat_ids: "", token_configured: false, bot_username: ""});
    // --- Weather (v3.0.25): seasonal-background config, main-admin-only.
    // Keys are write-only: they are never loaded back, only sent when
    // non-empty (empty = keep the saved key); keysConfigured only says
    // whether one is stored. weatherTest holds the last test result.
    const [weather, setWeather] = useState({provider: "open-meteo", default_city: null, keysConfigured: {openweathermap: false, weatherapi: false}});
    const [weatherLoaded, setWeatherLoaded] = useState(false);
    const [weatherKeys, setWeatherKeys] = useState({openweathermap: "", weatherapi: ""});
    const [weatherTest, setWeatherTest] = useState(null);
    // v3.0.14: Google/GitHub OAuth (admin-only). Secrets are write-only:
    // they are never loaded back, only sent when non-empty. v3.0.16: the
    // *_configured flags (from GET /settings) decide whether the secret
    // fields show the "••••••••" placeholder — unconditional dots looked
    // exactly like an autofilled password when nothing was stored.
    const [oauth, setOauth] = useState({google_client_id: "", google_client_secret: "", google_client_secret_configured: false, github_client_id: "", github_client_secret: "", github_client_secret_configured: false});
    const [channels, setChannels] = useState({});
    // v3.0.7: editable SMS/Telegram texts, per event × channel. Global
    // settings (same as the channel matrix), not per-admin.
    const [texts, setTexts] = useState({});
    // v3.0.8: click-to-insert — element refs for the SMS/Telegram
    // textareas (keyed `${channel}:${event}`) and the email fields
    // (keyed `${name}:${field}`), plus which email field was focused
    // last per template.
    const textAreaRefs = useRef({});
    const emailFieldRefs = useRef({});
    const emailFocusRefs = useRef({});
    // v3.0.7 (added scope): per-event IPPanel pattern codes. Global
    // setting, IPPanel only; empty means the event sends as free text.
    const [patterns, setPatterns] = useState({});
    // SMS test-send event (v3.0.7): the test exercises exactly what
    // this event would send — the pattern path when a code is set.
    const [smsTestEvent, setSmsTestEvent] = useState("license_created");
    const [telegramTest, setTelegramTest] = useState(null);
    // SMS test-send (v3.0): a REAL send via POST /api/sms/test to the
    // number typed here, using the single active provider.
    const [smsTest, setSmsTest] = useState(null);
    const [smsTestNumber, setSmsTestNumber] = useState("");
    const [saving, setSaving] = useState(false);
    // True while a picked logo is being downscaled / read: the General
    // save button stays disabled until the new logo URL is set, so a
    // fast click cannot save the previous (stale) logo value.
    const [logoProcessing, setLogoProcessing] = useState(false);
    // v3.0.20 (item 5): logos are FILES now. A picked logo is kept
    // as a Blob here until the General save uploads it — the form
    // state only ever holds the short stored path (or a legacy data
    // URL being migrated), never a fresh data URL. logoPreviews holds
    // object URLs so the picked logo shows in the preview/thumb
    // before saving. Demo mode keeps data URLs (static hosting
    // cannot serve uploaded files).
    const pendingLogosRef = useRef({});
    const [logoPreviews, setLogoPreviews] = useState({});
    const [confirmReset, setConfirmReset] = useState(false);

    const applySettingsMap = useCallback((data) => {
        setSettings(data);
        // v3.0.20: the per-language names fall back to the custom
        // legacy site_name (pre-v3.0.20 installs), else the
        // per-language defaults — mirroring GET /auth/branding — so
        // the fields are never empty on first load after the upgrade.
        const legacyName = (data.site_name && data.site_name !== "License Manager Pro") ? data.site_name : "";
        setGeneral({
            site_name_fa: data.site_name_fa || legacyName || "لایسنس منیجر پرو",
            site_name_en: data.site_name_en || legacyName || "LicenseManagerPro",
            logo_url: data.logo_url ?? "",
            logo_url_light: data.logo_url_light ?? "",
            logo_url_dark: data.logo_url_dark ?? "",
            panel_domain: data.panel_domain ?? "",
            date_calendar: data.date_calendar ?? "jalali",
            system_encoding: data.system_encoding ?? "utf-8",
            product_notes_enabled: data.product_notes_enabled ?? "on",
        });
        setRateLimit(String(data.daily_request_limit ?? "1000"));
        setMaintenance({mode: data.maintenance_mode ?? "off", message: data.maintenance_message ?? ""});
        setTwofaChannel(data.twofa_channel ?? "totp");
        setTwofaSmsPattern(data.twofa_sms_pattern ?? "");
        setTwofaSmsPatternVar(data.twofa_sms_pattern_var ?? "");
        setBruteforceMaxAttempts(String(data.bruteforce_max_attempts ?? "5"));
        setBruteforceBanMinutes(String(data.bruteforce_ban_minutes ?? "15"));
        setWidgets({news_visible: String(data.widget_news_visible ?? "2"), list_rows: String(data.widget_list_rows ?? "5")});
        setStrip4byte(data.strip_4byte ?? "on");
        setOauth({
            google_client_id: data.google_client_id ?? "",
            google_client_secret: "",
            google_client_secret_configured: !!data.google_client_secret_configured,
            github_client_id: data.github_client_id ?? "",
            github_client_secret: "",
            github_client_secret_configured: !!data.github_client_secret_configured,
        });
    }, []);

    useEffect(() => {
        (async () => {
            try {
                const data = await get("/settings");
                applySettingsMap(data);
            } catch (err) { /* settings load failure: forms stay empty */ }
            try {
                const sec = await get("/settings/license-security");
                setSecurity(sec);
            } catch (err) { setSecurityError(err.message || "Failed to load"); }
            try {
                const cap = await get("/settings/captcha-config");
                setCaptcha((prev) => ({...prev, ...cap, secret_key: ""}));
            } catch (err) { /* captcha stays off by default */ }
            try {
                const s = await get("/settings/sms-config");
                setSms({active_provider: s.active_provider || "", providers: s.providers || {}});
            } catch (err) { /* sms stays unconfigured */ }
            try {
                const e = await get("/settings/email-config");
                setEmail((prev) => ({...prev, ...e, password: ""}));
            } catch (err) { /* email stays unconfigured */ }
            try {
                const tg = await get("/settings/telegram-config");
                setTelegram({bot_token: "", chat_ids: (tg.chat_ids || []).join(", "), token_configured: !!tg.token_configured, bot_username: tg.bot_username || ""});
            } catch (err) { /* telegram stays unconfigured */ }
            try {
                const ch = await get("/settings/notification-channels");
                setChannels(ch || {});
            } catch (err) { /* channels stay at defaults */ }
            try {
                const tx = await get("/settings/notification-texts");
                setTexts(tx || {});
            } catch (err) { /* texts stay at defaults */ }
            try {
                const pt = await get("/settings/notification-patterns");
                setPatterns(pt || {});
            } catch (err) { /* patterns stay empty */ }
            setLoaded(true);
        })();
    }, [applySettingsMap]);

    // v3.0.16: banned IPs — fetched when the brute-force subtab opens,
    // and refreshed after an unban.
    const fetchBannedIps = useCallback(async () => {
        try {
            const data = await get("/system/banned-ips");
            setBannedIps(data.banned || []);
        } catch (err) {
            setBannedIps([]);
        }
    }, []);

    // v3.0.25: weather config — fetched when the weather tab opens (a
    // separate typed endpoint, not part of the generic settings map).
    const fetchWeatherConfig = useCallback(async () => {
        try {
            const cfg = await get("/settings/weather-config");
            setWeather({
                provider: cfg.provider || "open-meteo",
                default_city: cfg.default_city || null,
                keysConfigured: cfg.keysConfigured || {openweathermap: false, weatherapi: false},
            });
            setWeatherKeys({openweathermap: "", weatherapi: ""});
        } catch (err) {
            // The form stays at its defaults; the save surfaces the error.
        } finally {
            setWeatherLoaded(true);
        }
    }, []);

    useEffect(() => {
        if (tab === "security" && securityTab === "bruteforce") fetchBannedIps();
    }, [tab, securityTab, fetchBannedIps]);

    useEffect(() => {
        if (tab === "weather" && isMainAdmin) fetchWeatherConfig();
    }, [tab, isMainAdmin, fetchWeatherConfig]);

    const handleUnbanIp = async (ip) => {
        try {
            await del(`/system/banned-ips/${encodeURIComponent(ip)}`);
            await fetchBannedIps();
            toast.success(t("settings.unbanned"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const saveSetting = async (key, value) => {
        await put(`/settings/${key}`, {key, value});
    };

    // v3.0.20 (item 5): logos are FILES now (POST /settings/logo/{field}),
    // stored on the server — only the short file path is saved in the
    // database. Uploading a pending logo (or migrating a stored data
    // URL) returns that path. A failure throws, so the caller can
    // abort the save with a clear message instead of the raw backend
    // "at most 200000 characters" error.
    const uploadLogoFile = async (field, blob) => {
        const form = new FormData();
        form.append("file", blob, "logo");
        const res = await postForm(`/settings/logo/${field}`, form);
        if (!res || !res.url) throw new Error("logo upload returned no url");
        return res.url;
    };

    // --- General: one save button, whole form, toast ---------------------
    const handleSaveGeneral = async () => {
        if (!isValidHostname(general.panel_domain.trim())) {
            toast.error(t("settings.panelDomainInvalid"));
            return;
        }
        // Per-language display names (v3.0.20): both are required,
        // 1-100 characters each, like the old single site_name.
        if (!general.site_name_fa.trim() || general.site_name_fa.trim().length > 100 || !general.site_name_en.trim() || general.site_name_en.trim().length > 100) {
            toast.error(t("settings.siteNameInvalid"));
            return;
        }
        // v3.0.20 (item 5): migrate logos to files BEFORE the settings
        // PUTs — a data URL is never PUT again, so the 200000-char cap
        // can never fire from the UI. A picked logo uploads from its
        // pending Blob; a stored data URL (legacy, or pasted into the
        // text field) is decoded and uploaded the same way. A logo
        // whose upload fails (e.g. a corrupt stored data URL that is
        // not a real image) does NOT block the whole save: that field
        // is skipped — the stored value stays as-is — the rest saves,
        // and the admin gets a clear message instead of the raw
        // backend error.
        const nextGeneral = {...general};
        const failedLogoFields = new Set();
        if (!DEMO_MODE) {
            for (const field of ["logo_url", "logo_url_light", "logo_url_dark"]) {
                try {
                    const pending = pendingLogosRef.current[field];
                    if (pending) {
                        nextGeneral[field] = await uploadLogoFile(field, pending);
                    } else if (typeof nextGeneral[field] === "string" && nextGeneral[field].startsWith("data:image/")) {
                        // Decoded with atob (dataUrlToBlob), NOT
                        // fetch(): the app's CSP blocks fetch(data:...).
                        const blob = dataUrlToBlob(nextGeneral[field]);
                        if (!blob) throw new Error("bad data URL");
                        nextGeneral[field] = await uploadLogoFile(field, blob);
                    }
                } catch (err) {
                    failedLogoFields.add(field);
                    delete pendingLogosRef.current[field];
                    setLogoPreviews((prev) => {
                        if (!prev[field]) return prev;
                        try { URL.revokeObjectURL(prev[field]); } catch (e) {}
                        const next = {...prev};
                        delete next[field];
                        return next;
                    });
                }
                // A pasted URL that is still absurdly long is rejected
                // here with a clear message, never the raw backend one.
                // (Skipped for a field whose upload just failed — its
                // stored value stays as-is and is not PUT at all, so
                // the cap cannot fire for it; without this the guard
                // would abort the whole save on a corrupt stored logo.)
                if (!failedLogoFields.has(field) && nextGeneral[field] && nextGeneral[field].length > 200000) {
                    toast.error(t("settings.logoUrlTooLong"));
                    return;
                }
            }
        }
        setSaving(true);
        try {
            // A logo field whose upload failed is skipped here — its
            // stored value stays untouched (nextGeneral is reset to
            // the stored value so the form + broadcast stay truthful).
            for (const field of failedLogoFields) nextGeneral[field] = general[field];
            for (const [key, value] of Object.entries(nextGeneral)) {
                if (failedLogoFields.has(key)) continue;
                await saveSetting(key, key === "panel_domain" ? value.trim() : value);
            }
            // The date calendar takes effect immediately (format.js reads
            // this key on every call — no reload needed).
            try { localStorage.setItem("lmp-calendar", nextGeneral.date_calendar); } catch (e) {}
            setGeneral(nextGeneral);
            setSettings((prev) => ({...prev, ...nextGeneral}));
            // The pending Blobs are stored now — drop them and their
            // preview object URLs (the form shows the stored paths).
            pendingLogosRef.current = {};
            setLogoPreviews((prev) => {
                Object.values(prev).forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
                return {};
            });
            // v3.0.17: the sidebar brand + tab title + favicon follow
            // the new name/logos immediately — Layout listens for this
            // event, no reload. v3.0.20: the per-language names travel
            // in the event; the legacy site_name is NOT sent (the
            // branding fetch still provides it as the fallback).
            notifyBrandingChanged({siteNameFa: nextGeneral.site_name_fa.trim(), siteNameEn: nextGeneral.site_name_en.trim(), logoUrl: nextGeneral.logo_url, logoUrlLight: nextGeneral.logo_url_light, logoUrlDark: nextGeneral.logo_url_dark});
            // The rest saved; a failed logo is reported clearly (its
            // field was skipped, not half-saved) instead of a blanket
            // success that would imply the logo saved too.
            if (failedLogoFields.size > 0) toast.error(t("settings.logoUploadFailed"));
            else toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    // --- Widget settings (v3.0.19): one save button, both counts ------
    const handleSaveWidgets = async () => {
        const news = Number(widgets.news_visible);
        if (!Number.isInteger(news) || news < 1 || news > 10) {
            toast.error(t("settings.widgetNewsInvalid"));
            return;
        }
        const rows = Number(widgets.list_rows);
        if (!Number.isInteger(rows) || rows < 1 || rows > 20) {
            toast.error(t("settings.widgetRowsInvalid"));
            return;
        }
        setSaving(true);
        try {
            await saveSetting("widget_news_visible", String(news));
            await saveSetting("widget_list_rows", String(rows));
            setSettings((prev) => ({...prev, widget_news_visible: String(news), widget_list_rows: String(rows)}));
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    // --- Security: one save button for ALL sub-tabs ----------------------
    const handleSaveSecurity = async () => {
        const limit = Number(rateLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000000) {
            toast.error(t("settings.rateLimitInvalid"));
            return;
        }
        if (captcha.type === "recaptcha-v3" && (Number.isNaN(Number(captcha.v3_threshold)) || Number(captcha.v3_threshold) < 0 || Number(captcha.v3_threshold) > 1)) {
            toast.error(t("settings.captchaThresholdInvalid"));
            return;
        }
        if (maintenance.message.length > 500) {
            toast.error(t("settings.maintenanceMessageTooLong"));
            return;
        }
        const attempts = Number(bruteforceMaxAttempts);
        if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100) {
            toast.error(t("settings.bruteforceAttemptsInvalid"));
            return;
        }
        const banMinutes = Number(bruteforceBanMinutes);
        if (!Number.isInteger(banMinutes) || banMinutes < 1 || banMinutes > 1440) {
            toast.error(t("settings.bruteforceBanMinutesInvalid"));
            return;
        }
        setSaving(true);
        try {
            await put("/settings/license-security", security);
            await saveSetting("daily_request_limit", String(limit));
            const captchaPayload = {type: captcha.type, model: captcha.model, site_key: captcha.site_key, v3_threshold: Number(captcha.v3_threshold)};
            if (captcha.secret_key) captchaPayload.secret_key = captcha.secret_key;
            await put("/settings/captcha-config", captchaPayload);
            await saveSetting("maintenance_mode", maintenance.mode);
            await saveSetting("maintenance_message", maintenance.message);
            // The 2FA model is main-admin-only (v3.0.4): never send it
            // from a non-admin save — the backend would 403 and the
            // whole security save would toast an error.
            if (isMainAdmin) {
                await saveSetting("twofa_channel", twofaChannel);
                await saveSetting("twofa_sms_pattern", twofaSmsPattern);
                await saveSetting("twofa_sms_pattern_var", twofaSmsPatternVar);
                // v3.0.16: brute-force limits are main-admin-only too.
                await saveSetting("bruteforce_max_attempts", String(attempts));
                await saveSetting("bruteforce_ban_minutes", String(banMinutes));
            }
            await saveSetting("strip_4byte", strip4byte);
            setCaptcha((prev) => ({...prev, secret_key: "", secret_configured: prev.secret_configured || !!captcha.secret_key}));
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    // --- SMS: one save button (IPPanel config + SMS channel toggles) --
    // v3.0.14: IPPanel is the only SMS provider — no switcher, no other
    // provider fields. active_provider is always "ippanel".
    const handleSaveSms = async () => {
        setSaving(true);
        try {
            // Send ONLY the writable credential fields. The loaded state
            // also carries the read-only "configured" flag the GET
            // response adds per provider; echoing it back made the
            // backend reject the whole save ("Unknown field 'configured'
            // for provider 'ippanel'") even when every real field was
            // filled in.
            const providers = {};
            for (const name of SMS_PROVIDERS) {
                const src = sms.providers[name] || {};
                providers[name] = {};
                for (const field of SMS_PROVIDER_FIELDS[name]) {
                    if (src[field] !== undefined) providers[name][field] = src[field];
                }
            }
            await put("/settings/sms-config", {active_provider: "ippanel", providers});
            await put("/settings/notification-channels", channels);
            await put("/settings/notification-texts", texts);
            await put("/settings/notification-patterns", patterns);
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    // --- Email: one save button (SMTP + templates + signature + toggles) -
    const handleSaveEmail = async () => {
        setSaving(true);
        try {
            const payload = {
                smtp_host: email.smtp_host, smtp_port: Number(email.smtp_port) || 587,
                encryption: email.encryption, username: email.username,
                from_address: email.from_address, from_name: email.from_name,
                signature: email.signature, templates: email.templates,
            };
            if (email.password) payload.password = email.password;
            await put("/settings/email-config", payload);
            await put("/settings/notification-channels", channels);
            setEmail((prev) => ({...prev, password: ""}));
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    const handleResetTemplates = async () => {
        try {
            const saved = await put("/settings/email-config", {reset_templates: true});
            setEmail((prev) => ({...prev, templates: saved.templates || {}, signature: saved.signature || ""}));
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        }
    };

    // --- Telegram: one save button (token + chats + toggles) -------------
    // v3.0.14: also saves the Telegram bot username (login widget) and,
    // for the main admin only, the Google/GitHub OAuth keys.
    // v3.0.16: the OAuth keys moved to their own tabs — the per-provider
    // savers below are shared: the Telegram save still stores both
    // providers (unchanged behaviour), each OAuth tab saves only its own.
    const saveGoogleOauth = async () => {
        await saveSetting("google_client_id", oauth.google_client_id.trim());
        if (oauth.google_client_secret) await saveSetting("google_client_secret", oauth.google_client_secret);
        setOauth((prev) => ({...prev, google_client_secret: "", google_client_secret_configured: prev.google_client_secret_configured || !!oauth.google_client_secret}));
    };
    const saveGithubOauth = async () => {
        await saveSetting("github_client_id", oauth.github_client_id.trim());
        if (oauth.github_client_secret) await saveSetting("github_client_secret", oauth.github_client_secret);
        setOauth((prev) => ({...prev, github_client_secret: "", github_client_secret_configured: prev.github_client_secret_configured || !!oauth.github_client_secret}));
    };
    const handleSaveOauth = (provider) => async () => {
        setSaving(true);
        try {
            if (provider === "google") await saveGoogleOauth();
            else await saveGithubOauth();
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };
    const handleSaveTelegram = async () => {
        setSaving(true);
        try {
            const payload = {chat_ids: telegram.chat_ids.split(",").map((s) => s.trim()).filter(Boolean), bot_username: telegram.bot_username.trim()};
            if (telegram.bot_token) payload.bot_token = telegram.bot_token;
            await put("/settings/telegram-config", payload);
            await put("/settings/notification-channels", channels);
            await put("/settings/notification-texts", texts);
            if (isMainAdmin) {
                await saveGoogleOauth();
                await saveGithubOauth();
            }
            setTelegram((prev) => ({...prev, bot_token: "", token_configured: prev.token_configured || !!telegram.bot_token}));
            toast.success(t("settings.saved"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    const handleTelegramTest = async () => {
        setTelegramTest({sending: true, ok: null});
        try {
            const res = await post("/settings/telegram-config/test", {});
            setTelegramTest({sending: false, ok: !!res.sent});
            if (res.sent) toast.success(t("settings.testSendOk"));
            else toast.error(t("settings.testSendFail"));
        } catch (err) {
            setTelegramTest({sending: false, ok: false});
            toast.error(err.message || t("settings.testSendFail"));
        }
    };

    // --- Weather: one save button (provider + default city + keys) ---
    // v3.0.25: keys are sent only when non-empty — an empty key field
    // means "keep the saved key", never "clear it". The response is
    // the saved config; when it carries nothing usable the local form
    // state stays (the save already succeeded on the server).
    const handleSaveWeather = async () => {
        setSaving(true);
        try {
            const payload = {provider: weather.provider, default_city: weather.default_city};
            if (weatherKeys.openweathermap) payload.api_key_openweathermap = weatherKeys.openweathermap;
            if (weatherKeys.weatherapi) payload.api_key_weatherapi = weatherKeys.weatherapi;
            const saved = (await put("/settings/weather-config", payload)) || {};
            setWeather((prev) => ({
                provider: saved.provider || prev.provider,
                default_city: saved.default_city !== undefined ? saved.default_city : prev.default_city,
                keysConfigured: saved.keysConfigured || prev.keysConfigured,
            }));
            setWeatherKeys({openweathermap: "", weatherapi: ""});
            toast.success(t("settings.weather.save"));
        } catch (err) {
            toast.error(err.message || t("settings.updateFailed"));
        } finally {
            setSaving(false);
        }
    };

    // Weather test-connection (v3.0.25): the result shows inline —
    // success with the condition + temperature for the default city,
    // failure with a localised reason mapped from the error code.
    const handleWeatherTest = async () => {
        setWeatherTest({testing: true});
        try {
            const res = await post("/settings/weather-config/test", {});
            setWeatherTest(res && res.ok
                ? {ok: true, condition: res.condition, temperatureC: res.temperatureC}
                : {ok: false, error: (res && res.error) || "unknown"});
        } catch (err) {
            setWeatherTest({ok: false, error: "unknown"});
        }
    };

    // Localised condition word for the test result: an unmapped
    // condition falls back to the raw backend value (t() returns the
    // key itself when it has no translation).
    const weatherConditionLabel = (condition) => {
        const key = `settings.weather.condition.${condition}`;
        const label = t(key);
        return label === key ? condition : label;
    };

    // SMS test-send (v3.0): REALLY sends via the active provider —
    // POST /api/sms/test returns sent:false (never a fake "sent") when
    // no provider is active or the provider rejects the call. v3.0.7:
    // the chosen event is sent along, so the test exercises exactly
    // what that event would send — the IPPanel pattern path (with
    // sample params) when a pattern code is set for the event, else
    // the editable SMS text for that event.
    const handleSmsTest = async () => {
        setSmsTest({sending: true, ok: null, mode: null});
        try {
            const res = await post("/sms/test", {to: smsTestNumber.trim(), event: smsTestEvent});
            setSmsTest({sending: false, ok: !!res.sent, mode: res.mode || "webservice"});
            if (res.sent) toast.success(t("settings.testSendOk"));
            else toast.error(t("settings.testSendFail"));
        } catch (err) {
            setSmsTest({sending: false, ok: false, mode: null});
            toast.error(err.message || t("settings.testSendFail"));
        }
    };

    // v3.0.18: one upload button per logo field — each upload writes
    // ONLY to its own field (legacy / light / dark). The old handler
    // wrote the same data URL into all three at once, so diverging
    // the logos per theme needed hand-pasted URLs. Validation +
    // downscale are unchanged (raster PNG/JPEG/WebP only, max 2 MB);
    // the input value is cleared so the same file can be picked again.
    // v3.0.20 (item 5): the picked file is NO LONGER turned into a
    // data URL — it is kept as a pending Blob and uploaded as a FILE
    // by the General save (the server downscales again with Pillow,
    // so a browser-downscale failure here just uploads the original
    // file instead of silently storing a giant data URL). The preview
    // shows the picked image via an object URL until the save stores
    // it. Demo mode keeps the old data-URL path: static hosting
    // cannot serve uploaded files.
    const handleLogoUpload = (field) => async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!file) return;
        if (file.size > LOGO_MAX_BYTES) {
            toast.error(t("profile.avatarTooBig"));
            return;
        }
        let bytes;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch (err) {
            toast.error(t("common.error"));
            return;
        }
        if (!logoFileIsRaster(file, bytes)) {
            toast.error(t("profile.avatarBadType"));
            return;
        }
        // The Blob MUST carry the MIME detected from the magic bytes:
        // a typeless Blob produces a data:application/octet-stream URL.
        const original = new Blob([bytes], {type: file.type});
        setLogoProcessing(true);
        let resized;
        try {
            resized = await downscaleLogo(original, file.type);
        } catch (err) {
            // The server downscales authoritatively, so a failed
            // client downscale is not fatal — upload the original
            // file and let Pillow shrink it. (Before v3.0.20 this
            // fallback silently stored the original as a data URL,
            // which is what broke saves for detailed logos.)
            resized = original;
        }
        if (DEMO_MODE) {
            const reader = new FileReader();
            reader.onload = () => {
                const dataUrl = String(reader.result || "");
                if (dataUrl) setGeneral((prev) => ({...prev, [field]: dataUrl}));
                setLogoProcessing(false);
            };
            reader.onerror = () => {
                toast.error(t("common.error"));
                setLogoProcessing(false);
            };
            reader.readAsDataURL(resized);
            return;
        }
        pendingLogosRef.current[field] = resized;
        setLogoPreviews((prev) => {
            if (prev[field]) { try { URL.revokeObjectURL(prev[field]); } catch (e) {} }
            return {...prev, [field]: URL.createObjectURL(resized)};
        });
        setLogoProcessing(false);
    };

    // v3.0.6 (security, M7): the demo reset loads demoData lazily —
    // the module (and its demo secrets) must not be statically imported
    // into the production bundle. This button only exists in demo mode.
    const handleResetDemo = async () => {
        const {resetDemoData} = await import("../utils/demoData");
        resetDemoData();
        window.location.reload();
    };

    const setCustomColor = (key, value) => {
        setPreset("custom");
        setCustom({[key]: value});
    };

    const setSmsField = (provider, field, value) => {
        setSms((prev) => ({
            ...prev,
            providers: {...prev.providers, [provider]: {...(prev.providers[provider] || {}), [field]: value}},
        }));
    };

    const setChannel = (event, channel, value) => {
        setChannels((prev) => ({
            ...prev,
            [event]: {...(prev[event] || {email: true, sms: false, telegram: false}), [channel]: value},
        }));
    };

    // v3.0.8: preview renderer — mirror of the backend shared
    // renderer: %var%, {var} and {{var}}, aliases, %client%
    // derivation, samples. Unknown placeholders stay literal.
    const renderPreviewText = (template) => {
        const values = {...TEMPLATE_SAMPLES};
        for (const [alias, key] of Object.entries(TEMPLATE_VAR_ALIASES)) {
            if (values[key] !== undefined) values[alias] = values[key];
        }
        return String(template || "").replace(/%([A-Za-z0-9_]+)%|\{\{\s*([A-Za-z0-9_]+)\s*\}\}|\{([A-Za-z0-9_]+)\}/g, (m, p1, p2, p3) => {
            const name = p1 || p2 || p3;
            return values[name] !== undefined ? values[name] : m;
        });
    };

    const renderTemplatePreview = (tpl) => renderPreviewText(`${tpl.subject || ""}\n\n${tpl.body || ""}`);

    // --- Editable SMS/Telegram texts (v3.0.7) ---------------------------
    const setText = (event, channel, value) => {
        setTexts((prev) => ({
            ...prev,
            [event]: {...(prev[event] || {}), [channel]: value},
        }));
    };

    const getText = (event, channel) => {
        const stored = texts[event] && texts[event][channel];
        return stored === undefined || stored === null ? DEFAULT_NOTIFY_TEXT[channel] : stored;
    };

    // Insert text at the caret of a controlled field, then restore
    // focus + caret (React re-renders the value; the timeout runs
    // after it). Without a field element, append at the end.
    const insertAtCaret = (el, current, text, apply) => {
        if (!el) { apply(current + text); return; }
        const start = el.selectionStart ?? current.length;
        const end = el.selectionEnd ?? current.length;
        apply(current.slice(0, start) + text + current.slice(end));
        const caret = start + text.length;
        setTimeout(() => { el.focus(); el.setSelectionRange(caret, caret); }, 0);
    };
    const insertNotifyVar = (channel, event, text) => {
        insertAtCaret(
            textAreaRefs.current[`${channel}:${event}`],
            getText(event, channel),
            text,
            (next) => setText(event, channel, next),
        );
    };
    const insertEmailVar = (name, text) => {
        const field = emailFocusRefs.current[name] || "body";
        const tpl = (email.templates && email.templates[name]) || {subject: "", body: ""};
        insertAtCaret(
            emailFieldRefs.current[`${name}:${field}`],
            tpl[field] || "",
            text,
            (next) => setEmail((prev) => ({
                ...prev,
                templates: {...prev.templates, [name]: {...tpl, [field]: next}},
            })),
        );
    };

    // Live preview with sample values. Unknown placeholders are left
    // literal — exactly like the backend render.
    const renderTextPreview = (template) => renderPreviewText(template);

    const notifyTextEditor = (channel) => (
        <div className="glass-card settings-section">
            <h3>{t("settings.notifyTextsTitle")}</h3>
            <p className="hint">{t("settings.notifyTextsHint")}</p>
            {NOTIFY_EVENTS.map((event) => {
                const vars = ["title", "message", ...(NOTIFY_TEXT_VARIABLES[event] || [])];
                const patternCode = (patterns[event] || "").trim();
                return (
                    <div key={event} className="email-template-card">
                        <h4>
                            {t(`settings.notifyEvents.${event}`)}{" "}
                            {channel === "sms" && (
                                <span
                                    className={`badge${patternCode ? " badge-accent" : ""}`}
                                    data-notify-mode={event}
                                >
                                    {patternCode ? t("settings.notifyPatternBadge") : t("settings.notifyFreeTextBadge")}
                                </span>
                            )}
                        </h4>
                        <VariableGuide
                            vars={["title", "message", "client", ...(NOTIFY_TEXT_VARIABLES[event] || []).map(varDisplay)]}
                            onInsert={(text) => insertNotifyVar(channel, event, text)}
                            target={`${channel}:${event}`}
                        />
                        <label className="settings-field">
                            {t(`settings.notifyTexts${channel === "sms" ? "Sms" : "Telegram"}`)}
                            <textarea
                                rows={2}
                                data-notify-text={`${channel}:${event}`}
                                ref={(el) => { textAreaRefs.current[`${channel}:${event}`] = el; }}
                                value={getText(event, channel)}
                                onChange={(e) => setText(event, channel, e.target.value)}
                            />
                        </label>
                        {channel === "sms" && (
                            <>
                                <label className="settings-field">
                                    {t("settings.notifyPatternCode")}
                                    <input
                                        type="text"
                                        data-notify-pattern={event}
                                        placeholder={t("settings.notifyPatternPlaceholder")}
                                        value={patterns[event] || ""}
                                        onChange={(e) => setPatterns((prev) => ({...prev, [event]: e.target.value}))}
                                    />
                                </label>
                                <p className="hint">
                                    {t("settings.notifyPatternHint")}: {vars.map((v) => `{${v}}`).join(" ")}
                                </p>
                            </>
                        )}
                        <details className="email-template-preview">
                            <summary>{t("settings.emailTemplatePreview")}</summary>
                            <pre data-notify-preview={`${channel}:${event}`}>{renderTextPreview(getText(event, channel))}</pre>
                        </details>
                        <div className="row-actions">
                            <button
                                type="button"
                                className="btn-ghost"
                                data-notify-reset={`${channel}:${event}`}
                                onClick={() => setText(event, channel, DEFAULT_NOTIFY_TEXT[channel])}
                            >
                                {t("settings.notifyTextsReset")}
                            </button>
                        </div>
                    </div>
                );
            })}
        </div>
    );

    const channelToggles = (channel) => (
        <div className="glass-card settings-section">
            <h3>{t(`settings.notifyChannels.${channel}`)}</h3>
            <p className="hint">{t("settings.notifyChannelsHint")}</p>
            <div className="notify-toggle-list">
                {NOTIFY_EVENTS.map((event) => (
                    <div key={event} className="notify-toggle-row">
                        <span>{t(`settings.notifyEvents.${event}`)}</span>
                        <ToggleSwitch
                            checked={!!(channels[event] && channels[event][channel])}
                            onChange={(v) => setChannel(event, channel, v)}
                            ariaLabel={t(`settings.notifyEvents.${event}`)}
                        />
                    </div>
                ))}
            </div>
        </div>
    );

    // v3.0.20 (item 5): the branding preview + thumbs show a picked
    // (not yet saved) logo from its preview object URL, else the
    // stored value — so the admin sees the new logo before saving.
    const displayLogos = {
        logo_url: logoPreviews.logo_url || general.logo_url,
        logo_url_light: logoPreviews.logo_url_light || general.logo_url_light,
        logo_url_dark: logoPreviews.logo_url_dark || general.logo_url_dark,
    };

    return (
        <div className="settings-container page-enter">
            <h1 className="gradient-text">{t("settings.title")}</h1>

            <div className="settings-tabs" role="tablist">
                {visibleTabs.map((id) => (
                    <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={tab === id}
                        className={tab === id ? "settings-tab active" : "settings-tab"}
                        onClick={() => setTab(id)}
                    >
                        {t(`settings.tabs.${id}`)}
                    </button>
                ))}
            </div>

            {/* Zero-scroll (v3.0.0): the tab panels live in one scrollable
                region; the title + tabs above stay fixed. */}
            <div className="settings-tabpanel">
            {tab === "general" && (
                <>
                    <div className="branding-card glass-card">
                        <h3><Image size={18} />{t("branding.title")}</h3>
                        <div className="branding-row">
                            <img src={resolveLogoUrl(displayLogos, resolved === "dark")} alt={t("branding.logo")} className="branding-logo-preview" />
                            <div className="branding-fields">
                                {/* v3.0.20: the panel's display name
                                    is set per language — the Persian
                                    name shows only in the Persian UI,
                                    the English name in every other
                                    language. The legacy single
                                    site_name is no longer edited here
                                    (it stays the notification sender
                                    name); the two fields below save
                                    site_name_fa / site_name_en. */}
                                <label>{t("branding.siteNameFa")}
                                    <input
                                        type="text"
                                        value={general.site_name_fa}
                                        onChange={(e) => setGeneral((prev) => ({...prev, site_name_fa: e.target.value}))}
                                    />
                                </label>
                                <label>{t("branding.siteNameEn")}
                                    <input
                                        type="text"
                                        value={general.site_name_en}
                                        onChange={(e) => setGeneral((prev) => ({...prev, site_name_en: e.target.value}))}
                                        dir="ltr"
                                    />
                                </label>
                                <label>{t("branding.logoUrl")}
                                    <input
                                        type="text"
                                        value={general.logo_url}
                                        onChange={(e) => setGeneral((prev) => ({...prev, logo_url: e.target.value}))}
                                    />
                                </label>
                                {/* v3.0.18: each logo field has its own
                                    upload button — the upload writes only
                                    to that field — plus a preview thumb. */}
                                <div className="branding-logo-row">
                                    <label className="btn-ghost branding-upload-label branding-upload-small">
                                        {t("branding.uploadLogo")}
                                        <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={handleLogoUpload("logo_url")} hidden />
                                    </label>
                                    {displayLogos.logo_url && (
                                        <img src={displayLogos.logo_url} alt="" className="branding-logo-thumb" />
                                    )}
                                </div>
                                <label>{t("branding.logoUrlLight")}
                                    <input
                                        type="text"
                                        value={general.logo_url_light}
                                        onChange={(e) => setGeneral((prev) => ({...prev, logo_url_light: e.target.value}))}
                                    />
                                </label>
                                <div className="branding-logo-row">
                                    <label className="btn-ghost branding-upload-label branding-upload-small">
                                        {t("branding.uploadLogoLight")}
                                        <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={handleLogoUpload("logo_url_light")} hidden />
                                    </label>
                                    {displayLogos.logo_url_light && (
                                        <img src={displayLogos.logo_url_light} alt="" className="branding-logo-thumb branding-logo-thumb-light" />
                                    )}
                                </div>
                                <label>{t("branding.logoUrlDark")}
                                    <input
                                        type="text"
                                        value={general.logo_url_dark}
                                        onChange={(e) => setGeneral((prev) => ({...prev, logo_url_dark: e.target.value}))}
                                    />
                                </label>
                                <div className="branding-logo-row">
                                    <label className="btn-ghost branding-upload-label branding-upload-small">
                                        {t("branding.uploadLogoDark")}
                                        <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={handleLogoUpload("logo_url_dark")} hidden />
                                    </label>
                                    {displayLogos.logo_url_dark && (
                                        <img src={displayLogos.logo_url_dark} alt="" className="branding-logo-thumb branding-logo-thumb-dark" />
                                    )}
                                </div>
                                <p className="hint">{t("branding.logoFallbackHint")}</p>
                                <p className="hint">{t("branding.logoHint")}</p>
                                <p className="hint">{t("profile.avatarHint")}</p>
                            </div>
                        </div>
                        <div className="row-actions">
                            {/* v3.0.18: uploads moved to one button per
                                logo field above; reset still restores
                                the default logo and clears light/dark. */}
                            <button className="btn-ghost" onClick={() => setGeneral((prev) => ({...prev, logo_url: "./logo.svg", logo_url_light: "", logo_url_dark: ""}))}>
                                {t("branding.resetLogo")}
                            </button>
                        </div>
                    </div>
                    <DisplayCalendarSection />
                    <div className="glass-card settings-section">
                        <label className="settings-field">
                            {t("settings.panelDomain")}
                            <input
                                type="text"
                                placeholder="panel.example.com"
                                value={general.panel_domain}
                                onChange={(e) => setGeneral((prev) => ({...prev, panel_domain: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.panelDomainHint")}</p>
                        <label className="settings-field">
                            {t("settings.dateCalendar")}
                            <select
                                value={general.date_calendar}
                                onChange={(e) => setGeneral((prev) => ({...prev, date_calendar: e.target.value}))}
                            >
                                <option value="gregorian">{t("settings.calendar.gregorian")}</option>
                                <option value="jalali">{t("settings.calendar.jalali")}</option>
                                <option value="hijri">{t("settings.calendar.hijri")}</option>
                            </select>
                        </label>
                        <p className="hint">{t("settings.dateCalendarHint")}</p>
                        <label className="settings-field">
                            {t("settings.systemEncoding")}
                            <select
                                value={general.system_encoding}
                                onChange={(e) => setGeneral((prev) => ({...prev, system_encoding: e.target.value}))}
                            >
                                <option value="utf-8">UTF-8</option>
                                <option value="windows-1256">windows-1256</option>
                                <option value="iso-8859-1">ISO-8859-1</option>
                            </select>
                        </label>
                        <p className="hint">{t("settings.systemEncodingHint")}</p>
                        <div className="settings-toggle-row">
                            <span>{t("settings.notesToggle")}</span>
                            <ToggleSwitch
                                checked={general.product_notes_enabled === "on"}
                                onChange={(v) => setGeneral((prev) => ({...prev, product_notes_enabled: v ? "on" : "off"}))}
                                ariaLabel={t("settings.notesToggle")}
                            />
                        </div>
                        <p className="hint">{t("settings.notesHint")}</p>
                    </div>
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveGeneral} disabled={saving || logoProcessing || !loaded}>{t("common.save")}</button>
                    </div>
                    {DEMO_MODE && (
                        <div style={{marginTop: "24px", textAlign: "center"}}>
                            <button onClick={() => setConfirmReset(true)}>{t("settings.resetDemo")}</button>
                            <p>{t("settings.resetDemoHint")}</p>
                        </div>
                    )}
                </>
            )}

            {tab === "language" && (
                <div className="glass-card settings-section">
                    <h3><Globe size={18} />{t("settings.language")}</h3>
                    <p className="hint">{t("settings.languageHint")}</p>
                    <div className="language-picker">
                        {available.map((l) => (
                            <button
                                key={l.code}
                                type="button"
                                className={lang === l.code ? "language-option active" : "language-option"}
                                onClick={() => setLang(l.code)}
                                aria-pressed={lang === l.code}
                            >
                                <span className="language-option-name">{l.name}</span>
                                <span className="language-option-check">{lang === l.code ? "✓" : ""}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {tab === "languages" && (
                <div className="glass-card settings-section">
                    <LanguagesPanel />
                </div>
            )}

            {tab === "theme" && (
                <div className="glass-card settings-section">
                    <h3><Palette size={18} />{t("theme.presets")}</h3>
                    <div className="theme-mode-row">
                        <span className="theme-mode-label">{t("theme.mode")}</span>
                        <div className="segmented">
                            {["light", "dark", "auto"].map((m) => (
                                <button
                                    key={m}
                                    type="button"
                                    className={mode === m ? "segmented-btn active" : "segmented-btn"}
                                    aria-pressed={mode === m}
                                    onClick={() => setMode(m)}
                                >
                                    {t(`theme.${m}`)}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="theme-preset-grid">
                        {THEME_PRESETS.map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                className={preset === p.id ? "theme-preset active" : "theme-preset"}
                                aria-pressed={preset === p.id}
                                onClick={() => setPreset(p.id)}
                            >
                                <span className="theme-preset-swatch" style={{background: p.light.gradient}} />
                                <span className="theme-preset-name">{t(`theme.preset.${p.id}`)}</span>
                                {preset === p.id && <span className="theme-preset-check">✓</span>}
                            </button>
                        ))}
                        <button
                            type="button"
                            className={preset === "custom" ? "theme-preset active" : "theme-preset"}
                            aria-pressed={preset === "custom"}
                            onClick={() => setPreset("custom")}
                        >
                            <span className="theme-preset-swatch" style={{background: `linear-gradient(135deg, ${custom.accent}, ${custom.accent2})`}} />
                            <span className="theme-preset-name">{t("theme.preset.custom")}</span>
                            {preset === "custom" && <span className="theme-preset-check">✓</span>}
                        </button>
                    </div>
                    {preset === "custom" && (
                        <div className="theme-custom">
                            <h4>{t("theme.custom")}</h4>
                            <div className="theme-custom-fields">
                                {[
                                    ["accent", "theme.customAccent"],
                                    ["accent2", "theme.customAccent2"],
                                    ["bg", "theme.customBg"],
                                    ["surface", "theme.customSurface"],
                                ].map(([key, labelKey]) => (
                                    <label key={key} className="theme-custom-field">
                                        {t(labelKey)}
                                        <input
                                            type="color"
                                            value={custom[key] || DEFAULT_CUSTOM[key]}
                                            onChange={(e) => setCustomColor(key, e.target.value)}
                                        />
                                        <span className="theme-custom-value">{custom[key] || DEFAULT_CUSTOM[key]}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {tab === "widgets" && (
                <>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.widgetsTitle")}</h3>
                        <p className="hint">{t("settings.widgetsHint")}</p>
                        <label className="settings-field">
                            {t("settings.widgetNewsVisible")}
                            <input
                                type="number"
                                min={1}
                                max={10}
                                step={1}
                                value={widgets.news_visible}
                                onChange={(e) => setWidgets((prev) => ({...prev, news_visible: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.widgetNewsVisibleHint")}</p>
                        <label className="settings-field">
                            {t("settings.widgetListRows")}
                            <input
                                type="number"
                                min={1}
                                max={20}
                                step={1}
                                value={widgets.list_rows}
                                onChange={(e) => setWidgets((prev) => ({...prev, list_rows: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.widgetListRowsHint")}</p>
                    </div>
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveWidgets} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "weather" && isMainAdmin && (
                <>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.weather.title")}</h3>
                        <p className="hint">{t("settings.weather.desc")}</p>
                        <div className="settings-field">
                            {t("settings.weather.defaultCity")}
                            <CityPicker
                                value={weather.default_city}
                                onChange={(loc) => setWeather((prev) => ({...prev, default_city: loc}))}
                                lang={lang}
                                inputId="settings-weather-city"
                                ns="settings.weather"
                            />
                        </div>
                        <p className="hint">{t("settings.weather.defaultCityDesc")}</p>
                    </div>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.weather.provider")}</h3>
                        <div className="weather-provider-list">
                            {WEATHER_PROVIDERS.map((p) => (
                                <label key={p.id} className="settings-radio-row">
                                    <input
                                        type="radio"
                                        name="weather-provider"
                                        checked={weather.provider === p.id}
                                        onChange={() => setWeather((prev) => ({...prev, provider: p.id}))}
                                    />
                                    <span>
                                        <strong>{p.name}</strong>
                                        {" — "}
                                        {p.needsKey ? t("settings.weather.providerNeedsKey") : t("settings.weather.providerFree")}
                                    </span>
                                </label>
                            ))}
                        </div>
                        <p className="hint">{t("settings.weather.providerHint")}</p>
                    </div>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.weather.apiKey")}</h3>
                        {WEATHER_PROVIDERS.filter((p) => p.needsKey).map((p) => (
                            <label key={p.id} className="settings-field">
                                <span>
                                    {t("settings.weather.apiKey")} — {p.name}{" "}
                                    {weather.keysConfigured[p.id] && (
                                        <span className="badge">{t("settings.weather.apiKeyConfigured")}</span>
                                    )}
                                </span>
                                <input
                                    type="password"
                                    autoComplete="new-password"
                                    placeholder={t("settings.weather.apiKeyPlaceholder")}
                                    value={weatherKeys[p.id]}
                                    onChange={(e) => setWeatherKeys((prev) => ({...prev, [p.id]: e.target.value}))}
                                />
                            </label>
                        ))}
                        <p className="hint">{t("settings.weather.apiKeyHint")}</p>
                        <div className="row-actions">
                            <button type="button" className="btn-ghost" onClick={handleWeatherTest} disabled={weatherTest && weatherTest.testing}>
                                {weatherTest && weatherTest.testing ? t("settings.weather.testing") : t("settings.weather.testConnection")}
                            </button>
                            {weatherTest && !weatherTest.testing && weatherTest.ok && (
                                <span className="test-ok">
                                    {weatherTest.condition
                                        ? t("settings.weather.testSuccess")
                                            .replace("{condition}", weatherConditionLabel(weatherTest.condition))
                                            .replace("{temperature}", String(weatherTest.temperatureC ?? ""))
                                            .replace("{city}", formatLocationLocalized(weather.default_city || TEHRAN_LOCATION, lang))
                                        : t("settings.weather.testSuccessNoCondition")
                                            .replace("{temperature}", String(weatherTest.temperatureC ?? ""))
                                            .replace("{city}", formatLocationLocalized(weather.default_city || TEHRAN_LOCATION, lang))}
                                </span>
                            )}
                            {weatherTest && !weatherTest.testing && !weatherTest.ok && (
                                <span className="test-fail">
                                    {t("settings.weather.testFailed")}{" "}
                                    {t(`settings.weather.${WEATHER_TEST_ERRORS[weatherTest.error] || "errorUnknown"}`)}
                                </span>
                            )}
                        </div>
                    </div>
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveWeather} disabled={saving || !weatherLoaded}>{t("settings.weather.save")}</button>
                    </div>
                </>
            )}

            {tab === "animation" && (
                <AnimationSettingsSection />
            )}

            {tab === "security" && (
                <>
                                        <TabDropdown
                      ariaLabel={t("settings.tabs.security")}
                      value={securityTab}
                      onChange={setSecurityTab}
                      options={SECURITY_SUBTABS.map((s) => ({value: s, label: t(`settings.securitySubtabs.${s}`), icon: SECURITY_SUBTAB_ICONS[s]}))}
                    />

                    {securityTab === "license" && (
                        <div className="glass-card settings-section">
                            <h3><ShieldCheck size={18} />{t("security.title")}</h3>
                            {securityError ? (
                                <p className="hint">{securityError}</p>
                            ) : !security ? (
                                <p className="hint">{t("common.loading")}</p>
                            ) : (
                                <>
                                    <label className="security-field">
                                        {t("security.strictness")}
                                        <select
                                            value={security.strictness}
                                            onChange={(e) => setSecurity({...security, strictness: e.target.value})}
                                        >
                                            <option value="strict">{t("security.strict")}</option>
                                            <option value="lenient">{t("security.lenient")}</option>
                                        </select>
                                    </label>
                                    <p className="hint">
                                        {security.strictness === "strict" ? t("security.strictHint") : t("security.lenientHint")}
                                    </p>
                                    <div className="security-toggles">
                                        <ToggleSwitch checked={!!security.enforce_domain_lock} onChange={(v) => setSecurity({...security, enforce_domain_lock: v})} label={t("security.enforceDomain")} />
                                        <ToggleSwitch checked={!!security.enforce_ip_lock} onChange={(v) => setSecurity({...security, enforce_ip_lock: v})} label={t("security.enforceIp")} />
                                        <ToggleSwitch checked={!!security.enforce_install_path_lock} onChange={(v) => setSecurity({...security, enforce_install_path_lock: v})} label={t("security.enforceInstallPath")} />
                                        <ToggleSwitch checked={!!security.enforce_activation_limit} onChange={(v) => setSecurity({...security, enforce_activation_limit: v})} label={t("security.enforceActivationLimit")} />
                                    </div>
                                    <label className="security-field">
                                        {t("security.missingLock")}
                                        <select
                                            value={security.missing_lock_behavior}
                                            onChange={(e) => setSecurity({...security, missing_lock_behavior: e.target.value})}
                                        >
                                            <option value="deny">{t("security.missingDeny")}</option>
                                            <option value="allow">{t("security.missingAllow")}</option>
                                        </select>
                                    </label>
                                </>
                            )}
                        </div>
                    )}

                    {securityTab === "rate" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.dailyRequestLimit")}</h3>
                            <p className="hint">{t("settings.dailyRequestLimitHint")}</p>
                            <label className="settings-field">
                                {t("settings.dailyRequestLimit")}
                                <input
                                    type="number"
                                    min="1"
                                    max="1000000"
                                    value={rateLimit}
                                    onChange={(e) => setRateLimit(e.target.value)}
                                />
                            </label>
                        </div>
                    )}

                    {securityTab === "bruteforce" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.bruteforceTitle")}</h3>
                            <p className="hint">{t("settings.bruteforceHint")}</p>
                            {!isMainAdmin && (
                                <p className="hint">{t("settings.twofaMainAdminOnly")}</p>
                            )}
                            <label className="settings-field">
                                {t("settings.bruteforceMaxAttempts")}
                                <input
                                    type="number"
                                    min="1"
                                    max="100"
                                    disabled={!isMainAdmin}
                                    value={bruteforceMaxAttempts}
                                    onChange={(e) => setBruteforceMaxAttempts(e.target.value)}
                                />
                            </label>
                            <label className="settings-field">
                                {t("settings.bruteforceBanMinutes")}
                                <input
                                    type="number"
                                    min="1"
                                    max="1440"
                                    disabled={!isMainAdmin}
                                    value={bruteforceBanMinutes}
                                    onChange={(e) => setBruteforceBanMinutes(e.target.value)}
                                />
                            </label>
                            <h3>{t("settings.bannedIpsTitle")}</h3>
                            {bannedIps.length === 0 ? (
                                <p className="hint">{t("settings.bannedIpsEmpty")}</p>
                            ) : (
                                bannedIps.map((entry) => (
                                    <div key={entry.ip} className="settings-toggle-row">
                                        <span>
                                            {entry.ip} — {t("settings.bannedFor").replace("{minutes}", String(Math.max(1, Math.ceil(entry.seconds_remaining / 60))))}
                                        </span>
                                        <button type="button" className="btn-ghost" onClick={() => handleUnbanIp(entry.ip)}>
                                            {t("settings.unban")}
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    )}

                    {securityTab === "captcha" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.captchaTitle")}</h3>
                            <p className="hint">{t("settings.captchaHint")}</p>
                            <label className="settings-field">
                                {t("settings.captchaType")}
                                <select value={captcha.type} onChange={(e) => setCaptcha((prev) => ({...prev, type: e.target.value}))}>
                                    <option value="off">{t("settings.captchaOff")}</option>
                                    <option value="custom">{t("settings.captchaCustom")}</option>
                                    <option value="recaptcha-v2">{t("settings.captchaV2")}</option>
                                    <option value="recaptcha-v3">{t("settings.captchaV3")}</option>
                                </select>
                            </label>
                            {captcha.type === "custom" && (
                                <label className="settings-field">
                                    {t("settings.captchaModel")}
                                    <select value={captcha.model} onChange={(e) => setCaptcha((prev) => ({...prev, model: e.target.value}))}>
                                        <option value="math">{t("settings.captchaModelMath")}</option>
                                        <option value="text">{t("settings.captchaModelText")}</option>
                                        <option value="reverse">{t("settings.captchaModelReverse")}</option>
                                    </select>
                                </label>
                            )}
                            {(captcha.type === "recaptcha-v2" || captcha.type === "recaptcha-v3") && (
                                <>
                                    <label className="settings-field">
                                        {t("settings.captchaSiteKey")}
                                        <input type="text" value={captcha.site_key} onChange={(e) => setCaptcha((prev) => ({...prev, site_key: e.target.value}))} />
                                    </label>
                                    <label className="settings-field">
                                        {t("settings.captchaSecretKey")}
                                        <input
                                            type="password"
                                            autoComplete="new-password"
                                            placeholder={captcha.secret_configured ? "••••••••" : ""}
                                            value={captcha.secret_key}
                                            onChange={(e) => setCaptcha((prev) => ({...prev, secret_key: e.target.value}))}
                                        />
                                    </label>
                                    <p className="hint">{t("settings.captchaSecretHint")}</p>
                                </>
                            )}
                            {captcha.type === "recaptcha-v3" && (
                                <label className="settings-field">
                                    {t("settings.captchaThreshold")}
                                    <input type="number" min="0" max="1" step="0.1" value={captcha.v3_threshold} onChange={(e) => setCaptcha((prev) => ({...prev, v3_threshold: e.target.value}))} />
                                </label>
                            )}
                        </div>
                    )}

                    {securityTab === "maintenance" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.maintenanceTitle")}</h3>
                            <p className="hint">{t("settings.maintenanceHint")}</p>
                            <div className="settings-toggle-row">
                                <span>{t("settings.maintenanceMode")}</span>
                                <ToggleSwitch
                                    checked={maintenance.mode === "on"}
                                    onChange={(v) => setMaintenance((prev) => ({...prev, mode: v ? "on" : "off"}))}
                                    ariaLabel={t("settings.maintenanceMode")}
                                />
                            </div>
                            <label className="settings-field">
                                {t("settings.maintenanceMessage")}
                                <textarea
                                    rows={3}
                                    maxLength={500}
                                    value={maintenance.message}
                                    onChange={(e) => setMaintenance((prev) => ({...prev, message: e.target.value}))}
                                />
                            </label>
                        </div>
                    )}

                    {securityTab === "twofa" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.twofaTitle")}</h3>
                            <p className="hint">{t("settings.twofaHint")}</p>
                            {!isMainAdmin && (
                                <p className="hint">{t("settings.twofaMainAdminOnly")}</p>
                            )}
                            <label className="settings-field">
                                {t("settings.twofaChannel")}
                                <select value={twofaChannel} disabled={!isMainAdmin} onChange={(e) => setTwofaChannel(e.target.value)}>
                                    <option value="totp">{t("settings.twofaTotp")}</option>
                                    <option value="email">{t("settings.twofaEmail")}</option>
                                    <option value="sms">{t("settings.twofaSms")}</option>
                                </select>
                            </label>
                            {twofaChannel === "sms" && (
                                <>
                                    <label className="settings-field">
                                        {t("settings.twofaSmsPattern")}
                                        <input
                                            type="text"
                                            disabled={!isMainAdmin}
                                            value={twofaSmsPattern}
                                            onChange={(e) => setTwofaSmsPattern(e.target.value)}
                                        />
                                    </label>
                                    <p className="hint">{t("settings.twofaSmsPatternHint")}</p>
                                    <label className="settings-field">
                                        {t("settings.twofaSmsPatternVar")}
                                        <input
                                            type="text"
                                            disabled={!isMainAdmin}
                                            placeholder="code"
                                            value={twofaSmsPatternVar}
                                            onChange={(e) => setTwofaSmsPatternVar(e.target.value)}
                                        />
                                    </label>
                                    <p className="hint">{t("settings.twofaSmsPatternVarHint")}</p>
                                </>
                            )}
                        </div>
                    )}

                    {securityTab === "strip" && (
                        <div className="glass-card settings-section">
                            <h3>{t("settings.stripTitle")}</h3>
                            <p className="hint">{t("settings.stripHint")}</p>
                            <div className="settings-toggle-row">
                                <span>{t("settings.strip4byte")}</span>
                                <ToggleSwitch
                                    checked={strip4byte === "on"}
                                    onChange={(v) => setStrip4byte(v ? "on" : "off")}
                                    ariaLabel={t("settings.strip4byte")}
                                />
                            </div>
                        </div>
                    )}

                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveSecurity} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "sms" && (
                <>
                    <div className="glass-card settings-section">
                        <h3><MessageSquare size={18} />{t("settings.smsTitle")}</h3>
                        <p className="hint">{t("settings.smsHint")}</p>
                        {/* v3.0.14: IPPanel is the only SMS provider — one
                            card, no provider switcher, no activate buttons. */}
                        <div className="sms-provider-card active">
                            <div className="sms-provider-head">
                                <strong>{t("settings.smsProviders.ippanel")}</strong>
                                <span className="badge">{sms.providers.ippanel && sms.providers.ippanel.configured ? t("settings.configured") : t("settings.notConfigured")}</span>
                                <Link className="btn-ghost" to="/ippanel">{t("ippanel.openSettings")}</Link>
                            </div>
                            {SMS_PROVIDER_FIELDS.ippanel.map((field) => (
                                <label key={field} className="settings-field">
                                    {t(`settings.smsFields.${field}`)}
                                    <input
                                        type={field === "api_key" ? "password" : "text"}
                                        placeholder={field === "sender" ? (sms.providers.ippanel && sms.providers.ippanel.sender) || "" : ""}
                                        value={(sms.providers.ippanel && sms.providers.ippanel[field]) || ""}
                                        onChange={(e) => setSmsField("ippanel", field, e.target.value)}
                                    />
                                </label>
                            ))}
                        </div>
                        <div className="row-actions">
                            <label className="settings-field sms-test-field">
                                {t("settings.smsTestEvent")}
                                <select value={smsTestEvent} onChange={(e) => setSmsTestEvent(e.target.value)}>
                                    {NOTIFY_EVENTS.map((ev) => (
                                        <option key={ev} value={ev}>{t(`settings.notifyEvents.${ev}`)}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="settings-field sms-test-field">
                                {t("settings.smsTestNumber")}
                                <input
                                    type="tel"
                                    placeholder={t("settings.smsTestNumberPlaceholder")}
                                    value={smsTestNumber}
                                    onChange={(e) => setSmsTestNumber(e.target.value)}
                                />
                            </label>
                            <button type="button" className="btn-ghost" onClick={handleSmsTest} disabled={(smsTest && smsTest.sending) || !smsTestNumber.trim() || !(sms.providers.ippanel && sms.providers.ippanel.configured)}>
                                {t("settings.smsTestSend")}
                            </button>
                            {smsTest && !smsTest.sending && (
                                <span className={smsTest.ok ? "test-ok" : "test-fail"}>
                                    {smsTest.ok ? t("settings.testSendOk") : t("settings.testSendFail")}
                                    {smsTest.ok && smsTest.mode && (
                                        <> ({smsTest.mode === "pattern" ? t("settings.smsTestModePattern") : t("settings.smsTestModeWebservice")})</>
                                    )}
                                </span>
                            )}
                        </div>
                    </div>
                    {channelToggles("sms")}
                    {notifyTextEditor("sms")}
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveSms} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "email" && (
                <>
                    <div className="glass-card settings-section">
                        <h3><Mail size={18} />{t("settings.emailTitle")}</h3>
                        <label className="settings-field">
                            {t("settings.smtpHost")}
                            <input type="text" value={email.smtp_host} onChange={(e) => setEmail((prev) => ({...prev, smtp_host: e.target.value}))} />
                        </label>
                        <div className="settings-field-row">
                            <label className="settings-field">
                                {t("settings.smtpPort")}
                                <input type="number" min="1" max="65535" value={email.smtp_port} onChange={(e) => setEmail((prev) => ({...prev, smtp_port: e.target.value}))} />
                            </label>
                            <label className="settings-field">
                                {t("settings.smtpEncryption")}
                                <select value={email.encryption} onChange={(e) => setEmail((prev) => ({...prev, encryption: e.target.value}))}>
                                    <option value="none">{t("settings.encryptionNone")}</option>
                                    <option value="tls">TLS</option>
                                    <option value="ssl">SSL</option>
                                </select>
                            </label>
                        </div>
                        <label className="settings-field">
                            {t("settings.smtpUsername")}
                            <input type="text" value={email.username} onChange={(e) => setEmail((prev) => ({...prev, username: e.target.value}))} />
                        </label>
                        <label className="settings-field">
                            {t("settings.smtpPassword")}
                            <input
                                type="password"
                                autoComplete="new-password"
                                placeholder={email.password_configured ? "••••••••" : ""}
                                value={email.password}
                                onChange={(e) => setEmail((prev) => ({...prev, password: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.smtpPasswordHint")}</p>
                        <label className="settings-field">
                            {t("settings.emailFromAddress")}
                            <input type="email" value={email.from_address} onChange={(e) => setEmail((prev) => ({...prev, from_address: e.target.value}))} />
                        </label>
                        <label className="settings-field">
                            {t("settings.emailFromName")}
                            <input type="text" value={email.from_name} onChange={(e) => setEmail((prev) => ({...prev, from_name: e.target.value}))} />
                        </label>
                    </div>
                    <div className="glass-card settings-section">
                        <h3><FileText size={18} />{t("settings.emailTemplatesTitle")}</h3>
                        <p className="hint">{t("settings.emailTemplatesHint")}</p>
                        {TEMPLATE_NAMES.map((name) => {
                            const tpl = (email.templates && email.templates[name]) || {subject: "", body: ""};
                            return (
                                <div key={name} className="email-template-card">
                                    <h4>{t(`settings.emailTemplates.${name}`)}</h4>
                                    <VariableGuide
                                        vars={(TEMPLATE_VARIABLES[name] || []).map(varDisplay)}
                                        onInsert={(text) => insertEmailVar(name, text)}
                                        target={`email:${name}`}
                                    />
                                    <label className="settings-field">
                                        {t("settings.emailTemplateSubject")}
                                        <input
                                            type="text"
                                            data-email-subject={name}
                                            ref={(el) => { emailFieldRefs.current[`${name}:subject`] = el; }}
                                            onFocus={() => { emailFocusRefs.current[name] = "subject"; }}
                                            value={tpl.subject || ""}
                                            onChange={(e) => setEmail((prev) => ({
                                                ...prev,
                                                templates: {...prev.templates, [name]: {...tpl, subject: e.target.value}},
                                            }))}
                                        />
                                    </label>
                                    <label className="settings-field">
                                        {t("settings.emailTemplateBody")}
                                        <textarea
                                            rows={4}
                                            data-email-body={name}
                                            ref={(el) => { emailFieldRefs.current[`${name}:body`] = el; }}
                                            onFocus={() => { emailFocusRefs.current[name] = "body"; }}
                                            value={tpl.body || ""}
                                            onChange={(e) => setEmail((prev) => ({
                                                ...prev,
                                                templates: {...prev.templates, [name]: {...tpl, body: e.target.value}},
                                            }))}
                                        />
                                    </label>
                                    <details className="email-template-preview">
                                        <summary>{t("settings.emailTemplatePreview")}</summary>
                                        <pre data-email-preview={name}>{renderTemplatePreview(tpl)}</pre>
                                    </details>
                                </div>
                            );
                        })}
                        <label className="settings-field">
                            {t("settings.emailSignature")}
                            <textarea
                                rows={2}
                                value={email.signature}
                                onChange={(e) => setEmail((prev) => ({...prev, signature: e.target.value}))}
                            />
                        </label>
                        <div className="row-actions">
                            <button type="button" className="btn-ghost" onClick={handleResetTemplates}>{t("settings.emailTemplatesReset")}</button>
                        </div>
                    </div>
                    {channelToggles("email")}
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveEmail} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "telegram" && (
                <>
                    <div className="glass-card settings-section">
                        <h3><Send size={18} />{t("settings.telegramTitle")}</h3>
                        <p className="hint">{t("settings.telegramHint")}</p>
                        <label className="settings-field">
                            {t("settings.telegramBotToken")}
                            <input
                                type="password"
                                autoComplete="new-password"
                                placeholder={telegram.token_configured ? "••••••••" : ""}
                                value={telegram.bot_token}
                                onChange={(e) => setTelegram((prev) => ({...prev, bot_token: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.telegramTokenHint")}</p>
                        <label className="settings-field">
                            {t("settings.telegramBotUsername")}
                            <input
                                type="text"
                                placeholder="my_bot"
                                value={telegram.bot_username}
                                onChange={(e) => setTelegram((prev) => ({...prev, bot_username: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.telegramBotUsernameHint")}</p>
                        <label className="settings-field">
                            {t("settings.telegramChatIds")}
                            <input
                                type="text"
                                placeholder="123456789, 987654321"
                                value={telegram.chat_ids}
                                onChange={(e) => setTelegram((prev) => ({...prev, chat_ids: e.target.value}))}
                            />
                        </label>
                        <div className="row-actions">
                            <button type="button" className="btn-ghost" onClick={handleTelegramTest} disabled={telegramTest && telegramTest.sending}>
                                {t("settings.telegramTestSend")}
                            </button>
                            {telegramTest && !telegramTest.sending && (
                                <span className={telegramTest.ok ? "test-ok" : "test-fail"}>
                                    {telegramTest.ok ? t("settings.testSendOk") : t("settings.testSendFail")}
                                </span>
                            )}
                        </div>
                    </div>
                    {channelToggles("telegram")}
                    {notifyTextEditor("telegram")}
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveTelegram} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "google" && isMainAdmin && (
                <>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.googleTitle")}</h3>
                        <p className="hint">{t("settings.googleHint")}</p>
                        <label className="settings-field">
                            {t("settings.googleClientId")}
                            <input
                                type="text"
                                value={oauth.google_client_id}
                                onChange={(e) => setOauth((prev) => ({...prev, google_client_id: e.target.value}))}
                            />
                        </label>
                        <label className="settings-field">
                            {t("settings.googleClientSecret")}
                            <input
                                type="password"
                                autoComplete="new-password"
                                placeholder={oauth.google_client_secret_configured ? "••••••••" : ""}
                                value={oauth.google_client_secret}
                                onChange={(e) => setOauth((prev) => ({...prev, google_client_secret: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.oauthRedirectUri")}: <code>{`${window.location.origin}/auth/callback`}</code></p>
                        <p className="hint">{t("settings.oauthRedirectHint")}</p>
                    </div>
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveOauth("google")} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}

            {tab === "github" && isMainAdmin && (
                <>
                    <div className="glass-card settings-section">
                        <h3>{t("settings.githubTitle")}</h3>
                        <p className="hint">{t("settings.githubHint")}</p>
                        <label className="settings-field">
                            {t("settings.githubClientId")}
                            <input
                                type="text"
                                value={oauth.github_client_id}
                                onChange={(e) => setOauth((prev) => ({...prev, github_client_id: e.target.value}))}
                            />
                        </label>
                        <label className="settings-field">
                            {t("settings.githubClientSecret")}
                            <input
                                type="password"
                                autoComplete="new-password"
                                placeholder={oauth.github_client_secret_configured ? "••••••••" : ""}
                                value={oauth.github_client_secret}
                                onChange={(e) => setOauth((prev) => ({...prev, github_client_secret: e.target.value}))}
                            />
                        </label>
                        <p className="hint">{t("settings.oauthRedirectUri")}: <code>{`${window.location.origin}/auth/callback`}</code></p>
                        <p className="hint">{t("settings.oauthRedirectHint")}</p>
                    </div>
                    <div className="settings-save-row">
                        <button type="button" onClick={handleSaveOauth("github")} disabled={saving || !loaded}>{t("common.save")}</button>
                    </div>
                </>
            )}
            </div>

            <ConfirmModal
                open={confirmReset}
                message={t("settings.resetDemoHint")}
                confirmLabel={t("settings.resetDemo")}
                onConfirm={() => { setConfirmReset(false); handleResetDemo(); }}
                onCancel={() => setConfirmReset(false)}
            />
        </div>
    );
}

export default Settings;
