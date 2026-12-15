"use client";
import {Carts} from "../../../../views/Finance";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="orders:read"><Carts /></PermissionRoute>
    );
}
