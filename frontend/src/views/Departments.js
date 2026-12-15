"use client";
import React, {useState} from "react";
import Link from "next/link";
import {get, post, put, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {hasPermission} from "../utils/auth";
import {formatNumber} from "../utils/format";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import ToggleSwitch from "../components/ToggleSwitch";
import "../styles/Tickets.css";
import {Plus, LifeBuoy} from "lucide-react";

const PRIORITIES = ["low", "medium", "high", "urgent"];
const emptyForm = {
    name_fa: "", name_en: "", description_fa: "", description_en: "",
    is_active: true, sort_order: 0, default_priority: "medium",
};

function Departments() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [departments, setDepartments] = useState([]);
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [form, setForm] = useState(emptyForm);
    const [busy, setBusy] = useState(false);
    const [pendingDelete, setPendingDelete] = useState(null);

    const canWrite = hasPermission("departments:write");
    const canDelete = hasPermission("departments:delete");

    const {loading, reload} = useListFetch(
        async () => get("/departments"),
        [],
        {
            onData: (data) => setDepartments(Array.isArray(data) ? data : []),
            onError: () => setDepartments([]),
        },
    );

    const openCreate = () => {
        setEditingId(null);
        setForm(emptyForm);
        setShowForm(true);
    };

    const openEdit = (dept) => {
        setEditingId(dept.id);
        setForm({
            name_fa: dept.name_fa || "", name_en: dept.name_en || "",
            description_fa: dept.description_fa || "",
            description_en: dept.description_en || "",
            is_active: !!dept.is_active,
            sort_order: dept.sort_order ?? 0,
            default_priority: dept.default_priority || "medium",
        });
        setShowForm(true);
    };

    const handleSave = async () => {
        if (!form.name_fa.trim() || !form.name_en.trim()) {
            toast.error(t("departments.requiredFields"));
            return;
        }
        setBusy(true);
        try {
            const payload = {
                name_fa: form.name_fa.trim(),
                name_en: form.name_en.trim(),
                description_fa: form.description_fa.trim() || null,
                description_en: form.description_en.trim() || null,
                is_active: form.is_active,
                sort_order: Number(form.sort_order) || 0,
                default_priority: form.default_priority,
            };
            if (editingId !== null) {
                await put(`/departments/${editingId}`, payload);
                toast.success(t("departments.updated"));
            } else {
                await post("/departments", payload);
                toast.success(t("departments.created"));
            }
            setShowForm(false);
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async (id) => {
        try {
            await del(`/departments/${id}`);
            toast.success(t("departments.deleted"));
            reload();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="tickets-container page-enter">
            <h1 className="gradient-text">{t("departments.title")}</h1>
            <p className="tickets-subtitle">{t("departments.subtitle")}</p>
            <div className="toolbar">
                {canWrite && (
                    <button onClick={openCreate}>
                        <Plus size={16} />{t("departments.create")}
                    </button>
                )}
                <Link className="btn-ghost" href="/admin/tickets">
                    <LifeBuoy size={16} /> {t("nav.tickets")}
                </Link>
            </div>

            {loading ? (
                <p className="dashboard-empty">{t("common.loading")}</p>
            ) : departments.length === 0 ? (
                <EmptyState title={t("departments.noDepartments")} />
            ) : (
                <ul className="tickets-list">
                    {departments.map((dept) => (
                        <li key={dept.id} className="ticket-row glass-card department-row">
                            <span className="ticket-row-main">
                                <span className="ticket-subject">
                                    {lang === "fa" ? dept.name_fa : dept.name_en}
                                </span>
                                <span className="ticket-meta">
                                    {lang === "fa" ? dept.name_en : dept.name_fa}
                                    {(lang === "fa" ? dept.description_fa : dept.description_en)
                                        ? ` · ${lang === "fa" ? dept.description_fa : dept.description_en}` : ""}
                                </span>
                                <span className="ticket-meta">
                                    {formatNumber(dept.ticket_count || 0, lang)} {t("departments.ticketCount")}
                                    {" · "}
                                    {formatNumber(dept.open_ticket_count || 0, lang)} {t("departments.openCount")}
                                    {" · "}
                                    {t("departments.defaultPriority")}: {t(`tickets.priority.${dept.default_priority}`)}
                                </span>
                            </span>
                            <span className="ticket-badges">
                                <span className={`badge ${dept.is_active ? "badge-success" : "badge-danger"}`}>
                                    {dept.is_active ? t("departments.active") : t("departments.inactive")}
                                </span>
                                {canWrite && (
                                    <button type="button" className="edit-btn" onClick={() => openEdit(dept)}>
                                        {t("common.edit")}
                                    </button>
                                )}
                                {canDelete && (
                                    <button type="button" className="delete-btn" onClick={() => setPendingDelete(dept.id)}>
                                        {t("common.delete")}
                                    </button>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            <Modal
                open={showForm}
                title={editingId !== null ? t("departments.edit") : t("departments.create")}
                onClose={() => setShowForm(false)}
                wide
            >
                <div className="ticket-form">
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("departments.nameFa")}</span>
                            <input value={form.name_fa} onChange={(e) => setForm({...form, name_fa: e.target.value})} />
                        </label>
                        <label className="field-label">
                            <span>{t("departments.nameEn")}</span>
                            <input value={form.name_en} onChange={(e) => setForm({...form, name_en: e.target.value})} />
                        </label>
                    </div>
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("departments.descriptionFa")}</span>
                            <textarea rows={3} value={form.description_fa} onChange={(e) => setForm({...form, description_fa: e.target.value})} />
                        </label>
                        <label className="field-label">
                            <span>{t("departments.descriptionEn")}</span>
                            <textarea rows={3} value={form.description_en} onChange={(e) => setForm({...form, description_en: e.target.value})} />
                        </label>
                    </div>
                    <div className="form-row">
                        <label className="field-label">
                            <span>{t("departments.sortOrder")}</span>
                            <input type="number" value={form.sort_order} onChange={(e) => setForm({...form, sort_order: e.target.value})} />
                        </label>
                        <label className="field-label">
                            <span>{t("departments.defaultPriority")}</span>
                            <select value={form.default_priority} onChange={(e) => setForm({...form, default_priority: e.target.value})}>
                                {PRIORITIES.map((p) => (
                                    <option key={p} value={p}>{t(`tickets.priority.${p}`)}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <ToggleSwitch
                        checked={form.is_active}
                        onChange={(value) => setForm({...form, is_active: value})}
                        label={t("departments.active")}
                    />
                    <div className="ticket-form-actions">
                        <button type="button" className="btn-ghost" onClick={() => setShowForm(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="button" disabled={busy} onClick={handleSave}>
                            {t("common.save")}
                        </button>
                    </div>
                </div>
            </Modal>

            <ConfirmModal
                open={pendingDelete !== null}
                message={t("departments.confirmDelete")}
                confirmLabel={t("common.delete")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDelete(id); }}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
}

export default Departments;
