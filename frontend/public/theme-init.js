/* License Manager Pro — v3.0.19 pre-paint theme.
 * Runs synchronously as the first <head> child, before the stylesheet
 * and before the React bundle, so the login page (and every page)
 * paints with the admin's SAVED theme from the very first paint.
 *
 * Why this file exists: the theme lived only in the React provider
 * (theme.js), which applies it after the ~375 kB bundle loads. On a
 * slow network the login page visibly showed the DEFAULT (light)
 * theme for seconds before the bundle applied the saved dark theme —
 * the user reported exactly that ("login page shows the default
 * theme"). This script reads the same localStorage keys theme.js uses
 * (lmp-theme, lmp-theme-preset) and sets the same dataset attributes
 * React sets on mount; React re-applies the identical values (plus
 * the preset colour variables) once it mounts, so there is no flash
 * and no conflict. Mode is what matters pre-paint: [data-theme="dark"]
 * in index.css switches every surface/background variable; preset
 * colours are inline vars that React adds a moment later.
 * No network, no dependencies. If localStorage is unavailable
 * (private mode) it silently does nothing and React takes over. */
(function () {
    try {
        var mode = localStorage.getItem("lmp-theme") || "auto";
        if (mode === "auto") {
            mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        }
        if (mode !== "light" && mode !== "dark") mode = "light";
        document.documentElement.dataset.theme = mode;
        var preset = localStorage.getItem("lmp-theme-preset");
        if (preset) document.documentElement.dataset.preset = preset;
    } catch (e) {
        /* localStorage unavailable — React applies the default on mount. */
    }
})();
