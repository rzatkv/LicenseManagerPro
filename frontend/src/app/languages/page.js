// Route: /languages — redirect, not a page (the CRA route was
// <Navigate to="/settings?tab=languages" replace />).
import {redirect} from "next/navigation";

export default function Page() {
    redirect("/settings?tab=languages");
}
