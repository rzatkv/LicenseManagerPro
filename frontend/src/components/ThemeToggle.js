import React from "react";
import {motion, useReducedMotion} from "framer-motion";
import {Sun, Moon} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import "./ThemeToggle.css";

/** Animated light/dark toggle (v2.3). One click flips between light
 * and dark (v3.0.29: the old light → dark → auto cycle stranded
 * dark-OS users on "auto", which resolves to dark — the label flipped
 * but the chrome stayed dark; "auto" stays in Settings → Theme);
 * the sun/moon icons cross-fade and rotate, and the whole app theme
 * flips instantly at click time (theme.js applies it synchronously
 * with transitions off — a colour transition on a custom-property-
 * driven surface freezes it at the old theme in Chromium, so there
 * is deliberately no cross-fade). v3.0.4:
 * the icon also spins once per mode change (framer-motion), off when
 * the user prefers reduced motion. */
function ThemeToggle() {
  const {t} = useLanguage();
  const {mode, resolved, cycle} = useTheme();
  const reduceMotion = useReducedMotion();
  const label = mode === "auto" ? t("theme.auto") : mode === "dark" ? t("theme.dark") : t("theme.light");
  return (
    <button
      type="button"
      className={`theme-toggle theme-toggle-${resolved}`}
      onClick={cycle}
      title={`${t("theme.toggle")}: ${label}`}
      aria-label={`${t("theme.toggle")}: ${label}`}
    >
      <motion.span
        className="theme-toggle-track"
        key={resolved}
        initial={reduceMotion ? false : {rotate: -120, opacity: 0}}
        animate={{rotate: 0, opacity: 1}}
        transition={{duration: 0.4, ease: "easeOut"}}
      >
        <Sun className="theme-toggle-sun" size={18} />
        <Moon className="theme-toggle-moon" size={18} />
      </motion.span>
      {mode === "auto" && <span className="theme-toggle-auto">A</span>}
    </button>
  );
}

export default ThemeToggle;
