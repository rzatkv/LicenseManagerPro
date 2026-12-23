// Route-segment loader (public site): shown instantly while the
// next page chunk/data loads, so navigation never looks frozen.
// The logo comes from the branding cache (neutral on a first
// visit) — never the hardcoded factory logo.
import {PageLoader} from "../components/LoadingExperience";

export default function Loading() {
    return <PageLoader />;
}
