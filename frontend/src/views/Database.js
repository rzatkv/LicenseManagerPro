"use client";
import React, {useState, useEffect, useCallback} from "react";
import {get, post, put, del, delBody} from "../utils/api";
import {checkSessionResponse} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import PageAuditLogs from "../components/PageAuditLogs";
import EmptyState from "../components/EmptyState";
import Pagination from "../components/Pagination";
import {TableSkeleton} from "../components/Skeleton";
import {usePageSize} from "../utils/responsive";
import {DEMO_MODE, API_BASE_URL} from "../config";
import {Plus} from "lucide-react";
import "../styles/Database.css";
import "../styles/PageAuditLogs.css";

function formatBytes(n) {
    if (n == null) return "-";
    if (n < 1024) return `${n} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let v = n;
    let u = -1;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u += 1; }
    return `${v.toFixed(1)} ${units[u]}`;
}

const READ_ONLY_STATEMENT = /^\s*select\b/i;

/**
 * Database page (admin only): database list (create/drop/rename),
 * tables list, browse rows (pagination/sorting/search), view/insert/
 * edit/delete row, structure view (columns + indexes, add/drop/alter
 * columns, add/drop indexes), custom SQL runner, import/export.
 * Every form, detail view and destructive action is a popup — the
 * page itself stays a clean list of tables. MySQL users are listed,
 * created and dropped here; there is no privileges editor, because
 * the backend deliberately does not offer GRANT/REVOKE editing.
 */
function Database() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [databases, setDatabases] = useState([]);
    const [loadingDbs, setLoadingDbs] = useState(true);
    const [selectedDb, setSelectedDb] = useState(null);
    const [tables, setTables] = useState([]);
    const [loadingTables, setLoadingTables] = useState(false);
    const [selectedTable, setSelectedTable] = useState(null);
    const [browseTab, setBrowseTab] = useState("rows"); // "rows" | "structure"
    const [pageTab, setPageTab] = useState("main"); // "main" | "logs"
    const [columns, setColumns] = useState([]);
    const [rows, setRows] = useState([]);
    const [totalRows, setTotalRows] = useState(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = usePageSize("database-rows", 10);
    const [search, setSearch] = useState("");
    const [sort, setSort] = useState({col: "", dir: "asc"});
    const [loadingRows, setLoadingRows] = useState(false);
    const [structure, setStructure] = useState(null);
    const [loadingStructure, setLoadingStructure] = useState(false);

    const [dbForm, setDbForm] = useState(null); // {mode: "create"} | {mode: "rename", name}
    const [dbName, setDbName] = useState("");
    const [pendingDropDb, setPendingDropDb] = useState(null);
    const [rowForm, setRowForm] = useState(null); // {mode: "insert"} | {mode: "edit", row, pk}
    const [rowValues, setRowValues] = useState({});
    const [viewRow, setViewRow] = useState(null);
    const [pendingDeleteRow, setPendingDeleteRow] = useState(null); // {row, pk}
    const [colForm, setColForm] = useState(null); // {mode: "add"} | {mode: "edit", column}
    const [colValues, setColValues] = useState({name: "", type: "varchar(255)", nullable: true, default: "", extra: ""});
    const [pendingDropCol, setPendingDropCol] = useState(null);
    const [indexForm, setIndexForm] = useState(null); // {name, columns, unique}
    const [pendingDropIndex, setPendingDropIndex] = useState(null);
    const [sqlText, setSqlText] = useState("");
    const [sqlResult, setSqlResult] = useState(null);
    const [sqlRunning, setSqlRunning] = useState(false);
    const [pendingSql, setPendingSql] = useState(false);
    const [importForm, setImportForm] = useState(null); // {sql}
    const [pendingImport, setPendingImport] = useState(false);
    const [users, setUsers] = useState([]);
    const [loadingUsers, setLoadingUsers] = useState(false);
    const [userForm, setUserForm] = useState(null); // {user, host, password}
    const [pendingDeleteUser, setPendingDeleteUser] = useState(null); // {user, host}
    const [saving, setSaving] = useState(false);

    const loadDatabases = useCallback(async () => {
        setLoadingDbs(true);
        try {
            const data = await get("/database/databases");
            setDatabases(Array.isArray(data && data.databases) ? data.databases : []);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setDatabases([]);
        } finally {
            setLoadingDbs(false);
        }
    }, [toast, t]);

    useEffect(() => { loadDatabases(); }, [loadDatabases]);

    const loadUsers = useCallback(async () => {
        setLoadingUsers(true);
        try {
            const data = await get("/database/users");
            setUsers(Array.isArray(data && data.users) ? data.users : []);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setUsers([]);
        } finally {
            setLoadingUsers(false);
        }
    }, [toast, t]);

    useEffect(() => { loadUsers(); }, [loadUsers]);

    const loadTables = useCallback(async (dbName) => {
        setLoadingTables(true);
        try {
            const data = await get(`/database/${encodeURIComponent(dbName)}/tables`);
            setTables(Array.isArray(data && data.tables) ? data.tables : []);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setTables([]);
        } finally {
            setLoadingTables(false);
        }
    }, [toast, t]);

    const loadRows = useCallback(async (dbName, tableName, opts) => {
        setLoadingRows(true);
        try {
            const qs = new URLSearchParams({
                page: String(opts.page),
                per_page: String(opts.perPage),
                ...(opts.sortCol ? {sort: opts.sortCol, dir: opts.sortDir} : {}),
                ...(opts.search ? {search: opts.search} : {}),
            });
            const data = await get(`/database/${encodeURIComponent(dbName)}/tables/${encodeURIComponent(tableName)}/rows?${qs.toString()}`);
            setColumns(Array.isArray(data && data.columns) ? data.columns : []);
            setRows(Array.isArray(data && data.rows) ? data.rows : []);
            setTotalRows(data && data.total != null ? data.total : 0);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setColumns([]);
            setRows([]);
            setTotalRows(0);
        } finally {
            setLoadingRows(false);
        }
    }, [toast, t]);

    const loadStructure = useCallback(async (dbName, tableName) => {
        setLoadingStructure(true);
        try {
            const data = await get(`/database/${encodeURIComponent(dbName)}/tables/${encodeURIComponent(tableName)}/structure`);
            setStructure(data || null);
        } catch (err) {
            toast.error(err.message || t("common.error"));
            setStructure(null);
        } finally {
            setLoadingStructure(false);
        }
    }, [toast, t]);

    const selectDb = (name) => {
        setSelectedDb(name);
        setSelectedTable(null);
        setTables([]);
        setColumns([]);
        setRows([]);
        setStructure(null);
        setSqlResult(null);
        if (name) loadTables(name);
    };

    const selectTable = (name) => {
        setSelectedTable(name);
        setBrowseTab("rows");
        setPage(1);
        setSearch("");
        setSort({col: "", dir: "asc"});
        setStructure(null);
        if (name) {
            loadRows(selectedDb, name, {page: 1, perPage: pageSize, sortCol: "", sortDir: "asc", search: ""});
            loadStructure(selectedDb, name);
        }
    };

    // Refetch rows when page / page-size / sort change.
    useEffect(() => {
        if (selectedDb && selectedTable && browseTab === "rows") {
            loadRows(selectedDb, selectedTable, {page, perPage: pageSize, sortCol: sort.col, sortDir: sort.dir, search});
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [page, pageSize, sort]);

    const refreshRows = () => {
        if (selectedDb && selectedTable) {
            loadRows(selectedDb, selectedTable, {page, perPage: pageSize, sortCol: sort.col, sortDir: sort.dir, search});
        }
    };

    const onSearchRows = (e) => {
        e.preventDefault();
        setPage(1);
        if (selectedDb && selectedTable) {
            loadRows(selectedDb, selectedTable, {page: 1, perPage: pageSize, sortCol: sort.col, sortDir: sort.dir, search});
        }
    };

    const toggleSort = (colName) => {
        setSort((s) => (s.col === colName
            ? {col: colName, dir: s.dir === "asc" ? "desc" : "asc"}
            : {col: colName, dir: "asc"}));
        setPage(1);
    };

    const pkOf = (row) => {
        const pkCols = (structure && Array.isArray(structure.primary_key) && structure.primary_key.length)
            ? structure.primary_key
            : (structure && Array.isArray(structure.columns)
                ? structure.columns.filter((c) => c.key === "PRI").map((c) => c.name)
                : []);
        if (pkCols.length === 0) return {...row};
        const pk = {};
        pkCols.forEach((c) => { pk[c] = row[c]; });
        return pk;
    };

    const cleanValues = (values) => {
        const out = {};
        Object.keys(values).forEach((k) => {
            out[k] = values[k] === "" ? null : values[k];
        });
        return out;
    };

    const handleSaveDb = async (e) => {
        e.preventDefault();
        const name = dbName.trim();
        if (!name || !dbForm) return;
        setSaving(true);
        try {
            if (dbForm.mode === "create") {
                await post("/database/databases", {name});
                toast.success(t("database.databaseCreated"));
            } else {
                await put(`/database/databases/${encodeURIComponent(dbForm.name)}/rename`, {new_name: name});
                toast.success(t("database.databaseRenamed"));
                if (selectedDb === dbForm.name) selectDb(name);
            }
            setDbForm(null);
            loadDatabases();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDropDb = async () => {
        if (!pendingDropDb) return;
        const name = pendingDropDb;
        setPendingDropDb(null);
        try {
            await del(`/database/databases/${encodeURIComponent(name)}`);
            toast.success(t("database.databaseDeleted"));
            if (selectedDb === name) selectDb(null);
            loadDatabases();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const openInsertRow = () => {
        const initial = {};
        (structure && structure.columns ? structure.columns : []).forEach((c) => { initial[c.name] = ""; });
        setRowValues(initial);
        setRowForm({mode: "insert"});
    };

    const openEditRow = (row) => {
        const initial = {};
        (structure && structure.columns ? structure.columns : []).forEach((c) => {
            initial[c.name] = row[c.name] == null ? "" : String(row[c.name]);
        });
        setRowValues(initial);
        setRowForm({mode: "edit", row, pk: pkOf(row)});
    };

    const handleSaveRow = async (e) => {
        e.preventDefault();
        if (!rowForm) return;
        setSaving(true);
        try {
            if (rowForm.mode === "insert") {
                await post(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/rows`, {values: cleanValues(rowValues)});
                toast.success(t("database.rowInserted"));
            } else {
                await put(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/rows`, {pk: rowForm.pk, values: cleanValues(rowValues)});
                toast.success(t("database.rowUpdated"));
            }
            setRowForm(null);
            refreshRows();
            loadTables(selectedDb);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteRow = async () => {
        if (!pendingDeleteRow) return;
        const {pk} = pendingDeleteRow;
        setPendingDeleteRow(null);
        try {
            await delBody(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/rows`, {pk});
            toast.success(t("database.rowDeleted"));
            refreshRows();
            loadTables(selectedDb);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const openAddColumn = () => {
        setColValues({name: "", type: "varchar(255)", nullable: true, default: "", extra: ""});
        setColForm({mode: "add"});
    };

    const openEditColumn = (col) => {
        setColValues({
            name: col.name,
            type: col.type || "varchar(255)",
            nullable: col.nullable !== false,
            default: col.default == null ? "" : String(col.default),
            extra: col.extra || "",
        });
        setColForm({mode: "edit", column: col});
    };

    const handleSaveColumn = async (e) => {
        e.preventDefault();
        if (!colForm) return;
        const payload = {
            name: colValues.name.trim(),
            type: colValues.type.trim(),
            nullable: colValues.nullable,
            default: colValues.default === "" ? null : colValues.default,
            extra: colValues.extra.trim() || null,
        };
        setSaving(true);
        try {
            if (colForm.mode === "add") {
                await post(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/columns`, payload);
                toast.success(t("database.columnAdded"));
            } else {
                await put(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/columns/${encodeURIComponent(colForm.column.name)}`, payload);
                toast.success(t("database.columnUpdated"));
            }
            setColForm(null);
            loadStructure(selectedDb, selectedTable);
            refreshRows();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDropColumn = async () => {
        if (!pendingDropCol) return;
        const name = pendingDropCol;
        setPendingDropCol(null);
        try {
            await del(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/columns/${encodeURIComponent(name)}`);
            toast.success(t("database.columnDeleted"));
            loadStructure(selectedDb, selectedTable);
            refreshRows();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleAddIndex = async (e) => {
        e.preventDefault();
        if (!indexForm) return;
        const cols = indexForm.columns.split(",").map((c) => c.trim()).filter(Boolean);
        if (cols.length === 0) return;
        setSaving(true);
        try {
            await post(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/indexes`, {
                name: indexForm.name.trim() || undefined,
                columns: cols,
                unique: indexForm.unique,
            });
            toast.success(t("database.indexAdded"));
            setIndexForm(null);
            loadStructure(selectedDb, selectedTable);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDropIndex = async () => {
        if (!pendingDropIndex) return;
        const name = pendingDropIndex;
        setPendingDropIndex(null);
        try {
            await del(`/database/${encodeURIComponent(selectedDb)}/tables/${encodeURIComponent(selectedTable)}/indexes/${encodeURIComponent(name)}`);
            toast.success(t("database.indexDeleted"));
            loadStructure(selectedDb, selectedTable);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const runSql = async (confirm) => {
        const sql = sqlText.trim();
        if (!sql) return;
        setSqlRunning(true);
        try {
            const data = await post("/database/sql", {database: selectedDb || undefined, sql, confirm: !!confirm});
            setSqlResult(data || null);
            toast.success(t("database.sqlExecuted"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSqlRunning(false);
        }
    };

    const handleRunSql = (e) => {
        e.preventDefault();
        if (!READ_ONLY_STATEMENT.test(sqlText)) {
            setPendingSql(true);
        } else {
            runSql(false);
        }
    };

    const handleImport = async () => {
        if (!importForm) return;
        const sql = importForm.sql.trim();
        if (!sql || !selectedDb) return;
        setSaving(true);
        try {
            await post("/database/import", {database: selectedDb, sql, confirm: true});
            toast.success(t("database.sqlImported"));
            setImportForm(null);
            setPendingImport(false);
            loadTables(selectedDb);
            refreshRows();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleCreateUser = async (e) => {
        e.preventDefault();
        if (!userForm || !userForm.user.trim() || !userForm.password) return;
        setSaving(true);
        try {
            await post("/database/users", {user: userForm.user.trim(), host: userForm.host.trim() || "%", password: userForm.password});
            toast.success(t("database.userCreated"));
            setUserForm(null);
            loadUsers();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteUser = async () => {
        if (!pendingDeleteUser) return;
        const {user, host} = pendingDeleteUser;
        setPendingDeleteUser(null);
        try {
            await del(`/database/users?user=${encodeURIComponent(user)}&host=${encodeURIComponent(host)}`);
            toast.success(t("database.userDeleted"));
            loadUsers();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const downloadText = (filename, text) => {
        const blob = new Blob([text], {type: "text/plain;charset=utf-8"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    };

    const handleExport = async () => {
        if (!selectedDb) return;
        try {
            if (DEMO_MODE) {
                const data = await get(`/database/${encodeURIComponent(selectedDb)}/export`);
                downloadText((data && data.filename) || `${selectedDb}.sql`, (data && data.sql) || "");
            } else {
                const response = await fetch(`${API_BASE_URL}/database/${encodeURIComponent(selectedDb)}/export`, {
                    headers: {Authorization: `Bearer ${localStorage.getItem("token") || ""}`},
                });
                await checkSessionResponse(response);
                if (!response.ok) throw new Error(`Export failed (HTTP ${response.status})`);
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${selectedDb}.sql`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
            }
            toast.success(t("common.success"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const structColumns = structure && Array.isArray(structure.columns) ? structure.columns : [];
    const structIndexes = structure && Array.isArray(structure.indexes) ? structure.indexes : [];

    return (
        <div className="database-container page-enter">
            <h1 className="gradient-text">{t("database.title")}</h1>
            <div className="page-audit-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={pageTab === "main"} className={pageTab === "main" ? "active" : ""} onClick={() => setPageTab("main")}>{t("database.title")}</button>
                <button type="button" role="tab" aria-selected={pageTab === "logs"} className={pageTab === "logs" ? "active" : ""} onClick={() => setPageTab("logs")}>{t("audit.pageLogs")}</button>
            </div>
            {pageTab === "main" && (<>
            <div className="toolbar">
                <button type="button" onClick={() => { setDbName(""); setDbForm({mode: "create"}); }}>
                    <Plus size={16} />{t("database.createDatabase")}
                </button>
                {selectedDb && (
                    <>
                        <button type="button" className="btn-ghost" onClick={handleExport}>{t("database.export")}</button>
                        <button type="button" className="btn-ghost" onClick={() => setImportForm({sql: ""})}>{t("database.import")}</button>
                    </>
                )}
            </div>

            {loadingDbs ? (
                <TableSkeleton rows={4} />
            ) : databases.length === 0 ? (
                <EmptyState title={t("database.noDatabases")} />
            ) : (
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("database.name")}</th>
                                <th>{t("database.tables")}</th>
                                <th>{t("database.size")}</th>
                                <th>{t("common.actions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {databases.map((db) => (
                                <tr key={db.name} className={selectedDb === db.name ? "database-selected-row" : ""}>
                                    <td className="key-cell" dir="ltr">{db.name}</td>
                                    <td>{db.tables != null ? db.tables : "-"}</td>
                                    <td>{formatBytes(db.size_bytes)}</td>
                                    <td>
                                        <div className="row-actions">
                                            <button className="btn-ghost" onClick={() => selectDb(db.name)}>{t("database.browse")}</button>
                                            <button className="btn-ghost" onClick={() => { setDbName(db.name); setDbForm({mode: "rename", name: db.name}); }}>{t("common.edit")}</button>
                                            <button className="delete-btn" onClick={() => setPendingDropDb(db.name)}>{t("common.delete")}</button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {selectedDb && (
                <>
                <div className="database-breadcrumb">
                    <button type="button" className="btn-ghost" onClick={() => selectDb(null)}>{t("database.backToDatabases")}</button>
                    <span className="key-cell" dir="ltr">{selectedDb}</span>
                </div>
                {loadingTables ? (
                    <TableSkeleton rows={3} />
                ) : tables.length === 0 ? (
                    <EmptyState title={t("database.noTables")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("database.name")}</th>
                                    <th>{t("database.rows")}</th>
                                    <th>{t("database.size")}</th>
                                    <th>{t("database.engine")}</th>
                                    <th>{t("database.collation")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {tables.map((tb) => (
                                    <tr key={tb.name} className={selectedTable === tb.name ? "database-selected-row" : ""}>
                                        <td className="key-cell" dir="ltr">{tb.name}</td>
                                        <td>{tb.rows != null ? tb.rows : "-"}</td>
                                        <td>{formatBytes(tb.size_bytes)}</td>
                                        <td>{tb.engine || "-"}</td>
                                        <td className="key-cell" dir="ltr">{tb.collation || "-"}</td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="btn-ghost" onClick={() => selectTable(tb.name)}>{t("database.browse")}</button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                </>
            )}

            {selectedDb && selectedTable && (
                <>
                <div className="database-breadcrumb">
                    <button type="button" className="btn-ghost" onClick={() => { setSelectedTable(null); setRows([]); setStructure(null); }}>{t("database.backToTables")}</button>
                    <span className="key-cell" dir="ltr">{selectedDb} / {selectedTable}</span>
                </div>
                <div className="database-tabs" role="tablist">
                    <button type="button" role="tab" aria-selected={browseTab === "rows"} className={browseTab === "rows" ? "active" : ""} onClick={() => setBrowseTab("rows")}>{t("database.browse")}</button>
                    <button type="button" role="tab" aria-selected={browseTab === "structure"} className={browseTab === "structure" ? "active" : ""} onClick={() => setBrowseTab("structure")}>{t("database.structure")}</button>
                </div>

                {browseTab === "rows" && (
                    <section className="glass-card database-browse">
                        <div className="toolbar">
                            <button type="button" onClick={openInsertRow}><Plus size={16} />{t("database.insertRow")}</button>
                            <form className="search-wrap" onSubmit={onSearchRows}>
                                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true"
                                    type="text" className="search-input"
                                    placeholder={t("database.searchPlaceholder")}
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                />
                            </form>
                        </div>
                        {loadingRows ? (
                            <TableSkeleton rows={4} />
                        ) : rows.length === 0 ? (
                            <EmptyState title={t("database.noRows")} />
                        ) : (
                            <>
                            <div className="table-wrap database-rows-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            {columns.map((c) => (
                                                <th key={c.name} className="database-sortable" onClick={() => toggleSort(c.name)}>
                                                    <span className="key-cell" dir="ltr">{c.name}</span>
                                                    {sort.col === c.name ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                                                    <span className="database-col-type"> {c.type}</span>
                                                </th>
                                            ))}
                                            <th>{t("common.actions")}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rows.map((row, i) => (
                                            <tr key={i}>
                                                {columns.map((c) => (
                                                    <td key={c.name} className="database-cell">
                                                        {row[c.name] == null ? <span className="database-null">NULL</span> : String(row[c.name])}
                                                    </td>
                                                ))}
                                                <td>
                                                    <div className="row-actions">
                                                        <button className="btn-ghost" onClick={() => setViewRow(row)}>{t("common.view")}</button>
                                                        <button className="btn-ghost" onClick={() => openEditRow(row)}>{t("common.edit")}</button>
                                                        <button className="delete-btn" onClick={() => setPendingDeleteRow({row, pk: pkOf(row)})}>{t("common.delete")}</button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <Pagination page={page} total={totalRows} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={(s) => { setPageSize(s); setPage(1); }} />
                            </>
                        )}
                    </section>
                )}

                {browseTab === "structure" && (
                    <section className="glass-card database-structure">
                        {loadingStructure ? (
                            <TableSkeleton rows={4} />
                        ) : (
                            <>
                            <div className="database-structure-head">
                                <h2>{t("database.columns")}</h2>
                                <button type="button" onClick={openAddColumn}><Plus size={16} />{t("database.addColumn")}</button>
                            </div>
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>{t("database.name")}</th>
                                            <th>{t("database.type")}</th>
                                            <th>{t("database.nullable")}</th>
                                            <th>{t("database.key")}</th>
                                            <th>{t("database.default")}</th>
                                            <th>{t("database.extra")}</th>
                                            <th>{t("common.actions")}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {structColumns.map((c) => (
                                            <tr key={c.name}>
                                                <td className="key-cell" dir="ltr">{c.name}</td>
                                                <td className="key-cell" dir="ltr">{c.type}</td>
                                                <td>{c.nullable ? t("common.yes") : t("common.no")}</td>
                                                <td className="key-cell">{c.key || "-"}</td>
                                                <td>{c.default == null ? "-" : String(c.default)}</td>
                                                <td>{c.extra || "-"}</td>
                                                <td>
                                                    <div className="row-actions">
                                                        <button className="btn-ghost" onClick={() => openEditColumn(c)}>{t("common.edit")}</button>
                                                        <button className="delete-btn" onClick={() => setPendingDropCol(c.name)}>{t("common.delete")}</button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {structure && Array.isArray(structure.primary_key) && structure.primary_key.length > 0 && (
                                <p className="database-pk">{t("database.primaryKey")}: <span className="key-cell" dir="ltr">{structure.primary_key.join(", ")}</span></p>
                            )}
                            <div className="database-structure-head">
                                <h2>{t("database.indexes")}</h2>
                                <button type="button" onClick={() => setIndexForm({name: "", columns: "", unique: false})}><Plus size={16} />{t("database.addIndex")}</button>
                            </div>
                            {structIndexes.length === 0 ? (
                                <EmptyState title={t("common.noData")} />
                            ) : (
                                <div className="table-wrap">
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>{t("database.name")}</th>
                                                <th>{t("database.columns")}</th>
                                                <th>{t("database.unique")}</th>
                                                <th>{t("common.actions")}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {structIndexes.map((ix) => (
                                                <tr key={ix.name}>
                                                    <td className="key-cell" dir="ltr">{ix.name}</td>
                                                    <td className="key-cell" dir="ltr">{Array.isArray(ix.columns) ? ix.columns.join(", ") : ix.columns}</td>
                                                    <td>{ix.unique ? t("common.yes") : t("common.no")}</td>
                                                    <td>
                                                        <div className="row-actions">
                                                            <button className="delete-btn" onClick={() => setPendingDropIndex(ix.name)}>{t("common.delete")}</button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            </>
                        )}
                    </section>
                )}
                </>
            )}

            {selectedDb && (
                <section className="glass-card database-sql">
                    <h2>{t("database.sqlRunner")}</h2>
                    <form onSubmit={handleRunSql}>
                        <textarea
                            className="database-sql-input"
                            dir="ltr"
                            rows={4}
                            placeholder={t("database.sqlPlaceholder")}
                            value={sqlText}
                            onChange={(e) => setSqlText(e.target.value)}
                        />
                        <div className="modal-actions">
                            <button type="submit" disabled={sqlRunning || !sqlText.trim()}>{t("database.run")}</button>
                        </div>
                    </form>
                    {sqlResult && (
                        <div className="database-sql-result">
                            {sqlResult.affected_rows != null && (
                                <p>{t("database.affectedRows")}: {sqlResult.affected_rows}</p>
                            )}
                            {sqlResult.truncated && <p className="database-sql-truncated">{t("database.truncated")}</p>}
                            {Array.isArray(sqlResult.columns) && Array.isArray(sqlResult.rows) && (
                                <div className="table-wrap database-rows-wrap">
                                    <table>
                                        <thead>
                                            <tr>
                                                {sqlResult.columns.map((c) => (
                                                    <th key={typeof c === "string" ? c : c.name}>
                                                        <span className="key-cell" dir="ltr">{typeof c === "string" ? c : c.name}</span>
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {sqlResult.rows.map((r, i) => (
                                                <tr key={i}>
                                                    {sqlResult.columns.map((c) => {
                                                        const name = typeof c === "string" ? c : c.name;
                                                        return <td key={name} className="database-cell">{r[name] == null ? <span className="database-null">NULL</span> : String(r[name])}</td>;
                                                    })}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                </section>
            )}

            <section className="glass-card database-users">
                <div className="database-structure-head">
                    <h2>{t("database.users")}</h2>
                    <button type="button" onClick={() => setUserForm({user: "", host: "%", password: ""})}><Plus size={16} />{t("database.addUser")}</button>
                </div>
                {loadingUsers ? (
                    <TableSkeleton rows={2} />
                ) : users.length === 0 ? (
                    <EmptyState title={t("database.noUsers")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("database.user")}</th>
                                    <th>{t("database.host")}</th>
                                    <th>{t("common.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {users.map((u) => (
                                    <tr key={`${u.user}@${u.host}`}>
                                        <td className="key-cell" dir="ltr">{u.user}</td>
                                        <td className="key-cell" dir="ltr">{u.host}</td>
                                        <td>
                                            <div className="row-actions">
                                                <button className="delete-btn" onClick={() => setPendingDeleteUser({user: u.user, host: u.host})}>{t("common.delete")}</button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
            </>)}
            {pageTab === "logs" && (<PageAuditLogs scope="database" />)}

            <Modal
                open={dbForm !== null}
                title={dbForm && dbForm.mode === "create" ? t("database.createDatabase") : t("database.renameDatabase")}
                onClose={() => setDbForm(null)}
            >
                {dbForm && (
                    <form className="database-form" onSubmit={handleSaveDb}>
                        <div className="form-grid">
                            <label>
                                {t("database.name")}
                                <input type="text" dir="ltr" required value={dbName} onChange={(e) => setDbName(e.target.value)} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setDbForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={rowForm !== null}
                title={rowForm && rowForm.mode === "insert" ? t("database.insertRow") : t("database.editRow")}
                onClose={() => setRowForm(null)}
            >
                {rowForm && (
                    <form className="database-form" onSubmit={handleSaveRow}>
                        <div className="form-grid">
                            {structColumns.map((c) => (
                                <label key={c.name}>
                                    <span className="key-cell" dir="ltr">{c.name}</span> <span className="database-col-type">{c.type}</span>
                                    <input
                                        type="text" dir="ltr"
                                        value={rowValues[c.name] == null ? "" : String(rowValues[c.name])}
                                        onChange={(e) => setRowValues({...rowValues, [c.name]: e.target.value})}
                                    />
                                </label>
                            ))}
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setRowForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={viewRow !== null}
                title={t("database.viewRow")}
                onClose={() => setViewRow(null)}
            >
                {viewRow && (
                    <div className="database-row-details">
                        {columns.map((c) => (
                            <div key={c.name} className="database-row-detail">
                                <span className="key-cell" dir="ltr">{c.name}</span>
                                <span>{viewRow[c.name] == null ? <span className="database-null">NULL</span> : String(viewRow[c.name])}</span>
                            </div>
                        ))}
                    </div>
                )}
            </Modal>

            <Modal
                open={colForm !== null}
                title={colForm && colForm.mode === "add" ? t("database.addColumn") : t("database.editColumn")}
                onClose={() => setColForm(null)}
            >
                {colForm && (
                    <form className="database-form" onSubmit={handleSaveColumn}>
                        <div className="form-grid">
                            <label>
                                {t("database.name")}
                                <input type="text" dir="ltr" required value={colValues.name} onChange={(e) => setColValues({...colValues, name: e.target.value})} />
                            </label>
                            <label>
                                {t("database.type")}
                                <input type="text" dir="ltr" required value={colValues.type} onChange={(e) => setColValues({...colValues, type: e.target.value})} />
                            </label>
                            <label>
                                {t("database.default")}
                                <input type="text" dir="ltr" value={colValues.default} onChange={(e) => setColValues({...colValues, default: e.target.value})} />
                            </label>
                            <label>
                                {t("database.extra")}
                                <input type="text" dir="ltr" value={colValues.extra} onChange={(e) => setColValues({...colValues, extra: e.target.value})} />
                            </label>
                            <label className="database-check">
                                <input type="checkbox" checked={colValues.nullable} onChange={(e) => setColValues({...colValues, nullable: e.target.checked})} />
                                {t("database.nullable")}
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setColForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={indexForm !== null}
                title={t("database.addIndex")}
                onClose={() => setIndexForm(null)}
            >
                {indexForm && (
                    <form className="database-form" onSubmit={handleAddIndex}>
                        <div className="form-grid">
                            <label>
                                {t("database.name")}
                                <input type="text" dir="ltr" value={indexForm.name} onChange={(e) => setIndexForm({...indexForm, name: e.target.value})} />
                            </label>
                            <label>
                                {t("database.columns")}
                                <input type="text" dir="ltr" required placeholder="id, email" value={indexForm.columns} onChange={(e) => setIndexForm({...indexForm, columns: e.target.value})} />
                            </label>
                            <label className="database-check">
                                <input type="checkbox" checked={indexForm.unique} onChange={(e) => setIndexForm({...indexForm, unique: e.target.checked})} />
                                {t("database.unique")}
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setIndexForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.add")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={importForm !== null}
                title={t("database.importSql")}
                onClose={() => setImportForm(null)}
            >
                {importForm && (
                    <form className="database-form" onSubmit={(e) => { e.preventDefault(); setPendingImport(true); }}>
                        <p className="database-import-db">{t("database.selectDatabase")}: <strong className="key-cell" dir="ltr">{selectedDb}</strong></p>
                        <div className="form-grid">
                            <label>
                                {t("database.sql")}
                                <textarea dir="ltr" rows={8} required value={importForm.sql} onChange={(e) => setImportForm({sql: e.target.value})} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setImportForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("database.import")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal
                open={userForm !== null}
                title={t("database.addUser")}
                onClose={() => setUserForm(null)}
            >
                {userForm && (
                    <form className="database-form" onSubmit={handleCreateUser}>
                        <div className="form-grid">
                            <label>
                                {t("database.user")}
                                <input type="text" dir="ltr" required value={userForm.user} onChange={(e) => setUserForm({...userForm, user: e.target.value})} />
                            </label>
                            <label>
                                {t("database.host")}
                                <input type="text" dir="ltr" required value={userForm.host} onChange={(e) => setUserForm({...userForm, host: e.target.value})} />
                            </label>
                            <label>
                                {t("database.password")}
                                <input type="password" dir="ltr" required autoComplete="new-password" value={userForm.password} onChange={(e) => setUserForm({...userForm, password: e.target.value})} />
                            </label>
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setUserForm(null)}>{t("common.cancel")}</button>
                            <button type="submit" disabled={saving}>{t("common.create")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <ConfirmModal
                open={pendingDeleteUser !== null}
                title={t("database.deleteUser")}
                message={t("database.confirmDeleteUser")}
                onConfirm={handleDeleteUser}
                onCancel={() => setPendingDeleteUser(null)}
            />
            <ConfirmModal
                open={pendingDropDb !== null}
                title={t("database.dropDatabase")}
                message={t("database.confirmDropDatabase")}
                onConfirm={handleDropDb}
                onCancel={() => setPendingDropDb(null)}
            />
            <ConfirmModal
                open={pendingDeleteRow !== null}
                title={t("database.deleteRow")}
                message={t("database.confirmDeleteRow")}
                onConfirm={handleDeleteRow}
                onCancel={() => setPendingDeleteRow(null)}
            />
            <ConfirmModal
                open={pendingDropCol !== null}
                title={t("database.dropColumn")}
                message={t("database.confirmDropColumn")}
                onConfirm={handleDropColumn}
                onCancel={() => setPendingDropCol(null)}
            />
            <ConfirmModal
                open={pendingDropIndex !== null}
                title={t("database.dropIndex")}
                message={t("database.confirmDropIndex")}
                onConfirm={handleDropIndex}
                onCancel={() => setPendingDropIndex(null)}
            />
            <ConfirmModal
                open={pendingSql}
                title={t("database.runSql")}
                message={t("database.confirmRunSql")}
                confirmLabel={t("database.run")}
                danger={true}
                onConfirm={() => { setPendingSql(false); runSql(true); }}
                onCancel={() => setPendingSql(false)}
            />
            <ConfirmModal
                open={pendingImport}
                title={t("database.importSql")}
                message={t("database.importConfirm")}
                confirmLabel={t("database.import")}
                danger={true}
                onConfirm={handleImport}
                onCancel={() => setPendingImport(false)}
            />
        </div>
    );
}

export default Database;
