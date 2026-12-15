"use client";
import React, {useEffect, useState} from "react";
import Link from "next/link";
import {get, post} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {formatAmount, formatPrice} from "../utils/currency";
import {formatDate} from "../utils/format";
import EmptyState from "../components/EmptyState";
import {InvoicePrintView, useCurrency} from "./Finance";
import Modal from "../components/Modal";
import "../styles/Finance.css";

const TABS = ["info", "services", "invoices", "proformas", "transactions", "tickets", "emails"];

function Rows({rows, empty, render}) {
    if (!rows || rows.length === 0) return <EmptyState title={empty} />;
    return <ul className="finance-list">{rows.map(render)}</ul>;
}

export default function UserDetail({customerId}) {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const currency = useCurrency();
    const [tab, setTab] = useState("info");
    const [customer, setCustomer] = useState(null);
    const [services, setServices] = useState([]);
    const [invoices, setInvoices] = useState([]);
    const [orders, setOrders] = useState([]);
    const [transactions, setTransactions] = useState([]);
    const [tickets, setTickets] = useState([]);
    const [emails, setEmails] = useState([]);
    const [invoiceDetail, setInvoiceDetail] = useState(null);
    const [settings, setSettings] = useState(null);

    useEffect(() => {
        const id = customerId;
        get(`/customers/${id}`).then(setCustomer).catch(() => {});
        get(`/customer-services?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setServices(Array.isArray(d) ? d : [])).catch(() => {});
        get(`/invoices?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setInvoices(Array.isArray(d) ? d : [])).catch(() => {});
        get(`/orders?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setOrders(Array.isArray(d) ? d : [])).catch(() => {});
        get(`/transactions?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setTransactions(Array.isArray(d) ? d : [])).catch(() => {});
        get(`/tickets?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setTickets(Array.isArray(d) ? d : (d.items || []))).catch(() => {});
        get(`/email-logs?customer_id=${id}&skip=0&limit=50`)
            .then((d) => setEmails(Array.isArray(d) ? d : [])).catch(() => {});
        get("/settings").then(setSettings).catch(() => {});
    }, [customerId]);

    const impersonate = async () => {
        try {
            const result = await post(`/customers/${customerId}/impersonate`);
            toast.success(result.message || t("finance.created"));
        } catch (err) { toast.error(err.message || t("common.error")); }
    };

    const name = customer ? (customer.company_name || customer.full_name) : "";
    const generalInvoices = invoices.filter((i) => i.kind !== "proforma");
    const proformas = invoices.filter((i) => i.kind === "proforma");
    const invoiceRow = (invoice) => (
        <li key={invoice.id} className="finance-row glass-card">
            <span className="finance-row-main">
                <span className="finance-row-title">
                    {t(`invoices.kind.${invoice.kind}`)} {invoice.serial}
                </span>
                <span className="finance-meta">
                    {t(`invoices.status.${invoice.status}`)}
                    {` · ${formatPrice(invoice.total, invoice.currency || currency, lang, t)}`}
                    {` · ${formatDate(invoice.created_at, lang)}`}
                </span>
            </span>
            <button type="button" className="btn-ghost" onClick={() => setInvoiceDetail(invoice)}>
                {t("finance.details")}
            </button>
        </li>
    );

    return (
        <div className="finance-container page-enter">
            <h1 className="gradient-text">{t("userDetail.title")}{name ? ` — ${name}` : ""}</h1>
            <div className="user-detail-tabs" role="tablist">
                {TABS.map((key) => (
                    <button key={key} type="button" role="tab" aria-selected={tab === key}
                        className={tab === key ? "" : "btn-ghost"} onClick={() => setTab(key)}>
                        {t(`userDetail.tab.${key}`)}
                    </button>
                ))}
            </div>

            {tab === "info" && customer && (
                <>
                    <div className="finance-cards">
                        <div className="finance-card glass-card">
                            <h3>{t("userDetail.profile")}</h3>
                            <p>{name}</p>
                            <p className="finance-meta">
                                {[customer.mobile, customer.email, customer.group_name,
                                  customer.province, customer.city].filter(Boolean).join(" · ")}
                            </p>
                            <button type="button" onClick={impersonate}>{t("userDetail.impersonate")}</button>
                        </div>
                        <div className="finance-card glass-card">
                            <h3>{t("userDetail.invoicesCard")}</h3>
                            <strong>{formatAmount(generalInvoices.length, lang)}</strong>
                            <p className="finance-meta">
                                {formatPrice(generalInvoices.reduce((s, i) => s + i.total, 0), currency, lang, t)}
                            </p>
                        </div>
                        <div className="finance-card glass-card">
                            <h3>{t("userDetail.servicesCard")}</h3>
                            <strong>{formatAmount(services.length, lang)}</strong>
                        </div>
                        <div className="finance-card glass-card">
                            <h3>{t("userDetail.ordersCard")}</h3>
                            <strong>{formatAmount(orders.length, lang)}</strong>
                            <p className="finance-meta">
                                {formatPrice(orders.reduce((s, o) => s + o.total, 0), currency, lang, t)}
                            </p>
                        </div>
                    </div>
                    <Rows rows={orders} empty={t("orders.noOrders")} render={(order) => (
                        <li key={order.id} className="finance-row glass-card">
                            <span className="finance-row-main">
                                <span className="finance-row-title">{order.number}</span>
                                <span className="finance-meta">
                                    {t(`orders.status.${order.status}`)}
                                    {` · ${formatPrice(order.total, order.currency || currency, lang, t)}`}
                                </span>
                            </span>
                            <Link className="btn-ghost" href="/admin/orders">{t("finance.details")}</Link>
                        </li>
                    )} />
                </>
            )}
            {tab === "services" && (
                <Rows rows={services} empty={t("userDetail.noServices")} render={(service) => (
                    <li key={service.id} className="finance-row glass-card">
                        <span className="finance-row-main">
                            <span className="finance-row-title">
                                {service.name}{service.period_label ? ` — ${service.period_label}` : ""}
                            </span>
                            <span className="finance-meta">
                                {t(`userDetail.serviceStatus.${service.status}`) || service.status}
                                {service.license_key ? ` · ${t("userDetail.licenseKey")}: ${service.license_key}` : ""}
                                {service.expires_at ? ` · ${t("userDetail.expiresAt")}: ${formatDate(service.expires_at, lang)}` : ""}
                            </span>
                        </span>
                    </li>
                )} />
            )}
            {tab === "invoices" && <Rows rows={generalInvoices} empty={t("invoices.noInvoices")} render={invoiceRow} />}
            {tab === "proformas" && <Rows rows={proformas} empty={t("invoices.noInvoices")} render={invoiceRow} />}
            {tab === "transactions" && (
                <Rows rows={transactions} empty={t("transactions.noTransactions")} render={(tx) => (
                    <li key={tx.id} className="finance-row glass-card">
                        <span className="finance-row-main">
                            <span className="finance-row-title">
                                {t(`transactions.kind.${tx.kind}`)} · {formatPrice(tx.amount, tx.currency || currency, lang, t)}
                            </span>
                            <span className="finance-meta">
                                {[tx.method, tx.reference, tx.description,
                                  formatDate(tx.occurred_at, lang)].filter(Boolean).join(" · ")}
                            </span>
                        </span>
                    </li>
                )} />
            )}
            {tab === "tickets" && (
                <Rows rows={tickets} empty={t("userDetail.noTickets")} render={(ticket) => (
                    <li key={ticket.id} className="finance-row glass-card">
                        <span className="finance-row-main">
                            <span className="finance-row-title">{ticket.subject}</span>
                            <span className="finance-meta">
                                {t(`tickets.status.${ticket.status}`)} · {formatDate(ticket.created_at, lang)}
                            </span>
                        </span>
                        <Link className="btn-ghost" href="/admin/tickets">{t("finance.details")}</Link>
                    </li>
                )} />
            )}
            {tab === "emails" && (
                <Rows rows={emails} empty={t("userDetail.noEmails")} render={(email) => (
                    <li key={email.id} className="finance-row glass-card">
                        <span className="finance-row-main">
                            <span className="finance-row-title">{email.subject}</span>
                            <span className="finance-meta">
                                {email.recipient} · {t(`userDetail.emailStatus.${email.status}`)} · {formatDate(email.created_at, lang)}
                            </span>
                        </span>
                    </li>
                )} />
            )}
            <Modal open={!!invoiceDetail} wide
                title={invoiceDetail ? `${t(`invoices.kind.${invoiceDetail.kind}`)} ${invoiceDetail.serial}` : ""}
                onClose={() => setInvoiceDetail(null)}>
                {invoiceDetail && <InvoicePrintView invoice={invoiceDetail} settings={settings} />}
            </Modal>
        </div>
    );
}
