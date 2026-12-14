"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post, put, del} from "../../utils/api";
import {formatDateTimeInSystem} from "../../utils/format";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {useCron} from "./shared";

/**
 * Script Library tab (cron round): reusable shell scripts picked from
 * the task form (aaPanel "Script library"). Add/edit/view are popups,
 * delete is a confirm popup; mutations are main-admin only.
 */

export default function Scripts() {
    const {t, lang, isMainAdmin, calendarSystem, reportMutation} = useCron();
    const {toast} = useToast();
    const [scripts, setScripts] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(null);
    const [viewing, setViewing] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get("/cron/scripts");
            if (seq !== seqRef.current) return;
            setScripts(res && Array.isArray(res.scripts) ? res.scripts : []);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setScripts([]);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    const mutate = async (fn, successKey) => {
        setBusy(true);
        try {
            const res = await fn();
            const synced = reportMutation(res);
            if (synced && successKey) toast.success(t(successKey));
            await load();
            return true;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const openAdd = () => setForm({id: null, name: "", description: "", content: ""});
    const openEdit = (script) => setForm({
        id: script.id,
        name: script.name || "",
        description: script.description || "",
        content: script.content || "",
    });
    const patchForm = (patch) => setForm((f) => ({...f, ...patch}));

    const submitForm = async (e) => {
        e.preventDefault();
        if (!form.name.trim()) {
            toast.error(t("cron.errScriptName"));
            return;
        }
        if (!form.content.trim()) {
            toast.error(t("cron.errScript"));
            return;
        }
        const payload = {
            name: form.name.trim(),
            description: form.description.trim() || null,
            content: form.content,
        };
        const ok = form.id == null
            ? await mutate(() => post("/cron/scripts", payload), "cron.scriptAdded")
            : await mutate(() => put(`/cron/scripts/${form.id}`, payload), "cron.scriptUpdated");
        if (ok) setForm(null);
    };

    return (
        <section className="glass-card cron-card" aria-label={t("cron.tabScripts")}>
            {isMainAdmin && (
                <div className="cron-toolbar">
                    <button type="button" disabled={busy} onClick={openAdd}>
                        {t("cron.addScript")}
                    </button>
                </div>
            )}

            {error && <div className="glass-card cron-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={4} /> : scripts.length === 0 ? (
                <EmptyState title={t("cron.scriptsEmpty")} text={t("cron.scriptsEmptyHint")}
                    actionLabel={isMainAdmin ? t("cron.addScript") : undefined}
                    onAction={isMainAdmin ? openAdd : undefined} />
            ) : (
                <div className="cron-table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("common.name")}</th>
                                <th>{t("common.description")}</th>
                                <th>{t("common.createdAt")}</th>
                                <th>{t("common.actions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {scripts.map((script) => (
                                <tr key={script.id}>
                                    <td><div className="cron-task-name">{script.name}</div></td>
                                    <td>{script.description || "—"}</td>
                                    <td>
                                        {script.created_at
                                            ? formatDateTimeInSystem(script.created_at, calendarSystem, lang)
                                            : "—"}
                                    </td>
                                    <td>
                                        <span className="cron-row-actions">
                                            <button type="button" className="cron-link-btn" disabled={busy}
                                                onClick={() => setViewing(script)}>
                                                {t("common.view")}
                                            </button>
                                            {isMainAdmin && (
                                                <button type="button" className="cron-link-btn" disabled={busy}
                                                    onClick={() => openEdit(script)}>
                                                    {t("common.edit")}
                                                </button>
                                            )}
                                            {isMainAdmin && (
                                                <button type="button" className="cron-link-btn danger" disabled={busy}
                                                    onClick={() => setPendingDelete(script)}>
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
            {!isMainAdmin && <p className="cron-hint">{t("cron.readOnlyHint")}</p>}

            <Modal open={!!form} wide
                title={form && form.id == null ? t("cron.addScript") : t("cron.editScript")}
                onClose={() => setForm(null)}>
                {form && (
                    <form className="cron-form" onSubmit={submitForm}>
                        <div className="form-grid">
                            <label>
                                {t("cron.scriptName")}
                                <input value={form.name} placeholder={t("cron.scriptNamePlaceholder")}
                                    onChange={(e) => patchForm({name: e.target.value})} />
                            </label>
                            <label>
                                {t("common.description")}
                                <input value={form.description}
                                    onChange={(e) => patchForm({description: e.target.value})} />
                            </label>
                        </div>
                        <label>
                            {t("cron.scriptContent")}
                            <textarea className="cron-code" dir="ltr" rows={10}
                                value={form.content} placeholder={t("cron.scriptPlaceholder")}
                                onChange={(e) => patchForm({content: e.target.value})} />
                        </label>
                        <p className="cron-danger-note">{t("cron.dangerousNote")}</p>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
                                {t("common.cancel")}
                            </button>
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal open={!!viewing} wide
                title={viewing ? `${t("cron.viewScript")} — ${viewing.name}` : ""}
                onClose={() => setViewing(null)}>
                {viewing && (
                    <div className="cron-log">
                        {viewing.description && (
                            <p className="cron-hint" style={{margin: 0}}>{viewing.description}</p>
                        )}
                        <pre className="cron-output" dir="ltr">{viewing.content || t("cron.noOutput")}</pre>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost"
                                onClick={() => setViewing(null)}>
                                {t("common.close")}
                            </button>
                        </div>
                    </div>
                )}
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("common.delete")}
                message={pendingDelete
                    ? t("cron.scriptDeleteConfirm").replace("{name}", pendingDelete.name) : ""}
                confirmLabel={t("common.delete")}
                onConfirm={() => {
                    const script = pendingDelete;
                    setPendingDelete(null);
                    mutate(() => del(`/cron/scripts/${script.id}`), "cron.scriptDeleted");
                }}
                onCancel={() => setPendingDelete(null)}
            />
        </section>
    );
}
