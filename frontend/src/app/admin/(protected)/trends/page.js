"use client";
import GoogleTrends from "../../../../views/GoogleTrends";
import {PermissionRoute} from "../../../../components/RouteGuards";
export default function Page() {
    return <PermissionRoute permission="analytics:read"><GoogleTrends /></PermissionRoute>;
}
