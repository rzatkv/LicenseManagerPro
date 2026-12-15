[English](#english) | [فارسی](#فارسی)

![License Manager Pro](docs/banner.svg)

<a id="english"></a>
# License Manager Pro

**License Manager Pro** is a product-license verification system with an admin panel under `/admin`. Built with **React.js** on the frontend and **FastAPI** on the backend. The only public API is the product license check (`POST /api/licenses/validate`, no API key, no JWT) with the blacklist and license locks still enforced; every other endpoint is internal to the admin panel and needs a JWT. There are no API keys, no downloadable addons/modules, and no license-management menu or endpoints.

## Live demo

Try the frontend right in your browser — no install, no backend needed:

**https://rzatkv.github.io/LicenseManagerPro/**

It runs in demo mode: every API call is answered by an in-browser mock (`frontend/src/utils/demoData.js`), so you can log in with the prefilled demo account (`demo@demo.com` / `demo1234`), browse the dashboard and manage products and users. The sample data is stored only in your own browser (localStorage); nothing leaves your machine. The frontend is also installable as a PWA (manifest + service worker + app icons) — use "Install app" in your browser to add it to your home screen. To run the same demo locally: `cd frontend && NEXT_PUBLIC_DEMO_MODE=true NEXT_PUBLIC_BASE_PATH=/LicenseManagerPro npm run build` (or `npm start` with `NEXT_PUBLIC_DEMO_MODE=true`). Deployment is automated by `.github/workflows/pages-demo.yml`; one-time repo setup: Settings → Pages → Source: GitHub Actions.

---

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
- **Public license check (the only public API):** `POST /api/licenses/validate` needs no key — blacklist, 60/min-per-IP rate limit and domain/IP/install-path locks still enforced. License records remain in the database for verification; there is no license-management UI or CRUD API.
- **No addons:** no downloadable modules/plugins for external systems and no API keys.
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
│   ├── routers/             # auth (+2FA), licenses (validate only), users, dashboard, settings, system, products, product_groups, blacklist, notifications, roles, search, audit_logs, languages, webhooks, sms, control center (firewall/network/database/terminal/monitor/waf/cron/ftp/ssl), ippanel, jibit
│   ├── services/            # licenses (validate + billing sync), users, settings, products, product_groups, blacklist, notifications, updates, webhooks (SSRF guard), license_security, roles, twofa, search, sms, service_status, control-center services
│   ├── utils/               # auth (JWT + hashing), permissions (role permission lists), rate_limit
│   └── tests/               # pytest suite (temporary SQLite DB; run one at a time — shared test.db)
├── frontend/                # React 19 frontend (Next.js 16.5.1, static export)
│   ├── package.json         # version = single frontend version constant
│   ├── public/              # logo.svg, theme-init.js, branding-init.js, manifest.json, .nojekyll
│   └── src/
│       ├── app/             # App Router routes + root layout (providers, pre-paint scripts, CSP meta)
│       ├── config.js        # API_BASE_URL (NEXT_PUBLIC_API_URL or http://127.0.0.1:8000/api)
│       ├── app/providers.js # Providers + mount gate; unregisters any service worker on load
│       ├── theme.js         # ThemeProvider (mode light/dark/auto + 10 presets + custom, per-user persist)
│       ├── views/           # Login, Dashboard, Products, Settings, UserManagement, Roles, Profile, ApiDocs, About, Blacklist, Notifications, ProductGroups, control-center pages
│       ├── components/      # Layout (sidebar + topbar: GlobalSearch, ThemeToggle, ProfileMenu), Wizard, NotificationsBell, ChipSelect, ToggleSwitch, Modal, Toast, ConfirmModal
│       ├── i18n/            # translations.js (en/fa, 877 keys) + LanguageContext
│       ├── styles/
│       └── utils/           # api.js (get/post/put/del), auth.js, demoData.js (in-browser mock, storage key lmp-demo-db-v28), format.js
├── install.sh               # One-time interactive install wizard (see "Install on your own server")
├── scripts/
│   ├── update.sh            # Applies a staged release tarball (with member checks)
├── docker-compose.yml       # Backend (+ optional MySQL via --profile mysql)
├── CHANGELOG.md             # Release history (v2.0.0 – v3.0.7; v3.0.8 lives above)
└── README.md
```

---

## Architecture

Layers and patterns (v3.0.0), so a new developer can follow the structure:

- **Backend — thin routers, fat services.** Route handlers only parse/authorize and delegate; all business logic lives in `services/`. Admin-panel routes require a JWT (plus a permission where noted). The single public route is `POST /api/licenses/validate`: public by design, with the blacklist, rate limit and locks enforced inside the service. There is no API-key/module authentication.
- **Repository-ish data access:** queries live in the service that owns the entity (SQLAlchemy 2.x style, parameterized only — no raw SQL string building anywhere; `escape_like()` for every LIKE pattern). `ensure_schema()` auto-migrates existing databases on startup.
- **Strategy for license security:** `services/license_security.py` resolves the effective config (global → per-product override) and `validate_license` applies the strict/lenient strategy; modes are data (a settings JSON document), not branches scattered through handlers.
- **Observer / event dispatch:** `notify()` fans out notifications; webhook dispatch signs (HMAC-SHA256, constant-time compare on the receiving side) and records a `WebhookDelivery` row per attempt. Nothing in a request handler knows about delivery mechanics. SMS goes through the provider abstraction in `services/sms.py` (real IPPanel client in `services/sms_ippanel.py`); notification sending is gated per event and per channel.
- **Factory for key generation:** per-product license-key generators (prefix/segments/length) build keys with `secrets`.
- **Dependency injection:** FastAPI `Depends()` everywhere (DB session, current user, rate limiters); services take a `Session` and never construct their own.
- **Frontend — presentational components + hooks/utils.** Pages own layout and data fetching; shared behavior lives in `components/` (ChipSelect, ToggleSwitch, Wizard, Modal) and `utils/` (api, auth, format, theme). State that must persist per user (theme, dashboard layout) goes through `PUT /users/me/preferences` with a localStorage fallback so demo mode works identically. No class components; no `var`; no `dangerouslySetInnerHTML` with user data anywhere. Zero scroll is structural: pages are flex columns that fill the content region, tall content scrolls inside its own block, and anything that does not fit is split (tabs, pagination, wizards, popups) — never squeezed.
- **Clean-code rules enforced in review:** SOLID (single responsibility per file), DRY (shared helpers, no duplicated validation), no magic numbers/strings (constants in `config.py` / service modules), no dead code, no commented-out blocks, no TODOs in shipped code, full type hints on new Python, linted with ruff (`backend/pyproject.toml`; `ruff check` clean) and formatted with `ruff format` on all new files. The legacy backend was not reformatted wholesale (65 files predate the formatter) — new code follows the formatter; a full-repo format pass is a future cleanup, not a release blocker.
- **Versioning:** one version constant per side — `APP_VERSION` in `backend/config.py`, `version` in `frontend/package.json`, and the demo storage key `lmp-demo-db-v28` in `frontend/src/utils/demoData.js` (increment the suffix each release).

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
NEXT_PUBLIC_API_URL=http://127.0.0.1:8000/api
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

All routes live under `/api`. The admin panel is at `/admin`; its routes
are internal and require a JWT Bearer token. The **only public/external
API** is product license verification:

### Authentication
- **POST** `/api/auth/login` — Authenticate and return a JWT access token.
- **POST** `/api/auth/register` — Create a user. Open only when no users exist yet (first-admin bootstrap, always admin); afterwards requires an admin token.

### Product license verification (public)
- **POST** `/api/licenses/validate` — **Public: no API key, no JWT.** Validate a product license key (`{"key": "...", "domain": "...", "install_path": "..."}`; an `ip` field is accepted but ignored — the IP lock/blacklist use the observed connection IP). Answers 200 with `{valid, detail, license, grace, warnings}` (`license` is minimal info or `null`); 422 for a malformed body, 429 past 60 checks/min per IP, 503 in maintenance mode. The blacklist always applies; domain/IP/install-path locks are enforced (strict or lenient/grace). Full reference: the in-app **API Docs** page (`/admin/docs`).

There are no other public endpoints: no API keys, no check-access, no
license CRUD, no module/addon downloads.

### Product Groups
- **GET** `/api/product-groups` — List groups (sorted by `sort_order`).
- **POST** `/api/product-groups` — Create a group (admin/manager).
- **PUT** `/api/product-groups/{id}` — Update a group.
- **DELETE** `/api/product-groups/{id}` — Delete a group (400 while products reference it).
- Products accept `group_id` on create/update, and `GET /api/products?group_id=` filters by group; `?slug=` looks a product up by exact slug. Product reads are admin-panel (JWT) only.

### Blacklist (admin only)
- **GET** `/api/blacklist?type=` — List entries.
- **POST** `/api/blacklist` — Add an entry (`{"type": "ip"|"domain", "value": "203.0.113.0/24", "reason": "..."}`).
- **DELETE** `/api/blacklist/{id}` — Remove an entry.
- Enforcement: license validate rejects a blacklisted IP (exact or CIDR) or domain (exact or subdomain) with `valid: false`, detail `blocked: blacklisted`.

### SMS (admin only)
- **GET** `/api/sms/balance` — The active provider's credit balance (`{provider, configured, active, available, credit, unit, checked_at, cached}`; cached ~5 minutes; `not_configured` when no key is set).
- **POST** `/api/sms/test` — Really send a test SMS through the active provider (`{"to": "...", "message": "..."}`).

### Notifications
- **GET** `/api/notifications?skip=&limit=` — Unread first, then newest (`{notifications, total, unread}`).
- **POST** `/api/notifications/{id}/read` — Mark one read.
- **POST** `/api/notifications/read-all` — Mark all visible notifications read.

### Users (admins)
- **GET** `/api/users/me` — The currently authenticated user.
- **GET** `/api/users` — List admins (admin only).
- **POST** `/api/users` — Create an admin with email, password and role (admin only).
- **PUT** `/api/users/{id}` — Update role / active flag (admin only).
- **DELETE** `/api/users/{id}` — Delete an admin (admin only; not yourself, not the last admin).

### Customers
Customers (natural حقیقی / legal حقوقی persons; legal customers carry Jibit getLegalIdentity company info + representative fields, and an inactive company cannot be registered) are a distinct entity from admin users; admin-side only for now. Categorized permissions `customers:read/create/update/delete/verify` (default none, main admin via `*`).
- **GET** `/api/customers` — List customers (`search`, `status`, `mobile_verified`, `email_verified`, `group_id` filters; `skip`/`limit` + `X-Total-Count`).
- **POST** `/api/customers` — Create a customer (personal details, address, group, placeholder permission flags, optional password).
- **GET** `/api/customers/{id}` — Rich customer detail (age computed from birth date; verification + Shahkar state; never secrets).
- **PUT** `/api/customers/{id}` — Update a customer (changing mobile/email resets its verification).
- **DELETE** `/api/customers/{id}` — Delete a customer.
- **GET/POST** `/api/customers/groups`, **PUT/DELETE** `/api/customers/groups/{id}` — Minimal customer groups.
- **POST** `/api/customers/postal-lookup` — Jibit postal-code inquiry filling the address fields (needs `jibit:query` + the Jibit feature on).
- **POST** `/api/customers/legal-lookup` — Jibit getLegalIdentity inquiry filling the company fields (same gates); list filter `customer_type=natural|legal`.
- **POST** `/api/customers/{id}/password` — Admin sets the customer password (hashed, audit-logged, never shown).
- **POST** `/api/customers/{id}/2fa/setup|enable|disable` — Customer TOTP provisioning (QR/secret shown once, backup codes on enable).
- **POST** `/api/customers/{id}/mobile/send-otp` + `/mobile/confirm` — IPPanel OTP (dedicated `customer_sms_*` pattern/text settings, login-SMS OTP policy), then Jibit Shahkar match stored on the customer.
- **POST** `/api/customers/{id}/email/send|confirm|mark-verified` — Email verification code/token (editable `customer_email_verification` template) or manual mark.

### Dashboard
- **GET** `/api/dashboard/summary` — `{usersCount, productsCount}` (admin panel, JWT).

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

## Public API

Only product license verification is public — see **API Endpoints**
above and the in-app API Docs page (`/admin/docs`) for the request/
response shape, error reasons, status codes and code samples
(cURL/Python/JavaScript/PHP/Go). No addons/modules are provided for
external systems.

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
npm run check-demo   # the in-browser demo mock (search, roles, 2FA, license verification)
npm run build        # normal build
NEXT_PUBLIC_DEMO_MODE=true NEXT_PUBLIC_BASE_PATH=/LicenseManagerPro npm run build   # demo build; the bundle must contain the current lmp-demo-db-vN key
```

Live smoke test (35 checks, spins up the real backend on a temp DB): `python backend/smoke_test_300.py` — **35 passed**.

Lint (backend): `ruff check backend/` and `ruff format --check` on the new files — see `backend/pyproject.toml`. Install script: `bash -n install.sh` + `bash install.sh --dry-run`.

---

## Contributors
- **Reza Karimi** - [rzatkv](https://github.com/rzatkv)

WAF country geolocation data: MaxMind GeoLite2 (redistributed by
[sapics/ip-location-db](https://github.com/sapics/ip-location-db);
DB-IP country lite as fallback).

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

این نسخه در حالت آزمایشی اجرا می‌شود: همهٔ فراخوانی‌های API را یک موک داخل مرورگر پاسخ می‌دهد (`frontend/src/utils/demoData.js`)، پس می‌توانید با حساب آزمایشی از پیش پرشده (`demo@demo.com` / `demo1234`) وارد شوید، داشبورد را ببینید، لایسنس و کلید API بسازید/حذف کنید و کاربران را مدیریت کنید. داده‌های نمونه فقط در مرورگر خودتان (localStorage) ذخیره می‌شوند؛ هیچ‌چیز از دستگاه شما خارج نمی‌شود. فرانت‌اند به‌صورت PWA هم قابل نصب است (مانیفست + سرویس‌ورکر + آیکن‌ها) — با «Install app» در مرورگر آن را به صفحهٔ اصلی اضافه کنید. برای اجرای همین نسخهٔ آزمایشی به‌صورت محلی: `cd frontend && NEXT_PUBLIC_DEMO_MODE=true NEXT_PUBLIC_BASE_PATH=/LicenseManagerPro npm run build` (یا `npm start` با `NEXT_PUBLIC_DEMO_MODE=true`). استقرار با `.github/workflows/pages-demo.yml` خودکار است؛ تنظیم یک‌بارهٔ مخزن: Settings → Pages → Source: GitHub Actions.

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
- **بررسی عمومی لایسنس (تنها API عمومی):** `POST /api/licenses/validate` کلید نمی‌خواهد — بلاک‌لیست، محدودیت ۶۰ بررسی در دقیقه برای هر آی‌پی و قفل‌های دامنه/آی‌پی/مسیر نصب همچنان اعمال می‌شوند. رکوردهای لایسنس برای بررسی در پایگاه داده می‌مانند؛ منو یا API مدیریتی برای لایسنس وجود ندارد.
- **بدون افزونه:** هیچ ماژول یا افزونهٔ قابل دانلودی برای سیستم‌های بیرونی و هیچ کلید API وجود ندارد.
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

## API عمومی

فقط بررسی لایسنس محصول عمومی است — بخش **API Endpoints** در بالا و صفحهٔ مستندات API داخل پنل (`/admin/docs`) قالب درخواست/پاسخ، دلیل‌های خطا، کدهای وضعیت و نمونه‌کدها را دارد. هیچ افزونه یا ماژولی برای سیستم‌های بیرونی داده نمی‌شود.

## آزمایش‌ها

- بک‌اند: `cd backend && ../.venv/bin/python -m pytest tests/ -q` — **۲۸۴ تست، همه قبول**.
- فرانت‌اند: `npm run check-i18n` (۸۷۷ کلید) و `npm run check-demo` (۸۵ بررسی) — همه قبول.
- تست دود زنده: `python backend/smoke_test_300.py` — **۳۵ بررسی، همه قبول**.

## مشارکت‌کنندگان
- **رضا کریمی** - [rzatkv](https://github.com/rzatkv)

## مجوز

این پروژه تحت [مجوز MIT](https://opensource.org/licenses/MIT) منتشر شده است.

</div>
