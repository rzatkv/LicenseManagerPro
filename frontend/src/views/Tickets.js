"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import Link from "next/link";
import {get, getList, post, put, del, postForm} from "../utils/api";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {hasPermission} from "../utils/auth";
import {formatDateTime, formatNumber} from "../utils/format";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import ToggleSwitch from "../components/ToggleSwitch";
import DatePicker from "../components/DatePicker";
import "../styles/Tickets.css";
import {CustomerSelector} from "./Finance";
import {Plus, Paperclip, Download, Trash2, Building2} from "lucide-react";

const STATUSES = ["open", "in_progress", "answered", "closed"];
const PRIORITIES = ["low", "medium", "high", "urgent"];

const emptyCreate = {
    subject: "", message: "", department_id: "", priority: "",
    customer_id: "", customer_name: "", customer_mobile: "",
    customer_email: "", assignee_id: "",
    notify_sms: false, notify_email: false,
};

function deptName(dept, lang) {
    if (!dept) return "";
    return lang === "fa" ? (dept.name_fa || dept.name_en) : (dept.name_en || dept.name_fa);
}

async function uploadAttachment(ticketId, file, messageId) {
    if (!file) return null;
    if (DEMO_MODE) {
        // The demo has no file server: the mock stores the metadata.
        return post(`/tickets/${ticketId}/attachments`, {
            filename: file.name, size_bytes: file.size,
            content_type: file.type || null, message_id: messageId || null,
        });
    }
    const form = new FormData();
    form.append("file", file);
    if (messageId) form.append("message_id", String(messageId));
    return postForm(`/tickets/${ticketId}/attachments`, form);
}

