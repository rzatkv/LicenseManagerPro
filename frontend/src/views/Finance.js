"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post, put, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {hasPermission} from "../utils/auth";
import {formatAmount, formatPrice, normalizeCurrency} from "../utils/currency";
import {formatDate} from "../utils/format";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import "../styles/Finance.css";
import {Plus} from "lucide-react";

/** Demo-mode invoice PDF: the static demo has no backend to render
 * the official PDF, so generate a small valid PDF client-side from
 * the invoice row instead of fetch()-ing a dead API URL. Exported
 * for the Jest test. */
export function buildDemoInvoicePdf(invoice) {
    const esc = (value) => String(value == null ? "" : value)
        .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
        .replace(/[^\x20-\x7E]/g, "?");
    const lines = [
        `Invoice ${esc(invoice && invoice.serial)}`,
        `Kind: ${esc(invoice && invoice.kind)}`,
        `Status: ${esc(invoice && invoice.status)}`,
        `Customer: ${esc(invoice && invoice.customer_name)}`,
        `Total: ${esc(invoice && invoice.total)} ${esc(invoice && invoice.currency)}`,
        "Demo invoice - generated in the browser (no backend).",
    ];
    const stream = ["BT /F1 16 Tf 56 780 Td",
        ...lines.flatMap((line, i) => [
            ...(i ? ["0 -26 Td"] : []), `(${line}) Tj`]),
        "ET"].join("\n");
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            + "/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [];
    objects.forEach((body, i) => {
        offsets.push(pdf.length);
        pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
        + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
        + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`
        + `startxref\n${xref}\n%%EOF`;
    return new Blob([pdf], {type: "application/pdf"});
}

export function useCurrency() {
    const [currency, setCurrency] = useState("toman");
    useEffect(() => {
        get("/settings").then((d) => setCurrency(normalizeCurrency(d && d.system_currency))).catch(() => {});
    }, []);
    return currency;
}

export function CustomerSelector({value, onChange, initialName}) {
    const {t} = useLanguage();
    const [query, setQuery] = useState(initialName || "");
    const [results, setResults] = useState([]);
    const timer = useRef(null);
    useEffect(() => { if (initialName) setQuery(initialName); }, [initialName]);
    const search = (text) => {
        setQuery(text);
        if (value) onChange(null);
        clearTimeout(timer.current);
        if (!text.trim()) { setResults([]); return; }
        timer.current = setTimeout(async () => {
            try {
                const data = await get(`/customers?search=${encodeURIComponent(text.trim())}&skip=0&limit=10`);
                setResults(Array.isArray(data) ? data : (data.items || []));
            } catch (e) { setResults([]); }
        }, 300);
    };
    return (
        <div className="finance-selector">
            <label className="field-label">
                <span>{t("finance.customer")}</span>
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={query} placeholder={t("finance.searchCustomer")}
                    onChange={(e) => search(e.target.value)} />
            </label>
            {results.length > 0 && (
                <ul className="finance-selector-results">
                    {results.map((c) => (
                        <li key={c.id}>
                            <button type="button" className="btn-ghost" onClick={() => {
                                onChange(c);
                                setQuery(c.company_name || c.full_name);
                                setResults([]);
                            }}>
                                {c.company_name || c.full_name}{c.mobile ? ` · ${c.mobile}` : ""}{c.email ? ` · ${c.email}` : ""}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function ProductSelector({item, onChange}) {
    const {t, lang} = useLanguage();
    const [query, setQuery] = useState(item.product_name || "");
    const [results, setResults] = useState([]);
    const [periods, setPeriods] = useState(item._periods || []);
    const timer = useRef(null);
    const search = (text) => {
        setQuery(text);
        onChange({...item, product_name: text, product_id: null, period_id: null});
        clearTimeout(timer.current);
        if (!text.trim()) { setResults([]); return; }
        timer.current = setTimeout(async () => {
            try {
                const data = await get(`/products?search=${encodeURIComponent(text.trim())}&skip=0&limit=10`);
                const list = Array.isArray(data) ? data : (data.items || []);
                setResults(list);
            } catch (e) { setResults([]); }
        }, 300);
    };
    const pick = (product) => {
        const productPeriods = product.periods || [];
        setPeriods(productPeriods);
        setQuery(product.name);
        setResults([]);
        const period = productPeriods[0] || null;
        onChange({
            ...item, product_id: product.id, product_name: product.name,
            period_id: period ? period.id : null,
            period_label: period ? (period.label || period.cycle) : null,
            unit_price: period ? period.price : item.unit_price,
            _periods: productPeriods,
        });
    };
    return (
        <>
            <div className="finance-selector">
                <label className="field-label">
                    <span>{t("finance.product")}</span>
                    <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={query} placeholder={t("finance.searchProduct")}
                        onChange={(e) => search(e.target.value)} />
                </label>
                {results.length > 0 && (
                    <ul className="finance-selector-results">
                        {results.map((p) => (
                            <li key={p.id}>
                                <button type="button" className="btn-ghost" onClick={() => pick(p)}>{p.name}</button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <label className="field-label">
                <span>{t("finance.period")}</span>
                <select value={item.period_id || ""} onChange={(e) => {
                    const period = periods.find((p) => p.id === Number(e.target.value));
                    onChange({...item, period_id: period ? period.id : null,
                        period_label: period ? (period.label || period.cycle) : null,
                        unit_price: period ? period.price : item.unit_price});
                }}>
                    <option value="">—</option>
                    {periods.map((p) => (
                        <option key={p.id} value={p.id}>
                            {p.label || t(`cycle.${p.cycle}`) || p.cycle} · {formatAmount(p.price, lang)}
                        </option>
                    ))}
                </select>
            </label>
        </>
    );
}

const emptyItem = () => ({product_id: null, period_id: null, product_name: "",
    period_label: null, quantity: 1, unit_price: 0, _periods: []});

function ItemsEditor({items, setItems, discount, setDiscount, currency}) {
    const {t, lang} = useLanguage();
    const subtotal = items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0);
    const discountAmount = Math.round(subtotal * (Number(discount) || 0) / 100);
    const update = (index, next) => setItems(items.map((i, j) => (j === index ? next : i)));
    return (
        <>
            <div className="finance-items">
                {items.map((item, index) => (
                    <div className="finance-item" key={index}>
                        <ProductSelector item={item} onChange={(next) => update(index, next)} />
                        <label className="field-label">
                            <span>{t("finance.quantity")}</span>
                            <input type="number" min="1" value={item.quantity}
                                onChange={(e) => update(index, {...item, quantity: e.target.value})} />
                        </label>
                        <label className="field-label">
                            <span>{t("finance.unitPrice")}</span>
                            <input type="number" min="0" value={item.unit_price}
                                onChange={(e) => update(index, {...item, unit_price: e.target.value})} />
                        </label>
                        <button type="button" className="btn-ghost"
                            onClick={() => setItems(items.filter((_, j) => j !== index))}>
                            {t("finance.removeItem")}
                        </button>
                    </div>
                ))}
            </div>
            <button type="button" className="btn-ghost" onClick={() => setItems([...items, emptyItem()])}>
                <Plus size={16} />{t("finance.addItem")}
            </button>
            <label className="field-label">
                <span>{t("finance.discountPercent")}</span>
                <input type="number" min="0" max="100" step="0.5" value={discount}
                    onChange={(e) => setDiscount(e.target.value)} />
            </label>
            <div className="finance-totals">
                <span>{t("finance.subtotal")}: {formatPrice(subtotal, currency, lang, t)}</span>
                <span>{t("finance.discount")}: {formatPrice(discountAmount, currency, lang, t)}</span>
                <span>{t("finance.total")}: {formatPrice(subtotal - discountAmount, currency, lang, t)}</span>
            </div>
        </>
    );
}

const cleanItems = (items) => items.map((i) => ({
    product_id: i.product_id || null, period_id: i.period_id || null,
    product_name: i.product_name || null, period_label: i.period_label || null,
    quantity: Math.max(1, Number(i.quantity) || 1),
    unit_price: Math.max(0, Number(i.unit_price) || 0),
}));

function useFinanceList(path) {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const data = await get(path);
            setRows(Array.isArray(data) ? data : (data.items || []));
        } catch (e) { setRows([]); }
        setLoading(false);
    }, [path]);
    useEffect(() => { reload(); }, [reload]);
    return {rows, loading, reload};
}

/* ---------------- Orders ---------------- */

function OrdersPage() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const currency = useCurrency();
    const [search, setSearch] = useState("");
    const [status, setStatus] = useState("");
    const path = `/orders?skip=0&limit=50${search ? `&search=${encodeURIComponent(search)}` : ""}${status ? `&status=${status}` : ""}`;
    const {rows, loading, reload} = useFinanceList(path);
    const [showForm, setShowForm] = useState(false);
    const [editing, setEditing] = useState(null);
    const [customer, setCustomer] = useState(null);
    const [items, setItems] = useState([emptyItem()]);
    const [discount, setDiscount] = useState(0);
    const [notes, setNotes] = useState("");
    const [detail, setDetail] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const [invoiceKind, setInvoiceKind] = useState(null);
    const canCreate = hasPermission("orders:create");
    const canUpdate = hasPermission("orders:update");
    const canDelete = hasPermission("orders:delete");

    const openCreate = () => {
        setEditing(null); setCustomer(null); setItems([emptyItem()]);
        setDiscount(0); setNotes(""); setShowForm(true);
    };
    const openEdit = (row) => {
        setEditing(row);
        setCustomer({id: row.customer_id, full_name: row.customer_name});
        setItems(row.items.map((i) => ({...i, _periods: []})));
        setDiscount(row.discount_percent || 0); setNotes(row.notes || "");
        setShowForm(true);
    };
    const save = async () => {
        if (!customer) { toast.error(t("finance.selectCustomer")); return; }
        const payload = {customer_id: customer.id, items: cleanItems(items),
            discount_percent: Number(discount) || 0, notes: notes || null};
        try {
            if (editing) await put(`/orders/${editing.id}`, payload);
            else await post("/orders", payload);
            toast.success(editing ? t("finance.updated") : t("finance.created"));
            setShowForm(false); reload();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };
    const act = async (fn, message) => {
        try { await fn(); if (message) toast.success(message); reload(); }
        catch (err) { toast.error(err.message || t("common.error")); }
    };
    const statuses = ["pending", "paid", "active", "completed", "cancelled", "refunded"];

    return (
        <div className="finance-container page-enter">
            <h1 className="gradient-text">{t("orders.title")}</h1>
            <p className="finance-subtitle">{t("orders.subtitle")}</p>
            <div className="toolbar">
                {canCreate && <button onClick={openCreate}><Plus size={16} />{t("orders.create")}</button>}
            </div>
            <div className="finance-filters">
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={search} placeholder={t("finance.search")}
                    onChange={(e) => setSearch(e.target.value)} />
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="">{t("finance.all")}</option>
                    {statuses.map((s) => <option key={s} value={s}>{t(`orders.status.${s}`)}</option>)}
                </select>
            </div>
            {loading ? <p className="dashboard-empty">{t("common.loading")}</p>
                : rows.length === 0 ? <EmptyState title={t("orders.noOrders")} />
                : (
                <ul className="finance-list">
                    {rows.map((row) => (
                        <li key={row.id} className="finance-row glass-card">
                            <span className="finance-row-main">
                                <span className="finance-row-title">
                                    {row.number} · {row.customer_name || "—"}
                                </span>
                                <span className="finance-meta">
                                    {t(`orders.status.${row.status}`)}
                                    {` · ${row.payment_status === "paid" ? t("orders.paid") : t("orders.unpaid")}`}
                                    {` · ${formatPrice(row.total, row.currency || currency, lang, t)}`}
                                    {` · ${formatDate(row.created_at, lang)}`}
                                </span>
                            </span>
                            <span className="finance-actions">
                                <button type="button" className="btn-ghost" onClick={() => setDetail(row)}>{t("finance.details")}</button>
                                {canUpdate && <button type="button" className="btn-ghost" onClick={() => openEdit(row)}>{t("common.edit")}</button>}
                                {canUpdate && row.payment_status !== "paid" && row.status !== "cancelled" && (
                                    <button type="button" onClick={() => act(() => post(`/orders/${row.id}/mark-paid`), t("orders.paid"))}>{t("orders.markPaid")}</button>
                                )}
                                {canUpdate && row.status !== "cancelled" && (
                                    <button type="button" className="btn-ghost" onClick={() => act(() => post(`/orders/${row.id}/cancel`), t("finance.updated"))}>{t("orders.cancel")}</button>
                                )}
                                {hasPermission("invoices:create") && (
                                    <button type="button" className="btn-ghost" onClick={() => setInvoiceKind(row)}>{t("orders.issueInvoice")}</button>
                                )}
                                {canDelete && <button type="button" className="btn-ghost" onClick={() => setPendingDelete(row.id)}>{t("common.delete")}</button>}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <Modal open={showForm} wide
                title={editing ? t("orders.edit") : t("orders.create")}
                onClose={() => setShowForm(false)}>
                <div className="finance-form">
                    <CustomerSelector value={customer} onChange={setCustomer}
                        initialName={customer ? customer.full_name : ""} />
                    <ItemsEditor items={items} setItems={setItems} discount={discount}
                        setDiscount={setDiscount} currency={currency} />
                    <label className="field-label">
                        <span>{t("finance.notes")}</span>
                        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                    </label>
                    <div className="ticket-form-actions">
                        <button type="button" className="btn-ghost" onClick={() => setShowForm(false)}>{t("common.cancel")}</button>
                        <button type="button" onClick={save}>{t("common.save")}</button>
                    </div>
                </div>
            </Modal>
            <Modal open={!!detail} wide title={t("finance.details")} onClose={() => setDetail(null)}>
                {detail && (
                    <div className="finance-form">
                        <p>{detail.customer_name} · {formatPrice(detail.total, detail.currency || currency, lang, t)}</p>
                        <div className="finance-table-wrap"><table className="finance-table">
                            <thead><tr><th>{t("finance.product")}</th><th>{t("finance.period")}</th>
                                <th>{t("finance.quantity")}</th><th>{t("finance.unitPrice")}</th><th>{t("finance.lineTotal")}</th></tr></thead>
                            <tbody>{detail.items.map((i) => (
                                <tr key={i.id}><td>{i.product_name}</td><td>{i.period_label || "—"}</td>
                                    <td>{formatAmount(i.quantity, lang)}</td>
                                    <td>{formatAmount(i.unit_price, lang)}</td>
                                    <td>{formatAmount(i.line_total, lang)}</td></tr>
                            ))}</tbody>
                        </table></div>
                        {detail.notes && <p>{detail.notes}</p>}
                    </div>
                )}
            </Modal>
            <Modal open={!!invoiceKind} title={t("orders.issueInvoice")} onClose={() => setInvoiceKind(null)}>
                {invoiceKind && (
                    <div className="finance-form">
                        {["proforma", "general", "official"].map((k) => (
                            <button key={k} type="button" onClick={async () => {
                                try {
                                    await post("/invoices", {order_id: invoiceKind.id, kind: k});
                                    toast.success(t("finance.created"));
                                    setInvoiceKind(null);
                                } catch (err) { toast.error(err.message || t("common.error")); }
                            }}>{t(`invoices.kind.${k}`)}</button>
                        ))}
                    </div>
                )}
            </Modal>
            <ConfirmModal open={pendingDelete !== null} message={t("finance.confirmDelete")}
                confirmLabel={t("common.delete")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); act(() => del(`/orders/${id}`), t("finance.deleted")); }}
                onCancel={() => setPendingDelete(null)} />
        </div>
    );
}

export function Orders() { return <OrdersPage />; }

/* ---------------- Invoices ---------------- */

export function InvoicePrintView({invoice, settings}) {
    const {t, lang} = useLanguage();
    if (!invoice) return null;
    const seller = invoice.seller || {};
    const buyer = invoice.buyer || {};
    const party = (title, p) => (
        <>
            <h3>{title}</h3>
            <table><tbody>
                <tr><td>{t("settings.sellerName")}: {p.name || "—"}</td>
                    <td>{t("settings.sellerEconomicCode")}: {p.economic_code || "—"}</td>
                    <td>{t("settings.sellerRegisterNumber")}: {p.register_number || "—"}</td></tr>
                <tr><td>{t("settings.sellerProvince")}: {p.province || "—"} · {t("settings.sellerCounty")}: {p.county || "—"} · {t("settings.sellerCity")}: {p.city || "—"}</td>
                    <td>{t("settings.sellerPostalCode")}: {p.postal_code || "—"}</td>
                    <td>{t("settings.sellerNationalId")}: {p.national_id || "—"}</td></tr>
                <tr><td colSpan={2}>{t("settings.sellerAddress")}: {p.address || "—"}</td>
                    <td>{t("settings.sellerPhone")}: {p.phone || "—"}</td></tr>
            </tbody></table>
        </>
    );
    return (
        <div className="invoice-print" dir={lang === "fa" ? "rtl" : "ltr"}>
            <div className="invoice-head">
                <div>
                    <div>{t("invoices.serial")}: {formatAmount(invoice.number, lang)}</div>
                    <div>{t("finance.date")}: {formatDate(invoice.created_at, lang)}</div>
                </div>
                <h2>{t(`invoices.kind.${invoice.kind}`)}</h2>
                {settings && (settings.logo_url || settings.logo_url_light)
                    ? <img className="invoice-logo" alt=""
                        src={(settings.logo_url && settings.logo_url !== "./logo.svg")
                            ? settings.logo_url
                            : `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/logo.svg`} />
                    : <span />}
            </div>
            {party(t("invoices.seller"), seller)}
            {party(t("invoices.buyer"), buyer)}
            <h3>{t("invoices.itemsTitle")}</h3>
            <table>
                <thead><tr><th>#</th><th>{t("finance.product")}</th><th>{t("finance.quantity")}</th>
                    <th>{t("finance.unitPrice")}</th><th>{t("finance.lineTotal")}</th>
                    <th>{t("finance.discount")}</th><th>{t("finance.vat")}</th><th>{t("finance.total")}</th></tr></thead>
                <tbody>
                    {invoice.items.map((i, index) => (
                        <tr key={i.id}><td>{formatAmount(index + 1, lang)}</td><td>{i.description}</td>
                            <td>{formatAmount(i.quantity, lang)}</td><td>{formatAmount(i.unit_price, lang)}</td>
                            <td>{formatAmount(i.line_total, lang)}</td><td>{formatAmount(i.discount_amount, lang)}</td>
                            <td>{formatAmount(i.vat_amount, lang)}</td><td>{formatAmount(i.total, lang)}</td></tr>
                    ))}
                    <tr><td>*</td><td>{t("finance.subtotal")}</td>
                        <td>{formatAmount(invoice.items.reduce((s, i) => s + i.quantity, 0), lang)}</td>
                        <td>—</td><td>{formatAmount(invoice.subtotal, lang)}</td>
                        <td>{formatAmount(invoice.discount_amount, lang)}</td>
                        <td>{formatAmount(invoice.vat_amount, lang)}</td>
                        <td>{formatAmount(invoice.total, lang)}</td></tr>
                </tbody>
            </table>
            <p><strong>{t("finance.total")}: {formatPrice(invoice.total, invoice.currency, lang, t)}</strong>
                {invoice.amount_in_words ? ` — ${invoice.amount_in_words} ${t(`currency.${normalizeCurrency(invoice.currency)}`)}` : ""}</p>
            {invoice.notes && <p>{t("finance.notes")}: {invoice.notes}</p>}
            {invoice.kind === "proforma" && invoice.validity_days
                ? <p>{t("invoices.validity")}: {formatAmount(invoice.validity_days, lang)}</p> : null}
            <div className="invoice-head">
                <span>{settings && settings.invoice_stamp_url
                    ? <img className="invoice-sign" src={settings.invoice_stamp_url} alt="" /> : null}
                    {settings && settings.invoice_signature_url
                    ? <img className="invoice-sign" src={settings.invoice_signature_url} alt="" /> : null}</span>
                <span />
            </div>
        </div>
    );
}

export function Invoices() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const currency = useCurrency();
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState("");
    const [status, setStatus] = useState("");
    const path = `/invoices?skip=0&limit=50${search ? `&search=${encodeURIComponent(search)}` : ""}${kind ? `&kind=${kind}` : ""}${status ? `&status=${status}` : ""}`;
    const {rows, loading, reload} = useFinanceList(path);
    const [showForm, setShowForm] = useState(false);
    const [customer, setCustomer] = useState(null);
    const [invoiceKind, setInvoiceKind] = useState("general");
    const [items, setItems] = useState([emptyItem()]);
    const [discount, setDiscount] = useState(0);
    const [detail, setDetail] = useState(null);
    const [settings, setSettings] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    useEffect(() => { get("/settings").then(setSettings).catch(() => {}); }, []);

    const save = async () => {
        if (!customer) { toast.error(t("finance.selectCustomer")); return; }
        try {
            await post("/invoices", {customer_id: customer.id, kind: invoiceKind,
                items: cleanItems(items), discount_percent: Number(discount) || 0});
            toast.success(t("finance.created"));
            setShowForm(false); reload();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };
    const act = async (fn, message) => {
        try { const r = await fn(); if (message) toast.success(message); reload(); return r; }
        catch (err) { toast.error(err.message || t("common.error")); }
    };
    const downloadPdf = async (invoice) => {
        try {
            let blob;
            // Demo build: no backend PDF endpoint exists — generate
            // the PDF in the browser (build-time literal so the
            // branch folds away in production builds).
            if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
                blob = buildDemoInvoicePdf(invoice);
            } else {
                const token = localStorage.getItem("token");
                const {API_BASE_URL} = await import("../config");
                const response = await fetch(`${API_BASE_URL}/invoices/${invoice.id}/pdf`, {
                    headers: token ? {Authorization: `Bearer ${token}`} : {},
                });
                if (!response.ok) throw new Error(t("common.error"));
                blob = await response.blob();
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url; link.download = `${invoice.serial}.pdf`; link.click();
            URL.revokeObjectURL(url);
        } catch (err) { toast.error(err.message || t("common.error")); }
    };

    return (
        <div className="finance-container page-enter">
            <h1 className="gradient-text">{t("invoices.title")}</h1>
            <p className="finance-subtitle">{t("invoices.subtitle")}</p>
            <div className="toolbar">
                {hasPermission("invoices:create") && (
                    <button onClick={() => setShowForm(true)}><Plus size={16} />{t("invoices.create")}</button>
                )}
            </div>
            <div className="finance-filters">
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={search} placeholder={t("finance.search")}
                    onChange={(e) => setSearch(e.target.value)} />
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    <option value="">{t("finance.all")}</option>
                    {["proforma", "general", "official"].map((k) => (
                        <option key={k} value={k}>{t(`invoices.kind.${k}`)}</option>))}
                </select>
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="">{t("finance.all")}</option>
                    {["unpaid", "paid", "cancelled"].map((s) => (
                        <option key={s} value={s}>{t(`invoices.status.${s}`)}</option>))}
                </select>
            </div>
            {loading ? <p className="dashboard-empty">{t("common.loading")}</p>
                : rows.length === 0 ? <EmptyState title={t("invoices.noInvoices")} />
                : (
                <ul className="finance-list">
                    {rows.map((row) => (
                        <li key={row.id} className="finance-row glass-card">
                            <span className="finance-row-main">
                                <span className="finance-row-title">
                                    {t(`invoices.kind.${row.kind}`)} {row.serial} · {row.customer_name || "—"}
                                </span>
                                <span className="finance-meta">
                                    {t(`invoices.status.${row.status}`)}
                                    {` · ${formatPrice(row.total, row.currency || currency, lang, t)}`}
                                    {` · ${formatDate(row.created_at, lang)}`}
                                </span>
                            </span>
                            <span className="finance-actions">
                                <button type="button" className="btn-ghost" onClick={() => setDetail(row)}>{t("finance.details")}</button>
                                <button type="button" className="btn-ghost" onClick={() => downloadPdf(row)}>{t("finance.downloadPdf")}</button>
                                {hasPermission("invoices:update") && row.status !== "paid" && (
                                    <button type="button" onClick={() => act(() => put(`/invoices/${row.id}`, {status: "paid"}), t("invoices.status.paid"))}>{t("invoices.markPaid")}</button>
                                )}
                                {hasPermission("invoices:update") && (
                                    <button type="button" className="btn-ghost"
                                        onClick={() => act(() => post(`/invoices/${row.id}/send-email`), t("finance.emailSent"))}>
                                        {t("finance.sendEmail")}
                                    </button>
                                )}
                                {hasPermission("invoices:delete") && (
                                    <button type="button" className="btn-ghost" onClick={() => setPendingDelete(row.id)}>{t("common.delete")}</button>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <Modal open={showForm} wide title={t("invoices.create")} onClose={() => setShowForm(false)}>
                <div className="finance-form">
                    <CustomerSelector value={customer} onChange={setCustomer} />
                    <label className="field-label">
                        <span>{t("invoices.kind")}</span>
                        <select value={invoiceKind} onChange={(e) => setInvoiceKind(e.target.value)}>
                            {["proforma", "general", "official"].map((k) => (
                                <option key={k} value={k}>{t(`invoices.kind.${k}`)}</option>))}
                        </select>
                    </label>
                    <ItemsEditor items={items} setItems={setItems} discount={discount}
                        setDiscount={setDiscount} currency={currency} />
                    <div className="ticket-form-actions">
                        <button type="button" className="btn-ghost" onClick={() => setShowForm(false)}>{t("common.cancel")}</button>
                        <button type="button" onClick={save}>{t("common.save")}</button>
                    </div>
                </div>
            </Modal>
            <Modal open={!!detail} wide title={detail ? `${t(`invoices.kind.${detail.kind}`)} ${detail.serial}` : ""}
                onClose={() => setDetail(null)}>
                {detail && (
                    <div className="finance-form">
                        <InvoicePrintView invoice={detail} settings={settings} />
                        <div className="ticket-form-actions">
                            <button type="button" className="btn-ghost" onClick={() => window.print()}>{t("finance.print")}</button>
                            <button type="button" onClick={() => downloadPdf(detail)}>{t("finance.downloadPdf")}</button>
                        </div>
                    </div>
                )}
            </Modal>
            <ConfirmModal open={pendingDelete !== null} message={t("finance.confirmDelete")}
                confirmLabel={t("common.delete")}
                onConfirm={() => { const id = pendingDelete; setPendingDelete(null); act(() => del(`/invoices/${id}`), t("finance.deleted")); }}
                onCancel={() => setPendingDelete(null)} />
        </div>
    );
}

/* ---------------- Transactions ---------------- */

export function Transactions() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const currency = useCurrency();
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState("");
    const path = `/transactions?skip=0&limit=50${search ? `&search=${encodeURIComponent(search)}` : ""}${kind ? `&kind=${kind}` : ""}`;
    const {rows, loading, reload} = useFinanceList(path);
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState({kind: "income", amount: "", method: "", reference: "", description: ""});
    const [customer, setCustomer] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const save = async () => {
        try {
            await post("/transactions", {...form, amount: Number(form.amount) || 0,
                customer_id: customer ? customer.id : null});
            toast.success(t("finance.created"));
            setShowForm(false); reload();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };
    return (
        <div className="finance-container page-enter">
            <h1 className="gradient-text">{t("transactions.title")}</h1>
            <p className="finance-subtitle">{t("transactions.subtitle")}</p>
            <div className="toolbar">
                {hasPermission("finance:write") && (
                    <button onClick={() => setShowForm(true)}><Plus size={16} />{t("transactions.create")}</button>
                )}
            </div>
            <div className="finance-filters">
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={search} placeholder={t("finance.search")}
                    onChange={(e) => setSearch(e.target.value)} />
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    <option value="">{t("finance.all")}</option>
                    {["income", "expense", "refund"].map((k) => (
                        <option key={k} value={k}>{t(`transactions.kind.${k}`)}</option>))}
                </select>
            </div>
            {loading ? <p className="dashboard-empty">{t("common.loading")}</p>
                : rows.length === 0 ? <EmptyState title={t("transactions.noTransactions")} />
                : (
                <ul className="finance-list">
                    {rows.map((row) => (
                        <li key={row.id} className="finance-row glass-card">
                            <span className="finance-row-main">
                                <span className="finance-row-title">
                                    {t(`transactions.kind.${row.kind}`)} · {formatPrice(row.amount, row.currency || currency, lang, t)}
                                </span>
                                <span className="finance-meta">
                                    {[row.customer_name, row.method, row.reference, row.description,
                                      formatDate(row.occurred_at, lang)].filter(Boolean).join(" · ")}
                                </span>
                            </span>
                            {hasPermission("finance:write") && (
                                <button type="button" className="btn-ghost" onClick={() => setPendingDelete(row.id)}>
                                    {t("common.delete")}
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <Modal open={showForm} title={t("transactions.create")} onClose={() => setShowForm(false)}>
                <div className="finance-form">
                    <CustomerSelector value={customer} onChange={setCustomer} />
                    <label className="field-label"><span>{t("transactions.kind")}</span>
                        <select value={form.kind} onChange={(e) => setForm({...form, kind: e.target.value})}>
                            {["income", "expense", "refund"].map((k) => (
                                <option key={k} value={k}>{t(`transactions.kind.${k}`)}</option>))}
                        </select></label>
                    <label className="field-label"><span>{t("finance.amount")}</span>
                        <input type="number" min="0" value={form.amount}
                            onChange={(e) => setForm({...form, amount: e.target.value})} /></label>
                    <label className="field-label"><span>{t("transactions.method")}</span>
                        <input value={form.method} onChange={(e) => setForm({...form, method: e.target.value})} /></label>
                    <label className="field-label"><span>{t("transactions.reference")}</span>
                        <input value={form.reference} onChange={(e) => setForm({...form, reference: e.target.value})} /></label>
                    <label className="field-label"><span>{t("transactions.description")}</span>
                        <textarea rows={2} value={form.description}
                            onChange={(e) => setForm({...form, description: e.target.value})} /></label>
                    <div className="ticket-form-actions">
                        <button type="button" className="btn-ghost" onClick={() => setShowForm(false)}>{t("common.cancel")}</button>
                        <button type="button" onClick={save}>{t("common.save")}</button>
                    </div>
                </div>
            </Modal>
            <ConfirmModal open={pendingDelete !== null} message={t("finance.confirmDelete")}
                confirmLabel={t("common.delete")}
                onConfirm={async () => {
                    const id = pendingDelete; setPendingDelete(null);
                    try { await del(`/transactions/${id}`); toast.success(t("finance.deleted")); reload(); }
                    catch (err) { toast.error(err.message || t("common.error")); }
                }}
                onCancel={() => setPendingDelete(null)} />
        </div>
    );
}

/* ---------------- Financial reports ---------------- */

export function FinancialReports() {
    const {t, lang} = useLanguage();
    const [granularity, setGranularity] = useState("month");
    const [year, setYear] = useState("");
    const [report, setReport] = useState(null);
    useEffect(() => {
        const query = `granularity=${granularity}${year ? `&year=${year}` : ""}`;
        get(`/financial-reports?${query}`).then(setReport).catch(() => setReport(null));
    }, [granularity, year]);
    const rows = (report && report.rows) || [];
    const max = Math.max(1, ...rows.map((r) => r.revenue));
    const currency = report ? report.currency : "toman";
    return (
        <div className="finance-container page-enter">
            <h1 className="gradient-text">{t("reports.title")}</h1>
            <p className="finance-subtitle">{t("reports.subtitle")}</p>
            <div className="finance-filters">
                <select value={granularity} onChange={(e) => setGranularity(e.target.value)}
                    aria-label={t("reports.granularity")}>
                    {["year", "quarter", "month", "week", "day"].map((g) => (
                        <option key={g} value={g}>{t(`reports.${g}`)}</option>))}
                </select>
                <select value={year} onChange={(e) => setYear(e.target.value)} aria-label={t("reports.year")}>
                    <option value="">{t("reports.allYears")}</option>
                    {((report && report.years) || []).map((y) => (
                        <option key={y} value={y}>{formatAmount(y, lang)}</option>))}
                </select>
            </div>
            {report && (
                <div className="finance-cards">
                    {[
                        ["reports.revenue", report.totals.revenue],
                        ["reports.paidAmount", report.totals.paid_amount],
                        ["reports.unpaidAmount", report.totals.unpaid_amount],
                        ["reports.txIncome", report.totals.transaction_income],
                        ["reports.txExpense", report.totals.transaction_expense],
                    ].map(([key, value]) => (
                        <div className="finance-card glass-card" key={key}>
                            <h3>{t(key)}</h3>
                            <strong>{formatPrice(value, currency, lang, t)}</strong>
                        </div>
                    ))}
                </div>
            )}
            {rows.length === 0 ? <EmptyState title={t("reports.noData")} /> : (
                <>
                    <div className="finance-chart glass-card">
                        {rows.map((row) => (
                            <div className="finance-bar-wrap" key={row.key}>
                                <span className="finance-bar-label">{formatAmount(row.revenue, lang)}</span>
                                <div className="finance-bar"
                                    style={{height: `${Math.max(4, Math.round(row.revenue / max * 130))}px`}} />
                                <span className="finance-bar-label">{row.key}</span>
                            </div>
                        ))}
                    </div>
                    <div className="finance-table-wrap"><table className="finance-table">
                        <thead><tr><th>{t("reports.granularity")}</th><th>{t("reports.ordersCount")}</th>
                            <th>{t("reports.paidOrders")}</th><th>{t("reports.unpaidOrders")}</th>
                            <th>{t("reports.revenue")}</th><th>{t("reports.paidAmount")}</th>
                            <th>{t("reports.unpaidAmount")}</th></tr></thead>
                        <tbody>{rows.map((row) => (
                            <tr key={row.key}><td>{row.key}</td>
                                <td>{formatAmount(row.orders, lang)}</td>
                                <td>{formatAmount(row.paid_orders, lang)}</td>
                                <td>{formatAmount(row.unpaid_orders, lang)}</td>
                                <td>{formatAmount(row.revenue, lang)}</td>
                                <td>{formatAmount(row.paid_amount, lang)}</td>
                                <td>{formatAmount(row.unpaid_amount, lang)}</td></tr>
                        ))}</tbody>
                    </table></div>
                </>
            )}
        </div>
    );
}

