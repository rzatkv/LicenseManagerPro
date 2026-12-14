"""Installer permission tests (2026-12-14 live incident).

The first repair that ran sync_runtime_from_clone broke mrwhmcs.ir:
mktemp -d creates its directory mode 700, and `cp -a "$tmp_clone/."
"$INSTALL_DIR/"` stamps the source directory's mode onto the install
dir. The tree ended up 700 lmp:lmp, nginx (www-data) could not
traverse into frontend/out, try_files stat failed, and every static
file returned 500 (internal redirection cycle) while the API stayed
up.

These tests lock the three defences: the temp clone is chmodded 755
before the copy, Step 3 re-applies 755 to the install dir (healing an
already-broken tree on the next repair), and Step 7 keeps the path to
frontend/out traversable.

Only the standard library is used, mirroring
test_installer_production_tree.py.
"""

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"


def test_temp_clone_chmodded_before_copy():
    text = INSTALL_SH.read_text(encoding="utf-8")
    clone_at = text.index('mktemp -d /tmp/lmp-clone-XXXXXX')
    chmod_at = text.index('chmod 755 "$tmp_clone"')
    copy_at = text.index('cp -a "$tmp_clone/." "$INSTALL_DIR/"')
    assert clone_at < chmod_at < copy_at, (
        "the temp clone must be chmod 755 after mktemp and before "
        "cp -a stamps its mode onto the install dir"
    )


def test_step3_heals_install_dir_mode():
    text = INSTALL_SH.read_text(encoding="utf-8")
    assert 'chmod 755 "$INSTALL_DIR"' in text, (
        "Step 3 must re-apply 755 to the install dir so a tree "
        "already stamped 700 heals on the next repair"
    )


def test_step7_keeps_frontend_path_traversable():
    text = INSTALL_SH.read_text(encoding="utf-8")
    assert 'chmod o+x "$INSTALL_DIR" "$INSTALL_DIR/frontend"' in text, (
        "Step 7 must keep the path to frontend/out traversable "
        "for nginx, not just make out/ itself world-readable"
    )


def test_systemd_unit_allows_sudo_setuid():
    """NoNewPrivileges=true breaks the firewall/network pages.

    It sets no_new_privs, so the kernel ignores sudo's setuid bit and
    every `sudo -n` command fails even with the sudoers drop-in
    installed (live incident 2026-12-14: firewall page reported
    "permission denied" on a host where the drop-in was in place).
    The drop-in, not NNP, is the least-privilege boundary.
    """
    text = INSTALL_SH.read_text(encoding="utf-8")
    unit_at = text.index("render_systemd_unit()")
    unit = text[unit_at:text.index("\n}\n", unit_at)]
    assert "NoNewPrivileges=true" not in unit, (
        "the systemd unit must not set NoNewPrivileges=true: it "
        "disables sudo's setuid bit and breaks the firewall/network "
        "pages despite the sudoers drop-in"
    )
