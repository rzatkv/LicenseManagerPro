"use client";
// Route: / — public landing stub (admin move, 2026-12-15). The
// admin panel (incl. login) lives under /admin; the root only
// shows the branding and a link to /admin/login. Old login
// bookmarks land here and follow that link.
import Landing from "../views/Landing";

export default function Page() {
    return <Landing />;
}
