"use client";
// System Monitor page (monitor round): the page renders only when the
// user holds `monitor:read` (admin "*" passes via hasPermission);
// otherwise an access-denied state — never the page. Server-enforced
// too (menu + route + API 403).
import Monitor from "../../../../views/Monitor";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="monitor:read"><Monitor /></PermissionRoute>
    );
}
