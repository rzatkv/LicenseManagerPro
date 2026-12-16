"use client";
import Matomo from "../../../../views/Matomo";
import {PermissionRoute} from "../../../../components/RouteGuards";
export default function Page() {
    return <PermissionRoute permission="analytics:read"><Matomo /></PermissionRoute>;
}
