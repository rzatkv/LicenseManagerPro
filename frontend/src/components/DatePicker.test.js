/**
 * DatePicker tests (universal date-picker round, Agent 1).
 *
 * Pattern: the repo has no @testing-library — tests use react-dom/client
 * + act (the CRA / react-scripts Jest setup) with native event
 * dispatch, exactly like the app's own code paths (portal into
 * document.body, document mousedown/keydown dismiss).
 *
 * Anchor dates (Intl-verified, see scripts/check-calendar-offline.mjs):
 * 2026-12-03 Gregorian = 1405-09-12 Jalali = 1448-06-23 Hijri.
 */
import React, {act} from "react";
import {createRoot} from "react-dom/client";
import fs from "fs";
import path from "path";
import DatePicker from "./DatePicker";
import {LanguageProvider} from "../i18n";

// Manual createRoot usage needs the act environment flag (react-scripts
// sets it only for its own test setup).
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ANCHOR_ISO = "2026-12-03";

function localTodayIso() {
    const n = new Date();
    const p = (v) => String(v).padStart(2, "0");
    return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

function renderPicker(props = {}) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onChange = jest.fn();
    let root;
    act(() => {
        root = createRoot(container);
        root.render(
            <LanguageProvider>
                <DatePicker value="" onChange={onChange} testId="dp" {...props} />
            </LanguageProvider>
        );
    });
    return {container, root, onChange};
}

function unmountPicker({container, root}) {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
}

const q = (sel) => document.querySelector(sel);
const inputEl = (c) => c.querySelector('[data-testid="dp-input"]');

function click(el) {
    act(() => {
        el.dispatchEvent(new MouseEvent("click", {bubbles: true}));
    });
}

function typeText(el, value) {
    act(() => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(el, value);
        el.dispatchEvent(new Event("input", {bubbles: true}));
    });
}

function keyDown(el, key) {
    act(() => {
        el.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
    });
}

async function waitForClose() {
    // useAnimatedOpen keeps the panel mounted 200ms for its exit
    // animation; wait past it with real timers.
    await act(async () => {
        await new Promise((r) => setTimeout(r, 250));
    });
}

function openPopup(c) {
    click(c.querySelector('[data-testid="dp-toggle"]'));
    expect(q('[data-testid="dp-popup"]')).not.toBeNull();
}

beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("lmp-lang", "fa");
    window.localStorage.setItem("lmp-calendar", "jalali");
    // jsdom ships a matchMedia that returns undefined for any query,
    // which crashes useAnimatedOpen — always stub it.
    window.matchMedia = jest.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
    }));
});

afterEach(() => {
    document.body.innerHTML = "";
});

describe("seeded display (AutoDS live-check lesson)", () => {
    test("seeded Gregorian value renders as Jalali on first render, no interaction", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        expect(inputEl(h.container).value).toBe("۱۴۰۵-۰۹-۱۲");
        unmountPicker(h);
    });

    test("seeded value renders as Gregorian when the display system is Gregorian", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "gregorian", lang: "fa"});
        expect(inputEl(h.container).value).toBe("۲۰۲۶-۱۲-۰۳");
        unmountPicker(h);
    });

    test("seeded value renders as Hijri when the display system is Hijri", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "hijri", lang: "fa"});
        expect(inputEl(h.container).value).toBe("۱۴۴۸-۰۶-۲۳");
        unmountPicker(h);
    });

    test("default initialSystem follows the saved display setting", () => {
        window.localStorage.setItem("lmp-calendar", "hijri");
        const h = renderPicker({value: ANCHOR_ISO, lang: "fa"});
        expect(inputEl(h.container).value).toBe("۱۴۴۸-۰۶-۲۳");
        unmountPicker(h);
    });

    // v3.0.35 (integration): the per-admin `calendar_system` fallback
    // key `lmp.calendar.system` wins over the site-wide `lmp-calendar`
    // when the caller passes no initialSystem — the wired inputs
    // (CalendarEvents, IPPanel) rely on this when the provider has not
    // hydrated yet, so a seeded value still renders in the admin's own
    // system on first render, never as raw Gregorian ISO.
    test("default initialSystem prefers lmp.calendar.system over the site-wide key", () => {
        window.localStorage.setItem("lmp.calendar.system", "gregorian");
        window.localStorage.setItem("lmp-calendar", "hijri");
        const h = renderPicker({value: ANCHOR_ISO, lang: "fa"});
        expect(inputEl(h.container).value).toBe("۲۰۲۶-۱۲-۰۳");
        unmountPicker(h);
    });
});

