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
// The CSP <meta> is copied verbatim from the old index.html (static
// export cannot set response headers; the Telegram allowances must
// survive). <html lang/dir> start as en/ltr; the LanguageProvider
// updates them after mount.
import Providers from "./providers";
import {BASE_PATH} from "../config";
import "../index.css";
import "../fonts/vazirmatn.css";

const CSP =
    "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://telegram.org; font-src 'self' data:; connect-src 'self' http: https:; frame-src 'self' https://oauth.telegram.org; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

export default function RootLayout({children}) {
    return (
        <html lang="en" dir="ltr">
            <head>
                <meta charSet="utf-8" />
                <title>License Manager Pro</title>
                <link rel="icon" type="image/svg+xml" href={`${BASE_PATH}/logo.svg`} />
                <meta
                    name="description"
                    content="License Manager Pro - manage API keys, licenses, users and system settings"
                />
                <script src={`${BASE_PATH}/branding-init.js`} />
                <script src={`${BASE_PATH}/theme-init.js`} />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <meta name="theme-color" content="#111827" />
                <link rel="manifest" href={`${BASE_PATH}/manifest.json`} />
                <link rel="apple-touch-icon" href={`${BASE_PATH}/icons/apple-touch-icon.png`} />
                <meta httpEquiv="Content-Security-Policy" content={CSP} />
            </head>
            <body>
                <noscript>You need to enable JavaScript to run this app.</noscript>
                <Providers>{children}</Providers>
            </body>
        </html>
    );
}
