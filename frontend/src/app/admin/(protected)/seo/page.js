"use client";
// Removed duplicate (Reza, 2026-12-16): SEO lives inside Analytics
// (crawlers/SEO + Search Console tabs). Old links redirect there.
import LegacyRedirect from "../../../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/analytics" />;
}
