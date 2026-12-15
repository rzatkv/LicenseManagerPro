"use client";
// Departments page: PermissionRoute guard (audit fix) — without the
// :read permission the route renders access-denied, never the page
// (the backend enforces the same keys on the API; main admin "*"
// passes via hasPermission).
import Departments from "../../../../views/Departments";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission={["departments:read", "tickets:read"]}><Departments /></PermissionRoute>
    );
}
