"use client";
// PermissionRoute preserved from the CRA route (audit-logs round,
// main e3b926f): the page renders only when the user holds
// `network:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Network from "../../../../views/Network";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="network:read"><Network /></PermissionRoute>
    );
}
