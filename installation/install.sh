#!/usr/bin/env bash
# LicenseManagerPro - one-command native installer.
#
# Installs LicenseManagerPro on a fresh server with a single command:
#   - Python 3.11+ backend (FastAPI/uvicorn, systemd unit "license-manager",
#     listening on 127.0.0.1:8000 only - never exposed directly)
#   - MySQL 9 server, installed and configured by this script
#     (database "license_manager", user "lmp")
#   - React frontend, built and served by Nginx with SPA fallback
#   - One domain on port 443 with a Let's Encrypt certificate
#     (Nginx reverse-proxies /api/ to the backend)
#   - No domain? The script asks for the server's public IP and gets a
#     Let's Encrypt certificate for <ip>.sslip.io (90 days, auto-renewed)
#   - sudoers drop-in /etc/sudoers.d/license-manager granting the service
#     user passwordless sudo for ONLY the exact firewall / `ip` commands
#     the backend runs (via sudo -n), /bin/bash -l for the web terminal,
#     `nginx -t` + `systemctl reload nginx` for WAF config applies, and
#     the pinned crontab read/write + cron_runner entries for the Cron
#     page, and the pinned ftp_helper.py / ssl_helper.py lines for the
#     FTP (Pure-FTPd) and SSL pages; validated with visudo before install
#   - WAF (web application firewall) at the nginx layer: http/server
#     includes under $INSTALL_DIR/waf/, JSON access log, GeoIP country
#     database; initial config is pass-through, the backend applies
#     the real rules from the panel settings on startup
#   - Production-tree cleanliness: the deployed tree holds runtime files
#     only - no tests, skills, AI/agent traces or .git (pruned after the
#     code step, verified again at the end; a violation fails the install)
#   - First admin account created automatically via the API
#   - The script fetches the code itself (git clone of the GitHub repo)
#     when the project files are not already on this machine, so the
#     quick-install command works from ANY directory:
#         sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/installation/install.sh)"
#
# Supported OS: Ubuntu/Debian (apt) and RHEL/Rocky/Alma/CentOS/Fedora (dnf).
# Run as root (sudo). Supports DRY_RUN=1 (prints what would happen),
# --repair (re-run safe steps, keeps database/.env/admin), --help,
# --domain=, --admin-email=, --no-ssl, --skip-admin, --install-dir=,
# --branch=, and LMP_* environment variables (see --help).
set -euo pipefail

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
    sed -n '2,38p' "$0"
    printf '\nUsage: sudo ./install.sh [options]\n'
    printf '       sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/installation/install.sh)"\n'
    printf '\nOptions:\n'
    printf '  --help             Show this help.\n'
    printf '  --dry-run          Print what would happen; change nothing (needs no root).\n'
    printf '  --repair           Re-run safe steps on an existing install; keeps the\n'
    printf '                     database, backend/.env and the admin account.\n'
    printf '  --no-ssl           Skip certbot (plain HTTP). Default is HTTPS when a\n'
    printf '                     domain or an IP is given.\n'
    printf '  --skip-admin       Do not create the first admin account.\n'
    printf '  --domain=HOST      Domain to serve the app on, e.g. app.example.com.\n'
    printf '  --admin-email=ADR  Admin login email.\n'
    printf '  --install-dir=DIR  Where the code lives (default /opt/license-manager-pro).\n'
    printf '  --branch=NAME      Git branch to install (default main).\n'
    printf '\nEnvironment (same names with the LMP_ prefix): LMP_DOMAIN,\n'
    printf 'LMP_ADMIN_EMAIL, LMP_ADMIN_PASSWORD, LMP_DB_PASSWORD,\n'
    printf 'LMP_INSTALL_DIR, LMP_BRANCH, LMP_REPO_URL, LMP_NO_SSL, DRY_RUN.\n'
    printf 'Passwords must NOT be passed as flags (visible in ps/history).\n'
    printf 'Set them in the environment or let the wizard ask (hidden input).\n'
    exit 0
fi

# ---------------------------------------------------------------------------
# Defaults (overridable by flags / environment)
# ---------------------------------------------------------------------------
REPO_URL="${LMP_REPO_URL:-https://github.com/rzatkv/LicenseManagerPro.git}"
BRANCH="${LMP_BRANCH:-main}"
INSTALL_DIR="${LMP_INSTALL_DIR:-/opt/license-manager-pro}"
SERVICE_NAME="license-manager"
SERVICE_USER="lmp"
APP_VERSION="3.0.13"
DB_NAME="license_manager"
DB_USER="lmp"
# Dedicated MySQL admin user for the database-admin page (phpMyAdmin-
# like): the app user only holds privileges on the panel database, so
# managing other databases / MySQL users needs server-wide rights.
# Created in Step 6 (fresh install AND repair), credentials stored in
# backend/.env as DB_ADMIN_USER / DB_ADMIN_PASSWORD.
DB_ADMIN_USER="${DB_USER}_admin"
DB_ADMIN_PASSWORD=""
DB_HOST="127.0.0.1"
DB_PORT="3306"

DRY_RUN="${DRY_RUN:-0}"
REPAIR=0
NO_SSL="${LMP_NO_SSL:-0}"
SKIP_ADMIN=0

# Wizard answers (empty = ask interactively, unless --dry-run).
DOMAIN="${LMP_DOMAIN:-}"
ADMIN_EMAIL="${LMP_ADMIN_EMAIL:-}"
ADMIN_PASSWORD="${LMP_ADMIN_PASSWORD:-}"
DB_PASSWORD="${LMP_DB_PASSWORD:-}"
SERVER_IP="${SERVER_IP:-}"

# Filled in during the run; never printed.
SECRET_KEY=""
SITE_HOST=""
SITE_URL=""
API_URL=""
CORS_ORIGINS=""
USE_HTTPS="yes"

# ---------------------------------------------------------------------------
# Output helpers
# ---------------------------------------------------------------------------
step() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# Run a command, or just print it in dry-run mode.
run() {
    if [ "$DRY_RUN" = "1" ]; then
        printf '    [dry-run] %s\n' "$*"
        return 0
    fi
    "$@"
}

# Ask a question on /dev/tty (the wizard must work when stdin is piped).
TTY_IN="/dev/tty"
ask() { # ask VAR "prompt" "default"
    local var="$1" prompt="$2" default="$3" answer=""
    if [ "$DRY_RUN" = "1" ]; then
        printf '    [dry-run] would ask: %s (default: %s)\n' "$prompt" "$default"
        return 0
    fi
    printf '%s [%s]: ' "$prompt" "$default" > "$TTY_IN"
    IFS= read -r answer < "$TTY_IN" || true
    [ -n "$answer" ] || answer="$default"
    printf -v "$var" '%s' "$answer"
}

ask_yes_no() { # ask_yes_no VAR "prompt" "yes|no"
    local var="$1" prompt="$2" default="$3" answer=""
    while :; do
        if [ "$DRY_RUN" = "1" ]; then
            printf '    [dry-run] would ask (yes/no): %s (default: %s)\n' "$prompt" "$default"
            printf -v "$var" '%s' "$default"
            return 0
        fi
        printf '%s (yes/no) [%s]: ' "$prompt" "$default" > "$TTY_IN"
        IFS= read -r answer < "$TTY_IN" || true
        [ -n "$answer" ] || answer="$default"
        case "$answer" in
            yes|no) printf -v "$var" '%s' "$answer"; return 0 ;;
            *) printf 'Please answer yes or no.\n' > "$TTY_IN" ;;
        esac
    done
}

# Ask for a secret twice (hidden input); both entries must match.
ask_secret_twice() { # ask_secret_twice VAR "prompt"
    local var="$1" prompt="$2" first="" second=""
    if [ "$DRY_RUN" = "1" ]; then
        printf '    [dry-run] would ask (hidden, twice): %s\n' "$prompt"
        return 0
    fi
    while :; do
        printf '%s (input hidden): ' "$prompt" > "$TTY_IN"
        IFS= read -rs first < "$TTY_IN" || true
        printf '\n' > "$TTY_IN"
        printf 'Repeat (input hidden): ' > "$TTY_IN"
        IFS= read -rs second < "$TTY_IN" || true
        printf '\n' > "$TTY_IN"
        if [ -z "$first" ]; then
            printf 'It cannot be empty.\n' > "$TTY_IN"
            continue
        fi
        if [ "$first" != "$second" ]; then
            printf 'The two entries do not match. Try again.\n' > "$TTY_IN"
            continue
        fi
        printf -v "$var" '%s' "$first"
        return 0
    done
}

valid_hostname() { # valid_hostname VALUE
    case "$1" in
        *[!A-Za-z0-9.-]*|"") return 1 ;;
        *..*) return 1 ;;
        .*|*.) return 1 ;;
        *) return 0 ;;
    esac
}

valid_email() { # valid_email VALUE
    case "$1" in
        *@*.*) return 0 ;;
        *) return 1 ;;
    esac
}

valid_ipv4() { # valid_ipv4 VALUE
    case "$1" in
        *[!0-9.]*|"") return 1 ;;
    esac
    local IFS=. a b c d
    read -r a b c d <<EOF
$1
EOF
    for o in "$a" "$b" "$c" "$d"; do
        case "$o" in ''|*[!0-9]*) return 1 ;; esac
        [ "$o" -le 255 ] 2>/dev/null || return 1
    done
    [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] && [ -n "$d" ]
}

# URL-encode one value (for the DB password inside DATABASE_URL).
url_encode() {
    python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""), end="")' "$1"
}

random_password() { # random_password BYTES (hex only - for SECRET_KEY, never for MySQL)
    openssl rand -hex "${1:-24}"
}

# MySQL's validate_password component (default policy MEDIUM in MySQL 8/9)
# requires a password of at least 8 characters with an upper-case letter, a
# lower-case letter, a digit and a special character. A hex-only password
# (openssl rand -hex) has no upper-case letter and no special character, so
# MySQL rejects it with ERROR 1819 - that is exactly what broke Step 6.
# The generated alphabet deliberately excludes the single quote (it would
# break the SQL literal), the double quote, backslash, backtick, dollar and
# whitespace (shell/env hazards); every other character is safe in the SQL
# literal and in backend/.env (the DB password is URL-encoded there). It also
# excludes '#' and ';': MySQL option files treat an unquoted '#' as a comment
# starter even mid-value, which silently truncates the password.
mysql_password_ok() { # mysql_password_ok PASSWORD -> 0 if it satisfies MEDIUM
    [ "${#1}" -ge 8 ] || return 1
    printf '%s' "$1" | grep -q '[A-Z]' || return 1
    printf '%s' "$1" | grep -q '[a-z]' || return 1
    printf '%s' "$1" | grep -q '[0-9]' || return 1
    printf '%s' "$1" | grep -q '[^A-Za-z0-9]' || return 1
    return 0
}

mysql_password() { # prints a 24-char password satisfying validate_password MEDIUM
    local pw=""
    while :; do
        pw="$(LC_ALL=C tr -dc 'A-Za-z0-9!%*+.,:=?@^_~-' < /dev/urandom | head -c 24)"
        [ "${#pw}" -eq 24 ] || continue
        mysql_password_ok "$pw" && { printf '%s\n' "$pw"; return 0; }
    done
}

# ---------------------------------------------------------------------------
# Production-tree cleanliness (2026-12-13: the server will be PRODUCTION)
# ---------------------------------------------------------------------------
# The deployed tree ($INSTALL_DIR) must hold runtime files ONLY: backend
# app code, the frontend source + build, the installer, and the configs
# the panel actually reads. No test files, no skills, no trace of tests /
# skills / AI tooling, no dev/CI configs, and no .git directory may land
# on the server. One set of lists drives everything below, so the prune
# step, the final verification and the pytest suite can never drift apart.
#
# Deliberately KEPT (runtime files the panel reads - verified by grep):
#   scripts/update.sh     - backend/services/updates.py executes it for
#                           self-update (UPDATE_SCRIPT); never excluded.
#   news.json             - backend/routers/news.py reads it (raw GitHub
#                           first, local file fallback).
#   backend/.env.example  - placeholder values only, no real secrets.
#   LICENSE, README.md, CHANGELOG.md, docs/banner.svg - project docs/assets.
#   install.sh (repo root) - the legacy installer; an installer file, not
#                           a test/skill/AI artifact.
#   backend/pyproject.toml, package.json, package-lock.json, requirements.txt
#                           - needed by the venv / npm build steps.
# Deliberately NOT matched: anything under backend/venv, frontend/
# node_modules or frontend/build - third-party packages and generated
# output, not project files (their own bundled test files are not ours
# to police, and deleting them would break the running panel).
#
# The self-update path (scripts/update.sh extracting a release tarball)
# can reintroduce these files later - it is out of scope here and is
# flagged for its own round; this installer only guarantees the tree
# it deploys.

# Exact relative paths (top level of the deployed tree) to remove.
PRODUCTION_PRUNE_DIRS=(
    .git                    # a clone's history must never sit on the server
    backend/tests           # 67 pytest files (conftest.py + test_*.py)
    frontend/scripts        # dev checks (check-demo/check-i18n); build does not use them
    .github                 # CI workflows (none in the repo today; defensive)
    skills                  # agent skills (none in the repo today; defensive)
    custom-skills           # agent skills (none in the repo today; defensive)
    .muse                   # AI-tooling traces (none in the repo today; defensive)
    .cursor                 # AI-tooling traces (none in the repo today; defensive)
    .agent                  # AI-tooling traces (none in the repo today; defensive)
    .circleci               # CI config (none in the repo today; defensive)
    modules                 # addon sources deleted 2026-12-15 (no addons
                            # for external systems); prune stale copies
)
PRODUCTION_PRUNE_FILES=(
    docker-compose.yml      # Docker-mode deploy artifact; the installer is native
    docker-compose.yaml
    backend/Dockerfile      # Docker-mode build artifact; the installer is native
    Dockerfile
    scripts/build-module-zips.sh  # deleted 2026-12-15; prune stale copies
    modules.json            # module manifest deleted 2026-12-15
    .gitlab-ci.yml          # CI config (none in the repo today; defensive)
    .travis.yml             # CI config (none in the repo today; defensive)
    .editorconfig           # editor config (none in the repo today; defensive)
)
# Exact paths deleted from the repo on 2026-12-15 (licenses/downloads/
# api-keys pages, modules/, old routers; fonts/sample image replaced
# by text). push-files cannot delete files on GitHub, so main may
# still carry them; prune them from BOTH the cloned source and the
# install dir so deleted pages/modules never resurrect on repair.
PRODUCTION_PRUNE_STALE_PATHS=(
    "backend/routers/api_keys.py"
    "backend/routers/downloads.py"
    "backend/routers/todos.py"
    "backend/services/api_keys.py"
    "backend/services/downloads.py"
    "backend/smoke_test_313.py"
    "backend/smoke_test_314.py"
    "backend/smoke_test_315.py"
    "backend/smoke_test_316.py"
    "backend/tests/test_api_keys.py"
    "backend/tests/test_dashboard_dariush.py"
    "backend/tests/test_license_keys_viewer.py"
    "backend/tests/test_module_keys.py"
    "backend/utils/module_auth.py"
    "frontend/src/app/admin/(protected)/api-keys/page.js"
    "frontend/src/app/admin/(protected)/carts/page.js"
    "frontend/src/app/admin/(protected)/downloads/page.js"
    "frontend/src/app/admin/(protected)/licenses/page.js"
    "frontend/src/app/api-keys/page.js"
    "frontend/src/app/downloads/page.js"
    "frontend/src/app/licenses/page.js"
    "frontend/src/styles/APIKeyList.css"
    "frontend/src/styles/Downloads.css"
    "frontend/src/styles/LicenseList.css"
    "frontend/src/views/APIKeyList.js"
    "frontend/src/views/Downloads.js"
    "frontend/src/views/LicenseList.js"
    "modules.json"
    "modules/drupal/README.md"
    "modules/drupal/config/install/licensemanagerpro.settings.yml"
    "modules/drupal/config/schema/licensemanagerpro.schema.yml"
    "modules/drupal/css/licensemanagerpro.css"
    "modules/drupal/js/licensemanagerpro.js"
    "modules/drupal/licensemanagerpro.info.yml"
    "modules/drupal/licensemanagerpro.libraries.yml"
    "modules/drupal/licensemanagerpro.module"
    "modules/drupal/licensemanagerpro.permissions.yml"
    "modules/drupal/licensemanagerpro.routing.yml"
    "modules/drupal/licensemanagerpro.services.yml"
    "modules/drupal/src/Controller/AdminController.php"
    "modules/drupal/src/Controller/LicensesController.php"
    "modules/drupal/src/Form/MintLicenseForm.php"
    "modules/drupal/src/Form/SettingsForm.php"
    "modules/drupal/src/Service/ApiClient.php"
    "modules/drupal/src/Service/BillingCycle.php"
    "modules/drupal/src/Service/ConfigService.php"
    "modules/drupal/src/Service/LicenseService.php"
    "modules/drupal/templates/licensemanagerpro-admin-licenses.html.twig"
    "modules/drupal/templates/licensemanagerpro-licenses.html.twig"
    "modules/drupal/version.json"
    "modules/joomla/README.md"
    "modules/joomla/com_licensemanagerpro/administrator/config.xml"
    "modules/joomla/com_licensemanagerpro/administrator/language/en-GB/en-GB.com_licensemanagerpro.ini"
    "modules/joomla/com_licensemanagerpro/administrator/language/en-GB/en-GB.com_licensemanagerpro.sys.ini"
    "modules/joomla/com_licensemanagerpro/administrator/services/provider.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Controller/ConfigController.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Controller/DisplayController.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Controller/LicenseController.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Extension/LicensemanagerproComponent.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Helper/Branding.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Model/ApiClient.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Model/CycleMapper.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/Model/LicenseModel.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/View/Dashboard/HtmlView.php"
    "modules/joomla/com_licensemanagerpro/administrator/src/View/Licenses/HtmlView.php"
    "modules/joomla/com_licensemanagerpro/administrator/tmpl/dashboard/default.php"
    "modules/joomla/com_licensemanagerpro/administrator/tmpl/licenses/default.php"
    "modules/joomla/com_licensemanagerpro/licensemanagerpro.xml"
    "modules/joomla/com_licensemanagerpro/site/language/en-GB/en-GB.com_licensemanagerpro.ini"
    "modules/joomla/com_licensemanagerpro/site/src/Controller/DisplayController.php"
    "modules/joomla/com_licensemanagerpro/site/src/Model/LicensesModel.php"
    "modules/joomla/com_licensemanagerpro/site/src/View/Licenses/HtmlView.php"
    "modules/joomla/com_licensemanagerpro/site/tmpl/licenses/default.php"
    "modules/joomla/version.json"
    "modules/magento/Block/Adminhtml/System/Config/Test.php"
    "modules/magento/Block/Customer/Licenses.php"
    "modules/magento/Controller/Adminhtml/Index/TestConnection.php"
    "modules/magento/Controller/Adminhtml/License/Mint.php"
    "modules/magento/Controller/Customer/Licenses.php"
    "modules/magento/Model/ApiClient.php"
    "modules/magento/Model/BillingCycle.php"
    "modules/magento/Model/Config.php"
    "modules/magento/Model/LicenseService.php"
    "modules/magento/Observer/OrderPaidObserver.php"
    "modules/magento/README.md"
    "modules/magento/composer.json"
    "modules/magento/etc/acl.xml"
    "modules/magento/etc/adminhtml/routes.xml"
    "modules/magento/etc/adminhtml/system.xml"
    "modules/magento/etc/events.xml"
    "modules/magento/etc/frontend/routes.xml"
    "modules/magento/etc/module.xml"
    "modules/magento/registration.php"
    "modules/magento/version.json"
    "modules/magento/view/adminhtml/templates/system/config/test.phtml"
    "modules/magento/view/frontend/layout/customer_account.xml"
    "modules/magento/view/frontend/layout/lmp_licensemanager_customer_licenses.xml"
    "modules/magento/view/frontend/templates/customer/licenses.phtml"
    "modules/odoo/README.md"
    "modules/odoo/licensemanagerpro/__init__.py"
    "modules/odoo/licensemanagerpro/__manifest__.py"
    "modules/odoo/licensemanagerpro/controllers/__init__.py"
    "modules/odoo/licensemanagerpro/controllers/main.py"
    "modules/odoo/licensemanagerpro/models/__init__.py"
    "modules/odoo/licensemanagerpro/models/lmp_api_client.py"
    "modules/odoo/licensemanagerpro/models/lmp_license.py"
    "modules/odoo/licensemanagerpro/models/lmp_product_mapping.py"
    "modules/odoo/licensemanagerpro/models/res_config_settings.py"
    "modules/odoo/licensemanagerpro/models/sale_order.py"
    "modules/odoo/licensemanagerpro/security/ir.model.access.csv"
    "modules/odoo/licensemanagerpro/security/lmp_security.xml"
    "modules/odoo/licensemanagerpro/static/description/icon.png"
    "modules/odoo/licensemanagerpro/views/lmp_views.xml"
    "modules/odoo/licensemanagerpro/views/portal_templates.xml"
    "modules/odoo/licensemanagerpro/views/res_config_settings_views.xml"
    "modules/odoo/version.json"
    "modules/opencart/README.md"
    "modules/opencart/install.json"
    "modules/opencart/upload/admin/controller/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/admin/language/en-gb/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/admin/model/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/admin/view/template/extension/module/licensemanagerpro.twig"
    "modules/opencart/upload/catalog/controller/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/catalog/language/en-gb/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/catalog/model/extension/module/licensemanagerpro.php"
    "modules/opencart/upload/catalog/view/theme/default/template/extension/module/licensemanagerpro.twig"
    "modules/opencart/version.json"
    "modules/prestashop/README.md"
    "modules/prestashop/classes/LmpApiClient.php"
    "modules/prestashop/classes/LmpLicense.php"
    "modules/prestashop/config.xml"
    "modules/prestashop/controllers/admin/AdminLicensemanagerproSettingsController.php"
    "modules/prestashop/controllers/front/LicensesController.php"
    "modules/prestashop/licensemanagerpro.php"
    "modules/prestashop/version.json"
    "modules/prestashop/views/templates/admin/configure.tpl"
    "modules/prestashop/views/templates/front/licenses.tpl"
    "modules/shopware/README.md"
    "modules/shopware/composer.json"
    "modules/shopware/src/Controller/Api/TestConnectionController.php"
    "modules/shopware/src/Controller/Storefront/LicensesController.php"
    "modules/shopware/src/LicenseManagerPro.php"
    "modules/shopware/src/Resources/config/config.xml"
    "modules/shopware/src/Resources/config/routes.xml"
    "modules/shopware/src/Resources/config/services.xml"
    "modules/shopware/src/Resources/views/storefront/page/account/licenses.html.twig"
    "modules/shopware/src/Service/ApiClient.php"
    "modules/shopware/src/Service/ApiException.php"
    "modules/shopware/src/Service/BillingCycleMapper.php"
    "modules/shopware/src/Service/ConfigService.php"
    "modules/shopware/src/Service/LicenseService.php"
    "modules/shopware/src/Subscriber/OrderPlacedSubscriber.php"
    "modules/shopware/version.json"
    "modules/whmcs/README.md"
    "modules/whmcs/modules/servers/licensemanagerpro/lib/AdminTabView.php"
    "modules/whmcs/modules/servers/licensemanagerpro/lib/ApiClient.php"
    "modules/whmcs/modules/servers/licensemanagerpro/lib/BillingCycle.php"
    "modules/whmcs/modules/servers/licensemanagerpro/lib/LicenseService.php"
    "modules/whmcs/modules/servers/licensemanagerpro/lib/ProductRepository.php"
    "modules/whmcs/modules/servers/licensemanagerpro/licensemanagerpro.php"
    "modules/whmcs/version.json"
    "modules/woocommerce/README.md"
    "modules/woocommerce/includes/class-lmp-account.php"
    "modules/woocommerce/includes/class-lmp-admin.php"
    "modules/woocommerce/includes/class-lmp-api.php"
    "modules/woocommerce/includes/class-lmp-cycle-mapper.php"
    "modules/woocommerce/includes/class-lmp-orders.php"
    "modules/woocommerce/includes/views/admin-settings.php"
    "modules/woocommerce/includes/views/my-licenses.php"
    "modules/woocommerce/licensemanagerpro-woocommerce.php"
    "modules/woocommerce/version.json"
    "modules/wordpress/README.md"
    "modules/wordpress/includes/Controller/AdminController.php"
    "modules/wordpress/includes/Controller/FrontendController.php"
    "modules/wordpress/includes/Model/ApiClient.php"
    "modules/wordpress/includes/Model/LicenseRepository.php"
    "modules/wordpress/licensemanagerpro-wordpress.php"
    "modules/wordpress/templates/admin-settings.php"
    "modules/wordpress/templates/my-licenses.php"
    "modules/wordpress/uninstall.php"
    "modules/wordpress/version.json"
    "scripts/build-module-zips.sh"
    "backend/assets/fonts/BNazanin.ttf"
    "backend/assets/fonts/DejaVuSans.ttf"
    "backend/assets/fonts/README.md"
    "docs/finance/official-invoice-sample-1.png"
)
# Directory basenames matched ANYWHERE in the project tree (except the
# dependency/build subtrees - see list_production_violations).
PRODUCTION_PRUNE_DIR_NAMES=(
    skills custom-skills __tests__ fixtures testdata
    .muse .cursor .agent .github
)
# File basenames matched ANYWHERE in the project tree (except the
# dependency/build subtrees).
PRODUCTION_PRUNE_FILE_NAMES=(
    "test_*.py" "*_test.py" "conftest.py" "smoke_test_*.py"
    "*.test.js" "*.test.jsx" "*.test.ts" "*.test.tsx"
    "*.spec.js" "*.spec.jsx" "*.spec.ts" "*.spec.tsx"
    "*.skill" "SKILL.md" "MEMORY.md" "AGENTS.md" "SOUL.md" "CLAUDE.md"
    ".cursorrules" ".gitlab-ci.yml" ".travis.yml" ".editorconfig"
    ".eslintrc" ".eslintrc.js" ".eslintrc.json" ".prettierrc" ".prettierrc.json"
)

# list_production_violations DIR - print one violating path per line
# (nothing = clean). Scans only project-owned files: backend/venv,
# frontend/node_modules and frontend/build are skipped, as above.
# site-root is skipped too: it holds admin-placed public files (file
# manager), which are user data - a verification file that happens to
# match a prune pattern (test_*.py, SKILL.md, ...) must survive.
list_production_violations() {
    local dir="$1" rel="" name=""
    local -a find_args=()
    {
    for rel in "${PRODUCTION_PRUNE_DIRS[@]}" "${PRODUCTION_PRUNE_FILES[@]}" \
               "${PRODUCTION_PRUNE_STALE_PATHS[@]}"; do
        [ -e "$dir/$rel" ] && printf '%s\n' "$dir/$rel"
    done
    for name in "${PRODUCTION_PRUNE_DIR_NAMES[@]}"; do
        find_args+=( -o -type d -name "$name" )
    done
    for name in "${PRODUCTION_PRUNE_FILE_NAMES[@]}"; do
        find_args+=( -o -type f -name "$name" )
    done
    # Drop the leading "-o" from the first alternative.
    find_args=("${find_args[@]:1}")
    find "$dir" \
        \( -path "$dir/backend/venv" -o -path "$dir/frontend/node_modules" \
           -o -path "$dir/frontend/build" -o -path "$dir/site-root" \) -prune -o \
        \( "${find_args[@]}" \) -print 2>/dev/null
    } | LC_ALL=C sort -u
}

