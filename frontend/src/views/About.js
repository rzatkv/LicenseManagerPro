"use client";
import React, {useState, useEffect, useRef} from "react";
import Link from "next/link";
import {get, post} from "../utils/api";
import {formatDateTimeInSystem} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useTheme} from "../theme";
import {resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {Sparkles, Info, RefreshCw, Globe, Heart} from "lucide-react";
import "../styles/About.css";

const GITHUB_URL = "https://github.com/rzatkv/LicenseManagerPro";

// What's-new highlights (v3.0.0). Every bullet is an existing i18n key —
// no new keys, no hard-coded user-visible strings.
const WHATS_NEW_KEYS = [
    "login.twoFactorTitle",
    "roles.title",
    "theme.presets",
    "search.placeholder",
    "security.title",
];

// About (v3.0): hero card on top + the five cards behind tabs — one card
// at a time, so the page never scrolls at any width. The update check
// (GET /api/system/update-check) finds a newer release; the Update button
// then opens a popup that runs the update itself (POST
// /api/system/update/start, polled via GET /api/system/update-status)
// with a live progress bar, and reloads the page once the restarted
// service answers /system/ready. "Last updated" shows the date AND time
// the last update was installed (GET /api/system/info lastUpdated,
// formatDateTime for fa/en digits).
const UPDATE_RUNNING = ["checking", "downloading", "verifying", "staging", "applying", "restarting"];
const UPDATE_STAGE_KEY = {
    checking: "updates.stageChecking",
    downloading: "updates.stageDownloading",
    verifying: "updates.stageVerifying",
    staging: "updates.stageStaging",
    applying: "updates.stageApplying",
    restarting: "updates.stageRestarting",
    done: "updates.stageDone",
    failed: "updates.stageFailed",
    idle: "updates.stageIdle",
};
const TABS = ["whatsNew", "systemInfo", "updateCheck", "links", "credits"];
const TAB_TITLES = {
    whatsNew: "about.whatsNew",
    systemInfo: "about.systemInfo",
    updateCheck: "about.updateCheck",
    links: "about.links",
    credits: "about.credits",
};
const ABOUT_TAB_ICONS = {
    whatsNew: <Sparkles size={16} />,
    systemInfo: <Info size={16} />,
    updateCheck: <RefreshCw size={16} />,
    links: <Globe size={16} />,
    credits: <Heart size={16} />,
};

// v3.0.11: the credit line is HARDCODED here — deliberately NOT an i18n
// key, so it can never be edited/translated via the Languages admin page,
// not even by admins. Persian for fa, English for every other language.
// The name links to the author's GitHub profile (new tab).
function AboutCredit() {
    const {lang} = useLanguage();
    const nameLink = (
        <a href="https://github.com/rzatkv" target="_blank" rel="noopener noreferrer">
            Reza Karimi
        </a>
    );
    return lang === "fa" ? (
        <>ساخته شده با ❤️ توسط {nameLink}</>
    ) : (
        <>Built with ❤️ by {nameLink}</>
    );
}

function About() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const {toast} = useToast();
    // The hero logo follows the active theme's logo (v3.0.17, dual
    // logos) — read from the same public branding source as Login.
    // The H1 shows the per-language display name (v3.0.20): fa only
    // in Persian, en in every other language; before the branding
    // fetch answers, resolveSiteName falls back to the per-language
    // defaults (the user's own names).
    // No-branding-flash (Next.js migration, 2026-12-13): seed from
    // the cache so the configured logo/name render on first paint.
    const [branding, setBranding] = useState(() => {
        const cached = readBrandingCache();
        if (!cached) return {logo_url: "./logo.svg", logo_url_light: "", logo_url_dark: ""};
        return {
            site_name: cached.siteName || "", site_name_fa: cached.siteNameFa || "",
            site_name_en: cached.siteNameEn || "", logo_url: cached.logoUrl || "./logo.svg",
            logo_url_light: cached.logoUrlLight || "", logo_url_dark: cached.logoUrlDark || "",
        };
    });
    const displayName = resolveSiteName(branding, lang);
    // Ready-gate (branding-flash fix, 2026-12-23, Landing/Login
    // pattern): with no cache the hero brand stays neutral until
    // the branding fetch settles — no factory logo/name flash.
    const [brandingReady, setBrandingReady] = useState(() => readBrandingCache() !== null);
    useEffect(() => {
        let cancelled = false;
        get("/auth/branding")
            .then((data) => { if (!cancelled && data) { setBranding(data); writeBrandingCache(brandingPayloadToCache(data), {replace: true}); setBrandingReady(true); } })
            .catch(() => { if (!cancelled) setBrandingReady(true); });
        return () => { cancelled = true; };
    }, []);
    const [version, setVersion] = useState("");
    const [lastUpdated, setLastUpdated] = useState("");
    const [systemInfo, setSystemInfo] = useState(null);
    const [check, setCheck] = useState(null);
    const [checking, setChecking] = useState(false);
    const [tab, setTab] = useState("whatsNew");
    // Self-update popup (v3.0.14): the live job state, polled from
    // GET /system/update-status while the job runs. Closing the popup
    // never cancels the job — it keeps running on the server, and
    // reopening it shows the live progress again.
    const [updateOpen, setUpdateOpen] = useState(false);
    const [updateStatus, setUpdateStatus] = useState(null);
    const [updateStarting, setUpdateStarting] = useState(false);
    const [updateCopied, setUpdateCopied] = useState(false);
    const updatePollRef = useRef(null);
    const updateReadyRef = useRef(null);
    const updateReloadRef = useRef(null);
    const updateStatusRef = useRef(null);
    updateStatusRef.current = updateStatus;

    useEffect(() => {
        const fetchAppInfo = async () => {
            try {
                const data = await get("/system/info");
                setVersion(data.version);
                setLastUpdated(data.lastUpdated);
                setSystemInfo(data);
            } catch (err) {
                console.error("Failed to fetch application info.");
            }
        };
        fetchAppInfo();
    }, []);

    const handleCheck = async () => {
        setChecking(true);
        try {
            const data = await get("/system/update-check");
            setCheck(data);
            if (data.error) toast.error(data.error);
        } catch (err) {
            toast.error(err.message || t("updates.failed"));
        } finally {
            setChecking(false);
        }
    };

    const stopUpdatePolling = () => {
        if (updatePollRef.current) {
            clearInterval(updatePollRef.current);
            updatePollRef.current = null;
        }
        if (updateReadyRef.current) {
            clearInterval(updateReadyRef.current);
            updateReadyRef.current = null;
        }
        if (updateReloadRef.current) {
            clearTimeout(updateReloadRef.current);
            updateReloadRef.current = null;
        }
    };

    // The service restart at the end of an applied update kills the
    // backend, so the status endpoint goes away with it. Poll
    // /system/ready until the restarted service answers, then reload
    // the page (the new version is live). If it never answers within
    // ~90s, stop polling and leave the popup on the manual Reload
    // button — the admin can reload by hand.
    const pollUntilReady = () => {
        let tries = 0;
        updateReadyRef.current = setInterval(async () => {
            tries += 1;
            try {
                await get("/system/ready");
                stopUpdatePolling();
                setUpdateStatus((prev) => ({
                    ...(prev || {status: "done", progress: 100}),
                    status: "done",
                    progress: 100,
                    auto_applied: true,
                    restarted: true,
                }));
                updateReloadRef.current = setTimeout(() => {
                    window.location.reload();
                }, 2500);
            } catch (e) {
                if (tries >= 60) stopUpdatePolling();
            }
        }, 1500);
    };

    const pollUpdateStatus = () => {
        if (updatePollRef.current) return;
        updatePollRef.current = setInterval(async () => {
            try {
                const data = await get("/system/update-status");
                setUpdateStatus(data);
                if (data.status === "done" || data.status === "failed") {
                    stopUpdatePolling();
                } else if (data.status === "restarting") {
                    clearInterval(updatePollRef.current);
                    updatePollRef.current = null;
                    pollUntilReady();
                }
            } catch (e) {
                // The status endpoint itself went away: the backend is
                // restarting (the update was applied). Anything else
                // (a mid-download failure) is a real error.
                const last = updateStatusRef.current;
                if (last && (last.status === "applying" || last.status === "restarting")) {
                    clearInterval(updatePollRef.current);
                    updatePollRef.current = null;
                    pollUntilReady();
                } else {
                    stopUpdatePolling();
                    setUpdateStatus((prev) => ({
                        ...(prev || {status: "failed", progress: 0}),
                        status: "failed",
                        error: e.message || t("updates.updateFailed"),
                    }));
                }
            }
        }, 1000);
    };

    // Open the popup and start the update (or, when a job is already
    // running, just show its live progress — the backend never starts
    // a second job).
    const startUpdate = async () => {
        const running = updateStatus && UPDATE_RUNNING.includes(updateStatus.status);
        setUpdateOpen(true);
        setUpdateCopied(false);
        if (running) {
            pollUpdateStatus();
            return;
        }
        setUpdateStarting(true);
        setUpdateStatus({
            status: "checking",
            progress: 2,
            version: (check && check.latest_version) || null,
            error: null,
            auto_applied: false,
            next_step: null,
        });
        try {
            const data = await post("/system/update/start", {apply: true});
            setUpdateStatus(data);
            if (data.status === "done" || data.status === "failed") {
                return;
            }
            if (data.status === "restarting") {
                pollUntilReady();
            } else {
                pollUpdateStatus();
            }
        } catch (err) {
            setUpdateStatus((prev) => ({
                ...(prev || {status: "failed", progress: 0}),
                status: "failed",
                error: err.message || t("updates.updateFailed"),
            }));
        } finally {
            setUpdateStarting(false);
        }
    };

    const closeUpdatePopup = () => {
        setUpdateOpen(false);
        stopUpdatePolling();
    };

    const copyUpdateCommand = async () => {
        const cmd = updateStatus && updateStatus.next_step;
        if (!cmd) return;
        try {
            await navigator.clipboard.writeText(cmd);
            setUpdateCopied(true);
        } catch (e) {
            toast.error(t("common.error"));
        }
    };

    // Stop every update timer when the page unmounts.
    useEffect(() => stopUpdatePolling, []);

    return (
        <div className="about-container page-enter">
            <section className="about-hero glass-card">
                {brandingReady
                    ? <img src={resolveLogoUrl(branding, isDark)} alt={displayName} className="about-logo" />
                    : <span className="about-logo" style={{display: "block"}} aria-hidden="true" />}
                <div className="about-hero-text">
                    {brandingReady
                        ? <h1 className="gradient-text">{displayName}</h1>
                        : <h1 className="gradient-text" aria-hidden="true">{"\u00a0"}</h1>}
                    <p className="about-version">
                        {t("about.version")} {version || "-"}
                        {DEMO_MODE && <span className="badge badge-accent">{t("common.demo")}</span>}
                    </p>
                    <p className="about-tagline"><AboutCredit /></p>
                </div>
            </section>

            {/* v3.0.11: real tab strip (same pill/glass family as the Settings
                tabs) — replaced the TabDropdown. Wraps on narrow screens. */}
            <div className="about-tabs" role="tablist" aria-label={t("nav.about")}>
                {TABS.map((id) => (
                    <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={tab === id}
                        data-about-tab={id}
                        className={tab === id ? "about-tab active" : "about-tab"}
                        onClick={() => setTab(id)}
                    >
                        {ABOUT_TAB_ICONS[id]}
                        <span>{t(TAB_TITLES[id])}</span>
                    </button>
                ))}
            </div>

            <div className="about-tab-panel" key={tab}>
                {tab === "whatsNew" && (
                    <section className="about-card glass-card">
                        <h2>{t("about.whatsNew")}</h2>
                        <ul className="about-whats-new">
                            {WHATS_NEW_KEYS.map((key) => (
                                <li key={key}>{t(key)}</li>
                            ))}
                        </ul>
                    </section>
                )}

                {tab === "systemInfo" && (
                    <section className="about-card glass-card">
                        <h2>{t("about.systemInfo")}</h2>
                        <dl className="about-info-list">
                            <div>
                                <dt>{t("about.version")}</dt>
                                <dd>{version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.pythonVersion")}</dt>
                                <dd>{systemInfo?.python_version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.fastapiVersion")}</dt>
                                <dd>{systemInfo?.fastapi_version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.sqlalchemyVersion")}</dt>
                                <dd>{systemInfo?.sqlalchemy_version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.pydanticVersion")}</dt>
                                <dd>{systemInfo?.pydantic_version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.databaseEngine")}</dt>
                                <dd>{systemInfo?.database_engine || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.databaseVersion")}</dt>
                                <dd>{systemInfo?.database_version || "-"}</dd>
                            </div>
                            <div>
                                <dt>{t("about.os")}</dt>
                                <dd>{systemInfo?.os || "-"}</dd>
                            </div>
                            <div>
                                <dt>API</dt>
                                <dd className="about-api-url">{API_BASE_URL}</dd>
                            </div>
                            <div>
                                <dt>{t("about.lastUpdated")}</dt>
                                <dd>{lastUpdated ? formatDateTimeInSystem(lastUpdated, calendarSystem, lang) : "-"}</dd>
                            </div>
                        </dl>
                    </section>
                )}

                {tab === "updateCheck" && (
                    <section className="about-card glass-card">
                        <h2>{t("about.updateCheck")}</h2>
                        <p><strong>{t("updates.current")}:</strong> {version || "-"}</p>
                        {check && (
                            <>
                                <p><strong>{t("updates.latest")}:</strong> {check.latest_version || "-"}</p>
                                {check.update_available ? (
                                    <p>{t("updates.available")}</p>
                                ) : (
                                    <p>{t("updates.upToDate")}</p>
                                )}
                                {check.release_notes && (
                                    <details>
                                        <summary>{t("updates.releaseNotes")}</summary>
                                        <pre>{check.release_notes}</pre>
                                    </details>
                                )}
                                {check.release_url && (
                                    <p><a href={check.release_url} target="_blank" rel="noopener noreferrer">{check.release_url}</a></p>
                                )}
                            </>
                        )}
                        <div className="row-actions">
                            <button onClick={handleCheck} disabled={checking}>
                                {checking ? t("updates.checking") : t("updates.check")}
                            </button>
                            {check && check.update_available && (
                                <button
                                    type="button"
                                    onClick={startUpdate}
                                    disabled={updateStarting}
                                >
                                    {t("updates.update")}
                                </button>
                            )}
                        </div>
                    </section>
                )}

                {tab === "links" && (
                    <section className="about-card glass-card">
                        <h2>{t("about.links")}</h2>
                        <ul className="about-links">
                            <li><Link href="/admin/docs">{t("nav.apiDocs")}</Link></li>
                            <li><Link href="/admin/settings">{t("nav.settings")}</Link></li>
                            <li><a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">GitHub</a></li>
                            <li><a href={`${GITHUB_URL}/releases`} target="_blank" rel="noopener noreferrer">{t("about.changelog")}</a></li>
                        </ul>
                    </section>
                )}

                {tab === "credits" && (
                    <section className="about-card glass-card">
                        <h2>{t("about.credits")}</h2>
                        <p><AboutCredit /></p>
                        <p>{t("about.versionNotes")}</p>
                    </section>
                )}
            </div>

            <Modal
                open={updateOpen}
                title={`${t("updates.update")}${updateStatus && updateStatus.version ? ` ${updateStatus.version}` : ""}`}
                onClose={closeUpdatePopup}
            >
                <div className="update-modal-body">
                    {updateStatus && (
                        <>
                            <p className="update-stage">
                                {t(UPDATE_STAGE_KEY[updateStatus.status] || "updates.stageIdle")}
                            </p>
                            <div
                                className="update-progress"
                                role="progressbar"
                                aria-valuenow={updateStatus.progress || 0}
                                aria-valuemin={0}
                                aria-valuemax={100}
                            >
                                <div
                                    className="update-progress-fill"
                                    style={{width: `${Math.max(0, Math.min(100, updateStatus.progress || 0))}%`}}
                                />
                            </div>
                            <p className="update-percent">{updateStatus.progress || 0}%</p>
                            {updateStatus.status === "done" && updateStatus.auto_applied && (
                                <p>
                                    {updateStatus.restarted
                                        ? t("updates.restartedReload")
                                        : t("updates.restartingReload")}
                                </p>
                            )}
                            {updateStatus.status === "done" && !updateStatus.auto_applied && updateStatus.next_step && (
                                <>
                                    <p>{t("updates.runManually")}</p>
                                    <pre className="update-command">{updateStatus.next_step}</pre>
                                </>
                            )}
                            {updateStatus.status === "failed" && updateStatus.error && (
                                <p className="update-error">{updateStatus.error}</p>
                            )}
                        </>
                    )}
                    <div className="row-actions">
                        {updateStatus && updateStatus.status === "done" && !updateStatus.auto_applied && updateStatus.next_step && (
                            <button type="button" onClick={copyUpdateCommand}>
                                {updateCopied ? t("updates.copied") : t("updates.copy")}
                            </button>
                        )}
                        {updateStatus && updateStatus.status === "done" && updateStatus.auto_applied && (
                            <button type="button" onClick={() => window.location.reload()}>
                                {t("updates.reloadNow")}
                            </button>
                        )}
                        <button type="button" onClick={closeUpdatePopup}>
                            {t("updates.close")}
                        </button>
                    </div>
                </div>
            </Modal>
        </div>
    );
}

export default About;
