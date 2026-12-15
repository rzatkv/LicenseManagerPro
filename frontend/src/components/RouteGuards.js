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
import {isAuthenticated, getCurrentRole, hasPermission, handleSessionExpired} from "../utils/auth";
import AccessDenied from "./AccessDenied";

// Session expiry (2026-12-14): a stored-but-expired token goes
// through handleSessionExpired (clears the session, remembers the
// return path) instead of a bare redirect that loses where the
// user was. No token at all is a plain redirect to login.
function redirectToLogin(router) {
    let hasToken = false;
    try { hasToken = !!localStorage.getItem("token"); } catch (e) {}
    if (hasToken) handleSessionExpired();
    else router.replace("/admin/login");
}

export function ProtectedRoute({children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    useEffect(() => {
        if (!authed) redirectToLogin(router);
    }, [authed, router]);
    return authed ? children : null;
}

export function AdminRoute({children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    const isAdmin = getCurrentRole() === "admin";
    useEffect(() => {
        if (!authed) redirectToLogin(router);
        else if (!isAdmin) router.replace("/admin/dashboard");
    }, [authed, isAdmin, router]);
    if (!authed || !isAdmin) return null;
    return children;
}

export function PermissionRoute({permission, children}) {
    const router = useRouter();
    const authed = isAuthenticated();
    useEffect(() => {
        if (!authed) redirectToLogin(router);
    }, [authed, router]);
    if (!authed) return null;
    // `permission` may be one key or an array (any-of, e.g. the
    // departments page: departments:read OR tickets:read, matching
    // the menu + the backend department-list gate). The main admin
    // passes everything via hasPermission.
    const allowed = (Array.isArray(permission) ? permission : [permission])
        .some((perm) => hasPermission(perm));
    return allowed ? children : <AccessDenied />;
}
