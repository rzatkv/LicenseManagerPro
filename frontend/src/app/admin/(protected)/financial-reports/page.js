"use client";
import {FinancialReports} from "../../../../views/Finance";
import {PermissionRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <PermissionRoute permission="reports:read"><FinancialReports /></PermissionRoute>
    );
}
