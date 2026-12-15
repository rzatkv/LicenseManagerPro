"use client";
// Web terminal page (terminal round): the page renders only when the
// user holds `terminal:use` (admin "*" passes via hasPermission);
// otherwise an access-denied state — never the page. Server-enforced
// too (menu + route + API/WS 403). The view loads with ssr:false:
// @xterm/xterm needs `window` at import time.
import dynamic from "next/dynamic";
import {PermissionRoute} from "../../../../components/RouteGuards";

const Terminal = dynamic(() => import("../../../../views/Terminal"), {ssr: false});

export default function Page() {
    return (
        <PermissionRoute permission="terminal:use"><Terminal /></PermissionRoute>
    );
}
