"use client";
// Legacy route: /firewall — the admin panel moved under /admin
// (2026-12-15); old bookmarks/links redirect to /admin/firewall
// preserving query + hash.
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/firewall" />;
}
