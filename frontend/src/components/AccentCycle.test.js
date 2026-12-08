/**
 * AccentCycle tests (accent colour cycle only, user 2026-12-07).
 *
 * The component renders nothing; it only publishes
 * html[data-accent-cycle] while mounted. Uses react-dom/client +
 * act, like DatePicker.test.js (the repo has no @testing-library).
 */
import React, {act} from "react";
import {createRoot} from "react-dom/client";
import {AccentCycle} from "./AccentCycle";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("AccentCycle", () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        delete document.documentElement.dataset.accentCycle;
    });

    test("publishes html[data-accent-cycle] while mounted", () => {
        act(() => {
            root.render(<AccentCycle />);
        });
        expect(document.documentElement.dataset.accentCycle).toBe("on");
        expect(document.documentElement.getAttribute("data-accent-cycle")).toBe("on");
    });

    test("removes the attribute on unmount", () => {
        act(() => {
            root.render(<AccentCycle />);
        });
        act(() => {
            root.unmount();
        });
        expect(document.documentElement.hasAttribute("data-accent-cycle")).toBe(false);
    });
});
