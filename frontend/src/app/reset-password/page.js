"use client";
// Legacy route: /reset-password — reset links emailed before the
// admin move (2026-12-15) point here; redirect to
// /admin/reset-password preserving ?token= (and hash).
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/reset-password" />;
}
