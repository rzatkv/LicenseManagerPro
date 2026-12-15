"use client";
import {Orders} from "../../../../views/Finance";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="orders:read"><Orders /></PermissionRoute>
    );
}
