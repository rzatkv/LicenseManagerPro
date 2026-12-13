"use client";
// Accent colour cycle ONLY (user, 2026-12-07 ~21:12, added to LMP
// 2026-12-08; extended into the panel 2026-12-09 at the user's
// request — the same light slow cycle he sees on the login, now
// visibly present inside the panel too).
//
// What this is: the accent gradient itself (primary buttons, active
// nav/tabs/chips, chart icon chips, the large pastel summary cards,
// dashboard section-header icon chips, gradient text, progress fills,
// webhook bars, count badges, avatars, module pills, the topbar
// profile avatar, profile-page accent bar/icon, download buttons,
// the mobile bottom-nav active item + sliding pill, wizard step
// buttons) slowly drifts in hue, ±16° over 24s, via hue-rotate —
// the same @keyframes accent-hue the old marks used. The drift is
// pure CSS (index.css, gated on html[data-accent-cycle]); this
// component only publishes that attribute and renders nothing.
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
