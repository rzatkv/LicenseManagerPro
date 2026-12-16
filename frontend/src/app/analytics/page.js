"use client";
// Legacy route: /analytics — redirects to /admin/analytics.
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/analytics" />;
}
