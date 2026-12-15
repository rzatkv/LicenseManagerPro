"use client";
import React, {useCallback, useEffect, useState} from "react";
import {get, post, put} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {formatDateInSystem, formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import PageAuditLogs from "../components/PageAuditLogs";
import "./ssl/ssl.css";
import "../styles/PageAuditLogs.css";

/**
 * SSL page (SSL round): aaPanel-style management of the PANEL's own
 * HTTPS certificate, in the Control Center next to FTP. Tabs:
 * Certificate (status card + actions + settings toggles) and the
 * per-page Activity Log. Permission model (server-enforced too):
 * ssl:read opens the page; ssl:apply gates requesting / renewing /
 * uploading a certificate; ssl:settings gates the auto-renew /
 * force-HTTPS / HSTS toggles. A section the user may not use is
 * hidden entirely — never a disabled teaser.
 *
 * API contract (backend, parallel round): base /ssl —
 *   GET  /ssl/status       {domain, sans, issuer, not_before, not_after,
 *                           days_left, expired, type, auto_renew,
 *                           force_https, hsts}
 *   POST /ssl/letsencrypt  {email}
 *   POST /ssl/renew
 *   POST /ssl/custom       {cert_pem, key_pem, chain_pem}
 *   PUT  /ssl/settings     {auto_renew, force_https, hsts}
 *   audit: /audit-logs?scope=ssl (the shared PageAuditLogs pattern)
 * type: "letsencrypt" | "custom" | "self_signed" | "none".
 * The private key is only ever sent, never read back or rendered.
 */

function Switch({checked, onChange, disabled, label}) {
    return (
        <button type="button" role="switch" aria-checked={!!checked} aria-label={label}
            className={`ssl-switch${checked ? " on" : ""}`} disabled={disabled}
            onClick={() => onChange(!checked)}>
            <span className="ssl-switch-knob" />
        </button>
    );
}

function Ssl() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();

    const canApply = hasPermission("ssl:apply");
    const canSettings = hasPermission("ssl:settings");

    const [tab, setTab] = useState("certificate");
    const [status, setStatus] = useState(null);
    const [loading, setLoading] = useState(true);
    const [forbidden, setForbidden] = useState(false);
    const [busy, setBusy] = useState(false);
    const [applyOpen, setApplyOpen] = useState(false);
    const [applyEmail, setApplyEmail] = useState("");
    const [applyError, setApplyError] = useState(null);
    const [applying, setApplying] = useState(false);
    const [renewOpen, setRenewOpen] = useState(false);
    const [renewing, setRenewing] = useState(false);
    const [uploadOpen, setUploadOpen] = useState(false);
    const [certPem, setCertPem] = useState("");
    const [keyPem, setKeyPem] = useState("");
    const [chainPem, setChainPem] = useState("");
    const [uploadError, setUploadError] = useState(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await get("/ssl/status");
            setStatus(res || {});
            setForbidden(false);
        } catch (err) {
            if (err && err.status === 403) setForbidden(true);
            else toast.error(err.message || t("common.failedFetch"));
            setStatus(null);
        } finally {
            setLoading(false);
        }
    }, [t, toast]);

    useEffect(() => { load(); }, [load]);

    const type = status && status.type ? String(status.type).toLowerCase() : "none";
    const hasCert = type !== "none" && type !== "";
    const expired = !!(status && status.expired);
    const daysLeft = status && status.days_left != null ? Number(status.days_left) : null;
    const expiringSoon = hasCert && !expired && daysLeft != null && daysLeft < 30;

    const typeLabel = type === "letsencrypt" || type === "lets_encrypt" || type === "le"
        ? t("ssl.typeLetsEncrypt")
        : type === "custom" ? t("ssl.typeCustom")
        : type === "self_signed" || type === "self-signed" ? t("ssl.typeSelfSigned")
        : t("ssl.typeNone");

    const submitApply = async (e) => {
        e.preventDefault();
        setApplyError(null);
        const email = applyEmail.trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setApplyError(t("ssl.errEmail"));
            return;
        }
        setApplying(true);
        try {
            await post("/ssl/letsencrypt", {email: email || null});
            toast.success(t("ssl.applySuccess"));
            setApplyOpen(false);
            await load();
        } catch (err) {
            setApplyError(err.message || t("common.error"));
        } finally {
            setApplying(false);
        }
    };

    const renew = async () => {
        setRenewing(true);
        try {
            await post("/ssl/renew", {});
            toast.success(t("ssl.renewed"));
            await load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setRenewing(false);
        }
    };

    const readFileInto = (setter) => (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => setter(String(reader.result || ""));
        reader.readAsText(file);
        e.target.value = "";
    };

    const submitCustom = async (e) => {
        e.preventDefault();
        setUploadError(null);
        if (!certPem.includes("-----BEGIN CERTIFICATE-----")) {
            setUploadError(t("ssl.errCertPem"));
            return;
        }
        if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyPem)) {
            setUploadError(t("ssl.errKeyPem"));
            return;
        }
        if (chainPem.trim() && !chainPem.includes("-----BEGIN CERTIFICATE-----")) {
            setUploadError(t("ssl.errChainPem"));
            return;
        }
        setBusy(true);
        try {
            await post("/ssl/custom", {
                cert_pem: certPem.trim(),
                key_pem: keyPem.trim(),
                chain_pem: chainPem.trim() || null,
            });
            toast.success(t("ssl.customUploaded"));
            setUploadOpen(false);
            setCertPem("");
            setKeyPem("");
            setChainPem("");
            await load();
        } catch (err) {
            setUploadError(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    // Settings toggles save immediately; a failed save reloads the
    // server truth instead of leaving a switch showing a state the
    // server never accepted.
    const toggleSetting = async (patch) => {
        const next = {
            auto_renew: !!status.auto_renew,
            force_https: !!status.force_https,
            hsts: !!status.hsts,
            ...patch,
        };
        setStatus((s) => ({...s, ...next}));
        setBusy(true);
        try {
            await put("/ssl/settings", next);
            toast.success(t("ssl.settingsSaved"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
            await load();
        } finally {
            setBusy(false);
        }
    };

    if (forbidden) {
        return (
            <div className="ssl-container page-enter">
                <h1 className="gradient-text">{t("ssl.title")}</h1>
                <EmptyState title={t("errors.forbidden")} />
            </div>
        );
    }

    const sans = status && Array.isArray(status.sans) ? status.sans : [];

    return (
        <div className="ssl-container page-enter">
            <h1 className="gradient-text">{t("ssl.title")}</h1>

            <nav className="glass-card ssl-tabs" role="tablist" aria-label={t("ssl.title")}>
                <button type="button" role="tab" aria-selected={tab === "certificate"}
                    className={tab === "certificate" ? "active" : ""}
                    onClick={() => setTab("certificate")}>
                    {t("ssl.tabCertificate")}
                </button>
                <button type="button" role="tab" aria-selected={tab === "audit"}
                    className={tab === "audit" ? "active" : ""}
                    onClick={() => setTab("audit")}>
                    {t("ssl.tabAudit")}
                </button>
            </nav>

            {tab === "certificate" && (
                <>
                    <section className="glass-card ssl-card" aria-label={t("ssl.statusTitle")}>
                        <div className="ssl-card-head">
                            <h2>{t("ssl.statusTitle")}</h2>
                            {hasCert && (
                                <span className={`badge ${expired ? "badge-danger" : expiringSoon ? "badge-warning" : "badge-success"}`}>
                                    {typeLabel}
                                </span>
                            )}
                            {expired && <span className="badge badge-danger">{t("ssl.expired")}</span>}
                        </div>
                        {loading ? (
                            <p className="ssl-hint">{t("common.loading")}</p>
                        ) : !hasCert ? (
                            <p className="ssl-hint" role="alert">{t("ssl.noCertHint")}</p>
                        ) : (
                            <>
                                <div className="ssl-status-grid">
                                    {status.domain && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.domain")}</span>
                                            <span className="ssl-stat-value" dir="ltr">{status.domain}</span>
                                        </div>
                                    )}
                                    {sans.length > 0 && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.sans")}</span>
                                            <span className="ssl-stat-value" dir="ltr">{sans.join(", ")}</span>
                                        </div>
                                    )}
                                    <div>
                                        <span className="ssl-stat-label">{t("ssl.type")}</span>
                                        <span className="ssl-stat-value">{typeLabel}</span>
                                    </div>
                                    {status.issuer && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.issuer")}</span>
                                            <span className="ssl-stat-value" dir="ltr">{status.issuer}</span>
                                        </div>
                                    )}
                                    {status.not_before && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.issuedAt")}</span>
                                            <span className="ssl-stat-value">
                                                {formatDateInSystem(status.not_before, calendarSystem, lang)}
                                            </span>
                                        </div>
                                    )}
                                    {status.not_after && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.expiry")}</span>
                                            <span className="ssl-stat-value">
                                                {formatDateInSystem(status.not_after, calendarSystem, lang)}
                                            </span>
                                        </div>
                                    )}
                                    {daysLeft != null && (
                                        <div>
                                            <span className="ssl-stat-label">{t("ssl.daysLeft")}</span>
                                            <span className={`ssl-stat-value${expired ? " ssl-days-expired" : expiringSoon ? " ssl-days-warning" : ""}`}>
                                                {formatNumber(daysLeft, lang)}
                                            </span>
                                        </div>
                                    )}
                                </div>
                                {expired && <p className="ssl-hint ssl-expired-hint" role="alert">{t("ssl.expiredHint")}</p>}
                                {expiringSoon && <p className="ssl-hint ssl-warning-hint" role="alert">{t("ssl.expiringSoonHint")}</p>}
                            </>
                        )}
                        {renewing && <p className="ssl-hint" role="status">{t("ssl.renewProgress")}</p>}
                        {canApply && !loading && (
                            <div className="ssl-actions">
                                <button type="button" disabled={busy || renewing}
                                    onClick={() => { setApplyError(null); setApplyOpen(true); }}>
                                    {t("ssl.applyLetsEncrypt")}
                                </button>
                                {hasCert && (
                                    <button type="button" className="btn-ghost" disabled={busy || renewing}
                                        onClick={() => setRenewOpen(true)}>
                                        {t("ssl.renewNow")}
                                    </button>
                                )}
                                <button type="button" className="btn-ghost" disabled={busy || renewing}
                                    onClick={() => { setUploadError(null); setUploadOpen(true); }}>
                                    {t("ssl.uploadCustom")}
                                </button>
                            </div>
                        )}
                    </section>

                    {canSettings && !loading && status && (
                        <section className="glass-card ssl-card" aria-label={t("ssl.settingsTitle")}>
                            <h2>{t("ssl.settingsTitle")}</h2>
                            <div className="ssl-toggle-row">
                                <Switch checked={!!status.auto_renew} disabled={busy}
                                    label={t("ssl.autoRenew")}
                                    onChange={(enabled) => toggleSetting({auto_renew: enabled})} />
                                <span>{t("ssl.autoRenew")}</span>
                            </div>
                            <p className="ssl-hint">{t("ssl.autoRenewHint")}</p>
                            <div className="ssl-toggle-row">
                                <Switch checked={!!status.force_https} disabled={busy}
                                    label={t("ssl.forceHttps")}
                                    onChange={(enabled) => toggleSetting({force_https: enabled})} />
                                <span>{t("ssl.forceHttps")}</span>
                            </div>
                            <p className="ssl-hint">{t("ssl.forceHttpsHint")}</p>
                            <div className="ssl-toggle-row">
                                <Switch checked={!!status.hsts} disabled={busy}
                                    label={t("ssl.hsts")}
                                    onChange={(enabled) => toggleSetting({hsts: enabled})} />
                                <span>{t("ssl.hsts")}</span>
                            </div>
                            <p className="ssl-hint">{t("ssl.hstsHint")}</p>
                        </section>
                    )}
                </>
            )}
            {tab === "audit" && <PageAuditLogs scope="ssl" />}

            {/* Let's Encrypt request popup */}
            <Modal open={applyOpen} title={t("ssl.applyLetsEncrypt")}
                onClose={() => { if (!applying) setApplyOpen(false); }}>
                <form className="ssl-form" onSubmit={submitApply}>
                    <p className="ssl-hint">{t("ssl.applyHint")}</p>
                    <label>
                        {t("ssl.emailOptional")}
                        <input type="email" dir="ltr" autoComplete="email"
                            value={applyEmail} disabled={applying}
                            onChange={(e) => setApplyEmail(e.target.value)} />
                        <span className="ssl-hint">{t("ssl.emailHint")}</span>
                    </label>
                    {applying && <p className="ssl-hint" role="status">{t("ssl.applyProgress")}</p>}
                    {applyError && <p className="ssl-form-error" role="alert">{applyError}</p>}
                    <div className="form-row">
                        <button type="submit" disabled={applying}>{t("ssl.applySubmit")}</button>
                        <button type="button" className="btn-ghost" disabled={applying}
                            onClick={() => setApplyOpen(false)}>
                            {t("common.cancel")}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Custom certificate upload popup */}
            <Modal open={uploadOpen} title={t("ssl.uploadCustom")} wide
                onClose={() => setUploadOpen(false)}>
                <form className="ssl-form" onSubmit={submitCustom}>
                    <label>
                        {t("ssl.certPem")}
                        <textarea className="ssl-pem" dir="ltr" rows={6} spellCheck={false}
                            placeholder={t("ssl.certPlaceholder")}
                            value={certPem} onChange={(e) => setCertPem(e.target.value)} />
                    </label>
                    <label className="ssl-file-label">
                        <span className="btn-ghost ssl-file-btn">{t("ssl.chooseFile")}</span>
                        <input type="file" accept=".pem,.crt,.cer,.txt" hidden onChange={readFileInto(setCertPem)} />
                    </label>
                    <label>
                        {t("ssl.keyPem")}
                        <textarea className="ssl-pem" dir="ltr" rows={6} spellCheck={false}
                            placeholder={t("ssl.keyPlaceholder")}
                            value={keyPem} onChange={(e) => setKeyPem(e.target.value)} />
                        <span className="ssl-hint">{t("ssl.keyHint")}</span>
                    </label>
                    <label className="ssl-file-label">
                        <span className="btn-ghost ssl-file-btn">{t("ssl.chooseFile")}</span>
                        <input type="file" accept=".pem,.key,.txt" hidden onChange={readFileInto(setKeyPem)} />
                    </label>
                    <label>
                        {t("ssl.chainPem")}
                        <textarea className="ssl-pem" dir="ltr" rows={4} spellCheck={false}
                            placeholder={t("ssl.chainPlaceholder")}
                            value={chainPem} onChange={(e) => setChainPem(e.target.value)} />
                    </label>
                    <label className="ssl-file-label">
                        <span className="btn-ghost ssl-file-btn">{t("ssl.chooseFile")}</span>
                        <input type="file" accept=".pem,.crt,.cer,.txt" hidden onChange={readFileInto(setChainPem)} />
                    </label>
                    {uploadError && <p className="ssl-form-error" role="alert">{uploadError}</p>}
                    <div className="form-row">
                        <button type="submit" disabled={busy}>{t("ssl.uploadCustom")}</button>
                        <button type="button" className="btn-ghost" onClick={() => setUploadOpen(false)}>
                            {t("common.cancel")}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={renewOpen}
                danger={false}
                title={t("ssl.renewNow")}
                message={t("ssl.renewConfirm")}
                confirmLabel={t("ssl.renewNow")}
                onConfirm={() => { setRenewOpen(false); renew(); }}
                onCancel={() => setRenewOpen(false)}
            />
        </div>
    );
}

export default Ssl;
