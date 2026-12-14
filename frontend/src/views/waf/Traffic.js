"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post, put, del} from "../../utils/api";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {StateBadge, Switch, fmtNum, useWaf} from "./shared";

/** Traffic Limit tab: per-URL rate rules (aaPanel Traffic Limit
 *  screenshot) — name, trigger description, execute action, toggle,
 *  add/edit popup, help notes. Mutations are main-admin only. */

const ACTION_CODES = [503, 502, 444, 403, 404];

export default function Traffic() {
    const {t, lang, isMainAdmin, reportApply} = useWaf();
    const {toast} = useToast();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(null); // null | {id?, name, url_pattern, rate_per_sec, action_status}
    const [pendingDelete, setPendingDelete] = useState(null);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get("/waf/traffic");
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

    const submitForm = async (e) => {
        e.preventDefault();
        const payload = {
            name: form.name.trim(),
            url_pattern: form.url_pattern.trim(),
            rate_per_sec: Number(form.rate_per_sec),
            action_status: Number(form.action_status),
        };
        if (!payload.name || !payload.url_pattern || !(payload.rate_per_sec > 0)) return;
        const ok = form.id == null
            ? await mutate(() => post("/waf/traffic", payload), "waf.addedMsg")
            : await mutate(() => put(`/waf/traffic/${form.id}`, payload), "waf.updatedMsg");
        if (ok) setForm(null);
    };

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabTraffic")}>
            {isMainAdmin && (
                <div className="waf-toolbar">
                    <button type="button" disabled={busy}
                        onClick={() => setForm({id: null, name: "", url_pattern: "/", rate_per_sec: "20", action_status: "503"})}>
                        {t("waf.addRestriction")}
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
                                <th>{t("waf.triggerCondition")}</th>
                                <th>{t("waf.executeAction")}</th>
                                <th>{t("waf.hits")}</th>
                                <th>{t("common.status")}</th>
                                {isMainAdmin && <th>{t("common.actions")}</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item) => (
                                <tr key={item.id}>
                                    <td>{item.name}</td>
                                    <td>
                                        {t("waf.triggerText")
                                            .replace("{url}", item.url_pattern)
                                            .replace("{rate}", fmtNum(item.rate_per_sec, lang))}
                                    </td>
                                    <td>{t(`waf.code${item.action_status}`)}</td>
                                    <td>{fmtNum(item.hits, lang)}</td>
                                    <td>
                                        {isMainAdmin ? (
                                            <Switch small checked={!!item.enabled} disabled={busy}
                                                label={item.name}
                                                onChange={(value) => mutate(
                                                    () => put(`/waf/traffic/${item.id}`, {enabled: value}),
                                                    "waf.updatedMsg")} />
                                        ) : <StateBadge on={!!item.enabled} t={t} />}
                                    </td>
                                    {isMainAdmin && (
                                        <td>
                                            <span className="waf-row-actions">
                                                <button type="button" className="waf-link-btn" disabled={busy}
                                                    onClick={() => setForm({
                                                        id: item.id, name: item.name,
                                                        url_pattern: item.url_pattern,
                                                        rate_per_sec: String(item.rate_per_sec),
                                                        action_status: String(item.action_status),
                                                    })}>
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
                <li>{t("waf.trafficHelp1")}</li>
                <li>{t("waf.trafficHelp2")}</li>
                <li>{t("waf.trafficHelp3")}</li>
            </ul>
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={!!form} title={form && form.id == null ? t("waf.addRestriction") : t("waf.editRestriction")}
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
                                {t("waf.urlPattern")}
                                <input dir="ltr" value={form.url_pattern} required placeholder="/api/"
                                    onChange={(e) => setForm({...form, url_pattern: e.target.value})} />
                            </label>
                            <label>
                                {t("waf.ratePerSec")}
                                <input type="number" min="1" dir="ltr" value={form.rate_per_sec} required
                                    onChange={(e) => setForm({...form, rate_per_sec: e.target.value})} />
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
                    mutate(() => del(`/waf/traffic/${item.id}`), "waf.deletedMsg");
                }}
                onCancel={() => setPendingDelete(null)}
            />
        </section>
    );
}

