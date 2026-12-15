"use client";
// WAF page (waf round): the page renders only when the user holds
// `waf:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Waf from "../../../../views/Waf";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="waf:read"><Waf /></PermissionRoute>
    );
}
