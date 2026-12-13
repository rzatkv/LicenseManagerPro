"use client";
// Route: /auth/callback — Google/GitHub OAuth return. Reads
// window.location.search + hash directly (the hash part is invisible
// to Next), exactly as the CRA page did.
import SocialCallback from "../../../views/SocialCallback";

export default function Page() {
    return <SocialCallback />;
}