# prune_production_tree DIR - delete every violating path in the tree.
# Refuses anything that is not a LicenseManagerPro tree, and never runs
# on / or an empty path. Paths come only from the fixed lists above and
# the find scan - no user input ever reaches rm.
prune_production_tree() {
    local dir="$1" path="" count=0
    [ -n "$dir" ] && [ "$dir" != "/" ] \
        || die "Refusing to prune an empty or root path (got '$dir')."
    [ -f "$dir/backend/main.py" ] && [ -f "$dir/frontend/package.json" ] \
        || die "Refusing to prune '$dir': it is not a LicenseManagerPro tree (backend/main.py + frontend/package.json not found)."
    while IFS= read -r path; do
        [ -n "$path" ] || continue
        case "$path" in
            "$dir"/*) rm -rf -- "$path" || die "Could not remove '$path' while pruning the production tree." ;;
            *) die "Refusing to prune '$path': it is outside '$dir'." ;;
        esac
        count=$((count + 1))
    done <<EOF
$(list_production_violations "$dir")
EOF
    info "Pruned the production tree ($count excluded path(s) removed: .git, tests, skills, AI traces, dev/CI configs)."
}

# verify_production_tree DIR - fail loudly if any excluded class is
# present. Read-only; the install dies with the full list.
verify_production_tree() {
    local dir="$1" violations=""
    violations="$(list_production_violations "$dir")"
    if [ -n "$violations" ]; then
        die "Production-tree check FAILED: files that must never be deployed were found in $dir:

$violations

Remove them from the source tree (or from the exclusion lists in install.sh if one of them is genuinely a runtime file) and re-run the installer."
    fi
    info "Production-tree check passed: no tests, skills, AI traces, dev/CI configs or .git in $dir."
}

# sync_tree_delete SRC DST - make DST match SRC exactly (rsync --delete
# semantics without depending on rsync, which Step 1 does not install):
# copy every SRC file over DST, then DELETE every DST file that is not
# in SRC - except the runtime paths below, which hold live server state
# and must survive every repair. A plain overlay copy (the old cp -a)
# left deleted/renamed repo files behind: when the admin panel moved
# under /admin (2026-12-15), the stale frontend/src/app/(protected)/
# tree stayed next to the new legacy-redirect pages and Next.js refused
# to build ("two parallel pages that resolve to the same path", 27
# errors, repair Step 7). Deleting stale files also self-heals a tree
# already broken that way on the next repair.
# Preserved (never copied over, never deleted):
#   .env, backend/.env, frontend/.env  - live configuration/secrets
#   .installed                          - install marker
#   backend/venv, frontend/node_modules - installed dependencies
#   frontend/out, frontend/.next, frontend/build - build output/cache
#   backend/uploads                     - uploaded logos (user data)
#   site-root/                          - file-manager public site root
#                                         (verification files placed by
#                                         the admin must survive repair)
#   waf/                                - generated WAF confs/logs/GeoIP
#   backups/, cron/, updates/           - update snapshots, cron logs,
#                                         staged update tarballs
#   *.db anywhere                       - local databases
#   .git                                - never synced either way
sync_tree_delete() {
    local src="$1" dst="$2"
    [ -n "$src" ] && [ -n "$dst" ] && [ "$dst" != "/" ] \
        || die "Refusing to sync into an empty or root path (src='$src' dst='$dst')."
    [ -f "$src/backend/main.py" ] && [ -f "$src/frontend/package.json" ] \
        || die "Refusing to sync from '$src': not a LicenseManagerPro tree."
    python3 - "$src" "$dst" <<'PYEOF'
import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
PRESERVE = {".env", "backend/.env", "frontend/.env", ".installed"}
PRESERVE_DIRS = ("backend/venv", "backend/uploads", "frontend/node_modules",
                 "frontend/out", "frontend/.next", "frontend/build",
                 # site-root: file-manager public files (e.g. domain
                 # verification .txt) - user data, never deleted.
                 "site-root",
                 "waf", "backups", "cron", "updates", ".git")
def preserved(rel):
    return (rel in PRESERVE or rel.endswith(".db")
            or any(rel == d or rel.startswith(d + "/") for d in PRESERVE_DIRS))
src_files = set()
for root, dirs, files in os.walk(src):
    dirs[:] = [d for d in dirs
               if not preserved(os.path.relpath(os.path.join(root, d), src))]
    for name in files:
        rel = os.path.relpath(os.path.join(root, name), src)
        if not preserved(rel):
            src_files.add(rel)
for rel in sorted(src_files):
    target = os.path.join(dst, rel)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    if os.path.islink(target) or (os.path.exists(target)
                                  and not os.path.isfile(target)):
        os.remove(target) if os.path.islink(target) else shutil.rmtree(target)
    shutil.copy2(os.path.join(src, rel), target)
removed = 0
for root, dirs, files in os.walk(dst, topdown=False):
    for name in files:
        rel = os.path.relpath(os.path.join(root, name), dst)
        if rel not in src_files and not preserved(rel):
            os.remove(os.path.join(root, name)); removed += 1
    for name in dirs:
        path = os.path.join(root, name)
        rel = os.path.relpath(path, dst)
        if not preserved(rel) and os.path.isdir(path) \
                and not os.path.islink(path) and not os.listdir(path):
            os.rmdir(path)
print(f"Synced {len(src_files)} file(s); removed {removed} stale file(s) "
      f"not in the new tree (runtime state preserved).")
PYEOF
}

# sync_runtime_from_clone - refresh a deployed tree that has no .git
# (a previous install already pruned it). Clones to a temp dir, prunes
# the clone, then syncs it over the install dir WITH deletion of stale
# files (sync_tree_delete; live runtime state is preserved). Used by
# --repair only.
sync_runtime_from_clone() {
    local tmp_clone=""
    tmp_clone="$(mktemp -d /tmp/lmp-clone-XXXXXX)" \
        || die "Step 2 failed: could not create a temp directory for the fresh clone."
    # mktemp -d creates mode 700, and the cp -a below stamps the source
    # directory's mode onto $INSTALL_DIR - which would lock nginx
    # (www-data) out of the whole tree and 500 every static file
    # (try_files stat fails, redirection cycle). The clone is the
    # public repo, nothing secret: make it 755 before copying.
    # (Live incident 2026-12-14: first repair through this path.)
    chmod 755 "$tmp_clone" \
        || { rm -rf "$tmp_clone"; die "Step 2 failed: could not chmod the temp clone directory."; }
    if [ "$DRY_RUN" = "1" ]; then
        info "Would refresh from a fresh clone (no .git in the deployed tree): git clone --depth 1 --branch $BRANCH $REPO_URL <temp dir>, prune it, then sync into $INSTALL_DIR deleting stale files (runtime state preserved)."
        rm -rf "$tmp_clone"
        return 0
    fi
    info "No .git in the deployed tree (pruned by an earlier install); refreshing from a fresh clone..."
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$tmp_clone" \
        || { rm -rf "$tmp_clone"; die "Step 2 failed: 'git clone $REPO_URL' did not succeed. Check the URL and network access to github.com."; }
    # Prune the CLONE first so the delete-sync below also removes any
    # test/skill/AI files an older overlay left in the install dir.
    prune_production_tree "$tmp_clone"
    sync_tree_delete "$tmp_clone" "$INSTALL_DIR" \
        || { rm -rf "$tmp_clone"; die "Step 2 failed: could not sync the fresh clone into $INSTALL_DIR."; }
    rm -rf "$tmp_clone"
    prune_production_tree "$INSTALL_DIR"
}

# remove_stale_frontend_routes - belt-and-braces before build: if the
# new /admin structure exists, the pre-/admin tree
# frontend/src/app/(protected) must not remain beside the legacy
# redirect pages (Next.js parallel-page build failure, 2026-12-15 x2).
remove_stale_frontend_routes() {
    local dir="$1"
    if [ -d "$dir/frontend/src/app/admin" ] && [ -d "$dir/frontend/src/app/(protected)" ]; then
        info "Removing stale pre-/admin route tree: $dir/frontend/src/app/(protected)"
        rm -rf -- "$dir/frontend/src/app/(protected)" \
            || die "Could not remove stale route tree $dir/frontend/src/app/(protected)."
    fi
}

# ---------------------------------------------------------------------------
# WAF (web application firewall) at the nginx layer (2026-12-14)
# ---------------------------------------------------------------------------
# The backend owns the WAF rules: it regenerates $INSTALL_DIR/waf/
# waf-http.conf (http context) and waf-server.conf (server context)
# from the panel settings on startup and on every WAF change, then
# applies them with `sudo -n nginx -t` + `sudo -n systemctl reload
# nginx` (the two sudoers entries added for exactly that). The
# installer only lays the groundwork so nginx can start before the
# backend's first sync:
#   * $INSTALL_DIR/waf/ (755, service user) with INITIAL pass-through
#     waf-http.conf / waf-server.conf, written ONLY when absent - a
#     backend-generated file is never overwritten, so --repair keeps
#     the live rules exactly as they are.
#   * waf-access.log (service-user:www-data|nginx, 664): the nginx
#     master opens it as root and workers write through the inherited
#     fd; the backend (service user) reads and truncates it. A
#     logrotate file (daily, rotate 14, copytruncate) bounds its size.
#   * An idempotent `include .../waf-http.conf;` inside the http { }
#     block of /etc/nginx/nginx.conf, and `include .../waf-server.conf;`
#     inside the vhost server block (render_nginx_vhost). After
#     certbot rewrites the vhost for HTTPS, the include is verified in
#     every serving server block and re-inserted if certbot
#     dropped it - gated by `nginx -t`, reverted on failure, warn-only:
#     a WAF wiring problem must never take the site down.
#   * The DB-IP free country database (geoip-country.csv.gz) for
#     region rules / the attack map, refreshed when missing or older
#     than 35 days; download failures are warn-only.
# Variable/log contract (shared with the backend generator):
# $lmp_waf_action ("pass" or a status-code string), $lmp_waf_reason,
# $lmp_waf_cc_key (limit_req key, "" = exempt), log_format lmp_waf
# (escape=json, keys time/ip/method/uri/status/bytes/request_time/
# upstream_time/ua/reason/limit_status, all quoted strings).
# The waf/ runtime files (waf-http.conf, waf-server.conf,
# waf-access.log, geoip-country.csv.gz) match none of the
# production-tree prune lists above, so the final verification
# passes with them present (locked by backend/tests/
# test_installer_waf.py).
NGINX_MAIN_CONF="/etc/nginx/nginx.conf"
WAF_LOGROTATE_FILE="/etc/logrotate.d/license-manager-waf"

render_waf_http_conf() { # initial http-context WAF config (pass-through)
    cat <<'EOF'
# LicenseManagerPro WAF - initial http-context config written by
# install.sh (only when absent). The backend regenerates this file
# from the panel WAF settings on startup and on every WAF change;
# do not edit by hand - changes are overwritten on the next apply.
# Pass-through defaults: every request passes until the backend
# applies the real rules (seconds after first start).

# Loopback is always whitelisted (panel health checks, local curl).
geo $lmp_waf_ip_white {
    default 0;
    127.0.0.1 1;
    ::1 1;
}

# Decision variables consumed by waf-server.conf. The backend
# generator replaces these maps with the full rule chain
# (IP whitelist > IP blacklist > UA/URL lists > region > custom
# rules > threat patterns > CC/traffic limiting).
map $remote_addr $lmp_waf_action {
    default "pass";
}

map $remote_addr $lmp_waf_reason {
    default "pass";
}

# limit_req key for CC limiting: an empty key means the request is
# not accounted (loopback is exempt).
map $lmp_waf_ip_white $lmp_waf_cc_key {
    1 "";
    default $binary_remote_addr;
}

# CC zone (backend default: 20 req/s per IP). Defined here so the
# backend-generated waf-server.conf can reference it immediately;
# the initial server config deliberately does NOT enforce it yet
# (see the comment in waf-server.conf).
limit_req_zone $lmp_waf_cc_key zone=lmp_waf_cc:10m rate=20r/s;

# One JSON object per request; the backend parses this log for the
# WAF overview / blockade / attack-map pages. The keys are
# contractual - the backend generator emits the identical format.
log_format lmp_waf escape=json
    '{"time":"$time_iso8601","ip":"$remote_addr","method":"$request_method",'
    '"uri":"$request_uri","status":"$status","bytes":"$body_bytes_sent",'
    '"request_time":"$request_time","upstream_time":"$upstream_response_time",'
    '"ua":"$http_user_agent","reason":"$lmp_waf_reason",'
    '"limit_status":"$limit_req_status"}';
EOF
}

render_waf_server_conf() { # initial server-context WAF config (pass-through)
    cat <<EOF
# LicenseManagerPro WAF - initial server-context config written by
# install.sh (only when absent). The backend regenerates this file
# from the panel WAF settings on startup and on every WAF change;
# do not edit by hand - changes are overwritten on the next apply.
#
# Pass-through on purpose: NO limit_req enforcement until the
# backend's startup sync applies the real settings (CC 20 req/s,
# burst 40 by default). Enforcing CC before the backend first runs
# could 503 the first-login asset burst, and if the backend failed
# to start, the site would be rate-limited by a config nobody can
# tune from the panel yet. The zones/maps already exist in
# waf-http.conf, so the backend's file swap is seamless. The access
# log and the action if-blocks below are live immediately, so WAF
# logging works from the very first request.
#
# Note: this access_log replaces the http-level default for this
# vhost (nginx does not inherit access_log into a server block that
# defines its own), so panel traffic is logged here, in the JSON
# lmp_waf format the backend parses, instead of the main nginx
# access log.

access_log $INSTALL_DIR/waf/waf-access.log lmp_waf;

if (\$lmp_waf_action = "200") { return 200; }
if (\$lmp_waf_action = "444") { return 444; }
if (\$lmp_waf_action = "403") { return 403; }
if (\$lmp_waf_action = "404") { return 404; }
if (\$lmp_waf_action = "502") { return 502; }
if (\$lmp_waf_action = "503") { return 503; }

# Suspicious-IP challenge locations (initial pass-through; the
# backend regenerates with the real check secret on startup sync).
location = /__lmp_waf_challenge_check {
    internal;
    proxy_pass http://127.0.0.1:8000/api/waf/challenge/check;
    proxy_http_version 1.1;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Original-URI \$request_uri;
    proxy_set_header X-Original-Method \$request_method;
    proxy_set_header Accept \$http_accept;
    proxy_set_header User-Agent \$http_user_agent;
    proxy_set_header Cookie \$http_cookie;
    proxy_set_header X-LMP-Challenge-Secret initial-pass-through;
    proxy_connect_timeout 2s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 500 502 503 504 = @lmp_waf_challenge_allow;
    proxy_hide_header Server;
    proxy_hide_header X-Powered-By;
}
location @lmp_waf_challenge_allow {
    return 204;
}
location @lmp_waf_challenge {
    rewrite ^ /api/waf/challenge/page break;
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Original-URI \$request_uri;
    proxy_set_header User-Agent \$http_user_agent;
    proxy_set_header Accept-Language \$http_accept_language;
    proxy_set_header Cookie \$http_cookie;
    proxy_hide_header Server;
    proxy_hide_header X-Powered-By;
}
location @lmp_waf_challenge_failopen {
    # No RSC if-blocks here (unlike location /): nginx if inside a
    # location breaks the try_files fallback to @lmp_site_root for
    # .txt URIs (proven live 2026-12-23), and the backend generator
    # (services/waf.py) emits this same if-free shape on every
    # sync, so the initial template must not diverge from it.
    # Top-level/.well-known .txt never reaches this location at
    # all: the vhost's explicit .txt site-root location (before
    # location /) serves it without the challenge auth_request.
    rewrite ^(.+)/\$ \$1 break;
    try_files \$uri \$uri.html \$uri/index.html @lmp_site_root;
}
EOF
}

render_waf_logrotate() { # $1 = nginx worker group (www-data | nginx)
    cat <<EOF
# LicenseManagerPro WAF access log - generated by install.sh.
# copytruncate: the nginx master keeps its open fd, so no reopen
# signal or reload is needed after rotation, and the file keeps its
# $SERVICE_USER:$1 ownership/mode for the backend reader.
$INSTALL_DIR/waf/waf-access.log {
    daily
    rotate 14
    compress
    missingok
    notifempty
    copytruncate
    su $SERVICE_USER $1
}
EOF
}

# waf_insert_http_include FILE - ensure the WAF http include sits
# inside the first http { } block of FILE. Prints "inserted" or
# "already-present"; exits non-zero (file untouched) when there is
# no usable http { line. A stale include pointing at another install
# dir is corrected in place instead of duplicated (a duplicate
# include would redefine the maps/log_format and fail nginx -t).
waf_insert_http_include() {
    python3 - "$1" "    include $INSTALL_DIR/waf/waf-http.conf;" <<'PYEOF'
import re
import sys

path, include_line = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines(keepends=True)
except OSError as exc:
    print(f"cannot read {path}: {exc}", file=sys.stderr)
    sys.exit(1)

stale = re.compile(r"\s*include\s+\S*waf-http\.conf\s*;")
for idx, line in enumerate(lines):
    if line.lstrip().startswith("#"):
        continue
    if stale.match(line):
        if line.strip() == include_line.strip():
            print("already-present")
            sys.exit(0)
        lines[idx] = include_line + "\n"
        break
else:
    for idx, line in enumerate(lines):
        if re.match(r"\s*http\s*\{", line):
            # A one-line http {} block: inserting after it would put
            # the include outside the http context. Refuse to guess.
            if "}" in line.split("{", 1)[1]:
                print(
                    f"{path}: the http block opens and closes on one "
                    "line; refusing to guess where the include belongs",
                    file=sys.stderr,
                )
                sys.exit(1)
            lines.insert(idx + 1, include_line + "\n")
            break
    else:
        print(f"{path}: no 'http {{' line found", file=sys.stderr)
        sys.exit(1)

try:
    with open(path, "w", encoding="utf-8") as fh:
        fh.writelines(lines)
except OSError as exc:
    print(f"cannot write {path}: {exc}", file=sys.stderr)
    sys.exit(1)
print("inserted")
PYEOF
}

# waf_insert_server_include FILE - ensure every serving server
# block in FILE (the vhost, after certbot rewrote it) contains the
# WAF server include. Prints "changed" or "unchanged"; exits
# non-zero (file untouched) on a parse failure. Certbot's
# non-serving blocks (the HTTP->HTTPS redirect block: return 301,
# no locations, no root) are skipped: the include is pointless
# there and its access_log would double-log redirects.
waf_insert_server_include() {
    python3 - "$1" "    include $INSTALL_DIR/waf/waf-server.conf;" "$INSTALL_DIR" <<'PYEOF'
import re
import sys

path, include_line, install_dir = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines(keepends=True)
except OSError as exc:
    print(f"cannot read {path}: {exc}", file=sys.stderr)
    sys.exit(1)


def code_only(line):
    # For brace counting: drop comment lines, quoted strings (the
    # vhost CSP header is full of semicolons) and trailing comments.
    if line.lstrip().startswith("#"):
        return ""
    line = re.sub(r'"[^"]*"', '""', line)
    if "#" in line:
        line = line.split("#", 1)[0]
    return line


blocks = []
idx = 0
while idx < len(lines):
    if re.match(r"\s*server\s*\{", lines[idx]):
        depth = 0
        end = None
        for j in range(idx, len(lines)):
            code = code_only(lines[j])
            depth += code.count("{") - code.count("}")
            if depth == 0:
                end = j
                break
        if end is None:
            print(
                f"{path}: unbalanced braces in the server block "
                f"starting at line {idx + 1}",
                file=sys.stderr,
            )
            sys.exit(1)
        blocks.append((idx, end))
        idx = end + 1
    else:
        idx += 1

if not blocks:
    print(f"{path}: no server block found", file=sys.stderr)
    sys.exit(1)

insert_at = []
for start, end in blocks:
    block = lines[start:end + 1]
    block_text = "".join(block)
    # Non-serving block (certbot redirect/404): no locations and no
    # root. Skip the WAF include, but fingerprint-harden the body:
    # the stock redirect page names the web server + version + OS.
    # Point root at the branded error pages and intercept the 301
    # (status preserved) so the body is ours. Marker = idempotent.
    if "lmp-fingerprint-redirect" in block_text:
        continue
    if "location" not in block_text and "root " not in block_text:
        if True:
            insert_at.append((start, [
                "    # lmp-fingerprint-redirect (install.sh)\n",
                f"    root {install_dir}/frontend/out;\n",
                "    error_page 301 =301 /lmp-error.html;\n",
                "    error_page 400 /errors/400.html;\n",
                "    error_page 403 /errors/403.html;\n",
                "    error_page 404 /errors/404.html;\n",
                "    error_page 500 /errors/500.html;\n",
                "    error_page 502 /errors/502.html;\n",
                "    error_page 503 /errors/503.html;\n",
                "    error_page 504 /errors/504.html;\n",
            ]))
        continue
    has_include = any(
        "waf-server.conf" in line and not line.lstrip().startswith("#")
        for line in block
    )
    if has_include:
        continue
    insert_at.append((start, [include_line + "\n"]))

if not insert_at:
    print("unchanged")
    sys.exit(0)

for start, new_lines in reversed(insert_at):
    lines[start + 1:start + 1] = new_lines

try:
    with open(path, "w", encoding="utf-8") as fh:
        fh.writelines(lines)
except OSError as exc:
    print(f"cannot write {path}: {exc}", file=sys.stderr)
    sys.exit(1)
print("changed")
PYEOF
}

# ensure_waf_http_include - Step 8, before `nginx -t`. Warn-only:
# if the include cannot be inserted, the vhost's WAF server include
# references undefined variables and Step 8's `nginx -t` gate fails
# the install with the previous config restored (site stays up) -
# the warning here names the exact line to add by hand.
ensure_waf_http_include() {
    local result=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would insert '    include $INSTALL_DIR/waf/waf-http.conf;' after the first 'http {' line in $NGINX_MAIN_CONF (idempotent: skipped when already present, corrected when it points at a stale install dir)."
        return 0
    fi
    if [ ! -f "$NGINX_MAIN_CONF" ]; then
        warn "WAF: $NGINX_MAIN_CONF does not exist, so the WAF http-context include cannot be inserted. The vhost's WAF server include needs the variables/log format from $INSTALL_DIR/waf/waf-http.conf, so 'nginx -t' in this step will fail until this line sits inside the http { } block: include $INSTALL_DIR/waf/waf-http.conf;"
        return 0
    fi
    if ! result="$(waf_insert_http_include "$NGINX_MAIN_CONF")"; then
        warn "WAF: could not insert the WAF http-context include into $NGINX_MAIN_CONF (see the error above). 'nginx -t' in this step will fail until this line sits inside the http { } block: include $INSTALL_DIR/waf/waf-http.conf;"
        return 0
    fi
    if [ "$result" = "already-present" ]; then
        info "WAF http include already present in $NGINX_MAIN_CONF."
    else
        info "Inserted the WAF http include into $NGINX_MAIN_CONF (include $INSTALL_DIR/waf/waf-http.conf;)."
    fi
}

# ensure_waf_include_after_certbot - Step 10, after a successful
# certbot run. Certbot duplicates the server block for HTTPS, so
# the WAF include should already be in the 443 block - but verify:
# insert it into any serving block lacking it, gate on
# `nginx -t`, reload on success, restore the certbot-written file
# byte-for-byte on any failure. Warn-only, never die: HTTPS with a
# missing WAF include beats a broken site.
ensure_waf_include_after_certbot() {
    local backup="" result=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would verify the WAF server include (include $INSTALL_DIR/waf/waf-server.conf;) is present in every serving server block of the certbot-rewritten vhost; if a block lacks it, insert it, gate on 'nginx -t', reload on success, restore the certbot file and warn on failure (never fail the install for this)."
        return 0
    fi
    if [ -z "${NGINX_VHOST_FILE:-}" ] || [ ! -f "$NGINX_VHOST_FILE" ]; then
        warn "WAF: vhost file '${NGINX_VHOST_FILE:-}' not found after certbot; cannot verify the WAF server include. Check that the HTTPS server block contains: include $INSTALL_DIR/waf/waf-server.conf;"
        return 0
    fi
    backup="$(mktemp)" || backup=""
    if [ -z "$backup" ] || ! cp -a "$NGINX_VHOST_FILE" "$backup"; then
        [ -n "$backup" ] && rm -f "$backup"
        warn "WAF: could not back up $NGINX_VHOST_FILE, so the post-certbot WAF include check is skipped (the vhost is left exactly as certbot wrote it)."
        return 0
    fi
    if ! result="$(waf_insert_server_include "$NGINX_VHOST_FILE")"; then
        rm -f "$backup"
        warn "WAF: could not verify/insert the WAF server include in $NGINX_VHOST_FILE (see the error above); the vhost is left exactly as certbot wrote it. Check that the HTTPS server block contains: include $INSTALL_DIR/waf/waf-server.conf;"
        return 0
    fi
    if [ "$result" = "unchanged" ]; then
        rm -f "$backup"
        info "WAF server include verified in the HTTPS vhost ($NGINX_VHOST_FILE)."
        return 0
    fi
    if nginx -t && systemctl reload nginx; then
        rm -f "$backup"
        info "Inserted the WAF server include into the HTTPS server block (certbot had dropped it) and reloaded nginx."
    else
        if cp -a "$backup" "$NGINX_VHOST_FILE"; then
            warn "WAF: inserting the WAF server include into $NGINX_VHOST_FILE failed 'nginx -t' or the reload, so the vhost was restored to the certbot-written version. The site stays up, but the WAF may not cover HTTPS until the include is added by hand and nginx is reloaded: include $INSTALL_DIR/waf/waf-server.conf;"
        else
            warn "WAF: inserting the WAF server include into $NGINX_VHOST_FILE failed AND the certbot-written vhost could not be restored from $backup. Check $NGINX_VHOST_FILE and run 'nginx -t' by hand; the running nginx still serves its previous config."
            return 0
        fi
        rm -f "$backup"
    fi
}

# ---------------------------------------------------------------------------
# File manager site root («مدیریت فایل», Reza 2026-12-23): files the
# admin places in $INSTALL_DIR/site-root from the panel are served by
# nginx at the domain root (e.g. /27112110.txt) through the
# @lmp_site_root named location render_nginx_vhost emits: static
# files only (no fastcgi/proxy - uploaded code never executes),
# autoindex off, sandbox CSP, and a sensitive-name guard mirroring
# backend/services/file_manager.py is_sensitive_name (dotfiles except
# .well-known, key/config/log/backup extensions, config.*/credential*/
# secret* names return 404 even if planted on disk by hand).
# location / falls back to @lmp_site_root instead of =404, so panel
# routes keep priority and only otherwise-404 paths reach site-root.
# Exception, proven live 2026-12-23: the RSC if-blocks inside
# location / break that try_files fallback for .txt URIs (nginx
# if-in-location), so top-level and .well-known .txt files get an
# explicit regex location before location / (root site-root,
# fallback @lmp_txt_frontend = frontend/out, so a top-level RSC
# flight .txt still serves; nested flight .txt under panel routes
# never matches the regex). Exact locations (= /robots.txt) still
# win over the regex.
# The named location inherits the server-level branded error_pages.
# Step 10 re-verifies the wiring in the installer vhost AND in every
# other config file `nginx -T` shows serving the site host (a
# foreign/duplicate vhost can shadow the installer file), then
# probes actual serving with a temporary site-root file.
# ---------------------------------------------------------------------------

# setup_site_root - Step 8, beside setup_waf_files. Idempotent and
# repair-safe: the directory and everything in it is user data
# (sync_tree_delete preserves site-root/, the production-tree prune
# skips it); only ownership/mode of the directory itself are healed.
setup_site_root() {
    local site_root="$INSTALL_DIR/site-root"
    if [ "$DRY_RUN" = "1" ]; then
        info "Would create the file-manager site root $site_root (owner $SERVICE_USER, mode 755); existing files in it are kept."
        return 0
    fi
    mkdir -p "$site_root" \
        || die "Step 8 failed: could not create the file-manager site root $site_root."
    chown "$SERVICE_USER":"$SERVICE_USER" "$site_root" 2>/dev/null \
        || warn "File manager: could not chown $site_root to $SERVICE_USER; the panel may be unable to place files there."
    chmod 755 "$site_root" 2>/dev/null \
        || warn "File manager: could not chmod 755 $site_root; nginx may be unable to serve files from it."
    # SELinux (RHEL enforcing): nginx workers must be allowed to read
    # the site root; new files inherit the directory label.
    if [ "${OS_FAMILY:-}" = "rhel" ] && command -v chcon >/dev/null 2>&1; then
        chcon -t httpd_sys_content_t "$site_root" 2>/dev/null \
            || warn "File manager: could not set the SELinux type httpd_sys_content_t on $site_root; under SELinux enforcing, nginx may be unable to serve site-root files."
    fi
    info "File-manager site root ready: $site_root (served at the domain root, static only)."
}

# site_root_vhost_tool MODE FILE HOST - the nginx-config editor
# behind site_root_insert_vhost / site_root_scan_dump. One small
# parser shared by both modes so "serving block" means exactly the
# same thing when discovering candidate files and when patching
# them:
#   insert FILE HOST - ensure every serving server block in FILE
#     carries the file-manager site-root wiring (see below).
#     HOST empty = every serving block (the installer-generated
#     vhost); HOST set = only blocks whose server_name contains
#     HOST as an exact token (ai.example.com, *.example.com and
#     example.com.evil.com never match example.com). Prints
#     "changed" or "unchanged"; exits non-zero, file untouched,
#     on a parse failure or when no serving block matches.
#   scan FILE HOST - FILE is an `nginx -T` dump; print, one per
#     line, every "# configuration file <path>:" section that
#     contains a serving server block for HOST (exact token).
# Serving = the block can actually answer content requests for the
# host: redirect/return-only blocks (certbot HTTP->HTTPS, a
# location / that only returns 3xx, return 404/444 catch-alls)
# are skipped, because site-root files must be served by the real
# 443 / non-redirect 80 block, never by a redirect.
#
# Wiring inserted per serving block (idempotent; a second run is
# byte-identical):
#   * admin noindex (2026-12-23; map design 2026-12-24):
#     location /'s X-Robots-Tag add_header emits
#     $lmp_robots_tag, computed by the http-context map in the
#     fingerprint conf (write_fingerprint_conf, written in
#     Step 8 before this Step 10 patching) - noindex/nofollow
#     for /admin in any form + legacy panel/auth routes, the
#     noai reservation otherwise. The tool only ensures the
#     header and REMOVES the broken set/if wiring the first
#     version inserted here: an if inside location / creates
#     an implicit location, so for /admin and /admin/ (and
#     nested routes like /admin/files, whose static-export
#     directory exists beside files.html) the trailing-slash
#     rewrite and try_files were bypassed, $uri matched the
#     admin/ directory and nginx 301-redirected /admin/ to
#     itself forever (live 2026-12-24, panel unreachable).
#     NEVER re-add a set/if for this variable in location /.
#   * client_max_body_size 64m at server level (50MB panel upload
#     + multipart overhead; an existing smaller value is raised,
#     a larger one is kept).
#   * the @lmp_site_root named location (static only, sensitive
#     names 404, sandbox CSP - keep in sync with
#     render_nginx_vhost). An actual `location @lmp_site_root {`
#     definition is required; a comment mentioning it does not
#     count. A stale root inside it is corrected.
#   * a route from location / to the site root, by shape:
#       - try_files ending in =404 (any spacing/variant): the
#         trailing =404 becomes @lmp_site_root, so panel routes
#         keep priority and only otherwise-404 paths fall through.
#       - try_files ending in a $uri-derived check: @lmp_site_root
#         is appended as the final fallback.
#       - try_files ending in a named location / other =code / a
#         static URI (e.g. /index.html SPA fallback, which would
#         shadow site-root files if @lmp_site_root were appended
#         after it), a proxy_pass location / (aaPanel-style), a
#         return-only location /, or no location / at all: an
#         existence route is inserted - if a file-like URI (or a
#         .well-known path) exists as a real file in site-root,
#         rewrite to the internal /__lmp_site_root/ location
#         (alias to site-root, same sensitive guard and headers,
#         ^~ so no regex/fastcgi location can execute uploads);
#         every other request is handled exactly as before.
#       - a static location / with no try_files: a try_files
#         fallback to @lmp_site_root is added.
#   * for the static try_files shapes above (the shape whose
#     fallback the RSC if-blocks in location / break for .txt
#     URIs): an explicit regex location for top-level and
#     .well-known .txt (root site-root, try_files fallback
#     @lmp_txt_frontend rooted at the block's effective docroot,
#     else frontend/out) inserted before location /, plus the
#     @lmp_txt_frontend named location. Nested .txt (RSC flight
#     files under panel routes) never matches. An existing
#     @lmp_txt_frontend (e.g. Reza's manual live patch
#     ^/[^/]+\.txt$, 2026-12-23) is recognised and left exactly
#     as is - never duplicated, never removed. Proxy/existence-
#     route shapes get no .txt location: their existence route
#     already serves site-root .txt, and a regex location there
#     would shadow backend/docroot .txt (e.g. /robots.txt).
site_root_vhost_tool() {
    python3 - "$1" "$2" "$3" "$INSTALL_DIR" <<'PYEOF'
import re
import sys

mode, path, host, install_dir = sys.argv[1:5]
site_root = install_dir + "/site-root"
frontend_root = install_dir + "/frontend/out"

try:
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
except (OSError, UnicodeDecodeError) as exc:
    print(f"cannot read {path}: {exc}", file=sys.stderr)
    sys.exit(1)


class ParseError(Exception):
    pass


class Tok:
    __slots__ = ("text", "start", "end")

    def __init__(self, text, start, end):
        self.text = text
        self.start = start
        self.end = end


class Node:
    __slots__ = ("name", "args", "children", "brace", "close", "semi")

    def __init__(self, name, args, children, brace, close, semi):
        self.name = name
        self.args = args
        self.children = children
        self.brace = brace
        self.close = close
        self.semi = semi


def tokenize(src):
    toks = []
    i, n = 0, len(src)
    while i < n:
        ch = src[i]
        if ch.isspace():
            i += 1
            continue
        if ch == "#":
            while i < n and src[i] != "\n":
                i += 1
            continue
        if ch in ";{}":
            toks.append(Tok(ch, i, i + 1))
            i += 1
            continue
        start = i
        buf = []
        while i < n and not src[i].isspace() and src[i] not in ";{}":
            ch = src[i]
            if ch in "\"'":
                quote = ch
                i += 1
                while i < n and src[i] != quote:
                    if src[i] == "\\" and i + 1 < n \
                            and src[i + 1] in (quote, "\\"):
                        buf.append(src[i + 1])
                        i += 2
                    else:
                        buf.append(src[i])
                        i += 1
                if i < n:
                    i += 1  # closing quote
                continue
            if ch == "$" and i + 1 < n and src[i + 1] == "{":
                end = src.find("}", i + 2)
                if end != -1:
                    buf.append(src[i:end + 1])
                    i = end + 1
                    continue
            buf.append(ch)
            i += 1
        toks.append(Tok("".join(buf), start, i))
    return toks


def parse(toks, pos):
    nodes = []
    while pos < len(toks):
        if toks[pos].text == "}":
            return nodes, pos
        name = toks[pos]
        pos += 1
        args = []
        while pos < len(toks) and toks[pos].text not in (";", "{", "}"):
            args.append(toks[pos])
            pos += 1
        if pos >= len(toks):
            raise ParseError(
                f"unterminated directive '{name.text}' "
                f"at offset {name.start}")
        if toks[pos].text == ";":
            nodes.append(Node(name.text, args, None, None, None,
                              toks[pos]))
            pos += 1
        elif toks[pos].text == "{":
            brace = toks[pos]
            children, close_pos = parse(toks, pos + 1)
            if close_pos >= len(toks):
                raise ParseError(
                    f"unbalanced braces in the '{name.text}' block "
                    f"at offset {name.start}")
            nodes.append(Node(name.text, args, children, brace,
                              toks[close_pos], None))
            pos = close_pos + 1
        else:
            raise ParseError(
                f"missing ';' after '{name.text}' "
                f"at offset {name.start}")
    return nodes, pos


def find_servers(nodes):
    found = []
    for node in nodes:
        if node.children is None:
            continue
        if node.name == "server":
            found.append(node)
        else:
            found.extend(find_servers(node.children))
    return found


def direct(node, name):
    return [child for child in node.children or []
            if child.name == name]


def arg_texts(node):
    return [arg.text for arg in node.args]


def locations(server):
    return direct(server, "location")


def root_location(server):
    for loc in locations(server):
        if arg_texts(loc) in (["/"], ["^~", "/"]):
            return loc
    return None


def is_redirect_return(node):
    args = arg_texts(node)
    return bool(args) and re.fullmatch(r"3[0-9][0-9]", args[0])


def is_serving(server):
    # A server-level return/rewrite-redirect preempts location
    # selection entirely: this block only redirects or rejects.
    for node in direct(server, "return"):
        if arg_texts(node) and re.fullmatch(
                r"[0-9]{3}", arg_texts(node)[0]):
            return False
    for node in direct(server, "rewrite"):
        args = arg_texts(node)
        if args and args[-1] in ("permanent", "redirect"):
            return False
    loc_root = root_location(server)
    if loc_root is not None:
        for node in direct(loc_root, "return"):
            if is_redirect_return(node):
                return False
    if not locations(server) and not direct(server, "root") \
            and not direct(server, "include"):
        return False
    return True


def host_matches(server):
    if not host:
        return True
    wanted = host.lower()
    for node in direct(server, "server_name"):
        for name in arg_texts(node):
            if name.lower() == wanted:
                return True
    return False


if mode == "scan":
    if not host:
        print("site-root scan: no host given", file=sys.stderr)
        sys.exit(1)
    sections = []
    current_path = None
    current_lines = []
    for line in text.splitlines(keepends=True):
        match = re.match(r"# configuration file (.+):[ \t]*\r?\n?$",
                         line)
        if match:
            if current_path is not None:
                sections.append((current_path,
                                 "".join(current_lines)))
            current_path = match.group(1)
            current_lines = []
        elif current_path is not None:
            current_lines.append(line)
    if current_path is not None:
        sections.append((current_path, "".join(current_lines)))
    seen = set()
    for section_path, body in sections:
        if section_path in seen:
            continue
        # Cheap pre-filter: a matching server_name token must
        # appear literally, so mime.types / geoip map sections
        # are never parsed.
        if host.lower() not in body.lower():
            continue
        try:
            toks = tokenize(body)
            nodes, pos = parse(toks, 0)
            if pos != len(toks):
                raise ParseError("stray '}'")
        except ParseError as exc:
            print(f"site-root scan: cannot parse the "
                  f"{section_path} section of the nginx -T dump "
                  f"({exc}); it is skipped, so a serving block "
                  f"there would not be patched",
                  file=sys.stderr)
            continue
        for server in find_servers(nodes):
            if is_serving(server) and host_matches(server):
                seen.add(section_path)
                print(section_path)
                break
    sys.exit(0)

if mode != "insert":
    print(f"site-root tool: unknown mode '{mode}'", file=sys.stderr)
    sys.exit(1)

try:
    toks = tokenize(text)
    nodes, pos = parse(toks, 0)
    if pos != len(toks):
        raise ParseError("stray '}'")
except ParseError as exc:
    print(f"{path}: {exc}", file=sys.stderr)
    sys.exit(1)

servers = find_servers(nodes)
if not servers:
    print(f"{path}: no server block found", file=sys.stderr)
    sys.exit(1)

GUARD = (
    r'if ($uri ~* "(^|/)\.(?!well-known(/|$))'
    r'|(^|/)(config\.|credential|secret)'
    r'|\.(key|pem|p12|pfx|sql|bak|log|ini|conf|config|yml|yaml'
    r'|toml)$") { return 404; }'
)
HEADERS = [
    'add_header X-Content-Type-Options "nosniff" always;',
    'add_header Content-Security-Policy "sandbox" always;',
    'add_header X-Robots-Tag "noindex" always;',
    'add_header Strict-Transport-Security '
    '"max-age=31536000; includeSubDomains" always;',
]


def named_location_text():
    lines = [
        "    # File manager site root (install.sh): static files",
        "    # only, sensitive names 404 (mirrors the backend",
        "    # guard).",
        "    location @lmp_site_root {",
        f"        root {site_root};",
        "        autoindex off;",
        f"        {GUARD}",
        "        try_files $uri =404;",
    ] + [f"        {header}" for header in HEADERS] + [
        "    }",
    ]
    return "\n".join(lines) + "\n"


def internal_location_text():
    lines = [
        "    # File manager site root (install.sh): internal",
        "    # target of the existence route above; static files",
        "    # only (^~ keeps regex/fastcgi locations from ever",
        "    # executing an uploaded file), sensitive names 404.",
        "    location ^~ /__lmp_site_root/ {",
        "        internal;",
        f"        alias {site_root}/;",
        "        autoindex off;",
        f"        {GUARD}",
        "        try_files $uri =404;",
    ] + [f"        {header}" for header in HEADERS] + [
        "    }",
    ]
    return "\n".join(lines) + "\n"


# Top-level and .well-known .txt only: nested .txt is the RSC
# flight file of a panel route and must keep serving from the
# static export via location / (its fallback below preserves a
# top-level flight .txt the same way). Keep in sync with
# render_nginx_vhost.
TXT_PATTERN = r"^/(?:\.well-known/.+|[^/]+)\.txt$"

# Admin noindex (Reza, 2026-12-23: /admin in ANY form out of
# Google; map design 2026-12-24): $lmp_robots_tag is
# noindex/nofollow (+ the noai reservation) for the admin
# segment, the legacy pre-/admin-move panel routes and the
# legacy auth paths, and location /'s X-Robots-Tag add_header
# emits the variable. The value is computed by the
# http-context map write_fingerprint_conf emits into the
# fingerprint conf - NOT by a set/if inside location /: that
# if created an implicit location and looped /admin/ onto
# itself with a 301 (live 2026-12-24). This tool therefore
# only ensures the header and removes any set/if wiring an
# earlier version (or a manual patch) left in location /.
# $uri is decoded/normalised by nginx and ~* is case-insensitive,
# so /ADMIN, /Admin, mixed case, /%61dmin, //admin, trailing
# slash, subpaths and any query string are all covered; \.txt$
# covers the RSC flight file of the segment root (/admin.txt)
# and \.html$ the try_files internal rewrite of the exact
# segment root (/admin -> /admin.html, live 2026-12-24: the
# exact root lacked noindex while /admin/files had it).
# Keep the path list in sync with the map in
# write_fingerprint_conf below and LEGACY_ADMIN_PATHS in
# backend/services/ai_bots.py.
ADMIN_ROBOTS_PATTERN = (
    r"^/(admin|about|analytics|api-keys|audit-logs|auth|"
    r"blacklist|calendar-events|cron|dashboard|database|docs|"
    r"downloads|firewall|ftp|ippanel|jibit|languages|licenses|"
    r"monitor|network|notifications|product-groups|products|"
    r"profile|reset-password|roles|settings|ssl|terminal|"
    r"users|waf)(/|\.(txt|html)$|$)"
)


def txt_location_text(frontend, with_regex=True, with_named=True):
    lines = []
    if with_regex:
        lines += [
            "    # File manager site root (install.sh): explicit",
            "    # .txt location - the RSC if-blocks in location /",
            "    # break its try_files fallback to @lmp_site_root",
            "    # for .txt URIs (nginx if-in-location, proven live",
            "    # 2026-12-23), so domain-verification .txt files",
            "    # are served here, before location /. Static only,",
            "    # sensitive names 404; a .txt the site root does",
            "    # not have falls back to the static export, so a",
            "    # top-level RSC flight .txt still serves.",
            f"    location ~* {TXT_PATTERN} {{",
            f"        root {site_root};",
            "        autoindex off;",
            f"        {GUARD}",
            "        try_files $uri @lmp_txt_frontend;",
        ] + [f"        {header}" for header in HEADERS] + [
            "    }",
        ]
    if with_named:
        lines += [
            "    location @lmp_txt_frontend {",
            f"        root {frontend};",
            "        autoindex off;",
            f"        {GUARD}",
            "        try_files $uri =404;",
        ] + [f"        {header}" for header in HEADERS] + [
            "    }",
        ]
    return "\n".join(lines) + "\n"


def route_text(indent):
    lines = [
        "# File manager site root (install.sh): serve an existing",
        "# site-root file before the handler below; every other",
        "# request is handled exactly as before. File-like URIs",
        "# (and .well-known paths) only, so panel routes can",
        "# never be shadowed by a same-named site-root file.",
        'set $lmp_site_root_hit "";',
        r'if ($uri ~* "(^/\.well-known/|\.[a-z0-9]{1,16}$)")'
        ' { set $lmp_site_root_hit "1"; }',
        f"if (-f {site_root}$uri)"
        ' { set $lmp_site_root_hit "${lmp_site_root_hit}1"; }',
        'if ($lmp_site_root_hit = "11")'
        " { rewrite ^ /__lmp_site_root$uri last; }",
    ]
    return "".join(f"{indent}{line}\n" for line in lines)


edits = []  # (start, end, replacement), applied back to front


def add_edit(start, end, replacement):
    edits.append((start, end, replacement))


def tail_insert_offset(server):
    # Insert before the closing-brace line when it stands alone,
    # so the inserted locations keep the block's indentation.
    line_start = text.rfind("\n", 0, server.close.start) + 1
    if text[line_start:server.close.start].strip() == "":
        return line_start
    return server.close.start


def directive_start(node):
    # The parser stores no name token; walk back from the first
    # argument (or the brace) over whitespace and the name.
    first = node.args[0].start if node.args else node.brace.start
    pos = first
    while pos > 0 and text[pos - 1] in " \t":
        pos -= 1
    end = pos
    while pos > 0 and (text[pos - 1].isalnum()
                       or text[pos - 1] == "_"):
        pos -= 1
    return pos if text[pos:end] == node.name else first


def node_end(node):
    return node.semi.end if node.semi is not None \
        else node.close.end


def line_span(start, end):
    # Whole-line span when the directive stands alone on its
    # line(s) (the installer/patcher shapes); otherwise just
    # the directive itself, so a same-line neighbour survives.
    line_start = text.rfind("\n", 0, start) + 1
    if text[line_start:start].strip():
        return start, end
    newline = text.find("\n", end)
    if newline == -1:
        return line_start, len(text)
    if text[end:newline].strip() \
            and not text[end:newline].strip().startswith("#"):
        return start, end
    return line_start, newline + 1


def comment_block_start(span_start, marker):
    # Start of the contiguous comment block immediately above
    # span_start, but only when it carries the marker (our own
    # wiring comment); any other comment is left untouched.
    lines = text[:span_start].splitlines(keepends=True)
    block = []
    for line in reversed(lines):
        if line.strip().startswith("#"):
            block.append(line)
        else:
            break
    block.reverse()
    # From the marker line down only: an unrelated comment
    # glued directly above ours is not ours to delete.
    for index, line in enumerate(block):
        if marker in line:
            return span_start - sum(
                len(part) for part in block[index:])
    return span_start


def add_removal_edits(spans):
    # Merge overlapping/adjacent spans (comment + set + if are
    # contiguous) into single deletions. A span sandwiched
    # between blank lines also swallows the following blank
    # line, so no double blank is left behind.
    merged = []
    for start, end in sorted(spans):
        if merged and text[merged[-1][1]:start].strip() == "":
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    for start, end in merged:
        if text[:start].endswith("\n\n") \
                and text[end:end + 1] == "\n":
            end += 1
        add_edit(start, end, "")


serving = 0
for server in servers:
    if not is_serving(server) or not host_matches(server):
        continue
    serving += 1
    tail_parts = []

    # client_max_body_size 64m at server level (raise a smaller
    # value, keep a larger or unparseable one).
    body_sizes = direct(server, "client_max_body_size")
    if body_sizes:
        for node in body_sizes:
            if not node.args:
                continue
            match = re.fullmatch(r"([0-9]+)([kKmMgG]?)",
                                 node.args[0].text)
            if not match:
                continue
            size = int(match.group(1)) * {
                "": 1, "k": 1024, "m": 1024 ** 2,
                "g": 1024 ** 3}[match.group(2).lower()]
            if size < 64 * 1024 ** 2:
                add_edit(node.args[0].start, node.args[-1].end,
                         "64m")
    else:
        names = direct(server, "server_name")
        if names:
            add_edit(names[0].semi.end, names[0].semi.end,
                     "\n    client_max_body_size 64m;")
        else:
            add_edit(server.brace.end, server.brace.end,
                     "\n    client_max_body_size 64m;")

    # The @lmp_site_root named location: an actual definition,
    # not a comment or a try_files reference to it.
    named = None
    internal = None
    txt_named = None
    txt_regex = None
    for loc in locations(server):
        args = arg_texts(loc)
        if args == ["@lmp_site_root"]:
            named = loc
        if args == ["^~", "/__lmp_site_root/"]:
            internal = loc
        if args == ["@lmp_txt_frontend"]:
            txt_named = loc
        if len(args) == 2 and args[0] in ("~", "~*") \
                and ".txt" in args[1]:
            # Our .txt location, or Reza's manual live patch
            # (^/[^/]+\.txt$, root site-root, fallback
            # @lmp_txt_frontend): recognised, never duplicated
            # or removed. An unrelated .txt regex location (no
            # site-root root, no @lmp_txt_frontend fallback)
            # does not count.
            roots = direct(loc, "root")
            try_files = direct(loc, "try_files")
            if args[1] == TXT_PATTERN \
                    or (roots
                        and arg_texts(roots[0]) == [site_root]) \
                    or (try_files and "@lmp_txt_frontend"
                        in arg_texts(try_files[0])):
                txt_regex = loc
    if named is None:
        tail_parts.append(named_location_text())
    else:
        roots = direct(named, "root")
        if not roots:
            add_edit(named.brace.end, named.brace.end,
                     f"\n        root {site_root};")
        elif arg_texts(roots[0]) != [site_root] and roots[0].args:
            add_edit(roots[0].args[0].start,
                     roots[0].args[-1].end, site_root)
    if internal is not None:
        aliases = direct(internal, "alias")
        if not aliases:
            add_edit(internal.brace.end, internal.brace.end,
                     f"\n        alias {site_root}/;")
        elif arg_texts(aliases[0]) != [site_root + "/"] \
                and aliases[0].args:
            add_edit(aliases[0].args[0].start,
                     aliases[0].args[-1].end, site_root + "/")

    # Route from location / (or the server block) to site-root.
    loc_root = root_location(server)
    route_hosts = [server] + ([loc_root] if loc_root else [])

    def has_internal_route(holder):
        # The route rewrite sits inside an if block; search
        # descendants but never a nested location (a route in
        # some other location does not wire location /).
        stack = list(holder.children or [])
        while stack:
            node = stack.pop()
            if node.name == "location":
                continue
            if node.name == "rewrite" and any(
                    "__lmp_site_root" in arg
                    for arg in arg_texts(node)):
                return True
            if node.children:
                stack.extend(node.children)
        return False

    has_route = any(has_internal_route(holder)
                    for holder in route_hosts)
    need_internal = has_route and internal is None
    # Static try_files shape: the one whose @lmp_site_root
    # fallback the RSC if-blocks break for .txt URIs, so it also
    # gets the explicit .txt location below. Existence-route
    # shapes already serve site-root .txt by file existence.
    static_fallback = False

    if not has_route:
        if loc_root is None:
            # No location / of our own to extend (it may come
            # from an include): a server-level existence route
            # at the end of the block, after any WAF/redirect
            # server rewrites that must run first. Adding a
            # location / here could duplicate an included one.
            tail_parts.insert(0, route_text("    "))
            need_internal = internal is None
        else:
            try_files = direct(loc_root, "try_files")
            if try_files:
                node = try_files[0]
                params = arg_texts(node)
                if "@lmp_site_root" in params:
                    static_fallback = True
                elif params and params[-1] == "=404":
                    static_fallback = True
                    add_edit(node.args[-1].start,
                             node.args[-1].end, "@lmp_site_root")
                elif params and "$" in params[-1] \
                        and "?" not in params[-1] \
                        and not params[-1].startswith(("@", "=")):
                    static_fallback = True
                    add_edit(node.semi.start, node.semi.start,
                             " @lmp_site_root")
                else:
                    # Named/=code/static-URI fallback: appending
                    # after it would never be reached (or would
                    # break it), so route by file existence.
                    add_edit(loc_root.brace.end, loc_root.brace.end,
                             "\n" + route_text("        "))
                    need_internal = internal is None
            elif direct(loc_root, "proxy_pass") \
                    or direct(loc_root, "return") \
                    or direct(loc_root, "fastcgi_pass"):
                add_edit(loc_root.brace.end, loc_root.brace.end,
                         "\n" + route_text("        "))
                need_internal = internal is None
            else:
                index_args = []
                for holder in (loc_root, server):
                    for node in direct(holder, "index"):
                        index_args.extend(arg_texts(node))
                if any(not name.endswith(".html")
                       for name in index_args):
                    fallback = "try_files $uri $uri/ " \
                        "@lmp_site_root;"
                else:
                    fallback = "try_files $uri $uri.html " \
                        "$uri/index.html @lmp_site_root;"
                static_fallback = True
                add_edit(loc_root.brace.end, loc_root.brace.end,
                         f"\n        {fallback}\n")
    if static_fallback and arg_texts(loc_root) == ["^~", "/"]:
        # ^~ / stops regex-location matching, so an explicit
        # .txt regex location would never be reached; route by
        # file existence inside location / instead (rewrite
        # last to the internal location, if-safe).
        if not has_route:
            add_edit(loc_root.brace.end, loc_root.brace.end,
                     "\n" + route_text("        "))
            need_internal = internal is None
    elif static_fallback:
        # Explicit .txt site-root location (see TXT_PATTERN).
        # The fallback root is the block's effective docroot, so
        # a foreign static vhost keeps serving its own .txt
        # files; the installer shape resolves to frontend/out.
        frontend = frontend_root
        for holder in (loc_root, server):
            roots = direct(holder, "root")
            if roots and roots[0].args:
                frontend = arg_texts(roots[0])[0]
                break
        if txt_regex is not None:
            roots = direct(txt_regex, "root")
            try_files = direct(txt_regex, "try_files")
            if not roots:
                add_edit(txt_regex.brace.end, txt_regex.brace.end,
                         f"\n        root {site_root};")
            elif roots[0].args \
                    and arg_texts(roots[0]) != [site_root] \
                    and try_files and "@lmp_txt_frontend" \
                    in arg_texts(try_files[0]):
                add_edit(roots[0].args[0].start,
                         roots[0].args[-1].end, site_root)
        if txt_named is not None:
            roots = direct(txt_named, "root")
            if not roots:
                add_edit(txt_named.brace.end, txt_named.brace.end,
                         f"\n        root {frontend};")
            elif roots[0].args \
                    and arg_texts(roots[0]) != [frontend] \
                    and arg_texts(roots[0])[0].endswith(
                        "/frontend/out"):
                # Stale install-dir frontend root only; a
                # recognised manual/foreign root is left alone.
                add_edit(roots[0].args[0].start,
                         roots[0].args[-1].end, frontend)
        if txt_regex is None or txt_named is None:
            block = txt_location_text(
                frontend, with_regex=txt_regex is None,
                with_named=txt_named is None)
            inserted = False
            if loc_root.args:
                line_start = text.rfind(
                    "\n", 0, loc_root.args[0].start) + 1
                if text[line_start:loc_root.args[0].start] \
                        .strip() == "location":
                    add_edit(line_start, line_start, block)
                    inserted = True
            if not inserted:
                tail_parts.append(block)
    # Admin noindex (see ADMIN_ROBOTS_PATTERN): the value of
    # $lmp_robots_tag comes from the http-context map in the
    # fingerprint conf (Step 8, before this patching); here we
    # only (a) remove the broken set/if wiring an earlier
    # version inserted into location / - its if created an
    # implicit location and looped /admin/ onto itself with a
    # 301 (live 2026-12-24) - and (b) ensure location / emits
    # the variable. NEVER insert a set/if for it here.
    # Idempotent: a clean block (map-era installer vhost, or a
    # second repair run) is left byte-identical. An existing
    # literal X-Robots-Tag without noindex becomes the
    # variable (public pages then carry the map default,
    # "noai, noimageai"); a literal already containing
    # noindex is left alone (the whole location is already
    # noindex), as is a foreign variable-valued header. The
    # set/if removal happens regardless of the header shape.
    # No location / (it may come from an include) = no header
    # to patch, but a marked emergency admin location below
    # is still removed.
    removal_spans = []
    # A manual emergency admin location (added live while the
    # panel was unreachable) is removed ONLY when clearly
    # marked "# Admin emergency" in the comment block above
    # it; an unmarked admin location may be intentional, so
    # it is left exactly as is and reported on stderr.
    for loc in locations(server):
        args = arg_texts(loc)
        is_admin_loc = args in (
            ["/admin"], ["/admin/"],
            ["^~", "/admin"], ["^~", "/admin/"]) or (
            len(args) == 2 and args[0] in ("~", "~*") and args[1]
            in ("^/admin(/|$)", "^/admin(/.*)?$", "^/admin/?$",
                "^/admin(/.*)$", "^/admin$"))
        if not is_admin_loc:
            continue
        span = line_span(directive_start(loc), node_end(loc))
        marked = comment_block_start(span[0], "# Admin emergency")
        if marked < span[0]:
            removal_spans.append((marked, span[1]))
        else:
            print(f"{path}: unmarked admin location "
                  f"({' '.join(args)}) left untouched; remove "
                  "it by hand if it was an emergency patch",
                  file=sys.stderr)
    if loc_root is not None:
        # Broken wiring: every direct set of the variable and
        # every direct if whose body sets it (installer shape
        # and patcher-inserted shape alike), plus our
        # "Admin noindex" comment block above the first one.
        broken = [
            node for node in direct(loc_root, "set")
            if arg_texts(node)[:1] == ["$lmp_robots_tag"]]
        broken += [
            node for node in direct(loc_root, "if")
            if any(child.name == "set"
                   and arg_texts(child)[:1]
                   == ["$lmp_robots_tag"]
                   for child in node.children or [])]
        for node in broken:
            span = line_span(directive_start(node),
                             node_end(node))
            removal_spans.append(
                (comment_block_start(span[0], "Admin noindex"),
                 span[1]))
        robots_headers = [
            node for node in direct(loc_root, "add_header")
            if arg_texts(node)
            and arg_texts(node)[0].lower() == "x-robots-tag"]
        header_var = any(
            len(arg_texts(node)) > 1
            and arg_texts(node)[1] == "$lmp_robots_tag"
            for node in robots_headers)
        literal = None
        foreign_var = False
        for node in robots_headers:
            args = arg_texts(node)
            if len(args) > 1 and args[1].startswith("$"):
                if args[1] != "$lmp_robots_tag":
                    foreign_var = True
            elif len(args) > 1:
                literal = node
        already_noindex = literal is not None and "noindex" in \
            arg_texts(literal)[1].lower()
        if not already_noindex and not foreign_var:
            insert_parts = []
            if literal is not None:
                add_edit(literal.args[1].start,
                         literal.args[1].end, "$lmp_robots_tag")
            elif not header_var:
                if not direct(loc_root, "add_header"):
                    # First add_header in this location would
                    # drop every inherited server-level one
                    # (HSTS etc.): repeat them verbatim first.
                    for node in direct(server, "add_header"):
                        parts = [
                            f'"{arg}"' if any(
                                char in arg for char in " \t;{}")
                            else arg
                            for arg in arg_texts(node)]
                        insert_parts.append(
                            "        add_header "
                            + " ".join(parts) + ";\n")
                insert_parts.append(
                    "        add_header X-Robots-Tag "
                    "$lmp_robots_tag always;\n")
            if insert_parts:
                add_edit(loc_root.brace.end, loc_root.brace.end,
                         "\n" + "".join(insert_parts))
    if removal_spans:
        add_removal_edits(removal_spans)
    if need_internal:
        # Internal location before the named one in the tail.
        at = 1 if tail_parts and "__lmp_site_root" in tail_parts[0] \
            and "location" not in tail_parts[0] else 0
        tail_parts.insert(at, internal_location_text())
    if tail_parts:
        offset = tail_insert_offset(server)
        add_edit(offset, offset, "".join(tail_parts))

if serving == 0:
    if host:
        print(f"{path}: no serving server block for {host} found",
              file=sys.stderr)
    else:
        print(f"{path}: no serving server block found",
              file=sys.stderr)
    sys.exit(1)
if not edits:
    print("unchanged")
    sys.exit(0)

edits.sort(key=lambda edit: (edit[0], edit[1]))
for earlier, later in zip(edits, edits[1:]):
    if later[0] < earlier[1]:
        print(f"{path}: overlapping edits; refusing to guess",
              file=sys.stderr)
        sys.exit(1)
for start, end, replacement in reversed(edits):
    text = text[:start] + replacement + text[end:]

try:
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
except OSError as exc:
    print(f"cannot write {path}: {exc}", file=sys.stderr)
    sys.exit(1)
print("changed")
PYEOF
}

# site_root_insert_vhost FILE [HOST] - see site_root_vhost_tool.
site_root_insert_vhost() {
    site_root_vhost_tool insert "$1" "${2:-}"
}

# site_root_scan_dump FILE HOST - see site_root_vhost_tool.
site_root_scan_dump() {
    site_root_vhost_tool scan "$1" "$2"
}

# site_root_patch_one FILE [HOST] - one transactional patch:
# content backup, insert, `nginx -t` gate, reload on success,
# byte-exact rollback + loud warn on failure. The backup is a
# content copy (cat), never cp -a: a symlinked vhost (sites-
# enabled -> sites-available, aaPanel links) must stay a symlink
# and its target must get the restored bytes. Warn-only.
site_root_patch_one() {
    local file="$1" host="${2:-}" backup="" result=""
    backup="$(mktemp)" || backup=""
    if [ -z "$backup" ] || ! cat "$file" > "$backup"; then
        [ -n "$backup" ] && rm -f "$backup"
        warn "File manager: could not back up $file, so its site-root vhost check is skipped (the file is left exactly as it is)."
        return 0
    fi
    if ! result="$(site_root_insert_vhost "$file" "$host")"; then
        rm -f "$backup"
        warn "File manager: could not verify/insert the site-root location in $file (see the error above); the file is left exactly as it is. Check that every serving server block for ${host:-the site} contains the @lmp_site_root location and that location / falls back or routes to the site root."
        return 0
    fi
    if [ "$result" = "unchanged" ]; then
        rm -f "$backup"
        info "File-manager site-root location verified in $file."
        return 0
    fi
    if nginx -t && systemctl reload nginx; then
        rm -f "$backup"
        info "Inserted the file-manager site-root location into $file and reloaded nginx."
    elif cat "$backup" > "$file"; then
        rm -f "$backup"
        warn "File manager: inserting the site-root location into $file failed 'nginx -t' or the reload, so $file was restored byte-for-byte to its previous version. The site stays up, but files in $INSTALL_DIR/site-root will not be served by this vhost until the @lmp_site_root location is added by hand and nginx is reloaded."
    else
        warn "File manager: inserting the site-root location into $file failed AND the previous version could not be restored from $backup. Check $file and run 'nginx -t' by hand; the running nginx still serves its previous config."
    fi
    return 0
}

# verify_site_root_serving - probe the actually-serving nginx,
# not the config files: drop a unique probe file into site-root,
# fetch it from 127.0.0.1 with the site Host (HTTP) and via
# --resolve (HTTPS), require HTTP 200 with the probe content
# (a SPA fallback answering 200 HTML for every path must not
# count), then delete the probe. Warn-only, never die, but
# never silently claim success either: a failed probe names
# the likely causes (foreign/duplicate vhost, no reload,
# permissions/SELinux).
verify_site_root_serving() {
    local site_root="$INSTALL_DIR/site-root"
    local probe_name="" probe_file="" token=""
    local http_body="" https_body="" http_code="000" https_code="000"
    if [ -z "${SITE_HOST:-}" ]; then
        warn "File manager: no site host is known, so site-root serving cannot be probed. Check by hand that a file placed in $site_root answers at the domain root."
        return 0
    fi
    if [ ! -d "$site_root" ]; then
        warn "File manager: $site_root does not exist, so site-root serving cannot be probed and files placed there will not be served."
        return 0
    fi
    if ! command -v curl >/dev/null 2>&1; then
        warn "File manager: curl is not available, so site-root serving cannot be probed. Check by hand that a file placed in $site_root answers at https://$SITE_HOST/."
        return 0
    fi
    probe_name="lmp-site-root-probe-$$-$RANDOM.txt"
    while [ -e "$site_root/$probe_name" ]; do
        probe_name="lmp-site-root-probe-$$-$RANDOM.txt"
    done
    probe_file="$site_root/$probe_name"
    token="lmp-site-root-probe-$$-$RANDOM"
    if ! printf '%s\n' "$token" > "$probe_file"; then
        warn "File manager: could not create the site-root probe file $probe_file (permissions/ownership), so serving cannot be verified. Files the panel places in $site_root may not be served."
        return 0
    fi
    chmod 644 "$probe_file" 2>/dev/null || true
    http_body="$(mktemp)" || http_body=""
    https_body="$(mktemp)" || https_body=""
    http_code="$(curl -sS --max-time 10 -A 'Mozilla/5.0' \
        -o "${http_body:-/dev/null}" -w '%{http_code}' \
        -H "Host: $SITE_HOST" \
        "http://127.0.0.1/$probe_name" 2>/dev/null)" \
        || http_code="000"
    [ -n "$http_code" ] || http_code="000"
    https_code="$(curl -ksS --max-time 10 -A 'Mozilla/5.0' \
        -o "${https_body:-/dev/null}" -w '%{http_code}' \
        --resolve "$SITE_HOST:443:127.0.0.1" \
        "https://$SITE_HOST/$probe_name" 2>/dev/null)" \
        || https_code="000"
    [ -n "$https_code" ] || https_code="000"
    rm -f "$probe_file" \
        || warn "File manager: could not delete the site-root probe file $probe_file; remove it by hand."
    if [ "$https_code" = "200" ] && [ -n "$https_body" ] \
            && grep -Fq "$token" "$https_body"; then
        info "File-manager site root verified live: https://$SITE_HOST/$probe_name answered 200 with the probe content (probe deleted)."
    elif [ "$http_code" = "200" ] && [ -n "$http_body" ] \
            && grep -Fq "$token" "$http_body" \
            && [ "${HTTPS_OK:-0}" != "1" ]; then
        info "File-manager site root verified live: http://$SITE_HOST/$probe_name answered 200 with the probe content (probe deleted)."
    else
        warn "File manager: SITE-ROOT SERVING PROBE FAILED - a probe file placed in $site_root was NOT served at the domain root (HTTP $http_code, HTTPS $https_code; expected 200 with the probe content). Files placed in the site root (e.g. domain-verification files) will 404 until this is fixed. Likely causes: a foreign or duplicate vhost for $SITE_HOST is the block actually serving and still lacks the site-root wiring, nginx was not reloaded with the patched config, or $site_root permissions/SELinux block nginx. Check 'nginx -T' for every server_name $SITE_HOST block. The install continues; re-run --repair after fixing the vhost."
    fi
    [ -n "$http_body" ] && rm -f "$http_body"
    [ -n "$https_body" ] && rm -f "$https_body"
    return 0
}

# ensure_site_root_vhost - Step 10, after certbot / the custom-SSL
# reapply rewrote the vhost: verify the site-root wiring survived
# in every serving block of the installer vhost AND of every
# other config file nginx actually loads that serves $SITE_HOST
# (aaPanel-style vhost, an old duplicate server_name block, a
# file certbot edited instead - the installer file can be
# perfect while the live 443 block has no wiring, which is
# exactly how mrwhmcs.ir/27112110.txt 404ed on 2026-12-23).
# Discovery parses `nginx -T`; only exact server_name token
# matches are patched, never sibling subdomains. Each file is
# patched transactionally (site_root_patch_one), then actual
# serving is probed (verify_site_root_serving). Warn-only,
# never die: HTTPS without the site-root fallback beats a
# broken site, and the next --repair retries.
ensure_site_root_vhost() {
    local dump="" candidates_file="" candidate="" canon=""
    local installer_canon=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would verify the file-manager site-root location (@lmp_site_root, explicit top-level/.well-known .txt location with @lmp_txt_frontend fallback, try_files fallback or existence route, client_max_body_size 64m, admin X-Robots-Tag noindex wiring in location /) is present in every serving server block of the rewritten vhost and of every other config file 'nginx -T' shows serving ${SITE_HOST:-the site host} (exact server_name token only, never sibling subdomains); where a block lacks it, insert it per file with a backup, gate on 'nginx -t', reload on success, restore the previous file byte-for-byte and warn on failure; then probe actual serving with a temporary site-root probe file fetched from 127.0.0.1 (HTTP Host header and HTTPS --resolve) and warn loudly if it is not served (never fail the install for this)."
        return 0
    fi
    if [ -z "${NGINX_VHOST_FILE:-}" ] || [ ! -f "$NGINX_VHOST_FILE" ]; then
        warn "File manager: vhost file '${NGINX_VHOST_FILE:-}' not found; cannot verify the site-root location there. Files placed in $INSTALL_DIR/site-root will not be served until a serving vhost contains the @lmp_site_root location and location / falls back or routes to it."
    else
        installer_canon="$(readlink -f "$NGINX_VHOST_FILE" 2>/dev/null \
            || printf '%s' "$NGINX_VHOST_FILE")"
        site_root_patch_one "$NGINX_VHOST_FILE" ""
    fi
    if [ -z "${SITE_HOST:-}" ]; then
        warn "File manager: no site host is known, so other vhost files serving the site cannot be discovered from 'nginx -T' and site-root serving cannot be probed."
        return 0
    fi
    dump="$(mktemp)" || dump=""
    candidates_file="$(mktemp)" || candidates_file=""
    if [ -z "$dump" ] || [ -z "$candidates_file" ]; then
        [ -n "$dump" ] && rm -f "$dump"
        [ -n "$candidates_file" ] && rm -f "$candidates_file"
        warn "File manager: could not create temp files for the 'nginx -T' vhost discovery, so only the installer vhost was checked; a foreign vhost serving $SITE_HOST could still lack the site-root wiring."
    elif ! nginx -T > "$dump" 2> "$candidates_file"; then
        cat "$candidates_file" >&2 || true
        rm -f "$dump" "$candidates_file"
        warn "File manager: 'nginx -T' failed (see the nginx error above), so other vhost files serving $SITE_HOST cannot be discovered; only the installer vhost was checked. A foreign or duplicate vhost could still be the block actually serving without the site-root wiring - fix the nginx config error and re-run --repair."
    elif ! site_root_scan_dump "$dump" "$SITE_HOST" \
            > "$candidates_file"; then
        rm -f "$dump" "$candidates_file"
        warn "File manager: scanning the 'nginx -T' dump for vhosts serving $SITE_HOST failed (see the error above); only the installer vhost was checked."
    else
        rm -f "$dump"
        while IFS= read -r candidate; do
            [ -n "$candidate" ] || continue
            case "$candidate" in
                /*) ;;
                *)
                    warn "File manager: 'nginx -T' lists the relative config path '$candidate' as serving $SITE_HOST; it cannot be patched safely without knowing the nginx prefix, so it is skipped. Add the @lmp_site_root wiring there by hand."
                    continue
                    ;;
            esac
            if [ ! -f "$candidate" ]; then
                warn "File manager: 'nginx -T' lists $candidate as serving $SITE_HOST, but it is not a regular file; it is skipped. Add the @lmp_site_root wiring there by hand."
                continue
            fi
            canon="$(readlink -f "$candidate" 2>/dev/null \
                || printf '%s' "$candidate")"
            # The installer vhost (and any symlink to it) was
            # already patched above; a duplicate symlink to a
            # foreign file re-checks as unchanged, harmlessly.
            [ "$canon" = "$installer_canon" ] && continue
            info "File manager: $candidate also serves $SITE_HOST; verifying its site-root wiring."
            site_root_patch_one "$candidate" "$SITE_HOST"
        done < "$candidates_file"
        rm -f "$candidates_file"
    fi
    verify_site_root_serving
    return 0
}

# setup_waf_files - Step 8, before the vhost is written and before
# `nginx -t` (the vhost includes waf-server.conf, which references
# the waf-http.conf variables and the access log path - all three
# must exist first). Idempotent and repair-safe: existing config
# files are never overwritten, only ownership is healed.
setup_waf_files() {
    local waf_dir="$INSTALL_DIR/waf" log_group="www-data" lr_tmp=""
    [ "${OS_FAMILY:-}" = "rhel" ] && log_group="nginx"
    if [ "$DRY_RUN" = "1" ]; then
        info "Would create the WAF directory $waf_dir (owner $SERVICE_USER, mode 755)."
        info "Would write the initial $waf_dir/waf-http.conf ONLY if absent (a backend-generated file is never overwritten):"
        render_waf_http_conf
        info "Would write the initial $waf_dir/waf-server.conf ONLY if absent (pass-through until the backend applies the real rules):"
        render_waf_server_conf
        info "Would create $waf_dir/waf-access.log if absent, then chown $SERVICE_USER:$log_group and chmod 664 (nginx writes it, the backend reads/truncates it)."
        info "Would write $WAF_LOGROTATE_FILE if changed (daily, rotate 14, compress, copytruncate, su $SERVICE_USER $log_group):"
        render_waf_logrotate "$log_group"
        return 0
    fi
    mkdir -p "$waf_dir" \
        || die "Step 8 failed: could not create the WAF directory $waf_dir."
    chown "$SERVICE_USER":"$SERVICE_USER" "$waf_dir" 2>/dev/null \
        || warn "WAF: could not chown $waf_dir to $SERVICE_USER; the backend may be unable to write WAF config there."
    chmod 755 "$waf_dir" 2>/dev/null \
        || warn "WAF: could not chmod 755 $waf_dir; nginx may be unable to traverse into it."
    if [ -f "$waf_dir/waf-http.conf" ]; then
        info "Keeping the existing $waf_dir/waf-http.conf (backend-generated config is never overwritten)."
    else
        render_waf_http_conf > "$waf_dir/waf-http.conf" \
            || die "Step 8 failed: could not write the initial $waf_dir/waf-http.conf."
        chmod 644 "$waf_dir/waf-http.conf" || true
        info "Wrote the initial pass-through $waf_dir/waf-http.conf."
    fi
    if [ -f "$waf_dir/waf-server.conf" ]; then
        info "Keeping the existing $waf_dir/waf-server.conf (backend-generated config is never overwritten)."
    else
        render_waf_server_conf > "$waf_dir/waf-server.conf" \
            || die "Step 8 failed: could not write the initial $waf_dir/waf-server.conf."
        chmod 644 "$waf_dir/waf-server.conf" || true
        info "Wrote the initial pass-through $waf_dir/waf-server.conf."
    fi
    # Heal ownership (content untouched) so panel WAF applies can
    # always rewrite both files.
    chown "$SERVICE_USER":"$SERVICE_USER" \
        "$waf_dir/waf-http.conf" "$waf_dir/waf-server.conf" 2>/dev/null \
        || warn "WAF: could not chown the WAF config files to $SERVICE_USER; WAF applies from the panel may fail."
    if [ ! -f "$waf_dir/waf-access.log" ]; then
        touch "$waf_dir/waf-access.log" \
            || die "Step 8 failed: could not create $waf_dir/waf-access.log (nginx opens it at startup; a missing log path fails 'nginx -t')."
    fi
    if ! chown "$SERVICE_USER":"$log_group" "$waf_dir/waf-access.log" 2>/dev/null; then
        warn "WAF: could not chown $waf_dir/waf-access.log to $SERVICE_USER:$log_group (group missing?); falling back to $SERVICE_USER:$SERVICE_USER. The nginx master opens the log as root, so logging still works."
        chown "$SERVICE_USER":"$SERVICE_USER" "$waf_dir/waf-access.log" 2>/dev/null || true
    fi
    chmod 664 "$waf_dir/waf-access.log" 2>/dev/null \
        || warn "WAF: could not chmod 664 $waf_dir/waf-access.log."
    if [ -d /etc/logrotate.d ]; then
        lr_tmp="$(mktemp)" || lr_tmp=""
        if [ -n "$lr_tmp" ] && render_waf_logrotate "$log_group" > "$lr_tmp"; then
            chmod 644 "$lr_tmp"
            chown root:root "$lr_tmp" 2>/dev/null || true
            if [ -f "$WAF_LOGROTATE_FILE" ] && cmp -s "$lr_tmp" "$WAF_LOGROTATE_FILE"; then
                rm -f "$lr_tmp"
                info "Logrotate config $WAF_LOGROTATE_FILE is already up to date."
            elif mv "$lr_tmp" "$WAF_LOGROTATE_FILE"; then
                info "Installed logrotate config $WAF_LOGROTATE_FILE (daily, rotate 14, copytruncate)."
            else
                rm -f "$lr_tmp"
                warn "WAF: could not install $WAF_LOGROTATE_FILE; $waf_dir/waf-access.log will grow until logrotate is configured by hand."
            fi
        else
            [ -n "$lr_tmp" ] && rm -f "$lr_tmp"
            warn "WAF: could not render the logrotate config; $waf_dir/waf-access.log will grow until logrotate is configured by hand."
        fi
    else
        warn "WAF: /etc/logrotate.d does not exist (logrotate not installed?); $waf_dir/waf-access.log will grow until logrotate is configured by hand."
    fi
    # SELinux (RHEL enforcing): nginx must be allowed to open/write
    # the access log under $INSTALL_DIR; without the rw type the
    # master fails to open it and nginx will not start/reload.
    if [ "${OS_FAMILY:-}" = "rhel" ] && command -v chcon >/dev/null 2>&1; then
        chcon -R -t httpd_sys_rw_content_t "$waf_dir" 2>/dev/null \
            || warn "WAF: could not set the SELinux type httpd_sys_rw_content_t on $waf_dir; under SELinux enforcing, nginx may be unable to open the WAF access log."
    fi
}

# download_geoip - Step 8 (after nginx is up, before the backend
# starts and syncs WAF rules). Primary source: MaxMind GeoLite2
# country CSVs redistributed by sapics/ip-location-db (GitHub
# releases, no account; updates twice weekly). DB-IP free country
# lite mapped datacenter/VPN ranges to the registration country
# (2026-12-14: a London OVH address resolved to FR, so a GB region
# block never matched) - it stays only as a fallback when the
# GeoLite2 download fails AND no usable file exists yet. Both
# GeoLite2 files (IPv4 + IPv6) must download and validate (size
# > 1MB, > 50000 lines, every line start_ip,end_ip,CC) before the
# merged gzip atomically replaces the existing file; a failed
# refresh keeps the old file. Fresh install keeps a file <= 7 days
# old; --repair always attempts a refresh (so a pre-existing DB-IP
# file is replaced by GeoLite2). Every failure is warn-only.
download_geoip() {
    local waf_dir="$INSTALL_DIR/waf"
    local dest="$waf_dir/geoip-country.csv.gz"
    local base="https://github.com/sapics/ip-location-db/releases/download/latest"
    local cur_month="" prev_month="" ym="" tmp_file="" size="" magic=""
    local mtime="" age_days="" tmp_v4="" tmp_v6="" tmp_gz="" ok=""
    cur_month="$(date +%Y-%m)"
    prev_month="$(date -d 'last month' +%Y-%m 2>/dev/null || python3 -c 'import datetime; d = datetime.date.today().replace(day=1) - datetime.timedelta(days=1); print(d.strftime("%Y-%m"))')"
    if [ "$DRY_RUN" = "1" ]; then
        info "Would download the MaxMind GeoLite2 country database (via sapics/ip-location-db) to $dest - on --repair always, otherwise if missing or older than 7 days (an existing file is only replaced by a validated download; DB-IP country lite is the fallback when GeoLite2 fails and no usable file exists):"
        info "  curl -fsSL --connect-timeout 15 --max-time 180 $base/geolite2-country-ipv4.csv"
        info "  curl -fsSL --connect-timeout 15 --max-time 180 $base/geolite2-country-ipv6.csv"
        info "  Validated before install: both files > 1MB, > 50000 lines, every line start_ip,end_ip,CC; merged and gzipped. Any failure is warn-only: region rules and the attack map degrade, the install continues."
        return 0
    fi
    if [ -f "$dest" ] && [ "$REPAIR" != "1" ]; then
        mtime="$(stat -c %Y "$dest" 2>/dev/null || echo 0)"
        age_days=$(( ($(date +%s) - mtime) / 86400 ))
        if [ "$age_days" -le 7 ]; then
            info "GeoIP country database is present and ${age_days} day(s) old (<= 7); keeping $dest."
            return 0
        fi
        info "GeoIP country database is ${age_days} day(s) old (> 7); refreshing it."
    fi
    tmp_v4="$(mktemp "$waf_dir/.geoip-v4-XXXXXX" 2>/dev/null)" || tmp_v4=""
    tmp_v6="$(mktemp "$waf_dir/.geoip-v6-XXXXXX" 2>/dev/null)" || tmp_v6=""
    tmp_gz="$(mktemp "$waf_dir/.geoip-country-XXXXXX" 2>/dev/null)" || tmp_gz=""
    if [ -z "$tmp_v4" ] || [ -z "$tmp_v6" ] || [ -z "$tmp_gz" ]; then
        warn "WAF: could not create temp files in $waf_dir for the GeoIP download; skipping it (region rules and the attack map will degrade until $dest exists)."
        rm -f "$tmp_v4" "$tmp_v6" "$tmp_gz"
        return 0
    fi
    ok=1
    for pair in "ipv4:$tmp_v4" "ipv6:$tmp_v6"; do
        if ! curl -fsSL --connect-timeout 15 --max-time 180 \
                -o "${pair#*:}" "$base/geolite2-country-${pair%%:*}.csv"; then
            ok=""
            break
        fi
        size="$(stat -c %s "${pair#*:}" 2>/dev/null || echo 0)"
        if [ "$size" -le 1048576 ] || ! awk -F, '
                NF != 3 || $1 == "" || $2 == "" || $3 !~ /^[A-Z][A-Z]$/ { bad++ }
                END { exit (bad > 0 || NR <= 50000) ? 1 : 0 }' "${pair#*:}"; then
            warn "WAF: GeoLite2 ${pair%%:*} download failed validation (size $size bytes); discarding it."
            ok=""
            break
        fi
    done
    if [ -n "$ok" ] && command -v gzip >/dev/null 2>&1 \
            && cat "$tmp_v4" "$tmp_v6" | gzip -c > "$tmp_gz" \
            && gzip -t "$tmp_gz" 2>/dev/null; then
        chmod 644 "$tmp_gz" || true
        chown "$SERVICE_USER":"$SERVICE_USER" "$tmp_gz" 2>/dev/null || true
        size="$(stat -c %s "$tmp_gz" 2>/dev/null || echo 0)"
        if mv "$tmp_gz" "$dest"; then
            info "GeoIP country database installed: $dest (MaxMind GeoLite2 via sapics/ip-location-db, $size bytes)."
            rm -f "$tmp_v4" "$tmp_v6"
            return 0
        fi
        warn "WAF: GeoLite2 download validated but could not be moved into $dest."
    fi
    rm -f "$tmp_v4" "$tmp_v6" "$tmp_gz"
    if [ -f "$dest" ]; then
        warn "WAF: could not refresh the GeoIP country database from GeoLite2; keeping the existing $dest. Re-run --repair to retry. The install continues."
        return 0
    fi
    # No usable file at all: DB-IP country lite fallback (current
    # month, then previous - the new month's file appears a few
    # days into the month).
    for ym in "$cur_month" "$prev_month"; do
        tmp_file="$(mktemp "$waf_dir/.geoip-country-XXXXXX" 2>/dev/null)" || tmp_file=""
        if [ -z "$tmp_file" ]; then
            warn "WAF: could not create a temp file in $waf_dir for the GeoIP download; skipping it (region rules and the attack map will degrade until $dest exists)."
            return 0
        fi
        if curl -fsSL --connect-timeout 15 --max-time 120 -o "$tmp_file" \
                "https://download.db-ip.com/free/dbip-country-lite-$ym.csv.gz"; then
            size="$(stat -c %s "$tmp_file" 2>/dev/null || echo 0)"
            magic="$(head -c 2 "$tmp_file" 2>/dev/null | od -An -tx1 | tr -d ' \n')"
            if [ "$size" -gt 1048576 ] && [ "$magic" = "1f8b" ] \
                    && { ! command -v gzip >/dev/null 2>&1 || gzip -t "$tmp_file" 2>/dev/null; }; then
                chmod 644 "$tmp_file" || true
                chown "$SERVICE_USER":"$SERVICE_USER" "$tmp_file" 2>/dev/null || true
                if mv "$tmp_file" "$dest"; then
                    info "GeoIP country database installed: $dest (DB-IP country lite $ym fallback, $size bytes)."
                    return 0
                fi
                warn "WAF: GeoIP download validated but could not be moved into $dest."
            else
                warn "WAF: GeoIP download for $ym failed validation (size $size bytes, gzip magic '$magic'); discarding it."
            fi
        else
            info "GeoIP download for $ym did not succeed; trying the fallback month."
        fi
        rm -f "$tmp_file"
    done
    warn "WAF: could not download any GeoIP country database (GeoLite2, then DB-IP $cur_month/$prev_month). Region rules and the attack map will degrade until $dest exists; re-run --repair to retry. The install continues."
    return 0
}

# download_threat_feeds - Step 8, beside download_geoip. Free,
# no-account threat-IP databases for the WAF suspicious-IP
# challenge (2026-12-14): FireHOL level1, Spamhaus DROP(+v6), Tor
# exit list, IPsum. Files land in $INSTALL_DIR/waf/threat/; the
# backend parses them (services.threat_feeds). Daily refresh at
# 08:00 server local time runs via the license-manager-feed-update
# systemd timer (ensure_feed_update_timer below); this installer
# download is the install/repair seed. Each file is validated
# (size + line count) before an atomic replace; any failure is
# warn-only and keeps the previous file - a feed problem must never
# break the install.
# Tor (2026-12-15): check.torproject.org is unreachable from the
# panel's Iran server (Tor showed "not downloaded" while the other
# feeds succeeded), so dan.me.uk is primary with the Tor Project
# bulk list and a GitHub mirror as fallbacks, tried in order until
# one validates. Spec format: name|file|min_lines|alternatives,
# alternatives space-separated, '+' joins URLs to concatenate
# (Spamhaus v4+v6).
download_threat_feeds() {
    local threat_dir="$INSTALL_DIR/waf/threat"
    local name="" file="" min_lines="" alternatives="" alt="" url=""
    local tmp_file="" size="" lines="" ok=""
    local feeds="firehol|firehol_level1.netset|1000|https://raw.githubusercontent.com/firehol/blocklist-ipsets/master/firehol_level1.netset
spamhaus|spamhaus_drop.txt|500|https://www.spamhaus.org/drop/drop.txt+https://www.spamhaus.org/drop/dropv6.txt
tor|tor_exits.txt|500|https://www.dan.me.uk/torlist/?exit https://check.torproject.org/torbulkexitlist https://raw.githubusercontent.com/SecOps-Institute/Tor-IP-Addresses/master/tor-exit-nodes.lst
ipsum|ipsum.txt|10000|https://raw.githubusercontent.com/stamparm/ipsum/master/ipsum.txt"
    if [ "$DRY_RUN" = "1" ]; then
        info "Would download the WAF threat-IP databases (FireHOL level1, Spamhaus DROP, Tor exit list with fallbacks, IPsum) to $threat_dir - validated before install, warn-only on failure (daily 08:00 refresh via the license-manager-feed-update timer):"
        printf '%s\n' "$feeds" | while IFS='|' read -r name file min_lines alternatives; do
            info "  $name -> $threat_dir/$file from $alternatives"
        done
        return 0
    fi
    mkdir -p "$threat_dir" || {
        warn "WAF: could not create $threat_dir; threat-IP databases skipped (the suspicious-IP challenge will rely on behavior only). The install continues."
        return 0
    }
    chown "$SERVICE_USER":"$SERVICE_USER" "$threat_dir" 2>/dev/null || true
    printf '%s\n' "$feeds" | while IFS='|' read -r name file min_lines alternatives; do
        ok=""
        for alt in $alternatives; do
            tmp_file="$(mktemp "$threat_dir/.feed-XXXXXX" 2>/dev/null)" || tmp_file=""
            if [ -z "$tmp_file" ]; then
                warn "WAF: could not create a temp file in $threat_dir for the $name threat feed; skipping it."
                break
            fi
            ok=1
            # '+'-joined URLs concatenate into the one file.
            local IFS='+'
            for url in $alt; do
                if ! curl -fsSL --connect-timeout 15 --max-time 120 \
                        -A "LicenseManagerPro-WAF/1.0" "$url" >> "$tmp_file"; then
                    ok=""
                    break
                fi
            done
            unset IFS
            if [ -n "$ok" ]; then
                size="$(stat -c %s "$tmp_file" 2>/dev/null || echo 0)"
                lines="$(wc -l < "$tmp_file" 2>/dev/null || echo 0)"
                if [ "$size" -gt 10240 ] && [ "$lines" -ge "$min_lines" ]; then
                    chmod 644 "$tmp_file" || true
                    chown "$SERVICE_USER":"$SERVICE_USER" "$tmp_file" 2>/dev/null || true
                    if mv "$tmp_file" "$threat_dir/$file"; then
                        info "Threat-IP database installed: $threat_dir/$file ($name, $lines lines, from $alt)."
                        break
                    fi
                    warn "WAF: $name threat feed validated but could not be moved into $threat_dir/$file."
                else
                    warn "WAF: $name threat feed from $alt failed validation (size $size bytes, $lines lines, need >= $min_lines); trying the next source."
                fi
            else
                warn "WAF: could not download the $name threat-IP database from $alt; trying the next source."
            fi
            rm -f "$tmp_file"
            ok=""
        done
        if [ -z "$ok" ]; then
            warn "WAF: all sources for the $name threat-IP database failed; keeping any existing $threat_dir/$file. The daily 08:00 update retries; re-run --repair to retry now."
        fi
    done
    return 0
}

# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------
# Hidden test/operator modes (used by backend/tests/
# test_installer_production_tree.py and test_installer_waf.py; not
# shown in --help):
#   --verify-production-tree=DIR  read-only check, exit 0 = clean, 1 = dirty
#   --prune-production-tree=DIR   prune DIR in place, then exit
#   --sync-tree-src=DIR --sync-tree-dst=DIR  delete-sync SRC into DST
#                                 (stale files removed, runtime state
#                                 preserved), then exit
#   --waf-http-include=FILE       insert the WAF http include into FILE
#                                 (an nginx.conf), print inserted/
#                                 already-present, then exit
#   --waf-vhost-include=FILE      insert the WAF server include into
#                                 FILE (a vhost) where a serving
#                                 server block lacks it, print
#                                 changed/unchanged, then exit
#   --site-root-vhost=FILE        insert the file-manager site-root
#                                 location + location / fallback or
#                                 existence route +
#                                 client_max_body_size 64m into FILE
#                                 (a vhost) where a serving server
#                                 block lacks them, print
#                                 changed/unchanged, then exit;
#                                 with --domain=HOST only blocks
#                                 whose server_name has HOST as an
#                                 exact token are patched
#   --site-root-scan=FILE         FILE is an `nginx -T` dump; with
#                                 --domain=HOST, print every config
#                                 file in it that contains a
#                                 serving server block for HOST
#                                 (exact server_name token), then
#                                 exit
# The WAF and site-root modes honour --install-dir for the paths
# they write and only edit/read the named file (no nginx -t /
# reload - the Step 8/10 wrappers around the same helpers do
# that).
CHECK_TREE=""
PRUNE_TREE=""
WAF_HTTP_INCLUDE_FILE=""
WAF_VHOST_INCLUDE_FILE=""
SITE_ROOT_VHOST_FILE=""
SITE_ROOT_SCAN_FILE=""
SYNC_TREE_SRC=""
SYNC_TREE_DST=""
REMOVE_STALE_FRONTEND=""
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=1 ;;
        --repair) REPAIR=1 ;;
        --no-ssl) NO_SSL=1 ;;
        --skip-admin) SKIP_ADMIN=1 ;;
        --domain=*) DOMAIN="${arg#--domain=}" ;;
        --admin-email=*) ADMIN_EMAIL="${arg#--admin-email=}" ;;
        --install-dir=*) INSTALL_DIR="${arg#--install-dir=}" ;;
        --branch=*) BRANCH="${arg#--branch=}" ;;
        --verify-production-tree=*) CHECK_TREE="${arg#--verify-production-tree=}" ;;
        --prune-production-tree=*) PRUNE_TREE="${arg#--prune-production-tree=}" ;;
        --waf-http-include=*) WAF_HTTP_INCLUDE_FILE="${arg#--waf-http-include=}" ;;
        --waf-vhost-include=*) WAF_VHOST_INCLUDE_FILE="${arg#--waf-vhost-include=}" ;;
        --site-root-vhost=*) SITE_ROOT_VHOST_FILE="${arg#--site-root-vhost=}" ;;
        --site-root-scan=*) SITE_ROOT_SCAN_FILE="${arg#--site-root-scan=}" ;;
        --sync-tree-src=*) SYNC_TREE_SRC="${arg#--sync-tree-src=}" ;;
        --sync-tree-dst=*) SYNC_TREE_DST="${arg#--sync-tree-dst=}" ;;
        --remove-stale-frontend=*) REMOVE_STALE_FRONTEND="${arg#--remove-stale-frontend=}" ;;
        --help|-h) ;; # handled above
        --admin-password=*|--db-password=*)
            die "Option '${arg%%=*}' was removed (security): a password on the command line is visible in 'ps' output and shell history. Set LMP_ADMIN_PASSWORD / LMP_DB_PASSWORD in the environment instead, or let the wizard ask for it with hidden input." ;;
        *) die "Unknown option: $arg (see --help)." ;;
    esac
done

# Test/operator modes run standalone (no root, no wizard, no install).
if [ -n "$CHECK_TREE" ]; then
    [ -d "$CHECK_TREE" ] || die "--verify-production-tree: '$CHECK_TREE' is not a directory."
    verify_production_tree "$CHECK_TREE"
    exit 0
fi
if [ -n "$PRUNE_TREE" ]; then
    prune_production_tree "$PRUNE_TREE"
    verify_production_tree "$PRUNE_TREE"
    exit 0
fi
if [ -n "$SYNC_TREE_SRC" ] || [ -n "$SYNC_TREE_DST" ]; then
    [ -n "$SYNC_TREE_SRC" ] && [ -n "$SYNC_TREE_DST" ] \
        || die "--sync-tree needs both --sync-tree-src=DIR and --sync-tree-dst=DIR."
    sync_tree_delete "$SYNC_TREE_SRC" "$SYNC_TREE_DST"
    exit 0
fi
if [ -n "$REMOVE_STALE_FRONTEND" ]; then
    remove_stale_frontend_routes "$REMOVE_STALE_FRONTEND"
    exit 0
fi
if [ -n "$WAF_HTTP_INCLUDE_FILE" ]; then
    waf_insert_http_include "$WAF_HTTP_INCLUDE_FILE"
    exit 0
fi
if [ -n "$WAF_VHOST_INCLUDE_FILE" ]; then
    waf_insert_server_include "$WAF_VHOST_INCLUDE_FILE"
    exit 0
fi
if [ -n "$SITE_ROOT_SCAN_FILE" ]; then
    [ -n "$DOMAIN" ] \
        || die "--site-root-scan needs --domain=HOST (the exact server_name token to look for)."
    site_root_scan_dump "$SITE_ROOT_SCAN_FILE" "$DOMAIN"
    exit 0
fi
if [ -n "$SITE_ROOT_VHOST_FILE" ]; then
    site_root_insert_vhost "$SITE_ROOT_VHOST_FILE" "$DOMAIN"
    exit 0
fi

# ---------------------------------------------------------------------------
# Step 0 - checks: root, OS, ports, piped-run guard
# ---------------------------------------------------------------------------
step "Step 0/10 - Pre-flight checks"

# Piped runs (curl | bash) set $0 to "bash", so $0 is not a real file.
if [ "$DRY_RUN" != "1" ] && [ "$(id -u)" -ne 0 ] && [ ! -f "$0" ]; then
    die "This installer must run as root. Run it with sudo, or download it first and run 'sudo ./install.sh'."
fi
if [ "$DRY_RUN" != "1" ] && [ "$(id -u)" -ne 0 ]; then
    die "This installer must run as root (it writes to /opt, /etc and systemd). Re-run with sudo."
fi

# OS detection: Debian/Ubuntu (apt) or RHEL/Rocky/Alma/CentOS/Fedora (dnf).
OS_FAMILY=""
OS_ID=""
OS_VERSION=""
if [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    OS_ID="${ID:-}"
    OS_VERSION="${VERSION_ID:-}"
    case "$ID" in
        ubuntu|debian) OS_FAMILY="debian" ;;
        rhel|rocky|almalinux|centos|fedora) OS_FAMILY="rhel" ;;
        *) case "${ID_LIKE:-}" in
               *debian*) OS_FAMILY="debian" ;;
               *rhel*|*fedora*) OS_FAMILY="rhel" ;;
           esac ;;
    esac
fi
[ -n "$OS_FAMILY" ] || die "Unsupported OS: could not detect a Debian/Ubuntu or RHEL-family system from /etc/os-release."
info "OS: $OS_ID $OS_VERSION ($OS_FAMILY)."

# The script's own directory (empty when piped through bash -c).
SCRIPT_DIR=""
if [ -f "$0" ]; then
    SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
else
    SCRIPT_DIR="$PWD"
fi

# Ports 80/443 must be free (nginx will bind them). On a repair run the
# listener is normally this installer's own nginx, which step 8 rewrites
# and reloads anyway — so exempt it (and only it) instead of failing.
for port in 80 443; do
    if command -v ss >/dev/null 2>&1 && ss -ltn "sport = :$port" 2>/dev/null | grep -q ":$port"; then
        if [ "$REPAIR" -eq 1 ] && ss -ltnp "sport = :$port" 2>/dev/null | grep -qi "nginx"; then
            info "Port $port is held by nginx (repair run; step 8 will reload it)."
        else
            die "Port $port is already in use (something else is listening). Stop that service first, then re-run."
        fi
    fi
done

# A previous install exists: only --repair may touch it.
if [ "$REPAIR" -eq 0 ] && [ -f "$INSTALL_DIR/.installed" ] && [ "$DRY_RUN" != "1" ]; then
    die "An install already exists at $INSTALL_DIR (marker .installed found). To refresh it safely (keeps the database, backend/.env and the admin account), re-run with --repair."
fi

# ---------------------------------------------------------------------------
# Setup wizard - admin account, domain, database password
# ---------------------------------------------------------------------------
if [ "$REPAIR" -eq 0 ]; then
    if [ "$DRY_RUN" = "1" ]; then
        # Dry-run: use placeholders so the wizard loops pass without a tty.
        [ -n "$ADMIN_EMAIL" ] || ADMIN_EMAIL="admin@example.com"
        [ -n "$ADMIN_PASSWORD" ] || ADMIN_PASSWORD="dry-run-password-123"
        [ -n "$DB_PASSWORD" ] || DB_PASSWORD="dry-run-db-password"
        info "Dry-run: using placeholder admin/database values (nothing is installed)."
    fi
    if [ "$DRY_RUN" != "1" ]; then
        [ -c /dev/tty ] || die "No terminal available for the interactive wizard (/dev/tty is not accessible). Re-run from a terminal, or pass every value as flags (see --help) or LMP_* environment variables."
    fi
    step "Setup wizard - admin account, domain, database"
    info "The admin email and password are for the first admin login."
    while :; do
        if [ -z "$ADMIN_EMAIL" ]; then ask ADMIN_EMAIL "Admin email" ""; fi
        if valid_email "$ADMIN_EMAIL"; then break; fi
        warn "'$ADMIN_EMAIL' does not look like an email address."
        ADMIN_EMAIL=""
    done
    if [ -z "$ADMIN_PASSWORD" ]; then
        ask_secret_twice ADMIN_PASSWORD "Admin password (8-72 chars, input hidden)"
    fi
    if [ "${#ADMIN_PASSWORD}" -lt 8 ]; then
        die "Admin password must be at least 8 characters."
    fi
    if [ "$(printf '%s' "$ADMIN_PASSWORD" | wc -c)" -gt 72 ]; then
        die "Admin password must be at most 72 bytes (the backend rejects longer ones)."
    fi
    if [ -z "$DOMAIN" ]; then
        ask DOMAIN "Domain to serve the app on, e.g. app.example.com (empty = use the server IP)" ""
    fi
    if [ -n "$DOMAIN" ] && ! valid_hostname "$DOMAIN"; then
        die "'$DOMAIN' is not a valid hostname (no scheme, no trailing slash, letters/digits/dots/hyphens only)."
    fi
    if [ -z "$DB_PASSWORD" ]; then
        while :; do
            local_pw_choice=""
            ask_yes_no local_pw_choice "Generate a random MySQL password for the app user '$DB_USER'?" "yes"
            if [ "$local_pw_choice" = "yes" ]; then
                DB_PASSWORD="$(mysql_password)" || die "Could not generate a MySQL password."
                info "A random MySQL password was generated (it is stored in backend/.env; it is NOT printed here)."
                break
            else
                printf 'MySQL password for %s (input hidden): ' "$DB_USER" > "$TTY_IN"
                IFS= read -rs DB_PASSWORD < "$TTY_IN" || true
                printf '\n' > "$TTY_IN"
                [ -n "$DB_PASSWORD" ] || die "MySQL password cannot be empty."
                if mysql_password_ok "$DB_PASSWORD"; then break; fi
                warn "That password does not satisfy MySQL's password policy (at least 8 characters, with an upper-case letter, a lower-case letter, a digit and a special character). Choose 'generate', or type a stronger one."
                DB_PASSWORD=""
            fi
        done
    fi
else
    info "Repair mode: admin account, domain and database credentials are kept from the existing install."
fi

# A database password from the environment (LMP_DB_PASSWORD) skips the wizard,
# so check it here too: a weak one fails Step 6 with MySQL ERROR 1819.
if [ "$DRY_RUN" != "1" ] && [ "$REPAIR" -eq 0 ] && ! mysql_password_ok "$DB_PASSWORD"; then
    die "The MySQL password does not satisfy MySQL's password policy (at least 8 characters, with an upper-case letter, a lower-case letter, a digit and a special character). Re-run and choose 'generate', or set a stronger LMP_DB_PASSWORD."
fi

# Derived values (same in dry-run and real runs).
if [ -n "$DOMAIN" ]; then
    SITE_HOST="$DOMAIN"
    SITE_URL="https://$DOMAIN"
    CORS_ORIGINS="https://$DOMAIN"
elif [ "$REPAIR" -eq 1 ] && [ -f "$INSTALL_DIR/backend/.env" ]; then
    # Repair: keep the site URL the existing install was built with.
    SITE_HOST="$(grep '^CORS_ORIGINS=' "$INSTALL_DIR/backend/.env" 2>/dev/null | cut -d= -f2- | cut -d, -f1 | sed 's|https\?://||')"
    SITE_URL="https://$SITE_HOST"
    CORS_ORIGINS="https://$SITE_HOST"
else
    # No domain: serve on the server's public IP with a Let's Encrypt
    # certificate for <ip>.sslip.io (Let's Encrypt does not issue
    # certificates for bare IP addresses; sslip.io names resolve to the IP).
    if [ "$DRY_RUN" = "1" ] && [ -z "$SERVER_IP" ]; then
        SERVER_IP="203.0.113.10"
        info "Dry-run: using placeholder server IP 203.0.113.10 (TEST-NET-3, not real)."
    fi
    if [ -z "$SERVER_IP" ]; then
        SERVER_IP="$(curl -4 -fsS --max-time 10 https://ifconfig.me 2>/dev/null || true)"
    fi
    if [ -n "$SERVER_IP" ] && ! valid_ipv4 "$SERVER_IP"; then
        if printf '%s' "$SERVER_IP" | grep -q ':'; then
            die "The server IP '$SERVER_IP' looks like IPv6. sslip.io works with IPv4 only - give a domain instead."
        fi
        die "Could not detect a valid public IPv4 address (got '$SERVER_IP'). Give a domain with --domain=, or set SERVER_IP."
    fi
    if [ -z "$SERVER_IP" ]; then
        ask SERVER_IP "Server public IPv4 address (no domain given; used for the sslip.io certificate)" ""
        valid_ipv4 "$SERVER_IP" || die "'$SERVER_IP' is not a valid IPv4 address."
    fi
    SSLIP_HOST="$(printf '%s' "$SERVER_IP" | tr '.' '-')".sslip.io
    SITE_HOST="$SSLIP_HOST"
    SITE_URL="https://$SSLIP_HOST"
    CORS_ORIGINS="https://$SSLIP_HOST,http://$SERVER_IP"
    info "No domain given: the site will be https://$SSLIP_HOST (Let's Encrypt, 90 days, auto-renewed by certbot)."
fi
API_URL="$SITE_URL/api"
if [ "$NO_SSL" = "1" ]; then
    USE_HTTPS="no"
    SITE_URL="${SITE_URL/https:/http:}"
    API_URL="${API_URL/https:/http:}"
fi

# ---------------------------------------------------------------------------
# Step 1 - system packages, Python, Node.js, MySQL 9, Nginx, Certbot
# ---------------------------------------------------------------------------
step "Step 1/10 - System packages, Python, Node.js, MySQL 9, Nginx, Certbot"

# Pick Python 3.11+ (prefer 3.12, then 3.11); installs the interpreter and
# the venv package when the OS provides one. On Ubuntu older than 24.04
# neither is in the default repos, so the deadsnakes PPA is used instead
# (same approach as the old root install.sh).
pick_python() {
    for b in python3.12 python3.11; do
        if command -v "$b" >/dev/null 2>&1; then PYTHON_BIN="$b"; return 0; fi
    done
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install a Python 3.11+ interpreter + venv package (python3.12 preferred, python3.11 fallback; deadsnakes PPA on Ubuntu < 24.04)."
        PYTHON_BIN="python3.12"
        return 0
    fi
    if [ "$OS_FAMILY" = "debian" ]; then
    # Servers with IPv6 disabled otherwise stall on AAAA records.
    if [ "$DRY_RUN" != "1" ] && [ -d /etc/apt/apt.conf.d ]; then
        printf 'Acquire::ForceIPv4 "true";\n' > /etc/apt/apt.conf.d/99lmp-force-ipv4 || true
    fi
        if apt-get install -y python3.12 python3.12-venv 2>/dev/null || apt-get install -y python3.11 python3.11-venv 2>/dev/null; then
            :
        elif [ "$OS_ID" = "ubuntu" ]; then
            info "No Python 3.11+ in the default repos; adding the deadsnakes PPA."
            apt-get install -y software-properties-common || die "Step 1 failed: could not install software-properties-common (needed for the deadsnakes PPA)."
            add-apt-repository -y ppa:deadsnakes/ppa || die "Step 1 failed: could not add the deadsnakes PPA."
            apt-get update || die "Step 1 failed: 'apt-get update' after adding the PPA did not succeed."
            apt-get install -y python3.11 python3.11-venv || die "Step 1 failed: could not install Python 3.11 from the deadsnakes PPA."
        else
            die "Step 1 failed: no Python 3.11+ available on $OS_ID $OS_VERSION."
        fi
    else
        if ! dnf install -y python3.12 python3.12-venv 2>/dev/null; then
            dnf install -y python3.11 python3.11-venv || die "Step 1 failed: could not install Python 3.11+ (tried python3.12 and python3.11)."
        fi
    fi
    for b in python3.12 python3.11; do
        if command -v "$b" >/dev/null 2>&1; then PYTHON_BIN="$b"; return 0; fi
    done
    die "Step 1 failed: Python 3.11+ is still not available after install."
}

if [ "$OS_FAMILY" = "debian" ]; then
    # A partially unreachable repo (e.g. NodeSource) must not kill a repair
    # when every package is already installed; installs below die clearly
    # if something is genuinely missing and cannot be fetched.
    run apt-get update || warn "'apt-get update' had failures (unreachable repo?); continuing with existing indexes."
    run apt-get install -y ca-certificates curl git gnupg lsb-release openssl sudo \
        || die "Step 1 failed: could not install base packages."
    pick_python
    # Node.js 24 LTS via NodeSource.
    if [ "$(node --version 2>/dev/null | sed 's/^v//; s/\..*//')" -ge 24 ] 2>/dev/null; then
        info "Node.js $(node --version) already installed; skipping NodeSource."
    elif [ "$DRY_RUN" = "1" ]; then
        info "Would run: curl -fsSL https://deb.nodesource.com/setup_24.x | bash -"
        info "Would run: apt-get install -y nodejs"
    else
        curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
            || die "Step 1 failed: NodeSource setup_24.x did not succeed."
        apt-get install -y nodejs || die "Step 1 failed: 'apt-get install nodejs' did not succeed."
    fi
    [ "$(node --version 2>/dev/null | sed 's/^v//; s/\..*//')" -ge 24 ] 2>/dev/null \
        || [ "$DRY_RUN" = "1" ] \
        || die "Step 1 failed: node is still older than 24 after install (got $(node --version 2>/dev/null || echo none))."
    # Fingerprinting (2026-12-13): libnginx-mod-http-headers-more-filter
    # provides more_clear_headers, which removes nginx's own `Server`
    # header entirely. Stock nginx cannot do that: `server_tokens off`
    # only reduces the header to a bare `Server: nginx`, and `add_header`
    # cannot override the built-in Server header. Hard requirement on
    # Debian/Ubuntu, like nginx itself — the Step 8 vhost uses it.
    run apt-get install -y nginx libnginx-mod-http-headers-more-filter certbot python3-certbot-nginx ufw \
        || die "Step 1 failed: could not install nginx/certbot."
    # MySQL 9.7 LTS from the official Oracle APT repo.
    if command -v mysqld >/dev/null 2>&1; then
        info "MySQL server already installed; skipping Oracle APT repo setup."
        systemctl enable --now mysql || warn "Could not start the mysql service via systemctl."
    elif [ "$DRY_RUN" = "1" ]; then
        info "Would install MySQL 9.7 LTS (Oracle APT repo mysql-apt-config, server mysql-9.7-lts) and enable the mysql service."
    else
        MYSQL_APT_DEB="$(mktemp --suffix=.deb)"
        curl -fsSL -o "$MYSQL_APT_DEB" "${MYSQL_APT_CONFIG_URL:-https://dev.mysql.com/get/mysql-apt-config_0.8.40-1_all.deb}" \
            || { rm -f "$MYSQL_APT_DEB"; die "Step 1 failed: could not download the MySQL APT config package."; }
        printf 'mysql-apt-config mysql-apt-config/select-server select mysql-9.7-lts\n' | debconf-set-selections
        DEBIAN_FRONTEND=noninteractive dpkg -i "$MYSQL_APT_DEB" \
            || { rm -f "$MYSQL_APT_DEB"; die "Step 1 failed: could not install the MySQL APT config package."; }
        rm -f "$MYSQL_APT_DEB"
        apt-get update || warn "'apt-get update' after adding the MySQL repo had failures; continuing."
        DEBIAN_FRONTEND=noninteractive apt-get install -y mysql-server \
            || die "Step 1 failed: could not install mysql-server (MySQL 9.7 LTS)."
        systemctl enable --now mysql || die "Step 1 failed: could not start the mysql service."
    fi
else
    run dnf install -y ca-certificates curl git gnupg openssl sudo \
        || die "Step 1 failed: could not install base packages."
    pick_python
    # Node.js 24 LTS via NodeSource.
    if [ "$(node --version 2>/dev/null | sed 's/^v//; s/\..*//')" -ge 24 ] 2>/dev/null; then
        info "Node.js $(node --version) already installed; skipping NodeSource."
    elif [ "$DRY_RUN" = "1" ]; then
        info "Would run: curl -fsSL https://rpm.nodesource.com/setup_24.x | bash -"
        info "Would run: dnf install -y nodejs"
    else
        curl -fsSL https://rpm.nodesource.com/setup_24.x | bash - \
            || die "Step 1 failed: NodeSource setup_24.x did not succeed."
        dnf install -y nodejs || die "Step 1 failed: 'dnf install nodejs' did not succeed."
    fi
    [ "$(node --version 2>/dev/null | sed 's/^v//; s/\..*//')" -ge 24 ] 2>/dev/null \
        || [ "$DRY_RUN" = "1" ] \
        || die "Step 1 failed: node is still older than 24 after install (got $(node --version 2>/dev/null || echo none))."
    run dnf install -y epel-release || true
    run dnf install -y nginx certbot python3-certbot-nginx firewalld policycoreutils-python-utils \
        || die "Step 1 failed: could not install nginx/certbot."
    # Fingerprinting (2026-12-13): the headers-more module has NO
    # distro/EPEL package on RHEL (only third-party repos such as
    # GetPageSpeed extras: nginx-module-headers-more, or a COPR build).
    # This installer does NOT add a third-party repo by itself, so the
    # install below is best-effort only: it succeeds when the admin
    # already has a repo providing the module. Without the module the
    # Step 8 vhost falls back to `server_tokens off` (a bare `Server:
    # nginx`, no version/OS) and warns; re-run --repair after installing
    # the module by hand to get the header removed entirely.
    if [ "$DRY_RUN" = "1" ]; then
        info "Would try: dnf install -y nginx-module-headers-more (best effort; no distro/EPEL package on RHEL)"
    else
        dnf install -y nginx-module-headers-more 2>/dev/null \
            || info "headers-more module not available from the configured RHEL repos; the vhost falls back to server_tokens off (see the Step 8 warning)."
    fi
    # MySQL 9.7 LTS from the official Oracle YUM repo.
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install MySQL 9.7 LTS (Oracle YUM repo mysql97-community-release, server mysql-server) and enable the mysqld service."
    else
        EL_VER="$(printf '%s' "$OS_VERSION" | cut -d. -f1)"
        dnf install -y "${MYSQL_YUM_RELEASE_URL:-https://dev.mysql.com/get/mysql97-community-release-el${EL_VER}-1.noarch.rpm}" \
            || die "Step 1 failed: could not install the MySQL YUM repo package."
        dnf module disable mysql -y || true
        dnf install -y mysql-server --setopt=install_weak_deps=False \
            || die "Step 1 failed: could not install mysql-server (MySQL 9.7 LTS)."
        systemctl enable --now mysqld || die "Step 1 failed: could not start the mysqld service."
    fi
fi
info "Base packages installed (Python: $PYTHON_BIN, Node: $(node --version 2>/dev/null || echo 'dry-run'))."

# Firewall: open 80/443 (best effort - a locked-down firewall is the
# operator's choice, and the script must not fail for it).
if [ "$OS_FAMILY" = "debian" ]; then
    if command -v ufw >/dev/null 2>&1; then
        run ufw allow 80/tcp || true
        run ufw allow 443/tcp || true
    fi
else
    if command -v firewall-cmd >/dev/null 2>&1; then
        run systemctl enable --now firewalld || true
        run firewall-cmd --permanent --add-service=http || true
        run firewall-cmd --permanent --add-service=https || true
        run firewall-cmd --reload || true
    fi
    if command -v setsebool >/dev/null 2>&1; then
        run setsebool -P httpd_can_network_connect 1 || true
    fi
fi

# ---------------------------------------------------------------------------
# Step 2 - locate the code, or fetch it from GitHub
# ---------------------------------------------------------------------------
step "Step 2/10 - Getting the code into $INSTALL_DIR"

# has_project DIR - true when DIR holds the LicenseManagerPro project.
has_project() {
    [ -f "$1/backend/requirements.txt" ] && [ -f "$1/backend/main.py" ] && [ -f "$1/frontend/package.json" ]
}

PROJECT_DIR=""
if has_project "$INSTALL_DIR"; then
    PROJECT_DIR="$INSTALL_DIR"
    info "Project files found in the install directory ($INSTALL_DIR)."
elif has_project "$SCRIPT_DIR"; then
    PROJECT_DIR="$SCRIPT_DIR"
    info "Project files found next to the script ($SCRIPT_DIR)."
elif has_project "$PWD"; then
    PROJECT_DIR="$PWD"
    info "Project files found in the current directory ($PWD)."
elif has_project "$SCRIPT_DIR/../LicenseManagerPro"; then
    PROJECT_DIR="$(cd "$SCRIPT_DIR/../LicenseManagerPro" && pwd)"
    info "Project files found in $PROJECT_DIR."
else
    # Nothing on this machine: clone the repo (this is what makes the
    # one-liner work from any directory).
    PROJECT_DIR="$INSTALL_DIR"
    if [ "$DRY_RUN" = "1" ]; then
        info "Would fetch the project: git clone --depth 1 --branch $BRANCH $REPO_URL $PROJECT_DIR"
    else
        if [ -e "$PROJECT_DIR" ]; then
            die "Step 2 failed: $PROJECT_DIR exists but does not contain the LicenseManagerPro project. Remove it by hand or set LMP_INSTALL_DIR to another directory."
        fi
        run git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$PROJECT_DIR" \
            || die "Step 2 failed: 'git clone $REPO_URL' did not succeed. Check the URL and network access to github.com."
    fi
fi
INSTALL_DIR="$PROJECT_DIR"
[ "$DRY_RUN" = "1" ] || cd "$INSTALL_DIR" || die "Step 2 failed: could not enter $INSTALL_DIR."
has_project "$INSTALL_DIR" || [ "$DRY_RUN" = "1" ] \
    || die "Step 2 failed: $INSTALL_DIR does not contain backend/ and frontend/ after the code step."
# Refresh an existing checkout to the latest code on the branch, so a re-run
# picks up fixes pushed to GitHub (e.g. a corrected package-lock.json).
# A fresh clone is already up to date, so this is a no-op there. Untracked
# files (.env, node_modules, build) are left alone by design; only tracked
# files are reset to origin/$BRANCH.
if [ -d "$INSTALL_DIR/.git" ]; then
    if [ "$DRY_RUN" = "1" ]; then
        info "Would refresh the checkout: git -C $INSTALL_DIR fetch --depth 1 origin $BRANCH && git -C $INSTALL_DIR reset --hard origin/$BRANCH"
    else
        info "Refreshing the checkout to the latest $BRANCH from GitHub..."
        # The checkout is owned by the service user, but the installer
        # runs as root — git refuses such repos ("dubious ownership")
        # unless the directory is allow-listed first.
        git config --global --add safe.directory "$INSTALL_DIR" 2>/dev/null || true
        run git -C "$INSTALL_DIR" fetch --depth 1 origin "$BRANCH" \
            || die "Step 2 failed: could not fetch the latest code from GitHub."
        run git -C "$INSTALL_DIR" reset --hard "origin/$BRANCH" \
            || die "Step 2 failed: could not update the checkout to origin/$BRANCH."
        # reset --hard removes tracked files deleted upstream, but not
        # UNTRACKED leftovers an earlier overlay copy may have dropped
        # into code directories (2026-12-15: stale
        # frontend/src/app/(protected)/ beside the new /admin tree
        # broke the Next.js build). Clean untracked files from code
        # dirs only - runtime state (backend/uploads, waf/, backups/,
        # cron/, updates/, .env, venv, node_modules, out) is outside
        # these paths and untouched.
        run git -C "$INSTALL_DIR" clean -fdx -- frontend/src frontend/public \
            backend/routers backend/services backend/utils backend/assets \
            installation scripts modules docs \
            || die "Step 2 failed: could not remove stale untracked code files."
    fi
elif [ "$REPAIR" -eq 1 ]; then
    # No .git: an earlier install already pruned it (the deployed tree
    # must not contain it), or the tree came from a tarball. Refresh
    # from a fresh clone instead of silently skipping the code update.
    sync_runtime_from_clone
else
    info "Project directory is not a git checkout; leaving it as-is."
fi
# Production-tree prune: the deployed tree holds runtime files only.
# Runs here (right after the code lands) so tests/skills/AI traces never
# sit on the server during the build, and the final check at the end of
# the install verifies nothing reappeared.
if [ "$DRY_RUN" = "1" ]; then
    info "Would prune the production tree ($INSTALL_DIR): remove .git, backend/tests, test/skill/AI files and dev/CI configs (lists: PRODUCTION_PRUNE_* in install.sh). A final verification runs at the end of the install."
else
    prune_production_tree "$INSTALL_DIR"
fi
[ "$DRY_RUN" = "1" ] || remove_stale_frontend_routes "$INSTALL_DIR"
# If the running script differs from the freshly synced installer
# (e.g. a CDN-cached download), re-exec the new one once so repair
# logic is never stale. Guard env prevents loops.
if [ "$REPAIR" -eq 1 ] && [ "$DRY_RUN" != "1" ] && [ "${LMP_INSTALLER_REEXEC:-0}" != "1" ] \
   && [ -f "$0" ] && [ -f "$INSTALL_DIR/installation/install.sh" ] \
   && ! cmp -s "$0" "$INSTALL_DIR/installation/install.sh"; then
    info "Installer script updated during sync; re-running the new installer..."
    exec env LMP_INSTALLER_REEXEC=1 bash "$INSTALL_DIR/installation/install.sh" "$@"
fi
PROJECT_OWNER="$(stat -c %U "$INSTALL_DIR" 2>/dev/null || echo root)"
info "Project directory: $INSTALL_DIR"

# ---------------------------------------------------------------------------
# Sudoers drop-in for the panel service user (firewall / network pages
# + web terminal + WAF config apply + Cron page)
# ---------------------------------------------------------------------------
# The panel runs as $SERVICE_USER (not root), and the backend runs its
# firewall / `ip` commands through `sudo -n`. This drop-in grants that user
# passwordless sudo for ONLY those exact commands (plus `bash -l` for
# the web terminal's root shell, and `nginx -t` + `systemctl reload
# nginx` so a WAF config apply can validate and reload nginx): every
# entry pins the
# binary + fixed subcommand, and the trailing `*` covers only the
# user-supplied tail (port numbers, IPs, interface names) - values the
# backend validates server-side before argv is built. Never ALL, never a
# wildcard on the binary or subcommand, no password handling. The WAF
# entries need no wildcard at all: the arguments are exact ("-t",
# "reload nginx"), which also keeps them inside the sudo-rs grammar
# below. The Cron entries pin `crontab -u root|lmp -l|-` exactly (the
# backend syncs its marked block in both crontabs) and the runner
# line `<venv python> <install>/backend/cron_runner.py *` for Execute
# now on root tasks - the wildcard is the sole final argument (the
# task id, plus the fixed "manual" flag the backend appends).
# Grammar constraint (sudo-rs, Ubuntu 25.10+ default sudo): a wildcard is
# allowed ONLY as a standalone final argument - never attached to other
# characters ("--add-port=*" is rejected) and never followed by fixed
# arguments ("default * incoming" is rejected). Entries whose variable
# part sits in the middle are therefore enumerated exactly (ufw default
# policies, iptables -P chain/policy, firewalld set-target), and the
# backend passes firewall-cmd values as separate arguments
# ("--add-port 8080/tcp", accepted by firewall-cmd's argparse).
SUDOERS_FILE="/etc/sudoers.d/license-manager"
# Filled in by render_sudoers_dropin: binaries absent on this host (their
# entries are omitted, never faked).
SUDOERS_SKIPPED=""

render_sudoers_dropin() { # prints the drop-in content to stdout
    local ufw_bin="" firewall_cmd_bin="" nft_bin="" iptables_bin=""
    local systemctl_bin="" ip_bin="" nginx_bin="" crontab_bin="" args=""
    SUDOERS_SKIPPED=""
    # Binary paths are resolved at install time, not hard-coded: /usr/sbin
    # vs /sbin differs between distributions.
    ufw_bin="$(command -v ufw 2>/dev/null || true)"
    firewall_cmd_bin="$(command -v firewall-cmd 2>/dev/null || true)"
    nft_bin="$(command -v nft 2>/dev/null || true)"
    iptables_bin="$(command -v iptables 2>/dev/null || true)"
    systemctl_bin="$(command -v systemctl 2>/dev/null || true)"
    ip_bin="$(command -v ip 2>/dev/null || true)"
    nginx_bin="$(command -v nginx 2>/dev/null || true)"
    crontab_bin="$(command -v crontab 2>/dev/null || true)"
    [ -n "$ufw_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED ufw"
    [ -n "$firewall_cmd_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED firewall-cmd"
    [ -n "$nft_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED nft"
    [ -n "$iptables_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED iptables"
    [ -n "$systemctl_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED systemctl"
    [ -n "$ip_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED ip"
    [ -n "$nginx_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED nginx"
    [ -n "$crontab_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED crontab"

    printf '# LicenseManagerPro - generated by install.sh. Do not edit by hand;\n'
    printf '# re-run ./install.sh --repair to regenerate.\n'
    printf '# Grants the panel service user (%s) passwordless sudo ONLY for the\n' "$SERVICE_USER"
    printf '# exact firewall / network commands the backend runs (via sudo -n),\n'
    printf '# plus bash -l for the web terminal (root shell, permission-gated\n'
    printf '# in the panel: terminal:use + password/TOTP gate + audit log),\n'
    printf '# plus nginx -t and systemctl reload nginx for WAF config applies\n'
    printf '# (exact arguments, no wildcards), plus the pinned crontab\n'
    printf '# read/write entries and the cron_runner line for the Cron page,\n'
    printf '# plus the pinned ftp_helper.py / ssl_helper.py lines (FTP/SSL pages).\n'
    printf '# Each entry pins the binary + fixed subcommand; the trailing * covers\n'
    printf '# only validated trailing arguments (ports, IPs, interface names).\n'

    if [ -n "$ufw_bin" ]; then
        for args in "status" "status verbose" "status numbered" \
                    "allow *" "deny *" "reject *" \
                    "--force delete *" "--force enable" "--force disable" \
                    "default allow incoming" "default deny incoming" \
                    "default allow outgoing" "default deny outgoing"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$ufw_bin" "$args"
        done
    fi
    if [ -n "$firewall_cmd_bin" ]; then
        for args in "--state" "--list-ports" "--list-rich-rules" \
                    "--permanent --add-rich-rule *" "--permanent --remove-rich-rule *" \
                    "--permanent --add-port *" "--permanent --remove-port *" \
                    "--permanent --zone=public --set-target=DROP" \
                    "--permanent --zone=public --set-target=ACCEPT" \
                    "--permanent --zone=public --get-target" "--reload"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$firewall_cmd_bin" "$args"
        done
    fi
    if [ -n "$nft_bin" ]; then
        for args in "-j list ruleset" "add rule *" "delete rule *"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$nft_bin" "$args"
        done
    fi
    if [ -n "$iptables_bin" ]; then
        for args in "-S" "-S *" "-A *" "-D *" \
                    "-P INPUT ACCEPT" "-P INPUT DROP" \
                    "-P OUTPUT ACCEPT" "-P OUTPUT DROP"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$iptables_bin" "$args"
        done
    fi
    if [ -n "$systemctl_bin" ]; then
        # "reload nginx" is the WAF apply step (after nginx -t below);
        # exact arguments, no wildcard.
        for args in "start firewalld" "stop firewalld" "reload nginx"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$systemctl_bin" "$args"
        done
    fi
    if [ -n "$nginx_bin" ]; then
        # WAF config apply: the backend writes candidate waf-http.conf
        # / waf-server.conf, validates with exactly `sudo -n nginx -t`,
        # then reloads (systemctl entry above). The argument is pinned
        # to exactly "-t" - no other nginx invocation is granted (in
        # particular not `nginx -s reload` or a bare `nginx`, which
        # would start a second master). The backend resolves nginx via
        # PATH with a /usr/sbin/nginx fallback, and sudo
        # implementations differ on path canonicalization before
        # matching (see the bash entries below), so emit the
        # /usr/sbin/nginx spelling too when it exists and differs
        # from the resolved path.
        for args in "-t"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$nginx_bin" "$args"
            if [ "$nginx_bin" != "/usr/sbin/nginx" ] && [ -x /usr/sbin/nginx ]; then
                printf '%s ALL=(root) NOPASSWD: /usr/sbin/nginx %s\n' "$SERVICE_USER" "$args"
            fi
        done
    fi
    if [ -n "$ip_bin" ]; then
        for args in "-json address show" "-json route show *" "route show *" \
                    "-json route show" "route show" "address show" \
                    "addr add *" "addr del *" \
                    "link set dev *" \
                    "route add *" "route del *" "route replace *"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$ip_bin" "$args"
        done
    fi
    # Web terminal: the backend spawns exactly `sudo -n /bin/bash -l`.
    # On usrmerged systems (Ubuntu/Debian/RHEL) /bin is a symlink to
    # /usr/bin, and sudo implementations differ on whether the
    # invoked path is canonicalized before matching sudoers — so emit
    # an entry for BOTH spellings when both exist. The argument is
    # pinned to exactly "-l": no other bash invocation is granted.
    if [ -x /bin/bash ] || [ -x /usr/bin/bash ]; then
        for args in "-l"; do
            if [ -x /bin/bash ]; then
                printf '%s ALL=(root) NOPASSWD: /bin/bash %s\n' "$SERVICE_USER" "$args"
            fi
            if [ -x /usr/bin/bash ]; then
                printf '%s ALL=(root) NOPASSWD: /usr/bin/bash %s\n' "$SERVICE_USER" "$args"
            fi
        done
    else
        SUDOERS_SKIPPED="$SUDOERS_SKIPPED bash"
    fi
    # Cron page: the backend syncs a marked block in root's and the
    # service user's crontab (root tasks -> root, lmp tasks -> lmp),
    # reading with `crontab -u <user> -l` and writing the merged
    # result to `crontab -u <user> -` on stdin. All four argument
    # lists are pinned exactly - no other crontab invocation (in
    # particular not `crontab -r` or another user's crontab) is
    # granted.
    if [ -n "$crontab_bin" ]; then
        for args in "-u root -l" "-u root -" \
                    "-u $SERVICE_USER -l" "-u $SERVICE_USER -"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$crontab_bin" "$args"
        done
    fi
    # Cron Execute now for root tasks: the backend spawns exactly
    # `sudo -n <venv python> <install>/backend/cron_runner.py <id>
    # manual`. The interpreter + runner path are pinned; the sole
    # final wildcard covers the task id (and the fixed manual flag)
    # - inside the sudo-rs grammar (standalone final argument). The
    # runner only executes tasks the main admin defined in the panel.
    for args in "*"; do
        printf '%s ALL=(root) NOPASSWD: %s/backend/venv/bin/python %s/backend/cron_runner.py %s\n' "$SERVICE_USER" "$INSTALL_DIR" "$INSTALL_DIR" "$args"
    done
    # FTP page: the backend spawns exactly
    # `sudo -n <venv python> <install>/backend/ftp_helper.py` and
    # passes one JSON request on stdin (passwords/keys never in argv).
    # The helper re-validates everything and runs only exact pure-pw /
    # systemctl pure-ftpd / config-write operations — granting
    # `pure-pw *` directly would be root-equivalent (any uid/home),
    # so the pinned helper is the least-privilege grant, exactly like
    # cron_runner above. Sole final wildcard: sudo-rs compliant.
    for args in "*"; do
        printf '%s ALL=(root) NOPASSWD: %s/backend/venv/bin/python %s/backend/ftp_helper.py %s\n' "$SERVICE_USER" "$INSTALL_DIR" "$INSTALL_DIR" "$args"
    done
    # SSL page: same pinned-helper pattern for certbot runs,
    # certificate placement, nginx vhost patching and the auto-renew
    # timer/cron toggle (backend/ssl_helper.py, JSON on stdin).
    for args in "*"; do
        printf '%s ALL=(root) NOPASSWD: %s/backend/venv/bin/python %s/backend/ssl_helper.py %s\n' "$SERVICE_USER" "$INSTALL_DIR" "$INSTALL_DIR" "$args"
    done
}

install_sudoers_dropin() { # install/refresh $SUDOERS_FILE (root:root, 0440)
    local tmp_file=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install sudoers drop-in $SUDOERS_FILE (root:root, mode 0440) granting $SERVICE_USER NOPASSWD for only the firewall/ip commands the backend runs, plus bash -l for the web terminal, nginx -t / systemctl reload nginx for WAF config applies, the pinned crontab + cron_runner entries for the Cron page, and the pinned ftp_helper.py / ssl_helper.py lines for the FTP/SSL pages:"
        render_sudoers_dropin
        if [ -n "$SUDOERS_SKIPPED" ]; then
            info "Skipped (binary absent on this host, entries omitted):${SUDOERS_SKIPPED}"
        fi
        info "Would validate it first with: visudo -cf <temp file> (abort if invalid; nothing unvalidated is ever installed)"
        return 0
    fi
    # Step 1 installs sudo, but a repair run on a system where sudo was
    # removed since must not silently skip the drop-in.
    if ! command -v sudo >/dev/null 2>&1; then
        info "sudo is not installed; installing it (the drop-in needs it)."
        if [ "$OS_FAMILY" = "debian" ]; then
            apt-get install -y sudo || die "Step 3 failed: could not install sudo (needed for the sudoers drop-in)."
        else
            dnf install -y sudo || die "Step 3 failed: could not install sudo (needed for the sudoers drop-in)."
        fi
    fi
    command -v visudo >/dev/null 2>&1 \
        || die "Step 3 failed: 'visudo' was not found (it ships with the sudo package). The drop-in cannot be validated, so nothing was installed in /etc/sudoers.d."
    [ -d /etc/sudoers.d ] \
        || die "Step 3 failed: /etc/sudoers.d does not exist even though sudo is installed. Cannot install the sudoers drop-in."
    tmp_file="$(mktemp /etc/sudoers.d/license-manager-tmp-XXXXXX)" \
        || die "Step 3 failed: could not create a temp file in /etc/sudoers.d."
    # Atomic install: write + validate the temp file, then rename it into
    # place - a failed run never leaves a half-written file behind.
    render_sudoers_dropin > "$tmp_file" \
        || { rm -f "$tmp_file"; die "Step 3 failed: could not generate the sudoers drop-in content."; }
    chmod 0440 "$tmp_file"
    chown root:root "$tmp_file"
    if ! visudo_out="$(visudo -cf "$tmp_file" 2>&1)"; then
        rm -f "$tmp_file"
        die "Step 3 failed: the generated sudoers drop-in did NOT pass 'visudo -cf': $visudo_out Nothing was installed in /etc/sudoers.d - fix the generator in install.sh and re-run."
    fi
    if [ -f "$SUDOERS_FILE" ] && cmp -s "$tmp_file" "$SUDOERS_FILE"; then
        rm -f "$tmp_file"
        info "Sudoers drop-in $SUDOERS_FILE is already up to date."
        return 0
    fi
    mv "$tmp_file" "$SUDOERS_FILE" \
        || { rm -f "$tmp_file"; die "Step 3 failed: could not move the validated drop-in into $SUDOERS_FILE."; }
    info "Installed sudoers drop-in $SUDOERS_FILE (root:root, mode 0440)."
    if [ -n "$SUDOERS_SKIPPED" ]; then
        info "Skipped (binary absent on this host, entries omitted):${SUDOERS_SKIPPED}"
    fi
}

# ---------------------------------------------------------------------------
# Cron page runtime (best effort, warn-only): the system cron service
# plus the per-task log directory. The panel syncs real crontab
# entries, so cron must be present and running for tasks to fire;
# a failure here warns but never fails the install/repair (the panel
# reports crontab_synced=false until it is fixed). Idempotent.
# ---------------------------------------------------------------------------
ensure_cron_runtime() {
    local cron_pkg="" cron_service=""
    if [ "$OS_FAMILY" = "debian" ]; then
        cron_pkg="cron"; cron_service="cron"
    else
        cron_pkg="cronie"; cron_service="crond"
    fi
    if [ "$DRY_RUN" = "1" ]; then
        info "Would ensure the cron service is present and enabled (best effort, warn-only): install $cron_pkg if crontab is missing, then systemctl enable --now $cron_service."
        info "Would create $INSTALL_DIR/cron/logs (owner $SERVICE_USER, mode 2775) and $INSTALL_DIR/backups/cron (owner $SERVICE_USER)."
        return 0
    fi
    if ! command -v crontab >/dev/null 2>&1; then
        info "crontab is not installed; installing $cron_pkg (Cron page)."
        if [ "$OS_FAMILY" = "debian" ]; then
            apt-get install -y "$cron_pkg" \
                || warn "Could not install $cron_pkg; Cron page tasks will not run until cron is installed."
        else
            dnf install -y "$cron_pkg" \
                || warn "Could not install $cron_pkg; Cron page tasks will not run until cron is installed."
        fi
    fi
    if command -v systemctl >/dev/null 2>&1; then
        systemctl enable --now "$cron_service" >/dev/null 2>&1 \
            || warn "Could not enable/start the $cron_service service; Cron page tasks will not fire until it runs."
    fi
    # Per-task runner logs + the default backup directory. The log
    # dir is setgid $SERVICE_USER (2775) so root-run and lmp-run
    # tasks share task-<id>.log files the panel user can append to.
    mkdir -p "$INSTALL_DIR/cron/logs" "$INSTALL_DIR/backups/cron" \
        || warn "Could not create $INSTALL_DIR/cron/logs and $INSTALL_DIR/backups/cron."
    chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/cron" 2>/dev/null \
        || warn "Could not chown $INSTALL_DIR/cron to $SERVICE_USER."
    # Not recursive: backups can be large; only the directories
    # themselves need the service user's ownership.
    chown "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/backups" "$INSTALL_DIR/backups/cron" 2>/dev/null \
        || warn "Could not chown $INSTALL_DIR/backups/cron to $SERVICE_USER."
    chmod 2775 "$INSTALL_DIR/cron/logs" 2>/dev/null || true
}

# ---------------------------------------------------------------------------
# FTP page runtime (best effort, warn-only): Pure-FTPd + the lmpftp
# system user virtual FTP accounts map to. A failure here warns but
# never fails the install/repair (the FTP page reports installed=false
# until it is fixed; re-run --repair to retry) — the GeoIP warn-only
# pattern. Idempotent: package install is skipped when pure-pw is
# already present. The service is enabled but only STARTED on first
# setup (no /etc/pure-ftpd/.lmp-managed marker yet), through the
# backend helper so it comes up with the hardened panel config
# (anonymous off, chroot on, PureDB-only auth), never distro defaults;
# on repair the admin's chosen running/stopped state and settings are
# left exactly as they are.
# ---------------------------------------------------------------------------
ensure_ftp_runtime() {
    if [ "$DRY_RUN" = "1" ]; then
        info "Would ensure Pure-FTPd is present (best effort, warn-only): install pure-ftpd if pure-pw is missing, create the lmpftp system user, systemctl enable pure-ftpd, and on first setup apply the hardened default config + start it via backend/ftp_helper.py."
        return 0
    fi
    if ! command -v pure-pw >/dev/null 2>&1; then
        info "Pure-FTPd is not installed; installing pure-ftpd (FTP page)."
        if [ "$OS_FAMILY" = "debian" ]; then
            DEBIAN_FRONTEND=noninteractive apt-get install -y pure-ftpd \
                || warn "Could not install pure-ftpd; the FTP page will report it missing until it is installed (re-run --repair to retry)."
        else
            dnf install -y pure-ftpd \
                || warn "Could not install pure-ftpd (RHEL family: it ships in EPEL); the FTP page will report it missing until it is installed (re-run --repair to retry)."
        fi
    fi
    if ! id -u lmpftp >/dev/null 2>&1; then
        useradd --system --home-dir /home/ftp --shell /usr/sbin/nologin lmpftp 2>/dev/null \
            || useradd --system --home-dir /home/ftp --shell /sbin/nologin lmpftp 2>/dev/null \
            || warn "Could not create the lmpftp system user; FTP account creation will fail until it exists."
    fi
    mkdir -p /etc/pure-ftpd /home/ftp 2>/dev/null \
        || warn "Could not create /etc/pure-ftpd and /home/ftp."
    if command -v systemctl >/dev/null 2>&1; then
        systemctl enable pure-ftpd >/dev/null 2>&1 \
            || warn "Could not enable the pure-ftpd service."
    fi
    if command -v pure-pw >/dev/null 2>&1 \
            && [ ! -f /etc/pure-ftpd/.lmp-managed ] \
            && [ -f "$INSTALL_DIR/backend/ftp_helper.py" ]; then
        # First setup: hardened defaults (port 21, passive
        # 39000-40000, FTPS off until the admin enables it) + start.
        if printf '{"command":"service","action":"start","settings":{"port":21,"passive_min":39000,"passive_max":40000,"max_clients":50,"ftps_enabled":false,"force_tls":false},"domain_hint":"%s"}' "${SITE_HOST:-}" \
                | python3 "$INSTALL_DIR/backend/ftp_helper.py" >/dev/null 2>&1; then
            info "Pure-FTPd configured (anonymous off, chroot on, PureDB auth) and started."
        else
            warn "Pure-FTPd is installed but the first hardened-config start did not succeed; start it from the panel FTP page (it applies the config first)."
        fi
    fi
    # FTPS combined-PEM refresh on certbot renewal: when FTPS uses the
    # panel's Let's Encrypt cert, a renewal must rebuild
    # /etc/pure-ftpd/pure-ftpd.pem or FTPS keeps serving the old cert.
    if [ -d /etc/letsencrypt/renewal-hooks/deploy ]; then
        cat > /etc/letsencrypt/renewal-hooks/deploy/license-manager-ftp.sh <<'HOOK' 2>/dev/null || warn "Could not write the certbot deploy hook for the FTPS certificate refresh."
#!/bin/sh
# LicenseManagerPro: refresh Pure-FTPd's combined PEM after a
# Let's Encrypt renewal (only when FTPS uses the LE certificate).
[ "$(cat /etc/pure-ftpd/.lmp-ssl-source 2>/dev/null)" = "letsencrypt" ] || exit 0
for d in /etc/letsencrypt/live/*/; do
    if [ -f "$d/fullchain.pem" ] && [ -f "$d/privkey.pem" ]; then
        umask 077
        cat "$d/fullchain.pem" "$d/privkey.pem" > /etc/pure-ftpd/pure-ftpd.pem.tmp \
            && mv /etc/pure-ftpd/pure-ftpd.pem.tmp /etc/pure-ftpd/pure-ftpd.pem
        # Debian's wrapper reads the compiled-in default path only.
        mkdir -p /etc/ssl/private
        cat "$d/fullchain.pem" "$d/privkey.pem" > /etc/ssl/private/pure-ftpd.pem.tmp \
            && mv /etc/ssl/private/pure-ftpd.pem.tmp /etc/ssl/private/pure-ftpd.pem
        break
    fi
done
systemctl is-active --quiet pure-ftpd && systemctl restart pure-ftpd
exit 0
HOOK
        chmod 755 /etc/letsencrypt/renewal-hooks/deploy/license-manager-ftp.sh 2>/dev/null || true
    fi
}

# ---------------------------------------------------------------------------
# SSL page runtime (best effort, warn-only): certbot (Step 1 installs
# it as a hard requirement; this heals a repair host where it was
# removed), the custom-certificate directory, and the auto-renew
# timer. Never fails the install/repair.
# ---------------------------------------------------------------------------
ensure_ssl_runtime() {
    if [ "$DRY_RUN" = "1" ]; then
        info "Would ensure certbot is present (best effort, warn-only), create /etc/license-manager/ssl, and enable certbot.timer when the unit exists."
        return 0
    fi
    if ! command -v certbot >/dev/null 2>&1; then
        info "certbot is not installed; installing it (SSL page)."
        if [ "$OS_FAMILY" = "debian" ]; then
            apt-get install -y certbot python3-certbot-nginx \
                || warn "Could not install certbot; Let's Encrypt apply/renew from the SSL page will fail until it is installed."
        else
            dnf install -y certbot python3-certbot-nginx \
                || warn "Could not install certbot; Let's Encrypt apply/renew from the SSL page will fail until it is installed."
        fi
    fi
    mkdir -p /etc/license-manager/ssl 2>/dev/null \
        || warn "Could not create /etc/license-manager/ssl (custom certificate storage)."
    chmod 755 /etc/license-manager /etc/license-manager/ssl 2>/dev/null || true
    if command -v systemctl >/dev/null 2>&1 \
            && systemctl cat certbot.timer >/dev/null 2>&1; then
        systemctl enable --now certbot.timer >/dev/null 2>&1 \
            || warn "Could not enable certbot.timer; certificate auto-renew may be off (toggle it on the SSL page)."
    fi
}

# ---------------------------------------------------------------------------
# Daily WAF database update (2026-12-15, Reza: "every day at 8 in the
# morning check and update them"): systemd timer + oneshot service
# refreshing ALL threat feeds (FireHOL, Spamhaus DROP v4+v6, Tor,
# IPsum) and the GeoIP country database at 08:00 server local time.
# The service runs backend/feed_updater.py as the panel user (the
# files live in $INSTALL_DIR/waf, owned by $SERVICE_USER; no root or
# sudo needed). Idempotent on repair (units rewritten only when
# changed), warn-only: a timer problem never breaks the install, the
# WAF worker's stale-feed safety net and the manual panel update
# still cover refreshes.
# ---------------------------------------------------------------------------
render_feed_update_service() {
    cat <<EOF
[Unit]
Description=LicenseManagerPro WAF threat-feed + GeoIP database update
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$SERVICE_USER
WorkingDirectory=$INSTALL_DIR/backend
ExecStart=$INSTALL_DIR/backend/venv/bin/python $INSTALL_DIR/backend/feed_updater.py

[Install]
WantedBy=multi-user.target
EOF
}

render_feed_update_timer() {
    cat <<EOF
[Unit]
Description=Daily 08:00 LicenseManagerPro WAF database update

[Timer]
OnCalendar=*-*-* 08:00:00
Persistent=true
Unit=license-manager-feed-update.service

[Install]
WantedBy=timers.target
EOF
}

ensure_feed_update_timer() {
    local service_file="/etc/systemd/system/license-manager-feed-update.service"
    local timer_file="/etc/systemd/system/license-manager-feed-update.timer"
    local tmp_file=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install the daily 08:00 WAF database update timer (best effort, warn-only): $service_file + $timer_file (OnCalendar=*-*-* 08:00:00, Persistent=true), then systemctl daemon-reload && systemctl enable --now license-manager-feed-update.timer:"
        render_feed_update_service
        render_feed_update_timer
        return 0
    fi
    if ! command -v systemctl >/dev/null 2>&1; then
        warn "systemctl not found; the daily 08:00 WAF database update timer was not installed (the WAF worker safety net still refreshes stale feeds)."
        return 0
    fi
    for pair in "service:$service_file" "timer:$timer_file"; do
        tmp_file="$(mktemp 2>/dev/null)" || tmp_file=""
        if [ -z "$tmp_file" ]; then
            warn "Could not create a temp file for the feed-update ${pair%%:*} unit; daily 08:00 update timer skipped."
            return 0
        fi
        if [ "${pair%%:*}" = "service" ]; then
            render_feed_update_service > "$tmp_file"
        else
            render_feed_update_timer > "$tmp_file"
        fi
        if [ -f "${pair#*:}" ] && cmp -s "$tmp_file" "${pair#*:}"; then
            rm -f "$tmp_file"
            continue
        fi
        chmod 644 "$tmp_file" || true
        if ! mv "$tmp_file" "${pair#*:}"; then
            rm -f "$tmp_file"
            warn "Could not install ${pair#*:}; daily 08:00 WAF database update timer skipped (re-run --repair to retry)."
            return 0
        fi
    done
    systemctl daemon-reload >/dev/null 2>&1 \
        || warn "systemctl daemon-reload failed after installing the feed-update units."
    if systemctl enable --now license-manager-feed-update.timer >/dev/null 2>&1; then
        info "Daily WAF database update timer enabled (08:00 server local time)."
    else
        warn "Could not enable license-manager-feed-update.timer; WAF databases will not auto-update at 08:00 until it is enabled."
    fi
    return 0
}

# ---------------------------------------------------------------------------
# Step 3 - service user + ownership
# ---------------------------------------------------------------------------
step "Step 3/10 - Creating the service user '$SERVICE_USER' + sudoers drop-in"

if [ "$DRY_RUN" = "1" ]; then
    info "Would run: id -u $SERVICE_USER || useradd --system --home-dir $INSTALL_DIR --shell /usr/sbin/nologin $SERVICE_USER"
    info "Would run: chown -R $SERVICE_USER:$SERVICE_USER $INSTALL_DIR (frontend/out left world-readable for nginx)"
else
    if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
        run useradd --system --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin "$SERVICE_USER" \
            || die "Step 3 failed: could not create user '$SERVICE_USER'."
    fi
    run chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR" \
        || die "Step 3 failed: could not chown $INSTALL_DIR to $SERVICE_USER."
    # nginx (www-data) must be able to traverse into frontend/out.
    # Heal a tree whose top directory mode was stamped 700 by an
    # earlier sync_runtime_from_clone (see Step 2).
    run chmod 755 "$INSTALL_DIR" \
        || die "Step 3 failed: could not chmod $INSTALL_DIR for nginx traversal."
fi

# Cron runtime first (installs the cron package when missing), so
# the sudoers render below can resolve the crontab binary path.
ensure_cron_runtime

# FTP + SSL page runtimes (warn-only, see the function comments).
ensure_ftp_runtime
ensure_ssl_runtime
ensure_feed_update_timer

# Sudoers drop-in (firewall / network / web terminal / WAF apply /
# Cron page): fresh installs AND on --repair, so a repaired panel
# always has the current drop-in.
install_sudoers_dropin

# ---------------------------------------------------------------------------
# Step 4 - backend virtualenv + dependencies
# ---------------------------------------------------------------------------
step "Step 4/10 - Backend virtualenv + pip install"

if [ "$DRY_RUN" = "1" ]; then
    info "Would run: \$PYTHON_BIN -m venv $INSTALL_DIR/backend/venv (fresh install) or reuse it (repair)"
    info "Would run: $INSTALL_DIR/backend/venv/bin/pip install --upgrade pip"
    info "Would run: $INSTALL_DIR/backend/venv/bin/pip install -r $INSTALL_DIR/backend/requirements.txt"
else
    if [ ! -x "$INSTALL_DIR/backend/venv/bin/python" ]; then
        run "$PYTHON_BIN" -m venv "$INSTALL_DIR/backend/venv" \
            || die "Step 4 failed: 'python -m venv' did not succeed (is ${PYTHON_BIN}-venv installed?)."
    fi
    run "$INSTALL_DIR/backend/venv/bin/pip" install -q --upgrade pip \
        || die "Step 4 failed: 'pip install --upgrade pip' did not succeed."
    run "$INSTALL_DIR/backend/venv/bin/pip" install -q -r "$INSTALL_DIR/backend/requirements.txt" \
        || die "Step 4 failed: 'pip install -r backend/requirements.txt' did not succeed."
    run chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/backend/venv" \
        || die "Step 4 failed: could not chown the venv to $SERVICE_USER."
fi

# ---------------------------------------------------------------------------
# Step 5 - backend/.env (fresh install only; repair keeps existing secrets)
# ---------------------------------------------------------------------------
step "Step 5/10 - Backend configuration (backend/.env)"

ENV_FILE="$INSTALL_DIR/backend/.env"
if [ "$REPAIR" -eq 1 ] && [ -f "$ENV_FILE" ]; then
    if [ "$DRY_RUN" = "1" ]; then
        info "Would keep the existing backend/.env untouched (repair never regenerates secrets)."
    else
        info "Repair mode: keeping the existing backend/.env (secrets are never regenerated)."
        for pair in "APP_VERSION=$APP_VERSION" "CORS_ORIGINS=$CORS_ORIGINS"; do
            key="${pair%%=*}"
            if ! grep -q "^${key}=" "$ENV_FILE"; then
                printf '%s\n' "$pair" >> "$ENV_FILE"
                info "Added missing $key to backend/.env."
            fi
        done
        # Database-admin credentials: keep the existing ones; installs
        # from before the database page existed get fresh ones appended
        # here, and Step 6 (repair) creates the MySQL user to match.
        # || true: grep exits 1 when the key is absent (exactly the
        # pre-database-page installs this targets) and pipefail+set -e
        # would kill the repair silently right here (live 2026-12-14).
        DB_ADMIN_PASSWORD="$(grep '^DB_ADMIN_PASSWORD=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)"
        if [ -z "$DB_ADMIN_PASSWORD" ]; then
            DB_ADMIN_PASSWORD="$(mysql_password)" \
                || die "Step 5 failed: could not generate the database admin password."
            printf 'DB_ADMIN_USER=%s\n' "$DB_ADMIN_USER" >> "$ENV_FILE"
            printf 'DB_ADMIN_PASSWORD=%s\n' "$DB_ADMIN_PASSWORD" >> "$ENV_FILE"
            info "Added DB_ADMIN_USER/DB_ADMIN_PASSWORD to backend/.env (database-admin page)."
        fi
    fi
else
    if [ "$DRY_RUN" = "1" ]; then
        SECRET_KEY="dry-run-placeholder-not-a-real-secret"
        info "Would generate SECRET_KEY with: openssl rand -hex 32 (never printed)"
        info "Would write backend/.env (mode 600, owner $SERVICE_USER) with:"
        info "  DATABASE_URL=mysql+pymysql://$DB_USER:<hidden>@$DB_HOST:$DB_PORT/$DB_NAME"
        info "  SECRET_KEY=<random 64 hex chars, never shown>"
        info "  APP_VERSION=$APP_VERSION"
        info "  CORS_ORIGINS=$CORS_ORIGINS   (never '*')"
        info "  ACCESS_TOKEN_EXPIRE_MINUTES=60, DAILY_REQUEST_LIMIT=100"
        info "  RATE_LIMIT_AUTH_PER_MINUTE=10, RATE_LIMIT_VALIDATE_PER_MINUTE=60"
    else
        SECRET_KEY="$(openssl rand -hex 32)" \
            || die "Step 5 failed: 'openssl rand -hex 32' did not succeed."
        [ -n "$SECRET_KEY" ] || die "Step 5 failed: generated SECRET_KEY is empty."
        DB_ADMIN_PASSWORD="$(mysql_password)" \
            || die "Step 5 failed: could not generate the database admin password."
        DB_PASSWORD_ENCODED="$(url_encode "$DB_PASSWORD")" \
            || die "Step 5 failed: could not URL-encode the database password."
        DATABASE_URL_VALUE="mysql+pymysql://${DB_USER}:${DB_PASSWORD_ENCODED}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
        umask 077
        {
            printf '# LicenseManagerPro - generated by install.sh. Do not commit. Do not share.\n'
            printf 'DATABASE_URL=%s\n' "$DATABASE_URL_VALUE"
            printf 'SECRET_KEY=%s\n' "$SECRET_KEY"
            printf 'APP_VERSION=%s\n' "$APP_VERSION"
            printf 'CORS_ORIGINS=%s\n' "$CORS_ORIGINS"
            printf 'ACCESS_TOKEN_EXPIRE_MINUTES=60\n'
            printf 'DAILY_REQUEST_LIMIT=100\n'
            printf 'RATE_LIMIT_AUTH_PER_MINUTE=10\n'
            printf 'RATE_LIMIT_VALIDATE_PER_MINUTE=60\n'
            printf 'DB_ADMIN_USER=%s\n' "$DB_ADMIN_USER"
            printf 'DB_ADMIN_PASSWORD=%s\n' "$DB_ADMIN_PASSWORD"
        } > "$ENV_FILE" || die "Step 5 failed: could not write $ENV_FILE."
        chmod 600 "$ENV_FILE" || die "Step 5 failed: could not chmod 600 $ENV_FILE."
        chown "$SERVICE_USER":"$SERVICE_USER" "$ENV_FILE" \
            || die "Step 5 failed: could not chown $ENV_FILE to $SERVICE_USER."
        case "$DATABASE_URL_VALUE" in
            mysql+pymysql://*) ;;
            *) die "Step 5 failed: generated DATABASE_URL is not MySQL. Aborting." ;;
        esac
        info "Wrote $ENV_FILE (mode 600, owner $SERVICE_USER). The SECRET_KEY and passwords are not shown."
    fi
fi

# ---------------------------------------------------------------------------
# Step 6 - MySQL database + user
# ---------------------------------------------------------------------------
step "Step 6/10 - MySQL database and user"

# Root access to MySQL. Debian/Ubuntu: root connects via the unix socket
# (auth_socket), no password. RHEL: MySQL generates a temporary root
# password at first start; rotate it to a random one and save it in a
# root-only file for later use.
MYSQL_SERVICE="mysql"
[ "$OS_FAMILY" = "rhel" ] && MYSQL_SERVICE="mysqld"

setup_mysql_root() { # sets ROOT_CNF (temp defaults file, mode 600)
    ROOT_CNF="$(mktemp)"
    chmod 600 "$ROOT_CNF"
    if [ "$OS_FAMILY" = "debian" ]; then
        printf '[client]\nuser=root\n' > "$ROOT_CNF"
    else
        local temp_pw="" root_pw="" sql_tmp="" saved_pw=""
        # A previous run may already have rotated the root password (it saves
        # it in /root/.license-manager-pro-mysql-root). The temporary password
        # from the log is dead after a successful rotation, so reuse the saved
        # one when it still works instead of failing on the expired temp one.
        if [ -f /root/.license-manager-pro-mysql-root ]; then
            saved_pw="$(tail -n 1 /root/.license-manager-pro-mysql-root)"
            if [ -n "$saved_pw" ] && MYSQL_PWD="$saved_pw" mysql -u root -e "SELECT 1;" >/dev/null 2>&1; then
                info "Reusing the MySQL root password saved by an earlier run."
                {
                    printf '[client]\n'
                    printf 'user=root\n'
                    printf 'password="%s"\n' "$saved_pw"
                } > "$ROOT_CNF"
                return 0
            fi
            warn "The saved MySQL root password no longer works; falling back to the temporary password."
        fi
        for _ in $(seq 1 30); do
            temp_pw="$(grep 'temporary password' /var/log/mysqld.log 2>/dev/null | tail -1 | awk '{print $NF}')"
            [ -n "$temp_pw" ] && break
            sleep 2
        done
        [ -n "$temp_pw" ] || die "Step 6 failed: could not read the temporary MySQL root password from /var/log/mysqld.log."
        root_pw="$(mysql_password)" || die "Step 6 failed: could not generate a MySQL root password."
        sql_tmp="$(mktemp)"
        chmod 600 "$sql_tmp"
        printf "ALTER USER 'root'@'localhost' IDENTIFIED BY '%s';\n" "$root_pw" > "$sql_tmp"
        if ! MYSQL_PWD="$temp_pw" mysql -u root --connect-expired-password < "$sql_tmp" 2>/dev/null; then
            # Some servers run a stricter-than-MEDIUM policy (custom length or
            # dictionary rules). Lower it just for the retry, then continue.
            warn "MySQL rejected the new root password (password policy). Retrying with the policy temporarily lowered."
            MYSQL_PWD="$temp_pw" mysql -u root --connect-expired-password -e "SET GLOBAL validate_password.policy='LOW';" 2>/dev/null || true
            MYSQL_PWD="$temp_pw" mysql -u root --connect-expired-password < "$sql_tmp" \
                || { rm -f "$sql_tmp"; die "Step 6 failed: could not rotate the MySQL root password (could not connect with the temporary password, or MySQL rejected the new password). Check: sudo systemctl status mysqld"; }
        fi
        rm -f "$sql_tmp"
        printf '# MySQL root password for this server (generated by install.sh). Keep it safe.\n%s\n' "$root_pw" > /root/.license-manager-pro-mysql-root
        chmod 600 /root/.license-manager-pro-mysql-root
        info "MySQL root password saved to /root/.license-manager-pro-mysql-root (mode 600; it is NOT printed here)."
        {
            printf '[client]\n'
            printf 'user=root\n'
            # Quote the password: MySQL option files treat an unquoted '#'
            # as a comment starter even mid-value, which silently truncates
            # the password and makes every later login fail (access denied).
            printf 'password="%s"\n' "$root_pw"
        } > "$ROOT_CNF"
    fi
}

if [ "$DRY_RUN" = "1" ]; then
    info "Would wait for MySQL to answer, then run as root:"
    info "  CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
    info "  CREATE USER IF NOT EXISTS '$DB_USER'@'%' IDENTIFIED BY '<password>';"
    info "  ALTER USER '$DB_USER'@'%' IDENTIFIED BY '<password>'; (always syncs the password to this run's .env)"
    info "  GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'%'; FLUSH PRIVILEGES;"
    info "  CREATE USER IF NOT EXISTS '$DB_ADMIN_USER'@'%' IDENTIFIED BY '<password>'; (database-admin page)"
    info "  GRANT ALL PRIVILEGES ON *.* TO '$DB_ADMIN_USER'@'%' WITH GRANT OPTION; FLUSH PRIVILEGES;"
    info "  Then verify the app user can log in over TCP: mysql -u '$DB_USER' -h $DB_HOST -P $DB_PORT -e 'SELECT 1;'"
    info "Schema is created/migrated by the backend itself on startup (ensure_schema); no migration step."
elif [ "$REPAIR" -eq 1 ]; then
    info "Repair mode: database and app grants are left exactly as they are (never dropped)."
    # The database-admin page needs its server-wide user; installs from
    # before it existed never created one (page 500'd on mysql.user).
    # Ensure it exists with the .env password. Warn-only: a failure here
    # must not abort the whole repair — the page then reports the cause.
    if [ -n "$DB_ADMIN_PASSWORD" ]; then
        setup_mysql_root
        SQL_FILE="$(mktemp)"
        chmod 600 "$SQL_FILE"
        {
            printf "CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_ADMIN_USER" "${DB_ADMIN_PASSWORD//\'/\'\'}"
            printf "ALTER USER '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_ADMIN_USER" "${DB_ADMIN_PASSWORD//\'/\'\'}"
            printf "GRANT ALL PRIVILEGES ON *.* TO '%s'@'%%' WITH GRANT OPTION;\n" "$DB_ADMIN_USER"
            printf 'FLUSH PRIVILEGES;\n'
        } > "$SQL_FILE"
        if mysql --defaults-extra-file="$ROOT_CNF" < "$SQL_FILE" 2>/dev/null; then
            info "Database admin user '$DB_ADMIN_USER' is ready (database-admin page)."
        else
            warn "Could not create/refresh the database admin user '$DB_ADMIN_USER' (MySQL root access failed). The database-admin page will report the error until this succeeds."
        fi
        rm -f "$SQL_FILE" "$ROOT_CNF"
    else
        warn "No DB_ADMIN_PASSWORD available; skipping database admin user setup."
    fi
else
    setup_mysql_root
    trap 'rm -f "$ROOT_CNF"' EXIT
    READY=0
    for _ in $(seq 1 30); do
        if mysql --defaults-extra-file="$ROOT_CNF" -e "SELECT 1;" >/dev/null 2>&1; then READY=1; break; fi
        sleep 2
    done
    [ "$READY" -eq 1 ] || { rm -f "$ROOT_CNF"; trap - EXIT; die "Step 6 failed: MySQL did not answer within ~60s. Check: sudo systemctl status $MYSQL_SERVICE"; }
    info "MySQL is up."
    SQL_FILE="$(mktemp)"
    chmod 600 "$SQL_FILE"
    {
        printf 'CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n' "$DB_NAME"
        printf "CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_USER" "${DB_PASSWORD//\'/\'\'}"
        # CREATE USER IF NOT EXISTS is a no-op when the user already exists,
        # so without this the re-run would leave MySQL with the previous
        # run's password while step 5 writes a fresh one into backend/.env -
        # and the backend would then fail to log in (access denied).
        printf "ALTER USER '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_USER" "${DB_PASSWORD//\'/\'\'}"
        printf "GRANT ALL PRIVILEGES ON \`%s\`.* TO '%s'@'%%';\n" "$DB_NAME" "$DB_USER"
        # Database-admin page user: server-wide rights (other databases,
        # mysql.user management). Separate from the app user so the app
        # connection itself stays least-privilege.
        printf "CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_ADMIN_USER" "${DB_ADMIN_PASSWORD//\'/\'\'}"
        printf "ALTER USER '%s'@'%%' IDENTIFIED BY '%s';\n" "$DB_ADMIN_USER" "${DB_ADMIN_PASSWORD//\'/\'\'}"
        printf "GRANT ALL PRIVILEGES ON *.* TO '%s'@'%%' WITH GRANT OPTION;\n" "$DB_ADMIN_USER"
        printf 'FLUSH PRIVILEGES;\n'
    } > "$SQL_FILE"
    mysql --defaults-extra-file="$ROOT_CNF" < "$SQL_FILE" \
        || { rm -f "$SQL_FILE" "$ROOT_CNF"; trap - EXIT; die "Step 6 failed: CREATE DATABASE / CREATE USER did not succeed. If MySQL reported ERROR 1819, the database password does not satisfy the server's password policy (8+ characters, upper/lower/digit/special)."; }
    # Verify the app user can actually log in the way the backend will:
    # over TCP to $DB_HOST:$DB_PORT (the backend uses 127.0.0.1:3306, not
    # the Unix socket the root checks above use). If this fails, the
    # backend would die in create_tables() at step 9 - fail here instead,
    # with the cause named.
    MYSQL_PWD="$DB_PASSWORD" mysql -u "$DB_USER" -h "$DB_HOST" -P "$DB_PORT" -e "SELECT 1;" >/dev/null 2>&1 \
        || { rm -f "$SQL_FILE" "$ROOT_CNF"; trap - EXIT; die "Step 6 failed: the app user '$DB_USER' cannot log in to MySQL on $DB_HOST:$DB_PORT. Check that MySQL listens on TCP (not only the Unix socket) and that the password is correct."; }
    MYSQL_PWD="$DB_ADMIN_PASSWORD" mysql -u "$DB_ADMIN_USER" -h "$DB_HOST" -P "$DB_PORT" -e "SELECT 1 FROM mysql.user LIMIT 1;" >/dev/null 2>&1 \
        || { rm -f "$SQL_FILE" "$ROOT_CNF"; trap - EXIT; die "Step 6 failed: the database admin user '$DB_ADMIN_USER' cannot log in / read mysql.user on $DB_HOST:$DB_PORT."; }
    rm -f "$SQL_FILE" "$ROOT_CNF"
    trap - EXIT
    info "Database '$DB_NAME', app user '$DB_USER' and database admin user '$DB_ADMIN_USER' are ready."
fi

# ---------------------------------------------------------------------------
# Nginx vhost template (function, so --dry-run can print it verbatim)
# ---------------------------------------------------------------------------
NGINX_SITES_AVAILABLE="/etc/nginx/sites-available"
NGINX_SITES_ENABLED="/etc/nginx/sites-enabled"
NGINX_CONF_DIR="/etc/nginx/conf.d"
if [ "$OS_FAMILY" = "rhel" ]; then
    NGINX_VHOST_FILE="$NGINX_CONF_DIR/license-manager.conf"
else
    NGINX_VHOST_FILE="$NGINX_SITES_AVAILABLE/license-manager"
fi

# Fingerprinting (2026-12-13): is the headers-more nginx module usable
# on this host? Debian/Ubuntu auto-load it once the package is installed
# (distro nginx.conf includes /etc/nginx/modules-enabled/*.conf); on
# RHEL it is loaded only if the admin installed it from a third-party
# repo. `nginx -T` proves it is actually loaded; the .so checks cover a
# host whose main config is not parseable right now. The vhost is
# rendered conditionally on this so `nginx -t` never fails on a host
# without the module (more_clear_headers is an unknown directive there).
headers_more_available() {
    (nginx -T 2>/dev/null | grep -q "ngx_http_headers_more_filter_module") \
        || [ -f /usr/share/nginx/modules/ngx_http_headers_more_filter_module.so ] \
        || [ -f /usr/lib64/nginx/modules/ngx_http_headers_more_filter_module.so ] \
        || [ -f /usr/lib/nginx/modules/ngx_http_headers_more_filter_module.so ]
}

# Fingerprinting (2026-12-16): the vhost alone is not enough — live
# mrwhmcs.ir still leaked `Server: nginx/1.28.3 (Ubuntu)` on the
# certbot HTTP->HTTPS redirect block and on sibling vhosts
# (ai.mrwhmcs.ir 301/502, www ETag), because those server blocks never
# got server_tokens/more_clear_headers. A conf.d drop-in is included
# in the http context, so EVERY server block on the host inherits it.
NGINX_FINGERPRINT_CONF="$NGINX_CONF_DIR/license-manager-fingerprint.conf"
# render_fingerprint_conf EXISTING - print the conf.d drop-in.
# EXISTING is the relevant directives found in OTHER http-context
# files (see write_fingerprint_conf); anything already defined
# there is not repeated. Split from the writer so --dry-run can
# print exactly what would be written.
render_fingerprint_conf() {
    echo "# LicenseManagerPro fingerprint hardening - generated by install.sh."
    echo "# http-context: applies to every server block on this host,"
    echo "# including redirect/default/sibling vhosts."
    case "$1" in *"server_tokens"*) ;; *) echo "server_tokens off;" ;; esac
    case "$1" in *"etag"*) ;; *) echo "etag off;" ;; esac
    if headers_more_available; then
        case "$1" in *"more_clear_headers"*) ;; *) echo "more_clear_headers Server X-Powered-By;" ;; esac
    fi
    # Admin noindex (Reza 2026-12-23; map design 2026-12-24):
    # $lmp_robots_tag is computed HERE, in the http context, and
    # location / only emits it via add_header. The first version
    # computed it with a set/if inside location /: that if
    # created an implicit location, so for /admin and /admin/
    # (and nested routes like /admin/files, whose static-export
    # directory exists beside files.html) the trailing-slash
    # rewrite and try_files were bypassed, $uri matched the
    # admin/ directory and nginx 301-redirected /admin/ to
    # itself forever (live 2026-12-24, panel unreachable; home
    # fine because the if was false there). A map has no such
    # interaction with location processing. $uri is
    # decoded/normalised and ~* is case-insensitive, so /ADMIN,
    # /Admin, mixed case, /%61dmin, //admin, trailing slash,
    # subpaths and any query string are all covered; \.txt$
    # covers the RSC flight file of the segment root
    # (/admin.txt, also where the ?_rsc= rewrite lands) and
    # \.html$ the try_files internal rewrite of the exact
    # segment root (/admin -> /admin.html; live 2026-12-24
    # the exact root lacked noindex, /admin/files had it). The
    # whole regex key is quoted, the form nginx documents for
    # map regexes. Keep the path list in sync with
    # ADMIN_ROBOTS_PATTERN in site_root_vhost_tool above and
    # LEGACY_ADMIN_PATHS in backend/services/ai_bots.py. If
    # another http-context file already defines the variable,
    # do not redefine it (duplicate map variable = emerg).
    case "$1" in
        *'$lmp_robots_tag'*) ;;
        *) echo 'map $uri $lmp_robots_tag { "~*^/(admin|about|analytics|api-keys|audit-logs|auth|blacklist|calendar-events|cron|dashboard|database|docs|downloads|firewall|ftp|ippanel|jibit|languages|licenses|monitor|network|notifications|product-groups|products|profile|reset-password|roles|settings|ssl|terminal|users|waf)(/|\.(txt|html)$|$)" "noindex, nofollow, noai, noimageai"; default "noai, noimageai"; }' ;;
    esac
}
write_fingerprint_conf() {
    mkdir -p "$NGINX_CONF_DIR" || return 1
    # A host may already set these in the http context (stock Ubuntu
    # nginx.conf ships `server_tokens off;`): repeating one in conf.d
    # is an emerg duplicate and nginx -t fails (live 2026-12-16).
    # Emit only directives not already present outside our own file.
    # Same for the $lmp_robots_tag map: another file defining that
    # variable wins and ours is skipped.
    _fp_existing=""
    for _fp_file in "$NGINX_MAIN_CONF" "$NGINX_CONF_DIR"/*.conf; do
        [ -f "$_fp_file" ] || continue
        [ "$_fp_file" = "$NGINX_FINGERPRINT_CONF" ] && continue
        _fp_existing="$_fp_existing
$(grep -E '^[[:space:]]*(server_tokens|etag|more_clear_headers)[[:space:]]|^[[:space:]]*map[[:space:]].*\$lmp_robots_tag([[:space:]]|\{)' "$_fp_file" 2>/dev/null || true)"
    done
    render_fingerprint_conf "$_fp_existing" > "$NGINX_FINGERPRINT_CONF"
}

render_nginx_vhost() { # $1 = server_name(s), $2 = listen directive
    # No response may reveal the server software, its version, or the OS
    # (fingerprinting, 2026-12-13): live mrwhmcs.ir leaked
    # `Server: nginx/1.28.3 (Ubuntu)`. Two layers:
    #   * server_tokens off — strips version/OS from nginx's own Server
    #     header (fallback layer; leaves a bare `Server: nginx`).
    #   * more_clear_headers — removes the Server header entirely, on
    #     every response this server generates (static files, proxied API
    #     responses, nginx error pages). Only when the module is present
    #     (see headers_more_available); in dry-run on Debian it is
    #     assumed present because Step 1 installs it as a hard
    #     requirement. Without the module the header can only be reduced
    #     to `Server: nginx` — stock nginx cannot remove or override its
    #     own Server header (add_header cannot do it).
    if headers_more_available; then
        _headers_more=1
    elif [ "$DRY_RUN" = "1" ] && [ "$OS_FAMILY" = "debian" ]; then
        _headers_more=1
    else
        _headers_more=0
    fi
    if [ "$_headers_more" = "1" ]; then
        _more_clear_headers="    more_clear_headers Server X-Powered-By;"
    else
        _more_clear_headers="    # headers-more module not installed on this host: the Server header stays, reduced to a bare 'Server: nginx' by server_tokens off (no version, no OS). Install the module and re-run --repair to remove it entirely."
    fi
    cat <<EOF
# LicenseManagerPro - generated by install.sh. Do not edit by hand;
# re-run ./install.sh --repair to regenerate.
server {
    listen $2;
    server_name $1;

    server_tokens off;
$_more_clear_headers
    # Fingerprinting (2026-12-16): stock error pages carry the
    # web-server name in the body and the ETag format is a known
    # fingerprint; serve a branded error page and drop ETags.
    etag off;
    # Branded themed page per code (Reza 2026-12-16): the stock error
    # page must NEVER appear — it names the web server (fingerprint).
    # Pages are self-contained static files, so they render even when
    # the backend is down (502/503/504 included).
    error_page 400 /errors/400.html;
    error_page 401 /errors/401.html;
    error_page 403 /errors/403.html;
    error_page 404 /errors/404.html;
    error_page 405 /errors/405.html;
    error_page 408 /errors/408.html;
    error_page 410 /errors/410.html;
    error_page 413 /errors/413.html;
    error_page 414 /errors/414.html;
    error_page 429 /errors/429.html;
    error_page 500 /errors/500.html;
    error_page 502 /errors/502.html;
    error_page 503 /errors/503.html;
    error_page 504 /errors/504.html;
    location = /lmp-error.html { internal; }
    location ^~ /errors/ { internal; }

    # Browsers only honour HSTS over HTTPS, so this is a no-op on plain
    # HTTP and active once TLS is terminated.
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # 64m: the file-manager upload limit is 50MB per file, plus
    # multipart overhead (was 10m before the file manager).
    client_max_body_size 64m;

    root $INSTALL_DIR/frontend/out;
    index index.html;

    # WAF (2026-12-14): server-context WAF rules - JSON access log,
    # action if-blocks (200/403/404/444/502/503) and, once the backend
    # applies the real settings, CC/traffic limit_req. Server-level
    # limit_req is inherited by every location below (including
    # /api/ and the terminal WebSocket); loopback is exempt via the
    # empty CC key. The http-context half (maps/geo/log_format/
    # limit_req_zone) is included from /etc/nginx/nginx.conf. The
    # backend regenerates the included file on startup and on every
    # WAF change; the installer only writes the initial pass-through
    # version when absent and never overwrites it.
    include $INSTALL_DIR/waf/waf-server.conf;

    # File manager site root .txt (Reza 2026-12-23): explicit
    # location for top-level and .well-known .txt files, BEFORE
    # location /. The RSC if-blocks inside location / break its
    # try_files fallback to @lmp_site_root for .txt URIs (nginx
    # if-in-location; proven live: site-root/probe123 answered
    # 200, probe123.txt 404ed), so domain-verification files
    # (e.g. /27112110.txt) are served here instead, without the
    # challenge auth_request. Static only, sensitive names 404
    # (same guard as @lmp_site_root); a .txt the site root does
    # not have falls back to @lmp_txt_frontend (the static
    # export), so a top-level RSC flight .txt still serves.
    # Nested .txt under panel routes never matches this regex
    # and keeps serving via location /; exact locations below
    # (= /robots.txt) still win over the regex. Keep in sync
    # with site_root_insert_vhost above.
    location ~* ^/(?:\.well-known/.+|[^/]+)\.txt\$ {
        root $INSTALL_DIR/site-root;
        autoindex off;
        if (\$uri ~* "(^|/)\.(?!well-known(/|\$))|(^|/)(config\.|credential|secret)|\.(key|pem|p12|pfx|sql|bak|log|ini|conf|config|yml|yaml|toml)\$") { return 404; }
        try_files \$uri @lmp_txt_frontend;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Content-Security-Policy "sandbox" always;
        add_header X-Robots-Tag "noindex" always;
        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    }
    location @lmp_txt_frontend {
        root $INSTALL_DIR/frontend/out;
        autoindex off;
        if (\$uri ~* "(^|/)\.(?!well-known(/|\$))|(^|/)(config\.|credential|secret)|\.(key|pem|p12|pfx|sql|bak|log|ini|conf|config|yml|yaml|toml)\$") { return 404; }
        try_files \$uri =404;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Content-Security-Policy "sandbox" always;
        add_header X-Robots-Tag "noindex" always;
        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    }

    location / {
        # Suspicious-IP challenge (2026-12-14): auth_request asks
        # the backend for a verdict; block rules above already ran
        # (server rewrite phase), so blacklisted traffic got its
        # block error first. The backend early-204s non-HTML
        # requests and everything while the feature is off (the
        # default). 401 -> the branded challenge page; a backend
        # error -> fail-open SPA serving, never a down site.
        auth_request /__lmp_waf_challenge_check;
        error_page 401 = @lmp_waf_challenge;
        error_page 500 502 503 504 = @lmp_waf_challenge_failopen;
        # Defining error_page here drops inheritance of the server
        # block's list, so repeat every other code or the stock page
        # (with the web-server name) would show for them.
        error_page 400 /errors/400.html;
        error_page 403 /errors/403.html;
        error_page 404 /errors/404.html;
        error_page 405 /errors/405.html;
        error_page 408 /errors/408.html;
        error_page 410 /errors/410.html;
        error_page 413 /errors/413.html;
        error_page 414 /errors/414.html;
        error_page 429 /errors/429.html;

        # Admin noindex (Reza, 2026-12-23: /admin in ANY form out
        # of Google; map design 2026-12-24): the X-Robots-Tag
        # add_header below emits \$lmp_robots_tag, computed by
        # the http-context map in the fingerprint conf
        # (write_fingerprint_conf): noindex/nofollow for the
        # admin segment, the legacy pre-/admin-move panel routes
        # and the legacy auth paths; public pages keep only the
        # noai reservation. NEVER compute it with a set/if in
        # this location: that if created an implicit location,
        # so for /admin and /admin/ (and nested routes like
        # /admin/files, whose static-export directory exists
        # beside files.html) the trailing-slash rewrite and
        # try_files below were bypassed, \$uri matched the
        # admin/ directory and nginx 301-redirected /admin/ to
        # itself forever (live 2026-12-24, panel unreachable).
        # The map matches the decoded/normalised \$uri
        # case-insensitively, so /ADMIN, /%61dmin, //admin,
        # trailing slash, subpaths and any query string are
        # covered; its \.txt\$ branch covers the RSC flight
        # file of the segment root (/admin.txt).

        # Next.js SPA navigation: RSC requests (?_rsc=) need the
        # static-export .txt flight file, not .html (Reza 2026-12-16:
        # magazine navigation must not visibly reload).
        set \$lmp_rsc "";
        if (\$arg__rsc) { set \$lmp_rsc "1"; }
        if (\$uri ~ \.txt\$) { set \$lmp_rsc ""; }
        if (\$lmp_rsc = "1") { rewrite ^(.*[^/])\$ \$1.txt last; rewrite ^(.*)/\$ \$1.txt last; }
        # Trailing slash on a static-export route (/admin/analytics/)
        # hits a directory with no index.html -> nginx 403 (OAuth
        # callback, 2026-12-16). Strip the slash internally so
        # \$uri.html resolves; query string is preserved.
        rewrite ^(.+)/\$ \$1 break;
        # File manager site root: panel routes keep priority; only
        # paths the static export does not have fall through to
        # @lmp_site_root (admin-placed public files), which 404s
        # when the file is absent. Top-level/.well-known .txt is
        # the exception: the RSC if-blocks above break this
        # fallback for .txt URIs, so the explicit .txt location
        # before location / serves those from the site root.
        try_files \$uri \$uri.html \$uri/index.html @lmp_site_root;

        # Security headers for nginx-served static files (audit fix
        # D#5 — the same clickjacking gap as the CRA meta CSP, worker
        # E #2, on the nginx side; the backend sets its own headers
        # for /api/ responses, and HSTS stays server-level above).
        # The CSP mirrors the Next.js app layout CSP
        # (frontend/src/app/layout.js), with two deliberate header-only
        # differences: frame-ancestors stays here (browsers ignore it
        # in a <meta> CSP, only the header enforces it), and script-src
        # carries 'unsafe-inline' — REQUIRED, because the Next static
        # export emits inline scripts on every page (Turbopack
        # bootstrap + React flight data); without it the header blocks
        # them all and the panel renders blank (the blank-demo bug,
        # eeefa87). Hashes change every build and nonces need a
        # server, so 'unsafe-inline' is the only workable posture for
        # a static export; external scripts stay same-origin-only.
        add_header X-Frame-Options "DENY" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
        # Anti-AI-scraping rights reservation (2026-12-16): noai /
        # TDM headers on the static HTML; mirrors backend/main.py.
        # The value is the http-context map variable (see
        # above): admin/legacy/auth paths also carry
        # noindex, nofollow (2026-12-23).
        add_header X-Robots-Tag \$lmp_robots_tag always;
        add_header TDM-Reservation "1" always;
        add_header Link '</.well-known/tdmrep.json>; rel="tdmrep"' always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org https://www.googletagmanager.com https://www.clarity.ms; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://telegram.org https://www.google-analytics.com https://www.googletagmanager.com; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' https: wss:; frame-src 'self' https://oauth.telegram.org https://www.googletagmanager.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'" always;
    }

    # File manager site root («مدیریت فایل», Reza 2026-12-23): files
    # placed in $INSTALL_DIR/site-root from the panel, served at the
    # domain root. Static files ONLY - no fastcgi/proxy here, so
    # uploaded code never executes; autoindex off; sandbox CSP so an
    # uploaded HTML file cannot run script in the panel origin. The
    # sensitive-name guard mirrors the backend
    # (services/file_manager.py is_sensitive_name): dotfiles except
    # .well-known, key/config/log/backup extensions and
    # config.*/credential*/secret* names 404 even if planted on disk
    # by hand. Server-level branded error_pages are inherited, so a
    # missing file still gets the themed 404. Keep this block in
    # sync with site_root_insert_vhost above.
    location @lmp_site_root {
        root $INSTALL_DIR/site-root;
        autoindex off;
        if (\$uri ~* "(^|/)\.(?!well-known(/|\$))|(^|/)(config\.|credential|secret)|\.(key|pem|p12|pfx|sql|bak|log|ini|conf|config|yml|yaml|toml)\$") { return 404; }
        try_files \$uri =404;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Content-Security-Policy "sandbox" always;
        add_header X-Robots-Tag "noindex" always;
        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    }

    # Web terminal WebSocket: needs the Upgrade handshake headers
    # and a read timeout far above the backend's 30-minute idle
    # limit (the generic /api/ 120s timeout would cut an idle
    # terminal after two minutes). Scoped to this one path so the
    # rest of /api/ keeps its normal proxying behaviour.
    location /api/terminal/ws {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }

    # SEO files (magazine round, 2026-12-16): the dynamic sitemap
    # (static pages + published articles + products) and robots.txt
    # are generated by the backend; proxy the two root paths to it.
    location = /sitemap.xml {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }

    # TDM reservation file + honeypot trap (anti-AI-scraping,
    # 2026-12-16): generated/logged by the backend.
    location = /.well-known/tdmrep.json {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }

    location = /archive/private-content-index {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }

    location = /robots.txt {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        # Never pass upstream technology headers to clients: uvicorn
        # sends Server: uvicorn (nginx hides upstream Server by
        # default, but be explicit), and any dependency could add
        # X-Powered-By. The backend also runs uvicorn with
        # --no-server-header (Step 9) and strips these headers itself,
        # so this is one layer of three.
        proxy_hide_header Server;
        proxy_hide_header X-Powered-By;
    }
}
EOF
}

render_systemd_unit() {
    cat <<EOF
# LicenseManagerPro backend - generated by install.sh. Do not edit by hand;
# re-run ./install.sh --repair to regenerate.
[Unit]
Description=LicenseManagerPro backend (FastAPI / uvicorn)
After=network.target $MYSQL_SERVICE.service
Wants=network.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$INSTALL_DIR/backend
EnvironmentFile=$INSTALL_DIR/backend/.env
# Optional GitHub token for the update check (403 root fix, 2026-12-12):
# anonymous GitHub API calls are 60/hour per IP and the server's
# repair/update checks share that quota; GITHUB_TOKEN here raises it
# to 5,000/hour. The "-" prefix means a missing file is fine (the
# backend works without a token, cached + graceful on 403). Never put
# a real token in this script or the repo — create the file by hand
# (root-only, 600) with one line: GITHUB_TOKEN=<token>.
EnvironmentFile=-/etc/license-manager/github.env
# Nginx (same host) sets X-Forwarded-For, and uvicorn must honour it -
# otherwise every client looks like 127.0.0.1 to the app, so the per-IP
# rate limits are shared by all users and module-key IP allowlists see
# the proxy IP instead of the caller. Only 127.0.0.1 is trusted: uvicorn
# listens on loopback only, so no outside client can spoof the header.
# Fingerprinting (2026-12-13): --no-server-header stops uvicorn adding
# Server: uvicorn to every API response. The middleware in main.py
# strips any such header the app itself sets, but uvicorn adds its own
# at the protocol layer, after the app returns — only this flag removes
# it. nginx also hides the upstream Server header (Step 8), so this is
# the layer that protects direct uvicorn responses.
ExecStart=$INSTALL_DIR/backend/venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips=127.0.0.1 --no-server-header
Restart=always
RestartSec=5
# No NoNewPrivileges here: it sets no_new_privs, which makes the kernel
# ignore sudo's setuid bit - every sudo -n firewall/network/WAF
# command then fails and those pages report "permission denied" even
# with the sudoers drop-in installed (live incident 2026-12-14). The
# drop-in is the least-privilege boundary: only the pinned
# firewall/ip commands, bash -l for the web terminal, and nginx -t /
# systemctl reload nginx for WAF config applies.
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
}

# ---------------------------------------------------------------------------
# Step 7 - frontend build
# ---------------------------------------------------------------------------
step "Step 7/10 - Frontend build (npm ci && npm run build)"
[ "$DRY_RUN" = "1" ] || remove_stale_frontend_routes "$INSTALL_DIR"

if [ "$DRY_RUN" = "1" ]; then
    info "Would write frontend/.env with: NEXT_PUBLIC_API_URL=$API_URL"
    info "Would run: cd $INSTALL_DIR/frontend && npm ci (or npm install if no lockfile)"
    info "Would run: cd $INSTALL_DIR/frontend && NEXT_PUBLIC_API_URL=$API_URL npm run build"
    info "Would run: chmod -R a+rX $INSTALL_DIR/frontend/out (so nginx can read it)"
    info "Build output: $INSTALL_DIR/frontend/out (served by Nginx, SPA fallback to index.html)"
else
    printf 'NEXT_PUBLIC_API_URL=%s\n' "$API_URL" > "$INSTALL_DIR/frontend/.env" \
        || die "Step 7 failed: could not write $INSTALL_DIR/frontend/.env."
    chown "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/frontend/.env"
    if [ -f "$INSTALL_DIR/frontend/package-lock.json" ]; then
        (cd "$INSTALL_DIR/frontend" && npm ci) \
            || die "Step 7 failed: 'npm ci' did not succeed."
    else
        (cd "$INSTALL_DIR/frontend" && npm install) \
            || die "Step 7 failed: 'npm install' did not succeed."
    fi
    (cd "$INSTALL_DIR/frontend" && env NEXT_PUBLIC_API_URL="$API_URL" npm run build) \
        || die "Step 7 failed: 'npm run build' did not succeed."
    [ -f "$INSTALL_DIR/frontend/out/index.html" ] \
        || die "Step 7 failed: build finished but frontend/out/index.html is missing."
    chmod -R a+rX "$INSTALL_DIR/frontend/out" \
        || die "Step 7 failed: could not make the build world-readable for nginx."
    # World-readable out/ is useless if nginx cannot traverse the
    # parent directories to reach it.
    chmod o+x "$INSTALL_DIR" "$INSTALL_DIR/frontend" \
        || die "Step 7 failed: could not make the path to frontend/out traversable for nginx."
    chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/frontend" \
        || die "Step 7 failed: could not chown the frontend to $SERVICE_USER."
    if [ "$OS_FAMILY" = "rhel" ] && command -v chcon >/dev/null 2>&1; then
        chcon -R -t httpd_sys_content_t "$INSTALL_DIR/frontend/out" || true
    fi
    info "Frontend built: $INSTALL_DIR/frontend/out (API: $API_URL)."
fi

# ---------------------------------------------------------------------------
# Step 8 - Nginx vhost + WAF groundwork
# ---------------------------------------------------------------------------
step "Step 8/10 - Nginx vhost + WAF"

# server_name: the site host, plus the raw IP when the site is IP-based
# (so the site also answers directly on the IP over plain HTTP).
if [ -n "$DOMAIN" ]; then
    SERVER_NAMES="$SITE_HOST"
else
    SERVER_NAMES="$SITE_HOST $SERVER_IP"
fi

write_nginx_vhost() {
    if [ "$OS_FAMILY" = "rhel" ]; then
        render_nginx_vhost "$SERVER_NAMES" "80" > "$NGINX_VHOST_FILE" \
            || die "Step 8 failed: could not write $NGINX_VHOST_FILE."
    else
        render_nginx_vhost "$SERVER_NAMES" "80" > "$NGINX_VHOST_FILE" \
            || die "Step 8 failed: could not write $NGINX_VHOST_FILE."
        run ln -sf "$NGINX_VHOST_FILE" "$NGINX_SITES_ENABLED/license-manager"
        if [ -e "$NGINX_SITES_ENABLED/default" ]; then
            run rm -f "$NGINX_SITES_ENABLED/default"
        fi
    fi
}

if [ "$DRY_RUN" != "1" ] && ! headers_more_available; then
    warn "headers-more nginx module is not installed, so the vhost cannot remove the 'Server' header entirely: responses will carry a bare 'Server: nginx' (no version, no OS) via server_tokens off. To remove it fully, install the module (Debian/Ubuntu: libnginx-mod-http-headers-more-filter; RHEL: nginx-module-headers-more from the GetPageSpeed extras repo, or build it) and re-run --repair."
fi

if [ "$DRY_RUN" = "1" ]; then
    setup_waf_files
    setup_site_root
    ensure_waf_http_include
    info "Vhost: server_name $SERVER_NAMES (root $INSTALL_DIR/frontend/out, SPA fallback to the file-manager site root $INSTALL_DIR/site-root; /api proxy to 127.0.0.1:8000; WAF server include inside the server block)."
    render_nginx_vhost "$SERVER_NAMES" "80"
    info "Would write the http-context fingerprint conf $NGINX_FINGERPRINT_CONF (fingerprint hardening + the \$lmp_robots_tag admin-noindex map; directives another http-context file already defines are skipped there):"
    render_fingerprint_conf ""
    info "Would back up $NGINX_MAIN_CONF and the current vhost, write the vhost, then run: nginx -t && systemctl enable --now nginx && systemctl reload nginx"
    info "On 'nginx -t' failure the backups are restored and the install aborts WITHOUT reloading - the running nginx keeps serving its previous config."
    download_geoip
    download_threat_feeds
else
    # WAF groundwork first: the vhost includes waf-server.conf,
    # which needs the waf-http.conf variables/log format and the
    # access log path to exist before `nginx -t` can pass. The
    # file-manager site root is created beside it (the vhost's
    # @lmp_site_root location points there).
    setup_waf_files
    setup_site_root
    # Back up the two files this step modifies (nginx.conf gains the
    # WAF http include, the vhost is rewritten). If `nginx -t`
    # rejects the result, both are restored byte-for-byte and the
    # running nginx is never reloaded with a broken config - a bad
    # WAF/vhost config must never take the site down. (The
    # sites-enabled/default symlink write_nginx_vhost removes is
    # not restored; that only matters on a fresh install that has
    # already failed loudly here.)
    NGINX_CONF_BACKUP=""
    VHOST_BACKUP=""
    VHOST_EXISTED=0
    if [ -f "$NGINX_MAIN_CONF" ]; then
        NGINX_CONF_BACKUP="$(mktemp)" || NGINX_CONF_BACKUP=""
        if [ -n "$NGINX_CONF_BACKUP" ]; then
            cp -a "$NGINX_MAIN_CONF" "$NGINX_CONF_BACKUP" || NGINX_CONF_BACKUP=""
        fi
    fi
    if [ -f "$NGINX_VHOST_FILE" ]; then
        VHOST_EXISTED=1
        VHOST_BACKUP="$(mktemp)" || VHOST_BACKUP=""
        if [ -n "$VHOST_BACKUP" ]; then
            cp -a "$NGINX_VHOST_FILE" "$VHOST_BACKUP" || VHOST_BACKUP=""
        fi
    fi
    ensure_waf_http_include
    FINGERPRINT_BACKUP=""
    FINGERPRINT_EXISTED=0
    if [ -f "$NGINX_FINGERPRINT_CONF" ]; then
        FINGERPRINT_EXISTED=1
        FINGERPRINT_BACKUP="$(mktemp)" || FINGERPRINT_BACKUP=""
        [ -n "$FINGERPRINT_BACKUP" ] && cp -a "$NGINX_FINGERPRINT_CONF" "$FINGERPRINT_BACKUP" || FINGERPRINT_BACKUP=""
    fi
    write_fingerprint_conf || warn "Could not write $NGINX_FINGERPRINT_CONF; sibling/redirect vhosts may still reveal the web server, and the vhost's \$lmp_robots_tag admin-noindex map is missing, so the nginx -t below will fail and the previous config stays live."
    write_nginx_vhost
    if ! nginx -t; then
        if [ -n "$NGINX_CONF_BACKUP" ]; then
            cp -a "$NGINX_CONF_BACKUP" "$NGINX_MAIN_CONF" \
                || warn "Could not restore $NGINX_MAIN_CONF from its backup ($NGINX_CONF_BACKUP); restore it by hand before reloading nginx."
        fi
        if [ "$VHOST_EXISTED" = "1" ]; then
            if [ -n "$VHOST_BACKUP" ]; then
                cp -a "$VHOST_BACKUP" "$NGINX_VHOST_FILE" \
                    || warn "Could not restore $NGINX_VHOST_FILE from its backup ($VHOST_BACKUP); restore it by hand before reloading nginx."
            fi
        else
            rm -f "$NGINX_VHOST_FILE" "$NGINX_SITES_ENABLED/license-manager"
        fi
        if [ "$FINGERPRINT_EXISTED" = "1" ] && [ -n "$FINGERPRINT_BACKUP" ]; then
            cp -a "$FINGERPRINT_BACKUP" "$NGINX_FINGERPRINT_CONF" || true
        elif [ "$FINGERPRINT_EXISTED" != "1" ]; then
            rm -f "$NGINX_FINGERPRINT_CONF"
        fi
        [ -n "$FINGERPRINT_BACKUP" ] && rm -f "$FINGERPRINT_BACKUP"
        [ -n "$NGINX_CONF_BACKUP" ] && rm -f "$NGINX_CONF_BACKUP"
        [ -n "$VHOST_BACKUP" ] && rm -f "$VHOST_BACKUP"
        die "Step 8 failed: 'nginx -t' rejected the generated config (see the nginx error above). The previous $NGINX_MAIN_CONF and vhost were restored from backup and the running nginx was NOT reloaded, so an existing site stays up on its old config. Fix the cause (often a hand-edited WAF config in $INSTALL_DIR/waf/, or a missing WAF http include in $NGINX_MAIN_CONF) and re-run."
    fi
    [ -n "$NGINX_CONF_BACKUP" ] && rm -f "$NGINX_CONF_BACKUP"
    [ -n "$VHOST_BACKUP" ] && rm -f "$VHOST_BACKUP"
    [ -n "$FINGERPRINT_BACKUP" ] && rm -f "$FINGERPRINT_BACKUP"
    run systemctl enable --now nginx || die "Step 8 failed: could not start nginx."
    run systemctl reload nginx || die "Step 8 failed: 'systemctl reload nginx' did not succeed."
    info "Nginx vhost installed and reloaded (WAF wired: http include in $NGINX_MAIN_CONF, server include in $NGINX_VHOST_FILE)."
    # GeoIP last in this step: the download can take up to ~2x120s
    # on a dead network, and the site should already be up by then;
    # it still lands before Step 9 starts the backend, whose WAF
    # startup sync reads it. Warn-only on failure.
    download_geoip
    download_threat_feeds
fi

# ---------------------------------------------------------------------------
# Step 9 - systemd service for the backend
# ---------------------------------------------------------------------------
step "Step 9/10 - systemd service '$SERVICE_NAME'"

if [ "$DRY_RUN" = "1" ]; then
    render_systemd_unit
    info "Would run: systemctl daemon-reload && systemctl enable $SERVICE_NAME && systemctl restart $SERVICE_NAME"
    info "Would wait for readiness: GET http://127.0.0.1:8000/api/system/ready (up to ~60s)"
else
    render_systemd_unit > "/etc/systemd/system/$SERVICE_NAME.service" \
        || die "Step 9 failed: could not write /etc/systemd/system/$SERVICE_NAME.service."
    run systemctl daemon-reload || die "Step 9 failed: 'systemctl daemon-reload' did not succeed."
    # Restart (not just start): on a re-run the service may already be
    # running with the previous run's .env, and only a restart makes it pick
    # up the fresh backend/.env (e.g. a new DB password from step 5).
    run systemctl enable "$SERVICE_NAME" \
        || die "Step 9 failed: 'systemctl enable $SERVICE_NAME' did not succeed."
    run systemctl restart "$SERVICE_NAME" \
        || die "Step 9 failed: 'systemctl restart $SERVICE_NAME' did not succeed."
    info "Waiting for the backend to answer GET /api/system/ready ..."
    READY=0
    for _ in $(seq 1 30); do
        if curl -fsS -o /dev/null "http://127.0.0.1:8000/api/system/ready" 2>/dev/null; then READY=1; break; fi
        sleep 2
    done
    [ "$READY" -eq 1 ] \
        || die "Step 9 failed: backend did not become ready within ~60s. Check: sudo journalctl -u $SERVICE_NAME -n 100"
    info "Backend is up (GET /api/system/ready answered)."
fi

# ---------------------------------------------------------------------------
# Step 10 - HTTPS, first admin account, summary
# ---------------------------------------------------------------------------
step "Step 10/10 - HTTPS, first admin account, summary"

HTTPS_OK=0
# SSL page: a custom certificate applied from the panel must survive
# repair — Step 8 rewrote the vhost (plain HTTP) and certbot would
# switch it back to Let's Encrypt. When the recorded source is
# custom, skip certbot and re-apply the stored custom cert instead
# (warn-only; the helper gates on nginx -t and rolls back on failure).
SSL_SOURCE=""
[ -f /etc/license-manager/ssl/source ] && SSL_SOURCE="$(cat /etc/license-manager/ssl/source 2>/dev/null || true)"
if [ "$SSL_SOURCE" = "custom" ] && [ -f "$INSTALL_DIR/backend/ssl_helper.py" ]; then
    if [ "$DRY_RUN" = "1" ]; then
        info "Would skip certbot (panel SSL source is a custom certificate) and re-apply it via backend/ssl_helper.py (reapply)."
        HTTPS_OK=1
    elif printf '{"command":"reapply","domain_hint":"%s"}' "${SITE_HOST:-}" \
            | python3 "$INSTALL_DIR/backend/ssl_helper.py" >/dev/null 2>&1; then
        HTTPS_OK=1
        info "Custom SSL certificate re-applied (certbot skipped)."
    else
        warn "Could not re-apply the custom SSL certificate; the site may be on plain HTTP. Re-apply it from the panel SSL page."
    fi
elif [ "$USE_HTTPS" = "yes" ]; then
    if [ "$DRY_RUN" = "1" ]; then
        info "Would run: certbot --nginx -d $SITE_HOST --non-interactive --agree-tos --email $ADMIN_EMAIL --redirect"
        info "(Requires the domain to already resolve to this server; certbot rewrites the Nginx vhost for SSL.)"
        ensure_waf_include_after_certbot
        HTTPS_OK=1
    else
        if run certbot --nginx -d "$SITE_HOST" --non-interactive --agree-tos --email "$ADMIN_EMAIL" --redirect; then
            HTTPS_OK=1
            info "HTTPS enabled via certbot."
            # Certbot duplicates the server block for 443, so the WAF
            # include should have copied over - verify it did, and
            # re-insert (nginx -t gated, revert + warn on failure)
            # if not. Never fails the install.
            ensure_waf_include_after_certbot
            # SSL page choices (force-HTTPS / HSTS) recorded by the
            # panel survive repair: re-apply them over the
            # certbot-rewritten vhost (warn-only, rollback-gated).
            if [ -f "$INSTALL_DIR/backend/ssl_helper.py" ] \
                    && [ -f /etc/license-manager/ssl/settings.json ]; then
                printf '{"command":"reapply","domain_hint":"%s"}' "${SITE_HOST:-}" \
                    | python3 "$INSTALL_DIR/backend/ssl_helper.py" >/dev/null 2>&1 \
                    || warn "Could not re-apply the panel SSL settings (force-HTTPS/HSTS); check them on the SSL page."
            fi
        else
            warn "certbot did not succeed. The site stays on plain HTTP for now."
            warn "Check that $SITE_HOST resolves to this server, then run: sudo certbot --nginx -d $SITE_HOST"
            SITE_URL="http://${SITE_HOST}"
            API_URL="http://${SITE_HOST}/api"
        fi
    fi
else
    if [ "$DRY_RUN" = "1" ]; then
        info "Would skip certbot (HTTPS not chosen). Plain HTTP will be used."
    else
        info "HTTPS skipped; plain HTTP will be used."
    fi
fi

# File-manager site root: Step 8 rewrote the vhost from the template
# (which carries @lmp_site_root), but certbot / the SSL helper have
# since rewritten it again - verify the wiring survived in every
# serving block and re-insert it where missing (nginx -t gated,
# revert + warn on failure, never fails the install).
ensure_site_root_vhost

# First admin account. Registration is open only while no users exist
# (first-admin bootstrap in backend/routers/auth.py), so this is safe to
# attempt exactly once on a fresh install and must be skipped on repair.
if [ "$REPAIR" -eq 1 ]; then
    info "Repair mode: admin account is kept as-is (not recreated)."
elif [ "$SKIP_ADMIN" -eq 1 ]; then
    info "Admin creation skipped (--skip-admin). Create the first admin by hand (see below)."
elif [ "$DRY_RUN" = "1" ]; then
    info "Would create the first admin via: POST http://127.0.0.1:8000/api/auth/register"
    info "  body: {\"email\": \"$ADMIN_EMAIL\", \"password\": \"<hidden>\"} (sent from a temp file, never echoed)"
else
    REGISTER_JSON="$(mktemp)"
    chmod 600 "$REGISTER_JSON"
    # Build the JSON with python so special characters in the password are escaped.
    ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" REGISTER_JSON="$REGISTER_JSON" python3 -c \
        'import json, os; json.dump({"email": os.environ["ADMIN_EMAIL"], "password": os.environ["ADMIN_PASSWORD"]}, open(os.environ["REGISTER_JSON"], "w"))' \
        || { rm -f "$REGISTER_JSON"; die "Step 10 failed: could not build the registration request."; }
    if curl -fsS -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:8000/api/auth/register" \
            -H 'Content-Type: application/json' --data @"$REGISTER_JSON" 2>/dev/null | grep -Eq '^(200|201)$'; then
        info "First admin account created."
    else
        rm -f "$REGISTER_JSON"
        cat >&2 <<EOF

WARNING (step 10): the first admin account could NOT be created automatically.
The install itself is complete - create the admin by hand:

  curl -X POST http://127.0.0.1:8000/api/auth/register \\
    -H 'Content-Type: application/json' \\
    -d '{"email": "$ADMIN_EMAIL", "password": "<choose-a-strong-password>"}'

(Registration is open only while no users exist; if an admin already
exists, log in with that account instead.)
EOF
    fi
    rm -f "$REGISTER_JSON"
fi

# ---------------------------------------------------------------------------
# Final check - production tree contains runtime files only
# ---------------------------------------------------------------------------
# Runs on fresh installs AND --repair, after every copy/build step, so a
# file reintroduced by any step fails the install loudly instead of
# silently landing on a production server. A failure here leaves no
# .installed marker behind, so a re-run is not blocked by the guard.
step "Final check - Production tree contains runtime files only"

if [ "$DRY_RUN" = "1" ]; then
    info "Would verify $INSTALL_DIR holds no tests, skills, AI traces, dev/CI configs or .git - and fail the install listing anything found."
else
    verify_production_tree "$INSTALL_DIR"
fi

# Marker file: proves an install exists (used by the re-run guard).
if [ "$DRY_RUN" = "1" ]; then
    info "Would write marker file $INSTALL_DIR/.installed (version + date)."
else
    {
        printf 'version=%s\n' "$APP_VERSION"
        printf 'installed=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        printf 'branch=%s\n' "$BRANCH"
    } > "$INSTALL_DIR/.installed"
    chown "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR/.installed"
fi

# ---------------------------------------------------------------------------
# Summary - URLs and the admin email only. NEVER a password or SECRET_KEY.
# ---------------------------------------------------------------------------
printf '\n========================================\n'
printf ' LicenseManagerPro installed successfully\n'
printf '========================================\n'
printf ' Frontend:  %s\n' "$SITE_URL"
printf ' API:       %s\n' "$API_URL"
if [ "$REPAIR" -eq 1 ]; then
    printf ' Admin login: unchanged (repair kept the existing admin account).\n'
elif [ "$SKIP_ADMIN" -eq 1 ]; then
    printf ' Admin login: not created (--skip-admin). Create it with the curl command above.\n'
else
    printf ' Admin login email: %s\n' "$ADMIN_EMAIL"
    printf ' (Use the admin password you chose during setup. Passwords are never printed.)\n'
fi
printf ' Backend service: sudo systemctl status %s\n' "$SERVICE_NAME"
printf ' Backend logs:    sudo journalctl -u %s -f\n' "$SERVICE_NAME"
if [ "$USE_HTTPS" != "yes" ] || [ "$HTTPS_OK" -eq 0 ]; then
    printf ' Note: plain HTTP is in use. Add a domain and run: sudo certbot --nginx -d %s\n' "$SITE_HOST"
fi
printf ' To refresh this install later (keeps database + secrets): ./install.sh --repair\n'