describe("popup months in all three systems", () => {
    test("anchor month renders correctly in Jalali, Gregorian and Hijri", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        expect(q('[data-testid="dp-title"]').textContent).toBe("آذر ۱۴۰۵");
        click(q('[data-testid="dp-system-gregorian"]'));
        expect(q('[data-testid="dp-title"]').textContent).toBe("دسامبر ۲۰۲۶");
        click(q('[data-testid="dp-system-hijri"]'));
        expect(q('[data-testid="dp-title"]').textContent).toBe("جمادی‌الثانی ۱۴۴۸");
        unmountPicker(h);
    });

    test("the system switch is local: it never persists the admin setting", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        click(q('[data-testid="dp-system-gregorian"]'));
        expect(window.localStorage.getItem("lmp-calendar")).toBe("jalali");
        unmountPicker(h);
    });
});

describe("picking and typing", () => {
    test("picking a Shamsi-grid day emits the right Gregorian ISO and closes", async () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        click(q('[data-testid="dp-day-2026-12-10"]'));
        expect(h.onChange).toHaveBeenCalledWith("2026-12-10");
        await waitForClose();
        expect(q('[data-testid="dp-popup"]')).toBeNull();
        unmountPicker(h);
    });

    test("typing Persian digits parses in the current (Jalali) system", () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        typeText(inputEl(h.container), "۱۴۰۵-۰۹-۱۲");
        keyDown(inputEl(h.container), "Enter");
        expect(h.onChange).toHaveBeenCalledWith(ANCHOR_ISO);
        unmountPicker(h);
    });

    test("typing Arabic digits parses", () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        typeText(inputEl(h.container), "١٤٠٥-٠٩-١٢");
        keyDown(inputEl(h.container), "Enter");
        expect(h.onChange).toHaveBeenCalledWith(ANCHOR_ISO);
        unmountPicker(h);
    });

    test("typing Latin digits with slashes parses", () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        typeText(inputEl(h.container), "1405/09/12");
        keyDown(inputEl(h.container), "Enter");
        expect(h.onChange).toHaveBeenCalledWith(ANCHOR_ISO);
        unmountPicker(h);
    });

    test("typing a Gregorian date while the grid is Gregorian emits it unchanged", () => {
        const h = renderPicker({value: "", initialSystem: "gregorian", lang: "fa"});
        typeText(inputEl(h.container), "2026-12-03");
        keyDown(inputEl(h.container), "Enter");
        expect(h.onChange).toHaveBeenCalledWith(ANCHOR_ISO);
        unmountPicker(h);
    });

    test("invalid input shows an inline error and emits nothing", () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        typeText(inputEl(h.container), "۱۴۰۵-۱۳-۴۰");
        keyDown(inputEl(h.container), "Enter");
        expect(q('[data-testid="dp-error"]')).not.toBeNull();
        expect(h.onChange).not.toHaveBeenCalled();
        unmountPicker(h);
    });

    test("an impossible Jalali day (Azar has 30 days) errors", () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        typeText(inputEl(h.container), "1405-09-31");
        keyDown(inputEl(h.container), "Enter");
        expect(q('[data-testid="dp-error"]')).not.toBeNull();
        expect(h.onChange).not.toHaveBeenCalled();
        unmountPicker(h);
    });

    test("clearing emits an empty string", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        click(h.container.querySelector('[data-testid="dp-clear"]'));
        expect(h.onChange).toHaveBeenCalledWith("");
        unmountPicker(h);
    });

    test("back-to-today selects today and closes", async () => {
        const h = renderPicker({value: "", initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        click(q('[data-testid="dp-today"]'));
        expect(h.onChange).toHaveBeenCalledWith(localTodayIso());
        await waitForClose();
        expect(q('[data-testid="dp-popup"]')).toBeNull();
        unmountPicker(h);
    });
});

