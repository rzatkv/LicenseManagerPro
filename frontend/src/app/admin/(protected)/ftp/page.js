"use client";
// FTP page (FTP round): the page renders only when the user holds
// `ftp:read` (admin "*" passes via hasPermission); otherwise an
// access-denied state — never the page. Server-enforced too
// (menu + route + API 403).
import Ftp from "../../../../views/Ftp";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="ftp:read"><Ftp /></PermissionRoute>
    );
}
