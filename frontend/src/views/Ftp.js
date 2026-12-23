"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, post, put, del} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {formatDateInSystem, formatDateTimeInSystem, formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import CopyButton from "../components/CopyButton";
import EmptyState from "../components/EmptyState";
import Pagination from "../components/Pagination";
import PageAuditLogs from "../components/PageAuditLogs";
import {TableSkeleton} from "../components/Skeleton";
import {Eye, EyeOff, Plus} from "lucide-react";
import "./ftp/ftp.css";
import "../styles/PageAuditLogs.css";

/**
 * FTP page (FTP round + FTPS): aaPanel-style FTP management in the
 * Control Center. Tabs: Overview (service status card + FTP accounts
 * table), Server Settings (port / passive range / max clients + the
 * SSL/FTPS section), Logs (FTP login/transfer log) and the per-page
 * Activity Log. Permission model (server-enforced too): ftp:read
 * opens the page; ftp:create / ftp:update / ftp:delete gate the
 * account buttons; ftp:service gates the service buttons and the
 * whole settings tab; ftp:logs gates the logs tab. A section the
 * user may not use is hidden entirely — never a disabled teaser.
 *
 * API contract (backend, parallel round): base /ftp —
 *   GET    /ftp/status            {installed, running, status, version, port, accounts_count}
 *   POST   /ftp/service/{start|stop|restart}
 *   GET    /ftp/accounts          {accounts: [...]} (bare array tolerated)
 *   POST   /ftp/accounts          {username, password, home_dir, quota_mb, bandwidth_kbps, enabled}
 *   PUT    /ftp/accounts/{username} {home_dir, quota_mb, bandwidth_kbps, enabled}
 *   POST   /ftp/accounts/{username}/password {password}
 *   DELETE /ftp/accounts/{username}
 *   GET/PUT /ftp/settings         {port, passive_min_port, passive_max_port, max_clients, ftps_enabled, force_tls}
 *   GET    /ftp/logs?page=&per_page=&search=  {items, total}
 *   GET    /ftp/ssl               {enabled, force_tls, source, issuer, subject, not_after, days_left, expired, letsencrypt_available}
 *   POST   /ftp/ssl/custom        {cert_pem, key_pem}
 *   POST   /ftp/ssl/use-letsencrypt
 *   DELETE /ftp/ssl/custom
 *   audit: /audit-logs?scope=ftp (the shared PageAuditLogs pattern)
 * quota_mb / bandwidth_kbps null = unlimited. The private key is
 * only ever sent, never read back or rendered.
 */

const USERNAME_RE = /^[A-Za-z0-9._-]+$/;

// Structured service-failure errors (error_key + journal tail) get a
// translated message with the real pure-ftpd log lines appended.
function ftpErrorText(err, t) {
    const d = err && err.detail;
    if (d && d.error_key === "ftp_service_failed") {
        const head = t(d.rolled_back ? "ftp.errServiceFailed" : "ftp.errServiceFailedNoRollback");
        const tail = Array.isArray(d.journal) ? d.journal.slice(-5).join("\n") : "";
        return tail ? `${head}\n${tail}` : head;
    }
    return (err && err.message) || t("common.error");
}

function serviceState(status) {
    if (!status) return null;
    const raw = String(status.status || "").toLowerCase();
    if (raw === "not_installed" || raw === "not-installed" || status.installed === false) return "not_installed";
    if (raw === "running" || status.running === true) return "running";
    if (raw === "stopped" || status.running === false) return "stopped";
    return status.installed ? "stopped" : "not_installed";
}

function accountHome(account) {
    return account.home_dir || account.home || "";
}

function generatePassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%*-_";
    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

