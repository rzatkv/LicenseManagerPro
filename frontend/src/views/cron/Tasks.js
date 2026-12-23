"use client";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {get, post, put, del} from "../../utils/api";
import {formatDateTimeInSystem, formatNumber} from "../../utils/format";
import {useToast} from "../../components/Toast";
import Modal from "../../components/Modal";
import ConfirmModal from "../../components/ConfirmModal";
import EmptyState from "../../components/EmptyState";
import {TableSkeleton} from "../../components/Skeleton";
import {
    CYCLE_KINDS, Switch, TASK_TYPES, cycleSummary, durationText,
    relativeTime, typeLabel, useCron,
} from "./shared";

/**
 * Cron Tasks tab (cron round): aaPanel task list — Add Task, category
 * filter + fuzzy name search, table (name, status switch, execute
 * cycle, number of save, backup to, last/next execute time, operate:
 * execute / edit / log / delete). Add/edit and the execution log are
 * popups (standing rule); delete and log-clear are confirm popups.
 * Mutations are main-admin only; cron:read-only users see status
 * badges and can open the log.
 */

const emptyForm = () => ({
    id: null,
    type: "shell",
    name: "",
    enabled: true,
    execute_user: "root",
    cycleKind: "daily",
    interval: "5",
    minute: "30",
    hour: "1",
    day_of_week: "1",
    day_of_month: "1",
    script: "",
    url: "",
    user_agent: "",
    backup_dir: "",
    keep_count: "3",
    source_path: "",
    exclusions: "",
});

const formFromTask = (task) => {
    const cycle = task.cycle || {};
    const str = (value, fallback) => (value == null ? fallback : String(value));
    return {
        id: task.id,
        type: task.type || "shell",
        name: task.name || "",
        enabled: !!task.enabled,
        execute_user: task.execute_user || "root",
        cycleKind: cycle.kind || "daily",
        interval: str(cycle.interval, "5"),
        minute: str(cycle.minute, "30"),
        hour: str(cycle.hour, "1"),
        day_of_week: str(cycle.day_of_week, "1"),
        day_of_month: str(cycle.day_of_month, "1"),
        script: task.script || "",
        url: task.url || "",
        user_agent: task.user_agent || "",
        backup_dir: task.backup_dir || "",
        keep_count: str(task.keep_count, "3"),
        source_path: task.source_path || "",
        exclusions: task.exclusions || "",
    };
};

/** Draft cycle object from the form strings (live summary + payload). */
const draftCycle = (form) => ({
    kind: form.cycleKind,
    interval: Number(form.interval),
    minute: Number(form.minute),
    hour: Number(form.hour),
    day_of_week: Number(form.day_of_week),
    day_of_month: Number(form.day_of_month),
});

const isIntIn = (value, min, max) => {
    const n = Number(value);
    return String(value).trim() !== "" && Number.isInteger(n) && n >= min && n <= max;
};

