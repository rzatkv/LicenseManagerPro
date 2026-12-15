// Route: /admin — entry point of the admin panel (2026-12-15).
// Redirects to the dashboard; the protected-route guard bounces
// logged-out visitors on to /admin/login.
import {redirect} from "next/navigation";

export default function Page() {
    redirect("/admin/dashboard");
}
