"use client";
// Reads ?tab= / ?product= via useSearchParams — Suspense
// boundary required for static export (see reset-password).
import {Suspense} from "react";
import LicenseList from "../../../../views/LicenseList";

export default function Page() {
    return (
        <Suspense>
            <LicenseList />
        </Suspense>
    );
}
