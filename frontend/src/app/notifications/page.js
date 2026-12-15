"use client";
// Legacy route: /notifications — the admin panel moved under /admin
// (2026-12-15); old bookmarks/links redirect to /admin/notifications
// preserving query + hash.
import LegacyRedirect from "../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/notifications" />;
}
