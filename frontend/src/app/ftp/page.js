"use client";
// Legacy route: /ftp — the admin panel moved under /admin
// (2026-12-15); old bookmarks/links redirect to /admin/ftp
// preserving query + hash.
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/ftp" />;
}
