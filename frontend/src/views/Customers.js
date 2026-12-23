"use client";
import React, {useState, useEffect, useMemo, useRef} from "react";
import Link from "next/link";
import {get, getList, post, put, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import EmptyState from "../components/EmptyState";
import Pagination from "../components/Pagination";
import DatePicker from "../components/DatePicker";
import ToggleSwitch from "../components/ToggleSwitch";
import {usePageSize} from "../utils/responsive";
import {TableSkeleton} from "../components/Skeleton";
import {hasPermission} from "../utils/auth";
import "../styles/Customers.css";
import "../styles/Finance.css";
import {Plus} from "lucide-react";

// Customers (کاربران, Reza 2026-12-15): natural (حقیقی) and legal
// (حقوقی) persons managed by admins — DISTINCT from admin users
// (مدیران, /admin/users). Legal customers carry company info from
// the Jibit getLegalIdentity lookup plus the representative's
// natural-person fields; an inactive company cannot be registered
// (backend-enforced).
// Add/edit in a wide popup; the security section (password, 2FA,
// mobile OTP + Shahkar, email verification) lives in the edit
// popup. Birth date uses the shared DatePicker (Shamsi display,
// Gregorian ISO value); age is computed from it.
const ICONS = {
  edit: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 3a2.8 2.8 0 114 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>,
  delete: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>,
};

const STATUSES = ["active", "inactive", "suspended"];
const PERMISSION_FLAGS = ["portal_login", "view_services", "support_tickets"];

const COMPANY_FIELDS = [
  "legal_national_code", "economic_code", "company_name",
  "company_register_number", "company_register_date",
  "company_registration_unit", "company_type", "company_state",
  "company_address", "company_total_stock",
  "company_signature_authority", "company_province", "company_city",
  "company_postal_code", "company_checked_at",
];

const emptyForm = () => ({
  customer_type: "natural",
  legal_national_code: "", economic_code: "", company_name: "",
  company_register_number: "", company_register_date: "",
  company_registration_unit: "", company_type: "", company_state: "",
  company_address: "", company_total_stock: "",
  company_signature_authority: "", company_province: "",
  company_city: "", company_postal_code: "", company_checked_at: "",
  full_name: "", father_name: "", birth_date: "", email: "", mobile: "",
  national_code: "", status: "active", group_id: "",
  postal_code: "", province: "", county: "", city: "", village: "",
  district: "", street: "", plaque: "", floor: "", address: "",
  notes: "", password: "", official_invoice_allowed: "",
  permissions: {portal_login: false, view_services: false, support_tickets: false},
});

function computeAge(iso) {
  if (!iso) return null;
  const birth = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  let years = today.getFullYear() - birth.getFullYear();
  if (today.getMonth() < birth.getMonth()
      || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) {
    years -= 1;
  }
  return years >= 0 ? years : null;
}

function Customers() {
  const {t, lang} = useLanguage();
  const {calendarSystem} = useCalendarSystem();
  const {toast} = useToast();
  const canCreate = hasPermission("customers:create");
  const canUpdate = hasPermission("customers:update");
  const canDelete = hasPermission("customers:delete");
  const canVerify = hasPermission("customers:verify");

  const [customers, setCustomers] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize("customers");
  useEffect(() => { setPage(1); }, [pageSize]);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 350);
    return () => clearTimeout(timer);
  }, [search]);
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [mobileFilter, setMobileFilter] = useState("");
  const [emailFilter, setEmailFilter] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [groups, setGroups] = useState([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupDiscount, setGroupDiscount] = useState(0);
  const [groupOfficial, setGroupOfficial] = useState(true);
  const [editingGroup, setEditingGroup] = useState(null);

  // Security-section state (edit popup only).
  const [newPassword, setNewPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [totpSetup, setTotpSetup] = useState(null);
  const [totpCode, setTotpCode] = useState("");
  const [backupCodes, setBackupCodes] = useState(null);
  const [busy, setBusy] = useState("");

  const listPath = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (typeFilter) params.set("customer_type", typeFilter);
    if (statusFilter) params.set("status", statusFilter);
    if (mobileFilter) params.set("mobile_verified", mobileFilter);
    if (emailFilter) params.set("email_verified", emailFilter);
    if (groupFilter) params.set("group_id", groupFilter);
    const query = params.toString();
    return `/customers${query ? `?${query}` : ""}`;
  }, [debouncedSearch, typeFilter, statusFilter, mobileFilter, emailFilter, groupFilter]);

  const {loading, reload} = useListFetch(
    async () => getList(listPath, {skip: (page - 1) * pageSize, limit: pageSize}),
    [listPath, page, pageSize],
    {
      onData: ({items, total: count}) => { setCustomers(items); setTotal(count); },
      onError: () => { setCustomers([]); setTotal(0); },
    },
  );

  // Email verification link: /admin/customers?email_token=… (the
  // link emailed by POST /customers/{id}/email/send). Confirm the
  // token once, strip it from the URL so a refresh/bookmark cannot
  // replay it, and refresh the list so the verified badge updates.
  const emailTokenHandled = useRef(false);
  useEffect(() => {
    if (emailTokenHandled.current) return;
    let token = null;
    try {
      token = new URLSearchParams(window.location.search).get("email_token");
    } catch (e) { /* no URL (SSR/test) */ }
    if (!token) return;
    emailTokenHandled.current = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("email_token");
      window.history.replaceState(null, "", url.toString());
    } catch (e) { /* stripping is best-effort */ }
    post("/customers/email/confirm-token", {code: token})
      .then(() => { toast.success(t("customers.emailVerifyDone")); reload(); })
      .catch((err) => toast.error(err.message || t("common.error")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadGroups = () => {
    get("/customers/groups")
      .then((data) => setGroups(Array.isArray(data) ? data : []))
      .catch(() => setGroups([]));
  };
  useEffect(loadGroups, []);

  const filtersActive = !!(debouncedSearch || typeFilter || statusFilter || mobileFilter || emailFilter || groupFilter);
  const clearFilters = () => {
    setSearch(""); setTypeFilter(""); setStatusFilter(""); setMobileFilter("");
    setEmailFilter(""); setGroupFilter(""); setPage(1);
  };

  const setField = (field, value) => setForm((prev) => ({...prev, [field]: value}));

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm());
    setNewPassword(""); setOtpCode(""); setEmailCode("");
    setTotpSetup(null); setTotpCode(""); setBackupCodes(null);
    setFormOpen(true);
  };

  const openEdit = async (customer) => {
    // Rich detail (GET /customers/{id}) so the popup always edits
    // the freshest record, verification state included.
    let detail = customer;
    try {
      detail = await get(`/customers/${customer.id}`);
    } catch (e) { /* fall back to the list row */ }
    setEditing(detail);
    setForm({
      customer_type: detail.customer_type || "natural",
      legal_national_code: detail.legal_national_code || "",
      economic_code: detail.economic_code || "",
      company_name: detail.company_name || "",
      company_register_number: detail.company_register_number || "",
      company_register_date: detail.company_register_date || "",
      company_registration_unit: detail.company_registration_unit || "",
      company_type: detail.company_type || "",
      company_state: detail.company_state || "",
      company_address: detail.company_address || "",
      company_total_stock: detail.company_total_stock || "",
      company_signature_authority: detail.company_signature_authority || "",
      company_province: detail.company_province || "",
      company_city: detail.company_city || "",
      company_postal_code: detail.company_postal_code || "",
      company_checked_at: detail.company_checked_at || "",
      full_name: detail.full_name || "",
      father_name: detail.father_name || "",
      birth_date: detail.birth_date || "",
      email: detail.email || "",
      mobile: detail.mobile || "",
      national_code: detail.national_code || "",
      status: detail.status || "active",
      group_id: detail.group_id == null ? "" : String(detail.group_id),
      postal_code: detail.postal_code || "",
      province: detail.province || "",
      county: detail.county || "",
      city: detail.city || "",
      village: detail.village || "",
      district: detail.district || "",
      street: detail.street || "",
      plaque: detail.plaque || "",
      floor: detail.floor || "",
      address: detail.address || "",
      notes: detail.notes || "",
      official_invoice_allowed: detail.official_invoice_allowed == null ? "" : String(detail.official_invoice_allowed),
      password: "",
      permissions: {
        portal_login: !!(detail.permissions && detail.permissions.portal_login),
        view_services: !!(detail.permissions && detail.permissions.view_services),
        support_tickets: !!(detail.permissions && detail.permissions.support_tickets),
      },
    });
    setNewPassword(""); setOtpCode(""); setEmailCode("");
    setTotpSetup(null); setTotpCode(""); setBackupCodes(null);
    setFormOpen(true);
  };

  const formPayload = () => {
    const payload = {...form};
    payload.birth_date = form.birth_date || null;
    if (form.customer_type !== "legal") {
      for (const field of COMPANY_FIELDS) delete payload[field];
    } else {
      // Company state + check time are lookup provenance: the
      // backend derives both from the recorded Jibit inquiry and
      // ignores anything sent, so don't send them at all.
      delete payload.company_state;
      delete payload.company_checked_at;
    }
    payload.group_id = form.group_id === "" ? null : Number(form.group_id);
    payload.official_invoice_allowed = form.official_invoice_allowed === ""
      ? null : form.official_invoice_allowed === "true";
    if (!editing) {
      if (!payload.password) delete payload.password;
    } else {
      delete payload.password;
    }
    return payload;
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        const updated = await put(`/customers/${editing.id}`, formPayload());
        setEditing(updated);
        toast.success(t("customers.updated"));
      } else {
        await post("/customers", formPayload());
        toast.success(t("customers.added"));
        setFormOpen(false);
      }
      reload();
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await del(`/customers/${id}`);
      toast.success(t("customers.deleted"));
      reload();
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handleAddGroup = async () => {
    if (!groupName.trim()) return;
    const payload = {name: groupName.trim(),
      discount_percent: Number(groupDiscount) || 0,
      official_invoice_allowed: groupOfficial};
    try {
      if (editingGroup) {
        const group = await put(`/customers/groups/${editingGroup.id}`, payload);
        setGroups((prev) => prev.map((g) => (g.id === group.id ? group : g)));
      } else {
        const group = await post("/customers/groups", payload);
        setGroups((prev) => [...prev, group]);
        setField("group_id", String(group.id));
      }
      setGroupName(""); setGroupDiscount(0); setGroupOfficial(true);
      setEditingGroup(null);
      toast.success(t("customers.groupAdded"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handleDeleteGroup = async (group) => {
    try {
      await del(`/customers/groups/${group.id}`);
      setGroups((prev) => prev.filter((g) => g.id !== group.id));
      toast.success(t("customers.groupDeleted"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handlePostalLookup = async () => {
    if (!form.postal_code.trim()) return;
    setBusy("postal");
    try {
      const result = await post("/customers/postal-lookup", {postal_code: form.postal_code.trim()});
      const address = (result && result.address) || {};
      setForm((prev) => ({...prev, ...Object.fromEntries(
        Object.entries(address).filter(([, v]) => v != null && v !== ""))}));
      toast.success(t("customers.postalLookupDone"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setBusy("");
    }
  };

  const handleLegalLookup = async () => {
    if (!form.legal_national_code.trim()) return;
    setBusy("legal");
    try {
      const result = await post("/customers/legal-lookup", {
        legal_national_code: form.legal_national_code.trim(),
      });
      const company = (result && result.company) || {};
      setForm((prev) => ({...prev, ...Object.fromEntries(
        Object.entries(company).filter(([, v]) => v != null && v !== ""))}));
      if (result && result.active === false) {
        toast.error(t("customers.legalInactive"));
      } else {
        toast.success(t("customers.legalLookupDone"));
      }
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setBusy("");
    }
  };

  const runSecurity = async (key, action, successMessage) => {
    setBusy(key);
    try {
      const result = await action();
      if (result && result.customer) setEditing(result.customer);
      if (successMessage) toast.success(successMessage);
      reload();
      return result;
    } catch (err) {
      toast.error(err.message || t("common.error"));
      return null;
    } finally {
      setBusy("");
    }
  };

  const age = computeAge(form.birth_date);
  const verifiedBadge = (ok) => (
    <span className={`badge badge-sm ${ok ? "badge-success" : "badge-warning"}`}>
      {ok ? t("customers.verified") : t("customers.notVerified")}
    </span>
  );
  const shahkarBadge = (customer) => {
    const status = customer.shahkar_status || "not_checked";
    const cls = status === "matched" ? "badge-success"
      : status === "not_matched" ? "badge-danger" : "badge-warning";
    return <span className={`badge badge-sm ${cls}`}>{t(`customers.shahkar.${status}`)}</span>;
  };

  const textField = (field, labelKey, props = {}) => (
    <label className="field-label">
      <span>{t(labelKey)}</span>
      <input
        type="text"
        value={form[field]}
        onChange={(e) => setField(field, e.target.value)}
        {...props}
      />
    </label>
  );

  return (
    <div className="customers-container page-enter">
      <h1 className="gradient-text">{t("customers.title")}</h1>
      <div className="toolbar">
        {canCreate && (
          <button type="button" onClick={openCreate}><Plus size={16} />{t("customers.add")}</button>
        )}
        <button type="button" className="btn-ghost" onClick={() => setGroupOpen(true)}>
          {t("customers.groups")}
        </button>
        <div className="search-wrap">
          <span className="search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
          </span>
          <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="text" className="search-input" placeholder={t("customers.searchPlaceholder")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="filter-container">
          <label htmlFor="customer-type-filter">{t("customers.filterType")}:</label>
          <select id="customer-type-filter" value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}>
            <option value="">{t("common.all")}</option>
            <option value="natural">{t("customers.type.natural")}</option>
            <option value="legal">{t("customers.type.legal")}</option>
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="customer-status-filter">{t("common.status")}:</label>
          <select id="customer-status-filter" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="">{t("common.all")}</option>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`customers.status.${s}`)}</option>)}
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="customer-mobile-filter">{t("customers.filterMobile")}:</label>
          <select id="customer-mobile-filter" value={mobileFilter} onChange={(e) => { setMobileFilter(e.target.value); setPage(1); }}>
            <option value="">{t("common.all")}</option>
            <option value="true">{t("customers.verified")}</option>
            <option value="false">{t("customers.notVerified")}</option>
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="customer-email-filter">{t("customers.filterEmail")}:</label>
          <select id="customer-email-filter" value={emailFilter} onChange={(e) => { setEmailFilter(e.target.value); setPage(1); }}>
            <option value="">{t("common.all")}</option>
            <option value="true">{t("customers.verified")}</option>
            <option value="false">{t("customers.notVerified")}</option>
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="customer-group-filter">{t("customers.group")}:</label>
          <select id="customer-group-filter" value={groupFilter} onChange={(e) => { setGroupFilter(e.target.value); setPage(1); }}>
            <option value="">{t("common.all")}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
        {filtersActive && (
          <button type="button" className="btn-ghost" onClick={clearFilters}>{t("filters.clearAll")}</button>
        )}
      </div>

      {loading ? (
        <TableSkeleton rows={4} />
      ) : customers.length === 0 ? (
        <EmptyState title={t("customers.noCustomers")} text={filtersActive ? t("common.noResults") : undefined} />
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("customers.id")}</th>
                  <th>{t("customers.fullName")}</th>
                  <th>{t("customers.mobile")}</th>
                  <th className="customers-col-extra">{t("common.email")}</th>
                  <th className="customers-col-extra">{t("customers.group")}</th>
                  <th className="customers-col-extra">{t("common.status")}</th>
                  <th className="customers-col-extra">{t("customers.shahkar")}</th>
                  <th className="customers-col-extra">{t("customers.twofa")}</th>
                  <th>{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((customer, i) => (
                  <tr key={customer.id} className="stagger-item" style={{animationDelay: `${i * 40}ms`}}>
                    <td>{customer.id}</td>
                    <td>
                      <div><Link href={`/admin/customers/detail?id=${customer.id}`}>
                        {customer.customer_type === "legal" && customer.company_name
                          ? customer.company_name : customer.full_name}
                      </Link></div>
                      {customer.customer_type === "legal" && (
                        <div className="hint">
                          {customer.full_name}
                          {" "}
                          <span className="badge badge-sm badge-accent">{t("customers.type.legal")}</span>
                        </div>
                      )}
                      {customer.age != null && (
                        <div className="hint">{t("customers.age")}: {customer.age} {t("customers.ageYears")}</div>
                      )}
                    </td>
                    <td>
                      <div dir="ltr">{customer.mobile || "—"}</div>
                      {customer.mobile && verifiedBadge(customer.mobile_verified)}
                    </td>
                    <td className="customers-col-extra">
                      <div dir="ltr">{customer.email || "—"}</div>
                      {customer.email && verifiedBadge(customer.email_verified)}
                    </td>
                    <td className="customers-col-extra">{customer.group_name || "—"}</td>
                    <td className="customers-col-extra">
                      <span className={`badge badge-sm ${customer.status === "active" ? "badge-success" : customer.status === "suspended" ? "badge-danger" : "badge-warning"}`}>
                        {t(`customers.status.${customer.status}`)}
                      </span>
                    </td>
                    <td className="customers-col-extra">{shahkarBadge(customer)}</td>
                    <td className="customers-col-extra">
                      <span className={`badge badge-sm ${customer.totp_enabled ? "badge-success" : "badge-warning"}`}>
                        {customer.totp_enabled ? t("customers.twofaOn") : t("customers.twofaOff")}
                      </span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <Link className="btn-ghost" href={`/admin/customers/detail?id=${customer.id}`}>
                          {t("customers.viewDetail")}
                        </Link>
                        {canUpdate && (
                          <button className="edit-btn icon-btn" title={t("common.edit")} aria-label={t("common.edit")} onClick={() => openEdit(customer)}>{ICONS.edit}</button>
                        )}
                        {canDelete && (
                          <button className="delete-btn icon-btn row-action-extra" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => setPendingDelete(customer)}>{ICONS.delete}</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} total={total} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </>
      )}

      <Modal open={formOpen} wide title={editing ? `${t("customers.edit")} — ${editing.full_name}` : t("customers.add")} onClose={() => setFormOpen(false)}>
        <form className="customers-form" onSubmit={handleSave}>
          {editing && (
            <div className="detail-row"><strong>{t("customers.id")}</strong><span>{editing.id}</span></div>
          )}
          <div className="customers-grid">
            <label className="field-label">
              <span>{t("customers.type")}</span>
              <select value={form.customer_type} onChange={(e) => setField("customer_type", e.target.value)}>
                <option value="natural">{t("customers.type.natural")}</option>
                <option value="legal">{t("customers.type.legal")}</option>
              </select>
            </label>
          </div>

          {form.customer_type === "legal" && (
            <>
              <h4>{t("customers.sectionCompany")}</h4>
              <div className="customers-grid">
                <label className="field-label customers-field-wide">
                  <span>{t("customers.legalNationalCode")}</span>
                  <span className="customers-group-row">
                    <input type="text" inputMode="numeric" dir="ltr" required
                      value={form.legal_national_code}
                      onChange={(e) => setForm((prev) => ({
                        ...prev, legal_national_code: e.target.value,
                        // A different شناسه ملی invalidates the previous
                        // lookup's state until a fresh lookup runs.
                        ...(e.target.value.trim() !== (prev.legal_national_code || "").trim()
                          ? {company_state: "", company_checked_at: ""} : {}),
                      }))} />
                    <button type="button" className="btn-ghost"
                      disabled={busy === "legal" || !form.legal_national_code.trim()}
                      onClick={handleLegalLookup}>
                      {t("customers.legalLookup")}
                    </button>
                  </span>
                </label>
                {textField("economic_code", "customers.economicCode", {inputMode: "numeric", dir: "ltr", required: true})}
                {textField("company_name", "customers.companyName", {required: true})}
                {textField("company_state", "customers.companyState", {required: true, readOnly: true})}
                {textField("company_type", "customers.companyType")}
                {textField("company_register_number", "customers.companyRegisterNumber", {dir: "ltr"})}
                {textField("company_register_date", "customers.companyRegisterDate", {dir: "ltr"})}
                {textField("company_registration_unit", "customers.companyRegistrationUnit")}
                {textField("company_province", "customers.companyProvince")}
                {textField("company_city", "customers.companyCity")}
                {textField("company_postal_code", "customers.companyPostalCode", {inputMode: "numeric", dir: "ltr"})}
                {textField("company_total_stock", "customers.companyTotalStock", {dir: "ltr"})}
                {textField("company_signature_authority", "customers.companySignatureAuthority")}
              </div>
              {form.company_state && form.company_state.trim() !== "فعال" && (
                <p className="hint">{t("customers.legalInactive")}</p>
              )}
              <label className="field-label">
                <span>{t("customers.companyAddress")}</span>
                <textarea rows={2} value={form.company_address}
                  onChange={(e) => setField("company_address", e.target.value)} />
              </label>
            </>
          )}

          <h4>{form.customer_type === "legal"
            ? t("customers.sectionRepresentative")
            : t("customers.sectionPersonal")}</h4>
          <div className="customers-grid">
            {textField("full_name", "customers.fullName", {required: true})}
            {textField("father_name", "customers.fatherName")}
            <label className="field-label">
              <span>{t("customers.birthDate")}</span>
              <DatePicker
                value={form.birth_date}
                onChange={(iso) => setField("birth_date", iso)}
                lang={lang}
                testId="customer-birth-date"
                initialSystem={calendarSystem}
                ariaLabel={t("customers.birthDate")}
              />
              {age != null && <span className="hint">{t("customers.age")}: {age} {t("customers.ageYears")}</span>}
            </label>
            {textField("national_code", "customers.nationalCode", {inputMode: "numeric", dir: "ltr"})}
            <label className="field-label">
              <span>{t("common.status")}</span>
              <select value={form.status} onChange={(e) => setField("status", e.target.value)}>
                {STATUSES.map((s) => <option key={s} value={s}>{t(`customers.status.${s}`)}</option>)}
              </select>
            </label>
            <label className="field-label">
              <span>{t("customers.group")}</span>
              <span className="customers-group-row">
                <select value={form.group_id} onChange={(e) => setField("group_id", e.target.value)}>
                  <option value="">{t("customers.noGroup")}</option>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
                {canCreate && (
                  <button type="button" className="btn-ghost" onClick={() => setGroupOpen(true)}>{t("customers.addGroup")}</button>
                )}
              </span>
            </label>
            <label className="field-label">
              <span>{t("customers.officialInvoice")}</span>
              <select value={form.official_invoice_allowed}
                onChange={(e) => setField("official_invoice_allowed", e.target.value)}>
                <option value="">{t("customers.officialInherit")}</option>
                <option value="true">{t("customers.officialAllowed")}</option>
                <option value="false">{t("customers.officialDenied")}</option>
              </select>
            </label>
          </div>

          <h4>{t("customers.sectionContact")}</h4>
          <div className="customers-grid">
            <label className="field-label">
              <span>{t("customers.mobile")}</span>
              <input type="tel" dir="ltr" value={form.mobile} onChange={(e) => setField("mobile", e.target.value)} />
              {editing && editing.mobile && verifiedBadge(editing.mobile_verified)}
            </label>
            <label className="field-label">
              <span>{t("common.email")}</span>
              <input type="email" dir="ltr" value={form.email} onChange={(e) => setField("email", e.target.value)} />
              {editing && editing.email && verifiedBadge(editing.email_verified)}
            </label>
            <label className="field-label">
              <span>{t("customers.postalCode")}</span>
              <span className="customers-group-row">
                <input type="text" inputMode="numeric" dir="ltr" value={form.postal_code} onChange={(e) => setField("postal_code", e.target.value)} />
                <button type="button" className="btn-ghost" disabled={busy === "postal" || !form.postal_code.trim()} onClick={handlePostalLookup}>
                  {t("customers.postalLookup")}
                </button>
              </span>
            </label>
            {textField("province", "customers.province")}
            {textField("county", "customers.county")}
            {textField("city", "customers.city")}
            {textField("village", "customers.village")}
            {textField("district", "customers.district")}
            {textField("street", "customers.street")}
            {textField("plaque", "customers.plaque")}
            {textField("floor", "customers.floor")}
          </div>
          <label className="field-label">
            <span>{t("customers.address")}</span>
            <textarea rows={2} value={form.address} onChange={(e) => setField("address", e.target.value)} />
          </label>
          <label className="field-label">
            <span>{t("customers.notes")}</span>
            <textarea rows={2} value={form.notes} onChange={(e) => setField("notes", e.target.value)} />
          </label>

          <h4>{t("customers.sectionPermissions")}</h4>
          <p className="hint">{t("customers.permissionsPlaceholderHint")}</p>
          <div className="customers-permissions">
            {PERMISSION_FLAGS.map((flag) => (
              <ToggleSwitch
                key={flag}
                checked={!!form.permissions[flag]}
                onChange={(v) => setForm((prev) => ({
                  ...prev, permissions: {...prev.permissions, [flag]: v}}))}
                label={t(`customers.perm.${flag}`)}
              />
            ))}
          </div>

          {!editing && (
            <>
              <h4>{t("customers.sectionSecurity")}</h4>
              <label className="field-label">
                <span>{t("customers.password")}</span>
                <input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setField("password", e.target.value)} />
                <span className="hint">{t("customers.passwordHint")}</span>
              </label>
              <p className="hint">{t("customers.saveFirstHint")}</p>
            </>
          )}

          {editing && canVerify && (
            <>
              <h4>{t("customers.sectionSecurity")}</h4>
              <div className="customers-security">
                <div className="customers-security-block">
                  <strong>{t("customers.password")}</strong>
                  <span className="hint">{editing.has_password ? t("customers.hasPassword") : t("customers.noPassword")}</span>
                  <div className="customers-inline-row">
                    <input type="password" autoComplete="new-password" placeholder={t("customers.newPassword")} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
                    <button type="button" className="btn-ghost" disabled={!newPassword || busy === "password"}
                      onClick={async () => {
                        const result = await runSecurity("password",
                          () => post(`/customers/${editing.id}/password`, {new_password: newPassword}),
                          t("customers.passwordChanged"));
                        if (result) setNewPassword("");
                      }}>
                      {t("customers.changePassword")}
                    </button>
                  </div>
                </div>

                <div className="customers-security-block">
                  <strong>{t("customers.mobile")}</strong>
                  <span>{editing.mobile ? verifiedBadge(editing.mobile_verified) : null} {shahkarBadge(editing)}</span>
                  {editing.shahkar_message && <span className="hint">{editing.shahkar_message}</span>}
                  <div className="customers-inline-row">
                    <button type="button" className="btn-ghost" disabled={!editing.mobile || busy === "otp-send"}
                      onClick={() => runSecurity("otp-send",
                        () => post(`/customers/${editing.id}/mobile/send-otp`, {}),
                        t("customers.otpSent"))}>
                      {t("customers.sendOtp")}
                    </button>
                    <input type="text" inputMode="numeric" dir="ltr" placeholder={t("customers.otpCode")} value={otpCode} onChange={(e) => setOtpCode(e.target.value)} />
                    <button type="button" className="btn-ghost" disabled={!otpCode.trim() || busy === "otp-confirm"}
                      onClick={async () => {
                        const result = await runSecurity("otp-confirm",
                          () => post(`/customers/${editing.id}/mobile/confirm`, {code: otpCode.trim()}),
                          t("customers.mobileVerifyDone"));
                        if (result) {
                          setOtpCode("");
                          if (result.shahkar && result.shahkar.message) {
                            toast.success(result.shahkar.message);
                          }
                        }
                      }}>
                      {t("customers.confirmOtp")}
                    </button>
                  </div>
                </div>

                <div className="customers-security-block">
                  <strong>{t("common.email")}</strong>
                  <span>{editing.email ? verifiedBadge(editing.email_verified) : null}</span>
                  <div className="customers-inline-row">
                    <button type="button" className="btn-ghost" disabled={!editing.email || busy === "email-send"}
                      onClick={() => runSecurity("email-send",
                        () => post(`/customers/${editing.id}/email/send`, {}),
                        t("customers.emailSent"))}>
                      {t("customers.sendEmailVerification")}
                    </button>
                    <input type="text" dir="ltr" placeholder={t("customers.emailCode")} value={emailCode} onChange={(e) => setEmailCode(e.target.value)} />
                    <button type="button" className="btn-ghost" disabled={!emailCode.trim() || busy === "email-confirm"}
                      onClick={async () => {
                        const result = await runSecurity("email-confirm",
                          () => post(`/customers/${editing.id}/email/confirm`, {code: emailCode.trim()}),
                          t("customers.emailVerifyDone"));
                        if (result) setEmailCode("");
                      }}>
                      {t("customers.confirmEmail")}
                    </button>
                    <button type="button" className="btn-ghost" disabled={!editing.email || busy === "email-mark"}
                      onClick={() => runSecurity("email-mark",
                        () => post(`/customers/${editing.id}/email/mark-verified`, {}),
                        t("customers.emailVerifyDone"))}>
                      {t("customers.markEmailVerified")}
                    </button>
                  </div>
                </div>

                <div className="customers-security-block">
                  <strong>{t("customers.twofa")}</strong>
                  <span className={`badge badge-sm ${editing.totp_enabled ? "badge-success" : "badge-warning"}`}>
                    {editing.totp_enabled ? t("customers.twofaOn") : t("customers.twofaOff")}
                  </span>
                  {!editing.totp_enabled && !totpSetup && (
                    <div className="customers-inline-row">
                      <button type="button" className="btn-ghost" disabled={busy === "totp-setup"}
                        onClick={async () => {
                          const result = await runSecurity("totp-setup",
                            () => post(`/customers/${editing.id}/2fa/setup`, {}), null);
                          if (result) setTotpSetup(result);
                        }}>
                        {t("customers.twofaSetup")}
                      </button>
                    </div>
                  )}
                  {totpSetup && (
                    <div className="customers-totp-setup">
                      <p className="hint">{t("customers.twofaSetupHint")}</p>
                      {totpSetup.qr_data_url && <img src={totpSetup.qr_data_url} alt="" width="180" height="180" />}
                      <div className="detail-row"><strong>{t("customers.twofaSecret")}</strong><span dir="ltr">{totpSetup.secret}</span></div>
                      <div className="customers-inline-row">
                        <input type="text" inputMode="numeric" dir="ltr" placeholder={t("customers.twofaCode")} value={totpCode} onChange={(e) => setTotpCode(e.target.value)} />
                        <button type="button" className="btn-ghost" disabled={!totpCode.trim() || busy === "totp-enable"}
                          onClick={async () => {
                            const result = await runSecurity("totp-enable",
                              () => post(`/customers/${editing.id}/2fa/enable`, {code: totpCode.trim()}),
                              t("customers.twofaEnabled"));
                            if (result) {
                              setTotpSetup(null); setTotpCode("");
                              setBackupCodes(result.backup_codes || []);
                            }
                          }}>
                          {t("customers.twofaEnable")}
                        </button>
                      </div>
                    </div>
                  )}
                  {backupCodes && backupCodes.length > 0 && (
                    <div className="customers-backup-codes">
                      <strong>{t("customers.backupCodes")}</strong>
                      <div dir="ltr">{backupCodes.join("  ")}</div>
                    </div>
                  )}
                  {editing.totp_enabled && (
                    <div className="customers-inline-row">
                      <button type="button" className="btn-danger" disabled={busy === "totp-disable"}
                        onClick={() => runSecurity("totp-disable",
                          () => post(`/customers/${editing.id}/2fa/disable`, {}),
                          t("customers.twofaDisabled"))}>
                        {t("customers.twofaDisable")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          <div className="form-row">
            <button type="submit" disabled={saving}>{t("common.save")}</button>
            <button type="button" className="btn-ghost" onClick={() => setFormOpen(false)}>{t("common.cancel")}</button>
            {editing && canDelete && (
              <button type="button" className="btn-danger" onClick={() => { setFormOpen(false); setPendingDelete(editing); }}>
                {t("common.delete")}
              </button>
            )}
          </div>
        </form>
      </Modal>

      <Modal open={groupOpen} wide title={t("customers.groups")} onClose={() => setGroupOpen(false)}>
        <div className="finance-form">
          <ul className="finance-list">
            {groups.map((group) => (
              <li key={group.id} className="finance-row glass-card">
                <span className="finance-row-main">
                  <span className="finance-row-title">{group.name}</span>
                  <span className="finance-meta">
                    {t("customers.groupDiscount")}: {group.discount_percent || 0}
                    {" · "}{t("customers.officialInvoice")}: {group.official_invoice_allowed === false
                      ? t("customers.officialDenied") : t("customers.officialAllowed")}
                  </span>
                </span>
                <span className="finance-actions">
                  {canUpdate && (
                    <button type="button" className="btn-ghost" onClick={() => {
                      setEditingGroup(group); setGroupName(group.name);
                      setGroupDiscount(group.discount_percent || 0);
                      setGroupOfficial(group.official_invoice_allowed !== false);
                    }}>{t("common.edit")}</button>
                  )}
                  {canDelete && (
                    <button type="button" className="btn-ghost"
                      onClick={() => handleDeleteGroup(group)}>{t("common.delete")}</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {(canCreate || editingGroup) && (
            <>
              <h4>{editingGroup ? t("customers.editGroup") : t("customers.addGroup")}</h4>
              <label className="field-label">
                <span>{t("customers.groupName")}</span>
                <input type="text" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
              </label>
              <label className="field-label">
                <span>{t("customers.groupDiscount")}</span>
                <input type="number" min="0" max="100" step="0.5" value={groupDiscount}
                  onChange={(e) => setGroupDiscount(e.target.value)} />
              </label>
              <ToggleSwitch checked={groupOfficial} onChange={setGroupOfficial}
                label={t("customers.groupOfficialInvoice")} />
              <div className="form-row">
                <button type="button" onClick={handleAddGroup}>{t("common.save")}</button>
                <button type="button" className="btn-ghost" onClick={() => setGroupOpen(false)}>{t("common.cancel")}</button>
              </div>
            </>
          )}
        </div>
      </Modal>

      <ConfirmModal
        open={pendingDelete !== null}
        message={t("customers.deleteConfirm")}
        onConfirm={() => {
          const customer = pendingDelete;
          setPendingDelete(null);
          if (customer) handleDelete(customer.id);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

export default Customers;
