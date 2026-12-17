// Route-segment loader (admin panel): shown instantly while the
// next panel page chunk/data loads, so navigation never looks frozen.
import {BASE_PATH} from "../../config";
import {PageLoader} from "../../components/LoadingExperience";

export default function Loading() {
    return <PageLoader logoSrc={`${BASE_PATH}/logo.svg`} />;
}
