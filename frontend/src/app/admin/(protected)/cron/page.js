"use client";
// Cron page (cron round): the page renders only when the user holds
// `cron:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Cron from "../../../../views/Cron";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="cron:read"><Cron /></PermissionRoute>
    );
}
