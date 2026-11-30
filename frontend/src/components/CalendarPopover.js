import React, {useState, useEffect, useCallback, useRef} from "react";
import {createPortal} from "react-dom";
import {Calendar, ChevronLeft, ChevronRight, RotateCcw} from "lucide-react";
import {get, put} from "../utils/api";
import {getCurrentUser} from "../utils/auth";
import {useLanguage} from "../i18n";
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
    parseDateInput,
    formatDateParts,
} from "../utils/calendar";
import {occasionsForJdn, hasOccasion} from "../utils/calendarOccasions";
import "./CalendarPopover.css";

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
function localizeDigits(text, lang) {
    if (lang !== "fa") return String(text);
    return String(text).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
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
 * GET/PUT that persists the chosen system per admin.
 */
function CalendarPopover() {
    const {t, lang} = useLanguage();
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
    const [convInput, setConvInput] = useState("");
    const [convResult, setConvResult] = useState(null);
    const [convError, setConvError] = useState(false);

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
    useEffect(() => {
        if (!open) return;
        const place = () => {
            const btn = btnRef.current;
            if (!btn) return;
            const r = btn.getBoundingClientRect();
            const width = Math.min(360, window.innerWidth - 16);
            const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
            setPanelStyle({left: `${left}px`, top: `${r.bottom + 8}px`, width: `${width}px`});
        };
        place();
        window.addEventListener("resize", place);
        return () => window.removeEventListener("resize", place);
    }, [open]);

    useDismissOnOutsideOrEscape([wrapRef, panelElRef], () => setOpen(false), {enabled: open});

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

    const runConverter = useCallback((fromSystem, text) => {
        setConvInput(text);
        const trimmed = String(text).trim();
        if (!trimmed) {
            setConvResult(null);
            setConvError(false);
            return;
        }
        const parsed = parseDateInput(trimmed);
        if (!parsed || !isValidDate(fromSystem, parsed.year, parsed.month, parsed.day)) {
            setConvResult(null);
            setConvError(true);
            return;
        }
        const jdn = toJdn(fromSystem, parsed);
        const others = CALENDAR_SYSTEMS.filter((s) => s !== fromSystem).map((s) => ({system: s, date: fromJdn(s, jdn)}));
        setConvResult(others);
        setConvError(false);
        // The grid jumps to the converted date (and selects it).
        setSelectedJdn(jdn);
        setView(fromJdn(system, jdn));
    }, [system]);

    const today = todayJdn();
    const dim = daysInMonth(system, view.year, view.month);
    const offset = monthFirstWeekdayOffset(system, view.year, view.month);
    const cells = [];
    for (let i = 0; i < offset; i++) cells.push(null);
    for (let d = 1; d <= dim; d++) cells.push(d);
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
                aria-label={t("calendar.title")}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
            >
                <Calendar size={20} />
            </button>
            {panelVisible && createPortal(
                <div className={`calendar-panel${panelClosing ? " dropdown-closing" : ""}`} role="dialog" aria-label={t("calendar.title")} ref={panelElRef} style={panelStyle || undefined}>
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
                            <button type="button" className="calendar-today-btn" title={t("calendar.backToToday")} aria-label={t("calendar.backToToday")} onClick={backToToday}>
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
                        {cells.map((day, i) => {
                            if (day === null) return <span key={`blank-${i}`} className="calendar-cell-blank" />;
                            const jdn = toJdn(system, {year: view.year, month: view.month, day});
                            const isToday = jdn === today;
                            const isSelected = jdn === selectedJdn;
                            const occasion = hasOccasion(jdn, (s, j) => fromJdn(s, j));
                            const cellParts = fromJdn(system, jdn);
                            const cellLabel = `${localizeDigits(cellParts.day, lang)} ${t(`calendar.month.${system}.${cellParts.month}`)} ${localizeDigits(cellParts.year, lang)}`;
                            return (
                                <button
                                    key={day}
                                    type="button"
                                    role="gridcell"
                                    aria-label={cellLabel}
                                    className={`calendar-day${isToday ? " today" : ""}${isSelected ? " selected" : ""}${occasion ? " has-occasion" : ""}`}
                                    onClick={() => setSelectedJdn(jdn)}
                                >
                                    <span>{localizeDigits(day, lang)}</span>
                                    {occasion && <span className="calendar-occasion-dot" aria-hidden="true" />}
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
                        {selectedOccasions.length === 0 ? (
                            <p className="calendar-no-occasions">{t("calendar.noOccasions")}</p>
                        ) : (
                            <ul className="calendar-occasions-list">
                                {selectedOccasions.map((key) => (
                                    <li key={key}>{t(`calendar.occasion.${key}`)}</li>
                                ))}
                            </ul>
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
                                        // Switching the source system starts
                                        // a NEW conversion: the old input
                                        // belonged to the old system, and
                                        // re-interpreting it in the new one
                                        // (e.g. a Hijri date read as
                                        // Gregorian) would jump the grid to
                                        // a date the user never entered.
                                        onClick={() => { setConvFrom(s); setConvInput(""); setConvResult(null); setConvError(false); }}
                                    >
                                        {t(`calendar.system.${s}`)}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <input
                            type="text"
                            className={`calendar-converter-input${convError ? " invalid" : ""}`}
                            placeholder={t("calendar.enterDate")}
                            aria-label={t("calendar.enterDate")}
                            value={convInput}
                            onChange={(e) => runConverter(convFrom, e.target.value)}
                            inputMode="numeric"
                        />
                        {convError && <p className="calendar-converter-error" role="alert">{t("calendar.invalidDate")}</p>}
                        {convResult && (
                            <div className="calendar-converter-result">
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
        </div>
    );
}

export default CalendarPopover;
