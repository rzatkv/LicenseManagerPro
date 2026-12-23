"use client";
// File Manager page (Reza, 2026-12-23): the page renders only when
// the user holds `files:read` (admin "*" passes via hasPermission);
// otherwise an access-denied state — never the page. Server-enforced
// too (menu + route + API 403).
import Files from "../../../../views/Files";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="files:read"><Files /></PermissionRoute>
    );
}
