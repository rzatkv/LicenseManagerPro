"use client";
import {usePathname} from "next/navigation";
import UserDetail from "../../../../../views/UserDetail";
import {PermissionRoute} from "../../../../../components/RouteGuards";

export default function CustomerDetailClient() {
    const pathname = usePathname() || "";
    const id = pathname.split("/").filter(Boolean).pop() || "0";
    return (
        <PermissionRoute permission="customers:read">
            <UserDetail customerId={id} />
        </PermissionRoute>
    );
}
