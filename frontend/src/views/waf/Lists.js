"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, post, del} from "../../utils/api";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {Pagination, downloadText, useWaf} from "./shared";

/** Black/White list tab: 6 sub-tabs (IP/UA/URL × white/black) with
 *  the aaPanel add form (IP type v4/v6, start/end, remarks),
 *  import/export/empty, search, table + delete, pagination and the
 *  help notes from the screenshot. Mutations are main-admin only. */

const KINDS = [
    ["ip-whitelist", "waf.listIpWhite"],
    ["ip-blacklist", "waf.listIpBlack"],
    ["ua-whitelist", "waf.listUaWhite"],
    ["ua-blacklist", "waf.listUaBlack"],
    ["url-whitelist", "waf.listUrlWhite"],
    ["url-blacklist", "waf.listUrlBlack"],
];
const PER_PAGE = 10;

export default function Lists() {
    const {t, lang, isMainAdmin, reportApply} = useWaf();
    const {toast} = useToast();
    const [kind, setKind] = useState("ip-whitelist");
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [ipType, setIpType] = useState("v4");
    const [form, setForm] = useState({value: "", end_value: "", remarks: ""});
    const [busy, setBusy] = useState(false);
    const [pendingDelete, setPendingDelete] = useState(null);
    const [confirmEmpty, setConfirmEmpty] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [importText, setImportText] = useState("");
    const seqRef = useRef(0);

    const isIp = kind.startsWith("ip-");
    const isUa = kind.startsWith("ua-");

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get(`/waf/lists/${kind}`);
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
    }, [kind, t]);

    useEffect(() => { load(); }, [load]);

    const filtered = useMemo(() => {
        const needle = search.trim().toLowerCase();
        if (!needle) return items;
        return items.filter((item) => [item.value, item.end_value, item.remarks]
            .some((v) => v && String(v).toLowerCase().includes(needle)));
    }, [items, search]);
    const pageItems = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);

    const mutate = async (fn, successKey, after) => {
        setBusy(true);
        try {
            const res = await fn();
            reportApply(res);
            toast.success(t(successKey));
            if (after) after(res);
            await load();
            return true;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const addItem = async (e) => {
        e.preventDefault();
        if (!form.value.trim()) return;
        const payload = {value: form.value.trim(), remarks: form.remarks.trim() || null};
        if (isIp && form.end_value.trim()) payload.end_value = form.end_value.trim();
        const ok = await mutate(() => post(`/waf/lists/${kind}`, payload), "waf.addedMsg");
        if (ok) setForm({value: "", end_value: "", remarks: ""});
    };

    const exportList = async () => {
        try {
            const res = await get(`/waf/lists/${kind}/export`);
            downloadText(`waf-${kind}.txt`, (res && res.text) || "");
            toast.success(t("waf.exportedMsg"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const importList = async (e) => {
        e.preventDefault();
        const ok = await mutate(
            () => post(`/waf/lists/${kind}/import`, {text: importText}),
            "waf.importedMsg",
            (res) => {
                if (res && (res.added != null || res.skipped != null)) {
                    toast.info(t("waf.importResult")
                        .replace("{added}", String(res.added ?? 0))
                        .replace("{skipped}", String(res.skipped ?? 0)));
                }
            },
        );
        if (ok) { setImportOpen(false); setImportText(""); }
    };

    const valueLabel = isUa ? t("waf.uaValue") : t("waf.urlValue");
    const kindLabel = t(KINDS.find(([k]) => k === kind)[1]);

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabLists")}>
            <div className="waf-toolbar">
                <div className="waf-subtabs" role="tablist" aria-label={t("waf.tabLists")}>
                    {KINDS.map(([value, key]) => (
                        <button key={value} type="button" role="tab" aria-selected={kind === value}
                            className={kind === value ? "active" : ""}
                            onClick={() => { setKind(value); setPage(1); setSearch(""); }}>
                            {t(key)}
                        </button>
                    ))}
                </div>
            </div>

            {isMainAdmin && (
                <form className="waf-inline-form" onSubmit={addItem} style={{marginBottom: 18}}>
                    <strong>{t("waf.addToList").replace("{list}", kindLabel)}</strong>
                    {isIp && (
                        <div className="waf-subtabs" role="tablist" aria-label={t("waf.ipType")}>
                            <button type="button" className={ipType === "v4" ? "active" : ""}
                                onClick={() => setIpType("v4")}>IPv4</button>
                            <button type="button" className={ipType === "v6" ? "active" : ""}
                                onClick={() => setIpType("v6")}>IPv6</button>
                        </div>
                    )}
                    <label>
                        {isIp ? t("waf.startIp") : valueLabel}
                        <input dir="ltr" value={form.value} required
                            placeholder={isIp ? (ipType === "v4" ? "192.168.1.1" : "2001:db8::1") : ""}
                            onChange={(e) => setForm({...form, value: e.target.value})} />
                    </label>
                    {isIp && (
                        <label>
                            {t("waf.endIp")}
                            <input dir="ltr" value={form.end_value}
                                placeholder={ipType === "v4" ? "192.168.1.24" : "2001:db8::ff"}
                                onChange={(e) => setForm({...form, end_value: e.target.value})} />
                        </label>
                    )}
                    <label>
                        {t("waf.remarks")}
                        <input value={form.remarks}
                            onChange={(e) => setForm({...form, remarks: e.target.value})} />
                    </label>
                    <div>
                        <button type="submit" disabled={busy}>{t("common.add")}</button>
                    </div>
                </form>
            )}

            <div className="waf-toolbar">
                {isMainAdmin && (
                    <>
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={() => setImportOpen(true)}>{t("waf.import")}</button>
                        <button type="button" className="btn-ghost" disabled={busy}
                            onClick={exportList}>{t("waf.export")}</button>
                        <button type="button" className="btn-ghost" disabled={busy || items.length === 0}
                            onClick={() => setConfirmEmpty(true)}>{t("waf.emptyList")}</button>
                    </>
                )}
                <span className="spacer" />
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" className="waf-search" value={search} placeholder={t("waf.listSearch")}
                    aria-label={t("common.search")}
                    onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>

            {error && <div className="glass-card waf-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={5} /> : pageItems.length === 0 ? (
                <EmptyState title={search ? t("common.noResults") : t("common.noData")} />
            ) : (
                <div className="waf-table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{isIp ? t("waf.startEndIp") : valueLabel}</th>
                                {isIp && <th>{t("waf.ipType")}</th>}
                                <th>{t("waf.remarks")}</th>
                                {isMainAdmin && <th>{t("common.actions")}</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {pageItems.map((item) => (
                                <tr key={item.id}>
                                    <td className="waf-mono">
                                        {item.value}{item.end_value ? ` - ${item.end_value}` : ""}
                                    </td>
                                    {isIp && <td>{String(item.value).includes(":") ? "IPv6" : "IPv4"}</td>}
                                    <td>{item.remarks || "—"}</td>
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

            <Pagination page={page} total={filtered.length} perPage={PER_PAGE}
                onPage={setPage} t={t} lang={lang} />

            <ul className="waf-help">
                {isIp ? (
                    <>
                        <li>{t("waf.helpIp1")}</li>
                        <li>{t("waf.helpIp2")}</li>
                        <li>{t("waf.helpIp3")}</li>
                        <li>{t("waf.helpIp4")}</li>
                    </>
                ) : (
                    <li>{isUa ? t("waf.helpUa") : t("waf.helpUrl")}</li>
                )}
            </ul>
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={importOpen} title={t("waf.importTitle")} onClose={() => setImportOpen(false)}>
                <form className="waf-form" onSubmit={importList}>
                    <p className="waf-hint" style={{margin: 0}}>{t("waf.importHint")}</p>
                    <label>
                        {t("waf.importText")}
                        <textarea dir="ltr" rows={8} value={importText}
                            onChange={(e) => setImportText(e.target.value)} />
                    </label>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={() => setImportOpen(false)}>
                            {t("common.cancel")}
                        </button>
                        <button type="submit" disabled={busy}>{t("waf.import")}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("common.delete")}
                message={pendingDelete ? t("waf.deleteItemConfirm").replace("{value}", pendingDelete.value) : ""}
                confirmLabel={t("common.delete")}
                onConfirm={() => {
                    const item = pendingDelete;
                    setPendingDelete(null);
                    mutate(() => del(`/waf/lists/${kind}/${item.id}`), "waf.deletedMsg");
                }}
                onCancel={() => setPendingDelete(null)}
            />
            <ConfirmModal
                open={confirmEmpty}
                title={t("waf.emptyList")}
                message={t("waf.emptyConfirm").replace("{list}", kindLabel)}
                confirmLabel={t("waf.emptyList")}
                onConfirm={() => {
                    setConfirmEmpty(false);
                    mutate(() => post(`/waf/lists/${kind}/clear`, {}), "waf.emptiedMsg");
                }}
                onCancel={() => setConfirmEmpty(false)}
            />
        </section>
    );
}
