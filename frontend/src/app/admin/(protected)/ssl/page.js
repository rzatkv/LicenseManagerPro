"use client";
// SSL page (SSL round): the page renders only when the user holds
// `ssl:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Ssl from "../../../../views/Ssl";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="ssl:read"><Ssl /></PermissionRoute>
    );
}
