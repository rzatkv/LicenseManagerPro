"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post} from "../../utils/api";
import {formatDateTimeInSystem} from "../../utils/format";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import DatePicker from "../../components/DatePicker";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {Pagination, countryName, downloadText, fmtNum, reasonLabel, useWaf} from "./shared";

/** Blockade tab: interception / IP-blocking / rule-hit records with
 *  search, date filter, pagination, CSV export of the current page,
 *  clear-log, and per-row block-IP / white-URL / details actions
 *  (aaPanel Blockade screenshot). Mutations are main-admin only. */

const TYPES = [
    ["interception", "waf.subInterception"],
    ["ip_block", "waf.subIpBlock"],
    ["rule_hit", "waf.subRuleHit"],
];
const PER_PAGE = 10;

export default function Blockade() {
    const {t, lang, isMainAdmin, calendarSystem, reportApply} = useWaf();
    const {toast} = useToast();
    const [type, setType] = useState("interception");
    const [search, setSearch] = useState("");
    const [appliedSearch, setAppliedSearch] = useState("");
    const [dateMode, setDateMode] = useState("all"); // all|today|yesterday|custom
    const [customDate, setCustomDate] = useState("");
    const [page, setPage] = useState(1);
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [details, setDetails] = useState(null);
    const [confirmClear, setConfirmClear] = useState(false);
    const [busy, setBusy] = useState(false);
    const seqRef = useRef(0);

    const dateParam = dateMode === "custom" ? customDate : dateMode;

    const load = useCallback(async () => {
        if (dateMode === "custom" && !customDate) return;
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const params = new URLSearchParams({
                type, search: appliedSearch, date: dateParam,
                page: String(page), per_page: String(PER_PAGE),
            });
            const res = await get(`/waf/blockade?${params.toString()}`);
            if (seq !== seqRef.current) return;
            setItems(res && Array.isArray(res.items) ? res.items : []);
            setTotal(res && Number(res.total) ? Number(res.total) : 0);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setItems([]);
            setTotal(0);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [type, appliedSearch, dateMode, customDate, dateParam, page, t]);

    useEffect(() => { load(); }, [load]);

    const pickType = (next) => { setType(next); setPage(1); };
    const pickDate = (next) => { setDateMode(next); setPage(1); };
    const submitSearch = (e) => {
        e.preventDefault();
        setAppliedSearch(search.trim());
        setPage(1);
    };

    const mutate = async (fn, successKey) => {
        setBusy(true);
        try {
            const res = await fn();
            reportApply(res);
            toast.success(t(successKey));
            await load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const exportCsv = () => {
        const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
        const header = ["time", "ip", "country", "method", "url", "status", "reason", "ua"];
        const lines = items.map((row) => [
            new Date(row.time * 1000).toISOString(), row.ip, row.country_code || "",
            row.method, row.url, row.status, row.reason, row.ua || "",
        ].map(esc).join(","));
        downloadText(`waf-blockade-${type}-page${page}.csv`,
            [header.join(","), ...lines].join("\n"), "text/csv;charset=utf-8");
        toast.success(t("waf.exportedPage"));
    };

    const queryTimeLabel = dateMode === "all" ? t("common.all")
        : dateMode === "today" ? t("waf.today")
            : dateMode === "yesterday" ? t("waf.yesterday") : customDate;

    return (
        <section className="glass-card waf-card" aria-label={t("waf.tabBlockade")}>
            <div className="waf-toolbar">
                <div className="waf-subtabs" role="tablist" aria-label={t("waf.tabBlockade")}>
                    {TYPES.map(([value, key]) => (
                        <button key={value} type="button" role="tab" aria-selected={type === value}
                            className={type === value ? "active" : ""}
                            onClick={() => pickType(value)}>{t(key)}</button>
                    ))}
                </div>
            </div>

            <form className="waf-toolbar" onSubmit={submitSearch}>
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" className="waf-search" value={search} placeholder={t("waf.blockadeSearch")}
                    aria-label={t("common.search")}
                    onChange={(e) => setSearch(e.target.value)} />
                <button type="submit">{t("common.search")}</button>
                <button type="button" className="btn-ghost" disabled={items.length === 0}
                    onClick={exportCsv}>{t("waf.export")}</button>
                {isMainAdmin && (
                    <button type="button" className="btn-ghost" disabled={busy}
                        onClick={() => setConfirmClear(true)}>{t("waf.clearLog")}</button>
                )}
                <span className="spacer" />
                <div className="waf-subtabs" role="tablist" aria-label={t("waf.selectDate")}>
                    <button type="button" className={dateMode === "all" ? "active" : ""}
                        onClick={() => pickDate("all")}>{t("common.all")}</button>
                    <button type="button" className={dateMode === "today" ? "active" : ""}
                        onClick={() => pickDate("today")}>{t("waf.today")}</button>
                    <button type="button" className={dateMode === "yesterday" ? "active" : ""}
                        onClick={() => pickDate("yesterday")}>{t("waf.yesterday")}</button>
                    <button type="button" className={dateMode === "custom" ? "active" : ""}
                        onClick={() => pickDate("custom")}>{t("waf.selectDate")}</button>
                </div>
                {dateMode === "custom" && (
                    <DatePicker value={customDate} onChange={(v) => { setCustomDate(v); setPage(1); }}
                        lang={lang} testId="waf-blockade-date" initialSystem={calendarSystem}
                        ariaLabel={t("waf.selectDate")} />
                )}
            </form>

            <div style={{textAlign: "center", margin: "6px 0 14px"}}>
                <div style={{fontSize: 18, fontWeight: 800}}>
                    {t("waf.matchResult").replace("{n}", fmtNum(total, lang))}
                </div>
                <div className="waf-hint" style={{margin: 0}}>
                    {t("waf.queryTime")}: {queryTimeLabel}
                </div>
            </div>

            {error && <div className="glass-card waf-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={6} /> : items.length === 0 ? (
                <EmptyState title={t("common.noData")} />
            ) : (
                <div className="waf-table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("waf.startTime")}</th>
                                <th>{t("waf.userIp")}</th>
                                <th>{t("waf.method")}</th>
                                <th>URL</th>
                                <th>{t("common.status")}</th>
                                <th>{t("waf.ipLocation")}</th>
                                <th>{t("waf.filterReason")}</th>
                                <th>{t("common.actions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((row, i) => (
                                <tr key={`${row.time}-${row.ip}-${i}`}>
                                    <td>{formatDateTimeInSystem(new Date(row.time * 1000), calendarSystem, lang)}</td>
                                    <td className="waf-mono">{row.ip}</td>
                                    <td>{row.method}</td>
                                    <td className="waf-url-cell waf-mono" title={row.url}>{row.url}</td>
                                    <td>
                                        <span className="badge badge-danger">{t("waf.intercepted")}</span>{" "}
                                        {fmtNum(row.status, lang)}
                                    </td>
                                    <td>{countryName(row.country_code, lang)}</td>
                                    <td>{reasonLabel(row.reason, t)}</td>
                                    <td>
                                        <span className="waf-row-actions">
                                            {isMainAdmin && (
                                                <>
                                                    <button type="button" className="waf-link-btn" disabled={busy}
                                                        onClick={() => mutate(
                                                            () => post("/waf/blockade/block-ip", {ip: row.ip}),
                                                            "waf.ipBlockedMsg")}>
                                                        {t("waf.blockIp")}
                                                    </button>
                                                    <button type="button" className="waf-link-btn" disabled={busy}
                                                        onClick={() => mutate(
                                                            () => post("/waf/blockade/white-url", {url: row.url}),
                                                            "waf.urlWhitelistedMsg")}>
                                                        {t("waf.whiteUrl")}
                                                    </button>
                                                </>
                                            )}
                                            <button type="button" className="waf-link-btn"
                                                onClick={() => setDetails(row)}>
                                                {t("waf.details")}
                                            </button>
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Pagination page={page} total={total} perPage={PER_PAGE}
                onPage={setPage} t={t} lang={lang} />
            {!isMainAdmin && <p className="waf-hint">{t("waf.readOnlyHint")}</p>}

            <Modal open={!!details} title={t("waf.detailTitle")} onClose={() => setDetails(null)}>
                {details && (
                    <dl className="waf-detail-grid">
                        <dt>{t("waf.startTime")}</dt>
                        <dd>{formatDateTimeInSystem(new Date(details.time * 1000), calendarSystem, lang)}</dd>
                        <dt>{t("waf.userIp")}</dt><dd className="waf-mono">{details.ip}</dd>
                        <dt>{t("waf.ipLocation")}</dt><dd>{countryName(details.country_code, lang)}</dd>
                        <dt>{t("waf.method")}</dt><dd>{details.method}</dd>
                        <dt>URL</dt><dd className="waf-mono">{details.url}</dd>
                        <dt>{t("common.status")}</dt><dd>{fmtNum(details.status, lang)}</dd>
                        <dt>{t("waf.filterReason")}</dt><dd>{reasonLabel(details.reason, t)}</dd>
                        <dt>{t("waf.userAgent")}</dt><dd className="waf-mono">{details.ua || "—"}</dd>
                    </dl>
                )}
            </Modal>

            <ConfirmModal
                open={confirmClear}
                title={t("waf.clearLog")}
                message={t("waf.clearLogConfirm")}
                confirmLabel={t("waf.clearLog")}
                onConfirm={() => {
                    setConfirmClear(false);
                    mutate(() => post("/waf/blockade/clear-log", {}), "waf.logClearedMsg");
                }}
                onCancel={() => setConfirmClear(false)}
            />
        </section>
    );
}
