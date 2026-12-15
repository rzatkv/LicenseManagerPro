"use client";
// Customers page (کاربران, Reza 2026-12-15): renders only when the
// user holds `customers:read` (admin "*" passes via hasPermission);
// otherwise an access-denied state — never the page. Server-enforced
// too (menu + route + API 403). Distinct from /admin/users (مدیران).
import Customers from "../../../../views/Customers";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="customers:read"><Customers /></PermissionRoute>
    );
}
