"use client";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {get, post, put, del, getBlob, postForm} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {formatDateTimeInSystem, formatNumber} from "../utils/format";
import {useLanguage} from "../i18n";
import {useCalendarSystem} from "../calendarSystem";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import CopyButton from "../components/CopyButton";
import EmptyState from "../components/EmptyState";
import Pagination from "../components/Pagination";
import PageAuditLogs from "../components/PageAuditLogs";
import {TableSkeleton} from "../components/Skeleton";
import {
    ArrowDown, ArrowUp, ExternalLink, File, FilePlus2, FileText, Folder,
    FolderPlus, Link2, RefreshCw, ShieldCheck, Upload,
} from "lucide-react";
import "./files/files.css";
import "../styles/PageAuditLogs.css";

/**
 * File Manager page (Reza, 2026-12-23, Add-ons menu): browse and
 * manage files in the website root, the project folder and other
 * projects on the server — incl. dropping a domain-verification
 * file (e.g. 27112110.txt) into the website root so it opens at
 * the site address. Tabs: Files | Activity Log (PageAuditLogs
 * scope="files"). Permission model (server-enforced too):
 * files:read opens the page; files:create gates create/upload (and
 * the verification helper); files:update gates edit/rename;
 * files:delete gates delete; files:download gates download. A
 * button the user may not use is hidden entirely — never a
 * disabled teaser.
 *
 * API contract (backend, parallel round): base /files —
 *   GET    /files/roots    {roots: [{id, kind, label, path, writable,
 *                            public_base}], limits: {max_upload_bytes,
 *                            max_files_per_upload, max_edit_bytes}}
 *   GET    /files/list?root=&path=&q=&sort=&order=&page=&per_page=
 *                          {root, path, breadcrumb, entries, total, ...}
 *   GET    /files/info?root=&path=     entry + {owner, group}
 *   GET    /files/content?root=&path=  {name, path, content, size, ...}
 *   PUT    /files/content  {root, path, content} -> entry
 *   POST   /files/file     {root, path, name} -> entry
 *   POST   /files/folder   {root, path, name} -> entry
 *   POST   /files/upload   multipart root/path/overwrite/files[]
 *                          -> {uploaded, errors: [{name, code, message}]}
 *   POST   /files/rename   {root, path, new_name} -> entry
 *   DELETE /files/entry?root=&path=&recursive= -> {deleted, path}
 *   GET    /files/download?root=&path=  binary
 * Errors carry err.detail = {code, message, path?}; the code maps
 * to a translated message and the real diagnostic (message/path)
 * is appended, so the Persian UI shows real detail, never a raw key.
 */

const PER_PAGE = 50;
const DEFAULT_VERIFY_NAME = "27112110.txt";

const ERROR_KEYS = {
    root_not_found: "files.errRootNotFound",
    path_not_found: "files.errPathNotFound",
    path_outside_root: "files.errPathOutsideRoot",
    invalid_name: "files.errInvalidName",
    already_exists: "files.errAlreadyExists",
    not_a_file: "files.errNotAFile",
    not_a_folder: "files.errNotAFolder",
    folder_not_empty: "files.errFolderNotEmpty",
    file_too_large: "files.errFileTooLarge",
    not_text: "files.errNotText",
    sensitive_name: "files.errSensitiveName",
    permission_denied: "files.errPermissionDenied",
    io_error: "files.errIo",
};

function errorCode(err) {
    const d = err && err.detail;
    return d && typeof d === "object" ? d.code : null;
}

/** Translated message for a backend error code + the real
 *  diagnostic (server message / path) appended when present. */
function filesErrorText(err, t) {
    const d = err && err.detail;
    const code = errorCode(err);
    const head = code && ERROR_KEYS[code] ? t(ERROR_KEYS[code]) : null;
    const diagnostic = d && typeof d === "object"
        ? [d.message, d.path].filter(Boolean).join(" — ")
        : "";
    if (head) return diagnostic && diagnostic !== head ? `${head}\n${diagnostic}` : head;
    return (err && err.message) || t("common.error");
}

function rootLabel(root, t) {
    if (!root) return "";
    if (root.kind === "site") return t("files.rootSite");
    if (root.kind === "app") return t("files.rootApp");
    return root.label || root.id || "";
}

