// Root layout (Next.js migration, 2026-12-13) — replaces
// public/index.html + src/index.js. The <head> is written out
// explicitly (not via the metadata API) because ORDER matters here:
// the two synchronous pre-paint scripts must run AFTER the <title>,
// the favicon <link> and the <meta name="description"> are parsed
// (so branding-init.js can override them from the cached branding)
// and BEFORE first paint (so the configured branding — not the
// factory default — is what the user sees). The metadata API gives
// no control over that order.
//   1. branding-init.js — cached title / meta description / favicon
//      (no-branding-flash fix; leaves the defaults on a first visit).
//   2. theme-init.js — saved theme before first paint (v3.0.19).
// The CSP <meta> is copied from the old index.html (static export
// cannot set response headers; the Telegram allowances must survive).
// script-src MUST carry 'unsafe-inline': the static export emits
// inline <script> blocks on every page (the Turbopack bootstrap
// registration + the React flight-data `self.__next_f.push(...)`
// payloads). Without it the browser blocks every inline script, the
// runtime never receives its module/flight data, and the app renders
// BLANK (proven 2026-12-13: 7 CSP inline-script violations per load,
// bodyTextLen 0, zero failed requests — live AND local). Hashes are
// not an option (flight data changes every build) and nonces are
// impossible with no server, so 'unsafe-inline' is the only workable
// posture for a static export. External scripts stay same-origin-only
// ('self' + telegram.org); no 'unsafe-eval' — the Turbopack runtime
// does not eval (verified: no eval violations after this fix).
import Providers from "./providers";
import {BASE_PATH, DEMO_MODE} from "../config";
import "../index.css";
import "../fonts/vazirmatn.css";

// media-src 'self' blob: — the landing hero videos ship as base64
// text modules (push-files is UTF-8 only) and play from Blob object
// URLs; without it default-src 'self' blocks them (proven by probe).
// Keep in sync with installation/install.sh + backend/services/waf.py.
const CSP =
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org https://www.googletagmanager.com https://*.clarity.ms; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://telegram.org https://www.google-analytics.com https://www.googletagmanager.com; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https: wss:; frame-src 'self' https://oauth.telegram.org https://www.googletagmanager.com; object-src 'none'; base-uri 'self'";

