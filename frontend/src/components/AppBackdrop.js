import React from "react";
import "./AppBackdrop.css";

/**
 * Animated page backdrop (v3.0.17): three soft aurora blobs in the
 * brand palette drifting slowly behind every page. Pure CSS —
 * transform/opacity only, no script, no canvas — so it costs almost
 * nothing and never shifts layout: fixed, viewport-sized,
 * pointer-events none, painted behind the page content. The login
 * page keeps its own opaque gradient + orbs, so the backdrop shows
 * on every page after login. Fully static when the user prefers
 * reduced motion (see the CSS).
 */
function AppBackdrop() {
    return (
        <div className="app-backdrop" aria-hidden="true">
            <span className="app-backdrop-blob app-backdrop-blob-1" />
            <span className="app-backdrop-blob app-backdrop-blob-2" />
            <span className="app-backdrop-blob app-backdrop-blob-3" />
        </div>
    );
}

export default AppBackdrop;
