"use client";
// Reads ?tab= / ?product= via useSearchParams — Suspense
// boundary required for static export (see reset-password).
import {Suspense} from "react";
import Settings from "../../../../views/Settings";

export default function Page() {
    return (
        <Suspense>
            <Settings />
        </Suspense>
    );
}
