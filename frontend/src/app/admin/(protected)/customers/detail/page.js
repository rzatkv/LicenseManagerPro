"use client";
import {Suspense} from "react";
import {useSearchParams} from "next/navigation";
import UserDetail from "../../../../../views/UserDetail";
import {PermissionRoute} from "../../../../../components/RouteGuards";

// Static-export friendly detail route: /admin/customers/detail?id=<id>
// (arbitrary /admin/customers/<id> has no exported shell to serve).
function Detail() {
    const params = useSearchParams();
    const id = params.get("id") || "0";
    return (
        <PermissionRoute permission="customers:read">
            <UserDetail customerId={id} />
        </PermissionRoute>
    );
}

export default function Page() {
    return (
        <Suspense fallback={null}>
            <Detail />
        </Suspense>
    );
}
