"use client";
// PermissionRoute preserved from the CRA route (audit-logs round,
// main e3b926f): the page renders only when the user holds
// `firewall:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Firewall from "../../../../views/Firewall";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="firewall:read"><Firewall /></PermissionRoute>
    );
}