/** Password field with show/hide + generate (add / reset popups). */
function PasswordField({value, onChange, label, t, autoFocus}) {
    const [visible, setVisible] = useState(false);
    return (
        <label>
            {label}
            <span className="ftp-password-row">
                <input
                    type={visible ? "text" : "password"}
                    dir="ltr"
                    autoComplete="new-password"
                    autoFocus={!!autoFocus}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                />
                <button type="button" className="btn-ghost ftp-icon-btn"
                    aria-label={visible ? t("ftp.hidePassword") : t("ftp.showPassword")}
                    title={visible ? t("ftp.hidePassword") : t("ftp.showPassword")}
                    onClick={() => setVisible((v) => !v)}>
                    {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
                <button type="button" className="btn-ghost" onClick={() => { onChange(generatePassword()); setVisible(true); }}>
                    {t("ftp.generatePassword")}
                </button>
            </span>
        </label>
    );
}

/** On/off switch (cron/WAF pattern), own class so ftp.css is standalone. */
function Switch({checked, onChange, disabled, label}) {
    return (
        <button type="button" role="switch" aria-checked={!!checked} aria-label={label}
            className={`ftp-switch${checked ? " on" : ""}`} disabled={disabled}
            onClick={() => onChange(!checked)}>
            <span className="ftp-switch-knob" />
        </button>
    );
}

const emptyAccountForm = () => ({
    username: "", password: "", home_dir: "", quota_mb: "", bandwidth_kbps: "", enabled: true,
});

function Ftp() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();

    const canCreate = hasPermission("ftp:create");
    const canUpdate = hasPermission("ftp:update");
    const canDelete = hasPermission("ftp:delete");
    const canService = hasPermission("ftp:service");
    const canLogs = hasPermission("ftp:logs");

    const [tab, setTab] = useState("overview");
    const [status, setStatus] = useState(null);
    const [statusLoading, setStatusLoading] = useState(true);
    const [forbidden, setForbidden] = useState(false);
    const [accounts, setAccounts] = useState([]);
    const [accountsLoading, setAccountsLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [busy, setBusy] = useState(false);
    const [pendingService, setPendingService] = useState(null); // start|stop|restart
    const [accountForm, setAccountForm] = useState(null); // {mode: add|edit, ...}
    const [resetTarget, setResetTarget] = useState(null);
    const [resetPassword, setResetPassword] = useState("");
    const [pendingDelete, setPendingDelete] = useState(null);
    const [connectionTarget, setConnectionTarget] = useState(null);
    const seqRef = useRef(0);

    const state = serviceState(status);
    const notInstalled = state === "not_installed";

    const loadStatus = useCallback(async () => {
        try {
            const res = await get("/ftp/status");
            setStatus(res || {});
            setForbidden(false);
            return res;
        } catch (err) {
            if (err && err.status === 403) setForbidden(true);
            else toast.error(ftpErrorText(err, t));
            setStatus(null);
            return null;
        } finally {
            setStatusLoading(false);
        }
    }, [t, toast]);

    const loadAccounts = useCallback(async () => {
        const seq = ++seqRef.current;
        setAccountsLoading(true);
        try {
            const res = await get("/ftp/accounts");
            if (seq !== seqRef.current) return;
            const list = Array.isArray(res) ? res : (res && (res.accounts || res.items)) || [];
            setAccounts(list);
        } catch (err) {
            if (seq !== seqRef.current) return;
            if (err && err.status === 403) setForbidden(true);
            else toast.error(ftpErrorText(err, t));
            setAccounts([]);
        } finally {
            if (seq === seqRef.current) setAccountsLoading(false);
        }
    }, [t, toast]);

    useEffect(() => { loadStatus(); loadAccounts(); }, [loadStatus, loadAccounts]);

    const reloadAll = useCallback(async () => {
        await Promise.all([loadStatus(), loadAccounts()]);
    }, [loadStatus, loadAccounts]);

    const runService = async (action) => {
        setBusy(true);
        try {
            await post(`/ftp/service/${action}`, {});
            toast.success(t(action === "start" ? "ftp.serviceStarted"
                : action === "stop" ? "ftp.serviceStopped" : "ftp.serviceRestarted"));
            await loadStatus();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const filteredAccounts = useMemo(() => {
        const needle = search.trim().toLowerCase();
        if (!needle) return accounts;
        return accounts.filter((a) =>
            (a.username || "").toLowerCase().includes(needle)
            || accountHome(a).toLowerCase().includes(needle));
    }, [accounts, search]);

    const openAdd = () => setAccountForm({mode: "add", ...emptyAccountForm()});
    const openEdit = (account) => setAccountForm({
        mode: "edit",
        username: account.username || "",
        password: "",
        home_dir: accountHome(account),
        quota_mb: !account.quota_mb ? "" : String(account.quota_mb),
        bandwidth_kbps: !account.bandwidth_kbps ? "" : String(account.bandwidth_kbps),
        enabled: account.enabled !== false,
    });
    const patchForm = (patch) => setAccountForm((f) => ({...f, ...patch}));

    const optionalPositiveInt = (value) => {
        if (String(value).trim() === "") return null;
        const n = Number(value);
        return Number.isInteger(n) && n > 0 ? n : undefined; // undefined = invalid
    };

    const submitAccount = async (e) => {
        e.preventDefault();
        const form = accountForm;
        if (form.mode === "add" && !USERNAME_RE.test(form.username.trim())) {
            toast.error(t("ftp.errUsername"));
            return;
        }
        if (form.mode === "add" && form.password.length < 8) {
            toast.error(t("ftp.errPassword"));
            return;
        }
        const home = form.home_dir.trim();
        if (home && !home.startsWith("/")) {
            toast.error(t("ftp.errHomeDir"));
            return;
        }
        const quota = optionalPositiveInt(form.quota_mb);
        if (quota === undefined) { toast.error(t("ftp.errQuota")); return; }
        const bandwidth = optionalPositiveInt(form.bandwidth_kbps);
        if (bandwidth === undefined) { toast.error(t("ftp.errBandwidth")); return; }
        const payload = {
            home_dir: home || null,
            quota_mb: quota,
            bandwidth_kbps: bandwidth,
            enabled: !!form.enabled,
        };
        setBusy(true);
        try {
            if (form.mode === "add") {
                await post("/ftp/accounts", {...payload, username: form.username.trim(), password: form.password});
                toast.success(t("ftp.accountAdded"));
            } else {
                await put(`/ftp/accounts/${encodeURIComponent(form.username)}`, payload);
                toast.success(t("ftp.accountUpdated"));
            }
            setAccountForm(null);
            await reloadAll();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const submitResetPassword = async (e) => {
        e.preventDefault();
        if (resetPassword.length < 8) {
            toast.error(t("ftp.errPassword"));
            return;
        }
        setBusy(true);
        try {
            await post(`/ftp/accounts/${encodeURIComponent(resetTarget.username)}/password`, {password: resetPassword});
            toast.success(t("ftp.passwordReset"));
            setResetTarget(null);
            setResetPassword("");
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const toggleEnabled = async (account, enabled) => {
        setBusy(true);
        try {
            await put(`/ftp/accounts/${encodeURIComponent(account.username)}`, {
                home_dir: accountHome(account) || null,
                quota_mb: account.quota_mb == null ? null : Number(account.quota_mb),
                bandwidth_kbps: account.bandwidth_kbps == null ? null : Number(account.bandwidth_kbps),
                enabled,
            });
            toast.success(t(enabled ? "ftp.accountEnabled" : "ftp.accountDisabled"));
            await loadAccounts();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const deleteAccount = async (account) => {
        setBusy(true);
        try {
            await del(`/ftp/accounts/${encodeURIComponent(account.username)}`);
            toast.success(t("ftp.accountDeleted"));
            await reloadAll();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const tabs = [
        ["overview", "ftp.tabOverview", true],
        ["settings", "ftp.tabSettings", canService],
        ["logs", "ftp.tabLogs", canLogs],
        ["audit", "ftp.tabAudit", true],
    ].filter(([, , show]) => show);

    const statusBadge = state === "running"
        ? <span className="badge badge-success">{t("ftp.statusRunning")}</span>
        : state === "stopped"
            ? <span className="badge badge-danger">{t("ftp.statusStopped")}</span>
            : state === "not_installed"
                ? <span className="badge badge-warning">{t("ftp.statusNotInstalled")}</span>
                : null;

    const quotaText = (account) => (!account.quota_mb
        ? t("ftp.unlimited")
        : `${formatNumber(account.quota_mb, lang)} MB`);
    const bandwidthText = (account) => (!account.bandwidth_kbps
        ? t("ftp.unlimited")
        : `${formatNumber(account.bandwidth_kbps, lang)} KB/s`);

    const host = typeof window !== "undefined" ? window.location.hostname : "";
    const connectionPort = (status && status.port) || 21;

    if (forbidden) {
        return (
            <div className="ftp-container page-enter">
                <h1 className="gradient-text">{t("ftp.title")}</h1>
                <EmptyState title={t("errors.forbidden")} />
            </div>
        );
    }

    return (
        <div className="ftp-container page-enter">
            <h1 className="gradient-text">{t("ftp.title")}</h1>

            <nav className="glass-card ftp-tabs" role="tablist" aria-label={t("ftp.title")}>
                {tabs.map(([value, key]) => (
                    <button key={value} type="button" role="tab" aria-selected={tab === value}
                        className={tab === value ? "active" : ""}
                        onClick={() => setTab(value)}>
                        {t(key)}
                    </button>
                ))}
            </nav>

            {tab === "overview" && (
                <>
                    <section className="glass-card ftp-card" aria-label={t("ftp.serviceTitle")}>
                        <div className="ftp-card-head">
                            <h2>{t("ftp.serviceTitle")}</h2>
                            {statusBadge}
                        </div>
                        {statusLoading ? (
                            <p className="ftp-hint">{t("common.loading")}</p>
                        ) : notInstalled ? (
                            <p className="ftp-hint ftp-not-installed" role="alert">{t("ftp.notInstalledHint")}</p>
                        ) : (
                            <div className="ftp-status-grid">
                                <div>
                                    <span className="ftp-stat-label">{t("ftp.version")}</span>
                                    <span className="ftp-stat-value" dir="ltr">{(status && status.version) || "—"}</span>
                                </div>
                                <div>
                                    <span className="ftp-stat-label">{t("ftp.port")}</span>
                                    <span className="ftp-stat-value">{formatNumber(connectionPort, lang)}</span>
                                </div>
                                <div>
                                    <span className="ftp-stat-label">{t("ftp.accountsCount")}</span>
                                    <span className="ftp-stat-value">
                                        {formatNumber(status && status.accounts_count != null ? status.accounts_count : accounts.length, lang)}
                                    </span>
                                </div>
                            </div>
                        )}
                        {canService && !notInstalled && !statusLoading && (
                            <div className="ftp-service-actions">
                                {state !== "running" && (
                                    <button type="button" disabled={busy} onClick={() => setPendingService("start")}>
                                        {t("ftp.serviceStart")}
                                    </button>
                                )}
                                {state === "running" && (
                                    <>
                                        <button type="button" className="btn-danger" disabled={busy}
                                            onClick={() => setPendingService("stop")}>
                                            {t("ftp.serviceStop")}
                                        </button>
                                        <button type="button" className="btn-ghost" disabled={busy}
                                            onClick={() => setPendingService("restart")}>
                                            {t("ftp.serviceRestart")}
                                        </button>
                                    </>
                                )}
                            </div>
                        )}
                    </section>

                    {!notInstalled && (
                        <section className="glass-card ftp-card" aria-label={t("ftp.accountsTitle")}>
                            <div className="ftp-card-head">
                                <h2>{t("ftp.accountsTitle")}</h2>
                                {canCreate && (
                                    <button type="button" onClick={openAdd}><Plus size={16} />{t("ftp.addAccount")}</button>
                                )}
                            </div>
                            <div className="ftp-toolbar">
                                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="text" className="ftp-search" placeholder={t("ftp.searchPlaceholder")}
                                    value={search} onChange={(e) => setSearch(e.target.value)} />
                            </div>
                            {accountsLoading ? (
                                <TableSkeleton rows={4} />
                            ) : filteredAccounts.length === 0 ? (
                                <EmptyState title={t("ftp.noAccounts")} text={search ? t("common.noResults") : t("ftp.noAccountsHint")}
                                    actionLabel={!search && canCreate ? t("ftp.addAccount") : undefined}
                                    onAction={!search && canCreate ? openAdd : undefined} />
                            ) : (
                                <div className="ftp-table-wrap">
                                    <table className="ftp-table">
                                        <thead>
                                            <tr>
                                                <th>{t("ftp.username")}</th>
                                                <th>{t("ftp.homeDir")}</th>
                                                <th>{t("ftp.quota")}</th>
                                                <th>{t("ftp.bandwidth")}</th>
                                                <th>{t("common.status")}</th>
                                                <th>{t("ftp.createdAt")}</th>
                                                <th>{t("common.actions")}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredAccounts.map((account) => (
                                                <tr key={account.username}>
                                                    <td className="ftp-username" dir="ltr">{account.username}</td>
                                                    <td><span className="ftp-mono" dir="ltr" title={accountHome(account)}>{accountHome(account) || "—"}</span></td>
                                                    <td className="ftp-nowrap">{quotaText(account)}</td>
                                                    <td className="ftp-nowrap">{bandwidthText(account)}</td>
                                                    <td>
                                                        <span className="ftp-status-cell">
                                                            <span className={`badge ${account.enabled !== false ? "badge-success" : "badge-danger"}`}>
                                                                {account.enabled !== false ? t("ftp.enabled") : t("ftp.disabled")}
                                                            </span>
                                                            {canUpdate && (
                                                                <Switch checked={account.enabled !== false} disabled={busy}
                                                                    label={`${t("ftp.enabled")} — ${account.username}`}
                                                                    onChange={(enabled) => toggleEnabled(account, enabled)} />
                                                            )}
                                                        </span>
                                                    </td>
                                                    <td className="ftp-nowrap">
                                                        {account.created_at ? formatDateTimeInSystem(account.created_at, calendarSystem, lang) : "—"}
                                                    </td>
                                                    <td>
                                                        <span className="ftp-row-actions">
                                                            <button type="button" className="ftp-link-btn"
                                                                onClick={() => setConnectionTarget(account)}>
                                                                {t("ftp.connectionInfo")}
                                                            </button>
                                                            {canUpdate && (
                                                                <button type="button" className="ftp-link-btn" onClick={() => openEdit(account)}>
                                                                    {t("common.edit")}
                                                                </button>
                                                            )}
                                                            {canUpdate && (
                                                                <button type="button" className="ftp-link-btn"
                                                                    onClick={() => { setResetTarget(account); setResetPassword(""); }}>
                                                                    {t("ftp.resetPassword")}
                                                                </button>
                                                            )}
                                                            {canDelete && (
                                                                <button type="button" className="ftp-link-btn danger"
                                                                    onClick={() => setPendingDelete(account)}>
                                                                    {t("common.delete")}
                                                                </button>
                                                            )}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </section>
                    )}
                </>
            )}

            {tab === "settings" && canService && (
                <FtpSettings t={t} lang={lang} calendarSystem={calendarSystem} toast={toast}
                    notInstalled={notInstalled} onSaved={loadStatus} />
            )}
            {tab === "logs" && canLogs && (
                <FtpLogs t={t} lang={lang} calendarSystem={calendarSystem} toast={toast} />
            )}
            {tab === "audit" && <PageAuditLogs scope="ftp" />}

            {/* Add / edit account popup */}
            <Modal open={!!accountForm}
                title={accountForm && accountForm.mode === "edit" ? t("ftp.editAccount") : t("ftp.addAccount")}
                onClose={() => setAccountForm(null)}>
                {accountForm && (
                    <form className="ftp-form" onSubmit={submitAccount}>
                        <label>
                            {t("ftp.username")}
                            <input type="text" dir="ltr" autoComplete="off"
                                value={accountForm.username}
                                disabled={accountForm.mode === "edit"}
                                onChange={(e) => patchForm({username: e.target.value})} />
                        </label>
                        {accountForm.mode === "add" && (
                            <PasswordField t={t} label={t("ftp.password")} value={accountForm.password}
                                onChange={(password) => patchForm({password})} />
                        )}
                        <label>
                            {t("ftp.homeDir")}
                            <input type="text" dir="ltr" autoComplete="off" placeholder="/home/ftp/username"
                                value={accountForm.home_dir}
                                onChange={(e) => patchForm({home_dir: e.target.value})} />
                            <span className="ftp-hint">{t("ftp.homeDirHint")}</span>
                        </label>
                        <div className="ftp-form-grid">
                            <label>
                                {t("ftp.quotaMb")}
                                <input type="number" min="1" step="1" dir="ltr" inputMode="numeric"
                                    value={accountForm.quota_mb}
                                    onChange={(e) => patchForm({quota_mb: e.target.value})} />
                                <span className="ftp-hint">{t("ftp.unlimitedHint")}</span>
                            </label>
                            <label>
                                {t("ftp.bandwidthKbps")}
                                <input type="number" min="1" step="1" dir="ltr" inputMode="numeric"
                                    value={accountForm.bandwidth_kbps}
                                    onChange={(e) => patchForm({bandwidth_kbps: e.target.value})} />
                                <span className="ftp-hint">{t("ftp.unlimitedHint")}</span>
                            </label>
                        </div>
                        <div className="ftp-enabled-row">
                            <Switch checked={accountForm.enabled} label={t("ftp.enabled")}
                                onChange={(enabled) => patchForm({enabled})} />
                            <span>{accountForm.enabled ? t("ftp.enabled") : t("ftp.disabled")}</span>
                        </div>
                        <div className="form-row">
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost" onClick={() => setAccountForm(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Reset password popup */}
            <Modal open={!!resetTarget} title={t("ftp.resetPassword")} onClose={() => setResetTarget(null)}>
                {resetTarget && (
                    <form className="ftp-form" onSubmit={submitResetPassword}>
                        <p className="ftp-hint">
                            {t("ftp.username")}: <span dir="ltr">{resetTarget.username}</span>
                        </p>
                        <PasswordField t={t} label={t("ftp.newPassword")} value={resetPassword}
                            onChange={setResetPassword} autoFocus />
                        <div className="form-row">
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost" onClick={() => setResetTarget(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Connection info popup */}
            <Modal open={!!connectionTarget} title={t("ftp.connectionInfo")} onClose={() => setConnectionTarget(null)}>
                {connectionTarget && (
                    <ConnectionInfo t={t} account={connectionTarget} host={host} port={connectionPort} />
                )}
            </Modal>

            <ConfirmModal
                open={pendingService !== null}
                danger={pendingService === "stop"}
                title={pendingService ? t(`ftp.service${pendingService[0].toUpperCase()}${pendingService.slice(1)}`) : ""}
                message={pendingService ? t(`ftp.service${pendingService[0].toUpperCase()}${pendingService.slice(1)}Confirm`) : ""}
                confirmLabel={pendingService ? t(`ftp.service${pendingService[0].toUpperCase()}${pendingService.slice(1)}`) : undefined}
                onConfirm={() => { const action = pendingService; setPendingService(null); runService(action); }}
                onCancel={() => setPendingService(null)}
            />
            <ConfirmModal
                open={pendingDelete !== null}
                message={pendingDelete ? t("ftp.deleteConfirm").replace("{username}", pendingDelete.username) : ""}
                onConfirm={() => { const account = pendingDelete; setPendingDelete(null); deleteAccount(account); }}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
}

/** Connection details for one account, with copy buttons. The FTPS
 *  hint is read from GET /ftp/ssl: when FTPS is on the client must
 *  pick explicit FTP over TLS on the same port; force-TLS is called
 *  out because plain logins will simply be rejected. */
function ConnectionInfo({t, account, host, port}) {
    const [ssl, setSsl] = useState(null);
    useEffect(() => {
        let cancelled = false;
        get("/ftp/ssl").then((res) => { if (!cancelled) setSsl(res || null); }).catch(() => {});
        return () => { cancelled = true; };
    }, []);
    const url = `ftp://${account.username}@${host}:${port}/`;
    const rows = [
        [t("ftp.host"), host],
        [t("ftp.port"), String(port)],
        [t("ftp.username"), account.username],
        [t("ftp.connectionUrl"), url],
    ];
    return (
        <div className="ftp-connection">
            {rows.map(([label, value]) => (
                <div className="ftp-connection-row" key={label}>
                    <span className="ftp-stat-label">{label}</span>
                    <span className="ftp-connection-value" dir="ltr">{value}</span>
                    <CopyButton text={value} label={t("common.copy")} />
                </div>
            ))}
            <p className="ftp-hint">{t("ftp.connectionHint")}</p>
            {ssl && ssl.enabled && (
                <p className="ftp-hint ftp-ftps-hint">
                    {t("ftp.ftpsConnectionHint").replace("{port}", String(port))}
                </p>
            )}
            {ssl && ssl.enabled && ssl.force_tls && (
                <p className="ftp-hint ftp-ftps-hint" role="alert">{t("ftp.forceTlsConnectionHint")}</p>
            )}
        </div>
    );
}

/** Server settings tab (ftp:service only): port / passive range /
 *  max clients, plus the SSL/FTPS section. FTPS toggles save through
 *  PUT /ftp/settings (ftps_enabled / force_tls); the certificate
 *  itself is managed through /ftp/ssl/*. */
function FtpSettings({t, lang, calendarSystem, toast, notInstalled, onSaved}) {
    const [form, setForm] = useState(null);
    const [ssl, setSsl] = useState(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [uploadOpen, setUploadOpen] = useState(false);
    const [certPem, setCertPem] = useState("");
    const [keyPem, setKeyPem] = useState("");
    const [uploadError, setUploadError] = useState(null);
    const [deleteCustomOpen, setDeleteCustomOpen] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [settings, sslStatus] = await Promise.all([
                get("/ftp/settings"),
                get("/ftp/ssl").catch(() => null),
            ]);
            const s = settings || {};
            setForm({
                port: s.port == null ? "21" : String(s.port),
                passive_min_port: String(s.passive_min_port ?? s.passive_port_min ?? ""),
                passive_max_port: String(s.passive_max_port ?? s.passive_port_max ?? ""),
                max_clients: s.max_clients == null ? "" : String(s.max_clients),
                ftps_enabled: !!(s.ftps_enabled ?? (sslStatus && sslStatus.enabled)),
                force_tls: !!(s.force_tls ?? (sslStatus && sslStatus.force_tls)),
            });
            setSsl(sslStatus);
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setLoading(false);
        }
    }, [t, toast]);

    useEffect(() => { load(); }, [load]);

    const patch = (patchObj) => setForm((f) => ({...f, ...patchObj}));

    const saveSettings = async (next) => {
        const payload = {
            port: Number(next.port),
            passive_min_port: Number(next.passive_min_port),
            passive_max_port: Number(next.passive_max_port),
            max_clients: Number(next.max_clients),
            ftps_enabled: !!next.ftps_enabled,
            force_tls: !!(next.ftps_enabled && next.force_tls),
        };
        await put("/ftp/settings", payload);
        if (onSaved) onSaved();
    };

    const submit = async (e) => {
        e.preventDefault();
        const port = Number(form.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            toast.error(t("ftp.errPort"));
            return;
        }
        const min = Number(form.passive_min_port);
        const max = Number(form.passive_max_port);
        if (!Number.isInteger(min) || !Number.isInteger(max)
            || min < 1 || max > 65535 || min > max) {
            toast.error(t("ftp.errPassiveRange"));
            return;
        }
        const maxClients = Number(form.max_clients);
        if (!Number.isInteger(maxClients) || maxClients < 1) {
            toast.error(t("ftp.errMaxClients"));
            return;
        }
        setBusy(true);
        try {
            await saveSettings(form);
            toast.success(t("ftp.settingsSaved"));
            await load();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    // FTPS toggles save immediately (aaPanel switch behaviour); a
    // failed save reloads the server truth instead of leaving the
    // switch showing a state the server never accepted.
    const toggleFtps = async (patchObj) => {
        const next = {...form, ...patchObj};
        if (!next.ftps_enabled) next.force_tls = false;
        setForm(next);
        setBusy(true);
        try {
            await saveSettings(next);
            toast.success(t("ftp.settingsSaved"));
            const sslStatus = await get("/ftp/ssl").catch(() => null);
            if (sslStatus) setSsl(sslStatus);
        } catch (err) {
            toast.error(ftpErrorText(err, t));
            await load();
        } finally {
            setBusy(false);
        }
    };

    const useLetsEncrypt = async () => {
        setBusy(true);
        try {
            await post("/ftp/ssl/use-letsencrypt", {});
            toast.success(t("ftp.sslLetsEncryptApplied"));
            await load();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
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

    const submitCustomCert = async (e) => {
        e.preventDefault();
        setUploadError(null);
        if (!certPem.includes("-----BEGIN CERTIFICATE-----")) {
            setUploadError(t("ftp.sslErrCertPem"));
            return;
        }
        if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyPem)) {
            setUploadError(t("ftp.sslErrKeyPem"));
            return;
        }
        setBusy(true);
        try {
            await post("/ftp/ssl/custom", {cert_pem: certPem.trim(), key_pem: keyPem.trim()});
            toast.success(t("ftp.sslCustomUploaded"));
            setUploadOpen(false);
            setCertPem("");
            setKeyPem("");
            await load();
        } catch (err) {
            // Validation errors from the server stay visible in the popup.
            setUploadError(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const deleteCustomCert = async () => {
        setBusy(true);
        try {
            await del("/ftp/ssl/custom");
            toast.success(t("ftp.sslCustomDeleted"));
            await load();
        } catch (err) {
            toast.error(ftpErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    if (notInstalled) {
        return (
            <section className="glass-card ftp-card">
                <h2>{t("ftp.settingsTitle")}</h2>
                <p className="ftp-hint ftp-not-installed" role="alert">{t("ftp.notInstalledHint")}</p>
            </section>
        );
    }
    if (loading || !form) {
        return (
            <section className="glass-card ftp-card">
                <h2>{t("ftp.settingsTitle")}</h2>
                <p className="ftp-hint">{t("common.loading")}</p>
            </section>
        );
    }

    const source = ssl && ssl.source ? String(ssl.source).toLowerCase() : "none";
    const hasCert = source !== "none" && source !== "";
    const sourceLabel = source === "letsencrypt" || source === "lets_encrypt" || source === "le"
        ? t("ftp.sslSourceLetsEncrypt")
        : source === "custom" ? t("ftp.sslSourceCustom") : t("ftp.sslSourceNone");

    return (
        <>
            <section className="glass-card ftp-card" aria-label={t("ftp.settingsTitle")}>
                <h2>{t("ftp.settingsTitle")}</h2>
                <form className="ftp-form" onSubmit={submit}>
                    <div className="ftp-form-grid">
                        <label>
                            {t("ftp.port")}
                            <input type="number" min="1" max="65535" step="1" dir="ltr" inputMode="numeric"
                                value={form.port} onChange={(e) => patch({port: e.target.value})} />
                        </label>
                        <label>
                            {t("ftp.maxClients")}
                            <input type="number" min="1" step="1" dir="ltr" inputMode="numeric"
                                value={form.max_clients} onChange={(e) => patch({max_clients: e.target.value})} />
                        </label>
                        <label>
                            {t("ftp.passiveMinPort")}
                            <input type="number" min="1" max="65535" step="1" dir="ltr" inputMode="numeric"
                                value={form.passive_min_port} onChange={(e) => patch({passive_min_port: e.target.value})} />
                        </label>
                        <label>
                            {t("ftp.passiveMaxPort")}
                            <input type="number" min="1" max="65535" step="1" dir="ltr" inputMode="numeric"
                                value={form.passive_max_port} onChange={(e) => patch({passive_max_port: e.target.value})} />
                        </label>
                    </div>
                    <p className="ftp-hint">{t("ftp.settingsHint")}</p>
                    <div className="form-row">
                        <button type="submit" disabled={busy}>{t("common.save")}</button>
                    </div>
                </form>
            </section>

            <section className="glass-card ftp-card" aria-label={t("ftp.sslTitle")}>
                <div className="ftp-card-head">
                    <h2>{t("ftp.sslTitle")}</h2>
                    {ssl && ssl.expired && <span className="badge badge-danger">{t("ftp.sslExpired")}</span>}
                </div>
                <p className="ftp-hint">{t("ftp.sslHint")}</p>

                <div className="ftp-status-grid ftp-ssl-grid">
                    <div>
                        <span className="ftp-stat-label">{t("ftp.sslSource")}</span>
                        <span className="ftp-stat-value">{sourceLabel}</span>
                    </div>
                    {hasCert && ssl.issuer && (
                        <div>
                            <span className="ftp-stat-label">{t("ftp.sslIssuer")}</span>
                            <span className="ftp-stat-value" dir="ltr">{ssl.issuer}</span>
                        </div>
                    )}
                    {hasCert && ssl.subject && (
                        <div>
                            <span className="ftp-stat-label">{t("ftp.sslSubject")}</span>
                            <span className="ftp-stat-value" dir="ltr">{ssl.subject}</span>
                        </div>
                    )}
                    {hasCert && ssl.not_after && (
                        <div>
                            <span className="ftp-stat-label">{t("ftp.sslExpiry")}</span>
                            <span className="ftp-stat-value">
                                {formatDateInSystem(ssl.not_after, calendarSystem, lang)}
                            </span>
                        </div>
                    )}
                    {hasCert && ssl.days_left != null && (
                        <div>
                            <span className="ftp-stat-label">{t("ftp.sslDaysLeft")}</span>
                            <span className="ftp-stat-value">{formatNumber(ssl.days_left, lang)}</span>
                        </div>
                    )}
                </div>
                {ssl && ssl.expired && (
                    <p className="ftp-hint ftp-ssl-expired" role="alert">{t("ftp.sslExpiredHint")}</p>
                )}
                {!hasCert && <p className="ftp-hint">{t("ftp.sslNoCertHint")}</p>}

                <div className="ftp-toggle-row">
                    <Switch checked={form.ftps_enabled} disabled={busy || !hasCert}
                        label={t("ftp.sslEnable")}
                        onChange={(enabled) => toggleFtps({ftps_enabled: enabled})} />
                    <span>{t("ftp.sslEnable")}</span>
                </div>
                <div className="ftp-toggle-row">
                    <Switch checked={form.force_tls} disabled={busy || !form.ftps_enabled}
                        label={t("ftp.sslForceTls")}
                        onChange={(enabled) => toggleFtps({force_tls: enabled})} />
                    <span>{t("ftp.sslForceTls")}</span>
                </div>
                <p className="ftp-hint">{t("ftp.sslForceTlsHint")}</p>

                <div className="ftp-service-actions">
                    {ssl && ssl.letsencrypt_available && source !== "letsencrypt" && (
                        <button type="button" disabled={busy} onClick={useLetsEncrypt}>
                            {t("ftp.sslUseLetsEncrypt")}
                        </button>
                    )}
                    <button type="button" className="btn-ghost" disabled={busy}
                        onClick={() => { setUploadError(null); setUploadOpen(true); }}>
                        {t("ftp.sslUploadCustom")}
                    </button>
                    {source === "custom" && (
                        <button type="button" className="btn-danger" disabled={busy}
                            onClick={() => setDeleteCustomOpen(true)}>
                            {t("ftp.sslDeleteCustom")}
                        </button>
                    )}
                </div>
                {ssl && ssl.letsencrypt_available && (
                    <p className="ftp-hint">{t("ftp.sslUseLetsEncryptHint")}</p>
                )}
            </section>

            <Modal open={uploadOpen} title={t("ftp.sslUploadCustom")} wide
                onClose={() => setUploadOpen(false)}>
                <form className="ftp-form" onSubmit={submitCustomCert}>
                    <label>
                        {t("ftp.sslCertPem")}
                        <textarea className="ftp-pem" dir="ltr" rows={6} spellCheck={false}
                            placeholder={t("ftp.sslCertPlaceholder")}
                            value={certPem} onChange={(e) => setCertPem(e.target.value)} />
                    </label>
                    <label className="ftp-file-label">
                        <span className="btn-ghost ftp-file-btn">{t("ftp.sslChooseFile")}</span>
                        <input type="file" accept=".pem,.crt,.cer,.txt" hidden onChange={readFileInto(setCertPem)} />
                    </label>
                    <label>
                        {t("ftp.sslKeyPem")}
                        <textarea className="ftp-pem" dir="ltr" rows={6} spellCheck={false}
                            placeholder={t("ftp.sslKeyPlaceholder")}
                            value={keyPem} onChange={(e) => setKeyPem(e.target.value)} />
                        <span className="ftp-hint">{t("ftp.sslKeyHint")}</span>
                    </label>
                    <label className="ftp-file-label">
                        <span className="btn-ghost ftp-file-btn">{t("ftp.sslChooseFile")}</span>
                        <input type="file" accept=".pem,.key,.txt" hidden onChange={readFileInto(setKeyPem)} />
                    </label>
                    {uploadError && <p className="ftp-form-error" role="alert">{uploadError}</p>}
                    <div className="form-row">
                        <button type="submit" disabled={busy}>{t("ftp.sslUploadCustom")}</button>
                        <button type="button" className="btn-ghost" onClick={() => setUploadOpen(false)}>
                            {t("common.cancel")}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={deleteCustomOpen}
                message={t("ftp.sslDeleteCustomConfirm")}
                confirmLabel={t("ftp.sslDeleteCustom")}
                onConfirm={() => { setDeleteCustomOpen(false); deleteCustomCert(); }}
                onCancel={() => setDeleteCustomOpen(false)}
            />
        </>
    );
}

/** FTP login/transfer log tab (ftp:logs only), paged + searchable. */
function FtpLogs({t, lang, calendarSystem, toast}) {
    const [logs, setLogs] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [search, setSearch] = useState("");
    const [appliedSearch, setAppliedSearch] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams({page: String(page), per_page: String(pageSize)});
            if (appliedSearch) params.set("search", appliedSearch);
            const res = await get(`/ftp/logs?${params.toString()}`);
            const items = Array.isArray(res) ? res : (res && (res.items || res.logs)) || [];
            setLogs(items);
            setTotal(res && res.total != null ? res.total : items.length);
        } catch (err) {
            toast.error(ftpErrorText(err, t));
            setLogs([]);
            setTotal(0);
        } finally {
            setLoading(false);
        }
    }, [page, pageSize, appliedSearch, t, toast]);

    useEffect(() => { load(); }, [load]);

    const actionLabel = (action) => {
        const normalized = String(action || "")
            .replace(/login_failed|failed_login|login-failed/i, "loginFailed")
            .toLowerCase();
        const key = `ftp.logAction.${normalized}`;
        const label = t(key);
        return label === key ? (action || "—") : label;
    };

    return (
        <section className="glass-card ftp-card" aria-label={t("ftp.logsTitle")}>
            <h2>{t("ftp.logsTitle")}</h2>
            <form className="ftp-toolbar" onSubmit={(e) => { e.preventDefault(); setPage(1); setAppliedSearch(search.trim()); }}>
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="text" className="ftp-search" placeholder={t("ftp.logsSearchPlaceholder")}
                    value={search} onChange={(e) => setSearch(e.target.value)} />
                <button type="submit">{t("common.search")}</button>
            </form>
            {loading ? (
                <TableSkeleton rows={5} />
            ) : logs.length === 0 ? (
                <EmptyState title={t("ftp.noLogs")} text={appliedSearch ? t("common.noResults") : undefined} />
            ) : (
                <>
                    <div className="ftp-table-wrap">
                        <table className="ftp-table">
                            <thead>
                                <tr>
                                    <th>{t("ftp.logTime")}</th>
                                    <th>{t("ftp.logUser")}</th>
                                    <th>{t("ftp.logIp")}</th>
                                    <th>{t("ftp.logAction")}</th>
                                    <th>{t("ftp.logPath")}</th>
                                    <th>{t("ftp.logResult")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {logs.map((log, i) => {
                                    const failed = log.result === "failure" || log.result === "failed"
                                        || log.status === "failure" || log.status === "failed"
                                        || /fail/i.test(String(log.action || ""));
                                    const when = log.created_at || log.time || log.timestamp;
                                    return (
                                        <tr key={log.id != null ? log.id : i}>
                                            <td className="ftp-nowrap">
                                                {when ? formatDateTimeInSystem(when, calendarSystem, lang) : "—"}
                                            </td>
                                            <td dir="ltr">{log.username || log.user || "—"}</td>
                                            <td dir="ltr">{log.ip || log.client_ip || "—"}</td>
                                            <td>
                                                <span className={`badge ${failed ? "badge-danger" : "badge-accent"}`}>
                                                    {actionLabel(log.action || log.event)}
                                                </span>
                                            </td>
                                            <td>
                                                <span className="ftp-mono" dir="ltr" title={log.path || log.file || log.message || ""}>
                                                    {log.path || log.file || log.message || "—"}
                                                </span>
                                            </td>
                                            <td>
                                                <span className={`badge ${failed ? "badge-danger" : "badge-success"}`}>
                                                    {failed ? t("ftp.logFailure") : t("ftp.logSuccess")}
                                                </span>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <Pagination page={page} total={total} pageSize={pageSize}
                        onPageChange={setPage}
                        onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />
                </>
            )}
        </section>
    );
}

export default Ftp;
