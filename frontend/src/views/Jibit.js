"use client";
import React, {useCallback, useEffect, useMemo, useState} from "react";
import {get, post} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import EmptyState from "../components/EmptyState";
import PageAuditLogs from "../components/PageAuditLogs";
import {SearchCheck, Wallet, BarChart3} from "lucide-react";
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
 * never raw JSON. All 20 documented inquiry operations are offered,
 * grouped: card / IBAN / conversions / identity matching / postal /
 * civil registry / foreign nationals / guild / military / Sana.
 */

const BANKS = [
    "MARKAZI", "SANAT_VA_MADAN", "MELLAT", "REFAH", "MASKAN", "SEPAH",
    "KESHAVARZI", "MELLI", "TEJARAT", "SADERAT", "TOSEAH_SADERAT", "POST",
    "TOSEAH_TAAVON", "KARAFARIN", "PARSIAN", "EGHTESAD_NOVIN", "SAMAN",
    "PASARGAD", "SARMAYEH", "SINA", "MEHR_IRAN", "SHAHR", "AYANDEH",
    "GARDESHGARI", "DAY", "IRANZAMIN", "RESALAT", "MELAL", "KHAVARMIANEH",
    "NOOR", "IRAN_VENEZUELA",
];

// Field kinds drive input direction/type only; the backend validates.
const F = (name, kind, required = true) => ({name, kind, required});
const GROUPS = [
    {id: "card", ops: [{id: "cards.info", fields: [F("number", "card")]}]},
    {id: "iban", ops: [{id: "ibans.info", fields: [F("value", "iban")]}]},
    {id: "convert", ops: [
        {id: "cards.to_deposit", fields: [F("number", "card")]},
        {id: "cards.to_iban", fields: [F("number", "card")]},
        {id: "deposits.to_iban", fields: [F("bank", "bank"), F("number", "deposit")]},
        {id: "availability.card_to_iban", fields: []},
    ]},
    {id: "matching", ops: [
        {id: "matching.card_nationalcode_birthdate", fields: [F("cardNumber", "card"), F("nationalCode", "national"), F("birthDate", "birth")]},
        {id: "matching.deposit_nationalcode_birthdate", fields: [F("bank", "bank"), F("depositNumber", "deposit"), F("nationalCode", "national"), F("birthDate", "birth")]},
        {id: "matching.iban_nationalcode_birthdate", fields: [F("iban", "iban"), F("nationalCode", "national"), F("birthDate", "birth")]},
        {id: "matching.card_name", fields: [F("cardNumber", "card"), F("name", "name")]},
        {id: "matching.deposit_name", fields: [F("bank", "bank"), F("depositNumber", "deposit"), F("name", "name")]},
        {id: "matching.iban_name", fields: [F("iban", "iban"), F("name", "name")]},
        {id: "matching.nationalcode_mobile", fields: [F("nationalCode", "national"), F("mobileNumber", "mobile")]},
    ]},
    {id: "postal", ops: [
        {id: "postal.address", fields: [F("code", "postal")]},
        {id: "postal.wgs", fields: [F("code", "postal")]},
    ]},
    {id: "identity", ops: [
        {id: "identity.similarity", fields: [
            F("nationalCode", "national"), F("birthDate", "birth"),
            F("firstName", "name", false), F("lastName", "name", false),
            F("fullName", "name", false), F("fatherName", "name", false)]},
    ]},
    {id: "foreigners", ops: [{id: "foreigners.identity", fields: [F("fida", "fida")]}]},
    {id: "corporation", ops: [{id: "corporation.identity", fields: [F("code", "corp")]}]},
    {id: "military", ops: [{id: "social.msq", fields: [F("nationalCode", "national")]}]},
    {id: "sana", ops: [{id: "social.sana", fields: [F("nationalCode", "national"), F("mobileNumber", "mobile")]}]},
];
const ALL_OPS = GROUPS.flatMap((g) => g.ops.map((op) => ({...op, group: g.id})));

// Today as Jalali yyMMdd for the daily-usage report default.
function todayJalaliYyMmDd() {
    try {
        const parts = new Intl.DateTimeFormat("fa-IR-u-nu-latn", {
            year: "2-digit", month: "2-digit", day: "2-digit",
        }).formatToParts(new Date());
        const get = (type) => (parts.find((p) => p.type === type) || {}).value || "";
        return `${get("year")}${get("month")}${get("day")}`;
    } catch (e) {
        return "";
    }
}

