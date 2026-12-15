"use client";
import React, {useState, useEffect, useRef, useMemo, useCallback} from "react";
import {createPortal} from "react-dom";
import {Calendar as CalendarIcon, ChevronLeft, ChevronRight, RotateCcw, X} from "lucide-react";
import {useLanguage} from "../i18n";
import {useAnimatedOpen} from "../utils/useAnimatedOpen";
import {useDismissOnOutsideOrEscape} from "../utils/useDismiss";
import {
    CALENDAR_SYSTEMS,
    toJdn,
    fromJdn,
    daysInMonth,
    isValidSystem,
    monthFirstWeekdayOffset,
    todayJdn,
    gregorianToJdn,
    formatDateParts,
    parseTypedDate,
    parseGregorianIso,
    formatIsoInSystem,
    localizeDigits,
} from "../utils/calendar";
import "./DatePicker.css";

// The admin's SAVED display system, from the same localStorage key
// the Settings General tab writes ("lmp.calendar.system", values
// jalali|gregorian|hijri; the site-wide "lmp-calendar" is only the
// fallback for an admin who never picked one). This is only the
// DEFAULT for `initialSystem` when the caller passes none: Agent 3
// passes the admin's saved `calendar_system` in as `initialSystem` —
// the picker itself never reads or writes any preference and never
// fetches anything.
function readSavedSystem() {
    try {
        const saved = localStorage.getItem("lmp.calendar.system");
        if (isValidSystem(saved)) return saved;
        const site = localStorage.getItem("lmp-calendar");
        if (isValidSystem(site)) return site;
    } catch (e) { /* storage unavailable: Jalali default */ }
    return "jalali";
}

// A stored value may be a bare date ("2026-12-03") or a datetime
// ("2026-12-03T00:00:00Z") — the picker only ever cares about the day.
function isoDay(value) {
    if (typeof value !== "string") return "";
    const day = value.slice(0, 10);
    return parseGregorianIso(day) ? day : "";
}

const WEEKDAYS = ["sat", "sun", "mon", "tue", "wed", "thu", "fri"];

/**
 * Shared 3-system date picker (universal date-picker round) — the
 * picker for date INPUT fields. NOT the header calendar popover
 * (CalendarPopover.js): this one edits a value.
 *
 * Contract (AutoDS round conventions):
 * - `value` is a Gregorian ISO day ("YYYY-MM-DD") or "" — whatever the
 *   user enters in Shamsi/Gregorian/Hijri, `onChange` ALWAYS emits
 *   Gregorian ISO, so the DB stores Gregorian. Clearing emits "".
 * - The popup's Shamsi/Gregorian/Hijri switch is LOCAL: it changes
 *   only this picker's grid and input text, and NEVER persists the
 *   admin's display setting (no localStorage write, no PUT).
 * - The input text is ALWAYS formatted through the display-system
 *   formatter (formatIsoInSystem, in the current `system`), including
 *   when `value` is set programmatically / seeded and the user has not
 *   interacted yet — a seeded value must never render as raw Gregorian
 *   ISO on first render (AutoDS parent-live-check lesson). The text is
 *   derived from `value` + `system` on every render path, never stored
 *   once and left stale.
 * - Conversions are fully OFFLINE (utils/calendar.js, JDN engine) —
 *   no network of any kind.
 * - Typing accepts Persian/Arabic digits; an invalid date shows an
 *   inline error and emits NOTHING. `min`/`max` are inclusive
 *   Gregorian ISO bounds: out-of-range days are disabled and typed
 *   out-of-range dates error the same way.
 * - The popup is portaled to document.body and renders ABOVE any
 *   modal (z-index 1100 in DatePicker.css — the modal backdrop is 900
 *   and toasts are 1000 in index.css; the AutoDS round found a popup
 *   rendering UNDER modals at z-index 300, do not repeat it).
 *
 * Props:
 *   value: string (Gregorian ISO "YYYY-MM-DD" | "").
 *   onChange: (iso: string) => void — ALWAYS Gregorian ISO (or "").
 *   lang: UI language for digits/month names (falls back to context).
 *   id?, testId? (default "date-picker"), ariaLabel?, placeholder?,
 *   disabled?, min?, max? (inclusive, Gregorian ISO),
 *   initialSystem? (default: the admin's saved display system).
 */
