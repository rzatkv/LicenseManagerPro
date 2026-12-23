// Admin segment layout (Reza, 2026-12-23: «/admin به هر شکلی»
// must never appear in Google search). This is a SERVER component
// on purpose: the protected shell below it
// (admin/(protected)/layout.js) is a client component and cannot
// export metadata, and the login / reset-password / auth-callback
// routes sit outside that shell anyway. The metadata exported
// here applies to the whole /admin segment, so every built admin
// HTML file (dashboard, login, ...) carries
// <meta name="robots" content="noindex, nofollow"> next to the
// root layout's noai reservation meta - search engines honour
// the most restrictive robots meta, so noindex wins. This is
// one layer of three: robots.txt disallows /admin (+ case
// variants) and nginx sends X-Robots-Tag: noindex for any
// case/encoded form of the path (installation/install.sh).
export const metadata = {
    robots: {
        index: false,
        follow: false,
        googleBot: {
            index: false,
            follow: false,
        },
    },
};

export default function AdminLayout({children}) {
    return children;
}
