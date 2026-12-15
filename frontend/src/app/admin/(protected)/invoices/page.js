"use client";
import {Invoices} from "../../../../views/Finance";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="invoices:read"><Invoices /></PermissionRoute>
    );
}
