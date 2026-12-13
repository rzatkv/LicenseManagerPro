import React from "react";
import {useLanguage} from "../i18n";
import EmptyState from "./EmptyState";

/**
 * Access-denied state for permission-gated routes (e.g. the addon
 * pages when the user lacks the page's :read key). Rendered INSTEAD
 * of the page — the page itself never mounts.
 */
function AccessDenied() {
    const {t} = useLanguage();
    return (
        <div className="page-enter">
            <EmptyState title={t("audit.accessDenied")} text={t("errors.forbidden")} />
        </div>
    );
}

export default AccessDenied;
