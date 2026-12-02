import React, {useState, useCallback} from "react";
import {get, post, put, del} from "../utils/api";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import {useListFetch} from "../utils/useListFetch";
import {useLiveRefresh} from "../utils/useLiveRefresh";
import LiveIndicator from "../components/LiveIndicator";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import EmptyState from "../components/EmptyState";
import {TableSkeleton} from "../components/Skeleton";
import {gregorianToJdn, fromJdn, isValidSystem} from "../utils/calendar";
import {Plus, Pencil, Trash2, X} from "lucide-react";
import "../styles/CalendarEvents.css";

// Custom calendar events (v3.0.23): the settings page for the events
// the user adds from the header calendar popover. List / add / edit /
// delete against GET/POST/PUT/DELETE /calendar-events. The page
// fetches a five-year window around today (the API is range-based);
// the popover fetches only its viewed month.
// v3.0.24: add/edit live in the animated Modal (same popup pattern as
// the Products create wizard) — the inline form at the top of the page
// pushed the table down and looked bad. Delete already had a
// ConfirmModal. The Modal title carries the heading now.
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
function localizeDigits(text, lang) {
    if (lang !== "fa") return String(text);
    return String(text).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

function readCalendarSystem() {
    try {
        const saved = localStorage.getItem("lmp-calendar");
        if (isValidSystem(saved)) return saved;
    } catch (e) {}
    return "jalali";
}

function displayDate(iso, lang, t) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return iso || "";
    const system = readCalendarSystem();
    const parts = fromJdn(system, gregorianToJdn({year: Number(m[1]), month: Number(m[2]), day: Number(m[3])}));
    return `${localizeDigits(parts.day, lang)} ${t(`calendar.month.${system}.${parts.month}`)} ${localizeDigits(parts.year, lang)}`;
}

function windowRange() {
    const now = new Date();
    const y = now.getFullYear();
    return {from: `${y - 2}-01-01`, to: `${y + 2}-12-31`};
}

