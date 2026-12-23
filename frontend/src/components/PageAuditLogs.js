import React, {useState, useEffect, useCallback} from "react";
import {get, getList, del} from "../utils/api";
import {formatDateTimeInSystem} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {usePageSize} from "../utils/responsive";
import {hasPermission} from "../utils/auth";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import Pagination from "../components/Pagination";
import EmptyState from "../components/EmptyState";
import DatePicker from "../components/DatePicker";
import {TableSkeleton} from "../components/Skeleton";
import "../styles/PageAuditLogs.css";

// Persian labels for the actions the addon pages log (terminal
// included: scope=terminal, gated by terminal:use instead of a :read
// key). Any action the
// backend logs under a string not listed here renders raw — the exact
// action string, never a guessed label.
const ACTION_LABEL_KEYS = {
    "firewall.rule.create": "audit.action.firewallRuleCreate",
    "firewall.rule.update": "audit.action.firewallRuleUpdate",
    "firewall.rule.delete": "audit.action.firewallRuleDelete",
    "firewall.enable": "audit.action.firewallEnable",
    "firewall.disable": "audit.action.firewallDisable",
    "firewall.defaults.update": "audit.action.firewallDefaultsUpdate",
    "network.address.create": "audit.action.networkAddressCreate",
    "network.address.delete": "audit.action.networkAddressDelete",
    "network.interface.up": "audit.action.networkInterfaceUp",
    "network.interface.down": "audit.action.networkInterfaceDown",
    "network.interface.mtu": "audit.action.networkInterfaceMtu",
    "network.route.create": "audit.action.networkRouteCreate",
    "network.route.delete": "audit.action.networkRouteDelete",
    "network.gateway.update": "audit.action.networkGatewayUpdate",
    "database.create": "audit.action.databaseCreate",
    "database.rename": "audit.action.databaseRename",
    "database.delete": "audit.action.databaseDelete",
    "database.row.create": "audit.action.databaseRowCreate",
    "database.row.update": "audit.action.databaseRowUpdate",
    "database.row.delete": "audit.action.databaseRowDelete",
    "database.column.create": "audit.action.databaseColumnCreate",
    "database.column.update": "audit.action.databaseColumnUpdate",
    "database.column.delete": "audit.action.databaseColumnDelete",
    "database.index.create": "audit.action.databaseIndexCreate",
    "database.index.delete": "audit.action.databaseIndexDelete",
    "database.sql.run": "audit.action.databaseSqlRun",
    "database.import": "audit.action.databaseImport",
    "database.user.create": "audit.action.databaseUserCreate",
    "database.user.delete": "audit.action.databaseUserDelete",
    "terminal.session.open": "audit.action.terminalSessionStart",
    "terminal.session.close": "audit.action.terminalSessionEnd",
    "terminal.command": "audit.action.terminalCommand",
    "terminal.command.blocked": "audit.action.terminalCommandBlocked",
    "terminal.gate.verify": "audit.action.terminalVerify",
    "jibit.query": "audit.action.jibitQuery",
    "jibit.settings.update": "audit.action.jibitSettingsUpdate",
    "jibit.settings.test": "audit.action.jibitSettingsTest",
    "feature.toggle": "audit.action.featureToggle",
    "ftp.account.create": "audit.action.ftpAccountCreate",
    "ftp.account.update": "audit.action.ftpAccountUpdate",
    "ftp.account.delete": "audit.action.ftpAccountDelete",
    "ftp.account.password": "audit.action.ftpAccountPassword",
    "ftp.service.start": "audit.action.ftpServiceStart",
    "ftp.service.stop": "audit.action.ftpServiceStop",
    "ftp.service.restart": "audit.action.ftpServiceRestart",
    "ftp.settings.update": "audit.action.ftpSettingsUpdate",
    "ftp.ssl.custom_upload": "audit.action.ftpSslCustomUpload",
    "ftp.ssl.custom_delete": "audit.action.ftpSslCustomDelete",
    "ftp.ssl.letsencrypt": "audit.action.ftpSslLetsEncrypt",
    "ssl.letsencrypt": "audit.action.sslLetsEncrypt",
    "ssl.renew": "audit.action.sslRenew",
    "ssl.custom_upload": "audit.action.sslCustomUpload",
    "ssl.settings.update": "audit.action.sslSettingsUpdate",
    "files.file.create": "audit.action.filesFileCreate",
    "files.file.upload": "audit.action.filesFileUpload",
    "files.file.edit": "audit.action.filesFileEdit",
    "files.file.download": "audit.action.filesFileDownload",
    "files.folder.create": "audit.action.filesFolderCreate",
    "files.entry.rename": "audit.action.filesEntryRename",
    "files.entry.delete": "audit.action.filesEntryDelete",
};

