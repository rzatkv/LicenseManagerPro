"use client";
// آمار و سئو page (analytics round): renders only with analytics:read
// (admin "*" passes); server-enforced too (menu + route + API 403).
import Analytics from "../../../../views/Analytics";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="analytics:read"><Analytics /></PermissionRoute>
    );
}