describe("dismissal", () => {
    test("Escape closes the popup", async () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        act(() => {
            document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
        });
        await waitForClose();
        expect(q('[data-testid="dp-popup"]')).toBeNull();
        expect(h.onChange).not.toHaveBeenCalled();
        unmountPicker(h);
    });

    test("outside mousedown closes the popup", async () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        act(() => {
            document.dispatchEvent(new MouseEvent("mousedown", {bubbles: true}));
        });
        await waitForClose();
        expect(q('[data-testid="dp-popup"]')).toBeNull();
        unmountPicker(h);
    });
});

describe("min/max bounds", () => {
    test("days outside the range are disabled and emit nothing on click", () => {
        const h = renderPicker({
            value: "2026-12-10", initialSystem: "gregorian", lang: "fa",
            min: "2026-12-05", max: "2026-12-20",
        });
        openPopup(h.container);
        const out = q('[data-testid="dp-day-2026-12-03"]');
        expect(out.disabled).toBe(true);
        click(out);
        expect(h.onChange).not.toHaveBeenCalled();
        unmountPicker(h);
    });

    test("typing a date outside the range errors and emits nothing", () => {
        const h = renderPicker({
            value: "", initialSystem: "gregorian", lang: "fa",
            min: "2026-12-05", max: "2026-12-20",
        });
        typeText(inputEl(h.container), "2026-12-01");
        keyDown(inputEl(h.container), "Enter");
        expect(q('[data-testid="dp-error"]')).not.toBeNull();
        expect(h.onChange).not.toHaveBeenCalled();
        unmountPicker(h);
    });
});

describe("month/year jump (Reza 2026-12-15)", () => {
    test("year then month jump reaches Shamsi 1370 Mehr in 3 clicks", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "jalali", lang: "fa"});
        openPopup(h.container);
        click(q('[data-testid="dp-year-btn"]'));
        expect(q('[data-testid="dp-year-1370"]')).not.toBeNull();
        click(q('[data-testid="dp-year-1370"]'));
        // Year pick lands on the month grid.
        expect(q('[data-testid="dp-month-7"]')).not.toBeNull();
        click(q('[data-testid="dp-month-7"]'));
        expect(q('[data-testid="dp-title"]').textContent).toBe("مهر ۱۳۷۰");
        // 1370-07-01 Jalali = 1991-09-23 Gregorian.
        click(q('[data-testid="dp-day-1991-09-23"]'));
        expect(h.onChange).toHaveBeenCalledWith("1991-09-23");
        unmountPicker(h);
    });

    test("month button jumps within the viewed year, all systems", () => {
        const h = renderPicker({value: ANCHOR_ISO, initialSystem: "gregorian", lang: "en"});
        openPopup(h.container);
        click(q('[data-testid="dp-month-btn"]'));
        click(q('[data-testid="dp-month-1"]'));
        expect(q('[data-testid="dp-title"]').textContent).toBe("ژانویه 2026");
        click(q('[data-testid="dp-system-hijri"]'));
        click(q('[data-testid="dp-year-btn"]'));
        click(q('[data-testid="dp-year-1400"]'));
        click(q('[data-testid="dp-month-9"]'));
        expect(q('[data-testid="dp-title"]').textContent).toContain("1400");
        unmountPicker(h);
    });
});

describe("z-index above modals (AutoDS lesson)", () => {
    test("popup z-index is above the modal backdrop (900) and toasts (1000)", () => {
        const css = fs.readFileSync(path.join(__dirname, "DatePicker.css"), "utf8");
        const m = /\.date-picker-popup\s*\{[^}]*z-index:\s*(\d+)/s.exec(css);
        expect(m).not.toBeNull();
        expect(Number(m[1])).toBeGreaterThan(1000);
        const indexCss = fs.readFileSync(path.join(__dirname, "..", "index.css"), "utf8");
        expect(/\.modal-backdrop\s*\{[^}]*z-index:\s*900/s.test(indexCss)).toBe(true);
        expect(/\.toast-container\s*\{[^}]*z-index:\s*1000/s.test(indexCss)).toBe(true);
    });
});
