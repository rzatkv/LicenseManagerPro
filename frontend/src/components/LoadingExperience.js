"use client";
// Branded loading experience (2026-12-17, Reza: «برای لودینگ هیچ
// انیمیشنی نیست؛ کاربر فکر می‌کنه هنگ کرده»). Three layers, so the
// site never looks frozen:
//   1. Boot splash — static markup in app/layout.js, painted with
//      the first HTML before any JS bundle arrives; Providers fades
//      it out after mount (see hideBootSplash below).
//   2. Route loader — this component: clicking any same-site link
//      (public pages AND panel menus) immediately shows the top
//      progress bar + floating branded pill until the pathname
//      actually changes.
//   3. Data loader — utils/api.js broadcasts in-flight request
//      counts; a request still running after 350ms shows the same
//      top bar (fast background polls never flash it).
// All motion is CSS transform/opacity and stops under
// prefers-reduced-motion (index.css, .lmp-* loading section).
import React, {useEffect, useRef, useState} from "react";
import {usePathname} from "next/navigation";
import {useLanguage} from "../i18n";
import {BRANDING_CHANGED_EVENT, readBrandingCache, resolveLogoUrl} from "../utils/branding";

export const API_LOADING_EVENT = "lmp:api-loading";

// Fade + remove the static boot splash once React has mounted.
// A short minimum display keeps a fast load from strobing the
// splash for a single frame; reduced-motion hides it at once.
export function hideBootSplash() {
    const el = document.getElementById("lmp-boot");
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = reduced ? 0 : Math.max(0, 600 - performance.now());
    window.setTimeout(() => {
        el.classList.add("lmp-boot--hide");
        window.setTimeout(() => el.remove(), reduced ? 0 : 500);
    }, wait);
}

// Branding-flash fix (2026-12-23): the loader logo comes from the
// branding cache only. With no cache (first visit) it stays
// NEUTRAL (null — ring + text, no logo) instead of flashing the
// factory logo; a Settings save (lmp:branding-changed) updates it
// live. Event fields that are present win over the cache —
// including blanks, so a cleared logo really clears — while
// absent fields keep the cached value.
function useLogo() {
    const [logo, setLogo] = useState(null);
    useEffect(() => {
        const update = (detail) => {
            const cache = readBrandingCache();
            if (!cache && !detail) {
                setLogo(null);
                return;
            }
            const pick = (key) => (detail && detail[key] !== undefined
                ? detail[key] : (cache || {})[key]);
            const dark = document.documentElement.dataset.theme === "dark";
            setLogo(resolveLogoUrl({
                logoUrl: pick("logoUrl"),
                logoUrlLight: pick("logoUrlLight"),
                logoUrlDark: pick("logoUrlDark"),
            }, dark));
        };
        update(null);
        const onBrandingChanged = (event) => update((event && event.detail) || {});
        window.addEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
        return () => window.removeEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
    }, []);
    return logo;
}

export default function LoadingExperience() {
    const pathname = usePathname();
    const {t} = useLanguage();
    const logo = useLogo();
    // "route" shows bar + pill; "data" shows the bar only.
    const [mode, setMode] = useState(null);
    const modeRef = useRef(null);
    const routeFromRef = useRef(null);
    const timersRef = useRef([]);
    const setModeBoth = (m) => { modeRef.current = m; setMode(m); };
    const later = (fn, ms) => { timersRef.current.push(window.setTimeout(fn, ms)); };

    // Route clicks: any same-origin anchor to a different path.
    useEffect(() => {
        const onClick = (e) => {
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const a = e.target.closest && e.target.closest("a[href]");
            if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
            let url;
            try { url = new URL(a.href, window.location.href); } catch { return; }
            if (url.origin !== window.location.origin) return;
            if (url.pathname === window.location.pathname) return; // hash / same page
            routeFromRef.current = window.location.pathname;
            setModeBoth("route");
            // Safety: never leave the pill up if navigation stalls.
            later(() => { if (modeRef.current === "route") setModeBoth(null); }, 15000);
        };
        document.addEventListener("click", onClick, true);
        return () => document.removeEventListener("click", onClick, true);
    }, []);

    // Pathname actually changed -> navigation finished.
    useEffect(() => {
        if (modeRef.current === "route" && routeFromRef.current && pathname !== routeFromRef.current) {
            routeFromRef.current = null;
            setModeBoth("done");
            later(() => { if (modeRef.current === "done") setModeBoth(null); }, 350);
        }
    }, [pathname]);

    // Data requests (utils/api.js in-flight counter).
    useEffect(() => {
        let showTimer = 0;
        const onApi = (e) => {
            const count = (e.detail && e.detail.count) || 0;
            if (count > 0) {
                window.clearTimeout(showTimer);
                showTimer = window.setTimeout(() => {
                    if (!modeRef.current) setModeBoth("data");
                }, 350);
            } else {
                window.clearTimeout(showTimer);
                if (modeRef.current === "data") setModeBoth(null);
            }
        };
        window.addEventListener(API_LOADING_EVENT, onApi);
        return () => { window.removeEventListener(API_LOADING_EVENT, onApi); window.clearTimeout(showTimer); };
    }, []);

    useEffect(() => () => { timersRef.current.forEach((id) => window.clearTimeout(id)); }, []);

    if (!mode) return null;
    return (
        <div className={`lmp-loader lmp-loader--${mode}`} role="status" aria-label={t("common.loading")}>
            <span className="lmp-loader-bar" aria-hidden="true"><span className="lmp-loader-bar-fill" /></span>
            {mode === "route" && (
                <span className="lmp-loader-pill" aria-hidden="true">
                    <span className="lmp-loader-ring">
                        {logo && <img src={logo} alt="" />}
                    </span>
                    <span className="lmp-loader-text">{t("common.loading")}</span>
                    <span className="lmp-loading-dots"><i /><i /><i /></span>
                </span>
            )}
        </div>
    );
}

// Centered branded loader for Next.js loading.js route segments
// (public site + panel). Client component (this module is
// "use client"): the logo comes from the branding cache via
// useLogo — neutral (no logo) on a first visit, never the
// hardcoded factory logo (branding-flash fix, 2026-12-23). An
// explicit logoSrc prop still wins when a caller passes one.
export function PageLoader({logoSrc}) {
    const cachedLogo = useLogo();
    const src = logoSrc !== undefined ? logoSrc : cachedLogo;
    return (
        <div className="lmp-page-loader" role="status" aria-label="Loading">
            <span className="lmp-boot-orbit" aria-hidden="true">
                <span className="lmp-boot-ring" />
                <span className="lmp-boot-logo">
                    {src && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={src} alt="" />
                    )}
                </span>
                <i className="lmp-boot-sat lmp-boot-sat--a" />
                <i className="lmp-boot-sat lmp-boot-sat--b" />
                <i className="lmp-boot-sat lmp-boot-sat--c" />
            </span>
            <span className="lmp-loading-dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
    );
}
