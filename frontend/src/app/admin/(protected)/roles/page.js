"use client";
// AdminRoute preserved from the CRA route (role === "admin",
// else -> /dashboard).
import Roles from "../../../../views/Roles";
import {AdminRoute} from "../../../../components/RouteGuards";

export default function Page() {
    return (
        <AdminRoute><Roles /></AdminRoute>
    );
}