export default function Tasks() {
    const {t, lang, isMainAdmin, calendarSystem, reportMutation} = useCron();
    const {toast} = useToast();
    const [tasks, setTasks] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [search, setSearch] = useState("");
    const [typeFilter, setTypeFilter] = useState("all");
    const [form, setForm] = useState(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [scripts, setScripts] = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);
    const [logTask, setLogTask] = useState(null);
    const [logs, setLogs] = useState([]);
    const [logLoading, setLogLoading] = useState(false);
    const [logError, setLogError] = useState(null);
    const [confirmClearLog, setConfirmClearLog] = useState(false);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const res = await get("/cron/tasks");
            if (seq !== seqRef.current) return;
            setTasks(res && Array.isArray(res.tasks) ? res.tasks : []);
            setError(null);
        } catch (err) {
            if (seq !== seqRef.current) return;
            setError(err.message || t("common.error"));
            setTasks([]);
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [t]);

    useEffect(() => { load(); }, [load]);

    const mutate = async (fn, successKey) => {
        setBusy(true);
        try {
            const res = await fn();
            const synced = reportMutation(res);
            if (synced && successKey) toast.success(t(successKey));
            await load();
            return true;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const filtered = useMemo(() => {
        const needle = search.trim().toLowerCase();
        return tasks.filter((task) => {
            if (typeFilter !== "all" && task.type !== typeFilter) return false;
            if (needle && !(task.name || "").toLowerCase().includes(needle)) return false;
            return true;
        });
    }, [tasks, search, typeFilter]);

    const openAdd = () => { setPickerOpen(false); setForm(emptyForm()); };
    const openEdit = (task) => { setPickerOpen(false); setForm(formFromTask(task)); };
    const patchForm = (patch) => setForm((f) => ({...f, ...patch}));

    const openPicker = async () => {
        const next = !pickerOpen;
        setPickerOpen(next);
        if (!next) return;
        try {
            const res = await get("/cron/scripts");
            setScripts(res && Array.isArray(res.scripts) ? res.scripts : []);
        } catch (err) {
            setScripts([]);
            toast.error(err.message || t("common.error"));
        }
    };

    const pickScript = (script) => {
        setForm((f) => ({
            ...f,
            script: script.content || "",
            name: f.name.trim() ? f.name : (script.name || ""),
        }));
        setPickerOpen(false);
    };

    /** First validation error key, or null when the form is valid. */
    const validate = (f) => {
        if (!f.name.trim()) return "cron.errName";
        if (f.cycleKind === "minutes" && !isIntIn(f.interval, 1, 59)) return "cron.errInterval";
        if (f.cycleKind !== "minutes" && !isIntIn(f.minute, 0, 59)) return "cron.errMinute";
        if (["daily", "weekly", "monthly"].includes(f.cycleKind) && !isIntIn(f.hour, 0, 23)) return "cron.errHour";
        if (f.cycleKind === "monthly" && !isIntIn(f.day_of_month, 1, 31)) return "cron.errMonthDay";
        if (f.type === "shell" && !f.script.trim()) return "cron.errScript";
        if (f.type === "access_url" && !/^https?:\/\/\S+$/.test(f.url.trim())) return "cron.errUrl";
        if (["backup_database", "backup_directory"].includes(f.type) && !f.backup_dir.trim()) return "cron.errBackupDir";
        if (f.type === "backup_directory" && !f.source_path.trim()) return "cron.errSourcePath";
        if (f.type === "cut_log" && !f.source_path.trim()) return "cron.errLogPath";
        if (["backup_database", "backup_directory", "cut_log"].includes(f.type)
            && !isIntIn(f.keep_count, 1, 365)) return "cron.errKeep";
        return null;
    };

    const submitForm = async (e) => {
        e.preventDefault();
        const errorKey = validate(form);
        if (errorKey) {
            toast.error(t(errorKey));
            return;
        }
        const cycle = draftCycle(form);
        const payload = {
            name: form.name.trim(),
            type: form.type,
            enabled: !!form.enabled,
            cycle: {
                kind: cycle.kind,
                interval: cycle.kind === "minutes" ? cycle.interval : null,
                minute: cycle.kind === "minutes" ? null : cycle.minute,
                hour: ["daily", "weekly", "monthly"].includes(cycle.kind) ? cycle.hour : null,
                day_of_week: cycle.kind === "weekly" ? cycle.day_of_week : null,
                day_of_month: cycle.kind === "monthly" ? cycle.day_of_month : null,
            },
            execute_user: form.execute_user,
            script: form.type === "shell" ? form.script : null,
            url: form.type === "access_url" ? form.url.trim() : null,
            user_agent: form.type === "access_url" ? (form.user_agent.trim() || null) : null,
            backup_dir: ["backup_database", "backup_directory"].includes(form.type)
                ? form.backup_dir.trim() : null,
            keep_count: ["backup_database", "backup_directory", "cut_log"].includes(form.type)
                ? Number(form.keep_count) : null,
            source_path: ["backup_directory", "cut_log"].includes(form.type)
                ? form.source_path.trim() : null,
            exclusions: form.type === "backup_directory"
                ? (form.exclusions.trim() || null) : null,
        };
        const ok = form.id == null
            ? await mutate(() => post("/cron/tasks", payload), "cron.added")
            : await mutate(() => put(`/cron/tasks/${form.id}`, payload), "cron.updated");
        if (ok) setForm(null);
    };

    const openLog = async (task) => {
        setLogTask(task);
        setLogs([]);
        setLogError(null);
        setLogLoading(true);
        try {
            const res = await get(`/cron/tasks/${task.id}/logs`);
            setLogs(res && Array.isArray(res.logs) ? res.logs : []);
        } catch (err) {
            setLogError(err.message || t("common.error"));
        } finally {
            setLogLoading(false);
        }
    };

    const clearLog = async () => {
        const task = logTask;
        setConfirmClearLog(false);
        setBusy(true);
        try {
            const res = await del(`/cron/tasks/${task.id}/logs`);
            reportMutation(res);
            setLogs([]);
            toast.success(t("cron.logCleared"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setBusy(false);
        }
    };

    const dateTime = (value) => formatDateTimeInSystem(value, calendarSystem, lang);

    const statusBadge = (status) => {
        if (!status) return null;
        const cls = status === "success" ? "badge-success"
            : status === "failed" ? "badge-danger" : "badge-warning";
        const key = `cron.status.${status}`;
        const label = t(key);
        return <span className={`badge ${cls}`}>{label === key ? status : label}</span>;
    };

    return (
        <section className="glass-card cron-card" aria-label={t("cron.tabTasks")}>
            <div className="cron-toolbar">
                {isMainAdmin && (
                    <button type="button" disabled={busy} onClick={openAdd}>
                        {t("cron.addTask")}
                    </button>
                )}
                <span className="spacer" />
                <select aria-label={t("cron.allCategories")} value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}>
                    <option value="all">{t("cron.allCategories")}</option>
                    {TASK_TYPES.map((type) => (
                        <option key={type} value={type}>{typeLabel(type, t)}</option>
                    ))}
                </select>
                <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" className="cron-search" type="search" value={search}
                    placeholder={t("cron.searchPlaceholder")}
                    aria-label={t("cron.searchPlaceholder")}
                    onChange={(e) => setSearch(e.target.value)} />
            </div>

            {error && <div className="glass-card cron-error" role="alert">{error}</div>}

            {loading ? <TableSkeleton rows={5} /> : tasks.length === 0 ? (
                <EmptyState title={t("cron.empty")} text={t("cron.emptyHint")}
                    actionLabel={isMainAdmin ? t("cron.addTask") : undefined}
                    onAction={isMainAdmin ? openAdd : undefined} />
            ) : filtered.length === 0 ? (
                <EmptyState title={t("common.noResults")} />
            ) : (
                <div className="cron-table-wrap">
                    <table className="cron-table-wide">
                        <thead>
                            <tr>
                                <th>{t("common.name")}</th>
                                <th>{t("common.status")}</th>
                                <th>{t("cron.colCycle")}</th>
                                <th>{t("cron.colKeep")}</th>
                                <th>{t("cron.colBackupTo")}</th>
                                <th>{t("cron.colLastRun")}</th>
                                <th>{t("cron.colNextRun")}</th>
                                <th>{t("common.actions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map((task) => (
                                <tr key={task.id}>
                                    <td>
                                        <div className="cron-task-name">{task.name}</div>
                                        <div className="cron-hint" style={{margin: 0}}>
                                            {typeLabel(task.type, t)}
                                        </div>
                                    </td>
                                    <td>
                                        <span className="cron-status-cell">
                                            {isMainAdmin ? (
                                                <Switch small checked={!!task.enabled} disabled={busy}
                                                    label={task.name}
                                                    onChange={(value) => mutate(
                                                        () => post(`/cron/tasks/${task.id}/toggle`, {enabled: value}),
                                                        value ? "cron.toggledOn" : "cron.toggledOff")} />
                                            ) : (
                                                <span className={`badge ${task.enabled ? "badge-success" : "badge-warning"}`}>
                                                    {task.enabled ? t("cron.running") : t("cron.stopped")}
                                                </span>
                                            )}
                                            {isMainAdmin && (
                                                <span className="cron-hint" style={{margin: 0}}>
                                                    {task.enabled ? t("cron.running") : t("cron.stopped")}
                                                </span>
                                            )}
                                        </span>
                                    </td>
                                    <td>{cycleSummary(task.cycle, t, lang)}</td>
                                    <td>{task.keep_count == null ? "—" : formatNumber(task.keep_count, lang)}</td>
                                    <td>
                                        {task.backup_dir
                                            ? <span className="cron-mono" title={task.backup_dir}>{task.backup_dir}</span>
                                            : "—"}
                                    </td>
                                    <td>
                                        {task.last_run_at ? dateTime(task.last_run_at) : t("common.never")}
                                        {task.last_status && task.last_status !== "success" && (
                                            <div style={{marginTop: 4}}>{statusBadge(task.last_status)}</div>
                                        )}
                                    </td>
                                    <td>
                                        {task.enabled && task.next_run_at ? (
                                            <>
                                                <div>{dateTime(task.next_run_at)}</div>
                                                <div className="cron-hint" style={{margin: 0}}>
                                                    {relativeTime(task.next_run_at, lang)}
                                                </div>
                                            </>
                                        ) : "—"}
                                    </td>
                                    <td>
                                        <span className="cron-row-actions">
                                            {isMainAdmin && (
                                                <button type="button" className="cron-link-btn" disabled={busy}
                                                    onClick={() => mutate(
                                                        () => post(`/cron/tasks/${task.id}/execute`, {}),
                                                        "cron.executed")}>
                                                    {t("cron.execute")}
                                                </button>
                                            )}
                                            {isMainAdmin && (
                                                <button type="button" className="cron-link-btn" disabled={busy}
                                                    onClick={() => openEdit(task)}>
                                                    {t("common.edit")}
                                                </button>
                                            )}
                                            <button type="button" className="cron-link-btn" disabled={busy}
                                                onClick={() => openLog(task)}>
                                                {t("cron.log")}
                                            </button>
                                            {isMainAdmin && (
                                                <button type="button" className="cron-link-btn danger" disabled={busy}
                                                    onClick={() => setPendingDelete(task)}>
                                                    {t("common.delete")}
                                                </button>
                                            )}
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {!isMainAdmin && <p className="cron-hint">{t("cron.readOnlyHint")}</p>}

            <Modal open={!!form} wide
                title={form && form.id == null ? t("cron.addTask") : t("cron.editTask")}
                onClose={() => setForm(null)}>
                {form && (
                    <form className="cron-form" onSubmit={submitForm}>
                        <div className="form-grid">
                            <label>
                                {t("cron.taskType")}
                                <select value={form.type}
                                    onChange={(e) => patchForm({type: e.target.value})}>
                                    {TASK_TYPES.map((type) => (
                                        <option key={type} value={type}>{typeLabel(type, t)}</option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                {t("cron.taskName")}
                                <input value={form.name} placeholder={t("cron.taskNamePlaceholder")}
                                    onChange={(e) => patchForm({name: e.target.value})} />
                            </label>
                        </div>

                        <div>
                            <div className="cron-cycle-row">
                                <label>
                                    {t("cron.executeCycle")}
                                    <select value={form.cycleKind}
                                        onChange={(e) => patchForm({cycleKind: e.target.value})}>
                                        {CYCLE_KINDS.map((kind) => (
                                            <option key={kind} value={kind}>{t(`cron.cycle.${kind}`)}</option>
                                        ))}
                                    </select>
                                </label>
                                {form.cycleKind === "minutes" && (
                                    <label>
                                        {t("cron.intervalMinutes")}
                                        <input type="number" min="1" max="59" dir="ltr"
                                            value={form.interval}
                                            onChange={(e) => patchForm({interval: e.target.value})} />
                                    </label>
                                )}
                                {form.cycleKind === "weekly" && (
                                    <label>
                                        {t("cron.weekday")}
                                        <select value={form.day_of_week}
                                            onChange={(e) => patchForm({day_of_week: e.target.value})}>
                                            {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                                                <option key={day} value={day}>{t(`cron.weekday.${day}`)}</option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                                {form.cycleKind === "monthly" && (
                                    <label>
                                        {t("cron.monthDay")}
                                        <input type="number" min="1" max="31" dir="ltr"
                                            value={form.day_of_month}
                                            onChange={(e) => patchForm({day_of_month: e.target.value})} />
                                    </label>
                                )}
                                {["daily", "weekly", "monthly"].includes(form.cycleKind) && (
                                    <label>
                                        {t("cron.hour")}
                                        <input type="number" min="0" max="23" dir="ltr"
                                            value={form.hour}
                                            onChange={(e) => patchForm({hour: e.target.value})} />
                                    </label>
                                )}
                                {form.cycleKind !== "minutes" && (
                                    <label>
                                        {t("cron.minute")}
                                        <input type="number" min="0" max="59" dir="ltr"
                                            value={form.minute}
                                            onChange={(e) => patchForm({minute: e.target.value})} />
                                    </label>
                                )}
                            </div>
                            <p className="cron-cycle-summary">
                                {cycleSummary(draftCycle(form), t, lang)}
                            </p>
                        </div>

                        <div className="form-grid">
                            <label>
                                {t("cron.executeUser")}
                                <select value={form.execute_user} dir="ltr"
                                    onChange={(e) => patchForm({execute_user: e.target.value})}>
                                    <option value="root">root</option>
                                    <option value="lmp">lmp</option>
                                </select>
                            </label>
                            <div className="cron-enabled-row">
                                <span className="cron-field-label" style={{margin: 0}}>
                                    {t("common.status")}
                                </span>
                                <Switch checked={!!form.enabled} label={t("cron.enabled")}
                                    onChange={(value) => patchForm({enabled: value})} />
                                <span className="cron-hint" style={{margin: 0}}>
                                    {form.enabled ? t("cron.running") : t("cron.stopped")}
                                </span>
                            </div>
                        </div>

                        {form.type === "shell" && (
                            <div>
                                <div className="cron-script-head">
                                    <span className="cron-field-label" style={{margin: 0}}>
                                        {t("cron.scriptContent")}
                                    </span>
                                    <button type="button" className="btn-ghost" onClick={openPicker}>
                                        {t("cron.selectScript")}
                                    </button>
                                </div>
                                {pickerOpen && (
                                    <div className="cron-script-picker">
                                        {scripts === null ? (
                                            <p className="cron-hint">{t("common.loading")}</p>
                                        ) : scripts.length === 0 ? (
                                            <p className="cron-hint">{t("cron.noScripts")}</p>
                                        ) : scripts.map((script) => (
                                            <button key={script.id} type="button"
                                                className="cron-script-option"
                                                onClick={() => pickScript(script)}>
                                                <span>{script.name}</span>
                                                {script.description && (
                                                    <span className="cron-hint" style={{margin: 0}}>
                                                        {script.description}
                                                    </span>
                                                )}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <textarea className="cron-code" dir="ltr" rows={8}
                                    value={form.script} placeholder={t("cron.scriptPlaceholder")}
                                    aria-label={t("cron.scriptContent")}
                                    onChange={(e) => patchForm({script: e.target.value})} />
                                <p className="cron-danger-note">{t("cron.dangerousNote")}</p>
                            </div>
                        )}

                        {form.type === "access_url" && (
                            <div className="form-grid">
                                <label>
                                    {t("cron.url")}
                                    <input dir="ltr" inputMode="url" value={form.url}
                                        placeholder="https://example.com/"
                                        onChange={(e) => patchForm({url: e.target.value})} />
                                </label>
                                <label>
                                    {t("cron.userAgent")}
                                    <input dir="ltr" value={form.user_agent}
                                        placeholder={t("cron.userAgentPlaceholder")}
                                        onChange={(e) => patchForm({user_agent: e.target.value})} />
                                </label>
                            </div>
                        )}

                        {form.type === "backup_directory" && (
                            <>
                                <label>
                                    {t("cron.sourcePath")}
                                    <input dir="ltr" value={form.source_path}
                                        placeholder="/www/wwwroot/example.com"
                                        onChange={(e) => patchForm({source_path: e.target.value})} />
                                </label>
                                <label>
                                    {t("cron.exclusions")}
                                    <textarea className="cron-code" dir="ltr" rows={4}
                                        value={form.exclusions}
                                        placeholder={"data/config.php\nstatic/upload\n*.log"}
                                        onChange={(e) => patchForm({exclusions: e.target.value})} />
                                    <span className="cron-hint" style={{margin: 0}}>
                                        {t("cron.exclusionsHint")}
                                    </span>
                                </label>
                            </>
                        )}

                        {form.type === "cut_log" && (
                            <label>
                                {t("cron.logPath")}
                                <input dir="ltr" value={form.source_path}
                                    placeholder="/www/wwwlogs/access.log"
                                    onChange={(e) => patchForm({source_path: e.target.value})} />
                            </label>
                        )}

                        {["backup_database", "backup_directory"].includes(form.type) && (
                            <label>
                                {t("cron.backupTo")}
                                <input dir="ltr" value={form.backup_dir}
                                    placeholder="/www/backup"
                                    onChange={(e) => patchForm({backup_dir: e.target.value})} />
                            </label>
                        )}

                        {["backup_database", "backup_directory", "cut_log"].includes(form.type) && (
                            <label>
                                {t("cron.keepCount")}
                                <span className="cron-keep-row">
                                    <input type="number" min="1" dir="ltr" value={form.keep_count}
                                        onChange={(e) => patchForm({keep_count: e.target.value})} />
                                    <span className="cron-hint" style={{margin: 0}}>
                                        {t("cron.keepUnit")}
                                    </span>
                                </span>
                            </label>
                        )}

                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
                                {t("common.cancel")}
                            </button>
                            <button type="submit" disabled={busy}>{t("common.save")}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <Modal open={!!logTask} wide
                title={logTask ? t("cron.logTitle").replace("{name}", logTask.name) : ""}
                onClose={() => setLogTask(null)}>
                {logTask && (
                    <div className="cron-log">
                        {logError && <div className="glass-card cron-error" role="alert">{logError}</div>}
                        {logLoading ? <TableSkeleton rows={3} /> : logs.length === 0 ? (
                            <EmptyState title={t("cron.logEmpty")} />
                        ) : logs.map((entry) => (
                            <article key={entry.id} className="cron-log-entry">
                                <div className="cron-log-head">
                                    <span>
                                        <span className="cron-log-label">{t("cron.logStarted")}: </span>
                                        {entry.started_at ? dateTime(entry.started_at) : "—"}
                                    </span>
                                    {statusBadge(entry.status)}
                                    <span>
                                        <span className="cron-log-label">{t("cron.logTrigger")}: </span>
                                        {entry.trigger === "manual"
                                            ? t("cron.trigger.manual") : t("cron.trigger.cron")}
                                    </span>
                                    <span>
                                        <span className="cron-log-label">{t("cron.logDuration")}: </span>
                                        {durationText(entry.duration_seconds, t, lang)}
                                    </span>
                                    <span>
                                        <span className="cron-log-label">{t("cron.logExitCode")}: </span>
                                        {entry.exit_code == null
                                            ? "—" : formatNumber(entry.exit_code, lang)}
                                    </span>
                                </div>
                                <div className="cron-log-label">{t("cron.output")}</div>
                                <pre className="cron-output" dir="ltr">
                                    {entry.output_tail ? entry.output_tail : t("cron.noOutput")}
                                </pre>
                            </article>
                        ))}
                        <div className="modal-actions">
                            {isMainAdmin && logs.length > 0 && (
                                <button type="button" className="btn-ghost" disabled={busy}
                                    onClick={() => setConfirmClearLog(true)}>
                                    {t("cron.clearLog")}
                                </button>
                            )}
                            <button type="button" className="btn-ghost"
                                onClick={() => setLogTask(null)}>
                                {t("common.close")}
                            </button>
                        </div>
                    </div>
                )}
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("common.delete")}
                message={pendingDelete
                    ? t("cron.deleteConfirm").replace("{name}", pendingDelete.name) : ""}
                confirmLabel={t("common.delete")}
                onConfirm={() => {
                    const task = pendingDelete;
                    setPendingDelete(null);
                    mutate(() => del(`/cron/tasks/${task.id}`), "cron.deleted");
                }}
                onCancel={() => setPendingDelete(null)}
            />
            <ConfirmModal
                open={confirmClearLog}
                title={t("cron.clearLog")}
                message={t("cron.clearLogConfirm")}
                confirmLabel={t("cron.clearLog")}
                onConfirm={clearLog}
                onCancel={() => setConfirmClearLog(false)}
            />
        </section>
    );
}
