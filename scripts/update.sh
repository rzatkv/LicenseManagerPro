#!/usr/bin/env bash
# Apply a staged License Manager Pro update (v2.2).
#
# Usage: bash scripts/update.sh [path-to-tarball]
#   The tarball defaults to the newest file in ./updates/.
#
# What it does:
#   0. Snapshots the current installation into
#      backups/<timestamp>-<pid>/ (audit fix D#6) BEFORE touching any
#      live file. From the moment the copy starts, ANY failure (copy,
#      dependency install, frontend build, restart) restores the
#      snapshot automatically; the last 3 snapshots are kept.
#   1. Extracts the release tarball over the install directory,
#      EXCLUDING .env, *.db, license_manager.db and updates/ itself,
#      so configuration and data survive the update.
#   2. Installs backend dependencies into backend/venv (when a venv
#      and requirements.txt exist) and rebuilds the frontend (when
#      package.json exists and npm is available) — v3.0.14, so About →
#      Update is genuinely one-click: the tarball carries no installed
#      deps and no frontend/out.
#   3. Restarts the service when a systemd unit named license-manager
#      exists; otherwise it prints the manual restart command.
#
# The backend only runs this script automatically when
# LMP_ALLOW_SELF_UPDATE=1; otherwise the admin runs it by hand.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"
cd "$INSTALL_DIR"

TARBALL="${1:-}"
if [ -z "$TARBALL" ]; then
    TARBALL="$(ls -t updates/license-manager-pro-*.tar.gz 2>/dev/null | head -n 1 || true)"
fi
if [ -z "$TARBALL" ] || [ ! -f "$TARBALL" ]; then
    echo "No staged update tarball found. Stage one first from the admin panel (About → Updates)." >&2
    exit 1
fi

# Safety: the file must be a gzip tarball.
if ! gzip -t "$TARBALL" 2>/dev/null; then
    echo "Refusing to apply $TARBALL: it is not a valid gzip file." >&2
    exit 1
fi

# Safety: no member may escape the extract directory (absolute paths,
# ".." components) and no symlinks/hardlinks/device files are allowed.
if tar -tzf "$TARBALL" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
    echo "Refusing to apply $TARBALL: archive contains unsafe paths." >&2
    exit 1
fi
# v3.0.6 (security, M4): the type class MUST include 'h' — GNU tar
# shows hard links as "hrw-... link to ...", so the old class
# [bcdlps] let hard links through. All links are refused outright,
# so no link target can ever escape the extract directory.
# v3.0.14: 'd' (directories) is NOT in the class — GitHub release
# tarballs always carry directory entries, and directories are
# harmless here; only devices, links, pipes and sockets are refused.
# (The old class included 'd', so every real tarball was refused.)
if tar -tvzf "$TARBALL" | grep -Eq '^[bclpsh]'; then
    echo "Refusing to apply $TARBALL: archive contains non-regular members." >&2
    exit 1
fi

echo "Applying $TARBALL to $INSTALL_DIR ..."

# Audit fix D#6: snapshot / rollback (scripts/update_backup.sh).
# The snapshot is taken AFTER the tarball is validated and BEFORE any
# live file is touched. From the moment the copy starts
# (UPDATE_STARTED=1), any failure — copy, dependency install,
# frontend build, restart — restores the snapshot automatically. A
# failure before the copy needs no restore: nothing changed yet.
# shellcheck source=update_backup.sh
source "$SCRIPT_DIR/update_backup.sh"
SNAPSHOT_DIR=""
UPDATE_STARTED=0
TMP_DIR=""
BACKUP_DIR=""
on_exit() {
    local code=$?
    if [ "$code" -ne 0 ] && [ "$UPDATE_STARTED" = "1" ] \
        && [ -n "$SNAPSHOT_DIR" ] && [ -d "$SNAPSHOT_DIR" ]; then
        echo "Update failed (exit $code); restoring snapshot $SNAPSHOT_DIR ..." >&2
        if restore_update_backup "$SNAPSHOT_DIR"; then
            echo "Snapshot restored; the previous version is back in place."
        else
            echo "WARNING: snapshot restore FAILED — recover manually from $SNAPSHOT_DIR" >&2
        fi
    fi
    [ -n "$TMP_DIR" ] && rm -rf "$TMP_DIR"
    [ -n "$BACKUP_DIR" ] && rm -rf "$BACKUP_DIR"
}
trap on_exit EXIT

echo "Snapshotting the current installation ..."
SNAPSHOT_DIR="$(create_update_backup)" || {
    echo "Refusing to apply $TARBALL: could not snapshot the current installation." >&2
    exit 1
}
echo "Snapshot saved to $SNAPSHOT_DIR"
prune_update_backups || echo "Warning: could not prune old update backups." >&2

