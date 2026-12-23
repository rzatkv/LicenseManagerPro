"use client";
import React, {useState, useEffect, useCallback} from "react";
import Link from "next/link";
import {get, getList, post, put, del, postForm} from "../utils/api";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {hasPermission, checkSessionResponse} from "../utils/auth";
import {formatPrice, formatFileSize, normalizeCurrency} from "../utils/currency";
import ToggleSwitch from "../components/ToggleSwitch";
import {formatDateTimeInSystem} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import LiveIndicator from "../components/LiveIndicator";
import ConfirmModal from "../components/ConfirmModal";
import CopyButton from "../components/CopyButton";
import EmptyState from "../components/EmptyState";
import Pagination from "../components/Pagination";
import {usePageSize} from "../utils/responsive";
import {TableSkeleton} from "../components/Skeleton";
import Wizard from "../components/Wizard";
import Modal from "../components/Modal";
import ChipSelect from "../components/ChipSelect";
import "../styles/Products.css";
import {Plus} from "lucide-react";

// Compact action icons (defect 3): five text buttons made the actions cell
// wider than a phone viewport; 32px icon buttons keep the cell narrow.
const ICONS = {
  view: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>,
  edit: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 3a2.8 2.8 0 114 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>,
  test: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>,
  delete: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>,
};

const ALL_CYCLES = ["monthly", "quarterly", "semiannual", "annual", "biennial", "lifetime"];
// Extensible product type (2026-12-15): only "license" exists today.
const ALL_TYPES = ["license"];
const PERIOD_CYCLES = [...ALL_CYCLES, "custom"];
const ALL_EVENTS = ["license.created", "license.renewed", "license.revoked", "license.expiring", "license.expired", "license.validated_failed"];

const emptyForm = {
  name: "", slug: "", description: "", status: "active", product_type: "license",
  billing_cycles: ["monthly", "annual"], webhook_url: "", webhook_events: [], webhook_secret: "",
  group_id: "", key_prefix: "", key_segments: 4, key_segment_length: 4, max_reissues: 0,
  license_key_length: "", lock_ip: true, lock_domain: true, lock_install_path: true,
  user_can_view_install_path: false, periods: [],
  notes: "",
};

const emptyPeriod = () => ({cycle: "monthly", duration_days: "", label: "", price: "", is_active: true});

/** License settings fields shared by the create wizard and the edit
 * popup: type, prefix + unique-part length, lock toggles. */
function LicenseSettingsFields({form, setForm, t}) {
  const set = (patch) => setForm((prev) => ({...prev, ...patch}));
  return (
    <>
      <h4>{t("products.licenseSettings")}</h4>
      <div className="form-row">
        <label className="field-label"><span>{t("products.type")}</span>
          <select value={form.product_type} onChange={(e) => set({product_type: e.target.value})} aria-label={t("products.type")}>
            {ALL_TYPES.map((type) => <option key={type} value={type}>{t(`products.type.${type}`)}</option>)}
          </select>
        </label>
        <label className="field-label"><span>{t("products.keyPrefix")}</span>
          <input type="text" placeholder="BotNotifier" value={form.key_prefix} onChange={(e) => set({key_prefix: e.target.value})} />
        </label>
        <label className="field-label"><span>{t("products.licenseKeyLength")}</span>
          <input type="number" min="4" max="64" value={form.license_key_length} onChange={(e) => set({license_key_length: e.target.value})} />
        </label>
      </div>
      <p className="hint">{t("products.licenseKeyLengthHint")}</p>
      <div className="form-row">
        <label className="field-label"><span>{t("products.keySegments")}</span>
          <input type="number" min="1" max="8" value={form.key_segments} onChange={(e) => set({key_segments: e.target.value})} />
        </label>
        <label className="field-label"><span>{t("products.keySegmentLength")}</span>
          <input type="number" min="2" max="8" value={form.key_segment_length} onChange={(e) => set({key_segment_length: e.target.value})} />
        </label>
        <label className="field-label"><span>{t("products.maxReissues")}</span>
          <input type="number" min="0" value={form.max_reissues} onChange={(e) => set({max_reissues: e.target.value})} />
        </label>
      </div>
      <div className="toggle-grid">
        <ToggleSwitch checked={!!form.lock_ip} onChange={(v) => set({lock_ip: v})} label={t("products.lockIp")} />
        <ToggleSwitch checked={!!form.lock_domain} onChange={(v) => set({lock_domain: v})} label={t("products.lockDomain")} />
        <ToggleSwitch checked={!!form.lock_install_path} onChange={(v) => set({lock_install_path: v})} label={t("products.lockInstallPath")} />
        <ToggleSwitch checked={!!form.user_can_view_install_path} onChange={(v) => set({user_can_view_install_path: v})} label={t("products.userCanViewInstallPath")} />
      </div>
      <p className="hint">{t("products.lockHint")}</p>
    </>
  );
}

