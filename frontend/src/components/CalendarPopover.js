import React, {useState, useEffect, useCallback, useRef} from "react";
import {createPortal} from "react-dom";
import {Calendar, ChevronLeft, ChevronRight, RotateCcw, Plus, Pencil, Trash2} from "lucide-react";
import {get, post, put, del} from "../utils/api";
import {getCurrentUser} from "../utils/auth";
import {useLanguage} from "../i18n";
import {useToast} from "./Toast";
import Modal from "./Modal";
import {useAnimatedOpen} from "../utils/useAnimatedOpen";
import {useDismissOnOutsideOrEscape} from "../utils/useDismiss";
import {
    CALENDAR_SYSTEMS,
    toJdn,
    fromJdn,
    daysInMonth,
    isValidDate,
    isValidSystem,
    monthFirstWeekdayOffset,
    todayJdn,
    normalizeDigits,
    formatDateParts,
} from "../utils/calendar";
import {occasionsForJdn, hasOccasion} from "../utils/calendarOccasions";
import "./CalendarPopover.css";

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
function localizeDigits(text, lang) {
    if (lang !== "fa") return String(text);
    return String(text).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

// Gregorian YYYY-MM-DD for a JDN — the calendar-events API speaks
// Gregorian dates (the contract's `date` field), whatever system the
// grid is currently showing.
function gregorianIso(jdn) {
    return formatDateParts(fromJdn("gregorian", jdn));
}

// Per-admin localStorage cache for the chosen system (dashboard-layout
// pattern: one key per user id). The server preference
// (/users/me/preferences key "calendar") is the source of truth and
// wins when it arrives; the global "lmp-calendar" key (site-wide
// Settings choice, synced by Layout) is only the fallback for an admin
// who never picked a system in the popover. Default: jalali (user).
function cacheKeyFor(userId) {
    return userId != null ? `lmp-calendar-${userId}` : "lmp-calendar-popover";
}

function readCachedSystem() {
    try {
        const userId = getCurrentUser && getCurrentUser()?.id;
        const cached = localStorage.getItem(cacheKeyFor(userId));
        if (isValidSystem(cached)) return cached;
        const global = localStorage.getItem("lmp-calendar");
        if (global === "jalali" || global === "gregorian" || global === "hijri") return global;
    } catch (e) { /* storage unavailable */ }
    return "jalali";
}

/**
 * Calendar icon in the topbar with a small anchored popover (v3.0.19,
 * follow-ups 5-8) — NOT a page, NOT navigation. One month at a time,
 * prev/next, selectable days, today + selected highlighted, Jalali /
 * Gregorian / Hijri switcher (default Jalali, persisted per admin),
 * occasions for the selected day (bilingual, from a bundled dataset),
 * a date converter (any system to any system, grid jumps to the
 * converted date), and a back-to-today button.
 *
 * FULLY OFFLINE: conversions and occasions come from utils/calendar.js
 * + utils/calendarOccasions.js (bundled algorithms + fixed tables, no
 * network of any kind). The only network here is the preferences
 * GET/PUT that persists the chosen system per admin — plus the
 * calendar-events CRUD (v3.0.23) for the user's own custom events.
 *
 * v3.0.23 phone fixes (AutoDS calendar as reference): the panel
 * max-height is computed from the visual viewport with a 240px floor
 * and the layout is compacted, so the converter fits without internal
 * scrolling at a 640px-tall phone viewport; the converter is three
 * separate year/month/day fields + a Convert button (Persian/Arabic
 * digits accepted); the grid shows clickable adjacent-month days
 * instead of blank cells; the system switch anchors on the SELECTED
 * day (already the case — verified, kept); and any day can carry the
 * user's own custom events (dot on the day, listed with the occasions,
 * add/edit/delete here and on the Calendar Events page).
 */
function CalendarPopover() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [open, setOpen] = useState(false);
    const {visible: panelVisible, closing: panelClosing} = useAnimatedOpen(open);
    const wrapRef = useRef(null);
    const panelElRef = useRef(null);
    const btnRef = useRef(null);
    const [panelStyle, setPanelStyle] = useState(null);

    const [system, setSystem] = useState(() => readCachedSystem());
    const [view, setView] = useState(() => {
        const today = fromJdn(readCachedSystem(), todayJdn());
        return {year: today.year, month: today.month};
    });
    const [selectedJdn, setSelectedJdn] = useState(() => todayJdn());
    const [convFrom, setConvFrom] = useState(() => readCachedSystem());
    const [convYear, setConvYear] = useState("");
    const [convMonth, setConvMonth] = useState("");
    const [convDay, setConvDay] = useState("");
    const [convResult, setConvResult] = useState(null);
    const [convError, setConvError] = useState(false);
    const convResultRef = useRef(null);

    // Custom events (v3.0.23): GET /calendar-events for the viewed
    // month (padded a week either side so the out-of-month cells are
    // covered too). Refetched when the viewed month changes.
    const [events, setEvents] = useState([]);
    const [eventsFailed, setEventsFailed] = useState(false);
    const [eventFormOpen, setEventFormOpen] = useState(false);
    const [editingEvent, setEditingEvent] = useState(null);
    const [eventTitle, setEventTitle] = useState("");
    const [eventDescription, setEventDescription] = useState("");
    const [eventSaving, setEventSaving] = useState(false);

    const fetchEvents = useCallback(async () => {
        const firstJdn = toJdn(system, {year: view.year, month: view.month, day: 1});
        const dim = daysInMonth(system, view.year, view.month);
        const lastJdn = toJdn(system, {year: view.year, month: view.month, day: dim});
        try {
            const data = await get(`/calendar-events?from=${gregorianIso(firstJdn - 7)}&to=${gregorianIso(lastJdn + 7)}`);
            setEvents(Array.isArray(data) ? data : []);
            setEventsFailed(false);
        } catch (e) {
            // The popover must keep working when the events endpoint
            // is down (or the backend predates it) — occasions and the
            // converter are offline; only custom events go missing.
            setEventsFailed(true);
        }
    }, [system, view]);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        fetchEvents().catch(() => { if (!cancelled) setEventsFailed(true); });
        return () => { cancelled = true; };
    }, [open, fetchEvents]);

    // When a conversion result appears, scroll it into the panel's
    // visible part: on a phone with the keyboard open the result lands
    // below the input, past the panel's bottom edge, and nothing else
    // would bring it up (v3.0.20 phone fix).
    useEffect(() => {
        if (convResult && convResultRef.current) {
            convResultRef.current.scrollIntoView({block: "nearest"});
        }
    }, [convResult]);

    // The server preference wins over the local cache when it arrives
    // (per-admin persistence across browsers/devices on the real
    // backend; in demo mode the mock stores it per user).
    useEffect(() => {
        let cancelled = false;
        get("/users/me/preferences")
            .then((data) => {
                if (cancelled || !data) return;
                const saved = data.preferences && data.preferences.calendar;
                if (isValidSystem(saved) && saved !== system) {
                    setSystem(saved);
                    setView(fromJdn(saved, selectedJdn));
                    setConvFrom(saved);
                    try { localStorage.setItem(cacheKeyFor(getCurrentUser()?.id), saved); } catch (e) {}
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
        // Runs once on mount: the cached system seeds the state above.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Clamp the open panel inside the viewport (same pattern as the
    // notifications bell: portaled fixed panel, right-aligned to the
    // button when there is room, otherwise pushed in from the edge).
    // v3.0.20 phone fix: the clamp must use the VISUAL viewport, not
    // 100vh. On a real phone 100vh is the *large* viewport (browser
    // toolbar hidden, keyboard closed), so a panel sized against it can
    // extend below what the user actually sees — e.g. when the virtual
    // keyboard opens, the visual viewport shrinks but 100vh does not,
    // the converter input ends up behind the keyboard, and the panel
    // has no overflow to scroll (its content fits inside max-height),
    // so nothing the user drags moves it. Clamping maxHeight to
    // visualViewport.height - top - 8 makes the panel shrink with the
    // keyboard and become internally scrollable; a focused input is
    // scrolled into view below.
    // v3.0.23 (AutoDS parity): the floor is 240px (was 160) and the
    // layout is compacted (see CalendarPopover.css), so the converter
    // fits WITHOUT internal scrolling at 640px-tall phone viewports;
    // internal scrolling stays only as the fallback for taller content
    // (long occasion lists, converter results).
    useEffect(() => {
        if (!open) return;
        const place = () => {
            const btn = btnRef.current;
            if (!btn) return;
            const r = btn.getBoundingClientRect();
            const width = Math.min(360, window.innerWidth - 16);
            const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
            const vv = window.visualViewport;
            const viewTop = vv ? vv.offsetTop : 0;
            const viewH = vv ? vv.height : window.innerHeight;
            const top = Math.max(r.bottom + 8, viewTop + 8);
            const maxHeight = Math.max(240, viewH - (top - viewTop) - 8);
            setPanelStyle({left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${maxHeight}px`});
            // If a converter field is focused (keyboard open), keep
            // it in view after the panel shrinks around the keyboard.
            const active = document.activeElement;
            if (active && active.classList && active.classList.contains("calendar-converter-field")) {
                active.scrollIntoView({block: "nearest"});
            }
        };
        place();
        window.addEventListener("resize", place);
        const vv = window.visualViewport;
        if (vv) {
            vv.addEventListener("resize", place);
            vv.addEventListener("scroll", place);
        }
        return () => {
            window.removeEventListener("resize", place);
            if (vv) {
                vv.removeEventListener("resize", place);
                vv.removeEventListener("scroll", place);
            }
        };
    }, [open]);

    // The panel is gated on !eventFormOpen (see the portal below):
    // while the add/edit Modal is open the panel leaves the DOM, so
    // the Modal's anyDropdownOpen() Escape guard stops seeing a
    // .calendar-panel — and this hook is disabled at the same time,
    // so typing in the modal can never close the popover and unmount
    // the modal underneath it.
    useDismissOnOutsideOrEscape([wrapRef, panelElRef], () => setOpen(false), {enabled: open && !eventFormOpen});

    const persistSystem = useCallback((next) => {
        try {
            localStorage.setItem(cacheKeyFor(getCurrentUser()?.id), next);
            // Tables/dates across the app read "lmp-calendar" on every
            // call (format.js), so the popover choice takes effect
            // there immediately too, within this session.
            localStorage.setItem("lmp-calendar", next);
        } catch (e) {}
        put("/users/me/preferences", {key: "calendar", value: next}).catch(() => {});
    }, []);

    const switchSystem = useCallback((next) => {
        if (!isValidSystem(next) || next === system) return;
        // Anchor on the SELECTED day (v3.0.23 verified): showing the
        // selected day's month in the new system keeps the selection
        // visible; anchoring on the viewed month's 1st could land a
        // month away from the selected day.
        setSystem(next);
        setView(fromJdn(next, selectedJdn));
        setConvFrom(next);
        persistSystem(next);
    }, [system, selectedJdn, persistSystem]);

    const stepMonth = useCallback((delta) => {
        setView((v) => {
            let {year, month} = v;
            month += delta;
            while (month < 1) { month += 12; year -= 1; }
            while (month > 12) { month -= 12; year += 1; }
            return {year, month};
        });
    }, []);

    const backToToday = useCallback(() => {
        const today = todayJdn();
        setSelectedJdn(today);
        setView(fromJdn(system, today));
    }, [system]);

    const selectCell = useCallback((jdn, inMonth, date) => {
        setSelectedJdn(jdn);
        // Clicking an adjacent-month day jumps the grid to that month
        // (v3.0.23) instead of only selecting a day in a hidden month.
        if (!inMonth) setView({year: date.year, month: date.month});
        setEventFormOpen(false);
        setEditingEvent(null);
    }, []);

    // Three-field converter (v3.0.23, AutoDS parity): year, month and
    // day are separate inputs + a Convert button. Persian/Arabic digits
    // are accepted — normalizeDigits turns them Latin before parsing
    // (the old single free-text input already accepted them through
    // parseDateInput; the fields must not regress that).
    const doConvert = useCallback(() => {
        const y = Number(normalizeDigits(convYear.trim()));
        const m = Number(normalizeDigits(convMonth.trim()));
        const d = Number(normalizeDigits(convDay.trim()));
        if (!convYear.trim() || !convMonth.trim() || !convDay.trim()
            || !Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)
            || !isValidDate(convFrom, y, m, d)) {
            setConvResult(null);
            setConvError(true);
            return;
        }
        const parsed = {year: y, month: m, day: d};
        const jdn = toJdn(convFrom, parsed);
        const others = CALENDAR_SYSTEMS.filter((s) => s !== convFrom).map((s) => ({system: s, date: fromJdn(s, jdn)}));
        setConvResult(others);
        setConvError(false);
        // The grid jumps to the converted date (and selects it).
        setSelectedJdn(jdn);
        setView(fromJdn(system, jdn));
    }, [convYear, convMonth, convDay, convFrom, system]);

    const clearConverter = useCallback(() => {
        setConvYear("");
        setConvMonth("");
        setConvDay("");
        setConvResult(null);
        setConvError(false);
    }, []);

    // ---- custom events (v3.0.23) -------------------------------------
    const selectedIso = gregorianIso(selectedJdn);
    const eventsByDate = {};
    for (const ev of events) {
        if (!ev || !ev.date) continue;
        (eventsByDate[ev.date] = eventsByDate[ev.date] || []).push(ev);
    }
    const selectedEvents = eventsByDate[selectedIso] || [];

    const openAddEvent = () => {
        setEditingEvent(null);
        setEventTitle("");
        setEventDescription("");
        setEventFormOpen(true);
    };

    const openEditEvent = (ev) => {
        setEditingEvent(ev);
        setEventTitle(ev.title || "");
        setEventDescription(ev.description || "");
        setEventFormOpen(true);
    };

    const closeEventForm = () => {
        setEventFormOpen(false);
        setEditingEvent(null);
        setEventTitle("");
        setEventDescription("");
    };

    const saveEvent = async (e) => {
        if (e) e.preventDefault();
        if (!eventTitle.trim()) {
            toast.error(t("calendar.eventTitleRequired"));
            return;
        }
        setEventSaving(true);
        try {
            if (editingEvent) {
                const updated = await put(`/calendar-events/${editingEvent.id}`, {
                    date: selectedIso,
                    title: eventTitle.trim(),
                    description: eventDescription.trim() || null,
                });
                setEvents((prev) => prev.map((ev) => (ev.id === editingEvent.id ? (updated && updated.id ? updated : {...ev, title: eventTitle.trim(), description: eventDescription.trim()}) : ev)));
                toast.success(t("calendar.eventUpdated"));
            } else {
                const created = await post("/calendar-events", {
                    date: selectedIso,
                    title: eventTitle.trim(),
                    description: eventDescription.trim() || undefined,
                });
                if (created && created.id) setEvents((prev) => [...prev, created]);
                else await fetchEvents();
                toast.success(t("calendar.eventAdded"));
            }
            closeEventForm();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally {
            setEventSaving(false);
        }
    };

    const deleteEvent = async (ev) => {
        try {
            await del(`/calendar-events/${ev.id}`);
            setEvents((prev) => prev.filter((x) => x.id !== ev.id));
            if (editingEvent && editingEvent.id === ev.id) closeEventForm();
            toast.success(t("calendar.eventDeleted"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const today = todayJdn();
    const dim = daysInMonth(system, view.year, view.month);
    const offset = monthFirstWeekdayOffset(system, view.year, view.month);
    // Grid cells (v3.0.23): adjacent-month days are real clickable
    // cells (AutoDS parity) instead of blank placeholders. Leading
    // cells come from the previous month, trailing cells from the next,
    // padded to whole weeks.
    const prevMonth = view.month === 1 ? {year: view.year - 1, month: 12} : {year: view.year, month: view.month - 1};
    const nextMonth = view.month === 12 ? {year: view.year + 1, month: 1} : {year: view.year, month: view.month + 1};
    const prevDim = daysInMonth(system, prevMonth.year, prevMonth.month);
    const cells = [];
    for (let i = 0; i < offset; i++) {
        const day = prevDim - offset + 1 + i;
        cells.push({day, year: prevMonth.year, month: prevMonth.month, inMonth: false});
    }
    for (let d = 1; d <= dim; d++) {
        cells.push({day: d, year: view.year, month: view.month, inMonth: true});
    }
    let nextDay = 1;
    while (cells.length % 7 !== 0) {
        cells.push({day: nextDay++, year: nextMonth.year, month: nextMonth.month, inMonth: false});
    }
    const selectedOccasions = occasionsForJdn(selectedJdn, (s, j) => fromJdn(s, j));
    const monthTitle = `${t(`calendar.month.${system}.${view.month}`)} ${localizeDigits(view.year, lang)}`;

    const renderDayLine = (s) => {
        const p = fromJdn(s, selectedJdn);
        return `${localizeDigits(p.day, lang)} ${t(`calendar.month.${s}.${p.month}`)} ${localizeDigits(p.year, lang)}`;
    };

    return (
        <div className="calendar-popover" ref={wrapRef}>
            <button
                type="button"
                className="calendar-btn"
                ref={btnRef}
                data-testid="calendar-button"
                aria-label={t("calendar.title")}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
            >
                <Calendar size={20} />
            </button>
            {panelVisible && !eventFormOpen && createPortal(
                <div className={`calendar-panel${panelClosing ? " dropdown-closing" : ""}`} role="dialog" aria-label={t("calendar.title")} ref={panelElRef} style={panelStyle || undefined} data-testid="calendar-popover">
                    <div className="calendar-panel-head">
                        <strong>{t("calendar.title")}</strong>
                        <div className="calendar-nav">
                            <button type="button" className="calendar-nav-btn" aria-label={t("calendar.prevMonth")} onClick={() => stepMonth(-1)}>
                                <ChevronRight size={18} />
                            </button>
                            <span className="calendar-month-title">{monthTitle}</span>
                            <button type="button" className="calendar-nav-btn" aria-label={t("calendar.nextMonth")} onClick={() => stepMonth(1)}>
                                <ChevronLeft size={18} />
                            </button>
                            <button type="button" className="calendar-today-btn" title={t("calendar.backToToday")} aria-label={t("calendar.backToToday")} onClick={backToToday} data-testid="calendar-today">
                                <RotateCcw size={15} />
                                <span>{t("calendar.today")}</span>
                            </button>
                        </div>
                    </div>
                    <div className="calendar-systems" role="group" aria-label={t("calendar.title")}>
                        {CALENDAR_SYSTEMS.map((s) => (
                            <button
                                key={s}
                                type="button"
                                className={system === s ? "calendar-system-btn active" : "calendar-system-btn"}
                                aria-pressed={system === s}
                                data-testid={`calendar-system-${s}`}
                                onClick={() => switchSystem(s)}
                            >
                                {t(`calendar.system.${s}`)}
                            </button>
                        ))}
                    </div>
                    <div className="calendar-weekdays" aria-hidden="true">
                        {["sat", "sun", "mon", "tue", "wed", "thu", "fri"].map((w) => (
                            <span key={w} className="calendar-weekday">{t(`calendar.weekday.${w}`)}</span>
                        ))}
                    </div>
                    <div className="calendar-grid" role="grid" aria-label={monthTitle}>
                        {cells.map((cell) => {
                            const jdn = toJdn(system, {year: cell.year, month: cell.month, day: cell.day});
                            const isToday = jdn === today;
                            const isSelected = jdn === selectedJdn;
                            const occasion = hasOccasion(jdn, (s, j) => fromJdn(s, j));
                            const hasCustom = (eventsByDate[gregorianIso(jdn)] || []).length > 0;
                            const cellParts = fromJdn(system, jdn);
                            const cellLabel = `${localizeDigits(cellParts.day, lang)} ${t(`calendar.month.${system}.${cellParts.month}`)} ${localizeDigits(cellParts.year, lang)}`;
                            return (
                                <button
                                    key={jdn}
                                    type="button"
                                    role="gridcell"
                                    aria-label={cellLabel}
                                    data-testid={`calendar-day-${gregorianIso(jdn)}`}
                                    className={`calendar-day${cell.inMonth ? "" : " out-month"}${isToday ? " today" : ""}${isSelected ? " selected" : ""}${occasion ? " has-occasion" : ""}${hasCustom ? " has-custom-event" : ""}`}
                                    onClick={() => selectCell(jdn, cell.inMonth, {year: cell.year, month: cell.month})}
                                >
                                    <span>{localizeDigits(cell.day, lang)}</span>
                                    {occasion && <span className="calendar-occasion-dot" aria-hidden="true" />}
                                    {hasCustom && <span className="calendar-custom-dot" aria-hidden="true" />}
                                </button>
                            );
                        })}
                    </div>
                    <div className="calendar-selected">
                        <div className="calendar-selected-title">{t("calendar.selectedDay")}</div>
                        {CALENDAR_SYSTEMS.map((s) => (
                            <div key={s} className="calendar-selected-line">
                                <span className="calendar-selected-system">{t(`calendar.system.${s}`)}</span>
                                <span>{renderDayLine(s)}</span>
                            </div>
                        ))}
                        <div className="calendar-occasions-title">{t("calendar.occasions")}</div>
                        {selectedOccasions.length === 0 && selectedEvents.length === 0 ? (
                            <p className="calendar-no-occasions">{t("calendar.noOccasions")}</p>
                        ) : (
                            <ul className="calendar-occasions-list">
                                {selectedOccasions.map((key) => (
                                    <li key={key}>{t(`calendar.occasion.${key}`)}</li>
                                ))}
                                {selectedEvents.map((ev) => (
                                    <li key={`custom-${ev.id}`} className="calendar-custom-event" data-testid={`calendar-event-${ev.id}`}>
                                        <span className="calendar-custom-event-text">
                                            <span className="calendar-custom-event-title">{ev.title}</span>
                                            {ev.description ? <span className="calendar-custom-event-desc">{ev.description}</span> : null}
                                        </span>
                                        <span className="calendar-custom-event-actions">
                                            <button type="button" className="calendar-mini-btn" aria-label={t("calendar.editEvent")} title={t("calendar.editEvent")} onClick={() => openEditEvent(ev)}>
                                                <Pencil size={13} />
                                            </button>
                                            <button type="button" className="calendar-mini-btn calendar-mini-btn-danger" aria-label={t("calendar.deleteEvent")} title={t("calendar.deleteEvent")} onClick={() => deleteEvent(ev)}>
                                                <Trash2 size={13} />
                                            </button>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {!eventsFailed && (
                            <button type="button" className="calendar-add-event-btn" onClick={openAddEvent} data-testid="calendar-add-event">
                                <Plus size={14} />
                                <span>{t("calendar.addEvent")}</span>
                            </button>
                        )}
                    </div>
                    <div className="calendar-converter">
                        <div className="calendar-converter-title">{t("calendar.converter")}</div>
                        <div className="calendar-converter-row">
                            <label className="calendar-converter-label">{t("calendar.convertFrom")}</label>
                            <div className="calendar-systems calendar-converter-systems" role="group" aria-label={t("calendar.convertFrom")}>
                                {CALENDAR_SYSTEMS.map((s) => (
                                    <button
                                        key={s}
                                        type="button"
                                        className={convFrom === s ? "calendar-system-btn active" : "calendar-system-btn"}
                                        aria-pressed={convFrom === s}
                                        data-testid={`calendar-converter-source-${s}`}
                                        // Switching the source system starts
                                        // a NEW conversion: the old input
                                        // belonged to the old system, and
                                        // re-interpreting it in the new one
                                        // (e.g. a Hijri date read as
                                        // Gregorian) would jump the grid to
                                        // a date the user never entered.
                                        onClick={() => { setConvFrom(s); clearConverter(); }}
                                    >
                                        {t(`calendar.system.${s}`)}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="calendar-converter-fields">
                            <label className="calendar-converter-field-label">
                                <span>{t("calendar.converterYear")}</span>
                                <input
                                    type="text"
                                    className="calendar-converter-field"
                                    placeholder="1405"
                                    aria-label={t("calendar.converterYear")}
                                    value={convYear}
                                    onChange={(e) => { setConvYear(e.target.value); setConvError(false); }}
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); doConvert(); } }}
                                    onFocus={(e) => e.currentTarget.scrollIntoView({block: "nearest"})}
                                    inputMode="numeric"
                                    data-testid="calendar-converter-year"
                                />
                            </label>
                            <label className="calendar-converter-field-label">
                                <span>{t("calendar.converterMonth")}</span>
                                <input
                                    type="text"
                                    className="calendar-converter-field"
                                    placeholder="9"
                                    aria-label={t("calendar.converterMonth")}
                                    value={convMonth}
                                    onChange={(e) => { setConvMonth(e.target.value); setConvError(false); }}
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); doConvert(); } }}
                                    onFocus={(e) => e.currentTarget.scrollIntoView({block: "nearest"})}
                                    inputMode="numeric"
                                    data-testid="calendar-converter-month"
                                />
                            </label>
                            <label className="calendar-converter-field-label">
                                <span>{t("calendar.converterDay")}</span>
                                <input
                                    type="text"
                                    className="calendar-converter-field"
                                    placeholder="9"
                                    aria-label={t("calendar.converterDay")}
                                    value={convDay}
                                    onChange={(e) => { setConvDay(e.target.value); setConvError(false); }}
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); doConvert(); } }}
                                    onFocus={(e) => e.currentTarget.scrollIntoView({block: "nearest"})}
                                    inputMode="numeric"
                                    data-testid="calendar-converter-day"
                                />
                            </label>
                            <button type="button" className="calendar-convert-btn" onClick={doConvert} data-testid="calendar-convert">
                                {t("calendar.convert")}
                            </button>
                        </div>
                        {convError && <p className="calendar-converter-error" role="alert" data-testid="calendar-converter-error">{t("calendar.invalidDate")}</p>}
                        {convResult && (
                            <div className="calendar-converter-result" ref={convResultRef}>
                                {convResult.map(({system: s, date}) => (
                                    <div key={s} className="calendar-selected-line">
                                        <span className="calendar-selected-system">{t(`calendar.system.${s}`)}</span>
                                        <span dir="ltr">{formatDateParts(date)}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>,
                document.body
            )}
            {/* Add/edit event form (v3.0.27): a CENTRED Modal, not the
                inline form inside the popover panel — the user's
                requirement is a centred popup modal, the same pattern
                as the Calendar Events page. The panel is gated on
                !eventFormOpen above, so while the modal is open the
                panel leaves the DOM. The Modal title carries the
                heading (the form's own head is dropped); the same
                data-testids are kept so the probe does not change. */}
            <Modal open={eventFormOpen} title={editingEvent ? t("calendar.editEvent") : t("calendar.addEvent")} onClose={closeEventForm}>
                <form className="calendar-event-form" onSubmit={saveEvent} data-testid="calendar-event-form">
                    <input
                        type="text"
                        className="calendar-event-input"
                        placeholder={t("calendar.eventTitle")}
                        aria-label={t("calendar.eventTitle")}
                        value={eventTitle}
                        onChange={(e) => setEventTitle(e.target.value)}
                        data-testid="calendar-event-title"
                        autoFocus
                    />
                    <textarea
                        className="calendar-event-input calendar-event-textarea"
                        placeholder={t("calendar.eventDescription")}
                        aria-label={t("calendar.eventDescription")}
                        value={eventDescription}
                        onChange={(e) => setEventDescription(e.target.value)}
                        data-testid="calendar-event-description"
                        rows={2}
                    />
                    <div className="calendar-event-form-actions">
                        <button type="button" className="btn-ghost" onClick={closeEventForm}>{t("common.cancel")}</button>
                        <button type="submit" disabled={eventSaving} data-testid="calendar-event-save">{t("calendar.saveEvent")}</button>
                    </div>
                </form>
            </Modal>
        </div>
    );
}

export default CalendarPopover;
