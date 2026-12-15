"use client";
// Route: /admin/auth/callback — Google/GitHub OAuth return.
// The REGISTERED redirect URI stays /auth/callback; that legacy
// route client-redirects here preserving code/state (see
// src/app/auth/callback/page.js), and the code exchange still
// sends redirect_uri=/auth/callback (utils/socialAuth.js). Reads
// window.location.search + hash directly (the hash part is invisible
// to Next), exactly as the CRA page did.
import SocialCallback from "../../../../views/SocialCallback";

export default function Page() {
    return <SocialCallback />;
}
