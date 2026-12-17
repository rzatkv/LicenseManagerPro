// Client providers + first-paint gate (Next.js migration, 2026-12-13).
// Nesting order matches the old src/App.js exactly:
// ThemeProvider > AccentCycle > CalendarSystemProvider >
// LanguageProvider > ToastProvider.
//
// Mounted gate: the app reads browser-only state on first render
// (saved theme, UI language, per-user prefs, branding cache). The
// static-export prerender has none of that, so rendering the pages
// on the server would hydrate with the WRONG language/theme/branding
// and visibly swap after mount. Children therefore render only after
// mount; before that the page is a neutral, brand-free shell (the
// theme-init script has already painted the saved theme's
// background). This is the same first paint the CRA app had (an
// empty #root until the bundle loaded) — no regression, and no
// hydration mismatch.
"use client";
import {useState, useEffect} from "react";
import {AccentCycle} from "../components/AccentCycle";
import {ToastProvider} from "../components/Toast";
import {LanguageProvider} from "../i18n";
import {ThemeProvider} from "../theme";
import {CalendarSystemProvider} from "../calendarSystem";
import LoadingExperience, {hideBootSplash} from "../components/LoadingExperience";

export default function Providers({children}) {
    const [mounted, setMounted] = useState(false);
    useEffect(() => {
        setMounted(true);
        // The static boot splash (app/layout.js) covered the load
        // until now — fade it out over the mounted app.
        hideBootSplash();
    }, []);
    // v2.3: NEVER register the service worker. The old CRA worker kept
    // the previous bundle controlling the page across revisits, so
    // shipped fixes did not appear in the live render. Unregister any
    // worker a previous visit installed, on every load, so the demo
    // always serves fresh assets. Offline/PWA installability is
    // intentionally dropped in favour of freshness.
    useEffect(() => {
        if ("serviceWorker" in navigator) {
            navigator.serviceWorker
                .getRegistrations()
                .then((regs) => regs.forEach((r) => r.unregister()))
                .catch(() => {});
        }
    }, []);
    return (
        <ThemeProvider>
            <AccentCycle />
            <CalendarSystemProvider>
                <LanguageProvider>
                    <ToastProvider>
                        {mounted ? children : <div className="app-boot" aria-hidden="true" />}
                        {mounted && <LoadingExperience />}
                    </ToastProvider>
                </LanguageProvider>
            </CalendarSystemProvider>
        </ThemeProvider>
    );
}
