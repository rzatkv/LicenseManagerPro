"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post, put, del} from "../../utils/api";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {StateBadge, Switch, fmtNum, useWaf} from "./shared";

/** Custom Rules tab: named interception rules with a condition
 *  builder (field / operator / value rows, header name for the
 *  header field), hits, copy/edit/delete and the priority note
 *  (aaPanel Custom rules screenshot). Mutations are main-admin only. */

const FIELDS = ["country", "method", "ua", "header", "uri", "param", "ip_range"];
const ACTION_CODES = [403, 444, 404, 503, 502];
const emptyCondition = () => ({field: "uri", operator: "contains", value: "", header_name: ""});

export default function Custom() {
    const {t, lang, isMainAdmin, reportApply} = useWaf();
    const {toast} = useToast();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get("/waf/custom");
            if (seq !== seqRef.current) return;
            setItems(res && Array.isArray(res.items) ? res.items : []);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setItems([]);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    const mutate = async (fn, successKey) => {
        setBusy(true);
        try {
            const res = await fn();
            reportApply(res);
            toast.success(t(successKey));
            await load();
            return true;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const fieldLabel = (field) => t(`waf.field.${field}`);
    const conditionsSummary = (conditions) => (conditions || [])
        .map((c) => fieldLabel(c.field)).join(lang === "fa" ? "، " : ", ");

    const openAdd = () => setForm({
        id: null, name: "", action_status: "403", conditions: [emptyCondition()],
    });
    const openEdit = (item) => setForm({
        id: item.id,
        name: item.name,
        action_status: String(item.action_status),
        conditions: (item.conditions && item.conditions.length ? item.conditions : [emptyCondition()])
            .map((c) => ({
                field: c.field, operator: c.operator, value: c.value,
                header_name: c.header_name || "",
            })),
    });

    const setCondition = (index, patch) => {
        setForm((f) => ({
            ...f,
            conditions: f.conditions.map((c, i) => (i === index ? {...c, ...patch} : c)),
        }));
    };

    const submitForm = async (e) => {
        e.preventDefault();
        const conditions = form.conditions
            .filter((c) => c.value.trim())
            .map((c) => {
                const out = {field: c.field, operator: c.operator, value: c.value.trim()};
                if (c.field === "header") out.header_name = c.header_name.trim();
                return out;
            });
        if (!form.name.trim() || conditions.length === 0) {
            toast.error(t("waf.conditionRequired"));
            return;
        }
        const payload = {
            name: form.name.trim(),
            action_status: Number(form.action_status),
            conditions,
        };
        const ok = form.id == null
            ? await mutate(() => post("/waf/custom", payload), "waf.addedMsg")
            : await mutate(() => put(`/waf/custom/${form.id}`, payload), "waf.updatedMsg");
        if (ok) setForm(null);
    };

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabCustom")}>
            {isMainAdmin && (
                <div className="waf-toolbar">
                    <button type="button" disabled={busy} onClick={openAdd}>
                        {t("waf.addCustom")}
                    </button>
                </div>
            )}
            {error && <div className="glass-card waf-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={5} /> : items.length === 0 ? (
                <EmptyState title={t("common.noData")} />
            ) : (
                <div className="waf-table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("waf.ruleName")}</th>
                                <th>{t("common.status")}</th>
                                <th>{t("waf.hits")}</th>
                                <th>{t("waf.rule")}</th>
                                <th>{t("waf.executeAction")}</th>
                                {isMainAdmin && <th>{t("common.actions")}</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item) => (
                                <tr key={item.id}>
                                    <td>{item.name}</td>
                                    <td>
                                        <span style={{display: "inline-flex", alignItems: "center", gap: 8}}>
                                            {isMainAdmin ? (
                                                <Switch small checked={!!item.enabled} disabled={busy}
                                                    label={item.name}
                                                    onChange={(value) => mutate(
                                                        () => put(`/waf/custom/${item.id}`, {enabled: value}),
                                                        "waf.updatedMsg")} />
                                            ) : <StateBadge on={!!item.enabled} t={t} />}
                                            <span className="waf-hint" style={{margin: 0}}>
                                                {item.enabled ? t("waf.running") : t("waf.stopped")}
                                            </span>
                                        </span>
                                    </td>
                                    <td>{fmtNum(item.hits, lang)}</td>
                                    <td>{conditionsSummary(item.conditions)}</td>
                                    <td>{t("waf.intercept")} ({t(`waf.code${item.action_status}`)})</td>
                                    {isMainAdmin && (
                                        <td>
                                            <span className="waf-row-actions">
                                                <button type="button" className="waf-link-btn" disabled={busy}
                                                    onClick={() => mutate(
                                                        () => post(`/waf/custom/${item.id}/copy`, {}),
                                                        "waf.copiedMsg")}>
                                                    {t("common.copy")}
                                                </button>
                                                <button type="button" className="waf-link-btn" disabled={busy}
                                                    onClick={() => openEdit(item)}>
                                                    {t("common.edit")}
                                                </button>
                                                <button type="button" className="waf-link-btn danger" disabled={busy}
                                                    onClick={() => setPendingDelete(item)}>
                                                    {t("common.delete")}
                                                </button>
                                            </span>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <ul className="waf-help">
                <li>{t("waf.customPriority")}</li>
                <li>{t("waf.customPriority2")}</li>
            </ul>
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={!!form} wide
                title={form && form.id == null ? t("waf.addCustom") : t("waf.editCustom")}
                onClose={() => setForm(null)}>
                {form && (
                    <form className="waf-form" onSubmit={submitForm}>
                        <div className="form-grid">
                            <label>
                                {t("waf.ruleName")}
                                <input value={form.name} required
                                    onChange={(e) => setForm({...form, name: e.target.value})} />
                            </label>
                            <label>
                                {t("waf.executeAction")}
                                <select value={form.action_status}
                                    onChange={(e) => setForm({...form, action_status: e.target.value})}>
                                    {ACTION_CODES.map((code) => (
                                        <option key={code} value={code}>{t(`waf.code${code}`)}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <strong>{t("waf.conditions")}</strong>
                        {form.conditions.map((condition, index) => (
                            <div key={index} className="waf-condition-row">
                                <label>
                                    {t("waf.conditionField")}
                                    <select value={condition.field}
                                        onChange={(e) => setCondition(index, {field: e.target.value})}>
                                        {FIELDS.map((field) => (
                                            <option key={field} value={field}>{fieldLabel(field)}</option>
                                        ))}
                                    </select>
                                </label>
                                {condition.field === "header" && (
                                    <label>
                                        {t("waf.headerName")}
                                        <input dir="ltr" value={condition.header_name}
                                            placeholder="X-Custom-Header"
                                            onChange={(e) => setCondition(index, {header_name: e.target.value})} />
                                    </label>
                                )}
                                <label>
                                    {t("waf.conditionOperator")}
                                    <select value={condition.operator}
                                        onChange={(e) => setCondition(index, {operator: e.target.value})}>
                                        <option value="contains">{t("waf.opContains")}</option>
                                        <option value="equals">{t("waf.opEquals")}</option>
                                    </select>
                                </label>
                                <label>
                                    {t("waf.conditionValue")}
                                    <input dir="ltr" value={condition.value}
                                        onChange={(e) => setCondition(index, {value: e.target.value})} />
                                </label>
                                <button type="button" className="btn-ghost"
                                    disabled={form.conditions.length <= 1}
                                    onClick={() => setForm((f) => ({
                                        ...f,
                                        conditions: f.conditions.filter((_, i) => i !== index),
                                    }))}>
                                    {t("common.delete")}
                                </button>
                            </div>
                        ))}
                        <div>
                            <button type="button" className="btn-ghost"
                                onClick={() => setForm((f) => ({
                                    ...f, conditions: [...f.conditions, emptyCondition()],
                                }))}>
                                {t("waf.addCondition")}
                            </button>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
                                {t("common.cancel")}
                            </button>
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("common.delete")}
                message={pendingDelete ? t("waf.deleteItemConfirm").replace("{value}", pendingDelete.name) : ""}
                confirmLabel={t("common.delete")}
                onConfirm={() => {
                    const item = pendingDelete;
                    setPendingDelete(null);
                    mutate(() => del(`/waf/custom/${item.id}`), "waf.deletedMsg");
                }}
                onCancel={() => setPendingDelete(null)}
            />
        </section>
    );
}