const EMPTY_FILTERS = {q: "", actor: "", action: "", fromDate: "", toDate: "", result: "", entityId: ""};

// Field names whose value is treated as a secret and never rendered
// (see shortVal). Mirrors the backend's key redaction, extended to
// the secret shapes a logged request body can carry (passwords,
// tokens, API keys, private keys). Matching is by field NAME only —
// a secret embedded in free text cannot be recognised here; that is
// the server's job (exact-match redaction, key_redaction.py).
const SECRET_FIELD_NAMES = new Set([
    "key", "license_key", "api_key", "apikey", "password", "passwd",
    "token", "access_token", "refresh_token", "secret", "client_secret",
    "private_key", "auth", "authorization", "credential", "credentials",
]);

function parseDetails(details) {
    if (details == null) return null;
    if (typeof details === "string") {
        try { return JSON.parse(details); } catch (e) { return details; }
    }
    return details;
}

function shortVal(v, fieldName, t) {
    // Security (Reza 2026-12-13): log details are never trusted to be
    // secret-free — a details payload can carry a password, token or
    // key (e.g. a logged request body). A value under a secret-looking
    // field name renders as Hidden/پنهان, never the real value. This
    // is display-only defence in depth: the server still enforces who
    // may read the logs and redacts license keys itself
    // (backend/utils/key_redaction.py); the UI hiding here is
    // presentation, never the enforcement.
    if (fieldName && SECRET_FIELD_NAMES.has(String(fieldName).toLowerCase())) {
        return t("common.keyHidden");
    }
    if (v == null) return "-";
    if (typeof v === "object") {
        // Deep-redact before stringifying: a nested object can carry
        // a secret under its own field name (e.g. values.password).
        const s = JSON.stringify(redactSecrets(v, t));
        return s.length > 40 ? `${s.slice(0, 40)}…` : s;
    }
    const s = String(v);
    return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

// Deep copy of a details value with every secret-named field replaced
// by the Hidden label (used for one-line summaries; the popup's
// pretty-printed JSON uses the stringify replacer instead).
function redactSecrets(value, t) {
    if (Array.isArray(value)) return value.map((v) => redactSecrets(v, t));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            out[k] = SECRET_FIELD_NAMES.has(String(k).toLowerCase()) ? t("common.keyHidden") : redactSecrets(v, t);
        }
        return out;
    }
    return value;
}

// One-line "what changed" for the table: before → after for every
// changed field, else the first details entries. Never vague — the
// full entry lives in the detail popup.
function detailsSummary(details, t) {
    const d = parseDetails(details);
    if (d == null) return "-";
    if (typeof d === "string") return d.length > 80 ? `${d.slice(0, 80)}…` : d;
    if (typeof d !== "object") return String(d);
    if (d.before && d.after && typeof d.before === "object" && typeof d.after === "object") {
        const keys = [...new Set([...Object.keys(d.before), ...Object.keys(d.after)])]
            .filter((k) => JSON.stringify(d.before[k]) !== JSON.stringify(d.after[k]));
        if (keys.length === 0) return t("audit.noChangeDetail");
        return keys.slice(0, 3).map((k) => `${k}: ${shortVal(d.before[k], k, t)} → ${shortVal(d.after[k], k, t)}`).join("؛ ");
    }
    const entries = Object.entries(d).filter(([k]) => k !== "before" && k !== "after");
    if (entries.length === 0) return "-";
    return entries.slice(0, 3).map(([k, v]) => `${k}: ${shortVal(v, k, t)}`).join("؛ ");
}

/**
 * Scoped audit-log tab shared by the firewall / network / database /
 * terminal addon pages (`scope` = "firewall" | "network" |
 * "database" | "terminal").
 * Shows ONLY that page's entries: search + filters, a small
 * analysis section (per admin / per action / per day, from the
 * summary endpoint), a capped scrolling list, a detail popup per
 * row, and single-entry delete + page purge — both gated on the
 * "audit:delete" permission and both behind a confirmation popup.
 * The tab inherits the page's view permission (no separate read key);
 * the route/menu guards enforce it before this ever mounts.
 */
