"use client";
// Route: /admin/login — the Login page (credentials + 2FA +
// phone/SMS OTP steps). Moved from "/" in the admin move
// (2026-12-15); the root is now a landing stub.
import Login from "../../../views/Login";

export default function Page() {
    return <Login />;
}
