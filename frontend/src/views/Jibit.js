"use client";
import React, {useCallback, useEffect, useMemo, useState} from "react";
import {get, post, patch, del} from "../utils/api";
import {getCurrentRole, hasPermission} from "../utils/auth";
import {formatDateTime, formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import PageAuditLogs from "../components/PageAuditLogs";
import DatePicker from "../components/DatePicker";
import {useCalendarSystem} from "../calendarSystem";
import {gregorianToJdn, jdnToJalali, parseGregorianIso} from "../utils/calendar";
import {SearchCheck, Wallet, BarChart3, History, Fingerprint,
    Building2, Smartphone, MapPin, Eye, Pencil, Trash2, Copy,
    Check, CircleCheck, CircleX, Clock, User, Hash,
    StickyNote} from "lucide-react";
import "./jibit/jibit.css";
import "../styles/PageAuditLogs.css";

/**
 * Jibit inquiry page (Reza, 2026-12-15): «استعلام جیبیت» in the
 * «افزونه‌ها» (Addons) menu next to IPPanel. Keys are entered in
 * Settings → Security → Jibit (main admin only), together with the
 * enable/disable switch; when the feature is off this page shows a
 * blocked message and the APIs refuse with feature_disabled.
 * jibit:read opens the page (balance + daily usage); jibit:query
 * runs inquiries. Results render as categorized cards/popups —
 * never raw JSON. Only the 4 inquiries Reza kept (2026-12-15) are
 * offered: استعلام اطلاعات هویتی (identity.similarity), استعلام
 * اطلاعات حقوقی (corporation.identity), تطابق کد ملی با شماره
 * موبایل / شاهکار (matching.nationalcode_mobile) and استعلام کد
 * پستی (postal.address). Old history rows of removed operations
 * display with a generic label.
 */

// Field kinds drive input direction/type only; the backend validates.
// labelKey overrides the field label (the corporation «code» is the
// legal national ID, the postal «code» is the postal code).
const F = (name, kind, required = true, labelKey = null) =>
    ({name, kind, required, labelKey});
const ALL_OPS = [
    {id: "identity.similarity", fields: [
        F("nationalCode", "national"), F("birthDate", "birth")]},
    {id: "corporation.identity",
     fields: [F("code", "corp", true, "legalNationalCode")]},
    {id: "matching.nationalcode_mobile", fields: [
        F("nationalCode", "national"), F("mobileNumber", "mobile")]},
    {id: "postal.address", fields: [F("code", "postal", true, "postalCode")]},
];
const opLabel = (t, operation) => {
    const label = t(`jibit.op.${operation}`);
    return label === `jibit.op.${operation}`
        ? t("jibit.opRemoved") : label;
};

// The daily-usage report takes a Jalali yyMMdd (doc: 000708 = 8 Mehr
// 1400). The picker edits a Gregorian ISO day (panel convention,
// displayed Shamsi by default); convert here, at the API boundary.
function isoToJalaliYyMmDd(iso) {
    const g = parseGregorianIso(iso);
    if (!g) return "";
    const j = jdnToJalali(gregorianToJdn(g));
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(j.year % 100)}${pad(j.month)}${pad(j.day)}`;
}
// Birth date is picked with the panel DatePicker (Gregorian ISO
// day, displayed Shamsi); Jibit wants Jalali YYYYMMDD (8 digits).
function isoToJalaliYyyyMmDd(iso) {
    const g = parseGregorianIso(iso);
    if (!g) return "";
    const j = jdnToJalali(gregorianToJdn(g));
    const pad = (n) => String(n).padStart(2, "0");
    return `${j.year}${pad(j.month)}${pad(j.day)}`;
}
function todayIso() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}


/**
 * «استعلام‌های انجام‌شده» tab (Reza, 2026-12-15) — placed before
 * the «لاگ‌ها» tab. Lists every performed inquiry (success and
 * failure) with masked inputs; filters by operation / status /
 * admin / date range / search. Each row carries explicit
 * «جزئیات» / «ویرایش» / «حذف» action buttons (Reza: no need to
 * click the row itself); ویرایش edits only the admin note
 * («یادداشت») — the inquiry record is immutable. Edit + single
 * delete need jibit:query; «حذف همه» is main-admin only.
 */
const OP_ICONS = {
    "identity.similarity": Fingerprint,
    "corporation.identity": Building2,
    "matching.nationalcode_mobile": Smartphone,
    "postal.address": MapPin,
};

function CopyButton({t, value}) {
    const [copied, setCopied] = useState(false);
    if (!value) return null;
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(String(value));
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch (e) { /* clipboard unavailable: value stays selectable */ }
    };
    return (
        <button type="button" className="jibit-copy-btn" onClick={copy}
            aria-label={t("common.copy")} title={t("common.copy")}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? t("common.copied") : t("common.copy")}</span>
        </button>
    );
}

function JibitHistory({t, lang, renderResult}) {
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const canManage = hasPermission("jibit:query");
    const isMainAdmin = getCurrentRole() === "admin";
    const [items, setItems] = useState(null);
    const [total, setTotal] = useState(0);
    const [pages, setPages] = useState(1);
    const [page, setPage] = useState(1);
    const [admins, setAdmins] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [detail, setDetail] = useState(null);
    const [editing, setEditing] = useState(null); // {id, operation, note}
    const [noteDraft, setNoteDraft] = useState("");
    const [savingNote, setSavingNote] = useState(false);
    const [deleting, setDeleting] = useState(null); // item | "all"
    const [filters, setFilters] = useState({
        operation: "", status: "", admin: "",
        date_from: "", date_to: "", search: "",
    });
    const [applied, setApplied] = useState(filters);

    const load = useCallback(async (nextPage, nextFilters) => {
        setBusy(true);
        setError("");
        const qs = new URLSearchParams({page: String(nextPage), per_page: "20"});
        Object.entries(nextFilters).forEach(([key, value]) => {
            if (value) qs.set(key, value);
        });
        try {
            const data = await get(`/jibit/history?${qs.toString()}`);
            setItems(data.items || []);
            setTotal(data.total || 0);
            setPages(data.pages || 1);
            setPage(data.page || nextPage);
            if (Array.isArray(data.admins)) setAdmins(data.admins);
        } catch (err) {
            setError(err.message || t("common.error"));
            setItems([]);
        } finally {
            setBusy(false);
        }
    }, [t]);

    useEffect(() => { load(1, applied); }, [load, applied]);

    const setFilter = (key, value) =>
        setFilters((f) => ({...f, [key]: value}));
    const apply = () => setApplied({...filters});
    const clear = () => {
        const empty = {operation: "", status: "", admin: "",
                       date_from: "", date_to: "", search: ""};
        setFilters(empty);
        setApplied(empty);
    };
    const hasFilters = Object.values(applied).some(Boolean);

    const inputEntries = (inputs, operation) =>
        Object.entries(inputs || {}).map(([key, value]) => {
            const labelKey = key === "code"
                ? (operation === "corporation.identity"
                    ? "legalNationalCode" : "postalCode")
                : key;
            const label = t(`jibit.field.${labelKey}`);
            return {
                key,
                name: label === `jibit.field.${labelKey}` ? key : label,
                value,
            };
        });
    const inputSummary = (inputs, operation) => {
        const entries = inputEntries(inputs, operation);
        if (entries.length === 0) return "—";
        return entries.map((e) => `${e.name}: ${e.value}`).join("، ");
    };

    const openDetail = async (item) => {
        try {
            setDetail(await get(`/jibit/history/${item.id}`));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };
    const openEdit = (item) => {
        setEditing(item);
        setNoteDraft(item.note || "");
    };
    const saveNote = async () => {
        if (!editing) return;
        setSavingNote(true);
        try {
            const updated = await patch(
                `/jibit/history/${editing.id}`, {note: noteDraft});
            setItems((rows) => (rows || []).map((row) =>
                row.id === updated.id ? {...row, note: updated.note} : row));
            if (detail && detail.id === updated.id) {
                setDetail({...detail, note: updated.note});
            }
            setEditing(null);
            toast.success(t("jibit.historyNoteSaved"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSavingNote(false);
        }
    };
    const confirmDelete = async () => {
        const target = deleting;
        setDeleting(null);
        if (!target) return;
        try {
            if (target === "all") {
                await del("/jibit/history");
                toast.success(t("jibit.historyAllDeleted"));
            } else {
                await del(`/jibit/history/${target.id}`);
                toast.success(t("jibit.historyDeleted"));
                if (detail && detail.id === target.id) setDetail(null);
            }
            load(1, applied);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const statusChip = (status) => (
        <span className={`jibit-status-chip ${status}`}>
            {status === "success"
                ? <CircleCheck size={13} /> : <CircleX size={13} />}
            {status === "success"
                ? t("jibit.historySuccess") : t("jibit.historyFailure")}
        </span>
    );

    return (
        <section className="glass-card jibit-card">
            <div className="jibit-card-head">
                <History size={18} />
                <h2>{t("jibit.tabHistory")}</h2>
                {isMainAdmin && items && items.length > 0 && (
                    <button type="button"
                        className="jibit-history-delete-all"
                        onClick={() => setDeleting("all")}>
                        <Trash2 size={15} />
                        {t("jibit.historyDeleteAll")}
                    </button>
                )}
            </div>
            <div className="jibit-history-filters">
                <label className="jibit-field">
                    {t("jibit.historyOperation")}
                    <select value={filters.operation}
                        onChange={(e) => setFilter("operation", e.target.value)}>
                        <option value="">{t("jibit.historyAllOperations")}</option>
                        {ALL_OPS.map((o) => (
                            <option key={o.id} value={o.id}>
                                {t(`jibit.op.${o.id}`)}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="jibit-field">
                    {t("common.status")}
                    <select value={filters.status}
                        onChange={(e) => setFilter("status", e.target.value)}>
                        <option value="">{t("jibit.historyAllStatuses")}</option>
                        <option value="success">{t("jibit.historySuccess")}</option>
                        <option value="failure">{t("jibit.historyFailure")}</option>
                    </select>
                </label>
                <label className="jibit-field">
                    {t("jibit.historyAdmin")}
                    <select value={filters.admin}
                        onChange={(e) => setFilter("admin", e.target.value)}>
                        <option value="">{t("jibit.historyAllAdmins")}</option>
                        {admins.map((email) => (
                            <option key={email} value={email}>{email}</option>
                        ))}
                    </select>
                </label>
                <label className="jibit-field">
                    {t("jibit.historyFrom")}
                    <DatePicker value={filters.date_from}
                        onChange={(iso) => setFilter("date_from", iso)}
                        lang={lang} testId="jibit-history-from"
                        initialSystem={calendarSystem}
                        ariaLabel={t("jibit.historyFrom")} />
                </label>
                <label className="jibit-field">
                    {t("jibit.historyTo")}
                    <DatePicker value={filters.date_to}
                        onChange={(iso) => setFilter("date_to", iso)}
                        lang={lang} testId="jibit-history-to"
                        initialSystem={calendarSystem}
                        ariaLabel={t("jibit.historyTo")} />
                </label>
                <label className="jibit-field">
                    {t("common.search")}
                    <input type="search" value={filters.search}
                        placeholder={t("jibit.historySearch")}
                        onChange={(e) => setFilter("search", e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />
                </label>
            </div>
            <div className="jibit-history-actions">
                <button type="button" onClick={apply} disabled={busy}>
                    {t("jibit.historyApply")}
                </button>
                {hasFilters && (
                    <button type="button" className="jibit-ghost-btn"
                        onClick={clear} disabled={busy}>
                        {t("common.clear")}
                    </button>
                )}
            </div>
            {error && <p className="jibit-error" role="alert">{error}</p>}
            {items === null || busy ? (
                <p className="jibit-hint">{t("common.loading")}</p>
            ) : items.length === 0 ? (
                <p className="jibit-hint">
                    {hasFilters ? t("jibit.historyNoMatch")
                                : t("jibit.historyEmpty")}
                </p>
            ) : (
                <>
                    <div className="jibit-history-list">
                        {items.map((item) => {
                            const OpIcon = OP_ICONS[item.operation]
                                || SearchCheck;
                            return (
                                <article key={item.id}
                                    className={`jibit-history-row ${item.status}`}
                                    data-jibit-history={item.id}>
                                    <span className="jibit-history-icon"
                                        aria-hidden="true">
                                        <OpIcon size={20} />
                                    </span>
                                    <span className="jibit-history-main">
                                        <span className="jibit-history-op">
                                            {opLabel(t, item.operation)}
                                            {statusChip(item.status)}
                                        </span>
                                        <span className="jibit-history-inputs" dir="auto">
                                            {inputSummary(item.inputs, item.operation)}
                                        </span>
                                        {item.note && (
                                            <span className="jibit-history-note">
                                                <StickyNote size={13} />
                                                {item.note}
                                            </span>
                                        )}
                                        <span className="jibit-history-meta">
                                            <Clock size={12} />
                                            {formatDateTime(item.created_at, lang)}
                                            {" · "}{item.actor_email}
                                        </span>
                                    </span>
                                    <span className="jibit-history-row-actions">
                                        <button type="button"
                                            className="jibit-row-btn view"
                                            data-jibit-history-view={item.id}
                                            onClick={() => openDetail(item)}>
                                            <Eye size={15} />
                                            {t("jibit.historyDetail")}
                                        </button>
                                        {canManage && (
                                            <>
                                                <button type="button"
                                                    className="jibit-row-btn edit"
                                                    data-jibit-history-edit={item.id}
                                                    onClick={() => openEdit(item)}>
                                                    <Pencil size={15} />
                                                    {t("common.edit")}
                                                </button>
                                                <button type="button"
                                                    className="jibit-row-btn delete"
                                                    data-jibit-history-delete={item.id}
                                                    onClick={() => setDeleting(item)}>
                                                    <Trash2 size={15} />
                                                    {t("common.delete")}
                                                </button>
                                            </>
                                        )}
                                    </span>
                                </article>
                            );
                        })}
                    </div>
                    <div className="jibit-history-pager">
                        <button type="button" disabled={page <= 1 || busy}
                            onClick={() => load(page - 1, applied)}>
                            {t("common.previous")}
                        </button>
                        <span>
                            {t("common.page")} {formatNumber(page, lang)}
                            {" "}{t("jibit.historyPageOf")}{" "}
                            {formatNumber(pages, lang)}
                            {" · "}{formatNumber(total, lang)}
                        </span>
                        <button type="button" disabled={page >= pages || busy}
                            onClick={() => load(page + 1, applied)}>
                            {t("common.next")}
                        </button>
                    </div>
                </>
            )}

            <Modal open={detail !== null} wide
                title={t("jibit.historyDetail")}
                onClose={() => setDetail(null)}>
                {detail && (() => {
                    const OpIcon = OP_ICONS[detail.operation] || SearchCheck;
                    return (
                        <div className="jibit-detail">
                            <div className={`jibit-detail-head ${detail.status}`}>
                                <span className="jibit-history-icon" aria-hidden="true">
                                    <OpIcon size={24} />
                                </span>
                                <div className="jibit-detail-head-main">
                                    <h3>{opLabel(t, detail.operation)}</h3>
                                    <span className="jibit-history-meta">
                                        <Clock size={12} />
                                        {formatDateTime(detail.created_at, lang)}
                                        {" · "}{detail.actor_email}
                                    </span>
                                </div>
                                {statusChip(detail.status)}
                            </div>

                            <section className="jibit-detail-section">
                                <h4><User size={15} />{t("jibit.historyInputs")}</h4>
                                <div className="jibit-result-rows">
                                    {inputEntries(detail.inputs, detail.operation)
                                        .map((entry) => (
                                            <div className="jibit-result-row"
                                                key={entry.key}>
                                                <span className="jibit-result-label">
                                                    {entry.name}
                                                </span>
                                                <span className="jibit-result-value" dir="auto">
                                                    {String(entry.value)}
                                                </span>
                                            </div>
                                        ))}
                                    {inputEntries(detail.inputs, detail.operation)
                                        .length === 0 && (
                                        <p className="jibit-hint">—</p>
                                    )}
                                </div>
                            </section>

                            {detail.status === "failure" && (
                                <section className="jibit-detail-section error">
                                    <h4><CircleX size={15} />{t("jibit.historyError")}</h4>
                                    {detail.error_message && (
                                        <p className="jibit-error">
                                            {detail.error_message}
                                        </p>
                                    )}
                                    {detail.error_code && (
                                        <div className="jibit-result-row">
                                            <span className="jibit-result-label">
                                                {t("jibit.errorCode")}
                                            </span>
                                            <span className="jibit-result-value jibit-with-copy">
                                                <span dir="ltr">{detail.error_code}</span>
                                                <CopyButton t={t}
                                                    value={detail.error_code} />
                                            </span>
                                        </div>
                                    )}
                                </section>
                            )}

                            {detail.result && (
                                <section className="jibit-detail-section">
                                    <h4><CircleCheck size={15} />{t("jibit.historyResult")}</h4>
                                    {renderResult(detail.result)}
                                </section>
                            )}

                            <section className="jibit-detail-section">
                                <h4><StickyNote size={15} />{t("jibit.historyNote")}</h4>
                                <p className={detail.note
                                    ? "jibit-detail-note" : "jibit-hint"}>
                                    {detail.note || t("jibit.historyNoNote")}
                                </p>
                            </section>

                            {detail.track_id && (
                                <div className="jibit-detail-track">
                                    <span className="jibit-result-label">
                                        <Hash size={13} />{t("jibit.trackId")}
                                    </span>
                                    <span className="jibit-with-copy">
                                        <span dir="ltr">{detail.track_id}</span>
                                        <CopyButton t={t} value={detail.track_id} />
                                    </span>
                                </div>
                            )}

                            {canManage && (
                                <div className="jibit-detail-actions">
                                    <button type="button"
                                        className="jibit-row-btn edit"
                                        onClick={() => openEdit(detail)}>
                                        <Pencil size={15} />
                                        {t("common.edit")}
                                    </button>
                                    <button type="button"
                                        className="jibit-row-btn delete"
                                        onClick={() => setDeleting(detail)}>
                                        <Trash2 size={15} />
                                        {t("common.delete")}
                                    </button>
                                </div>
                            )}
                        </div>
                    );
                })()}
            </Modal>

            <Modal open={editing !== null} title={t("jibit.historyEditTitle")}
                onClose={() => setEditing(null)}>
                {editing && (
                    <div className="jibit-edit-note">
                        <p className="jibit-hint">
                            {opLabel(t, editing.operation)}
                            {" · "}
                            {formatDateTime(editing.created_at, lang)}
                        </p>
                        <label className="jibit-field">
                            <span className="jibit-field-label">
                                {t("jibit.historyNote")}
                            </span>
                            <textarea value={noteDraft} rows={4} maxLength={1000}
                                placeholder={t("jibit.historyNotePlaceholder")}
                                onChange={(e) => setNoteDraft(e.target.value)} />
                        </label>
                        <div className="jibit-detail-actions">
                            <button type="button" className="jibit-ghost-btn"
                                onClick={() => setEditing(null)}
                                disabled={savingNote}>
                                {t("common.cancel")}
                            </button>
                            <button type="button" onClick={saveNote}
                                disabled={savingNote}>
                                {t("common.save")}
                            </button>
                        </div>
                    </div>
                )}
            </Modal>

            <ConfirmModal open={deleting !== null}
                title={t("common.delete")}
                message={deleting === "all"
                    ? t("jibit.historyDeleteAllConfirm")
                    : t("jibit.historyDeleteConfirm")}
                confirmLabel={t("common.delete")}
                onConfirm={confirmDelete}
                onCancel={() => setDeleting(null)} />
        </section>
    );
}

function Jibit() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const canQuery = hasPermission("jibit:query");

    const [tab, setTab] = useState("inquiry");
    const [disabled, setDisabled] = useState(false);
    const [forbidden, setForbidden] = useState(false);
    const [balances, setBalances] = useState(null);
    const [balanceError, setBalanceError] = useState("");
    const [usageDate, setUsageDate] = useState(todayIso());
    const [usage, setUsage] = useState(null);
    const [usageBusy, setUsageBusy] = useState(false);
    const [opId, setOpId] = useState("identity.similarity");
    const [values, setValues] = useState({});
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null); // {operation, result, track_id}
    const [error, setError] = useState("");
    // Upstream failure detail for the error popup: our Persian
    // guidance + Jibit's raw code/message + tracking ID, so exactly
    // what Jibit said is visible (Reza, 2026-12-15 daily-limit case).
    const [queryError, setQueryError] = useState(null);

    const op = useMemo(() => ALL_OPS.find((o) => o.id === opId) || ALL_OPS[0], [opId]);

    const loadBalances = useCallback(async () => {
        try {
            const data = await get("/jibit/balances");
            setBalances(data.balances || []);
            setBalanceError("");
            setForbidden(false);
        } catch (err) {
            if (err && err.detail && err.detail.code === "feature_disabled") {
                setDisabled(true);
            } else if (err && err.status === 403) {
                setForbidden(true);
            } else {
                setBalanceError(err.message || t("common.error"));
            }
            setBalances(null);
        }
    }, [t]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const features = await get("/settings/features");
                if (!cancelled && features && features.jibit === false) {
                    setDisabled(true);
                    return;
                }
            } catch (e) { /* fall through to the balance call */ }
            if (!cancelled) loadBalances();
        })();
        return () => { cancelled = true; };
    }, [loadBalances]);

    const loadUsage = async () => {
        setUsageBusy(true);
        try {
            const data = await get(
                `/jibit/reports/daily?yearMonthDay=${encodeURIComponent(isoToJalaliYyMmDd(usageDate))}`);
            const rows = [];
            (data.report || []).forEach((entry) => {
                ((entry && entry.services) || []).forEach((s) => rows.push(s));
            });
            setUsage(rows);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setUsage(null);
        } finally {
            setUsageBusy(false);
        }
    };

    const runQuery = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const missing = op.fields.find((field) => field.required
            && !(values[field.name] || "").trim());
        if (missing) {
            setBusy(false);
            setError(`${t(`jibit.field.${missing.labelKey || missing.name}`)}: ${t("common.required")}`);
            return;
        }
        const params = {};
        op.fields.forEach((field) => {
            const v = (values[field.name] || "").trim();
            if (!v) return;
            params[field.name] = field.kind === "birth"
                ? isoToJalaliYyyyMmDd(v) : v;
        });
        try {
            const data = await post("/jibit/query", {operation: op.id, params});
            setResult(data);
        } catch (err) {
            if (err && err.detail && err.detail.code === "feature_disabled") {
                setDisabled(true);
            }
            const detail = (err && err.detail) || {};
            setQueryError({
                message: err.message || t("common.error"),
                code: detail.code || "",
                jibitMessage: detail.jibit_message || "",
                trackId: detail.track_id || "",
            });
        } finally {
            setBusy(false);
        }
    };

    // --- categorized result rendering (never raw JSON) -------------------
    const fieldLabel = (key) => {
        const label = t(`jibit.result.${key}`);
        return label === `jibit.result.${key}` ? t("jibit.result.description") : label;
    };
    const scalarText = (key, value) => {
        if (value === null || value === undefined || value === "") return "—";
        if (typeof value === "boolean") {
            if (key === "matched") return value ? t("jibit.matched") : t("jibit.notMatched");
            return value ? t("common.yes") : t("common.no");
        }
        const text = String(value);
        if (["type", "status", "gender"].includes(key)) {
            const label = t(`jibit.enum.${text}`);
            return label === `jibit.enum.${text}` ? text : label;
        }
        if (key.endsWith("SimilarityPercentage")) {
            return `${formatNumber(value, lang)}${t("jibit.percent")}`;
        }
        if (typeof value === "number") return formatNumber(value, lang);
        return text;
    };
    const renderRows = (obj) => (
        <div className="jibit-result-rows">
            {Object.entries(obj).map(([key, value]) => {
                if (value !== null && typeof value === "object") return null;
                return (
                    <div className="jibit-result-row" key={key}>
                        <span className="jibit-result-label">{fieldLabel(key)}</span>
                        <span className="jibit-result-value">{scalarText(key, value)}</span>
                    </div>
                );
            })}
        </div>
    );
    const renderValue = (key, value) => {
        if (Array.isArray(value)) {
            if (value.length === 0) return null;
            return (
                <div className="jibit-result-section" key={key}>
                    <h4>{fieldLabel(key)}</h4>
                    {value.map((item, i) => (
                        <div className="jibit-result-card" key={i}>
                            {item && typeof item === "object"
                                ? renderRows(item)
                                : <span>{scalarText(key, item)}</span>}
                        </div>
                    ))}
                </div>
            );
        }
        if (value && typeof value === "object") {
            const entries = Object.entries(value);
            return (
                <div className="jibit-result-section" key={key}>
                    <h4>{fieldLabel(key)}</h4>
                    {renderRows(value)}
                    {entries.map(([k, v]) =>
                        v !== null && typeof v === "object"
                            ? renderValue(k, v) : null)}
                </div>
            );
        }
        return null;
    };
    const renderResult = (payload) => {
        if (!payload || typeof payload !== "object") return null;
        const matched = payload.matched;
        return (
            <div className="jibit-result">
                {typeof matched === "boolean" && (
                    <div className={`jibit-match-badge${matched ? " ok" : " bad"}`}>
                        {matched ? t("jibit.matched") : t("jibit.notMatched")}
                    </div>
                )}
                {renderRows(payload)}
                {Object.entries(payload).map(([key, value]) =>
                    value !== null && typeof value === "object"
                        ? renderValue(key, value) : null)}
            </div>
        );
    };

    if (disabled) {
        return (
            <div className="jibit-container page-enter">
                <h1 className="gradient-text">{t("jibit.title")}</h1>
                <EmptyState title={t("jibit.disabledTitle")} />
                <p className="jibit-hint jibit-centered">{t("jibit.disabledBody")}</p>
            </div>
        );
    }
    if (forbidden) {
        return (
            <div className="jibit-container page-enter">
                <h1 className="gradient-text">{t("jibit.title")}</h1>
                <EmptyState title={t("errors.forbidden")} />
            </div>
        );
    }

    const balanceOf = (type) => {
        const row = (balances || []).find((b) => b.balanceType === type);
        const unit = row && row.currency === "IRR"
            ? (lang === "fa" ? "ریال" : "Rials") : (row && row.currency) || "";
        return row ? `${formatNumber(row.amount, lang)} ${unit}`.trim() : "—";
    };

    return (
        <div className="jibit-container page-enter">
            <h1 className="gradient-text">{t("jibit.title")}</h1>
            <p className="jibit-hint">{t("jibit.subtitle")}</p>

            <div className="jibit-tabs glass-card" role="tablist">
                <button type="button" role="tab" aria-selected={tab === "inquiry"}
                    className={tab === "inquiry" ? "active" : ""}
                    onClick={() => setTab("inquiry")}>{t("jibit.tabInquiry")}</button>
                <button type="button" role="tab" aria-selected={tab === "history"}
                    className={tab === "history" ? "active" : ""}
                    onClick={() => setTab("history")}>{t("jibit.tabHistory")}</button>
                <button type="button" role="tab" aria-selected={tab === "log"}
                    className={tab === "log" ? "active" : ""}
                    onClick={() => setTab("log")}>{t("jibit.tabLog")}</button>
            </div>

            {tab === "log" ? (
                <PageAuditLogs scope="jibit" />
            ) : tab === "history" ? (
                <JibitHistory t={t} lang={lang} renderResult={renderResult} />
            ) : (
                <>
                    <div className="jibit-top-grid">
                        <section className="glass-card jibit-card">
                            <div className="jibit-card-head">
                                <Wallet size={18} />
                                <h2>{t("jibit.balance")}</h2>
                            </div>
                            {balanceError ? (
                                <p className="jibit-error">{balanceError}</p>
                            ) : (
                                <div className="jibit-balance-grid">
                                    <div>
                                        <span className="jibit-stat-label">{t("jibit.balancePrepaid")}</span>
                                        <span className="jibit-stat-value">{balanceOf("PRF")}</span>
                                    </div>
                                    <div>
                                        <span className="jibit-stat-label">{t("jibit.balancePostpaid")}</span>
                                        <span className="jibit-stat-value">{balanceOf("POF")}</span>
                                    </div>
                                </div>
                            )}
                        </section>
                        <section className="glass-card jibit-card">
                            <div className="jibit-card-head">
                                <BarChart3 size={18} />
                                <h2>{t("jibit.usage")}</h2>
                            </div>
                            <div className="jibit-usage-form">
                                <label className="jibit-field">
                                    {t("jibit.usageDate")}
                                    <DatePicker value={usageDate}
                                        onChange={setUsageDate} lang={lang}
                                        testId="jibit-usage-date"
                                        initialSystem={calendarSystem}
                                        ariaLabel={t("jibit.usageDate")} />
                                </label>
                                <button type="button" onClick={loadUsage} disabled={usageBusy}>
                                    {t("jibit.usageLoad")}
                                </button>
                            </div>
                            {usage !== null && (usage.length === 0 ? (
                                <p className="jibit-hint">{t("jibit.usageEmpty")}</p>
                            ) : (
                                <div className="jibit-result-rows">
                                    {usage.map((row, i) => (
                                        <div className="jibit-result-row" key={i}>
                                            <span className="jibit-result-label">
                                                {row.persianName || row.service}
                                            </span>
                                            <span className="jibit-result-value">
                                                {formatNumber(row.count, lang)}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            ))}
                        </section>
                    </div>

                    <section className="glass-card jibit-card">
                        <div className="jibit-card-head">
                            <SearchCheck size={18} />
                            <h2>{t("jibit.tabInquiry")}</h2>
                        </div>
                        {!canQuery && <p className="jibit-hint">{t("jibit.noQueryPerm")}</p>}
                        <div className="jibit-ops">
                            {ALL_OPS.map((o) => (
                                <button key={o.id} type="button"
                                    data-jibit-op={o.id}
                                    className={`jibit-op${opId === o.id ? " active" : ""}`}
                                    aria-pressed={opId === o.id}
                                    onClick={() => { setOpId(o.id); setValues({}); setError(""); }}>
                                    {t(`jibit.op.${o.id}`)}
                                </button>
                            ))}
                        </div>
                        <form className="jibit-form" onSubmit={runQuery}>
                            <div className={
                                `jibit-form-grid jibit-form-grid--n${op.fields.length}`}>
                                {op.fields.map((field) => (
                                    <label className="jibit-field" key={field.name}>
                                        <span className="jibit-field-label">
                                            {t(`jibit.field.${field.labelKey || field.name}`)}
                                        </span>
                                        {field.kind === "birth" ? (
                                            <DatePicker
                                                value={values[field.name] || ""}
                                                onChange={(iso) => setValues(
                                                    (v) => ({...v, [field.name]: iso}))}
                                                lang={lang}
                                                testId="jibit-birth-date"
                                                initialSystem={calendarSystem}
                                                ariaLabel={t(
                                                    `jibit.field.${field.labelKey || field.name}`)} />
                                        ) : (
                                            <input
                                                type="tel"
                                                dir="ltr"
                                                inputMode="numeric"
                                                required={field.required}
                                                value={values[field.name] || ""}
                                                onChange={(e) => setValues(
                                                    (v) => ({...v, [field.name]: e.target.value}))}
                                            />
                                        )}
                                    </label>
                                ))}
                            </div>
                            {error && <p className="jibit-error" role="alert">{error}</p>}
                            <div className="jibit-form-actions">
                                <button type="submit" disabled={busy || !canQuery}>
                                    {busy ? t("jibit.running") : t("jibit.run")}
                                </button>
                            </div>
                        </form>
                    </section>
                </>
            )}

            <Modal open={queryError !== null} title={t("jibit.historyError")}
                onClose={() => setQueryError(null)}>
                {queryError && (
                    <>
                        <p className="jibit-error" role="alert">
                            {queryError.message}
                        </p>
                        {queryError.jibitMessage && (
                            <p className="jibit-hint">
                                {t("jibit.jibitMessage")}: {queryError.jibitMessage}
                            </p>
                        )}
                        {queryError.code && (
                            <p className="jibit-hint">
                                {t("jibit.errorCode")}:{" "}
                                <span dir="ltr">{queryError.code}</span>
                            </p>
                        )}
                        {queryError.trackId && (
                            <p className="jibit-hint">
                                {t("jibit.trackId")}:{" "}
                                <span dir="ltr">{queryError.trackId}</span>
                            </p>
                        )}
                    </>
                )}
            </Modal>

            <Modal open={result !== null} title={t("jibit.result")}
                onClose={() => setResult(null)}>
                {result && (
                    <>
                        <h3 className="jibit-result-title">
                            {opLabel(t, result.operation)}
                        </h3>
                        {renderResult(result.result)}
                        {result.track_id && (
                            <p className="jibit-hint">
                                {t("jibit.trackId")}: <span dir="ltr">{result.track_id}</span>
                            </p>
                        )}
                    </>
                )}
            </Modal>
        </div>
    );
}

export default Jibit;
