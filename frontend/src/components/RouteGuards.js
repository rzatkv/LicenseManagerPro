"use client";
// Route guards (Next.js migration, 2026-12-13) — the CRA
// ProtectedRoute/AdminRoute/PermissionRoute from src/App.js, moved
// here so the App Router layouts can use them. UI-only, exactly as
// before: they hide pages from logged-out / non-admin /
// permission-less users; the backend still enforces every
// privileged route with require_admin / permission checks, so no
// auth decision moves client-side. PermissionRoute is the
// audit-logs round's guard (main e3b926f): without the page's :read
// key the route renders <AccessDenied/> — never the page, never a
// redirect that would hide the denial.
"use client";
import {useEffect} from "react";
import {useRouter} from "next/navigation";
import {isAuthenticated, getCurrentRole, hasPermission} from "../utils/auth";
import AccessDenied from "./AccessDenied";

export function ProtectedRoute({children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    useEffect(() => {
        if (!authed) router.replace("/");
    }, [authed, router]);
    return authed ? children : null;
}

export function AdminRoute({children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    const isAdmin = getCurrentRole() === "admin";
    useEffect(() => {
        if (!authed) router.replace("/");
        else if (!isAdmin) router.replace("/dashboard");
    }, [authed, isAdmin, router]);
    if (!authed || !isAdmin) return null;
    return children;
}

export function PermissionRoute({permission, children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    useEffect(() => {
        if (!authed) router.replace("/");
    }, [authed, router]);
    if (!authed) return null;
    return hasPermission(permission) ? children : <AccessDenied />;
}
