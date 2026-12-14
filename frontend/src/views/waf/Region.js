"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, post, put, del} from "../../utils/api";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {StateBadge, Switch, countryName, useWaf} from "./shared";

/** Region tab: per-country intercept/pass restrictions with status
 *  code select (aaPanel Region screenshot). Country names localize
 *  via Intl.DisplayNames; a banner shows when GeoIP data is missing.
 *  Mutations are main-admin only. */

const STATUS_CODES = [444, 403, 404, 503, 200];

export default function Region() {
    const {t, lang, isMainAdmin, status, reportApply} = useWaf();
    const {toast} = useToast();
    const [items, setItems] = useState([]);
    const [countries, setCountries] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [addOpen, setAddOpen] = useState(false);
    const [form, setForm] = useState({country_code: "", action: "intercept", status_code: "444"});
    const [pendingDelete, setPendingDelete] = useState(null);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const [region, countryList] = await Promise.all([
                get("/waf/region"),
                get("/waf/countries").catch(() => ({items: []})),
            ]);
            if (seq !== seqRef.current) return;
            setItems(region && Array.isArray(region.items) ? region.items : []);
            setCountries(countryList && Array.isArray(countryList.items) ? countryList.items : []);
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

    const sortedCountries = useMemo(() => [...countries]
        .map((c) => ({code: c.code, label: countryName(c.code, lang)}))
        .sort((a, b) => a.label.localeCompare(b.label, lang === "fa" ? "fa" : "en")),
    [countries, lang]);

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

    const addRegion = async (e) => {
        e.preventDefault();
        if (!form.country_code) return;
        const ok = await mutate(() => post("/waf/region", {
            country_code: form.country_code,
            action: form.action,
            status_code: Number(form.status_code),
        }), "waf.addedMsg");
        if (ok) setAddOpen(false);
    };

    const codeOptions = STATUS_CODES.map((code) => (
        <option key={code} value={code}>{t(`waf.code${code}`)}</option>
    ));

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabRegion")}>
            {status && status.geoip_available === false && (
                <div className="glass-card waf-warning" role="status" style={{marginBottom: 14}}>
                    {t("waf.geoipUnavailable")}
                </div>
            )}
            <p className="waf-hint" style={{marginBottom: 14}}>{t("waf.geoipAttribution")}</p>
            {isMainAdmin && (
                <div className="waf-toolbar">
                    <button type="button" disabled={busy} onClick={() => setAddOpen(true)}>
                        {t("waf.addRegion")}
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
                                <th>{t("waf.area")}</th>
                                <th>{t("common.status")}</th>
                                <th>{t("waf.statusCode")}</th>
                                <th>{t("waf.actionType")}</th>
                                {isMainAdmin && <th>{t("common.actions")}</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item) => (
                                <tr key={item.id}>
                                    <td>{countryName(item.country_code, lang)}</td>
                                    <td>
                                        {isMainAdmin ? (
                                            <Switch small checked={!!item.enabled} disabled={busy}
                                                label={countryName(item.country_code, lang)}
                                                onChange={(value) => mutate(
                                                    () => put(`/waf/region/${item.id}`, {enabled: value}),
                                                    "waf.updatedMsg")} />
                                        ) : <StateBadge on={!!item.enabled} t={t} />}
                                    </td>
                                    <td>
                                        {isMainAdmin ? (
                                            <select value={String(item.status_code)} disabled={busy}
                                                aria-label={t("waf.statusCode")}
                                                onChange={(e) => mutate(
                                                    () => put(`/waf/region/${item.id}`,
                                                        {status_code: Number(e.target.value)}),
                                                    "waf.updatedMsg")}>
                                                {codeOptions}
                                            </select>
                                        ) : t(`waf.code${item.status_code}`)}
                                    </td>
                                    <td>{item.action === "pass" ? t("waf.pass") : t("waf.intercept")}</td>
                                    {isMainAdmin && (
                                        <td>
                                            <button type="button" className="waf-link-btn danger" disabled={busy}
                                                onClick={() => setPendingDelete(item)}>
                                                {t("common.delete")}
                                            </button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={addOpen} title={t("waf.addRegion")} onClose={() => setAddOpen(false)}>
                <form className="waf-form" onSubmit={addRegion}>
                    <div className="form-grid">
                        <label>
                            {t("waf.country")}
                            <select value={form.country_code} required
                                onChange={(e) => setForm({...form, country_code: e.target.value})}>
                                <option value="">{t("waf.selectCountry")}</option>
                                {sortedCountries.map((c) => (
                                    <option key={c.code} value={c.code}>{c.label}</option>
                                ))}
                            </select>
                        </label>
                        <label>
                            {t("waf.actionType")}
                            <select value={form.action}
                                onChange={(e) => setForm({...form, action: e.target.value})}>
                                <option value="intercept">{t("waf.intercept")}</option>
                                <option value="pass">{t("waf.pass")}</option>
                            </select>
                        </label>
                        <label>
                            {t("waf.statusCode")}
                            <select value={form.status_code}
                                onChange={(e) => setForm({...form, status_code: e.target.value})}>
                                {codeOptions}
                            </select>
                        </label>
                    </div>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setAddOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={busy}>{t("common.add")}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("common.delete")}
                message={pendingDelete
                    ? t("waf.deleteItemConfirm").replace("{value}", countryName(pendingDelete.country_code, lang))
                    : ""}
                confirmLabel={t("common.delete")}
                onConfirm={() => {
                    const item = pendingDelete;
                    setPendingDelete(null);
                    mutate(() => del(`/waf/region/${item.id}`), "waf.deletedMsg");
                }}
                onCancel={() => setPendingDelete(null)}
            />
        </section>
    );
}
