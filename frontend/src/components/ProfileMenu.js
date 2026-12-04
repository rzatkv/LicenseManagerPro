import React, {useState, useRef, useEffect} from "react";
import {useNavigate} from "react-router-dom";
import {useLanguage} from "../i18n";
import {getCurrentUser, logout} from "../utils/auth";
import {useAnimatedOpen} from "../utils/useAnimatedOpen";
import {useDismissOnOutsideOrEscape} from "../utils/useDismiss";
import "./ProfileMenu.css";

/** Header profile menu (v2.3): avatar (photo or initials) with a modern
 * dropdown — Profile, Settings, Logout. */
function ProfileMenu() {
  const {t} = useLanguage();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const {visible: menuVisible, closing: menuClosing} = useAnimatedOpen(open);
  const rootRef = useRef(null);
  // v3.0.13 fix: the cached user is read into state and re-read whenever
  // the profile is saved ("lmp-user-change"), so the header avatar
  // updates immediately. Reading it once per render was not enough —
  // the component only re-renders on navigation, so a save on the
  // profile page left the header showing initials.
  const [user, setUser] = useState(() => getCurrentUser());
  useEffect(() => {
    const refresh = () => setUser(getCurrentUser());
    window.addEventListener("lmp-user-change", refresh);
    return () => window.removeEventListener("lmp-user-change", refresh);
  }, []);

  // Avatar failure fallback (v3.0.37): the <img> used to render
  // unconditionally whenever avatar_url was set, with no onError and
  // no validation — a 404, an unreachable host, a corrupt data URL,
  // or a CSP-blocked external URL (the page CSP allows images only
  // from 'self', data:, blob: and telegram.org) left a broken-image
  // glyph in the header, intermittently, with no fallback at all.
  // A URL that is not a loadable image scheme never becomes an <img>;
  // a loadable URL that fails to load flips to the initials, and a
  // new URL resets the failure so a fixed avatar shows again.
  const [avatarFailed, setAvatarFailed] = useState(false);
  const avatarSrc = user ? user.avatar_url : null;
  useEffect(() => { setAvatarFailed(false); }, [avatarSrc]);
  const avatarLoadable = typeof avatarSrc === "string" && avatarSrc.length > 0 &&
    /^(data:image\/[a-z]+;|blob:|https?:\/\/)/i.test(avatarSrc);
  const showAvatar = avatarLoadable && !avatarFailed;

  // Dismiss on outside tap / Escape (v3.0.6 shared hook; the old copy
  // listened even while closed).
  useDismissOnOutsideOrEscape(rootRef, () => setOpen(false), {enabled: open});

  if (!user) return null;
  const name = user.display_name || user.email || "?";
  const initials = name
    .split(/[@\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
  const roleLabel = t(`roles.${user.role}`);
  const go = (to) => { setOpen(false); navigate(to); };
  const handleLogout = () => { setOpen(false); logout(); navigate("/"); };

  return (
    <div className="profile-menu" ref={rootRef}>
      <button
        type="button"
        className="profile-menu-button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={name}
        title={name}
      >
        {showAvatar ? (
          <img key={avatarSrc} className="profile-menu-avatar" src={avatarSrc} alt="" onError={() => setAvatarFailed(true)} />
        ) : (
          <span className="profile-menu-avatar profile-menu-initials" aria-hidden="true">{initials}</span>
        )}
      </button>
      {menuVisible && (
        <div className={`profile-menu-dropdown${menuClosing ? " dropdown-closing" : ""}`} role="menu">
          <div className="profile-menu-head">
            {showAvatar ? (
              <img key={avatarSrc} className="profile-menu-avatar" src={avatarSrc} alt="" onError={() => setAvatarFailed(true)} />
            ) : (
              <span className="profile-menu-avatar profile-menu-initials" aria-hidden="true">{initials}</span>
            )}
            <div className="profile-menu-head-text">
              <span className="profile-menu-name">{name}</span>
              <span className="profile-menu-email">{user.email}</span>
              <span className="profile-menu-role">{roleLabel === `roles.${user.role}` ? user.role : roleLabel}</span>
            </div>
          </div>
          <button type="button" role="menuitem" onClick={() => go("/profile")}>
            <span aria-hidden="true">👤</span> {t("profileMenu.profile")}
          </button>
          <button type="button" role="menuitem" onClick={() => go("/settings")}>
            <span aria-hidden="true">⚙️</span> {t("profileMenu.settings")}
          </button>
          <button type="button" role="menuitem" className="profile-menu-logout" onClick={handleLogout}>
            <span aria-hidden="true">🚪</span> {t("nav.logout")}
          </button>
        </div>
      )}
    </div>
  );
}

export default ProfileMenu;
