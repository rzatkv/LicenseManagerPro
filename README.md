[English](#english) | [فارسی](#فارسی)

![License Manager Pro](docs/banner.svg)

<a id="english"></a>
# License Manager Pro

**License Manager Pro** is a comprehensive system for managing API keys, licenses, and system settings. Specifically designed for teams and organizations, this tool provides precise and secure management of software access and user permissions. Built with **React.js** on the frontend and **FastAPI** on the backend, it offers high performance and flexibility. The license check is a public call (no API key, no JWT) with the blacklist and license locks still enforced; everything else needs a JWT or a scoped module key.

## Live demo

Try the frontend right in your browser — no install, no backend needed:

**https://rzatkv.github.io/LicenseManagerPro/**

It runs in demo mode: every API call is answered by an in-browser mock (`frontend/src/utils/demoData.js`), so you can log in with the prefilled demo account (`demo@demo.com` / `demo1234`), browse the dashboard, create/delete licenses and API keys, and manage users. The sample data is stored only in your own browser (localStorage); nothing leaves your machine. The frontend is also installable as a PWA (manifest + service worker + app icons) — use "Install app" in your browser to add it to your home screen. To run the same demo locally: `cd frontend && REACT_APP_DEMO_MODE=true npm run build` (or `npm start` with `REACT_APP_DEMO_MODE=true`). Deployment is automated by `.github/workflows/pages-demo.yml`; one-time repo setup: Settings → Pages → Source: GitHub Actions.

---

## What's new in v3.0.29

Fixes for the seasonal scene, from your live check of v3.0.28 — plus the colourful background animation is back:

- **The day sun shines in the rain now:** the v3.0.28 gate hid the day sun whenever it rained, so the live check found a pale blue day sky and no sun disc anywhere. The sun now shows in every weather except storm, dimmed through rain and snow instead of hidden — day means sun.
- **The low sun is genuinely low now:** at sunrise and sunset the disc sat high at the top centre, in the same spot as the moon. It now renders above the page, low on the horizon in the bottom-right corner, instead of high at the top.
- **Leaves finally fall in the rain:** the old rule stopped leaves falling while precipitation fell — and since it is raining in Tehran, no leaves fell at all in LMP while AutoDS's leaves did fall. Leaves (20 now, bigger) and petals fall alongside rain and snow, like AutoDS.
- **The colourful background animation is back:** AutoDS still has its previous colourful animation and it makes that theme much more beautiful; LMP's was removed in v3.0.25. Four soft brand-colour blobs drift slowly behind the cards again, in the season's colours, layered with the seasonal scene the way AutoDS keeps both — and they sit behind the page now, so they can never paint over buttons or text the way the old ones did.
- **Trees closer to your reference image:** canopies are now a mosaic of individual red, orange and yellow maple leaves instead of one smooth wash; darker branches fork out of the foliage; mountains have rock faces; and a puddle sits at the bottom of the scene, mirroring the sky and the trees with floating leaves.
- **Clouds in every weather:** the v3.0.28 sky was a flat gradient in every phase — no clouds at all. Clouds now show in every condition: bright on sunny days, grey-blue in rain, dark in storm, dimmed at night.
- **Button leaves are alive again, and bigger:** the cycle never touched the quick-access buttons — they are links, not buttons, so the old selector missed them entirely and the row never changed. It covers them now, so a settled leaf slides off and a new one lands. The marks are bigger (20px on buttons) with visible veins and a stem.
- **Light theme actually lightens the page:** toggling to light flipped the button label but the cards, sidebar and topbar stayed dark navy — the theme change lagged the tap by ~1.5s and one tap from dark landed on "auto", which resolves to dark on a dark system. The theme now applies at tap time and flips instantly (a colour transition on these surfaces freezes them at the old theme in Chromium, so there is deliberately no cross-fade), and the quick toggle flips straight between light and dark ("auto" stays in Settings → Theme).
- **Live demo:** https://rzatkv.github.io/LicenseManagerPro/
- **Version bump:** 3.0.29 everywhere, demo storage key `lmp-demo-db-v35` (unchanged), `smoke_test_329.py`. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.28

Fixes for the seasonal scene, from your live check of v3.0.27:

- **Trees sway on rhythms that never repeat:** the v3.0.27 sway ran, but its periods were near-harmonics of a 10s cycle, so two screenshots ~10s apart landed on the same pose and looked pixel-identical. The whole-tree, trunk and canopy now swing on incommensurate periods (7s / 5.3s / 9.1s), so the combined pose almost never repeats within minutes.
- **The whole tree is visible now:** the v3.0.27 trees were drawn full-size from the top of the strip, so the canopy tops and the fore branches were sliced off by the strip's top edge — the live check never saw the tree's shape, only the bottom of the canopy and the trunk. Trees are drawn smaller and lower now, so every canopy top and fore branch sits inside the visible band while the trunk base still lands on the ground.
- **The button mark is a real 🍂 leaf:** the autumn accent was still a five-pointed star polygon — the v3.0.27 leaf shape never reached the CSS accent. It is now the same lobed maple blade as the falling leaves (pointed lobes, palmate veins, stem).
- **Living button accents, faster and wider:** the cycle runs every 3–5s now (was 5–10s), moves two or three marks per round, prefers buttons actually on screen, and now covers the sidebar and bottom-nav links too — the v3.0.27 cycle only touched `<button>` hosts, so the sidebar marks never moved at all.
- **The low sun finally shows:** at sunrise and sunset the sun is a distinct orange disc at the same spot the moon sits at night (bigger, 84px) — and it shows in rain too, dimmed instead of hidden. The v3.0.27 gate hid the low sun whenever it rained, and the old +46px position put it behind the dashboard summary row.
- **Trees and mountains look more real:** canopy lobes now alternate between two leaf tones with bigger, stronger light and shade masses, so the canopy is no longer one smooth brown blob; branches are thicker and warm brown with short forked tips instead of thin black sticks; mountains are jagged rock ridgelines (sharp peaks and notches, not smooth curves) with bigger slope patches and thicker gullies.
- **Hidden time-of-day check:** add `?tod=night`, `?tod=day`, `?tod=sunrise` or `?tod=sunset` to the address (before the `#`, e.g. `…/LicenseManagerPro/?tod=night#/dashboard`) to show any time of day at any hour, so all four phases can be checked whenever you like. Without it the scene follows the real clock, exactly as before.
- **Live demo:** https://rzatkv.github.io/LicenseManagerPro/
- **Version bump:** 3.0.28 everywhere, demo storage key `lmp-demo-db-v35` (unchanged), `smoke_test_328.py`. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.27

The seasonal scene now follows the day and night, and the leaves look like real fallen autumn leaves:

- **Day and night cycle:** the scene reads the real sunrise and sunset for your city (from the location's latitude and the date), in every season and in both themes. At night the sky turns dark navy and the moon comes out with stars; by day the sun shines under a blue sky; at sunrise and sunset the sun sits low on the horizon under a warm orange sky. The moon and sun live inside the scene itself now — the old versions sat in the top corner behind the sidebar and top bar, so they were invisible on inner pages.
- **Leaves like 🍂:** the falling leaves are lobed maple-like leaves now — five pointed lobes, palmate veins radiating to each lobe tip, a short curved stem — in autumn browns and oranges, instead of pointed ovals. The small leaf marks on buttons and cards use the same lobed shape.
- **Trees sway visibly — and bend:** the v3.0.26 sway ran but moved the tree by only a few pixels, and the dashboard widgets cover all but slivers of the scene — two screenshots seconds apart looked identical. Sway is now a much wider swing, so even the visible slivers move unmistakably, and the canopy now bends on a different rhythm than the trunk instead of the whole tree sliding rigidly. The canopies are natural irregular silhouettes now (not balloon blobs), branches fork out of the canopy into the sky (they used to hide inside the foliage), trunks have bark texture, and the mountains are taller hazy ranges with rock gullies. The clouds are puffy cumulus now, and the moon shows its craters.
- **Living button accents:** the leaves settled on buttons are alive now — one slides off a button and falls away, and a new leaf lands there a little later, at random times on different buttons, so the buttons always look lived-on. The same cycle covers the other seasons' marks (snow, blossom, fruit). Accents still never cover text or block clicks.
- **Calendar event form is a centred popup:** adding or editing an event from the header calendar used to show the form inline inside the calendar panel. It now opens the same centred popup as the Calendar Events page.
- **Logo fallback:** if a theme's logo fails to load, the sidebar falls back to the default logo instead of showing a broken image.
- **Live demo:** https://rzatkv.github.io/LicenseManagerPro/
- **Version bump:** 3.0.27 everywhere, demo storage key `lmp-demo-db-v35` (unchanged), `smoke_test_327.py`. The Downloads page now links to the v3.0.27 release assets. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.26

Fixes for the seasonal scene, from the live check of v3.0.25:

- **The scene moves now:** trees sway, clouds drift and leaves fall visibly within seconds — the v3.0.25 animations ran on paper but moved the canopy outline by ~1px and clouds by ~3px/s, below what the eye can see. Sway is now ±3.5° plus a sideways shift, clouds cross the sky at ~12px/s, leaves fall faster. Proven by comparing enlarged crops of the canopy and cloud outlines seconds apart.
- **Moon at night:** the moon used to appear only when the live weather said "sunny", so on a snowy night there was no moon at all. It now shows every night except in a storm, dimmed while rain or snow falls, with stars alongside.
- **Precipitation follows the live weather:** the Settings connection test used to return a fixed "snow, −2 °C" answer that never read the live weather, so it disagreed with the scene whenever Tehran was not actually snowing. The test and the live scene now read the same live Open-Meteo data; a failed live fetch returns an honest "unreachable" instead of inventing snow, and the scene keeps the last good condition instead of wiping it. Falling leaves and petals pause while it rains or snows.
- **More natural drawing:** muted colours, irregular asymmetric canopies, thinner branches, and three mountain ranges with haze instead of two flat triangles. Falling leaves are real leaves now — pointed blades with veins and short stems, in gold, orange, amber, red and brown — not flat ovals. Seasonal accents on buttons and cards are randomly scattered per element (top/bottom, left/centre/right) instead of all sitting on the same corner.
- **Scene on the login page:** the login page hid the scene behind an opaque gradient; it now shows the seasonal scene behind the login form, with the card staying crisp and readable.
- **No more blank /admins:** the /admins address is not a page — it now redirects to User Management, and any unknown address redirects to the dashboard instead of a blank page.
- **Live demo:** https://rzatkv.github.io/LicenseManagerPro/
- **Version bump:** 3.0.26 everywhere, demo storage key `lmp-demo-db-v35` (unchanged), `smoke_test_326.py`. The Downloads page now links to the v3.0.26 release assets. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.25

The panel background is now a living seasonal scene with live weather, from your reports:

- **Seasonal scene:** snow-covered trees and snowmen in winter, yellow and red leaves in autumn, fruit-bearing trees in summer and blossoming trees in spring, with mountains in the background — the scene follows the season where you are, on the astronomical/Shamsi boundaries (winter starts ~Dec 22, not Dec 1), with gentle motion (trees swaying, clouds drifting, snow and leaves falling). Everything is drawn naturally, like a real landscape rather than flat cartoon shapes: shaded foliage with uneven edges, bark and twigs, hazy gradient ridgelines with soft snow caps, a hot glowing sun by day and a realistic moon with stars at night.
- **Live weather, felt on the page:** snow falls when it snows, rain when it rains, clouds drift when it is cloudy and the sun shines when it is sunny, with wind blowing the particles along (visible streaks when it is windy). The weather never breaks the app: if the live fetch fails it falls back to season-only effects.
- **Your city, your weather:** each admin picks their own city in Profile — three cascading dropdowns (country, then province, then city, no typing) plus a GPS button that detects the location and fills the dropdowns. If no city is set anywhere, the default is Tehran, Iran.
- **Providers, your choice:** the main admin picks the weather provider in Settings — the free Open-Meteo service (no key) or OpenWeatherMap or WeatherAPI with their own key, stored securely and masked in the UI — and tests the connection from Settings with a clear success/failure result. Fallback chain: selected provider, then Open-Meteo, then season-only.
- **Purely decorative, everywhere:** the scene and the seasonal accents sit behind the content and settle on widgets, cards, icons and buttons (never on text, which stays readable) on every page including the admin pages — buttons stay fully clickable, and everything switches off when you prefer reduced motion.
- **Live demo:** https://rzatkv.github.io/LicenseManagerPro/
- **Version bump:** 3.0.25 everywhere, demo storage key `lmp-demo-db-v35` (unchanged — the saved theme and layout must survive the update, so the demo database is NOT reset), `smoke_test_325.py`. The 3.0.24 module ZIPs are unchanged; the Downloads page now links to the v3.0.25 release assets. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.23

Calendar fixes and your own calendar events, from your reports:

- **Header calendar fits on phones now:** the popover is compact, so the date converter is reachable without internal scrolling at phone viewports — the converter itself is three separate year, month and day fields with a Convert button (Persian digits accepted), the month grid shows the previous and next months' days instead of blank cells (tapping one jumps to that month), and switching calendar systems keeps the selected day visible.
- **Your own calendar events:** tap any day in the header calendar to add an event (title + description) — it shows as a dot on the day and in the day's occasions, and can be edited or deleted there or on the new Calendar Events page under the new **Add-ons** menu. IPPanel moved into the same Add-ons menu (the page itself is unchanged).
- **SVG logos:** all three logo uploads (default, light, dark) accept SVG files now.
- **Version bump:** 3.0.23 everywhere, demo storage key `lmp-demo-db-v35` (unchanged — the saved theme and layout must survive the update, so the demo database is NOT reset), `smoke_test_323.py`, all 10 module ZIPs rebuilt at 3.0.23 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.22

One fix from your report:

- **Dashboard gap you cannot fill is gone:** the widget grid placed widgets row by row and never backfilled the cell a wide widget left empty, so a medium widget left a whole column empty in its row — and dragging could only reorder the list, never drop a widget into that empty cell; dragging toward the gap moved the widget to the end instead. The grid now packs densely, so every empty cell is filled automatically. An empty chart also keeps its full height instead of collapsing to a dash, so a widget with no data no longer leaves a dead band below it in its row.
- **Version bump:** 3.0.22 everywhere, demo storage key `lmp-demo-db-v35` (unchanged — the saved theme and layout must survive the update, so the demo database is NOT reset), `smoke_test_322.py`, all 10 module ZIPs rebuilt at 3.0.22 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.21

One fix from your report:

- **Saved theme survives logout and login:** setting a theme right after a page loaded could still be overwritten by the saved preferences arriving a moment later — the change looked applied, then the page snapped back to the default, and the overwritten value was even saved back to the server, so the next login opened with the default theme too. A change made while the saved preferences are still loading now wins over the server copy, and it is pushed to the server as soon as the load finishes — so the theme you pick is the theme you get after logging in again, on the login page as well.
- **Version bump:** 3.0.21 everywhere, demo storage key `lmp-demo-db-v35` (unchanged — the saved theme must survive the update, so the demo database is NOT reset), `smoke_test_321.py`, all 10 module ZIPs rebuilt at 3.0.21 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.16

Google and GitHub settings get their own tabs, and backup codes get a second chance, as the user asked from his phone:

- **Separate Google and GitHub tabs:** the Google and GitHub OAuth cards no longer share the Telegram tab in Settings — each provider has its own tab with its own Save button, still main-admin-only, with the same client ID/secret keys and no backend change.
- **Backup codes, regenerated:** Profile can now mint a fresh set of backup codes (POST /2fa/regenerate, confirmed with a current authenticator code — never a backup code), for anyone who enabled 2FA earlier and never saved the codes.
- **Backup codes finally show:** enabling 2FA generated the codes but never displayed them — the box hid itself the moment 2FA switched on. The box now stays visible until dismissed with «I saved the codes», and the regenerated set shows the same way.
- **Change & forgot password:** Profile has a change-password section (current + new + confirm, POST /auth/change-password), and the login page has a forgot-password flow (POST /auth/forgot-password sends a single-use reset link that expires after an hour; POST /auth/reset-password sets the new password). The backend never reveals whether the email exists, and 2FA — if enabled — is still required at login after a reset.
- **Brute-force protection:** failed logins, 2FA verifications, password changes and bad reset tokens are counted per IP and per account; at the admin-set threshold (default 5 wrong passwords) the IP is banned and the account locked for the ban duration (default 15 minutes), returning 429 while banned. Both limits are main-admin-only settings in Settings → Security, which also lists the currently banned IPs with a manual unban button.
- **No more password autofill in secret fields:** every non-login secret field (Settings captcha/SMTP/Telegram/Google/GitHub, IPPanel, new-user password) now carries `autoComplete="new-password"`, so the browser stops filling the saved admin password into them; the login page still autofills correctly (`username` / `current-password`).
- **Version bump:** 3.0.16 everywhere, demo storage key `lmp-demo-db-v30`, `smoke_test_316.py`, all 10 module ZIPs rebuilt at 3.0.16 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.14

Login and update improvements, as the user asked:

- **2FA honours the email/SMS channel:** setup sends a code instead of an authenticator QR when email/SMS is the 2FA channel, login resends the code, and SMS codes can use an IPPanel pattern.
- **Telegram, Google and GitHub login:** social login with per-user linking from Profile.
- **Passwordless phone login:** email or phone as the login identifier.
- **About → Update installs and rebuilds first:** the in-app update now installs backend dependencies and rebuilds the frontend before restarting.
- **Version bump:** 3.0.14 everywhere, demo storage key `lmp-demo-db-v28`, `smoke_test_314.py`, all 10 module ZIPs rebuilt at 3.0.14 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## What's new in v3.0.13

Login page fix, as the user asked from his phone — the login page needed scroll because the login box sat too low:

- **Login fits without scroll on phones:** on short screens the hero and the form compact — the hero sizes to its content instead of a fixed 288px, the logo and slides shrink, and the form padding and vertical rhythm tighten — so the whole login page fits the viewport from 360x600 up, in both languages and both themes, with the desktop side-by-side layout unchanged.
- **Language menu no longer pushes the page:** on short screens the open language menu hides the hero lines instead of shifting them down 110px, so opening it never pushes the form below the fold.
- **Version bump:** 3.0.13 everywhere, demo storage key `lmp-demo-db-v27`, `smoke_test_313.py`, all 10 module ZIPs rebuilt at 3.0.13 parity. Older releases are in [CHANGELOG.md](CHANGELOG.md).

## Publishing news

The dashboard News section is fed by one file: [`news.json`](news.json) at the repo root. To publish news, edit that file in GitHub (web UI or a commit) — each item has an `id`, a `title` and `body` in English and Persian, a `date` (`YYYY-MM-DD`) and an optional `link`. The real backend reads the file on every request (cached by modification time), so the news appears on every panel dashboard with no deploy and no restart. The GitHub Pages demo reads the same file live from `raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/news.json`, so demo users see the new items too, with the seeded items as fallback when offline.

## Key Features
- **API Key Management:** Create, list, update and delete API keys with access rights, expiry, IP/domain/directory restrictions, single-use keys, and a daily request limit. Module-scoped keys (time-limited, optional HMAC signing + IP allowlist) are the only way modules connect.
- **License Management:** Create and filter licenses (all/active/inactive, created today/this week/this month), view details, edit in a popup, renew, reissue, validate (public endpoint), and track activations. Notes on products and licenses (toggleable).
- **Public license check:** `POST /api/licenses/validate` needs no key — blacklist, rate limit and locks still enforced.
- **Real SMS (IPPanel):** webservice + pattern sends and live balance, with Kavenegar/Faraz alongside; 2FA-via-SMS and per-event SMS notifications.
- **User Management:** Admin-only user CRUD with roles (admin/manager/support/viewer + custom roles); nobody can delete their own account or the last admin.
- **Roles:** Full CRUD for custom roles with permission lists; built-ins protected.
- **System Settings:** Predefined settings only (General, Language, Languages, Theme, Security, SMS, Email, Telegram tabs) — one Save button per form, toast confirmation, no delete.
- **CAPTCHA:** Custom models + Google reCAPTCHA v2/v3, server-side verified, off by default.
- **Maintenance mode:** Server-side guard with a custom message and admin bypass.
- **Notifications:** Bell + Notifications page; per-channel (email/SMS/Telegram) delivery and per-channel log streams.
- **Update Check:** Compare the running version against a configured latest version and record an applied update.
- **High Security:** JWT authentication (Bearer tokens), bcrypt password hashing, TOTP 2FA (+ email/SMS codes), and protected API routes. Security is the top priority: every release is checked against an adversarial test suite that must fail closed.
- **Modern UI:** Responsive, zero-scroll, tabbed and popup-split interface with a graphical dashboard; forty built-in theme presets plus a custom theme builder, stored separately per admin; full English/Persian UI with RTL.

---
## Project Layout

```
LicenseManagerPro/
├── backend/                 # FastAPI backend
│   ├── main.py              # App entrypoint, routers mounted under /api
│   ├── config.py            # Environment-based configuration (APP_VERSION = single version constant)
│   ├── database.py          # SQLAlchemy 2.x engine/session, seed_roles/seed_settings, escape_like
│   ├── models.py            # User, ApiKey (hashed), License, SystemSetting, Product, ProductGroup, BlacklistEntry, Notification, LicenseActivation, AuditLog, Role, UserSetting
│   ├── schemas.py           # Pydantic v2 schemas
│   ├── requirements.txt
│   ├── pyproject.toml       # ruff config (B008 ignored: FastAPI Depends idiom)
│   ├── Dockerfile
│   ├── .env.example
│   ├── routers/             # auth (+2FA), api_keys (+rotate), licenses, users, dashboard, settings, system, products, product_groups, blacklist, notifications, downloads, roles, search, audit_logs, languages, webhooks, sms (balance + test-send)
│   ├── services/            # api_keys (hashing/scopes/signing), licenses (validate + billing sync), users, settings, products, product_groups, blacklist, notifications, updates, downloads (direct GitHub URLs), webhooks (SSRF guard), license_security, roles, twofa, search, sms (provider abstraction), sms_ippanel (real IPPanel Edge client), service_status
│   ├── utils/               # auth (JWT + hashing), permissions (role permission lists), rate_limit (login lockout + 2FA bucket), module_auth (require_actor: JWT or module key)
│   └── tests/               # pytest suite (temporary SQLite DB; run one at a time — shared test.db)
├── frontend/                # React 18 frontend (react-scripts)
│   ├── package.json         # version = single frontend version constant
│   ├── public/index.html    # SVG favicon (logo.svg) + CSP meta tag
│   └── src/
│       ├── App.js           # Routes + ProtectedRoute (/roles, /profile)
│       ├── config.js        # API_BASE_URL (REACT_APP_API_URL or http://127.0.0.1:8000/api)
│       ├── index.js         # React 18 createRoot entrypoint; unregisters any service worker on load
│       ├── theme.js         # ThemeProvider (mode light/dark/auto + 10 presets + custom, per-user persist)
│       ├── pages/           # Login (animated hero + 2FA step + maintenance page), Dashboard (tabbed, customizable widgets, service status, SMS balance, sending charts), Products, Settings (tabs: General/Language/Languages/Theme/Security/SMS/Email/Telegram), LicenseList (edit in popup), APIKeyList (rotate + show-once), UserManagement, Roles, Profile (2FA setup), Languages, ApiDocs (tabbed, zero-scroll), About, Blacklist, Downloads (direct GitHub links), Notifications, ProductGroups
│       ├── components/      # Layout (sidebar + topbar: GlobalSearch, ThemeToggle, ProfileMenu), Wizard, NotificationsBell, ChipSelect, ToggleSwitch, Modal, Toast, ConfirmModal
│       ├── i18n/            # translations.js (en/fa, 877 keys) + LanguageContext
│       ├── styles/
│       └── utils/           # api.js (get/post/put/del), auth.js, demoData.js (in-browser mock, storage key lmp-demo-db-v28), format.js
├── modules/                 # Downloadable integrations, one per platform, each with version.json == app version
│   ├── whmcs/               # WHMCS server module (PHP, MVC) + version.json
│   ├── woocommerce/         # WordPress/WooCommerce plugin (PHP, MVC) + version.json
│   ├── wordpress/           # WordPress plugin, no WooCommerce (PHP, MVC) + version.json
│   ├── joomla/              # Joomla component (MVC) + version.json
│   ├── prestashop/          # PrestaShop module (MVC) + version.json
│   ├── magento/             # Magento 2 module (MVC) + version.json
│   ├── opencart/            # OpenCart extension (MVC) + version.json
│   ├── shopware/            # Shopware 6 plugin (MVC) + version.json
│   ├── drupal/              # Drupal module (MVC) + version.json
│   └── odoo/                # Odoo module (Python, MVC) + version.json
├── install.sh               # One-time interactive install wizard (see "Install on your own server")
├── scripts/
│   ├── update.sh            # Applies a staged release tarball (with member checks)
│   └── build-module-zips.sh # Builds dist/licensemanagerpro-<platform>-<version>.zip + manifest.json (verify version parity)
├── modules.json             # Module versions manifest (repo root; direct GitHub release-asset URLs)
├── docker-compose.yml       # Backend (+ optional MySQL via --profile mysql)
├── CHANGELOG.md             # Release history (v2.0.0 – v3.0.7; v3.0.8 lives above)
└── README.md
```

---

## Architecture

Layers and patterns (v3.0.0), so a new developer can follow the structure:

- **Backend — thin routers, fat services.** Route handlers only parse/authorize and delegate; all business logic lives in `services/` (one service per domain: licenses, api_keys, users, products, webhooks, sms, …). Services depend on abstractions where it matters: `require_actor` (in `utils/module_auth.py`) is the single dual-auth dependency for module-facing routes — JWT path and API-key path converge there, and every route declares exactly which permission or module scope it needs (`jwt_perm` / `module_scope`). The license-validate route is the deliberate exception: public by design, with the blacklist, rate limit and locks enforced inside the service.
- **Repository-ish data access:** queries live in the service that owns the entity (SQLAlchemy 2.x style, parameterized only — no raw SQL string building anywhere; `escape_like()` for every LIKE pattern). `ensure_schema()` auto-migrates existing databases on startup.
- **Strategy for license security:** `services/license_security.py` resolves the effective config (global → per-product override) and `validate_license` applies the strict/lenient strategy; modes are data (a settings JSON document), not branches scattered through handlers.
- **Observer / event dispatch:** `notify()` fans out notifications; webhook dispatch signs (HMAC-SHA256, constant-time compare on the receiving side) and records a `WebhookDelivery` row per attempt. Nothing in a request handler knows about delivery mechanics. SMS goes through the provider abstraction in `services/sms.py` (real IPPanel client in `services/sms_ippanel.py`); notification sending is gated per event and per channel.
- **Factory for key generation:** per-product key generators (prefix/segments/length) build keys with `secrets`; API-key secrets are generated with `secrets.token_urlsafe` and stored only as SHA-256 hashes.
- **Dependency injection:** FastAPI `Depends()` everywhere (DB session, current user, rate limiters, `require_actor`); services take a `Session` and never construct their own.
- **Frontend — presentational components + hooks/utils.** Pages own layout and data fetching; shared behavior lives in `components/` (ChipSelect, ToggleSwitch, Wizard, Modal) and `utils/` (api, auth, format, theme). State that must persist per user (theme, dashboard layout) goes through `PUT /users/me/preferences` with a localStorage fallback so demo mode works identically. No class components; no `var`; no `dangerouslySetInnerHTML` with user data anywhere. Zero scroll is structural: pages are flex columns that fill the content region, tall content scrolls inside its own block, and anything that does not fit is split (tabs, pagination, wizards, popups) — never squeezed.
- **Modules — one shared spec, native MVC per platform.** Every module implements the same contract (API-key auth, billing-cycle sync, optional HMAC signing, fail-closed on 401/403, TLS verified) in the platform's own MVC shape: Model = API client + data layer, Controller = admin/front handlers & hooks, View = templates. Shared behavior is specified once (see `backend/services/api_keys.py` for the signing algorithm and `modules.json` for versions); no module invents its own auth.
- **Clean-code rules enforced in review:** SOLID (single responsibility per file), DRY (shared helpers, no duplicated validation), no magic numbers/strings (constants in `config.py` / service modules), no dead code, no commented-out blocks, no TODOs in shipped code, full type hints on new Python, linted with ruff (`backend/pyproject.toml`; `ruff check` clean) and formatted with `ruff format` on all new files. The legacy backend was not reformatted wholesale (65 files predate the formatter) — new code follows the formatter; a full-repo format pass is a future cleanup, not a release blocker.
- **Versioning:** one version constant per side — `APP_VERSION` in `backend/config.py`, `version` in `frontend/package.json`, `modules.json` + every `modules/<platform>/version.json`, and the demo storage key `lmp-demo-db-v28` in `frontend/src/utils/demoData.js` (increment the suffix each release).

---

## Setup

### 1. Clone the repository

```bash
git clone https://github.com/rzatkv/LicenseManagerPro.git
cd LicenseManagerPro
```

### 2. Backend

```bash
cd backend
cp .env.example .env
# Edit .env: set a long random SECRET_KEY (required in production).
# DATABASE_URL defaults to SQLite (sqlite:///./license_manager.db) and
# works out of the box. For MySQL set e.g.:
#   DATABASE_URL=mysql+pymysql://user:password@localhost:3306/license_manager
python -m venv ../.venv
../.venv/bin/pip install -r requirements.txt
../.venv/bin/uvicorn main:app --reload
```

The API runs at **http://127.0.0.1:8000** — Swagger UI at
[http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

### 3. Frontend

```bash
cd ../frontend
npm install
npm start
```

The app runs at **http://localhost:3000**. To point it at a different
backend, create `frontend/.env` with:

```
REACT_APP_API_URL=http://127.0.0.1:8000/api
```

### 4. Docker (alternative)

```bash
# SQLite backend only:
docker compose up --build
# With MySQL instead of SQLite (set DATABASE_URL/SECRET_KEY in .env first):
docker compose --profile mysql up --build
```

---

## First Admin Account

There is deliberately **no default password**. On first startup the server
logs a message telling you to create the first admin. With no users in the
database, registration is open (no token needed) and always creates an admin:

```bash
curl -X POST http://127.0.0.1:8000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email": "admin@example.com", "password": "choose-a-strong-password"}'
```

Afterwards registration requires an admin JWT. Log in to get a token:

```bash
curl -X POST http://127.0.0.1:8000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email": "admin@example.com", "password": "choose-a-strong-password"}'
# => {"access_token": "...", "token_type": "bearer"}
```

Send the token as `Authorization: Bearer <token>` on protected routes.

---

## API Endpoints

All routes live under `/api`. Protected routes require a JWT Bearer token,
except where noted.

### Authentication
- **POST** `/api/auth/login` — Authenticate and return a JWT access token.
- **POST** `/api/auth/register` — Create a user. Open only when no users exist yet (first-admin bootstrap, always admin); afterwards requires an admin token.

### API Key Management
- **GET** `/api/api-keys?skip=&limit=&search=` — List API keys (paginated).
- **POST** `/api/api-keys` — Create an API key (a random key is generated when `key` is omitted).
- **GET** `/api/api-keys/{id}` — Get one API key.
- **PUT** `/api/api-keys/{id}` — Update an API key.
- **DELETE** `/api/api-keys/{id}` — Delete an API key.
- **GET** `/api/api-keys/check-access` — Validate a key (public; send the key in the `api-key` header, optional `domain`/`directory` query params). Enforces expiry, single-use consumption, IP/domain/directory restrictions, and the daily request limit.

### License Management
- **GET** `/api/licenses?filter=&status=&search=` — List licenses. `filter` is `all` (default), `active`, `inactive`, `daily`, `weekly`, or `monthly`.
- **POST** `/api/licenses` — Create a license (a key is generated when omitted).
- **GET** `/api/licenses/{id}` — Get one license.
- **PUT** `/api/licenses/{id}` — Update a license (product, billing cycle, owner, status, expiry, max activations, locks, notes).
- **DELETE** `/api/licenses/{id}` — Delete a license.
- **POST** `/api/licenses/{id}/renew` — Extend expiry (`{"extend_days": 30}`).
- **POST** `/api/licenses/{id}/reissue` — Issue a new key (the old one stops working; blocked when the product's max-reissues limit is reached).
- **GET** `/api/licenses/{id}/activations` — List activation instances.
- **POST** `/api/licenses/{id}/activations` — Register an activation (`{"fingerprint": "...", "label": "..."}`; same fingerprint returns the existing record).
- **DELETE** `/api/licenses/{id}/activations/{activation_id}` — Remove one activation (frees a slot).
- **POST** `/api/licenses/validate` — **Public: no API key, no JWT.** Validate a license key (`{"key": "...", "domain": "...", "ip": "...", "install_path": "..."}`). The blacklist always applies; 60 checks/min per IP; domain/IP/install-path locks enforced (strict or lenient).

### Product Groups
- **GET** `/api/product-groups` — List groups (sorted by `sort_order`).
- **POST** `/api/product-groups` — Create a group (admin/manager).
- **PUT** `/api/product-groups/{id}` — Update a group.
- **DELETE** `/api/product-groups/{id}` — Delete a group (400 while products reference it).
- Products accept `group_id` on create/update, and `GET /api/products?group_id=` filters by group; `?slug=` looks a product up by exact slug (used by the WHMCS module and the WooCommerce plugin).

### Blacklist (admin only)
- **GET** `/api/blacklist?type=` — List entries.
- **POST** `/api/blacklist` — Add an entry (`{"type": "ip"|"domain", "value": "203.0.113.0/24", "reason": "..."}`).
- **DELETE** `/api/blacklist/{id}` — Remove an entry.
- Enforcement: license validate and API-key check-access reject a blacklisted IP (exact or CIDR) or domain (exact or subdomain) with reason `blocked: blacklisted`.

### SMS (admin only)
- **GET** `/api/sms/balance` — The active provider's credit balance (`{provider, configured, active, available, credit, unit, checked_at, cached}`; cached ~5 minutes; `not_configured` when no key is set).
- **POST** `/api/sms/test` — Really send a test SMS through the active provider (`{"to": "...", "message": "..."}`).

### Notifications
- **GET** `/api/notifications?skip=&limit=` — Unread first, then newest (`{notifications, total, unread}`).
- **POST** `/api/notifications/{id}/read` — Mark one read.
- **POST** `/api/notifications/read-all` — Mark all visible notifications read.

### Downloads
- **GET** `/api/downloads` — List the downloadable modules (`{id, name, version, description, updated_at}`).
- **GET** `/api/downloads/{module_id}` — Stream the module as a ZIP (404 for unknown id).
- **GET** `/api/downloads/versions` — Local versions plus the latest versions from the GitHub `modules.json` manifest.

### Users
- **GET** `/api/users/me` — The currently authenticated user.
- **GET** `/api/users` — List users (admin only).
- **POST** `/api/users` — Create a user with email, password and role (admin only).
- **PUT** `/api/users/{id}` — Update role / active flag (admin only).
- **DELETE** `/api/users/{id}` — Delete a user (admin only; not yourself, not the last admin).

### Dashboard
- **GET** `/api/dashboard/summary` — `{apiKeysCount, usersCount, activeLicenses, inactiveLicenses}` (admin only).
- **GET** `/api/dashboard/license-trend?days=14` — `{points: [{date, count}]}` of licenses created per day (admin only).

### System Settings
- **GET** `/api/settings` — All settings as a `{key: value}` object (secret-looking keys hidden from users without `settings:write`).
- **GET** `/api/settings/{key}` — One setting.
- **PUT** `/api/settings/{key}` — Update one **predefined** setting (`{"key": ..., "value": ...}`). Unknown keys are rejected (404) and system-managed keys with 400; settings can never be created or deleted through the API.

### System Updates
- **GET** `/api/system/info` — `{version, lastUpdated}` (admin only).
- **GET** `/api/system/check-updates` — `{updateAvailable, currentVersion, latestVersion}` (admin only). Compares the running version with the `latest_version` setting.
- **GET** `/api/system/update-check` — Live check against the GitHub releases API: `{current_version, latest_version, update_available, release_url, release_notes, published_at, error}` (admin/manager). On GitHub API failure it returns `update_available: false` with an error note and never raises.
- **POST** `/api/system/update` — Download the latest release tarball into `./updates/` (verified as a gzip tarball), record it in the `latest_version` setting, and return `{staged, version, next_step}` (admin only). The actual apply is `scripts/update.sh` — it extracts the tarball over the install directory excluding `.env`, `*.db` and `updates/`, then restarts the `license-manager` systemd unit if one exists. The backend runs the script automatically only when `LMP_ALLOW_SELF_UPDATE=1`; otherwise run the printed command by hand:

```bash
bash scripts/update.sh
```

---

## Modules

Ten platform modules live in `modules/`, one per platform, each with `version.json` == the app version. They are downloadable from the admin panel (**Downloads** page), which links **directly to the GitHub release asset** for the installed app version (version parity) — or from the GitHub release itself. Each module's ZIP is built by `bash scripts/build-module-zips.sh` (into `dist/`, never committed). Versions are tracked in `modules.json` at the repo root.

**All modules connect with an API key only — never an admin email/password.** Create a module-scoped key in the panel (API Keys → module-key toggle, 30/90/180/365-day expiry), copy the secret once, paste it into the module settings with the backend URL, and optionally enable signed requests (HMAC) and an IP allowlist. See the in-app API Docs → "Module authentication" section. Each module's README documents its own install + mapping flow.

| Platform | Directory | What it does |
|---|---|---|
| WHMCS | `modules/whmcs/` | Server module: full lifecycle (Create/Suspend/Unsuspend/Terminate/Renew/ChangePackage), product picked from a live dropdown of the backend's products, Test connection |
| WooCommerce | `modules/woocommerce/` | Mints one license per mapped line item on order completion; My Account → Licenses tab |
| WordPress (no WooCommerce) | `modules/wordpress/` | License minting on demand, `[lmp_licenses]` shortcode, My Licenses page |
| Joomla | `modules/joomla/` | Component with MVC + admin config; license actions via the API |
| PrestaShop | `modules/prestashop/` | Mints a license when an order reaches a paid status |
| Magento | `modules/magento/` | Magento 2 module: mints on order paid, admin config |
| OpenCart | `modules/opencart/` | Extension: admin settings, minting on order completion |
| Shopware | `modules/shopware/` | Shopware 6 plugin: mints on order placed/paid |
| Drupal | `modules/drupal/` | Settings form + `/user/licenses` page |
| Odoo | `modules/odoo/` | License model, portal page, minting on sale order confirmation |

> **Note:** the PHP modules are not linted in this repo's CI (no PHP in the development VM) — they were reviewed by hand and balance-checked. The modules were NOT tested against live WHMCS/Joomla/PrestaShop/Magento/OpenCart/Shopware/Drupal/Odoo installs in this VM — test them against a real install before going live. Shared behavior (signing, cycle mapping, fail-closed on 401/403) is logic-tested where possible; see each module's README for its honest test status.

---

## Testing

Backend tests use pytest against a temporary SQLite database (no MySQL needed). **Run only one pytest process at a time** — the suite shares one `tests/test.db` file and concurrent runs collide on it.

```bash
cd backend
../.venv/bin/python -m pytest tests/ -q
```

Frontend checks (all must pass before a release):

```bash
cd frontend
npm run check-i18n   # every key exists in en and fa (877 keys)
npm run check-demo   # the in-browser demo mock (search, roles, 2FA, license security, billing sync, API-key rotation, downloads)
npm run build        # normal build
REACT_APP_DEMO_MODE=true npm run build   # demo build; the bundle must contain the current lmp-demo-db-vN key
```

Live smoke test (35 checks, spins up the real backend on a temp DB): `python backend/smoke_test_300.py` — **35 passed**.

Lint (backend): `ruff check backend/` and `ruff format --check` on the new files — see `backend/pyproject.toml`. Module ZIPs: `bash scripts/build-module-zips.sh` (verifies `version.json` == app version in every ZIP). Install script: `bash -n install.sh` + `bash install.sh --dry-run`.

---

## Contributors
- **Reza Karimi** - [rzatkv](https://github.com/rzatkv)

---

## License

This project is licensed under the [MIT License](https://opensource.org/licenses/MIT).

---
<div dir="rtl" lang="fa">

<a id="فارسی"></a>
# لایسنس منیجر پرو

**لایسنس منیجر پرو** یک سیستم جامع برای مدیریت کلیدهای API، لایسنس‌ها و تنظیمات سیستم است. این ابزار به‌طور خاص برای تیم‌ها و سازمان‌ها طراحی شده و مدیریت دقیق و امن دسترسی به نرم‌افزار و مجوزهای کاربر را فراهم می‌کند. فرانت‌اند با **React.js** و بک‌اند با **FastAPI** ساخته شده است و کارایی و انعطاف‌پذیری بالایی دارد. بررسی لایسنس یک فراخوانی عمومی است (بدون کلید API و بدون JWT) و بلاک‌لیست و قفل‌های لایسنس همچنان اعمال می‌شوند؛ بقیهٔ کارها به JWT یا کلید ماژول نیاز دارند.

[English](#english) | [فارسی](#فارسی)

## نسخهٔ آزمایشی زنده

نسخهٔ فرانت‌اند را مستقیم در مرورگر امتحان کنید — بدون نصب، بدون بک‌اند:

**https://rzatkv.github.io/LicenseManagerPro/**

این نسخه در حالت آزمایشی اجرا می‌شود: همهٔ فراخوانی‌های API را یک موک داخل مرورگر پاسخ می‌دهد (`frontend/src/utils/demoData.js`)، پس می‌توانید با حساب آزمایشی از پیش پرشده (`demo@demo.com` / `demo1234`) وارد شوید، داشبورد را ببینید، لایسنس و کلید API بسازید/حذف کنید و کاربران را مدیریت کنید. داده‌های نمونه فقط در مرورگر خودتان (localStorage) ذخیره می‌شوند؛ هیچ‌چیز از دستگاه شما خارج نمی‌شود. فرانت‌اند به‌صورت PWA هم قابل نصب است (مانیفست + سرویس‌ورکر + آیکن‌ها) — با «Install app» در مرورگر آن را به صفحهٔ اصلی اضافه کنید. برای اجرای همین نسخهٔ آزمایشی به‌صورت محلی: `cd frontend && REACT_APP_DEMO_MODE=true npm run build` (یا `npm start` با `REACT_APP_DEMO_MODE=true`). استقرار با `.github/workflows/pages-demo.yml` خودکار است؛ تنظیم یک‌بارهٔ مخزن: Settings → Pages → Source: GitHub Actions.

---

## تازه‌های نسخهٔ ۳٫۰٫۲

دور اصلاح اسکرول برای دو موردی که کاربر بلافاصله بعد از بررسی نسخهٔ ۳٫۰٫۱ از تلفن خودش گزارش کرد — بدون ویژگی جدید:

- **صفحه‌ها وقتی محتوا جا نمی‌شود اسکرول می‌شوند:** پوستهٔ برنامه (`Layout.css`) به‌عمد `.layout-content { overflow: hidden }` داشت، و پیمایش مسیرها سرریز سند (۰) را می‌سنجید — کور در برابر خرابی واقعی: هر چیزی بلندتر از ویوپورت بدون هیچ ظرف اسکرولی بریده می‌شد، پس دکمه‌های دسترسی سریع داشبورد نیم‌بریده و دست‌نیافتنی می‌ماندند. کاربر قانون نسخهٔ ۳٫۰٫۰ را اصلاح کرد: اسکرول صفر همچنان هدف طراحی است (محتوا را با تب، صفحه‌بندی، ویزارد و پنجره تقسیم کنید تا صفحه‌ها جا شوند)، اما اسکرول شبکهٔ امنیت اجباری است — محتوای بریده و دست‌نیافتنی هرگز قابل قبول نیست. `.layout-content` حالا `overflow-y: auto` است (با `-webkit-overflow-scrolling: touch`)؛ فقط موقع سرریز فعال می‌شود، و صفحه‌هایی که جا می‌شوند دقیقاً مثل قبل بدون اسکرول می‌مانند.
- **تب‌های داشبورد در همهٔ عرض‌ها می‌پیچند:** نوار فقط تا ۶۴۰ پیکسل می‌پیچید؛ بالاتر از آن `overflow-x: auto` با اسکرول‌بار پنهان بود، پس در تلفن افقی (~۸۰۰ پیکسل) تب‌ها در لبهٔ نوار بریده می‌شدند بدون هیچ نشانه‌ای. نوار حالا بی‌قید می‌پیچد — یک ردیف دوم ارزان‌تر از تبی است که نمی‌بینید.
- **تب‌های مستندات API هم می‌پیچند:** `.docs-tabs` در همهٔ عرض‌ها تک‌ردیفه و قابل اسکرول با اسکرول‌بار پنهان بود، و قرص ردیف دوم «API keys — the X-API-Key mechanism» نیم‌بریده بیرون از صفحه بود، وسط کلمه بریده می‌شد. هر دو ردیف تب مستندات حالا می‌پیچند (اسکرول عمودی داخلی صفحهٔ مستندات دست‌نخورده است).
- **همهٔ نوارهای تب بررسی شدند:** `.mini-tabs` (کانال‌های تاریخچه فعالیت‌ها، زیرتب‌های داشبورد، زیرتب‌های تنظیمات، درباره، مستندات API — ۱۷ کاربرد) حالا بی‌قید می‌پیچد؛ `.settings-tabs` و نوار ابزار اعلان‌ها از قبل می‌پیچیدند و بررسی شد که همان‌طور بمانند. هیچ نوار تبی در هیچ‌جا نباید با اسکرول‌بار پنهان در ۳۶۰ تا ۱۹۲۰ پیکسل یا در حالت افقی بریده شود.
- **فاصلهٔ ناوبری پایین بررسی شد:** بعد از فعال‌شدن اسکرول، آخرین محتوای هر صفحه — به‌ویژه دکمه‌های دسترسی سریع نمای کلی داشبورد — بررسی شد که با اسکرول تا انتها در ۳۶۰×۷۰۰ و ۸۰۰×۳۶۰ افقی کاملاً دسترس‌پذیر باشد، با ۶۴ پیکسل پدینگ پایین دست‌نخورده.
- **بالابردن نسخه:** ۳٫۰٫۲ در همه‌جا، کلید ذخیرهٔ آزمایشی `lmp-demo-db-v16`، `smoke_test_302.py`، موکِ نسخهٔ بعدی ۳٫۰٫۳، هر ۱۰ فایل ZIP ماژول با هم‌ترازی ۳٫۰٫۲ بازسازی شد. نسخه‌های قدیمی در [CHANGELOG.md](CHANGELOG.md) هستند.

## ویژگی‌های کلیدی
- **مدیریت کلید API:** ساخت، فهرست، به‌روزرسانی و حذف کلیدهای API با حقوق دسترسی، انقضا، محدودیت IP/دامنه/دایرکتوری، کلید یک‌بارمصرف و محدودیت درخواست روزانه. کلیدهای ماژول (زمان‌دار، امضای HMAC اختیاری + فهرست مجاز IP) تنها راه اتصال ماژول‌ها هستند.
- **مدیریت لایسنس:** ساخت و فیلتر لایسنس‌ها (همه/فعال/غیرفعال، امروز/این هفته/این ماه)، مشاهدهٔ جزئیات، ویرایش در پنجرهٔ بازشو، تمدید، صدور دوباره، اعتبارسنجی (اندپوینت عمومی) و ردیابی فعال‌سازی‌ها. یادداشت روی محصولات و لایسنس‌ها (قابل خاموش‌کردن).
- **بررسی عمومی لایسنس:** `POST /api/licenses/validate` کلید نمی‌خواهد — بلاک‌لیست، محدودیت نرخ و قفل‌ها همچنان اعمال می‌شوند.
- **پیامک واقعی (آی‌پی‌پنل):** ارسال وب‌سرویس + الگو و موجودی زنده، همراه کاوه‌نگار/فراز؛ ورود دومرحله‌ای با پیامک و اعلان پیامکی هر رویداد.
- **مدیریت کاربر:** CRUD کاربران فقط برای مدیر با نقش‌ها (مدیر/مدیر میانی/پشتیبان/بیننده + نقش‌های سفارشی)؛ هیچ‌کس نمی‌تواند حساب خودش یا آخرین مدیر را حذف کند.
- **نقش‌ها:** CRUD کامل نقش‌های سفارشی با فهرست دسترسی؛ نقش‌های داخلی محافظت‌شده‌اند.
- **تنظیمات سیستم:** فقط تنظیمات از پیش تعریف‌شده (تب‌های عمومی، زبان، زبان‌ها، تم، امنیت، پیامک، ایمیل، تلگرام) — یک دکمهٔ ذخیره در هر فرم، تأیید با توست، بدون حذف.
- **کپچا:** مدل‌های سفارشی + گوگل reCAPTCHA نسخهٔ ۲ و ۳، اعتبارسنجی سمت سرور، پیش‌فرض خاموش.
- **حالت تعمیرات:** نگهبان سمت سرور با پیام دلخواه و عبور مدیر.
- **اعلان‌ها:** زنگ + صفحهٔ اعلان‌ها؛ تحویل هر کانال (ایمیل/پیامک/تلگرام) و لاگ‌های هر کانال.
- **بررسی به‌روزرسانی:** مقایسهٔ نسخهٔ در حال اجرا با آخرین نسخهٔ پیکربندی‌شده و ثبت به‌روزرسانی اعمال‌شده.
- **امنیت بالا:** احراز هویت JWT (توکن Bearer)، هش رمز عبور bcrypt، ورود دومرحله‌ای TOTP (+ کد ایمیل/پیامک) و مسیرهای محافظت‌شده. امنیت بالاترین اولویت است: هر انتشار با یک مجموعهٔ تست خصمانه بررسی می‌شود که باید بسته (fail closed) بماند.
- **رابط کاربری مدرن:** واکنش‌گرا، بدون اسکرول، تب‌دار و پنجره‌ای با داشبورد گرافیکی؛ ده پیش‌تنظیم تم + سازندهٔ تم سفارشی، ذخیره‌شده جداگانه برای هر مدیر؛ رابط کامل فارسی/انگلیسی با راست‌به‌چپ.

## راه‌اندازی (خلاصه)

```bash
git clone https://github.com/rzatkv/LicenseManagerPro.git
cd LicenseManagerPro
cd backend && cp .env.example .env   # یک SECRET_KEY طولانی و تصادفی بگذارید
python -m venv ../.venv && ../.venv/bin/pip install -r requirements.txt
../.venv/bin/uvicorn main:app --reload   # API روی http://127.0.0.1:8000
cd ../frontend && npm install && npm start   # برنامه روی http://localhost:3000
```

اولین حساب مدیر: رمز پیش‌فرضی وجود ندارد. وقتی پایگاه داده خالی است، ثبت‌نام باز است و همیشه مدیر می‌سازد؛ بعد از آن ثبت‌نام به توکن JWT مدیر نیاز دارد. جزئیات کامل در بخش انگلیسی بالا (Setup / First Admin Account) آمده است.

## ماژول‌ها

ده ماژول برای WHMCS، ووکامرس، وردپرس، جوملا، پرستاشاپ، مجنتو، اپن‌کارت، شاپ‌ور، دروپال و اودو — هر کدام با `version.json` برابر نسخهٔ برنامه — از صفحهٔ **دانلودها** در پنل مدیریت قابل دریافت‌اند (پیوند مستقیم به فایل ضمیمهٔ انتشار گیت‌هاب برای همان نسخه). همهٔ ماژول‌ها فقط با کلید API متصل می‌شوند — هرگز با ایمیل/رمز عبور مدیر.

## آزمایش‌ها

- بک‌اند: `cd backend && ../.venv/bin/python -m pytest tests/ -q` — **۲۸۴ تست، همه قبول**.
- فرانت‌اند: `npm run check-i18n` (۸۷۷ کلید) و `npm run check-demo` (۸۵ بررسی) — همه قبول.
- تست دود زنده: `python backend/smoke_test_300.py` — **۳۵ بررسی، همه قبول**.

## مشارکت‌کنندگان
- **رضا کریمی** - [rzatkv](https://github.com/rzatkv)

## مجوز

این پروژه تحت [مجوز MIT](https://opensource.org/licenses/MIT) منتشر شده است.

</div>
