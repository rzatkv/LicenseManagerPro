"use client";
// سئو page: same analytics system opened on the crawler/SEO tab,
// with its own prominent sidebar entry (Reza, 2026-12-16).
import Analytics from "../../../../views/Analytics";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="analytics:read"><Analytics initialTab="crawlers" /></PermissionRoute>
    );
}