function DatePicker({
    value = "",
    onChange,
    lang,
    id,
    testId = "date-picker",
    ariaLabel,
    placeholder,
    disabled = false,
    min,
    max,
    initialSystem,
}) {
    const {t, lang: ctxLang} = useLanguage();
    const uiLang = lang || ctxLang;
    const [system, setSystem] = useState(() =>
        isValidSystem(initialSystem) ? initialSystem : readSavedSystem()
    );
    const [open, setOpen] = useState(false);
    // Popup sub-view: day grid, month jump grid, or year jump list
    // (Reza 2026-12-15: arrows alone made birth dates decades away
    // unreachable — month/year in the title are clickable jumps).
    const [mode, setMode] = useState("days");
    const yearsRef = useRef(null);
    const {visible: panelVisible, closing: panelClosing} = useAnimatedOpen(open);
    const [error, setError] = useState(false);
    const wrapRef = useRef(null);
    const panelRef = useRef(null);
    const inputRef = useRef(null);
    const [panelStyle, setPanelStyle] = useState(null);

    // The stored day (Gregorian) behind the current value, or null.
    const valueDay = isoDay(value);
    const selectedJdn = useMemo(() => {
        if (!valueDay) return null;
        const g = parseGregorianIso(valueDay);
        return g ? gregorianToJdn(g) : null;
    }, [valueDay]);

    // Viewed month in the current system, seeded from the selected day
    // (or today when empty) — re-anchored whenever the popup opens.
    const [view, setView] = useState(() => {
        const anchor = selectedJdn != null ? selectedJdn : todayJdn();
        const p = fromJdn(system, anchor);
        return {year: p.year, month: p.month};
    });

    // If the caller passes a NEW initialSystem (e.g. the admin changed
    // the display setting in Settings), follow it — a local switch
    // inside the popup does not touch initialSystem, so the two never
    // fight. The grid re-anchors on the selected day / today.
    const prevInitialRef = useRef(initialSystem);
    useEffect(() => {
        if (initialSystem === prevInitialRef.current) return;
        prevInitialRef.current = initialSystem;
        if (!isValidSystem(initialSystem)) return;
        const anchor = selectedJdn != null ? selectedJdn : todayJdn();
        setSystem(initialSystem);
        setView(fromJdn(initialSystem, anchor));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [initialSystem]);

    // ---- displayed text: ALWAYS derived from value + system --------
    // `text` is the only editable copy, and it is re-derived whenever
    // the stored value or the display system changes while the user is
    // not typing — so a seeded/programmatic value renders in the
    // display system on the FIRST render, and a system switch
    // re-renders the same stored day in the new system.
    const displayText = valueDay ? formatIsoInSystem(valueDay, system, uiLang) : "";
    const [text, setText] = useState(displayText);
    useEffect(() => {
        if (document.activeElement !== inputRef.current) setText(displayText);
    }, [displayText]);

    const minJdn = useMemo(() => {
        const d = parseGregorianIso(min || "");
        return d ? gregorianToJdn(d) : null;
    }, [min]);
    const maxJdn = useMemo(() => {
        const d = parseGregorianIso(max || "");
        return d ? gregorianToJdn(d) : null;
    }, [max]);
    const inRange = useCallback((jdn) => {
        if (minJdn != null && jdn < minJdn) return false;
        if (maxJdn != null && jdn > maxJdn) return false;
        return true;
    }, [minJdn, maxJdn]);

    const anchorView = useCallback((jdn, sys) => {
        const p = fromJdn(sys, jdn);
        setView({year: p.year, month: p.month});
    }, []);

    const openPopup = useCallback(() => {
        if (disabled) return;
        anchorView(selectedJdn != null ? selectedJdn : todayJdn(), system);
        setMode("days");
        setOpen(true);
    }, [disabled, selectedJdn, system, anchorView]);

    const closePopup = useCallback(() => {
        setOpen(false);
        setMode("days");
        // A half-typed invalid value never sticks: closing reverts the
        // text to the stored value and clears the error.
        if (error) {
            setError(false);
            setText(displayText);
        }
    }, [error, displayText]);

    useDismissOnOutsideOrEscape([wrapRef, panelRef], closePopup, {enabled: open});

    // Clamp the portaled panel inside the viewport (same pattern as
    // the notifications bell / calendar popover, but the picker also
    // flips ABOVE the field when there is no room below — it is often
    // used inside modals near the bottom of the screen).
    useEffect(() => {
        if (!open) return;
        const place = () => {
            const wrap = wrapRef.current;
            if (!wrap) return;
            const r = wrap.getBoundingClientRect();
            const width = Math.min(320, window.innerWidth - 16);
            const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
            const vv = window.visualViewport;
            const viewTop = vv ? vv.offsetTop : 0;
            const viewH = vv ? vv.height : window.innerHeight;
            const height = 360;
            let top = r.bottom + 6;
            let maxHeight = Math.max(240, viewH - (top - viewTop) - 8);
            if (top + 320 > viewTop + viewH && r.top - height - 6 > viewTop + 8) {
                top = Math.max(viewTop + 8, r.top - height - 6);
                maxHeight = Math.max(240, r.top - viewTop - 14);
            }
            setPanelStyle({left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${maxHeight}px`});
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

    // ---- commit typed text ------------------------------------------
    // Valid -> emit Gregorian ISO (and reformat the text in the current
    // system). Empty -> emit "". Invalid / out-of-range -> inline error,
    // emit NOTHING.
    const commit = useCallback((raw) => {
        const trimmed = String(raw || "").trim();
        if (!trimmed) {
            setError(false);
            setText("");
            if (valueDay) onChange("");
            return true;
        }
        const iso = parseTypedDate(trimmed, system);
        if (!iso) {
            setError(true);
            return false;
        }
        const jdn = gregorianToJdn(parseGregorianIso(iso));
        if (!inRange(jdn)) {
            setError(true);
            return false;
        }
        setError(false);
        anchorView(jdn, system);
        if (iso !== valueDay) onChange(iso);
        setText(formatIsoInSystem(iso, system, uiLang));
        return true;
    }, [system, valueDay, onChange, inRange, anchorView, uiLang]);

    const selectDay = useCallback((jdn) => {
        if (!inRange(jdn)) return;
        const iso = formatDateParts(fromJdn("gregorian", jdn));
        setError(false);
        if (iso !== valueDay) onChange(iso);
        setText(formatIsoInSystem(iso, system, uiLang));
        setMode("days");
        setOpen(false);
    }, [inRange, valueDay, onChange, system, uiLang]);

    const switchSystem = useCallback((next) => {
        if (!isValidSystem(next) || next === system) return;
        // LOCAL ONLY — deliberately no localStorage write and no PUT:
        // this switch must never persist the admin's display setting.
        const anchor = selectedJdn != null ? selectedJdn : todayJdn();
        setSystem(next);
        setMode("days");
        setView(fromJdn(next, anchor));
    }, [system, selectedJdn]);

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
        // Selects today AND closes (spec).
        selectDay(todayJdn());
    }, [selectDay]);

    const clear = useCallback(() => {
        setError(false);
        setText("");
        if (valueDay) onChange("");
        if (inputRef.current) inputRef.current.focus();
    }, [valueDay, onChange]);

    // ---- month grid (Saturday-first, adjacent-month days clickable,
    // exactly like the header popover) --------------------------------
    const today = todayJdn();
    const dim = daysInMonth(system, view.year, view.month);
    const offset = monthFirstWeekdayOffset(system, view.year, view.month);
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
    const monthTitle = `${t(`calendar.month.${system}.${view.month}`)} ${localizeDigits(view.year, uiLang)}`;
    const errorId = id ? `${id}-error` : undefined;

    // Year jump list: ±100 years around the current year in this
    // system (birth dates decades back in 2 taps), always including
    // the viewed year. Scrolls the viewed year into the middle.
    const currentYear = fromJdn(system, today).year;
    const yearFrom = Math.min(currentYear - 100, view.year);
    const yearTo = Math.max(currentYear + 100, view.year);
    const years = [];
    for (let y = yearFrom; y <= yearTo; y++) years.push(y);
    useEffect(() => {
        if (mode !== "years" || !yearsRef.current) return;
        const el = yearsRef.current.querySelector(
            `[data-year="${view.year}"]`);
        if (el && el.scrollIntoView) el.scrollIntoView({block: "center"});
    }, [mode, view.year]);

    return (
        <div className="date-picker" ref={wrapRef}>
            <div className={`date-picker-field${error ? " date-picker-field-error" : ""}`}>
                <input
                    ref={inputRef}
                    id={id}
                    type="text"
                    className="date-picker-input"
                    value={text}
                    placeholder={placeholder || t("calendar.selectDate")}
                    aria-label={ariaLabel || t("calendar.selectDate")}
                    aria-invalid={error}
                    aria-describedby={error ? errorId : undefined}
                    disabled={disabled}
                    inputMode="numeric"
                    autoComplete="off"
                    data-testid={`${testId}-input`}
                    onChange={(e) => { setText(e.target.value); if (error) setError(false); }}
                    onFocus={openPopup}
                    onBlur={() => commit(text)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            if (commit(text)) setOpen(false);
                        }
                    }}
                />
                {valueDay && !disabled && (
                    <button
                        type="button"
                        className="date-picker-clear"
                        aria-label={t("calendar.clearDate")}
                        title={t("calendar.clearDate")}
                        data-testid={`${testId}-clear`}
                        onClick={clear}
                    >
                        <X size={15} />
                    </button>
                )}
                <button
                    type="button"
                    className="date-picker-toggle"
                    aria-label={ariaLabel || t("calendar.openCalendar")}
                    aria-expanded={open}
                    disabled={disabled}
                    data-testid={`${testId}-toggle`}
                    onClick={() => { if (open) closePopup(); else openPopup(); }}
                >
                    <CalendarIcon size={18} />
                </button>
            </div>
            {error && (
                <p className="date-picker-error" role="alert" id={errorId} data-testid={`${testId}-error`}>
                    {t("calendar.invalidDate")}
                </p>
            )}
            {panelVisible && createPortal(
                <div
                    className={`date-picker-popup${panelClosing ? " dropdown-closing" : ""}`}
                    role="dialog"
                    aria-label={ariaLabel || t("calendar.selectDate")}
                    ref={panelRef}
                    style={panelStyle || undefined}
                    data-testid={`${testId}-popup`}
                >
                    <div className="date-picker-head">
                        <button type="button" className="date-picker-nav-btn" aria-label={t("calendar.prevMonth")} data-testid={`${testId}-prev`} onClick={() => stepMonth(-1)}>
                            <ChevronRight size={18} />
                        </button>
                        <span className="date-picker-title" data-testid={`${testId}-title`}>
                            <button
                                type="button"
                                className={`date-picker-title-btn${mode === "months" ? " active" : ""}`}
                                aria-label={t("calendar.selectMonth")}
                                aria-expanded={mode === "months"}
                                data-testid={`${testId}-month-btn`}
                                onClick={() => setMode(mode === "months" ? "days" : "months")}
                            >
                                {t(`calendar.month.${system}.${view.month}`)}
                            </button>
                            {" "}
                            <button
                                type="button"
                                className={`date-picker-title-btn${mode === "years" ? " active" : ""}`}
                                aria-label={t("calendar.selectYear")}
                                aria-expanded={mode === "years"}
                                data-testid={`${testId}-year-btn`}
                                onClick={() => setMode(mode === "years" ? "days" : "years")}
                            >
                                {localizeDigits(view.year, uiLang)}
                            </button>
                        </span>
                        <button type="button" className="date-picker-nav-btn" aria-label={t("calendar.nextMonth")} data-testid={`${testId}-next`} onClick={() => stepMonth(1)}>
                            <ChevronLeft size={18} />
                        </button>
                        <button type="button" className="date-picker-today-btn" title={t("calendar.backToToday")} aria-label={t("calendar.backToToday")} data-testid={`${testId}-today`} onClick={backToToday}>
                            <RotateCcw size={15} />
                            <span>{t("calendar.today")}</span>
                        </button>
                    </div>
                    <div className="date-picker-systems" role="group" aria-label={t("calendar.title")}>
                        {CALENDAR_SYSTEMS.map((s) => (
                            <button
                                key={s}
                                type="button"
                                className={system === s ? "date-picker-system-btn active" : "date-picker-system-btn"}
                                aria-pressed={system === s}
                                data-testid={`${testId}-system-${s}`}
                                onClick={() => switchSystem(s)}
                            >
                                {t(`calendar.system.${s}`)}
                            </button>
                        ))}
                    </div>
                    {mode === "months" && (
                        <div className="date-picker-months" role="grid"
                             aria-label={t("calendar.selectMonth")}>
                            {Array.from({length: 12}, (_, i) => i + 1).map((m) => (
                                <button
                                    key={m}
                                    type="button"
                                    role="gridcell"
                                    aria-pressed={m === view.month}
                                    data-testid={`${testId}-month-${m}`}
                                    className={`date-picker-month${m === view.month ? " selected" : ""}${m === fromJdn(system, today).month && view.year === currentYear ? " current" : ""}`}
                                    onClick={() => {
                                        setView((v) => ({...v, month: m}));
                                        setMode("days");
                                    }}
                                >
                                    {t(`calendar.month.${system}.${m}`)}
                                </button>
                            ))}
                        </div>
                    )}
                    {mode === "years" && (
                        <div className="date-picker-years" role="grid"
                             aria-label={t("calendar.selectYear")}
                             ref={yearsRef}>
                            {years.map((y) => (
                                <button
                                    key={y}
                                    type="button"
                                    role="gridcell"
                                    data-year={y}
                                    aria-pressed={y === view.year}
                                    data-testid={`${testId}-year-${y}`}
                                    className={`date-picker-year${y === view.year ? " selected" : ""}${y === currentYear ? " current" : ""}`}
                                    onClick={() => {
                                        setView((v) => ({...v, year: y}));
                                        setMode("months");
                                    }}
                                >
                                    {localizeDigits(y, uiLang)}
                                </button>
                            ))}
                        </div>
                    )}
                    {mode === "days" && (<>
                    <div className="date-picker-weekdays" aria-hidden="true">
                        {WEEKDAYS.map((w) => (
                            <span key={w} className="date-picker-weekday">{t(`calendar.weekday.${w}`)}</span>
                        ))}
                    </div>
                    <div className="date-picker-grid" role="grid" aria-label={monthTitle}>
                        {cells.map((cell) => {
                            const jdn = toJdn(system, {year: cell.year, month: cell.month, day: cell.day});
                            const isToday = jdn === today;
                            const isSelected = selectedJdn != null && jdn === selectedJdn;
                            const outOfRange = !inRange(jdn);
                            const iso = formatDateParts(fromJdn("gregorian", jdn));
                            const cellParts = fromJdn(system, jdn);
                            const cellLabel = `${localizeDigits(cellParts.day, uiLang)} ${t(`calendar.month.${system}.${cellParts.month}`)} ${localizeDigits(cellParts.year, uiLang)}`;
                            return (
                                <button
                                    key={jdn}
                                    type="button"
                                    role="gridcell"
                                    aria-label={cellLabel}
                                    aria-disabled={outOfRange}
                                    disabled={outOfRange}
                                    data-testid={`${testId}-day-${iso}`}
                                    className={`date-picker-day${cell.inMonth ? "" : " out-month"}${isToday ? " today" : ""}${isSelected ? " selected" : ""}`}
                                    onClick={() => selectDay(jdn)}
                                >
                                    <span>{localizeDigits(cell.day, uiLang)}</span>
                                </button>
                            );
                        })}
                    </div>
                    </>)}
                </div>,
                document.body
            )}
        </div>
    );
}

export default DatePicker;