/** Priced-periods editor (products:pricing only — the caller hides it
 * without the permission; the backend enforces it regardless). Prices
 * are whole amounts in the system currency, labelled everywhere. */
function PeriodsEditor({form, setForm, t, currency}) {
  const periods = form.periods || [];
  const update = (index, patch) =>
    setForm((prev) => ({...prev, periods: prev.periods.map((row, i) => (i === index ? {...row, ...patch} : row))}));
  const remove = (index) =>
    setForm((prev) => ({...prev, periods: prev.periods.filter((_, i) => i !== index)}));
  return (
    <div className="periods-editor">
      <h4>{t("products.periods")}</h4>
      {periods.length === 0 && <p className="hint">{t("products.noPeriods")}</p>}
      {periods.map((row, index) => (
        <div className="period-row" key={index}>
          <label className="field-label"><span>{t("products.period")}</span>
            <select value={row.cycle} onChange={(e) => update(index, {cycle: e.target.value})} aria-label={t("products.period")}>
              {PERIOD_CYCLES.map((cycle) => <option key={cycle} value={cycle}>{t(`cycle.${cycle}`)}</option>)}
            </select>
          </label>
          {row.cycle === "custom" && (
            <label className="field-label"><span>{t("products.durationDays")}</span>
              <input type="number" min="1" value={row.duration_days} onChange={(e) => update(index, {duration_days: e.target.value})} />
            </label>
          )}
          <label className="field-label"><span>{t("products.periodLabel")}</span>
            <input type="text" value={row.label} onChange={(e) => update(index, {label: e.target.value})} />
          </label>
          <label className="field-label"><span>{t("products.price")} ({t(`currency.${currency}`)})</span>
            <input type="number" min="0" value={row.price} onChange={(e) => update(index, {price: e.target.value})} />
          </label>
          <ToggleSwitch checked={row.is_active !== false} onChange={(v) => update(index, {is_active: v})} label={t("products.periodActive")} />
          <button type="button" className="delete-btn icon-btn" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => remove(index)}>{ICONS.delete}</button>
        </div>
      ))}
      <button type="button" className="btn-ghost" onClick={() => setForm((prev) => ({...prev, periods: [...(prev.periods || []), emptyPeriod()]}))}>
        <Plus size={16} />{t("products.addPeriod")}
      </button>
    </div>
  );
}