function CalendarEvents() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [events, setEvents] = useState([]);
    const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [editing, setEditing] = useState(null);
    const [formOpen, setFormOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [pendingDelete, setPendingDelete] = useState(null);

    const fetchEvents = useCallback(async () => {
        const {from, to} = windowRange();
        const data = await get(`/calendar-events?from=${from}&to=${to}`);
        return Array.isArray(data) ? data : [];
    }, []);

    const {loading, reloadQuiet, lastUpdated} = useListFetch(
        fetchEvents,
        [],
        {
            onData: (data) => setEvents(data),
            onError: () => setEvents([]),
        },
    );

    useLiveRefresh(reloadQuiet);

    const resetForm = () => {
        setEditing(null);
        setDate(new Date().toISOString().slice(0, 10));
        setTitle("");
        setDescription("");
        setFormOpen(false);
    };

    const openAddForm = () => {
        setEditing(null);
        setDate(new Date().toISOString().slice(0, 10));
        setTitle("");
        setDescription("");
        setFormOpen(true);
    };

    const startEdit = (ev) => {
        setEditing(ev);
        setDate(ev.date);
        setTitle(ev.title || "");
        setDescription(ev.description || "");
        setFormOpen(true);
    };

    const handleSave = async (e) => {
        e.preventDefault();
        if (!title.trim()) {
            toast.error(t("calendar.eventTitleRequired"));
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            toast.error(t("calendar.invalidDate"));
            return;
        }
        setSaving(true);
        try {
            if (editing) {
                const updated = await put(`/calendar-events/${editing.id}`, {
                    date,
                    title: title.trim(),
                    description: description.trim() || null,
                });
                setEvents((prev) => prev.map((ev) => (ev.id === editing.id ? (updated && updated.id ? updated : {...ev, date, title: title.trim(), description: description.trim()}) : ev)));
                toast.success(t("calendar.eventUpdated"));
            } else {
                const created = await post("/calendar-events", {
                    date,
                    title: title.trim(),
                    description: description.trim() || undefined,
                });
                if (created && created.id) {
                    setEvents((prev) => [...prev, created].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id)));
                } else {
                    reloadQuiet();
                }
                toast.success(t("calendar.eventAdded"));
            }
            resetForm();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async () => {
        if (!pendingDelete) return;
        try {
            await del(`/calendar-events/${pendingDelete.id}`);
            setEvents((prev) => prev.filter((ev) => ev.id !== pendingDelete.id));
            toast.success(t("calendar.eventDeleted"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setPendingDelete(null);
        }
    };

    return (
        <div className="calendar-events-container page-enter">
            <h1 className="gradient-text">{t("calendar.eventsTitle")}</h1>
            <p className="dashboard-empty">{t("calendar.eventsHint")}</p>

            <div className="toolbar">
                <LiveIndicator lastUpdated={lastUpdated} />
                <button type="button" onClick={openAddForm} data-testid="calendar-events-add">
                    <Plus size={16} />{t("calendar.addEvent")}
                </button>
            </div>

            {loading ? (
                <TableSkeleton />
            ) : events.length === 0 ? (
                <EmptyState message={t("calendar.eventsEmpty")} />
            ) : (
                <div className="table-wrap">
                    <table className="data-table" data-testid="calendar-events-table">
                        <thead>
                            <tr>
                                <th>{t("calendar.eventsDate")}</th>
                                <th>{t("calendar.eventTitle")}</th>
                                <th>{t("calendar.eventDescription")}</th>
                                <th>{t("common.actions")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {events.map((ev) => {
                                const shown = displayDate(ev.date, lang, t);
                                return (
                                    <tr key={ev.id} data-testid={`calendar-events-row-${ev.id}`}>
                                        <td>
                                            <span>{shown}</span>
                                            <span className="calendar-events-iso" dir="ltr"> {ev.date}</span>
                                        </td>
                                        <td>{ev.title}</td>
                                        <td>{ev.description || "—"}</td>
                                        <td>
                                            <div className="row-actions-inline">
                                                <button type="button" className="btn-ghost btn-small" aria-label={t("calendar.editEvent")} title={t("calendar.editEvent")} onClick={() => startEdit(ev)}>
                                                    <Pencil size={15} />
                                                </button>
                                                <button type="button" className="btn-ghost btn-small btn-danger-ghost" aria-label={t("calendar.deleteEvent")} title={t("calendar.deleteEvent")} onClick={() => setPendingDelete(ev)}>
                                                    <Trash2 size={15} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal open={formOpen} title={editing ? t("calendar.editEvent") : t("calendar.addEvent")} onClose={resetForm}>
                <form className="calendar-events-form" onSubmit={handleSave} data-testid="calendar-events-form">
                    <div className="form-row">
                        <label>{t("calendar.eventsDate")}
                            <input
                                type="date"
                                value={date}
                                onChange={(e) => setDate(e.target.value)}
                                data-testid="calendar-events-date"
                                required
                            />
                        </label>
                        <label>{t("calendar.eventTitle")}
                            <input
                                type="text"
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                placeholder={t("calendar.eventTitle")}
                                data-testid="calendar-events-title"
                            />
                        </label>
                        <label>{t("calendar.eventDescription")}
                            <input
                                type="text"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder={t("calendar.eventDescription")}
                                data-testid="calendar-events-description"
                            />
                        </label>
                    </div>
                    <div className="row-actions">
                        <button type="button" className="btn-ghost" onClick={resetForm}>
                            <X size={16} />{t("common.cancel")}
                        </button>
                        <button type="submit" disabled={saving} data-testid="calendar-events-save">
                            <Plus size={16} />{editing ? t("calendar.saveEvent") : t("calendar.addEvent")}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmModal
                open={!!pendingDelete}
                title={t("calendar.deleteEvent")}
                message={t("calendar.confirmDeleteEvent")}
                confirmLabel={t("common.delete")}
                onConfirm={handleDelete}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
}

export default CalendarEvents;