function PageAuditLogs({scope}) {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [logs, setLogs] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = usePageSize(`audit-logs-${scope}`);
    const [draft, setDraft] = useState(EMPTY_FILTERS);
    const [applied, setApplied] = useState(EMPTY_FILTERS);
    const [summary, setSummary] = useState(null);
    const [selected, setSelected] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const [purgeOpen, setPurgeOpen] = useState(false);

    // Delete buttons are UI-gated on "audit:delete" — presentation
    // only; the server enforces it on both DELETE endpoints (403
    // without the key), and a denied delete toasts the error instead
    // of pretending it worked.
    const canDelete = hasPermission("audit:delete");

    useEffect(() => { setPage(1); }, [pageSize]);

    const buildParams = useCallback((f, {withoutAction = false} = {}) => {
        const params = new URLSearchParams({scope});
        if (f.q.trim()) params.set("q", f.q.trim());
        if (f.actor.trim()) params.set("actor", f.actor.trim());
        if (f.action && !withoutAction) params.set("action", f.action);
        if (f.fromDate) params.set("from_date", f.fromDate);
        if (f.toDate) params.set("to_date", f.toDate);
        if (f.result) params.set("result", f.result);
        if (f.entityId.trim()) params.set("entity_id", f.entityId.trim());
        return params;
    }, [scope]);

    const {loading, reload} = useListFetch(
        async () => getList(`/audit-logs?${buildParams(applied).toString()}`, {skip: (page - 1) * pageSize, limit: pageSize}),
        [page, pageSize, scope, applied, toast, t],
        {
            silent: true,
            onData: ({items, total: tot}) => { setLogs(items); setTotal(tot); },
            onError: (err) => {
                if (err.status === 403) toast.error(t("errors.forbidden"));
                else toast.error(err.message || t("common.failedFetch"));
                setLogs([]);
                setTotal(0);
            },
        },
    );

    // Analysis section: same filters as the list, but WITHOUT the
    // action filter — otherwise the per-action breakdown (and the
    // action dropdown built from it) would collapse to one row.
    const fetchSummary = useCallback(async () => {
        try {
            const data = await get(`/audit-logs/summary?${buildParams(applied, {withoutAction: true}).toString()}`);
            setSummary(data || null);
        } catch (e) {
            setSummary(null);
        }
    }, [applied, buildParams]);

    useEffect(() => { fetchSummary(); }, [fetchSummary]);

    const applyFilters = (e) => {
        if (e) e.preventDefault();
        setApplied({...draft});
        setPage(1);
    };

    const clearFilters = () => {
        setDraft(EMPTY_FILTERS);
        setApplied(EMPTY_FILTERS);
        setPage(1);
    };

    const filtersActive = Object.values(applied).some((v) => v !== "");

    const handleDelete = async (id) => {
        try {
            await del(`/audit-logs/${id}?scope=${encodeURIComponent(scope)}`);
            toast.success(t("audit.entryDeleted"));
            reload();
            fetchSummary();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handlePurge = async () => {
        try {
            await del(`/audit-logs?scope=${encodeURIComponent(scope)}`);
            toast.success(t("audit.pageLogsDeleted"));
            setPage(1);
            reload();
            fetchSummary();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const actionLabel = (a) => {
        const key = ACTION_LABEL_KEYS[a];
        return key ? t(key) : a;
    };

    const actionOptions = summary && Array.isArray(summary.by_action)
        ? summary.by_action.map((r) => r.action).filter(Boolean)
        : [...new Set(logs.map((l) => l.action).filter(Boolean))].sort();

    const setDraftField = (field, value) => setDraft((d) => ({...d, [field]: value}));

    const selectedDetails = selected ? parseDetails(selected.details) : null;
    const selectedBeforeAfter = selectedDetails
        && selectedDetails.before && selectedDetails.after
        && typeof selectedDetails.before === "object" && typeof selectedDetails.after === "object"
        ? [...new Set([...Object.keys(selectedDetails.before), ...Object.keys(selectedDetails.after)])]
            .filter((k) => JSON.stringify(selectedDetails.before[k]) !== JSON.stringify(selectedDetails.after[k]))
        : [];

    return (
        <div className="page-audit-logs">
            {summary && (
                <section className="glass-card page-audit-summary" aria-label={t("audit.summary")}>
                    <h2>{t("audit.summary")}</h2>
                    <p className="page-audit-total">{t("audit.summaryTotal")}: <strong>{summary.total != null ? summary.total : total}</strong></p>
                    <div className="page-audit-summary-grid">
                        <div>
                            <h3>{t("audit.summaryByAdmin")}</h3>
                            {summary.by_admin && summary.by_admin.length > 0 ? (
                                <div className="page-audit-summary-list">
                                    <table>
                                        <thead><tr><th>{t("audit.actor")}</th><th>{t("audit.summaryCount")}</th></tr></thead>
                                        <tbody>
                                            {summary.by_admin.map((r) => (
                                                <tr key={r.actor}><td dir="ltr">{r.actor}</td><td>{r.count}</td></tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : <p className="page-audit-summary-empty">{t("audit.noSummary")}</p>}
                        </div>
                        <div>
                            <h3>{t("audit.summaryByAction")}</h3>
                            {summary.by_action && summary.by_action.length > 0 ? (
                                <div className="page-audit-summary-list">
                                    <table>
                                        <thead><tr><th>{t("audit.action")}</th><th>{t("audit.summaryCount")}</th></tr></thead>
                                        <tbody>
                                            {summary.by_action.map((r) => (
                                                <tr key={r.action}><td>{actionLabel(r.action)}</td><td>{r.count}</td></tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : <p className="page-audit-summary-empty">{t("audit.noSummary")}</p>}
                        </div>
                        <div>
                            <h3>{t("audit.summaryByDay")}</h3>
                            {summary.by_day && summary.by_day.length > 0 ? (
                                <div className="page-audit-summary-list">
                                    <table>
                                        <thead><tr><th>{t("audit.time")}</th><th>{t("audit.summaryCount")}</th></tr></thead>
                                        <tbody>
                                            {summary.by_day.map((r) => (
                                                <tr key={r.date}><td dir="ltr">{r.date}</td><td>{r.count}</td></tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : <p className="page-audit-summary-empty">{t("audit.noSummary")}</p>}
                        </div>
                    </div>
                </section>
            )}

            <form className="toolbar page-audit-filters" onSubmit={applyFilters}>
                <div className="search-wrap">
                    <span className="search-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
                    </span>
                    <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true"
                        type="text"
                        className="search-input"
                        placeholder={t("audit.searchPlaceholderScoped")}
                        value={draft.q}
                        onChange={(e) => setDraftField("q", e.target.value)}
                    />
                </div>
                <label>
                    {t("audit.filterActor")}
                    <input type="text" value={draft.actor} onChange={(e) => setDraftField("actor", e.target.value)} />
                </label>
                <label>
                    {t("audit.filterAction")}
                    <select value={draft.action} onChange={(e) => setDraftField("action", e.target.value)}>
                        <option value="">{t("common.all")}</option>
                        {actionOptions.map((a) => (
                            <option key={a} value={a}>{actionLabel(a)}</option>
                        ))}
                    </select>
                </label>
                <label>
                    {t("audit.filterFrom")}
                    <DatePicker value={draft.fromDate} onChange={(iso) => setDraftField("fromDate", iso)} lang={lang} testId={`page-audit-from-${scope}`} initialSystem={calendarSystem} ariaLabel={t("audit.filterFrom")} />
                </label>
                <label>
                    {t("audit.filterTo")}
                    <DatePicker value={draft.toDate} onChange={(iso) => setDraftField("toDate", iso)} lang={lang} testId={`page-audit-to-${scope}`} initialSystem={calendarSystem} ariaLabel={t("audit.filterTo")} />
                </label>
                <label>
                    {t("audit.filterEntityId")}
                    <input type="text" dir="ltr" value={draft.entityId} onChange={(e) => setDraftField("entityId", e.target.value)} />
                </label>
                <label>
                    {t("audit.filterResult")}
                    <select value={draft.result} onChange={(e) => setDraftField("result", e.target.value)}>
                        <option value="">{t("audit.resultAll")}</option>
                        <option value="success">{t("audit.resultSuccess")}</option>
                        <option value="failure">{t("audit.resultFailure")}</option>
                    </select>
                </label>
                <button type="submit">{t("audit.applyFilters")}</button>
                {filtersActive && (
                    <button type="button" className="btn-ghost" onClick={clearFilters}>{t("filters.clearAll")}</button>
                )}
                {canDelete && (
                    <button type="button" className="btn-danger" onClick={() => setPurgeOpen(true)}>{t("audit.purge")}</button>
                )}
            </form>

            {loading ? (
                <TableSkeleton rows={5} />
            ) : logs.length === 0 ? (
                <EmptyState title={t("audit.noLogs")} text={t("common.noResults")} />
            ) : (
                <>
                    <div className="table-wrap page-audit-logs-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("audit.time")}</th>
                                    <th>{t("audit.actor")}</th>
                                    <th>{t("audit.action")}</th>
                                    <th>{t("audit.entityId")}</th>
                                    <th>{t("audit.filterResult")}</th>
                                    <th>{t("audit.changes")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {logs.map((log) => (
                                    <tr key={log.id}>
                                        <td className="nowrap">{log.created_at ? formatDateTimeInSystem(log.created_at, calendarSystem, lang) : "-"}</td>
                                        <td dir="ltr">{log.actor_email}</td>
                                        <td><span className="badge badge-accent">{actionLabel(log.action)}</span></td>
                                        <td className="key-cell" dir="ltr">{log.entity ? `${log.entity}${log.entity_id != null ? ` / ${log.entity_id}` : ""}` : (log.entity_id ?? "-")}</td>
                                        <td>
                                            <span className={`badge ${(log.result || "success") === "success" ? "badge-success" : "badge-danger"}`}>
                                                {(log.result || "success") === "success" ? t("audit.resultSuccess") : t("audit.resultFailure")}
                                            </span>
                                        </td>
                                        <td>{detailsSummary(log.details, t)}</td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="btn-ghost" onClick={() => setSelected(log)}>{t("common.view")}</button>
                                                {canDelete && (
                                                    <button className="delete-btn" onClick={() => setPendingDelete(log.id)}>{t("common.delete")}</button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <Pagination page={page} total={total} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={(s) => { setPageSize(s); setPage(1); }} />
                </>
            )}

            <Modal open={!!selected} title={selected ? `${t("audit.details")} #${selected.id}` : ""} onClose={() => setSelected(null)}>
                {selected && (<>
                    <p><strong>{t("audit.time")}:</strong> {selected.created_at ? formatDateTimeInSystem(selected.created_at, calendarSystem, lang) : "-"}</p>
                    <p><strong>{t("audit.actor")}:</strong> <span dir="ltr">{selected.actor_email}</span></p>
                    <p><strong>{t("audit.action")}:</strong> {actionLabel(selected.action)}</p>
                    <p><strong>{t("audit.entity")}:</strong> {selected.entity || "-"}</p>
                    <p><strong>{t("audit.entityId")}:</strong> {selected.entity_id != null ? String(selected.entity_id) : "-"}</p>
                    <p><strong>{t("audit.filterResult")}:</strong> {(selected.result || "success") === "success" ? t("audit.resultSuccess") : t("audit.resultFailure")}</p>
                    <h4>{t("audit.details")}</h4>
                    {selectedBeforeAfter.length > 0 ? (
                        <div className="table-wrap page-audit-before-after">
                            <table>
                                <thead><tr><th>{t("audit.changes")}</th><th>{t("audit.before")}</th><th>{t("audit.after")}</th></tr></thead>
                                <tbody>
                                    {selectedBeforeAfter.map((k) => (
                                        <tr key={k}>
                                            <td className="key-cell" dir="ltr">{k}</td>
                                            <td>{shortVal(selectedDetails.before[k], k, t)}</td>
                                            <td>{shortVal(selectedDetails.after[k], k, t)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <pre className="page-audit-details-pre">{selectedDetails != null ? JSON.stringify(selectedDetails, (k, v) => (SECRET_FIELD_NAMES.has(String(k).toLowerCase()) ? t("common.keyHidden") : v), 2) : "-"}</pre>
                    )}
                    {canDelete && (
                        <div className="row-actions modal-actions">
                            <button className="btn-danger" onClick={() => { const id = selected.id; setSelected(null); setPendingDelete(id); }}>{t("common.delete")}</button>
                        </div>
                    )}
                </>)}
            </Modal>
            <ConfirmModal
                open={pendingDelete !== null}
                message={t("audit.deleteEntryConfirm")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDelete(id); }}
                onCancel={() => setPendingDelete(null)}
            />
            <ConfirmModal
                open={purgeOpen}
                message={t("audit.purgeConfirm")}
                onConfirm={() => { setPurgeOpen(false); handlePurge(); }}
                onCancel={() => setPurgeOpen(false)}
            />
        </div>
    );
}

export default PageAuditLogs;