function Products() {
  const {t, lang} = useLanguage();
  const {calendarSystem} = useCalendarSystem();
  const {toast} = useToast();
  const [products, setProducts] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = usePageSize("products");
    // Breakpoint change resets to page 1 (the fetch refetches via its
    // pageSize dep below).
    useEffect(() => { setPage(1); }, [pageSize]);
  const [search, setSearch] = useState("");
  // `loading` comes from useListFetch below (it owns the fetch state).
  const [groups, setGroups] = useState([]);
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [periodFilter, setPeriodFilter] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => { setDebouncedSearch(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  // Categorized permissions (default none): priced periods and
  // version files are hidden without them; the backend enforces both.
  const canPricing = hasPermission("products:pricing");
  const canFiles = hasPermission("products:files");
  const [currency, setCurrency] = useState("toman");
  const [productFiles, setProductFiles] = useState([]);
  const [fileVersion, setFileVersion] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [detailsId, setDetailsId] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [testResult, setTestResult] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [showProductWizard, setShowProductWizard] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [wizardForm, setWizardForm] = useState(emptyForm);
  const [wizardBusy, setWizardBusy] = useState(false);
  // Notes feature (v3.0): the notes field is shown only while the
  // product_notes_enabled setting is "on" (default on); the backend
  // rejects notes with 400 while it is off.
  const [notesEnabled, setNotesEnabled] = useState(true);

  // v3.0.6: shared list fetch (loading + toast + empty fallback).
  const {loading, reloadQuiet: fetchProductsQuiet, lastUpdated} = useListFetch(
    async () => {
      const params = new URLSearchParams();
      if (groupFilter) params.set("group_id", groupFilter);
      if (statusFilter) params.set("status", statusFilter);
      if (typeFilter) params.set("product_type", typeFilter);
      if (periodFilter) params.set("has_periods", periodFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      const query = params.toString();
      return getList(query ? `/products?${query}` : "/products", {skip: (page - 1) * pageSize, limit: pageSize});
    },
    [page, pageSize, groupFilter, statusFilter, typeFilter, periodFilter, debouncedSearch],
    {
      onData: ({items, total: t}) => { setProducts(items); setTotal(t); },
      onError: () => { setProducts([]); setTotal(0); },
    },
  );

  // Live auto-refresh (v3.0.11): quiet 60s tick, pauses when hidden.
  useLiveRefresh(fetchProductsQuiet);

  // v3.0.6: auxiliary picker data — silent on failure (a failed group
  // picker must never spam the user), same policy as before.
  useListFetch(
    async () => get("/product-groups"),
    [],
    {
      silent: true,
      onData: (data) => setGroups(Array.isArray(data) ? data : []),
      onError: () => setGroups([]),
    },
  );
  useEffect(() => {
    (async () => {
      try {
        const data = await get("/settings");
        setNotesEnabled(data.product_notes_enabled !== "off");
        setCurrency(normalizeCurrency(data.system_currency));
      } catch (err) { /* default (on) stays */ }
    })();
  }, []);

  const fetchDeliveries = useCallback(async (productId) => {
    try {
      const data = await get(`/webhooks/deliveries?product_id=${productId}&limit=50`);
      setDeliveries(Array.isArray(data) ? data : []);
    } catch (err) {
      setDeliveries([]);
    }
  }, []);

  useEffect(() => {
    if (detailsId) fetchDeliveries(detailsId);
  }, [detailsId, fetchDeliveries]);

  const fetchFiles = useCallback(async (productId) => {
    if (!canFiles) { setProductFiles([]); return; }
    try {
      const data = await get(`/products/${productId}/files`);
      setProductFiles(Array.isArray(data) ? data : []);
    } catch (err) {
      setProductFiles([]);
    }
  }, [canFiles]);

  useEffect(() => {
    if (detailsId) fetchFiles(detailsId);
    else setProductFiles([]);
  }, [detailsId, fetchFiles]);

  const handleUploadFile = async () => {
    if (!detailsId || !selectedFile || !fileVersion.trim()) return;
    setFileBusy(true);
    try {
      if (DEMO_MODE) {
        // Demo has no server storage: the mock keeps file metadata.
        await post(`/products/${detailsId}/files`, {
          version_label: fileVersion.trim(),
          filename: selectedFile.name,
          size_bytes: selectedFile.size,
          content_type: selectedFile.type || null,
        });
      } else {
        const formData = new FormData();
        formData.append("version_label", fileVersion.trim());
        formData.append("file", selectedFile);
        await postForm(`/products/${detailsId}/files`, formData);
      }
      setFileVersion("");
      setSelectedFile(null);
      await fetchFiles(detailsId);
      fetchProductsQuiet();
      toast.success(t("products.fileUploaded"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setFileBusy(false);
    }
  };

  const handleDownloadFile = async (file) => {
    try {
      if (DEMO_MODE) {
        const blob = new Blob([`${file.original_filename} (${file.version_label})`], {type: "text/plain"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.original_filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        return;
      }
      const response = await fetch(`${API_BASE_URL}/products/${detailsId}/files/${file.id}/download`, {
        headers: {Authorization: `Bearer ${localStorage.getItem("token") || ""}`},
      });
      await checkSessionResponse(response);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.original_filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handleDeleteFile = async (file) => {
    try {
      await del(`/products/${detailsId}/files/${file.id}`);
      await fetchFiles(detailsId);
      fetchProductsQuiet();
      toast.success(t("products.fileDeleted"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const detailsProduct = products.find((p) => p.id === detailsId) || null;

  const groupName = (id) => {
    if (!id) return t("products.noGroup");
    const g = groups.find((x) => x.id === id);
    return g ? g.name : `#${id}`;
  };

  const toggleIn = (field, value, state, setState) => {
    setState((prev) => ({
      ...prev,
      [field]: prev[field].includes(value) ? prev[field].filter((v) => v !== value) : [...prev[field], value],
    }));
  };

  const handleEdit = (p) => {
    setEditingId(p.id);
    setForm({
      name: p.name, slug: p.slug || "", description: p.description || "",
      status: p.status || "active", product_type: p.product_type || "license",
      billing_cycles: p.billing_cycles || [], webhook_url: p.webhook_url || "",
      webhook_events: p.webhook_events || [], webhook_secret: p.webhook_secret || "",
      group_id: p.group_id ? String(p.group_id) : "",
      key_prefix: p.key_prefix || "", key_segments: p.key_segments ?? 4,
      key_segment_length: p.key_segment_length ?? 4, max_reissues: p.max_reissues ?? 0,
      license_key_length: p.license_key_length ?? "",
      lock_ip: p.lock_ip !== false, lock_domain: p.lock_domain !== false,
      lock_install_path: p.lock_install_path !== false,
      user_can_view_install_path: !!p.user_can_view_install_path,
      periods: (p.periods || []).map((row) => ({
        cycle: row.cycle,
        duration_days: row.duration_days ?? "",
        label: row.label || "",
        price: row.price ?? "",
        is_active: row.is_active !== false,
      })),
      notes: p.notes || "",
    });
    setTestResult(null);
  };

  const resetForm = () => { setForm(emptyForm); setEditingId(null); setTestResult(null); };

  const productPayload = (f) => ({
    name: f.name,
    slug: f.slug || undefined,
    description: f.description || undefined,
    status: f.status,
    product_type: f.product_type || "license",
    billing_cycles: f.billing_cycles,
    webhook_url: f.webhook_url || undefined,
    webhook_events: f.webhook_events,
    webhook_secret: f.webhook_secret || undefined,
    group_id: f.group_id ? Number(f.group_id) : null,
    key_prefix: f.key_prefix || null,
    key_segments: Number(f.key_segments) || 4,
    key_segment_length: Number(f.key_segment_length) || 4,
    license_key_length: f.license_key_length ? Number(f.license_key_length) : null,
    lock_ip: !!f.lock_ip,
    lock_domain: !!f.lock_domain,
    lock_install_path: !!f.lock_install_path,
    user_can_view_install_path: !!f.user_can_view_install_path,
    // Periods are pricing data: only sent with products:pricing, so a
    // manager's plain product edit neither 403s nor wipes prices.
    ...(canPricing ? {
      periods: (f.periods || []).map((row, index) => ({
        cycle: row.cycle,
        duration_days: row.cycle === "custom" ? Number(row.duration_days) || null : null,
        label: row.label || null,
        price: Number(row.price) || 0,
        is_active: row.is_active !== false,
        sort_order: index,
      })),
    } : {}),
    max_reissues: Number(f.max_reissues) || 0,
    // Notes are sent only while the feature is on: with it off the
    // field is hidden, and a stale prefilled value would 400 the save.
    ...(notesEnabled ? {notes: f.notes || undefined} : {}),
  });

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const updated = await put(`/products/${editingId}`, productPayload(form));
      setProducts(products.map((p) => (p.id === editingId ? updated : p)));
      toast.success(t("products.updated"));
      resetForm();
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handleWizardCreate = async () => {
    if (!wizardForm.name.trim()) { toast.error(t("wizard.nameRequired")); return; }
    if (wizardForm.billing_cycles.length === 0) { toast.error(t("wizard.noCycles")); return; }
    setWizardBusy(true);
    try {
      const created = await post("/products", productPayload(wizardForm));
      if (page === 1) setProducts([...products, created].slice(0, pageSize));
      setTotal((prev) => prev + 1);
      toast.success(t("products.created"));
      setWizardForm(emptyForm);
      setWizardStep(0);
      setShowProductWizard(false);
    } catch (err) {
      toast.error(err.message || t("common.error"));
    } finally {
      setWizardBusy(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await del(`/products/${id}`);
      setProducts(products.filter((p) => p.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
      if (detailsId === id) { setDetailsId(null); setDeliveries([]); }
      toast.success(t("products.deleted"));
    } catch (err) {
      toast.error(err.message || t("common.error"));
    }
  };

  const handleTestWebhook = async (id) => {
    try {
      const result = await post(`/products/${id}/test-webhook`, {});
      setTestResult({id, ...result});
      fetchDeliveries(id);
      toast.success(t("common.success"));
    } catch (err) {
      setTestResult({id, success: false, status_code: null, error: err.message});
      toast.error(err.message || t("common.error"));
    }
  };

  // Search + filters run on the server (name/slug/description text,
  // group, status, type, priced-period presence) so pagination totals
  // stay correct across pages.
  const visible = products;

  const wizardCanNext =
    wizardStep === 0 ? wizardForm.name.trim().length > 0
    : wizardStep === 1 ? wizardForm.billing_cycles.length > 0
    : true;

  const periodSummary = (rows) => (rows || []).length
    ? rows.map((row) => `${row.label || t(`cycle.${row.cycle}`)}: ${formatPrice(Number(row.price) || 0, currency, lang, t)}`).join("، ")
    : "-";
  const reviewRows = [
    [t("products.name"), wizardForm.name],
    [t("products.type"), t(`products.type.${wizardForm.product_type || "license"}`)],
    [t("products.slug"), wizardForm.slug || "-"],
    [t("products.description"), wizardForm.description || "-"],
    [t("products.group"), groupName(wizardForm.group_id ? Number(wizardForm.group_id) : null)],
    [t("products.cycles"), wizardForm.billing_cycles.map((c) => t(`cycle.${c}`)).join(", ")],
    [t("products.keyFormat"), wizardForm.key_prefix
      ? (wizardForm.license_key_length
        ? `${wizardForm.key_prefix}-${"x".repeat(Number(wizardForm.license_key_length) || 0)}`
        : `${wizardForm.key_prefix}-XXXX × ${wizardForm.key_segments}`)
      : t("products.notConfigured")],
    ...(canPricing ? [[t("products.periods"), periodSummary(wizardForm.periods)]] : []),
    [t("products.maxReissues"), String(wizardForm.max_reissues || 0)],
    [t("products.webhookUrl"), wizardForm.webhook_url || t("products.notConfigured")],
    [t("products.webhookEvents"), wizardForm.webhook_events.length ? wizardForm.webhook_events.join(", ") : "-"],
    ...(notesEnabled ? [[t("products.notes"), wizardForm.notes || "-"]] : []),
  ];

  return (
    <div className="products-container page-enter">
      <h1 className="gradient-text">{t("products.title")}</h1>

      <div className="toolbar">
        <button onClick={() => { setShowProductWizard(true); setWizardStep(0); }}><Plus size={16} />{t("products.create")}</button>
        <Link className="btn-ghost" href="/admin/product-groups">{t("groups.manage")}</Link>
      </div>

      {/* v3.0.1: the create wizard opens in the animated Modal (same
          popup as Edit) — inline it pushed the whole table down the
          page on phones. The Modal title carries the heading now, so
          the Wizard renders without its own. */}
      <Modal open={showProductWizard} title={t("products.create")} onClose={() => { setShowProductWizard(false); setWizardStep(0); setWizardForm(emptyForm); }}>
        <Wizard
          steps={[t("wizard.basics"), t("wizard.cycles"), t("wizard.webhook"), t("wizard.review")]}
          step={wizardStep}
          onStepChange={setWizardStep}
          canNext={wizardCanNext}
          onSubmit={handleWizardCreate}
          submitting={wizardBusy}
          onCancel={() => { setShowProductWizard(false); setWizardStep(0); setWizardForm(emptyForm); }}
        >
          {wizardStep === 0 && (
            <>
              <div className="form-row">
                <input type="text" placeholder={t("products.name")} value={wizardForm.name} onChange={(e) => setWizardForm({...wizardForm, name: e.target.value})} required />
                <input type="text" placeholder={t("products.slug")} value={wizardForm.slug} onChange={(e) => setWizardForm({...wizardForm, slug: e.target.value})} />
              </div>
              <input type="text" placeholder={t("products.description")} value={wizardForm.description} onChange={(e) => setWizardForm({...wizardForm, description: e.target.value})} />
              {notesEnabled && (
                <textarea placeholder={t("products.notes")} value={wizardForm.notes} onChange={(e) => setWizardForm({...wizardForm, notes: e.target.value})} rows={3} />
              )}
              <div className="form-row">
                <select value={wizardForm.status} onChange={(e) => setWizardForm({...wizardForm, status: e.target.value})}>
                  <option value="active">{t("common.active")}</option>
                  <option value="inactive">{t("common.inactive")}</option>
                </select>
                <select value={wizardForm.group_id} onChange={(e) => setWizardForm({...wizardForm, group_id: e.target.value})} aria-label={t("products.group")}>
                  <option value="">{t("products.noGroup")}</option>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              </div>
              <p className="hint">{t("products.slugHint")}</p>
              <LicenseSettingsFields form={wizardForm} setForm={setWizardForm} t={t} />
            </>
          )}
          {wizardStep === 1 && (
            <>
            <div className="check-field">
              <div className="check-field-title">{t("products.cycles")}</div>
              <ChipSelect
                ariaLabel={t("products.cycles")}
                options={ALL_CYCLES.map((c) => ({value: c, label: t(`cycle.${c}`)}))}
                selected={wizardForm.billing_cycles}
                onToggle={(c) => toggleIn("billing_cycles", c, wizardForm, setWizardForm)}
              />
            </div>
            {canPricing && <PeriodsEditor form={wizardForm} setForm={setWizardForm} t={t} currency={currency} />}
            </>
          )}
          {wizardStep === 2 && (
            <>
              <input type="url" placeholder={t("products.webhookUrl")} value={wizardForm.webhook_url} onChange={(e) => setWizardForm({...wizardForm, webhook_url: e.target.value})} />
              <div className="check-field">
                <div className="check-field-title">{t("products.webhookEvents")}</div>
                <ChipSelect
                  ariaLabel={t("products.webhookEvents")}
                  options={ALL_EVENTS}
                  selected={wizardForm.webhook_events}
                  onToggle={(ev) => toggleIn("webhook_events", ev, wizardForm, setWizardForm)}
                />
              </div>
              <input type="password" autoComplete="new-password" name="lmp-secret-value" data-lpignore="true" data-1p-ignore="true" readOnly onFocus={(e) => e.currentTarget.removeAttribute("readonly")} placeholder={t("products.webhookSecret")} value={wizardForm.webhook_secret} onChange={(e) => setWizardForm({...wizardForm, webhook_secret: e.target.value})} />
            </>
          )}
          {wizardStep === 3 && (
            <div className="wizard-review">
              {reviewRows.map(([label, value]) => (
                <div key={label} className="wizard-review-row"><strong>{label}</strong><span>{value}</span></div>
              ))}
            </div>
          )}
        </Wizard>
      </Modal>

      <Modal open={editingId !== null} title={editingId !== null ? `${t("products.edit")} #${editingId}` : ""} onClose={resetForm}>
        <form className="product-form" onSubmit={handleSubmit}>
          <div className="form-row">
            <input type="text" placeholder={t("products.name")} value={form.name} onChange={(e) => setForm({...form, name: e.target.value})} required />
            <input type="text" placeholder={t("products.slug")} value={form.slug} onChange={(e) => setForm({...form, slug: e.target.value})} />
          </div>
          <input type="text" placeholder={t("products.description")} value={form.description} onChange={(e) => setForm({...form, description: e.target.value})} />
          {notesEnabled && (
            <textarea placeholder={t("products.notes")} value={form.notes} onChange={(e) => setForm({...form, notes: e.target.value})} rows={3} />
          )}
          <div className="form-row">
            <select value={form.status} onChange={(e) => setForm({...form, status: e.target.value})}>
              <option value="active">{t("common.active")}</option>
              <option value="inactive">{t("common.inactive")}</option>
            </select>
            <select value={form.group_id} onChange={(e) => setForm({...form, group_id: e.target.value})} aria-label={t("products.group")}>
              <option value="">{t("products.noGroup")}</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          <LicenseSettingsFields form={form} setForm={setForm} t={t} />
          <div className="check-field">
            <div className="check-field-title">{t("products.cycles")}</div>
            <ChipSelect
              ariaLabel={t("products.cycles")}
              options={ALL_CYCLES.map((c) => ({value: c, label: t(`cycle.${c}`)}))}
              selected={form.billing_cycles}
              onToggle={(c) => toggleIn("billing_cycles", c, form, setForm)}
            />
          </div>
          {canPricing && <PeriodsEditor form={form} setForm={setForm} t={t} currency={currency} />}
          <input type="url" placeholder={t("products.webhookUrl")} value={form.webhook_url} onChange={(e) => setForm({...form, webhook_url: e.target.value})} />
          <div className="check-field">
            <div className="check-field-title">{t("products.webhookEvents")}</div>
            <ChipSelect
              ariaLabel={t("products.webhookEvents")}
              options={ALL_EVENTS}
              selected={form.webhook_events}
              onToggle={(ev) => toggleIn("webhook_events", ev, form, setForm)}
            />
          </div>
          <input type="password" autoComplete="new-password" name="lmp-secret-value" data-lpignore="true" data-1p-ignore="true" readOnly onFocus={(e) => e.currentTarget.removeAttribute("readonly")} placeholder={t("products.webhookSecret")} value={form.webhook_secret} onChange={(e) => setForm({...form, webhook_secret: e.target.value})} />
          <div className="form-row">
            <button type="submit">{t("common.save")}</button>
            <button type="button" className="btn-ghost" onClick={resetForm}>{t("common.cancel")}</button>
          </div>
          <p className="hint">{t("products.slugHint")}</p>
        </form>
      </Modal>

      <div className="toolbar">
        <LiveIndicator lastUpdated={lastUpdated} />
        <div className="filter-container">
          <label htmlFor="group-filter">{t("products.group")}:</label>
          <select id="group-filter" value={groupFilter} onChange={(e) => { setGroupFilter(e.target.value); setPage(1); }}>
            <option value="">{t("groups.selectGroup")}</option>
            <option value="0">{t("products.noGroup")}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="status-filter">{t("products.status")}:</label>
          <select id="status-filter" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="">{t("products.allStatuses")}</option>
            <option value="active">{t("common.active")}</option>
            <option value="inactive">{t("common.inactive")}</option>
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="type-filter">{t("products.type")}:</label>
          <select id="type-filter" value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}>
            <option value="">{t("products.allTypes")}</option>
            {ALL_TYPES.map((type) => <option key={type} value={type}>{t(`products.type.${type}`)}</option>)}
          </select>
        </div>
        <div className="filter-container">
          <label htmlFor="period-filter">{t("products.periodPresence")}:</label>
          <select id="period-filter" value={periodFilter} onChange={(e) => { setPeriodFilter(e.target.value); setPage(1); }}>
            <option value="">{t("products.allPeriods")}</option>
            <option value="true">{t("products.withPeriods")}</option>
            <option value="false">{t("products.withoutPeriods")}</option>
          </select>
        </div>
        <div className="search-wrap">
          <span className="search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
          </span>
          <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="text" className="search-input" placeholder={t("products.searchPlaceholder")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={4} />
      ) : visible.length === 0 ? (
        <EmptyState title={t("products.noProducts")} text={search ? t("common.noResults") : undefined} />
      ) : (
        <>
        <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t("products.name")}</th>
              <th className="col-slug">{t("products.slug")}</th>
              <th className="col-group">{t("products.group")}</th>
              <th className="col-cycles">{t("products.cycles")}</th>
              <th>{t("products.status")}</th>
              <th className="col-webhook">{t("products.webhook")}</th>
              <th className="col-count">{t("products.licenseCount")}</th>
              <th>{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((p, i) => (
              <tr key={p.id} className="stagger-item" style={{animationDelay: `${i * 40}ms`}}>
                <td className="cell-name"><span className="cell-ellipsis">{p.name}</span><span className="cell-subtext">{t(`products.type.${p.product_type || "license"}`)}</span></td>
                <td className="cell-ellipsis cell-slug col-slug">{p.slug}</td>
                <td className="col-group">{groupName(p.group_id)}</td>
                <td className="col-cycles">
                  <span className="cycle-chips">{(p.billing_cycles || []).map((c) => <span key={c} className="badge badge-sm">{t(`cycle.${c}`)}</span>)}</span>
                  {canPricing && (p.periods || []).filter((row) => row.is_active !== false).map((row) => (
                    <span key={row.id} className="cell-subtext">{row.label || t(`cycle.${row.cycle}`)}: {formatPrice(row.price, currency, lang, t)}</span>
                  ))}
                </td>
                <td>{p.status === "active" ? t("common.active") : t("common.inactive")}</td>
                <td className="col-webhook">
                  {p.webhook_url ? (<>{t("products.webhookConfigured")} <CopyButton text={p.webhook_url} /></>) : t("products.notConfigured")}
                </td>
                <td className="col-count">{p.license_count ?? "-"}</td>
                <td>
                  <div className="row-actions">
                    <button className="view-btn icon-btn" title={t("common.view")} aria-label={t("common.view")} onClick={() => setDetailsId(p.id)}>{ICONS.view}</button>
                    <button className="edit-btn icon-btn row-action-extra" title={t("common.edit")} aria-label={t("common.edit")} onClick={() => handleEdit(p)}>{ICONS.edit}</button>
                    {p.webhook_url && <button className="icon-btn row-action-extra" title={t("products.testWebhook")} aria-label={t("products.testWebhook")} onClick={() => handleTestWebhook(p.id)}>{ICONS.test}</button>}
                    <button className="delete-btn icon-btn row-action-extra" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => setPendingDelete(p.id)}>{ICONS.delete}</button>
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

      {testResult && (
        <p className="validate-result">
          {t("products.testResult")}: {testResult.success ? `${t("common.success")} (HTTP ${testResult.status_code})` : (testResult.error || t("common.error"))}
        </p>
      )}

      <Modal open={!!detailsProduct} title={detailsProduct ? detailsProduct.name : ""} onClose={() => setDetailsId(null)}>
        {detailsProduct && (<>
          <div className="detail-row"><strong>{t("products.type")}</strong><span>{t(`products.type.${detailsProduct.product_type || "license"}`)}</span></div>
          <div className="detail-row"><strong>{t("products.slug")}</strong><span>{detailsProduct.slug || "-"}</span></div>
          <div className="detail-row"><strong>{t("products.group")}</strong><span>{groupName(detailsProduct.group_id)}</span></div>
          <div className="detail-row"><strong>{t("products.description")}</strong><span>{detailsProduct.description || "-"}</span></div>
          {notesEnabled && detailsProduct.notes && <div className="detail-row"><strong>{t("products.notes")}</strong><span>{detailsProduct.notes}</span></div>}
          <div className="detail-row"><strong>{t("products.cycles")}</strong><span className="detail-chips">{(detailsProduct.billing_cycles || []).map((c) => <span key={c} className="badge badge-sm">{t(`cycle.${c}`)}</span>)}</span></div>
          <div className="detail-row"><strong>{t("products.status")}</strong><span>{detailsProduct.status === "active" ? t("common.active") : t("common.inactive")}</span></div>
          <div className="detail-row"><strong>{t("products.webhookUrl")}</strong><span>{detailsProduct.webhook_url || t("products.notConfigured")}</span></div>
          <div className="detail-row"><strong>{t("products.webhookEvents")}</strong><span>{(detailsProduct.webhook_events || []).join(", ") || "-"}</span></div>
          <div className="detail-row"><strong>{t("products.licenseCount")}</strong><span>{detailsProduct.license_count ?? "-"}</span></div>
          <div className="detail-row"><strong>{t("products.keyFormat")}</strong><span>{detailsProduct.key_prefix
            ? (detailsProduct.license_key_length
              ? `${detailsProduct.key_prefix}-${"x".repeat(detailsProduct.license_key_length)}`
              : `${detailsProduct.key_prefix}-XXXX × ${detailsProduct.key_segments}`)
            : t("products.notConfigured")}</span></div>
          <div className="detail-row"><strong>{t("products.lockIp")}</strong><span>{detailsProduct.lock_ip === false ? t("common.no") : t("common.yes")}</span></div>
          <div className="detail-row"><strong>{t("products.lockDomain")}</strong><span>{detailsProduct.lock_domain === false ? t("common.no") : t("common.yes")}</span></div>
          <div className="detail-row"><strong>{t("products.lockInstallPath")}</strong><span>{detailsProduct.lock_install_path === false ? t("common.no") : t("common.yes")}</span></div>
          <div className="detail-row"><strong>{t("products.userCanViewInstallPath")}</strong><span>{detailsProduct.user_can_view_install_path ? t("common.yes") : t("common.no")}</span></div>
          {canPricing && (<>
            <h4>{t("products.periods")}</h4>
            {(detailsProduct.periods || []).length === 0
              ? <p className="dashboard-empty">{t("products.noPeriods")}</p>
              : (detailsProduct.periods || []).map((row) => (
                <div className="detail-row" key={row.id}>
                  <strong>{row.label || t(`cycle.${row.cycle}`)}{row.cycle === "custom" && row.duration_days ? ` (${row.duration_days} ${t("products.durationDays")})` : ""}</strong>
                  <span>{formatPrice(row.price, currency, lang, t)}{row.is_active === false ? ` — ${t("common.inactive")}` : ""}</span>
                </div>
              ))}
          </>)}
          {canFiles && (<>
            <h4>{t("products.files")}</h4>
            {productFiles.length === 0
              ? <p className="dashboard-empty">{t("products.noFiles")}</p>
              : productFiles.map((file) => (
                <div className="detail-row file-row" key={file.id}>
                  <strong>{file.version_label}</strong>
                  <span className="file-meta">{file.original_filename} · {formatFileSize(file.size_bytes, lang)}</span>
                  <span className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => handleDownloadFile(file)}>{t("products.download")}</button>
                    <button type="button" className="delete-btn icon-btn" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => handleDeleteFile(file)}>{ICONS.delete}</button>
                  </span>
                </div>
              ))}
            <div className="form-row file-upload-row">
              <input type="text" placeholder={t("products.versionLabel")} value={fileVersion} onChange={(e) => setFileVersion(e.target.value)} aria-label={t("products.versionLabel")} />
              <input type="file" onChange={(e) => setSelectedFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} aria-label={t("products.uploadFile")} />
              <button type="button" onClick={handleUploadFile} disabled={fileBusy || !selectedFile || !fileVersion.trim()}>{t("products.uploadFile")}</button>
            </div>
          </>)}
          {/* Row actions live here on phones (the table row shows only the
              eye button below 640px — split, don't squeeze): edit, test,
              delete is one tap away in this popup. */}
          <div className="row-actions modal-actions">
            <button onClick={() => { setDetailsId(null); handleEdit(detailsProduct); }}>{t("common.edit")}</button>
            {detailsProduct.webhook_url && <button onClick={() => handleTestWebhook(detailsProduct.id)}>{t("products.testWebhook")}</button>}
            <button className="btn-danger" onClick={() => { setDetailsId(null); setPendingDelete(detailsProduct.id); }}>{t("common.delete")}</button>
          </div>
          {testResult && testResult.id === detailsProduct.id && (
            <p className="validate-result">
              {t("products.testResult")}: {testResult.success ? `${t("common.success")} (HTTP ${testResult.status_code})` : (testResult.error || t("common.error"))}
            </p>
          )}
          <h4>{t("products.deliveries")}</h4>
          {deliveries.length === 0 ? (
            <p className="dashboard-empty">{t("products.noDeliveries")}</p>
          ) : (
            <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("products.event")}</th>
                  <th>{t("products.url")}</th>
                  <th>{t("products.response")}</th>
                  <th>{t("products.deliveredAt")}</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id}>
                    <td>{d.event}</td>
                    <td>{d.url}</td>
                    <td>{d.success ? `HTTP ${d.status_code}` : `HTTP ${d.status_code ?? "-"}`}</td>
                    <td className="nowrap">{formatDateTimeInSystem(d.created_at, calendarSystem, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
          </>)}
        </Modal>
      <ConfirmModal
        open={pendingDelete !== null}
        message={t("common.confirmDelete")}
        onConfirm={() => { const id = pendingDelete; setPendingDelete(null); handleDelete(id); }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

export default Products;