export default function RootLayout({children}) {
    return (
        <html lang="en" dir="ltr" suppressHydrationWarning>
            <head>
                <meta charSet="utf-8" />
                <title>License Manager Pro</title>
                <link rel="icon" type="image/svg+xml" href={`${BASE_PATH}/logo.svg`} />
                <meta
                    name="description"
                    content="License Manager Pro - product license verification and admin panel"
                />
                <link rel="apple-touch-icon" href={`${BASE_PATH}/icons/apple-touch-icon.png`} />
                <script src={`${BASE_PATH}/branding-init.js`} />
                <script src={`${BASE_PATH}/theme-init.js`} />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                {/* Anti-AI-scraping rights reservation (2026-12-16):
                    noai/noimageai + TDM reservation; enforcement is
                    robots.txt + nginx/app UA blocking (SEO panel). */}
                <meta name="robots" content="noai, noimageai" />
                <meta name="tdm-reservation" content="1" />
                <link rel="tdmrep" href="/.well-known/tdmrep.json" />
                <meta name="theme-color" content="#111827" />
                {/* Live: dynamic manifest so the installed app name/icon
                    follow the configured branding (2026-12-14). Demo has
                    no backend, so it keeps the static manifest. */}
                <link rel="manifest" href={DEMO_MODE ? `${BASE_PATH}/manifest.json` : "/api/auth/manifest.webmanifest"} />
                <meta httpEquiv="Content-Security-Policy" content={CSP} />
            </head>
            <body>
                <noscript>You need to enable JavaScript to run this app.</noscript>
                {/* Boot splash (2026-12-17): painted with the first
                    HTML, before the JS bundle arrives, so a slow load
                    never looks like a frozen blank page. The inline
                    script localizes it (stored language + cached
                    branding) pre-paint; Providers fades it out after
                    mount via hideBootSplash(). Branding-flash fix
                    (2026-12-23): with no cache the splash stays
                    NEUTRAL (logo + name hidden) instead of showing
                    the factory branding — unless the served HTML was
                    already branded server-side (nginx sub_filter on
                    the live panel), which the script detects and
                    leaves untouched. */}
                <div id="lmp-boot" className="lmp-boot" role="status" aria-label="Loading">
                    <div className="lmp-boot-card">
                        <span className="lmp-boot-orbit" aria-hidden="true">
                            <span className="lmp-boot-ring" />
                            <span className="lmp-boot-logo">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img id="lmp-boot-logo" src={`${BASE_PATH}/logo.svg`} alt="" suppressHydrationWarning />
                            </span>
                            <i className="lmp-boot-sat lmp-boot-sat--a" />
                            <i className="lmp-boot-sat lmp-boot-sat--b" />
                            <i className="lmp-boot-sat lmp-boot-sat--c" />
                        </span>
                        <div className="lmp-boot-name" id="lmp-boot-name" suppressHydrationWarning>LicenseManagerPro</div>
                        <div className="lmp-boot-text" id="lmp-boot-text" suppressHydrationWarning>Loading…</div>
                        <span className="lmp-boot-track" aria-hidden="true">
                            <span className="lmp-boot-track-fill" />
                        </span>
                    </div>
                </div>
                <script
                    dangerouslySetInnerHTML={{
                        __html:
                            "(function(){try{" +
                            "var lang=localStorage.getItem('lmp-lang')||(navigator.language||'en').slice(0,2).toLowerCase();" +
                            "var fa=lang==='fa';" +
                            "document.documentElement.lang=fa?'fa':'en';" +
                            "document.documentElement.dir=fa?'rtl':'ltr';" +
                            "var cache=null;try{cache=JSON.parse(localStorage.getItem('lmp-branding')||'null');}catch(e){}" +
                            "var clean=function(v){return v&&String(v).trim()?String(v).trim():'';};" +
                            "var img=document.getElementById('lmp-boot-logo');" +
                            "var n=document.getElementById('lmp-boot-name');" +
                            "if(cache){var legacy=clean(cache.siteName);var custom=legacy&&legacy!=='License Manager Pro'?legacy:'';" +
                            "var name=(fa?clean(cache.siteNameFa):clean(cache.siteNameEn))||custom||(fa?'لایسنس منیجر پرو':'LicenseManagerPro');" +
                            "var mode=document.documentElement.dataset.theme;" +
                            "var logo=clean(mode==='dark'?cache.logoUrlDark:cache.logoUrlLight)||clean(mode==='dark'?cache.logoUrlLight:cache.logoUrlDark)||clean(cache.logoUrl);" +
                            "if(logo){" +
                            "if(img&&!/^(https?:|data:|blob:|\\/\\/)/i.test(logo)&&logo.charAt(0)!=='/')logo='" + BASE_PATH + "/'+logo.replace(/^\\.\\//,'');" +
                            "if(img)img.src=logo;}" +
                            "if(n)n.textContent=name;" +
                            "}else{" +
                            "var branded=(n&&n.textContent&&n.textContent!=='LicenseManagerPro')||(img&&img.getAttribute('src')&&img.getAttribute('src')!=='" + BASE_PATH + "/logo.svg');" +
                            "if(!branded){if(img)img.style.visibility='hidden';if(n)n.textContent='\\u00a0';}" +
                            "}" +
                            "var t=document.getElementById('lmp-boot-text');if(t)t.textContent=fa?'در حال بارگذاری…':'Loading…';" +
                            "}catch(e){}})();",
                    }}
                />
                <Providers>{children}</Providers>
            </body>
        </html>
    );
}