function absolutePublicUrl(publicUrl) {
    if (!publicUrl) return null;
    if (/^https?:\/\//i.test(publicUrl)) return publicUrl;
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return origin + (publicUrl.startsWith("/") ? publicUrl : `/${publicUrl}`);
}

function humanSize(bytes, t, lang) {
    if (bytes == null || !Number.isFinite(Number(bytes))) return "—";
    const units = ["files.unitByte", "files.unitKb", "files.unitMb", "files.unitGb", "files.unitTb"];
    let value = Number(bytes);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
    return `${formatNumber(rounded, lang)} ${t(units[unit])}`;
}

function typeLabel(entry, t) {
    if (entry.type === "folder") return t("files.typeFolder");
    if (entry.type === "symlink") return t("files.typeSymlink");
    if (entry.type === "file") return t("files.typeFile");
    return t("files.typeOther");
}

function EntryIcon({entry}) {
    if (entry.type === "folder") return <Folder size={18} className="files-entry-icon folder" aria-hidden="true" />;
    if (entry.type === "symlink" || entry.is_symlink) return <Link2 size={18} className="files-entry-icon symlink" aria-hidden="true" />;
    if (entry.editable) return <FileText size={18} className="files-entry-icon" aria-hidden="true" />;
    return <File size={18} className="files-entry-icon" aria-hidden="true" />;
}

/** On/off switch (cron/WAF/FTP pattern), own class so files.css is standalone. */
function Switch({checked, onChange, disabled, label}) {
    return (
        <button type="button" role="switch" aria-checked={!!checked} aria-label={label}
            className={`files-switch${checked ? " on" : ""}`} disabled={disabled}
            onClick={() => onChange(!checked)}>
            <span className="files-switch-knob" />
        </button>
    );
}

function Files() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();

    const canCreate = hasPermission("files:create");
    const canUpdate = hasPermission("files:update");
    const canDelete = hasPermission("files:delete");
    const canDownload = hasPermission("files:download");

    const [tab, setTab] = useState("files");
    const [roots, setRoots] = useState([]);
    const [limits, setLimits] = useState(null);
    const [rootsLoading, setRootsLoading] = useState(true);
    const [forbidden, setForbidden] = useState(false);
    const [rootId, setRootId] = useState(null);
    const [path, setPath] = useState("");
    const [breadcrumb, setBreadcrumb] = useState([]);
    const [entries, setEntries] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [appliedSearch, setAppliedSearch] = useState("");
    const [sort, setSort] = useState("name");
    const [order, setOrder] = useState("asc");
    const [busy, setBusy] = useState(false);
    const seqRef = useRef(0);

    // Verification-file helper (website root).
    const [verifyName, setVerifyName] = useState("");
    const [verifyResult, setVerifyResult] = useState(null); // {url, exists}
    const [verifyBusy, setVerifyBusy] = useState(false);

    // Popups.
    const [createKind, setCreateKind] = useState(null); // "file" | "folder"
    const [createName, setCreateName] = useState("");
    const [uploadOpen, setUploadOpen] = useState(false);
    const [uploadFiles, setUploadFiles] = useState([]);
    const [uploadOverwrite, setUploadOverwrite] = useState(false);
    const [uploadErrors, setUploadErrors] = useState([]);
    const [editTarget, setEditTarget] = useState(null); // {entry, content, loading}
    const [renameTarget, setRenameTarget] = useState(null);
    const [renameName, setRenameName] = useState("");
    const [infoTarget, setInfoTarget] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deleteRecursiveChecked, setDeleteRecursiveChecked] = useState(false);

    const currentRoot = roots.find((r) => r.id === rootId) || null;
    const siteRoot = roots.find((r) => r.kind === "site") || null;

    const loadList = useCallback(async (overrides = {}) => {
        const root = overrides.rootId !== undefined ? overrides.rootId : rootId;
        if (!root) return;
        const seq = ++seqRef.current;
        setLoading(true);
        const params = new URLSearchParams({
            root,
            path: overrides.path !== undefined ? overrides.path : path,
            sort: overrides.sort !== undefined ? overrides.sort : sort,
            order: overrides.order !== undefined ? overrides.order : order,
            page: String(overrides.page !== undefined ? overrides.page : page),
            per_page: String(PER_PAGE),
        });
        const q = overrides.q !== undefined ? overrides.q : appliedSearch;
        if (q) params.set("q", q);
        try {
            const res = await get(`/files/list?${params.toString()}`);
            if (seq !== seqRef.current) return;
            setEntries((res && res.entries) || []);
            setTotal(res && res.total != null ? res.total : ((res && res.entries) || []).length);
            setBreadcrumb((res && res.breadcrumb) || []);
            if (res && typeof res.path === "string") setPath(res.path);
            setForbidden(false);
        } catch (err) {
            if (seq !== seqRef.current) return;
            if (err && err.status === 403) setForbidden(true);
            else toast.error(filesErrorText(err, t));
            setEntries([]);
            setTotal(0);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [rootId, path, sort, order, page, appliedSearch, t, toast]);

    // Roots first; the website root is the default location (the
    // verification-file case), else the first root the server offers.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await get("/files/roots");
                if (cancelled) return;
                const list = (res && res.roots) || [];
                setRoots(list);
                setLimits((res && res.limits) || null);
                const preferred = list.find((r) => r.kind === "site") || list[0];
                if (preferred) setRootId(preferred.id);
                else setLoading(false);
            } catch (err) {
                if (cancelled) return;
                if (err && err.status === 403) setForbidden(true);
                else toast.error(filesErrorText(err, t));
                setLoading(false);
            } finally {
                if (!cancelled) setRootsLoading(false);
            }
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (rootId) loadList();
        // loadList identity changes with every filter; the explicit
        // deps below are the triggers, not the callback itself.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rootId, path, page, sort, order, appliedSearch]);

    // Debounced search: typing filters the current folder.
    useEffect(() => {
        const timer = setTimeout(() => {
            setAppliedSearch(search.trim());
            setPage(1);
        }, 400);
        return () => clearTimeout(timer);
    }, [search]);

    const selectRoot = (id) => {
        setRootId(id);
        setPath("");
        setPage(1);
        setSearch("");
        setAppliedSearch("");
    };

    const openFolder = (entry) => {
        setPath(entry.path || "");
        setPage(1);
        setSearch("");
        setAppliedSearch("");
    };

    const goToCrumb = (crumbPath) => {
        setPath(crumbPath || "");
        setPage(1);
        setSearch("");
        setAppliedSearch("");
    };

    // ---- Verification file -------------------------------------------
    const createVerifyFile = async (e) => {
        e.preventDefault();
        const name = verifyName.trim() || DEFAULT_VERIFY_NAME;
        if (!siteRoot) {
            toast.error(t("files.errRootNotFound"));
            return;
        }
        setVerifyBusy(true);
        try {
            const entry = await post("/files/file", {root: siteRoot.id, path: "", name});
            const url = absolutePublicUrl((entry && entry.public_url) || `/${name.split("/").map(encodeURIComponent).join("/")}`);
            setVerifyResult({url, exists: false});
            toast.success(t("files.verifyCreated"));
            // Show the file where it landed: website root, top level.
            setRootId(siteRoot.id);
            setPath("");
            setPage(1);
            setSearch("");
            setAppliedSearch("");
            loadList({rootId: siteRoot.id, path: "", page: 1, q: ""});
        } catch (err) {
            if (errorCode(err) === "already_exists") {
                // Already there: show its public address anyway.
                const url = absolutePublicUrl(`/${name.split("/").map(encodeURIComponent).join("/")}`);
                setVerifyResult({url, exists: true});
                setRootId(siteRoot.id);
                setPath("");
                setPage(1);
                loadList({rootId: siteRoot.id, path: "", page: 1, q: ""});
            } else {
                toast.error(filesErrorText(err, t));
            }
        } finally {
            setVerifyBusy(false);
        }
    };

    // ---- Create / upload / edit / rename / delete / download ---------
    const submitCreate = async (e) => {
        e.preventDefault();
        const name = createName.trim();
        if (!name) {
            toast.error(t("files.errNameRequired"));
            return;
        }
        setBusy(true);
        try {
            await post(createKind === "folder" ? "/files/folder" : "/files/file",
                {root: rootId, path, name});
            toast.success(t(createKind === "folder" ? "files.createdFolder" : "files.createdFile"));
            setCreateKind(null);
            setCreateName("");
            setPage(1);
            loadList({page: 1});
        } catch (err) {
            toast.error(filesErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const submitUpload = async (e) => {
        e.preventDefault();
        if (uploadFiles.length === 0) {
            toast.error(t("files.uploadNoFiles"));
            return;
        }
        const formData = new FormData();
        formData.append("root", rootId);
        formData.append("path", path);
        formData.append("overwrite", uploadOverwrite ? "true" : "false");
        uploadFiles.forEach((file) => formData.append("files", file));
        setBusy(true);
        setUploadErrors([]);
        try {
            const res = await postForm("/files/upload", formData);
            const errors = (res && res.errors) || [];
            loadList();
            if (errors.length > 0) {
                // Per-file errors stay visible in the popup.
                setUploadErrors(errors);
                toast.error(t("files.uploadPartial"));
            } else {
                toast.success(t("files.uploadDone"));
                setUploadOpen(false);
                setUploadFiles([]);
                setUploadOverwrite(false);
            }
        } catch (err) {
            toast.error(filesErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const openEdit = async (entry) => {
        setEditTarget({entry, content: "", loading: true});
        try {
            const params = new URLSearchParams({root: rootId, path: entry.path});
            const res = await get(`/files/content?${params.toString()}`);
            setEditTarget((cur) => (cur && cur.entry.path === entry.path
                ? {entry, content: (res && res.content) || "", loading: false}
                : cur));
        } catch (err) {
            setEditTarget(null);
            toast.error(filesErrorText(err, t));
        }
    };

    const submitEdit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await put("/files/content", {
                root: rootId,
                path: editTarget.entry.path,
                content: editTarget.content,
            });
            toast.success(t("files.editSaved"));
            setEditTarget(null);
            loadList();
        } catch (err) {
            toast.error(filesErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const submitRename = async (e) => {
        e.preventDefault();
        const newName = renameName.trim();
        if (!newName) {
            toast.error(t("files.errNameRequired"));
            return;
        }
        setBusy(true);
        try {
            await post("/files/rename", {root: rootId, path: renameTarget.path, new_name: newName});
            toast.success(t("files.renamed"));
            setRenameTarget(null);
            loadList();
        } catch (err) {
            toast.error(filesErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const openInfo = async (entry) => {
        setInfoTarget(entry);
        try {
            const params = new URLSearchParams({root: rootId, path: entry.path});
            const res = await get(`/files/info?${params.toString()}`);
            if (res) setInfoTarget((cur) => (cur && cur.path === entry.path ? {...cur, ...res} : cur));
        } catch (err) {
            toast.error(filesErrorText(err, t));
        }
    };

    const deleteEntry = async (entry) => {
        setBusy(true);
        try {
            const params = new URLSearchParams({
                root: rootId,
                path: entry.path,
                recursive: entry.type === "folder" ? "true" : "false",
            });
            await del(`/files/entry?${params.toString()}`);
            toast.success(t("files.deleted"));
            if (entries.length === 1 && page > 1) setPage(page - 1);
            else loadList();
        } catch (err) {
            toast.error(filesErrorText(err, t));
        } finally {
            setBusy(false);
        }
    };

    const downloadEntry = async (entry) => {
        try {
            const params = new URLSearchParams({root: rootId, path: entry.path});
            const blob = await getBlob(`/files/download?${params.toString()}`);
            if (!blob) {
                toast.error(t("files.errIo"));
                return;
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = entry.name || "download";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (err) {
            toast.error(filesErrorText(err, t));
        }
    };

    if (forbidden) {
        return (
            <div className="files-container page-enter">
                <h1 className="gradient-text">{t("files.title")}</h1>
                <EmptyState title={t("errors.forbidden")} />
            </div>
        );
    }

    const tabs = [
        ["files", "files.tabFiles"],
        ["audit", "files.tabAudit"],
    ];

    const uploadHint = limits
        ? t("files.uploadHint")
            .replace("{maxFiles}", formatNumber(limits.max_files_per_upload, lang))
            .replace("{maxSize}", humanSize(limits.max_upload_bytes, t, lang))
        : null;

    return (
        <div className="files-container page-enter">
            <div className="files-head">
                <h1 className="gradient-text">{t("files.title")}</h1>
                <p className="files-subtitle">{t("files.subtitle")}</p>
            </div>

            <nav className="glass-card files-tabs" role="tablist" aria-label={t("files.title")}>
                {tabs.map(([value, key]) => (
                    <button key={value} type="button" role="tab" aria-selected={tab === value}
                        className={tab === value ? "active" : ""}
                        onClick={() => setTab(value)}>
                        {t(key)}
                    </button>
                ))}
            </nav>

            {tab === "audit" && <PageAuditLogs scope="files" />}

            {tab === "files" && (
                <>
                    {/* Verification-file helper: prominent, always visible
                        for users who may create files; the button always
                        targets the website root. */}
                    {canCreate && (
                        <section className="glass-card files-card files-verify" aria-label={t("files.verifyTitle")}>
                            <div className="files-card-head">
                                <ShieldCheck size={20} className="files-verify-icon" aria-hidden="true" />
                                <h2>{t("files.verifyTitle")}</h2>
                            </div>
                            <p className="files-hint">{t("files.verifyHint")}</p>
                            <form className="files-verify-form" onSubmit={createVerifyFile}>
                                <label className="files-verify-field">
                                    {t("files.verifyName")}
                                    <input type="text" dir="ltr" autoComplete="off"
                                        placeholder={DEFAULT_VERIFY_NAME}
                                        value={verifyName}
                                        onChange={(e) => setVerifyName(e.target.value)} />
                                </label>
                                <button type="submit" disabled={verifyBusy || rootsLoading}>
                                    <ShieldCheck size={16} aria-hidden="true" />
                                    {t("files.verifyCreate")}
                                </button>
                            </form>
                            {verifyResult && (
                                <div className="files-verify-result" role="status">
                                    {verifyResult.exists && (
                                        <p className="files-hint">{t("files.verifyExists")}</p>
                                    )}
                                    <div className="files-public-row">
                                        <span className="files-stat-label">{t("files.verifyPublicUrl")}</span>
                                        <span className="files-public-value" dir="ltr">{verifyResult.url}</span>
                                        <CopyButton text={verifyResult.url} label={t("common.copy")} />
                                        <a className="files-open-link" href={verifyResult.url}
                                            target="_blank" rel="noreferrer">
                                            <ExternalLink size={14} aria-hidden="true" />
                                            {t("files.verifyOpen")}
                                        </a>
                                    </div>
                                </div>
                            )}
                        </section>
                    )}

                    <section className="glass-card files-card" aria-label={t("files.tabFiles")}>
                        {/* Root selector: one chip per location, label +
                            server path + writable state. */}
                        <div className="files-roots" role="group" aria-label={t("files.rootSelect")}>
                            {rootsLoading ? (
                                <p className="files-hint">{t("common.loading")}</p>
                            ) : roots.length === 0 ? (
                                <p className="files-hint" role="alert">{t("files.noRoots")}</p>
                            ) : roots.map((root) => (
                                <button key={root.id} type="button"
                                    className={`files-root-chip${root.id === rootId ? " active" : ""}`}
                                    aria-pressed={root.id === rootId}
                                    onClick={() => selectRoot(root.id)}>
                                    <span className="files-root-label">
                                        {rootLabel(root, t)}
                                        <span className={`badge ${root.writable ? "badge-success" : "badge-warning"}`}>
                                            {root.writable ? t("files.writable") : t("files.readOnly")}
                                        </span>
                                    </span>
                                    <span className="files-root-path" dir="ltr">{root.path}</span>
                                </button>
                            ))}
                        </div>

                        {/* Breadcrumb: root + path segments, clickable. */}
                        <nav className="files-breadcrumb" aria-label={t("files.infoPath")}>
                            <button type="button" className="files-crumb"
                                onClick={() => goToCrumb("")}>
                                {currentRoot ? rootLabel(currentRoot, t) : t("files.rootSelect")}
                            </button>
                            {breadcrumb.map((crumb) => (
                                <React.Fragment key={crumb.path}>
                                    <span className="files-crumb-sep" aria-hidden="true">/</span>
                                    <button type="button" className="files-crumb" dir="auto"
                                        onClick={() => goToCrumb(crumb.path)}>
                                        {crumb.name}
                                    </button>
                                </React.Fragment>
                            ))}
                        </nav>

                        <div className="files-toolbar">
                            <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="text" className="files-search"
                                placeholder={t("files.searchPlaceholder")}
                                aria-label={t("common.search")}
                                value={search}
                                onChange={(e) => setSearch(e.target.value)} />
                            <label className="files-sort">
                                {t("files.sortLabel")}
                                <select value={sort}
                                    onChange={(e) => { setSort(e.target.value); setPage(1); }}>
                                    <option value="name">{t("files.sortName")}</option>
                                    <option value="size">{t("files.sortSize")}</option>
                                    <option value="modified">{t("files.sortModified")}</option>
                                </select>
                            </label>
                            <button type="button" className="btn-ghost files-order-btn"
                                aria-label={order === "asc" ? t("files.orderAsc") : t("files.orderDesc")}
                                title={order === "asc" ? t("files.orderAsc") : t("files.orderDesc")}
                                onClick={() => { setOrder(order === "asc" ? "desc" : "asc"); setPage(1); }}>
                                {order === "asc" ? <ArrowUp size={16} aria-hidden="true" /> : <ArrowDown size={16} aria-hidden="true" />}
                                {order === "asc" ? t("files.orderAsc") : t("files.orderDesc")}
                            </button>
                            <button type="button" className="btn-ghost files-icon-btn"
                                aria-label={t("files.refresh")} title={t("files.refresh")}
                                onClick={() => loadList()}>
                                <RefreshCw size={16} aria-hidden="true" />
                            </button>
                            {canCreate && (
                                <span className="files-toolbar-actions">
                                    <button type="button" className="btn-ghost"
                                        onClick={() => { setCreateKind("file"); setCreateName(""); }}>
                                        <FilePlus2 size={16} aria-hidden="true" />{t("files.newFile")}
                                    </button>
                                    <button type="button" className="btn-ghost"
                                        onClick={() => { setCreateKind("folder"); setCreateName(""); }}>
                                        <FolderPlus size={16} aria-hidden="true" />{t("files.newFolder")}
                                    </button>
                                    <button type="button"
                                        onClick={() => { setUploadErrors([]); setUploadOpen(true); }}>
                                        <Upload size={16} aria-hidden="true" />{t("files.upload")}
                                    </button>
                                </span>
                            )}
                        </div>

                        {loading || rootsLoading ? (
                            <TableSkeleton rows={6} />
                        ) : entries.length === 0 ? (
                            <EmptyState title={t("files.emptyTitle")}
                                text={appliedSearch ? t("files.emptySearchHint") : t("files.emptyHint")}
                                actionLabel={!appliedSearch && canCreate ? t("files.newFile") : undefined}
                                onAction={!appliedSearch && canCreate
                                    ? () => { setCreateKind("file"); setCreateName(""); }
                                    : undefined} />
                        ) : (
                            <>
                                <div className="files-table-wrap">
                                    <table className="files-table">
                                        <thead>
                                            <tr>
                                                <th>{t("files.colName")}</th>
                                                <th>{t("files.colSize")}</th>
                                                <th>{t("files.colModified")}</th>
                                                <th>{t("files.colPermissions")}</th>
                                                <th>{t("common.actions")}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {entries.map((entry) => {
                                                const publicUrl = absolutePublicUrl(entry.public_url);
                                                return (
                                                    <tr key={entry.path}>
                                                        <td>
                                                            <span className="files-name-cell">
                                                                <EntryIcon entry={entry} />
                                                                {entry.type === "folder" ? (
                                                                    <button type="button" className="files-name-btn"
                                                                        dir="auto" title={entry.name}
                                                                        onClick={() => openFolder(entry)}>
                                                                        {entry.name}
                                                                    </button>
                                                                ) : (
                                                                    <span className="files-name" dir="auto" title={entry.name}>
                                                                        {entry.name}
                                                                    </span>
                                                                )}
                                                                {(entry.type === "symlink" || entry.is_symlink) && (
                                                                    <span className="badge">{t("files.typeSymlink")}</span>
                                                                )}
                                                            </span>
                                                        </td>
                                                        <td className="files-nowrap">
                                                            {entry.type === "folder" ? "—" : humanSize(entry.size, t, lang)}
                                                        </td>
                                                        <td className="files-nowrap">
                                                            {entry.modified_at
                                                                ? formatDateTimeInSystem(entry.modified_at, calendarSystem, lang)
                                                                : "—"}
                                                        </td>
                                                        <td>
                                                            <span className="files-mono" dir="ltr">
                                                                {entry.permissions_text || entry.permissions || "—"}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className="files-row-actions">
                                                                {entry.type === "folder" && (
                                                                    <button type="button" className="files-link-btn"
                                                                        onClick={() => openFolder(entry)}>
                                                                        {t("files.openFolder")}
                                                                    </button>
                                                                )}
                                                                {entry.type === "file" && entry.editable && canUpdate && (
                                                                    <button type="button" className="files-link-btn"
                                                                        onClick={() => openEdit(entry)}>
                                                                        {t("files.edit")}
                                                                    </button>
                                                                )}
                                                                {entry.type === "file" && canDownload && (
                                                                    <button type="button" className="files-link-btn"
                                                                        onClick={() => downloadEntry(entry)}>
                                                                        {t("files.download")}
                                                                    </button>
                                                                )}
                                                                {canUpdate && (
                                                                    <button type="button" className="files-link-btn"
                                                                        onClick={() => { setRenameTarget(entry); setRenameName(entry.name || ""); }}>
                                                                        {t("files.rename")}
                                                                    </button>
                                                                )}
                                                                <button type="button" className="files-link-btn"
                                                                    onClick={() => openInfo(entry)}>
                                                                    {t("files.info")}
                                                                </button>
                                                                {publicUrl && (
                                                                    <>
                                                                        <CopyButton text={publicUrl} label={t("files.publicUrl")} />
                                                                        <a className="files-link-btn files-open-link"
                                                                            href={publicUrl} target="_blank" rel="noreferrer"
                                                                            aria-label={t("files.openPublicUrl")}
                                                                            title={t("files.openPublicUrl")}>
                                                                            <ExternalLink size={14} aria-hidden="true" />
                                                                        </a>
                                                                    </>
                                                                )}
                                                                {canDelete && (
                                                                    <button type="button" className="files-link-btn danger"
                                                                        onClick={() => { setDeleteTarget(entry); setDeleteRecursiveChecked(false); }}>
                                                                        {t("common.delete")}
                                                                    </button>
                                                                )}
                                                            </span>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                <Pagination page={page} total={total} pageSize={PER_PAGE}
                                    onPageChange={setPage} />
                            </>
                        )}
                    </section>
                </>
            )}

            {/* Create file / folder popup */}
            <Modal open={createKind !== null}
                title={createKind === "folder" ? t("files.createFolderTitle") : t("files.createFileTitle")}
                onClose={() => setCreateKind(null)}>
                {createKind && (
                    <form className="files-form" onSubmit={submitCreate}>
                        <label>
                            {t("files.nameLabel")}
                            <input type="text" dir="ltr" autoComplete="off" autoFocus
                                value={createName}
                                onChange={(e) => setCreateName(e.target.value)} />
                            <span className="files-hint">{t("files.nameHint")}</span>
                        </label>
                        <div className="form-row">
                            <button type="submit" disabled={busy}>{t("common.create")}</button>
                            <button type="button" className="btn-ghost" onClick={() => setCreateKind(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Upload popup */}
            <Modal open={uploadOpen} title={t("files.uploadTitle")} onClose={() => setUploadOpen(false)}>
                <form className="files-form" onSubmit={submitUpload}>
                    {uploadHint && <p className="files-hint">{uploadHint}</p>}
                    <label className="files-file-label">
                        <span className="btn-ghost files-file-btn">
                            <Upload size={16} aria-hidden="true" />{t("files.uploadChoose")}
                        </span>
                        <input type="file" multiple hidden
                            onChange={(e) => setUploadFiles([...(e.target.files || [])])} />
                    </label>
                    {uploadFiles.length > 0 && (
                        <>
                            <p className="files-hint">
                                {t("files.uploadSelected").replace("{count}", formatNumber(uploadFiles.length, lang))}
                            </p>
                            <ul className="files-upload-list">
                                {uploadFiles.map((file, i) => (
                                    <li key={`${file.name}-${i}`}>
                                        <span dir="auto">{file.name}</span>
                                        <span className="files-nowrap">{humanSize(file.size, t, lang)}</span>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                    <div className="files-toggle-row">
                        <Switch checked={uploadOverwrite} label={t("files.uploadOverwrite")}
                            onChange={setUploadOverwrite} />
                        <span>{t("files.uploadOverwrite")}</span>
                    </div>
                    {uploadErrors.length > 0 && (
                        <ul className="files-upload-errors" role="alert">
                            {uploadErrors.map((err, i) => (
                                <li key={`${err.name}-${i}`}>
                                    <span dir="auto">{err.name}</span>
                                    {" — "}
                                    {err.code && ERROR_KEYS[err.code] ? t(ERROR_KEYS[err.code]) : t("common.error")}
                                    {err.message ? <span className="files-upload-diagnostic" dir="auto">{err.message}</span> : null}
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="form-row">
                        <button type="submit" disabled={busy}>{t("files.uploadSubmit")}</button>
                        <button type="button" className="btn-ghost" onClick={() => setUploadOpen(false)}>
                            {t("common.cancel")}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Edit text popup */}
            <Modal open={editTarget !== null} wide
                title={editTarget ? `${t("files.editTitle")} — ${editTarget.entry.name}` : t("files.editTitle")}
                onClose={() => setEditTarget(null)}>
                {editTarget && (
                    <form className="files-form" onSubmit={submitEdit}>
                        <p className="files-hint">{t("files.editHint")}</p>
                        <textarea className="files-editor" dir="ltr" rows={18} spellCheck={false}
                            disabled={editTarget.loading}
                            placeholder={editTarget.loading ? t("common.loading") : undefined}
                            value={editTarget.content}
                            onChange={(e) => setEditTarget((cur) => ({...cur, content: e.target.value}))} />
                        <div className="form-row">
                            <button type="submit" disabled={busy || editTarget.loading}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost" onClick={() => setEditTarget(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Rename popup */}
            <Modal open={renameTarget !== null} title={t("files.renameTitle")}
                onClose={() => setRenameTarget(null)}>
                {renameTarget && (
                    <form className="files-form" onSubmit={submitRename}>
                        <label>
                            {t("files.renameLabel")}
                            <input type="text" dir="ltr" autoComplete="off" autoFocus
                                value={renameName}
                                onChange={(e) => setRenameName(e.target.value)} />
                            <span className="files-hint">{t("files.nameHint")}</span>
                        </label>
                        <div className="form-row">
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost" onClick={() => setRenameTarget(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Info popup */}
            <Modal open={infoTarget !== null} title={t("files.infoTitle")}
                onClose={() => setInfoTarget(null)}>
                {infoTarget && (
                    <div className="files-info">
                        {[
                            [t("files.colName"), infoTarget.name, "auto"],
                            [t("files.infoPath"), infoTarget.path || "/", "ltr"],
                            [t("files.infoType"), typeLabel(infoTarget, t), null],
                            [t("files.infoSize"), infoTarget.type === "folder" ? "—" : humanSize(infoTarget.size, t, lang), null],
                            [t("files.infoModified"), infoTarget.modified_at
                                ? formatDateTimeInSystem(infoTarget.modified_at, calendarSystem, lang) : "—", null],
                            [t("files.infoPermissions"), infoTarget.permissions_text || infoTarget.permissions || "—", "ltr"],
                            [t("files.infoOwner"), infoTarget.owner || "—", "ltr"],
                            [t("files.infoGroup"), infoTarget.group || "—", "ltr"],
                            [t("files.infoSymlink"), (infoTarget.type === "symlink" || infoTarget.is_symlink)
                                ? t("common.yes") : t("common.no"), null],
                        ].map(([label, value, dir]) => (
                            <div className="files-info-row" key={label}>
                                <span className="files-stat-label">{label}</span>
                                <span className="files-info-value" dir={dir || undefined}>{value}</span>
                            </div>
                        ))}
                        {absolutePublicUrl(infoTarget.public_url) && (
                            <div className="files-info-row">
                                <span className="files-stat-label">{t("files.publicUrl")}</span>
                                <span className="files-info-value" dir="ltr">
                                    {absolutePublicUrl(infoTarget.public_url)}
                                </span>
                                <CopyButton text={absolutePublicUrl(infoTarget.public_url)} label={t("common.copy")} />
                                <a className="files-open-link" href={absolutePublicUrl(infoTarget.public_url)}
                                    target="_blank" rel="noreferrer">
                                    <ExternalLink size={14} aria-hidden="true" />
                                    {t("files.openPublicUrl")}
                                </a>
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            {/* Delete: plain confirm for a file; a folder gets an
                explicit recursive warning + acknowledgement checkbox. */}
            <ConfirmModal
                open={deleteTarget !== null && deleteTarget.type !== "folder"}
                title={t("files.deleteTitle")}
                message={deleteTarget ? t("files.deleteFileConfirm").replace("{name}", deleteTarget.name) : ""}
                onConfirm={() => { const entry = deleteTarget; setDeleteTarget(null); deleteEntry(entry); }}
                onCancel={() => setDeleteTarget(null)}
            />
            <Modal open={deleteTarget !== null && deleteTarget.type === "folder"}
                title={t("files.deleteTitle")}
                onClose={() => setDeleteTarget(null)}>
                {deleteTarget && deleteTarget.type === "folder" && (
                    <div className="files-form">
                        <p className="files-delete-message">
                            {t("files.deleteFolderConfirm").replace("{name}", deleteTarget.name)}
                        </p>
                        <p className="files-delete-warning" role="alert">
                            {t("files.deleteRecursiveWarning")}
                        </p>
                        <label className="files-check-row">
                            <input type="checkbox" checked={deleteRecursiveChecked}
                                onChange={(e) => setDeleteRecursiveChecked(e.target.checked)} />
                            <span>{t("files.deleteRecursiveCheck")}</span>
                        </label>
                        <div className="form-row">
                            <button type="button" className="btn-danger"
                                disabled={busy || !deleteRecursiveChecked}
                                onClick={() => { const entry = deleteTarget; setDeleteTarget(null); deleteEntry(entry); }}>
                                {t("common.delete")}
                            </button>
                            <button type="button" className="btn-ghost" onClick={() => setDeleteTarget(null)}>
                                {t("common.cancel")}
                            </button>
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
}

export default Files;
