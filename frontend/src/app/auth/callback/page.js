"use client";
// Legacy route: /auth/callback — this is the redirect URI
// REGISTERED in the Google/GitHub OAuth apps, so providers still
// return here. Redirect to /admin/auth/callback preserving
// code/state (query + hash); the callback page then exchanges the
// code sending the original redirect_uri (utils/socialAuth.js),
// so existing OAuth apps keep working with no re-registration.
import LegacyRedirect from "../../../components/LegacyRedirect";

export default function Page() {
    return <LegacyRedirect to="/admin/auth/callback" />;
}
