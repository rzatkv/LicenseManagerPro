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
#     the backend runs (via sudo -n) plus /bin/bash -l for the web
#     terminal; validated with visudo before install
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
    sed -n '2,27p' "$0"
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
#   news.json, modules.json - backend/routers/news.py + services/downloads.py
#                           read them (raw GitHub first, local file fallback).
#   modules/              - the WHMCS/etc. module sources the panel serves
#                           via GET /api/downloads.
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
)
PRODUCTION_PRUNE_FILES=(
    docker-compose.yml      # Docker-mode deploy artifact; the installer is native
    docker-compose.yaml
    backend/Dockerfile      # Docker-mode build artifact; the installer is native
    Dockerfile
    scripts/build-module-zips.sh  # dev packaging tool (update.sh is kept!)
    .gitlab-ci.yml          # CI config (none in the repo today; defensive)
    .travis.yml             # CI config (none in the repo today; defensive)
    .editorconfig           # editor config (none in the repo today; defensive)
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
list_production_violations() {
    local dir="$1" rel="" name=""
    local -a find_args=()
    {
    for rel in "${PRODUCTION_PRUNE_DIRS[@]}" "${PRODUCTION_PRUNE_FILES[@]}"; do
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
           -o -path "$dir/frontend/build" \) -prune -o \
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

# sync_runtime_from_clone - refresh a deployed tree that has no .git
# (a previous install already pruned it). Clones to a temp dir, copies
# the runtime files over the install dir (untracked files - .env, venv,
# node_modules, build, .installed - are not in the clone, so they are
# left alone), then prunes. Used by --repair only.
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
        info "Would refresh from a fresh clone (no .git in the deployed tree): git clone --depth 1 --branch $BRANCH $REPO_URL <temp dir>, copy runtime files into $INSTALL_DIR, then prune tests/skills/AI files."
        rm -rf "$tmp_clone"
        return 0
    fi
    info "No .git in the deployed tree (pruned by an earlier install); refreshing from a fresh clone..."
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$tmp_clone" \
        || { rm -rf "$tmp_clone"; die "Step 2 failed: 'git clone $REPO_URL' did not succeed. Check the URL and network access to github.com."; }
    cp -a "$tmp_clone/." "$INSTALL_DIR/" \
        || { rm -rf "$tmp_clone"; die "Step 2 failed: could not copy the fresh clone into $INSTALL_DIR."; }
    rm -rf "$tmp_clone"
    prune_production_tree "$INSTALL_DIR"
}

# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------
# Hidden test/operator modes (used by backend/tests/
# test_installer_production_tree.py; not shown in --help):
#   --verify-production-tree=DIR  read-only check, exit 0 = clean, 1 = dirty
#   --prune-production-tree=DIR   prune DIR in place, then exit
CHECK_TREE=""
PRUNE_TREE=""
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
    run apt-get update || die "Step 1 failed: 'apt-get update' did not succeed. Check network/DNS and re-run."
    run apt-get install -y ca-certificates curl git gnupg lsb-release openssl sudo \
        || die "Step 1 failed: could not install base packages."
    pick_python
    # Node.js 24 LTS via NodeSource.
    if [ "$DRY_RUN" = "1" ]; then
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
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install MySQL 9.7 LTS (Oracle APT repo mysql-apt-config, server mysql-9.7-lts) and enable the mysql service."
    else
        MYSQL_APT_DEB="$(mktemp --suffix=.deb)"
        curl -fsSL -o "$MYSQL_APT_DEB" "${MYSQL_APT_CONFIG_URL:-https://dev.mysql.com/get/mysql-apt-config_0.8.40-1_all.deb}" \
            || { rm -f "$MYSQL_APT_DEB"; die "Step 1 failed: could not download the MySQL APT config package."; }
        printf 'mysql-apt-config mysql-apt-config/select-server select mysql-9.7-lts\n' | debconf-set-selections
        DEBIAN_FRONTEND=noninteractive dpkg -i "$MYSQL_APT_DEB" \
            || { rm -f "$MYSQL_APT_DEB"; die "Step 1 failed: could not install the MySQL APT config package."; }
        rm -f "$MYSQL_APT_DEB"
        apt-get update || die "Step 1 failed: 'apt-get update' after adding the MySQL repo did not succeed."
        DEBIAN_FRONTEND=noninteractive apt-get install -y mysql-server \
            || die "Step 1 failed: could not install mysql-server (MySQL 9.7 LTS)."
        systemctl enable --now mysql || die "Step 1 failed: could not start the mysql service."
    fi
else
    run dnf install -y ca-certificates curl git gnupg openssl sudo \
        || die "Step 1 failed: could not install base packages."
    pick_python
    # Node.js 24 LTS via NodeSource.
    if [ "$DRY_RUN" = "1" ]; then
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
PROJECT_OWNER="$(stat -c %U "$INSTALL_DIR" 2>/dev/null || echo root)"
info "Project directory: $INSTALL_DIR"

# ---------------------------------------------------------------------------
# Sudoers drop-in for the panel service user (firewall / network pages
# + web terminal)
# ---------------------------------------------------------------------------
# The panel runs as $SERVICE_USER (not root), and the backend runs its
# firewall / `ip` commands through `sudo -n`. This drop-in grants that user
# passwordless sudo for ONLY those exact commands (plus `bash -l` for
# the web terminal's root shell): every entry pins the
# binary + fixed subcommand, and the trailing `*` covers only the
# user-supplied tail (port numbers, IPs, interface names) - values the
# backend validates server-side before argv is built. Never ALL, never a
# wildcard on the binary or subcommand, no password handling.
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
    local systemctl_bin="" ip_bin="" args=""
    SUDOERS_SKIPPED=""
    # Binary paths are resolved at install time, not hard-coded: /usr/sbin
    # vs /sbin differs between distributions.
    ufw_bin="$(command -v ufw 2>/dev/null || true)"
    firewall_cmd_bin="$(command -v firewall-cmd 2>/dev/null || true)"
    nft_bin="$(command -v nft 2>/dev/null || true)"
    iptables_bin="$(command -v iptables 2>/dev/null || true)"
    systemctl_bin="$(command -v systemctl 2>/dev/null || true)"
    ip_bin="$(command -v ip 2>/dev/null || true)"
    [ -n "$ufw_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED ufw"
    [ -n "$firewall_cmd_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED firewall-cmd"
    [ -n "$nft_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED nft"
    [ -n "$iptables_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED iptables"
    [ -n "$systemctl_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED systemctl"
    [ -n "$ip_bin" ] || SUDOERS_SKIPPED="$SUDOERS_SKIPPED ip"

    printf '# LicenseManagerPro - generated by install.sh. Do not edit by hand;\n'
    printf '# re-run ./install.sh --repair to regenerate.\n'
    printf '# Grants the panel service user (%s) passwordless sudo ONLY for the\n' "$SERVICE_USER"
    printf '# exact firewall / network commands the backend runs (via sudo -n),\n'
    printf '# plus bash -l for the web terminal (root shell, permission-gated\n'
    printf '# in the panel: terminal:use + password/TOTP gate + audit log).\n'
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
        for args in "start firewalld" "stop firewalld"; do
            printf '%s ALL=(root) NOPASSWD: %s %s\n' "$SERVICE_USER" "$systemctl_bin" "$args"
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
}

install_sudoers_dropin() { # install/refresh $SUDOERS_FILE (root:root, 0440)
    local tmp_file=""
    if [ "$DRY_RUN" = "1" ]; then
        info "Would install sudoers drop-in $SUDOERS_FILE (root:root, mode 0440) granting $SERVICE_USER NOPASSWD for only the firewall/ip commands the backend runs, plus bash -l for the web terminal:"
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

# Sudoers drop-in (firewall / network / web terminal): fresh installs
# AND on --repair, so a repaired panel always has the current drop-in.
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

    # Browsers only honour HSTS over HTTPS, so this is a no-op on plain
    # HTTP and active once TLS is terminated.
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    client_max_body_size 10m;

    root $INSTALL_DIR/frontend/out;
    index index.html;

    location / {
        try_files \$uri \$uri.html \$uri/ /index.html;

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
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://telegram.org; font-src 'self' data:; connect-src 'self' https: wss:; frame-src 'self' https://oauth.telegram.org; object-src 'none'; base-uri 'self'; frame-ancestors 'none'" always;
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
# ignore sudo's setuid bit - every `sudo -n` firewall/network command
# then fails and those pages report "permission denied" even with the
# sudoers drop-in installed (live incident 2026-12-14). The drop-in is
# the least-privilege boundary: only the pinned firewall/ip commands
# and bash -l for the web terminal.
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
}

# ---------------------------------------------------------------------------
# Step 7 - frontend build
# ---------------------------------------------------------------------------
step "Step 7/10 - Frontend build (npm ci && npm run build)"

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
# Step 8 - Nginx vhost
# ---------------------------------------------------------------------------
step "Step 8/10 - Nginx vhost"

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
    info "Vhost: server_name $SERVER_NAMES (root $INSTALL_DIR/frontend/out, SPA fallback; /api proxy to 127.0.0.1:8000)."
    render_nginx_vhost "$SERVER_NAMES" "80"
    info "Would run: nginx -t && systemctl enable --now nginx && systemctl reload nginx"
else
    write_nginx_vhost
    run nginx -t || die "Step 8 failed: 'nginx -t' rejected the generated vhost. The file is $NGINX_VHOST_FILE."
    run systemctl enable --now nginx || die "Step 8 failed: could not start nginx."
    run systemctl reload nginx || die "Step 8 failed: 'systemctl reload nginx' did not succeed."
    info "Nginx vhost installed and reloaded."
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
if [ "$USE_HTTPS" = "yes" ]; then
    if [ "$DRY_RUN" = "1" ]; then
        info "Would run: certbot --nginx -d $SITE_HOST --non-interactive --agree-tos --email $ADMIN_EMAIL --redirect"
        info "(Requires the domain to already resolve to this server; certbot rewrites the Nginx vhost for SSL.)"
        HTTPS_OK=1
    else
        if run certbot --nginx -d "$SITE_HOST" --non-interactive --agree-tos --email "$ADMIN_EMAIL" --redirect; then
            HTTPS_OK=1
            info "HTTPS enabled via certbot."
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
