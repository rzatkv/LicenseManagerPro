"use client";
// Tickets page: PermissionRoute guard (audit fix) — without the
// :read permission the route renders access-denied, never the page
// (the backend enforces the same keys on the API; main admin "*"
// passes via hasPermission).
import Tickets from "../../../../views/Tickets";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="tickets:read"><Tickets /></PermissionRoute>
    );
}