TMP_DIR="$(mktemp -d)"
# v3.0.6 (security, M4): never keep the archive's owner or modes —
# a setuid bit in a crafted tarball would survive into the install.
tar -xzf "$TARBALL" -C "$TMP_DIR" --strip-components=1 --no-same-owner --no-same-permissions

# Copy everything except live config/data, DELETING files that no
# longer exist in the new tree (--delete): a plain overlay leaves
# renamed/removed files behind (2026-12-15: stale
# frontend/src/app/(protected)/ beside the new /admin tree broke the
# Next.js build with parallel-page errors). Runtime state is excluded
# from both copy and deletion: .env files, *.db, venv, node_modules,
# build output, uploads, waf/, backups/, cron/, updates/, .installed.
EXCLUDES=(--exclude=.env --exclude=backend/.env --exclude=frontend/.env
    --exclude=*.db --exclude=license_manager.db --exclude=updates
    --exclude=backups --exclude=cron --exclude=waf --exclude=.installed
    --exclude=backend/venv --exclude=backend/uploads
    --exclude=frontend/node_modules --exclude=frontend/out
    --exclude=frontend/.next --exclude=frontend/build)
if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete --no-perms --no-owner --no-group "${EXCLUDES[@]}" "$TMP_DIR"/ "$INSTALL_DIR"/
elif command -v python3 >/dev/null 2>&1; then
    # Same delete-sync without rsync (mirrors install.sh sync_tree_delete).
    python3 - "$TMP_DIR" "$INSTALL_DIR" <<'PYEOF'
import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
PRESERVE = {".env", "backend/.env", "frontend/.env", ".installed"}
PRESERVE_DIRS = ("backend/venv", "backend/uploads", "frontend/node_modules",
                 "frontend/out", "frontend/.next", "frontend/build",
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
    if os.path.islink(target):
        os.remove(target)
    elif os.path.isdir(target):
        shutil.rmtree(target)
    shutil.copy2(os.path.join(src, rel), target)
for root, dirs, files in os.walk(dst, topdown=False):
    for name in files:
        rel = os.path.relpath(os.path.join(root, name), dst)
        if rel not in src_files and not preserved(rel):
            os.remove(os.path.join(root, name))
    for name in dirs:
        path = os.path.join(root, name)
        rel = os.path.relpath(path, dst)
        if not preserved(rel) and os.path.isdir(path) \
                and not os.path.islink(path) and not os.listdir(path):
            os.rmdir(path)
PYEOF
else
    # cp fallback: back up the protected files first, copy, then restore.
    BACKUP_DIR="$(mktemp -d)"
    cp -a .env "$BACKUP_DIR"/ 2>/dev/null || true
    cp -a -- *.db "$BACKUP_DIR"/ 2>/dev/null || true
    # v3.0.6 (security, M4): plain cp -r, not cp -a — the archive's
    # modes (incl. setuid) must not survive. (.env/*.db above keep cp -a:
    # those are the operator's own live files being restored.)
    cp -r "$TMP_DIR"/. "$INSTALL_DIR"/
    cp -a "$BACKUP_DIR"/. "$INSTALL_DIR"/ 2>/dev/null || true
fi
# The live tree has now changed: any failure from here on restores
# the snapshot (see on_exit above).
UPDATE_STARTED=1

# Belt and braces (v3.0.6, M4): strip any setuid/setgid bit that
# survived the copy, whichever copy path was used.
find "$INSTALL_DIR" -perm /6000 -exec chmod a-s {} + 2>/dev/null || true

echo "Files updated."

# v3.0.14: install backend dependencies and rebuild the frontend
# BEFORE the restart, so About → Update is genuinely one-click: the
# release tarball carries no installed deps and no frontend/out, so
# without these steps the panel would restart onto the old UI with
# possibly missing new dependencies. Any failure here aborts the
# script (set -e) and the running service is left untouched.
if [ -d "$INSTALL_DIR/backend/venv" ] && [ -f "$INSTALL_DIR/backend/requirements.txt" ]; then
    echo "Installing backend dependencies..."
    "$INSTALL_DIR/backend/venv/bin/pip" install -r "$INSTALL_DIR/backend/requirements.txt"
else
    echo "Skipping backend dependency install (no venv or no requirements.txt)."
fi

if [ -f "$INSTALL_DIR/frontend/package.json" ] && command -v npm >/dev/null 2>&1; then
    echo "Rebuilding the frontend..."
    (cd "$INSTALL_DIR/frontend" && npm ci --no-audit --no-fund && npm run build)
else
    echo "Skipping frontend rebuild (no frontend/package.json or npm not available)."
fi

if systemctl is-active --quiet license-manager 2>/dev/null; then
    echo "Restarting the license-manager service..."
    systemctl restart license-manager
    echo "Done. The service was restarted."
else
    echo "No running systemd unit named 'license-manager' was found."
    echo "Restart the app yourself, e.g.:"
    echo "  cd $INSTALL_DIR/backend && uvicorn main:app --host 0.0.0.0 --port 8000"
fi
