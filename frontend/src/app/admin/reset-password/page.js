"use client";
// Route: /admin/reset-password (legacy /reset-password redirects here) — reads ?token= via useSearchParams, so the
// inner page renders inside a Suspense boundary (static export
// requires it — without one `next build` fails).
import {Suspense} from "react";
import ResetPassword from "../../../views/ResetPassword";

export default function Page() {
    return (
        <Suspense>
            <ResetPassword />
        </Suspense>
    );
}
