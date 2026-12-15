"use client";
// Route: /languages — legacy redirect (admin move, 2026-12-15):
// the languages tab lives at /admin/settings?tab=languages.
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/settings?tab=languages" />;
}
