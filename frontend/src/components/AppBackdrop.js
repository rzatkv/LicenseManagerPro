import React from "react";
import "./AppBackdrop.css";

/**
 * Animated page backdrop (v3.0.17, made unmistakable in v3.0.18,
 * made VISIBLE in v3.0.19): four soft aurora blobs in the brand
 * palette drifting behind every page. Pure CSS — transform/opacity
 * only, no script, no canvas — so it costs almost nothing and never
 * shifts layout: fixed, viewport-sized, pointer-events none, painted
 * behind the page content. NOTE: the login page keeps its own opaque
 * gradient + orbs, which cover this backdrop there — the login
 * animation is the orbs (Login.css), strengthened in v3.0.18 and
 * made pixel-visible in v3.0.19 for the same reason (v3.0.18 moved
 * the transforms but the pixels barely changed). Fully static when
 * the user prefers reduced motion (see the CSS).
 */
function AppBackdrop() {
    return (
        <div className="app-backdrop" aria-hidden="true">
            <span className="app-backdrop-blob app-backdrop-blob-1" />
            <span className="app-backdrop-blob app-backdrop-blob-2" />
            <span className="app-backdrop-blob app-backdrop-blob-3" />
            <span className="app-backdrop-blob app-backdrop-blob-4" />
        </div>
    );
}

export default AppBackdrop;
