// Accent colour cycle ONLY (user, 2026-12-07 ~21:12, added to LMP
// 2026-12-08): the light, slow accent-colour drift — and ONLY this.
//
// What this is: the accent gradient itself (primary buttons, active
// nav/tabs/chips, chart and summary icon chips, progress fills,
// gradient text, wizard step buttons) slowly drifts in hue, ±16°
// over 24s, via hue-rotate — the same @keyframes accent-hue the old
// marks used. The drift is pure CSS (index.css, gated on
// html[data-accent-cycle]); this component only publishes that
// attribute and renders nothing.
//
// What this is NOT: no seasonal accent marks (no ::after marks, no
// data-season, no slot scheduler), no weather, no aurora blobs, no
// seasonal scene, no leaves. The background stays plain/static.
//
// FIXED ALWAYS-ON (user, 2026-12-07): this is NOT configurable by
// anyone. There is no settings UI, no toggle, no per-admin choice,
// no server/localStorage animation key — this component reads no
// setting and always runs. Reduced motion: the CSS disables the
// cycle entirely (index.css media query).
import { useEffect } from "react";

export function AccentCycle() {
    // Publish the cycle on <html> so the accent-hue CSS (index.css)
    // can use it as its gate.
    useEffect(() => {
        document.documentElement.dataset.accentCycle = "on";
        return () => {
            delete document.documentElement.dataset.accentCycle;
        };
    }, []);

    return null;
}

export default AccentCycle;
