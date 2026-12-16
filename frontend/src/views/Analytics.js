"use client";
// آمار و سئو (analytics round): own pageviews/crawlers + GA4 Data API
// reports + Search Console keywords. fa 100% Persian digits, en 100%
// English — every number goes through formatNumber/localeFor.
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
    ResponsiveContainer, AreaChart, Area, BarChart, Bar,
    XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import {get, post, put, postForm} from "../utils/api";
import {useLanguage} from "../i18n";
import {hasPermission} from "../utils/auth";
import {DEMO_MODE} from "../config";
import {formatDate, formatDateTime, formatNumber, localeFor} from "../utils/format";
import {useToast} from "../components/Toast";
import ToggleSwitch from "../components/ToggleSwitch";
import "../styles/Analytics.css";

const fmt = (template, vars) =>
    Object.entries(vars || {}).reduce(
        (out, [key, value]) => out.split(`{${key}}`).join(String(value)), template);

function num(value, lang, digits = 0) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
    return Number(value).toLocaleString(localeFor(lang), {
        minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
}
function pct(value, lang) {
    if (value === null || value === undefined) return "—";
    return `${num(Number(value) * 100, lang, 1)}${lang === "fa" ? "٪" : "%"}`;
}
function duration(seconds, lang, t) {
    const total = Math.round(Number(seconds) || 0);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m > 0
        ? `${num(m, lang)}:${String(s).padStart(2, "0")}`
        : fmt(t("analytics.seconds"), {count: num(s, lang)});
}
function delta(current, previous, lang) {
    if (!previous) return null;
    const change = ((Number(current) - Number(previous)) / Math.abs(Number(previous))) * 100;
    const sign = change > 0 ? "+" : "";
    return `${sign}${num(change, lang, 1)}${lang === "fa" ? "٪" : "%"}`;
}

const ERROR_KEYS = {
    not_configured: "analytics.errorNotConfigured",
    missing_property_id: "analytics.errorMissingProperty",
    missing_service_account_key: "analytics.errorMissingKey",
    missing_both: "analytics.errorMissingBoth",
    measurement_id_in_property_field: "analytics.errorMeasurementInProperty",
    invalid_ga_measurement_id: "analytics.invalidGaId",
    property_id_in_measurement_field: "analytics.propertyInMeasurementField",
    invalid_gtm_container_id: "analytics.invalidGtmId",
    invalid_ga4_property_id: "analytics.propertyNumericOnly",
    invalid_gsc_site_url: "analytics.invalidGscSite",
    invalid_service_account_json: "analytics.keyInvalidJson",
    incomplete_service_account_json: "analytics.keyIncomplete",
    bad_key: "analytics.errorBadKey",
    permission: "analytics.errorPermission",
    quota: "analytics.errorQuota",
    invalid_property: "analytics.errorInvalidProperty",
    api_not_enabled: "analytics.errorApiNotEnabled",
    upstream: "analytics.errorUpstream",
    oauth_not_configured: "analytics.errorOauthNotConfigured",
    oauth_bad_state: "analytics.errorOauthBadState",
    oauth_exchange_failed: "analytics.errorOauthExchange",
    oauth_no_refresh: "analytics.errorOauthNoRefresh",
    oauth_refresh_failed: "analytics.errorOauthRefresh",
    oauth_bad_redirect: "analytics.errorOauthBadRedirect",
    invalid_oauth_client_id: "analytics.invalidOauthClientId",
    gsc_site_not_found: "analytics.errorGscSiteNotFound",
    gsc_no_sites: "analytics.errorGscNoSites",
    gsc_site_not_selected: "analytics.errorGscSiteNotSelected",
};
function errorText(err, t) {
    const code = err && err.detail && err.detail.code;
    let text;
    if (code === "permission" && err.detail.auth_method === "oauth") {
        text = t("analytics.errorPermissionOauth");
    } else if (code === "permission" && err.detail.auth_method === "service_account") {
        text = t("analytics.errorPermissionServiceAccount");
    } else {
        text = t(ERROR_KEYS[code] || "analytics.loadFailed");
    }
    const d = (err && err.detail) || {};
    const detail = [d.http_status, d.google_status, d.google_reason,
        d.google_service, d.google_message].filter(Boolean).join(" · ");
    const sites = (d.available_sites || []).join("، ");
    const suffix = [detail, sites].filter(Boolean).join(" — ");
    return suffix ? `${text} (${suffix})` : text;
}

function StatCard({label, value, sub, deltaText}) {
    return (
        <div className="glass-card analytics-stat">
            <span className="analytics-stat-label">{label}</span>
            <strong className="analytics-stat-value">{value}</strong>
            {deltaText && (
                <span className={`analytics-delta ${deltaText.startsWith("-") ? "down" : "up"}`}>
                    {deltaText}
                </span>
            )}
            {sub && <span className="analytics-stat-sub">{sub}</span>}
        </div>
    );
}

function DataTable({title, columns, rows, emptyText}) {
    return (
        <section className="glass-card analytics-card">
            <h2>{title}</h2>
            {rows.length === 0 ? (
                <p className="analytics-empty">{emptyText}</p>
            ) : (
                <div className="analytics-table-wrap">
                    <table className="analytics-table">
                        <thead>
                            <tr>{columns.map((c) => <th key={c.key}>{c.label}</th>)}</tr>
                        </thead>
                        <tbody>
                            {rows.map((row, i) => (
                                <tr key={i}>
                                    {columns.map((c) => (
                                        <td key={c.key} dir={c.ltr ? "ltr" : undefined}>
                                            {c.render ? c.render(row) : row[c.key]}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

const TOOLTIP_STYLE = {
    background: "var(--surface)", border: "1px solid var(--border)",
    borderRadius: 12, color: "var(--text)", fontSize: 12,
};

export function AnalyticsSettingsForm({onSaved}) {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [cfg, setCfg] = useState(null);
    const [form, setForm] = useState({
        ga_measurement_id: "", gtm_container_id: "",
        ga_consent_enabled: true, ga_ip_anonymize: true,
        ai_bot_block_enabled: true,
        retention_days: "90", ga4_property_id: "", gsc_site_url: "",
        ga4_key: "", gsc_key: "",
        google_oauth_client_id: "", google_oauth_client_secret: "",
    });
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [properties, setProperties] = useState([]);
    const [loadingProperties, setLoadingProperties] = useState(false);
    const [gscSites, setGscSites] = useState([]);
    const [loadingGscSites, setLoadingGscSites] = useState(false);
    const ga4FileRef = useRef(null);
    const gscFileRef = useRef(null);

    const apply = useCallback((data, preserveForm = false) => {
        setCfg(data);
        if (preserveForm) {
            // Key upload/clear must NOT wipe unsaved typed fields
            // (property ID typed, then key uploaded, then the typed
            // ID vanished — the «وارد کردم کد رو» bug).
            setForm((prev) => ({...prev, ga4_key: "", gsc_key: ""}));
            return;
        }
        setForm((prev) => ({
            ...prev,
            ga_measurement_id: data.ga_measurement_id || "",
            gtm_container_id: data.gtm_container_id || "",
            ga_consent_enabled: !!data.ga_consent_enabled,
            ga_ip_anonymize: !!data.ga_ip_anonymize,
            ai_bot_block_enabled: data.ai_bot_block_enabled !== false,
            retention_days: String(data.retention_days || 90),
            ga4_property_id: data.ga4_property_id || "",
            gsc_site_url: data.gsc_site_url || "",
            ga4_key: "", gsc_key: "",
            google_oauth_client_id: data.google_oauth_client_id || "",
            google_oauth_client_secret: "",
        }));
    }, []);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const code = params.get("code");
        const state = params.get("state");
        const load = () => get("/analytics/settings").then(apply).catch(() => setCfg({}));
        if (code && state) {
            // Returned from Google consent: exchange, clean URL, reload.
            post("/analytics/oauth/callback", {code, state})
                .then(() => toast.success(t("analytics.oauthConnectedToast")))
                .catch((err) => toast.error(errorText(err, t)))
                .finally(() => {
                    window.history.replaceState(null, "", window.location.pathname);
                    load();
                });
        } else {
            load();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [apply]);

    // Inline validation, shared by save + test. Returns a
    // translation key or null. G- in the numeric property field is
    // NOT blocked here: the backend moves it to the measurement ID
    // and warns, so nothing the admin typed is lost.
    const validationError = () => {
        const ga = form.ga_measurement_id.trim().toUpperCase();
        if (ga && !/^G-[A-Z0-9]{4,20}$/.test(ga)) {
            return /^\d{4,20}$/.test(ga)
                ? "analytics.propertyInMeasurementField"
                : "analytics.invalidGaId";
        }
        const gtm = form.gtm_container_id.trim().toUpperCase();
        if (gtm && !/^GTM-[A-Z0-9]{4,20}$/.test(gtm)) {
            return "analytics.invalidGtmId";
        }
        const prop = form.ga4_property_id.trim();
        if (prop && !/^G-[A-Z0-9]{4,20}$/i.test(prop)
            && !/^(properties\/)?\d{4,20}$/.test(prop)) {
            return "analytics.propertyNumericOnly";
        }
        for (const keyText of [form.ga4_key, form.gsc_key]) {
            if (!keyText.trim()) continue;
            try {
                const parsed = JSON.parse(keyText);
                if (!parsed || parsed.type !== "service_account"
                    || !parsed.client_email || !parsed.private_key) {
                    return "analytics.keyIncomplete";
                }
            } catch (e) {
                return "analytics.keyInvalidJson";
            }
        }
        return null;
    };

    const save = async () => {
        const invalid = validationError();
        if (invalid) {
            toast.error(t(invalid));
            return null;
        }
        setSaving(true);
        try {
            const payload = {
                ga_measurement_id: form.ga_measurement_id.trim(),
                gtm_container_id: form.gtm_container_id.trim(),
                ga_consent_enabled: form.ga_consent_enabled,
                ga_ip_anonymize: form.ga_ip_anonymize,
                ai_bot_block_enabled: form.ai_bot_block_enabled,
                retention_days: Number(form.retention_days) || 90,
                ga4_property_id: form.ga4_property_id.trim(),
                gsc_site_url: form.gsc_site_url.trim(),
                google_oauth_client_id: form.google_oauth_client_id.trim(),
            };
            if (form.google_oauth_client_secret.trim()) {
                payload.google_oauth_client_secret = form.google_oauth_client_secret.trim();
            }
            if (form.ga4_key.trim()) payload.ga4_service_account_json = form.ga4_key.trim();
            if (form.gsc_key.trim()) payload.gsc_service_account_json = form.gsc_key.trim();
            const saved = await put("/analytics/settings", payload);
            apply(saved);
            if (saved && (saved.warnings || []).includes("measurement_id_moved")) {
                toast.error(t("analytics.measurementMoved"));
            } else {
                toast.success(t("analytics.saved"));
            }
            if (onSaved) onSaved();
            return saved;
        } catch (err) {
            toast.error(errorText(err, t) !== t("analytics.loadFailed")
                ? errorText(err, t)
                : ((err && err.message) || t("analytics.saveFailed")));
            return null;
        } finally {
            setSaving(false);
        }
    };

    const uploadKey = async (kind, file) => {
        if (!file) return;
        try {
            if (DEMO_MODE) {
                // Demo has no server: store through the mock settings PUT.
                const text = await file.text();
                apply(await put("/analytics/settings", {
                    [kind === "ga4" ? "ga4_service_account_json" : "gsc_service_account_json"]: text,
                }), true);
            } else {
                const data = new FormData();
                data.append("file", file);
                apply(await postForm(`/analytics/settings/${kind}-key`, data), true);
            }
            toast.success(t("analytics.saved"));
        } catch (err) {
            toast.error((err && err.message) || t("analytics.saveFailed"));
        }
    };

    const clearKey = async (kind) => {
        try {
            apply(await put("/analytics/settings", {
                [kind === "ga4" ? "ga4_service_account_json" : "gsc_service_account_json"]: "__CLEAR__",
            }), true);
            toast.success(t("analytics.saved"));
        } catch (err) {
            toast.error((err && err.message) || t("analytics.saveFailed"));
        }
    };

    const testConnection = async () => {
        // Save the form first: testing unsaved typed values against
        // the stored (empty) settings was the «وارد کردم کد رو» bug.
        const saved = await save();
        if (!saved) return;
        setTesting(true);
        try {
            const result = await post("/analytics/ga4/test", {});
            toast.success(fmt(t("analytics.testOk"), {id: num(result.property_id, lang)}));
        } catch (err) {
            toast.error(errorText(err, t));
        } finally {
            setTesting(false);
        }
    };

    const oauthRedirectUri = () => `${window.location.origin}/admin/analytics/`;
    const connectOauth = async () => {
        const saved = await save();
        if (!saved) return;
        try {
            const result = await post("/analytics/oauth/start",
                {redirect_uri: oauthRedirectUri()});
            window.location.href = result.auth_url;
        } catch (err) {
            toast.error(errorText(err, t));
        }
    };
    const disconnectOauth = async () => {
        try {
            await post("/analytics/oauth/disconnect", {});
            apply(await get("/analytics/settings"), true);
            toast.success(t("analytics.saved"));
        } catch (err) {
            toast.error(errorText(err, t));
        }
    };

    const loadProperties = useCallback(async () => {
        setLoadingProperties(true);
        try {
            const result = await get("/analytics/ga4/properties");
            setProperties(result.properties || []);
            const match = (result.properties || []).find((p) => p.measurement_match);
            if (match) {
                setForm((prev) => ({...prev, ga4_property_id: match.property_id}));
            }
        } catch (err) {
            toast.error(errorText(err, t));
        } finally {
            setLoadingProperties(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (cfg && (cfg.google_oauth_connected || cfg.ga4_configured)) loadProperties();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cfg && cfg.google_oauth_connected, cfg && cfg.ga4_configured]);

    const loadGscSites = useCallback(async () => {
        setLoadingGscSites(true);
        try {
            const result = await get("/analytics/gsc/sites");
            const sites = result.sites || [];
            setGscSites(sites);
            // Exact identifier from Google beats whatever was typed:
            // same host -> adopt Google's sc-domain:/https:// form.
            const hostOf = (v) => (v || "").toLowerCase()
                .replace(/^sc-domain:/, "").replace(/^https?:\/\//, "")
                .replace(/^www\./, "").replace(/\/.*$/, "");
            setForm((prev) => {
                const typed = hostOf(prev.gsc_site_url);
                const match = sites.find((s) => s.site_url === prev.gsc_site_url)
                    || (typed && sites.find((s) => hostOf(s.site_url) === typed))
                    || (sites.length === 1 ? sites[0] : null);
                return match ? {...prev, gsc_site_url: match.site_url} : prev;
            });
        } catch (err) {
            toast.error(errorText(err, t));
        } finally {
            setLoadingGscSites(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (cfg && (cfg.google_oauth_connected || cfg.gsc_configured)) loadGscSites();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cfg && cfg.google_oauth_connected, cfg && cfg.gsc_configured]);

    const purge = async () => {
        try {
            const result = await post("/analytics/purge", {});
            toast.success(fmt(t("analytics.purged"), {count: num(result.deleted, lang)}));
        } catch (err) {
            toast.error((err && err.message) || t("analytics.loadFailed"));
        }
    };

    if (!cfg) return <p className="analytics-empty">{t("analytics.loading")}</p>;
    const field = (label, hint, control, error) => (
        <label className="analytics-field">
            <span>{label}</span>
            {control}
            {error && <small className="analytics-field-error" role="alert">{error}</small>}
            {hint && <small>{hint}</small>}
        </label>
    );
    // Wizard + test readiness from what is typed OR already saved.
    const gaTyped = form.ga_measurement_id.trim().toUpperCase();
    const gtmTyped = form.gtm_container_id.trim().toUpperCase();
    const propTyped = form.ga4_property_id.trim();
    const propIsMeasurement = /^G-[A-Z0-9]{4,20}$/i.test(propTyped);
    const propReady = /^(properties\/)?\d{4,20}$/.test(propTyped)
        || !!(cfg.ga4_setup && cfg.ga4_setup.property_id);
    const keyReady = !!cfg.ga4_configured || !!cfg.google_oauth_connected || !!form.ga4_key.trim();
    const testMissing = !propReady && !keyReady
        ? "analytics.testMissingBoth"
        : !propReady ? "analytics.testMissingProperty"
        : !keyReady ? "analytics.testMissingKey" : null;
    const wizardSteps = [
        [t("analytics.setupStep1"), /^G-[A-Z0-9]{4,20}$/.test(gaTyped)],
        [t("analytics.setupStep2"), /^GTM-[A-Z0-9]{4,20}$/.test(gtmTyped)],
        [t("analytics.setupStep3"), propReady],
        [t("analytics.setupStep4"), keyReady],
        [t("analytics.setupStep5"), keyReady && !!cfg.ga4_key_masked],
        [t("analytics.setupStep6"), propReady && keyReady],
    ];
    const keyBlock = (kind, configured, masked, value, setValue, fileRef) => (
        <div className="analytics-keyblock">
            <p className="analytics-keystatus">
                {configured
                    ? fmt(t("analytics.keyConfigured"), {masked: masked || "•••"})
                    : t("analytics.keyNotConfigured")}
            </p>
            <textarea
                dir="ltr" rows={3} value={value}
                placeholder={t("analytics.keyPasteHint")}
                onChange={(e) => setValue(e.target.value)}
            />
            <div className="analytics-actions">
                <button type="button" className="analytics-btn" onClick={() => fileRef.current && fileRef.current.click()}>
                    {t("analytics.keyUpload")}
                </button>
                <input
                    ref={fileRef} type="file" accept=".json,application/json" hidden
                    onChange={(e) => { uploadKey(kind, e.target.files[0]); e.target.value = ""; }}
                />
                {configured && (
                    <button type="button" className="analytics-btn danger" onClick={() => clearKey(kind)}>
                        {t("analytics.keyClear")}
                    </button>
                )}
            </div>
        </div>
    );

    return (
        <div className="analytics-settings">
            <section className="analytics-wizard" aria-label={t("analytics.setupTitle")}>
                <h3>{t("analytics.setupTitle")}</h3>
                <ol>
                    {wizardSteps.map(([text, done], i) => (
                        <li key={i} className={done ? "done" : ""}>
                            <span className="analytics-wizard-num">
                                {done ? "✓" : num(i + 1, lang)}
                            </span>
                            <span>{text}</span>
                        </li>
                    ))}
                </ol>
            </section>
            {field(t("analytics.gaId"), t("analytics.gaIdHint"),
                <input dir="ltr" value={form.ga_measurement_id} placeholder="G-XXXXXXXXXX"
                    aria-invalid={!!gaTyped && !/^G-[A-Z0-9]{4,20}$/.test(gaTyped)}
                    onChange={(e) => setForm({...form, ga_measurement_id: e.target.value})} />,
                gaTyped && !/^G-[A-Z0-9]{4,20}$/.test(gaTyped)
                    ? t(/^\d{4,20}$/.test(gaTyped)
                        ? "analytics.propertyInMeasurementField"
                        : "analytics.invalidGaId")
                    : null)}
            {field(t("analytics.gtmId"), t("analytics.gtmIdHint"),
                <input dir="ltr" value={form.gtm_container_id} placeholder="GTM-XXXXXXX"
                    aria-invalid={!!gtmTyped && !/^GTM-[A-Z0-9]{4,20}$/.test(gtmTyped)}
                    onChange={(e) => setForm({...form, gtm_container_id: e.target.value})} />,
                gtmTyped && !/^GTM-[A-Z0-9]{4,20}$/.test(gtmTyped)
                    ? t("analytics.invalidGtmId") : null)}
            {/^GTM-[A-Z0-9]{4,20}$/.test(form.gtm_container_id.trim().toUpperCase())
                && /^G-[A-Z0-9]{4,20}$/.test(form.ga_measurement_id.trim().toUpperCase()) && (
                <p className="analytics-note">{t("analytics.gtmDoubleCountNote")}</p>
            )}
            <div className="analytics-toggle-row">
                <span>{t("analytics.gaConsent")}</span>
                <ToggleSwitch checked={form.ga_consent_enabled}
                    onChange={(v) => setForm({...form, ga_consent_enabled: v})} />
            </div>
            <div className="analytics-toggle-row">
                <span>{t("analytics.gaAnonymize")}</span>
                <ToggleSwitch checked={form.ga_ip_anonymize}
                    onChange={(v) => setForm({...form, ga_ip_anonymize: v})} />
            </div>
            <div className="analytics-toggle-row">
                <span>{t("analytics.aiBotBlock")}</span>
                <ToggleSwitch checked={form.ai_bot_block_enabled}
                    onChange={(v) => setForm({...form, ai_bot_block_enabled: v})} />
            </div>
            <p className="analytics-note">{t("analytics.aiBotBlockHint")}</p>
            {field(t("analytics.retention"), null,
                <input type="number" min="1" max="3650" value={form.retention_days}
                    onChange={(e) => setForm({...form, retention_days: e.target.value})} />)}
            {field(t("analytics.ga4Property"), t("analytics.ga4PropertyHint"),
                <span className="analytics-property-picker">
                    <select value={form.ga4_property_id}
                        onChange={(e) => setForm({...form, ga4_property_id: e.target.value})}>
                        <option value="">{t("analytics.propertySelect")}</option>
                        {properties.map((p) => (
                            <option key={p.property_id} value={p.property_id}>
                                {p.display_name} — {num(p.property_id, lang)}
                                {p.account_display_name ? ` (${p.account_display_name})` : ""}
                                {p.measurement_match ? ` ✓ ${t("analytics.propertyMeasurementMatch")}` : ""}
                                {(p.streams || []).map((s) => s.measurement_id).filter(Boolean).length
                                    ? ` · ${(p.streams || []).map((s) => s.measurement_id).filter(Boolean).join(", ")}` : ""}
                            </option>
                        ))}
                        {form.ga4_property_id
                            && !properties.some((p) => p.property_id === form.ga4_property_id) && (
                            <option value={form.ga4_property_id}>{num(form.ga4_property_id, lang)}</option>
                        )}
                    </select>
                    <button type="button" className="analytics-btn"
                        disabled={loadingProperties} onClick={loadProperties}>
                        {t("analytics.propertyLoad")}
                    </button>
                    <input dir="ltr" inputMode="numeric" value={form.ga4_property_id}
                        aria-label={t("analytics.ga4Property")}
                        aria-invalid={!!propTyped && !propReady && !propIsMeasurement}
                        onChange={(e) => setForm({...form, ga4_property_id: e.target.value})} />
                </span>,
                propIsMeasurement
                    ? t("analytics.errorMeasurementInProperty")
                    : propTyped && !/^(properties\/)?\d{4,20}$/.test(propTyped)
                        ? t("analytics.propertyNumericOnly") : null)}
            {field(t("analytics.ga4Key"), null,
                keyBlock("ga4", cfg.ga4_configured, cfg.ga4_key_masked,
                    form.ga4_key, (v) => setForm({...form, ga4_key: v}), ga4FileRef))}
            {field(t("analytics.gscSite"), t("analytics.gscSiteHint"),
                <span className="analytics-property-picker">
                    <select dir="ltr" value={form.gsc_site_url}
                        aria-label={t("analytics.gscSite")}
                        onChange={(e) => setForm({...form, gsc_site_url: e.target.value})}>
                        <option value="">{t("analytics.gscSiteSelect")}</option>
                        {gscSites.map((s) => (
                            <option key={s.site_url} value={s.site_url}>
                                {s.site_url}{s.permission_level ? ` (${s.permission_level})` : ""}
                            </option>
                        ))}
                        {form.gsc_site_url
                            && !gscSites.some((s) => s.site_url === form.gsc_site_url) && (
                            <option value={form.gsc_site_url}>{form.gsc_site_url}</option>
                        )}
                    </select>
                    <button type="button" className="analytics-btn"
                        disabled={loadingGscSites} onClick={loadGscSites}>
                        {t("analytics.gscSiteLoad")}
                    </button>
                    <input dir="ltr" value={form.gsc_site_url}
                        aria-label={t("analytics.gscSite")}
                        onChange={(e) => setForm({...form, gsc_site_url: e.target.value})} />
                </span>)}
            {field(t("analytics.gscKey"), null,
                keyBlock("gsc", cfg.gsc_configured, cfg.gsc_key_masked,
                    form.gsc_key, (v) => setForm({...form, gsc_key: v}), gscFileRef))}
            <section className="analytics-wizard" aria-label={t("analytics.oauthTitle")}>
                <h3>{t("analytics.oauthTitle")}</h3>
                <p className="analytics-note">
                    {fmt(t("analytics.oauthHint"), {uri: oauthRedirectUri()})}
                </p>
                <p className="analytics-keystatus">
                    {cfg.google_oauth_connected
                        ? fmt(t("analytics.oauthConnected"),
                            {masked: cfg.google_oauth_email_masked || "•••"})
                        : t("analytics.oauthNotConnected")}
                </p>
                {field(t("analytics.oauthClientId"), null,
                    <input dir="ltr" value={form.google_oauth_client_id}
                        placeholder="….apps.googleusercontent.com"
                        onChange={(e) => setForm({...form, google_oauth_client_id: e.target.value})} />)}
                {field(t("analytics.oauthClientSecret"), t("analytics.oauthSecretHint"),
                    <input dir="ltr" type="password" value={form.google_oauth_client_secret}
                        autoComplete="new-password"
                        onChange={(e) => setForm({...form, google_oauth_client_secret: e.target.value})} />)}
                <div className="analytics-actions">
                    <button type="button" className="analytics-btn primary" onClick={connectOauth}>
                        {t("analytics.oauthConnect")}
                    </button>
                    {cfg.google_oauth_connected && (
                        <button type="button" className="analytics-btn danger" onClick={disconnectOauth}>
                            {t("analytics.oauthDisconnect")}
                        </button>
                    )}
                </div>
            </section>
            <p className="analytics-note">{t("analytics.oauthNote")}</p>
            {testMissing && (
                <p className="analytics-note analytics-field-error" role="alert">
                    {t(testMissing)}
                </p>
            )}
            <div className="analytics-actions">
                <button type="button" className="analytics-btn primary" disabled={saving} onClick={save}>
                    {t("common.save")}
                </button>
                <button type="button" className="analytics-btn"
                    disabled={testing || saving || !!testMissing}
                    onClick={testConnection}>
                    {t("analytics.testConnection")}
                </button>
                <button type="button" className="analytics-btn" onClick={purge}>
                    {t("analytics.purge")}
                </button>
            </div>
        </div>
    );
}

function OverviewTab({days}) {
    const {t, lang} = useLanguage();
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        setData(null); setError("");
        get(`/analytics/summary?days=${days}`)
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorText(err, t)); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [days]);
    if (error) return <p className="analytics-empty">{error}</p>;
    if (!data) return <p className="analytics-empty">{t("analytics.loading")}</p>;
    const trend = (data.trend || []).map((row) => ({
        ...row, label: formatDate(row.date, lang),
    }));
    const labelCount = (title, rows, labelKey) => (
        <DataTable title={title} emptyText={t("analytics.empty")}
            columns={[
                {key: "label", label: labelKey, ltr: true},
                {key: "count", label: t("analytics.count"), render: (r) => num(r.count, lang)},
            ]}
            rows={rows || []} />
    );
    return (
        <div className="analytics-stack">
            <div className="analytics-stats">
                <StatCard label={t("analytics.pageviews")} value={num(data.totals.pageviews, lang)} />
                <StatCard label={t("analytics.uniqueVisitors")} value={num(data.totals.unique_visitors, lang)} />
                <StatCard label={t("analytics.botVisits")} value={num(data.totals.bot_visits, lang)} />
                <StatCard label={t("analytics.searchVisits")} value={num(data.totals.search_visits, lang)} />
            </div>
            <section className="glass-card analytics-card">
                <h2>{t("analytics.trend")}</h2>
                <div dir="ltr" className="analytics-chart">
                    <ResponsiveContainer width="100%" height={260}>
                        <AreaChart data={trend}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="label" tick={{fontSize: 11}} />
                            <YAxis tick={{fontSize: 11}} tickFormatter={(v) => num(v, lang)} />
                            <Tooltip contentStyle={TOOLTIP_STYLE}
                                formatter={(v, name) => [num(v, lang), name]} />
                            <Legend />
                            <Area type="monotone" dataKey="pageviews" name={t("analytics.pageviews")}
                                stroke="#C1165E" fill="#C1165E" fillOpacity={0.18} />
                            <Area type="monotone" dataKey="bots" name={t("analytics.botVisits")}
                                stroke="#6D5DF6" fill="#6D5DF6" fillOpacity={0.14} />
                        </AreaChart>
                    </ResponsiveContainer>
                </div>
            </section>
            <div className="analytics-grid">
                {labelCount(t("analytics.topPages"), data.top_pages, t("analytics.page"))}
                {labelCount(t("analytics.topReferrers"), data.top_referrers, t("analytics.referrer"))}
                {labelCount(t("analytics.searchReferrers"), data.search_referrers, t("analytics.engine"))}
                <div>
                    {labelCount(t("analytics.searchTerms"), data.search_terms, t("analytics.term"))}
                    <p className="analytics-note">{t("analytics.searchTermsNote")}</p>
                </div>
            </div>
        </div>
    );
}

function CrawlersTab({days}) {
    const {t, lang} = useLanguage();
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        get(`/analytics/summary?days=${days}`)
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorText(err, t)); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [days]);
    if (error) return <p className="analytics-empty">{error}</p>;
    if (!data) return <p className="analytics-empty">{t("analytics.loading")}</p>;
    const badge = (verified) => (
        <span className={`analytics-badge ${verified === true ? "ok" : verified === false ? "bad" : "unknown"}`}>
            {verified === true ? t("analytics.verified")
                : verified === false ? t("analytics.unverified") : t("analytics.unknown")}
        </span>
    );
    return (
        <div className="analytics-stack">
            <p className="analytics-note">{t("analytics.crawlerNote")}</p>
            {!data.access_log_configured && (
                <p className="analytics-note">{t("analytics.accessLogNote")}</p>
            )}
            <DataTable title={t("analytics.crawlers")} emptyText={t("analytics.empty")}
                columns={[
                    {key: "name", label: t("analytics.crawler"), ltr: true},
                    {key: "visits", label: t("analytics.visits"), render: (r) => num(r.visits, lang)},
                    {key: "pages", label: t("analytics.pagesSeen"), render: (r) => num(r.pages, lang)},
                    {key: "verified", label: t("analytics.verified"),
                        render: (r) => `${num(r.verified, lang)} / ${num(r.visits, lang)}`},
                    {key: "unknown", label: t("analytics.unknown"), render: (r) => num(r.unknown + r.unverified, lang)},
                    {key: "statuses", label: t("analytics.statuses"),
                        render: (r) => (r.statuses || []).map((s) => `${num(s.status, lang)}×${num(s.count, lang)}`).join("  ")},
                    {key: "last_seen", label: t("analytics.lastSeen"),
                        render: (r) => (r.last_seen ? formatDateTime(r.last_seen, lang) : "—")},
                ]}
                rows={data.crawlers || []} />
            <DataTable title={t("analytics.recentCrawlers")} emptyText={t("analytics.empty")}
                columns={[
                    {key: "bot_name", label: t("analytics.crawler"), ltr: true},
                    {key: "path", label: t("analytics.page"), ltr: true},
                    {key: "status", label: t("analytics.status"), render: (r) => num(r.status, lang)},
                    {key: "verified", label: t("analytics.verified"), render: (r) => badge(r.verified)},
                    {key: "ip", label: t("analytics.ip"), ltr: true, render: (r) => r.ip || "—"},
                    {key: "created_at", label: t("analytics.time"),
                        render: (r) => formatDateTime(r.created_at, lang)},
                ]}
                rows={data.recent_crawlers || []} />
            <div className="analytics-grid">
                <DataTable title={t("analytics.searchReferrers")} emptyText={t("analytics.empty")}
                    columns={[
                        {key: "label", label: t("analytics.engine"), ltr: true},
                        {key: "count", label: t("analytics.count"), render: (r) => num(r.count, lang)},
                    ]}
                    rows={data.search_referrers || []} />
                <div>
                    <DataTable title={t("analytics.searchTerms")} emptyText={t("analytics.empty")}
                        columns={[
                            {key: "label", label: t("analytics.term")},
                            {key: "count", label: t("analytics.count"), render: (r) => num(r.count, lang)},
                        ]}
                        rows={data.search_terms || []} />
                    <p className="analytics-note">{t("analytics.searchTermsNote")}</p>
                </div>
            </div>
        </div>
    );
}

function Ga4Tab({days, compare}) {
    const {t, lang} = useLanguage();
    const [data, setData] = useState(null);
    const [realtime, setRealtime] = useState(null);
    const [error, setError] = useState("");
    const load = useCallback(() => {
        setError("");
        get(`/analytics/ga4/report?days=${days}&compare=${compare ? "true" : "false"}`)
            .then(setData)
            .catch((err) => setError(errorText(err, t)));
        get("/analytics/ga4/realtime").then(setRealtime).catch(() => setRealtime(null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [days, compare]);
    useEffect(load, [load]);
    useEffect(() => {
        const timer = setInterval(() => {
            get("/analytics/ga4/realtime").then(setRealtime).catch(() => {});
        }, 60000);
        return () => clearInterval(timer);
    }, []);

    if (error) return <p className="analytics-empty">{error}</p>;
    if (!data) return <p className="analytics-empty">{t("analytics.loading")}</p>;
    if (!data.configured) return <p className="analytics-empty">{t("analytics.ga4NotConfigured")}</p>;
    const totals = data.totals || {};
    const prev = data.totals_previous || {};
    const d = (key) => (compare ? delta(totals[key], prev[key], lang) : null);
    const trend = (data.trend || []).map((row) => ({...row, label: formatDate(row.date, lang)}));
    const dimTable = (title, rows, dimKey, dimLabel, metrics) => (
        <DataTable title={title} emptyText={t("analytics.empty")}
            columns={[
                {key: dimKey, label: dimLabel, ltr: true, render: (r) => r[dimKey] || "—"},
                ...metrics.map((m) => ({
                    key: m.key, label: m.label,
                    render: (r) => (m.pct ? pct(r[m.key], lang) : num(r[m.key], lang)),
                })),
            ]}
            rows={rows || []} />
    );
    const sessions = {key: "sessions", label: t("analytics.sessions")};
    const users = {key: "totalUsers", label: t("analytics.users")};
    const engagement = {key: "engagementRate", label: t("analytics.engagementRate"), pct: true};
    const keyEvents = {key: "keyEvents", label: t("analytics.keyEvents")};

    return (
        <div className="analytics-stack">
            {DEMO_MODE && <span className="analytics-badge unknown">{t("analytics.demoBadge")}</span>}
            {realtime && realtime.configured && (
                <section className="glass-card analytics-card">
                    <h2>{t("analytics.ga4Realtime")}</h2>
                    <div className="analytics-stats">
                        <StatCard label={t("analytics.activeUsers")} value={num(realtime.active_users, lang)} />
                        <StatCard label={t("analytics.pageviews")} value={num(realtime.pageviews, lang)} />
                    </div>
                    <div className="analytics-grid">
                        {dimTable(t("analytics.topPages"), realtime.pages, "unifiedScreenName",
                            t("analytics.page"), [{key: "activeUsers", label: t("analytics.activeUsers")}])}
                        {dimTable(t("analytics.devices"), realtime.devices, "deviceCategory",
                            t("analytics.device"), [{key: "activeUsers", label: t("analytics.activeUsers")}])}
                        {dimTable(t("analytics.countries"), realtime.countries, "country",
                            t("analytics.country"), [{key: "activeUsers", label: t("analytics.activeUsers")}])}
                    </div>
                </section>
            )}
            <div className="analytics-stats">
                <StatCard label={t("analytics.users")} value={num(totals.totalUsers, lang)} deltaText={d("totalUsers")} />
                <StatCard label={t("analytics.newUsers")} value={num(totals.newUsers, lang)} deltaText={d("newUsers")} />
                <StatCard label={t("analytics.sessions")} value={num(totals.sessions, lang)} deltaText={d("sessions")} />
                <StatCard label={t("analytics.pageviews")} value={num(totals.screenPageViews, lang)} deltaText={d("screenPageViews")} />
                <StatCard label={t("analytics.engagementRate")} value={pct(totals.engagementRate, lang)} deltaText={d("engagementRate")} />
                <StatCard label={t("analytics.bounceRate")} value={pct(totals.bounceRate, lang)} deltaText={d("bounceRate")} />
                <StatCard label={t("analytics.avgSessionDuration")}
                    value={duration(totals.averageSessionDuration, lang, t)} deltaText={d("averageSessionDuration")} />
                <StatCard label={t("analytics.keyEvents")} value={num(totals.keyEvents, lang)} deltaText={d("keyEvents")} />
                <StatCard label={t("analytics.events")} value={num(totals.eventCount, lang)} deltaText={d("eventCount")} />
                <StatCard label={t("analytics.sessionsPerUser")} value={num(totals.sessionsPerUser, lang, 2)} />
                <StatCard label={t("analytics.viewsPerSession")} value={num(totals.screenPageViewsPerSession, lang, 2)} />
                <StatCard label={t("analytics.engagementTime")}
                    value={duration(totals.userEngagementDuration, lang, t)} />
            </div>
            <section className="glass-card analytics-card">
                <h2>{t("analytics.trend")}</h2>
                <div dir="ltr" className="analytics-chart">
                    <ResponsiveContainer width="100%" height={260}>
                        <AreaChart data={trend}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="label" tick={{fontSize: 11}} />
                            <YAxis tick={{fontSize: 11}} tickFormatter={(v) => num(v, lang)} />
                            <Tooltip contentStyle={TOOLTIP_STYLE}
                                formatter={(v, name) => [num(v, lang), name]} />
                            <Legend />
                            <Area type="monotone" dataKey="users" name={t("analytics.users")}
                                stroke="#C1165E" fill="#C1165E" fillOpacity={0.16} />
                            <Area type="monotone" dataKey="sessions" name={t("analytics.sessions")}
                                stroke="#06B6D4" fill="#06B6D4" fillOpacity={0.12} />
                            <Area type="monotone" dataKey="pageviews" name={t("analytics.pageviews")}
                                stroke="#6D5DF6" fill="#6D5DF6" fillOpacity={0.10} />
                        </AreaChart>
                    </ResponsiveContainer>
                </div>
            </section>
            <div className="analytics-grid">
                {dimTable(t("analytics.sources"), data.sources, "sessionSourceMedium",
                    t("analytics.source"), [sessions, users, engagement, keyEvents])}
                {dimTable(t("analytics.campaigns"), data.campaigns, "sessionCampaignName",
                    t("analytics.campaign"), [sessions, keyEvents])}
                {dimTable(t("analytics.newVsReturning"), data.new_vs_returning, "newVsReturning",
                    t("analytics.newVsReturning"), [users, sessions, engagement])}
                {dimTable(t("analytics.topPages"), data.top_pages, "pagePath",
                    t("analytics.page"), [{key: "screenPageViews", label: t("analytics.pageviews")}, users])}
                {dimTable(t("analytics.landingPages"), data.landing_pages, "landingPage",
                    t("analytics.page"), [sessions, engagement, keyEvents])}
                {dimTable(t("analytics.exitPages"), data.exit_pages, "pagePath",
                    t("analytics.page"), [{key: "exits", label: t("analytics.exits")},
                        {key: "screenPageViews", label: t("analytics.pageviews")}])}
                {dimTable(t("analytics.events"), data.events, "eventName",
                    t("analytics.event"), [{key: "eventCount", label: t("analytics.count")}, keyEvents, users])}
                {dimTable(t("analytics.devices"), data.devices, "deviceCategory",
                    t("analytics.device"), [users, sessions, engagement])}
                {dimTable(t("analytics.browsers"), data.browsers, "browser",
                    t("analytics.browser"), [users, sessions])}
                {dimTable(t("analytics.operatingSystems"), data.operating_systems, "operatingSystem",
                    t("analytics.os"), [users, sessions])}
                {dimTable(t("analytics.countries"), data.countries, "country",
                    t("analytics.country"), [users, sessions, engagement])}
                {dimTable(t("analytics.cities"), data.cities, "city",
                    t("analytics.city"), [users, sessions])}
            </div>
            <div>
                <DataTable title={t("analytics.demographics")} emptyText={t("analytics.empty")}
                    columns={[
                        {key: "userAgeBracket", label: t("analytics.age"), ltr: true},
                        {key: "userGender", label: t("analytics.gender"), ltr: true},
                        {key: "totalUsers", label: t("analytics.users"),
                            render: (r) => num(r.totalUsers, lang)},
                    ]}
                    rows={data.demographics || []} />
                <p className="analytics-note">{t("analytics.demographicsNote")}</p>
            </div>
        </div>
    );
}

function GscTab({days}) {
    const {t, lang} = useLanguage();
    const [data, setData] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        setData(null); setError("");
        get(`/analytics/gsc?days=${days}`)
            .then((d) => { if (!cancelled) setData(d); })
            .catch((err) => { if (!cancelled) setError(errorText(err, t)); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [days]);
    if (error) return <p className="analytics-empty">{error}</p>;
    if (!data) return <p className="analytics-empty">{t("analytics.loading")}</p>;
    if (!data.configured) return <p className="analytics-empty">{t("analytics.gscNotConfigured")}</p>;
    return (
        <div className="analytics-stack">
            {DEMO_MODE && <span className="analytics-badge unknown">{t("analytics.demoBadge")}</span>}
            <div className="analytics-stats">
                <StatCard label={t("analytics.clicks")}
                    value={num((data.rows || []).reduce((s, r) => s + r.clicks, 0), lang)} />
                <StatCard label={t("analytics.impressions")}
                    value={num((data.rows || []).reduce((s, r) => s + r.impressions, 0), lang)} />
            </div>
            <DataTable title={t("analytics.gscKeywords")} emptyText={t("analytics.empty")}
                columns={[
                    {key: "query", label: t("analytics.query")},
                    {key: "clicks", label: t("analytics.clicks"), render: (r) => num(r.clicks, lang)},
                    {key: "impressions", label: t("analytics.impressions"), render: (r) => num(r.impressions, lang)},
                    {key: "ctr", label: t("analytics.ctr"), render: (r) => pct(r.ctr, lang)},
                    {key: "position", label: t("analytics.position"), render: (r) => num(r.position, lang, 1)},
                ]}
                rows={data.rows || []} />
        </div>
    );
}

export default function Analytics({initialTab = "overview"} = {}) {
    const {t} = useLanguage();
    const [tab, setTab] = useState(initialTab);
    const [days, setDays] = useState(28);
    const [compare, setCompare] = useState(true);
    const canSettings = hasPermission("analytics:settings");
    const tabs = useMemo(() => [
        ["overview", t("analytics.tabOverview")],
        ["ga4", t("analytics.tabGa4")],
        ["crawlers", t("analytics.tabCrawlers")],
        ["gsc", t("analytics.tabGsc")],
        ...(canSettings ? [["settings", t("analytics.tabSettings")]] : []),
    ], [t, canSettings]);

    return (
        <div className="analytics-container">
            <div className="analytics-head">
                <div>
                    <h1>{t("analytics.title")}</h1>
                    <p>{t("analytics.subtitle")}</p>
                </div>
                <div className="analytics-controls">
                    <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                        <option value={7}>{t("analytics.days7")}</option>
                        <option value={28}>{t("analytics.days28")}</option>
                        <option value={30}>{t("analytics.days30")}</option>
                        <option value={90}>{t("analytics.days90")}</option>
                    </select>
                    {tab === "ga4" && (
                        <label className="analytics-compare">
                            <input type="checkbox" checked={compare}
                                onChange={(e) => setCompare(e.target.checked)} />
                            {t("analytics.compare")}
                        </label>
                    )}
                </div>
            </div>
            <div className="analytics-tabs" role="tablist">
                {tabs.map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id}
                        className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
                        {label}
                    </button>
                ))}
            </div>
            {tab === "overview" && <OverviewTab days={days} />}
            {tab === "ga4" && <Ga4Tab days={days} compare={compare} />}
            {tab === "crawlers" && <CrawlersTab days={days} />}
            {tab === "gsc" && <GscTab days={days} />}
            {tab === "settings" && canSettings && (
                <section className="glass-card analytics-card">
                    <h2>{t("analytics.settingsTitle")}</h2>
                    <AnalyticsSettingsForm />
                </section>
            )}
        </div>
    );
}
