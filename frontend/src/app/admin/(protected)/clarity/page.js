"use client";
import Clarity from "../../../../views/Clarity";
import {PermissionRoute} from "../../../../components/RouteGuards";
export default function Page() {
    return <PermissionRoute permission="analytics:read"><Clarity /></PermissionRoute>;
}