function Tickets() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [tickets, setTickets] = useState([]);
    const [stats, setStats] = useState(null);
    const [departments, setDepartments] = useState([]);
    const [assignees, setAssignees] = useState([]);
    const [loading, setLoading] = useState(true);
    const [filters, setFilters] = useState({
        search: "", status: "", priority: "", department_id: "",
        assignee_id: "", date_from: "", date_to: "", unread_only: false,
    });
    const [showCreate, setShowCreate] = useState(false);
    const [createForm, setCreateForm] = useState(emptyCreate);
    const [createFile, setCreateFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const [detail, setDetail] = useState(null);
    const [replyBody, setReplyBody] = useState("");
    const [replyMode, setReplyMode] = useState("reply"); // reply | note
    const [notifySms, setNotifySms] = useState(false);
    const [notifyEmail, setNotifyEmail] = useState(false);
    const [replyFile, setReplyFile] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const searchTimer = useRef(null);

    const canCreate = hasPermission("tickets:create");
    const canReply = hasPermission("tickets:reply");
    const canUpdate = hasPermission("tickets:update");
    const canDelete = hasPermission("tickets:delete");

    const load = useCallback(async (activeFilters) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(activeFilters)) {
            if (value === "" || value === false || value == null) continue;
            params.set(key, value === true ? "true" : String(value));
        }
        try {
            const query = params.toString();
            const [list, statsData] = await Promise.all([
                getList(query ? `/tickets?${query}` : "/tickets", {skip: 0, limit: 100}),
                get("/tickets/stats"),
            ]);
            setTickets(list.items || []);
            setStats(statsData);
        } catch (err) {
            toast.error(err.message || t("common.failedFetch"));
            setTickets([]);
        } finally {
            setLoading(false);
        }
    }, [t, toast]);

    useEffect(() => {
        load(filters);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        Promise.all([
            get("/departments").catch(() => []),
            get("/tickets/assignees").catch(() => []),
        ]).then(([depts, users]) => {
            setDepartments(Array.isArray(depts) ? depts : []);
            setAssignees(Array.isArray(users) ? users : []);
        });
    }, []);

    const applyFilters = (next) => {
        setFilters(next);
        load(next);
    };

    const onSearch = (value) => {
        const next = {...filters, search: value};
        setFilters(next);
        clearTimeout(searchTimer.current);
        searchTimer.current = setTimeout(() => load(next), 350);
    };

    const openDetail = async (ticket) => {
        try {
            const data = await get(`/tickets/${ticket.id}`);
            setDetail(data);
            setReplyBody("");
            setReplyMode("reply");
            setNotifySms(false);
            setNotifyEmail(false);
            setReplyFile(null);
            if (data.admin_unread) {
                const read = await post(`/tickets/${ticket.id}/read`);
                setDetail({...data, admin_unread: read.admin_unread});
                setTickets((rows) => rows.map((r) => (
                    r.id === ticket.id ? {...r, admin_unread: false} : r
                )));
                load(filters);
            }
        } catch (err) {
            toast.error(err.message || t("common.failedFetch"));
        }
    };

    const refreshDetail = async (id) => {
        const data = await get(`/tickets/${id}`);
        setDetail(data);
        load(filters);
        return data;
    };

    const handleCreate = async () => {
        if (!createForm.subject.trim() || !createForm.message.trim()
            || (!createForm.customer_name.trim() && !createForm.customer_id)) {
            toast.error(t("tickets.requiredFields"));
            return;
        }
        setBusy(true);
        try {
            const created = await post("/tickets", {
                subject: createForm.subject.trim(),
                message: createForm.message.trim(),
                department_id: createForm.department_id ? Number(createForm.department_id) : null,
                priority: createForm.priority || null,
                customer_id: createForm.customer_id ? Number(createForm.customer_id) : null,
                customer_name: createForm.customer_name.trim() || null,
                customer_mobile: createForm.customer_mobile.trim() || null,
                customer_email: createForm.customer_email.trim() || null,
                assignee_id: createForm.assignee_id ? Number(createForm.assignee_id) : null,
                notify_sms: createForm.notify_sms,
                notify_email: createForm.notify_email,
            });
            if (createFile) {
                try {
                    await uploadAttachment(
                        created.id, createFile,
                        created.messages && created.messages[0] ? created.messages[0].id : null,
                    );
                } catch (err) {
                    toast.error(err.message || t("tickets.attachmentFailed"));
                }
            }
            toast.success(t("tickets.created"));
            setShowCreate(false);
            setCreateForm(emptyCreate);
            setCreateFile(null);
            load(filters);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const handleReply = async () => {
        if (!detail || !replyBody.trim()) return;
        setBusy(true);
        try {
            const isNote = replyMode === "note";
            const message = await post(`/tickets/${detail.id}/messages`, {
                body: replyBody.trim(),
                is_internal_note: isNote,
                notify_sms: isNote ? false : notifySms,
                notify_email: isNote ? false : notifyEmail,
            });
            if (replyFile) {
                try {
                    await uploadAttachment(detail.id, replyFile, message.id);
                } catch (err) {
                    toast.error(err.message || t("tickets.attachmentFailed"));
                }
            }
            toast.success(isNote ? t("tickets.noteAdded") : t("tickets.replySent"));
            setReplyBody("");
            setReplyFile(null);
            setNotifySms(false);
            setNotifyEmail(false);
            await refreshDetail(detail.id);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const handleUpdate = async (patch) => {
        if (!detail) return;
        try {
            await put(`/tickets/${detail.id}`, patch);
            toast.success(t("tickets.updated"));
            await refreshDetail(detail.id);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDelete = async (id) => {
        try {
            await del(`/tickets/${id}`);
            toast.success(t("tickets.deleted"));
            setDetail(null);
            load(filters);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const downloadAttachment = async (attachment) => {
        try {
            let blob;
            if (DEMO_MODE) {
                const data = await get(
                    `/tickets/${detail.id}/attachments/${attachment.id}/download`,
                );
                blob = new Blob([data.content || ""], {type: "text/plain"});
            } else {
                const token = localStorage.getItem("token");
                const response = await fetch(
                    `${API_BASE_URL}/tickets/${detail.id}/attachments/${attachment.id}/download`,
                    {headers: token ? {Authorization: `Bearer ${token}`} : {}},
                );
                if (!response.ok) throw new Error(t("common.error"));
                blob = await response.blob();
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = attachment.filename;
            link.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const statusLabel = (status) => t(`tickets.status.${status}`);
    const priorityLabel = (priority) => t(`tickets.priority.${priority}`);
    const activeDepartments = departments.filter((d) => d.is_active);

    const statCards = stats ? [
        {key: "open", label: t("tickets.statsOpen"), value: stats.open, status: "open"},
        {key: "in_progress", label: t("tickets.statsInProgress"), value: stats.in_progress, status: "in_progress"},
        {key: "answered", label: t("tickets.statsAnswered"), value: stats.answered, status: "answered"},
        {key: "closed_today", label: t("tickets.statsClosedToday"), value: stats.closed_today, status: "closed"},
        {key: "unread", label: t("tickets.statsUnread"), value: stats.unread, unread: true},
        {key: "unassigned", label: t("tickets.statsUnassigned"), value: stats.unassigned, assignee: "-1"},
        {key: "urgent_open", label: t("tickets.statsUrgent"), value: stats.urgent_open, priority: "urgent"},
        {key: "created_today", label: t("tickets.statsCreatedToday"), value: stats.created_today},
    ] : [];

    return (
        <div className="tickets-container page-enter">
            <h1 className="gradient-text">{t("tickets.title")}</h1>
            <p className="tickets-subtitle">{t("tickets.subtitle")}</p>
            <div className="toolbar">
                {canCreate && (
                    <button onClick={() => setShowCreate(true)}>
                        <Plus size={16} />{t("tickets.create")}
                    </button>
                )}
                <Link className="btn-ghost" href="/admin/departments">
                    <Building2 size={16} /> {t("tickets.departments")}
                </Link>
            </div>

            <div className="tickets-stats">
                {statCards.map((card) => (
                    <button
                        key={card.key}
                        type="button"
                        className="tickets-stat glass-card"
                        onClick={() => applyFilters({
                            ...filters,
                            status: card.status || "",
                            priority: card.priority || "",
                            assignee_id: card.assignee || "",
                            unread_only: !!card.unread,
                        })}
                    >
                        <span className="tickets-stat-value">{formatNumber(card.value, lang)}</span>
                        <span className="tickets-stat-label">{card.label}</span>
                    </button>
                ))}
            </div>

            <div className="tickets-filters glass-card">
                <input
                    type="search" autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true"
                    placeholder={t("tickets.searchPlaceholder")}
                    value={filters.search}
                    onChange={(e) => onSearch(e.target.value)}
                />
                <select value={filters.status} onChange={(e) => applyFilters({...filters, status: e.target.value})}>
                    <option value="">{t("tickets.allStatuses")}</option>
                    {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
                </select>
                <select value={filters.priority} onChange={(e) => applyFilters({...filters, priority: e.target.value})}>
                    <option value="">{t("tickets.allPriorities")}</option>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
                </select>
                <select value={filters.department_id} onChange={(e) => applyFilters({...filters, department_id: e.target.value})}>
                    <option value="">{t("tickets.allDepartments")}</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{deptName(d, lang)}</option>)}
                </select>
                <select value={filters.assignee_id} onChange={(e) => applyFilters({...filters, assignee_id: e.target.value})}>
                    <option value="">{t("tickets.allAssignees")}</option>
                    <option value="-1">{t("tickets.unassigned")}</option>
                    {assignees.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                <label className="field-label">
                    <span>{t("tickets.dateFrom")}</span>
                    <DatePicker value={filters.date_from} onChange={(iso) => applyFilters({...filters, date_from: iso})} lang={lang} ariaLabel={t("tickets.dateFrom")} />
                </label>
                <label className="field-label">
                    <span>{t("tickets.dateTo")}</span>
                    <DatePicker value={filters.date_to} onChange={(iso) => applyFilters({...filters, date_to: iso})} lang={lang} ariaLabel={t("tickets.dateTo")} />
                </label>
                <ToggleSwitch
                    checked={filters.unread_only}
                    onChange={(value) => applyFilters({...filters, unread_only: value})}
                    label={t("tickets.unreadOnly")}
                />
                <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => applyFilters({
                        search: "", status: "", priority: "", department_id: "",
                        assignee_id: "", date_from: "", date_to: "", unread_only: false,
                    })}
                >
                    {t("tickets.clearFilters")}
                </button>
            </div>

            {loading ? (
                <p className="dashboard-empty">{t("common.loading")}</p>
            ) : tickets.length === 0 ? (
                <EmptyState title={t("tickets.noTickets")} />
            ) : (
                <ul className="tickets-list">
                    {tickets.map((ticket) => (
                        <li key={ticket.id}>
                            <button type="button" className="ticket-row glass-card" onClick={() => openDetail(ticket)}>
                                <span className="ticket-row-main">
                                    <span className="ticket-subject">
                                        {ticket.admin_unread && <span className="ticket-unread-dot" aria-label={t("tickets.unread")} />}
                                        #{formatNumber(ticket.id, lang)} — {ticket.subject}
                                    </span>
                                    <span className="ticket-meta">
                                        {ticket.customer_name || ""}
                                        {ticket.customer_mobile ? ` · ${ticket.customer_mobile}` : ""}
                                        {(lang === "fa" ? ticket.department_name_fa : ticket.department_name_en)
                                            ? ` · ${lang === "fa" ? ticket.department_name_fa : ticket.department_name_en}` : ""}
                                        {ticket.assignee_name ? ` · ${ticket.assignee_name}` : ` · ${t("tickets.unassigned")}`}
                                    </span>
                                    <span className="ticket-meta">
                                        {t("tickets.createdAt")}: {formatDateTime(ticket.created_at, lang)}
                                        {ticket.last_reply_at ? ` · ${t("tickets.lastReply")}: ${formatDateTime(ticket.last_reply_at, lang)}` : ""}
                                    </span>
                                </span>
                                <span className="ticket-badges">
                                    <span className={`badge ticket-status-${ticket.status}`}>{statusLabel(ticket.status)}</span>
                                    <span className={`badge ticket-priority-${ticket.priority}`}>{priorityLabel(ticket.priority)}</span>
                                    {ticket.attachment_count > 0 && (
                                        <span className="badge"><Paperclip size={12} /> {formatNumber(ticket.attachment_count, lang)}</span>
                                    )}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            <Modal open={showCreate} title={t("tickets.createForCustomer")} onClose={() => setShowCreate(false)} wide>
                <div className="ticket-form">
                    <label className="field-label">
                        <span>{t("tickets.subject")}</span>
                        <input value={createForm.subject} onChange={(e) => setCreateForm({...createForm, subject: e.target.value})} />
                    </label>
                    <CustomerSelector
                        value={createForm.customer_id ? {id: createForm.customer_id} : null}
                        onChange={(customer) => setCreateForm((prev) => customer ? {
                            ...prev,
                            customer_id: customer.id,
                            customer_name: customer.company_name || customer.full_name || "",
                            customer_mobile: customer.mobile || "",
                            customer_email: customer.email || "",
                        } : {...prev, customer_id: ""})}
                    />
                    <p className="hint">{t("tickets.customerSearchHint")}</p>
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("tickets.customerName")}</span>
                            <input value={createForm.customer_name} onChange={(e) => setCreateForm({...createForm, customer_name: e.target.value})} />
                        </label>
                    </div>
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("tickets.customerMobile")}</span>
                            <input dir="ltr" value={createForm.customer_mobile} onChange={(e) => setCreateForm({...createForm, customer_mobile: e.target.value})} />
                        </label>
                        <label className="field-label">
                            <span>{t("tickets.customerEmail")}</span>
                            <input dir="ltr" type="email" value={createForm.customer_email} onChange={(e) => setCreateForm({...createForm, customer_email: e.target.value})} />
                        </label>
                    </div>
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("tickets.department")}</span>
                            <select value={createForm.department_id} onChange={(e) => setCreateForm({...createForm, department_id: e.target.value})}>
                                <option value="">{t("tickets.noDepartment")}</option>
                                {activeDepartments.map((d) => <option key={d.id} value={d.id}>{deptName(d, lang)}</option>)}
                            </select>
                        </label>
                        <label className="field-label">
                            <span>{t("tickets.priority")}</span>
                            <select value={createForm.priority} onChange={(e) => setCreateForm({...createForm, priority: e.target.value})}>
                                <option value="">{t("departments.defaultPriority")}</option>
                                {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
                            </select>
                        </label>
                        <label className="field-label">
                            <span>{t("tickets.assignee")}</span>
                            <select value={createForm.assignee_id} onChange={(e) => setCreateForm({...createForm, assignee_id: e.target.value})}>
                                <option value="">{t("tickets.unassigned")}</option>
                                {assignees.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select>
                        </label>
                    </div>
                    <label className="field-label">
                        <span>{t("tickets.message")}</span>
                        <textarea rows={5} value={createForm.message} onChange={(e) => setCreateForm({...createForm, message: e.target.value})} />
                    </label>
                    <label className="field-label">
                        <span>{t("tickets.attachment")}</span>
                        <label className="ticket-file-picker">
                            <Paperclip size={15} />
                            <span>{createFile ? createFile.name : t("tickets.chooseFile")}</span>
                            <input type="file" hidden onChange={(e) => setCreateFile(e.target.files[0] || null)} />
                        </label>
                        <span className="hint">{t("tickets.attachmentHint")}</span>
                    </label>
                    <div className="ticket-notify">
                        <ToggleSwitch checked={createForm.notify_sms} onChange={(v) => setCreateForm({...createForm, notify_sms: v})} label={t("tickets.notifySms")} />
                        <ToggleSwitch checked={createForm.notify_email} onChange={(v) => setCreateForm({...createForm, notify_email: v})} label={t("tickets.notifyEmail")} />
                        <span className="hint">{t("tickets.notifyHint")}</span>
                    </div>
                    <div className="ticket-form-actions">
                        <button type="button" className="btn-ghost" onClick={() => setShowCreate(false)}>{t("common.cancel")}</button>
                        <button type="button" disabled={busy} onClick={handleCreate}>{t("tickets.create")}</button>
                    </div>
                </div>
            </Modal>

            <Modal
                open={detail !== null}
                title={detail ? `#${detail.id} — ${detail.subject}` : ""}
                onClose={() => setDetail(null)}
                wide
            >
                {detail && (
                    <div className="ticket-detail">
                        <div className="ticket-detail-meta">
                            <span><strong>{t("tickets.customer")}:</strong> {detail.customer_name || "—"}
                                {detail.customer_mobile ? ` · ${detail.customer_mobile}` : ""}
                                {detail.customer_email ? ` · ${detail.customer_email}` : ""}</span>
                            <span><strong>{t("tickets.createdAt")}:</strong> {formatDateTime(detail.created_at, lang)}</span>
                            <span className={`badge ticket-status-${detail.status}`}>{statusLabel(detail.status)}</span>
                            <span className={`badge ticket-priority-${detail.priority}`}>{priorityLabel(detail.priority)}</span>
                        </div>

                        {canUpdate && (
                            <div className="form-row ticket-controls">
                                <label className="field-label">
                                    <span>{t("tickets.status")}</span>
                                    <select value={detail.status} onChange={(e) => handleUpdate({status: e.target.value})}>
                                        {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
                                    </select>
                                </label>
                                <label className="field-label">
                                    <span>{t("tickets.priority")}</span>
                                    <select value={detail.priority} onChange={(e) => handleUpdate({priority: e.target.value})}>
                                        {PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
                                    </select>
                                </label>
                                <label className="field-label">
                                    <span>{t("tickets.department")}</span>
                                    <select
                                        value={detail.department_id || ""}
                                        onChange={(e) => handleUpdate({department_id: e.target.value ? Number(e.target.value) : null})}
                                    >
                                        <option value="">{t("tickets.noDepartment")}</option>
                                        {departments.map((d) => <option key={d.id} value={d.id}>{deptName(d, lang)}</option>)}
                                    </select>
                                </label>
                                <label className="field-label">
                                    <span>{t("tickets.assignee")}</span>
                                    <select
                                        value={detail.assignee_id || ""}
                                        onChange={(e) => handleUpdate({assignee_id: e.target.value ? Number(e.target.value) : null})}
                                    >
                                        <option value="">{t("tickets.unassigned")}</option>
                                        {assignees.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                                    </select>
                                </label>
                            </div>
                        )}

                        <div className="ticket-thread">
                            {(detail.messages || []).length === 0 ? (
                                <p className="dashboard-empty">{t("tickets.noMessages")}</p>
                            ) : detail.messages.map((message) => (
                                <div
                                    key={message.id}
                                    className={`ticket-message${message.is_internal_note ? " ticket-message-note" : ""}${message.author_type === "customer" ? " ticket-message-customer" : ""}`}
                                >
                                    <div className="ticket-message-head">
                                        <strong>
                                            {message.is_internal_note
                                                ? t("tickets.internalNote")
                                                : (message.author_name || (message.author_type === "customer" ? t("tickets.byCustomer") : t("tickets.byAdmin")))}
                                        </strong>
                                        <span>{formatDateTime(message.created_at, lang)}</span>
                                    </div>
                                    <p className="ticket-message-body">{message.body}</p>
                                    {(message.attachments || []).map((attachment) => (
                                        <button
                                            key={attachment.id}
                                            type="button"
                                            className="btn-ghost ticket-attachment"
                                            onClick={() => downloadAttachment(attachment)}
                                        >
                                            <Download size={14} /> {attachment.filename}
                                        </button>
                                    ))}
                                </div>
                            ))}
                        </div>

                        {(detail.attachments || []).filter((a) => !a.message_id).length > 0 && (
                            <div className="ticket-attachments">
                                <strong>{t("tickets.attachments")}</strong>
                                {detail.attachments.filter((a) => !a.message_id).map((attachment) => (
                                    <button
                                        key={attachment.id}
                                        type="button"
                                        className="btn-ghost ticket-attachment"
                                        onClick={() => downloadAttachment(attachment)}
                                    >
                                        <Download size={14} /> {attachment.filename}
                                    </button>
                                ))}
                            </div>
                        )}

                        {detail.status === "closed" && (
                            <p className="hint">{t("tickets.closedHint")}</p>
                        )}

                        {canReply && (
                            <div className="ticket-reply">
                                <div className="ticket-reply-tabs">
                                    <button
                                        type="button"
                                        className={replyMode === "reply" ? "ticket-tab active" : "ticket-tab"}
                                        onClick={() => setReplyMode("reply")}
                                    >
                                        {t("tickets.reply")}
                                    </button>
                                    <button
                                        type="button"
                                        className={replyMode === "note" ? "ticket-tab active" : "ticket-tab"}
                                        onClick={() => setReplyMode("note")}
                                    >
                                        {t("tickets.internalNote")}
                                    </button>
                                </div>
                                {replyMode === "note" && <p className="hint">{t("tickets.internalNoteHint")}</p>}
                                <textarea
                                    rows={4}
                                    placeholder={replyMode === "note" ? t("tickets.notePlaceholder") : t("tickets.replyPlaceholder")}
                                    value={replyBody}
                                    onChange={(e) => setReplyBody(e.target.value)}
                                />
                                <label className="field-label">
                                    <span>{t("tickets.attachment")}</span>
                                    <label className="ticket-file-picker">
                                        <Paperclip size={15} />
                                        <span>{replyFile ? replyFile.name : t("tickets.chooseFile")}</span>
                                        <input type="file" hidden onChange={(e) => setReplyFile(e.target.files[0] || null)} />
                                    </label>
                                </label>
                                {replyMode === "reply" && (
                                    <div className="ticket-notify">
                                        <ToggleSwitch checked={notifySms} onChange={setNotifySms} label={t("tickets.notifySms")} />
                                        <ToggleSwitch checked={notifyEmail} onChange={setNotifyEmail} label={t("tickets.notifyEmail")} />
                                        <span className="hint">{t("tickets.notifyHint")}</span>
                                    </div>
                                )}
                                <div className="ticket-form-actions">
                                    {canUpdate && detail.status !== "closed" && (
                                        <button type="button" className="btn-ghost" onClick={() => handleUpdate({status: "closed"})}>
                                            {t("tickets.closeTicket")}
                                        </button>
                                    )}
                                    {canUpdate && detail.status === "closed" && (
                                        <button type="button" className="btn-ghost" onClick={() => handleUpdate({status: "open"})}>
                                            {t("tickets.reopenTicket")}
                                        </button>
                                    )}
                                    {canDelete && (
                                        <button type="button" className="delete-btn" onClick={() => setPendingDelete(detail.id)}>
                                            <Trash2 size={14} /> {t("common.delete")}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        disabled={busy || !replyBody.trim() || (detail.status === "closed" && replyMode === "reply")}
                                        onClick={handleReply}
                                    >
                                        {replyMode === "note" ? t("tickets.addNote") : t("tickets.sendReply")}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            <ConfirmModal
                open={pendingDelete !== null}
                message={t("tickets.confirmDelete")}
                confirmLabel={t("common.delete")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDelete(id); }}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
}

export default Tickets;
