"use client";
import {Transactions} from "../../../../views/Finance";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="finance:read"><Transactions /></PermissionRoute>
    );
}