function Jibit() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const canQuery = hasPermission("jibit:query");

    const [tab, setTab] = useState("inquiry");
    const [disabled, setDisabled] = useState(false);
    const [forbidden, setForbidden] = useState(false);
    const [balances, setBalances] = useState(null);
    const [balanceError, setBalanceError] = useState("");
    const [usageDate, setUsageDate] = useState(todayJalaliYyMmDd());
    const [usage, setUsage] = useState(null);
    const [usageBusy, setUsageBusy] = useState(false);
    const [group, setGroup] = useState("card");
    const [opId, setOpId] = useState("cards.info");
    const [values, setValues] = useState({});
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null); // {operation, result, track_id}
    const [error, setError] = useState("");

    const op = useMemo(() => ALL_OPS.find((o) => o.id === opId) || ALL_OPS[0], [opId]);
    const groupOps = useMemo(
        () => (GROUPS.find((g) => g.id === group) || GROUPS[0]).ops, [group]);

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
                `/jibit/reports/daily?yearMonthDay=${encodeURIComponent(usageDate.trim())}`);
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

    const selectGroup = (id) => {
        setGroup(id);
        const first = (GROUPS.find((g) => g.id === id) || GROUPS[0]).ops[0];
        setOpId(first.id);
        setValues({});
        setError("");
    };

    const runQuery = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const params = {};
        op.fields.forEach((field) => {
            const v = (values[field.name] || "").trim();
            if (v) params[field.name] = v;
        });
        try {
            const data = await post("/jibit/query", {operation: op.id, params});
            setResult(data);
        } catch (err) {
            if (err && err.detail && err.detail.code === "feature_disabled") {
                setDisabled(true);
            }
            setError(err.message || t("common.error"));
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
            if (key === "qualified") return value ? t("jibit.qualified") : t("jibit.notQualified");
            if (key === "registered") return value ? t("jibit.registered") : t("jibit.notRegistered");
            return value ? t("common.yes") : t("common.no");
        }
        const text = String(value);
        if (key === "bank" || key === "bankIdentifier") {
            const label = t(`jibit.bank.${text}`);
            return label === `jibit.bank.${text}` ? text : label;
        }
        if (["type", "status", "gender", "availability"].includes(key)) {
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
            // availabilityReport may arrive as a bank->status map.
            const entries = Object.entries(value);
            const isStatusMap = entries.length > 0 && entries.every(
                ([, v]) => typeof v === "string");
            return (
                <div className="jibit-result-section" key={key}>
                    <h4>{fieldLabel(key)}</h4>
                    {isStatusMap && key === "availabilityReport" ? (
                        <div className="jibit-result-rows">
                            {entries.map(([bank, status]) => (
                                <div className="jibit-result-row" key={bank}>
                                    <span className="jibit-result-label">
                                        {scalarText("bankIdentifier", bank)}
                                    </span>
                                    <span className="jibit-result-value">
                                        {scalarText("availability", status)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <>
                            {renderRows(value)}
                            {entries.map(([k, v]) =>
                                v !== null && typeof v === "object"
                                    ? renderValue(k, v) : null)}
                        </>
                    )}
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
                <button type="button" role="tab" aria-selected={tab === "log"}
                    className={tab === "log" ? "active" : ""}
                    onClick={() => setTab("log")}>{t("jibit.tabLog")}</button>
            </div>

            {tab === "log" ? (
                <PageAuditLogs scope="jibit" />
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
                                    <input dir="ltr" inputMode="numeric" maxLength={6}
                                        value={usageDate}
                                        onChange={(e) => setUsageDate(e.target.value)} />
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
                        <div className="jibit-chips" role="group" aria-label={t("jibit.tabInquiry")}>
                            {GROUPS.map((g) => (
                                <button key={g.id} type="button"
                                    data-jibit-group={g.id}
                                    className={`jibit-chip${group === g.id ? " active" : ""}`}
                                    aria-pressed={group === g.id}
                                    onClick={() => selectGroup(g.id)}>
                                    {t(`jibit.group.${g.id}`)}
                                </button>
                            ))}
                        </div>
                        <div className="jibit-ops">
                            {groupOps.map((o) => (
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
                            {op.id === "identity.similarity" && (
                                <p className="jibit-hint">{t("jibit.similarityHint")}</p>
                            )}
                            {op.id === "availability.card_to_iban" && (
                                <p className="jibit-hint">{t("jibit.availabilityHint")}</p>
                            )}
                            <div className="jibit-form-grid">
                                {op.fields.map((field) => (
                                    <label className="jibit-field" key={field.name}>
                                        {t(`jibit.field.${field.name}`)}
                                        {!field.required && (
                                            <span className="jibit-optional">
                                                {` (${t("jibit.optional")})`}
                                            </span>
                                        )}
                                        {field.kind === "bank" ? (
                                            <select
                                                value={values[field.name] || ""}
                                                required={field.required}
                                                onChange={(e) => setValues(
                                                    (v) => ({...v, [field.name]: e.target.value}))}>
                                                <option value="">{t("jibit.field.bank")}</option>
                                                {BANKS.map((bank) => (
                                                    <option key={bank} value={bank}>
                                                        {t(`jibit.bank.${bank}`)}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <input
                                                type={field.kind === "name" ? "text" : "tel"}
                                                dir={field.kind === "name" ? undefined : "ltr"}
                                                inputMode={field.kind === "name" ? undefined : "numeric"}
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

            <Modal open={result !== null} title={t("jibit.result")}
                onClose={() => setResult(null)}>
                {result && (
                    <>
                        <h3 className="jibit-result-title">
                            {t(`jibit.op.${result.operation}`)}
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
