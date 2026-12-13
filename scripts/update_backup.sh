#!/usr/bin/env bash
# Update snapshot / restore / prune (audit fix D#6).
#
# Sourced by scripts/update.sh — never executed directly. It only
# defines functions; update.sh calls them around the file copy.
#
#   create_update_backup   snapshot $INSTALL_DIR into
#                          $INSTALL_DIR/backups/<timestamp>-<pid>/
#                          (prints the snapshot dir)
#   restore_update_backup  copy a snapshot back over $INSTALL_DIR
#   prune_update_backups   keep the newest $UPDATE_BACKUP_KEEP (3)
#                          snapshots, delete older ones
#
# What the snapshot holds: the whole installation tree EXCEPT the
# things the update never touches or that are regenerable —
# updates/ (staged tarballs), backups/ itself, .git, backend/venv
# and frontend/node_modules (rebuilt by pip install / npm ci).
# frontend/build IS snapshotted: it is only a few MB of static files
# and a failed `npm run build` must not leave the panel without a UI.
#
# Known limit (documented, not hidden): backend/venv and
# frontend/node_modules are NOT rolled back. A dependency install
# that fails midway can leave a half-upgraded venv behind; the
# recovery there is to re-run the repair, which re-installs
# dependencies. Snapshotting them would triple the backup size
# (hundreds of MB per snapshot) for a case pip/npm already recover
# from by re-running.
#
# Requires INSTALL_DIR to be set by the caller (update.sh sets it).
# All three functions return non-zero on failure and print the reason
# to stderr.

UPDATE_BACKUP_KEEP="${UPDATE_BACKUP_KEEP:-3}"

update_backup_root() {
    printf '%s/backups' "$INSTALL_DIR"
}

create_update_backup() {
    local root ts dir
    root="$(update_backup_root)"
    ts="$(date +%Y%m%d-%H%M%S)-$$"
    dir="$root/$ts"
    if ! mkdir -p "$dir"; then
        echo "create_update_backup: cannot create $dir" >&2
        return 1
    fi
    if command -v rsync >/dev/null 2>&1; then
        rsync -a \
            --exclude=updates --exclude=backups --exclude=.git \
            --exclude=backend/venv --exclude=frontend/node_modules \
            "$INSTALL_DIR"/ "$dir"/ || {
                echo "create_update_backup: snapshot copy failed" >&2
                rm -rf "$dir"
                return 1
            }
    else
        (cd "$INSTALL_DIR" && tar \
            --exclude=./updates --exclude=./backups --exclude=./.git \
            --exclude=./backend/venv --exclude=./frontend/node_modules \
            -cf - .) | (cd "$dir" && tar -xf -) || {
                echo "create_update_backup: snapshot copy failed" >&2
                rm -rf "$dir"
                return 1
            }
    fi
    printf '%s' "$dir"
}

restore_update_backup() {
    local dir="$1"
    if [ -z "$dir" ] || [ ! -d "$dir" ]; then
        echo "restore_update_backup: no such snapshot dir: $dir" >&2
        return 1
    fi
    if command -v rsync >/dev/null 2>&1; then
        # --delete removes files the failed update added that the
        # snapshot never had; updates/ and backups/ are excluded, so
        # staged tarballs and other snapshots are never deleted.
        rsync -a --delete --exclude=updates --exclude=backups \
            "$dir"/ "$INSTALL_DIR"/ || {
                echo "restore_update_backup: rsync restore failed" >&2
                return 1
            }
    else
        # tar fallback: copies the snapshot over the tree but cannot
        # delete files the failed update added (no --delete equivalent).
        (cd "$dir" && tar -cf - .) | (cd "$INSTALL_DIR" && tar -xf -) || {
            echo "restore_update_backup: tar restore failed" >&2
            return 1
        }
    fi
}

prune_update_backups() {
    local root keep
    root="$(update_backup_root)"
    keep="${UPDATE_BACKUP_KEEP:-3}"
    [ -d "$root" ] || return 0
    # Newest first (mtime); skip the newest $keep, delete the rest.
    # `ls -dt` on an empty dir prints nothing, so this is a no-op
    # when there is nothing to prune.
    ls -dt "$root"/*/ 2>/dev/null | tail -n +"$((keep + 1))" |
        while IFS= read -r old; do
            rm -rf "$old"
        done
}
