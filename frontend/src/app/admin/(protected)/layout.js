"use client";
// Protected shell (Next.js migration, 2026-12-13) — the CRA nested
// <Route element={<ProtectedRoute><ErrorBoundary><Layout/></ErrorBoundary></ProtectedRoute>}>
// parent, as an App Router route-group layout. Layout renders
// {children} where the old <Outlet/> was.
import Layout from "../../../components/Layout";
import ErrorBoundary from "../../../components/ErrorBoundary";
import {ProtectedRoute} from "../../../components/RouteGuards";

export default function ProtectedLayout({children}) {
    return (
        <ProtectedRoute>
            <ErrorBoundary>
                <Layout>{children}</Layout>
            </ErrorBoundary>
        </ProtectedRoute>
    );
}
