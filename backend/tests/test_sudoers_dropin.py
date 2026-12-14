"""Sudoers drop-in grammar tests (2026-12-13, sudo-rs incident).

The live repair on mrwhmcs.ir (Ubuntu 26.04, sudo-rs 0.2.13) aborted at
Step 3: visudo-rs rejected 6 generated entries. sudo-rs allows a
wildcard ONLY as a standalone final argument - never attached to other
characters ("--add-port=*" is a syntax error) and never followed by
fixed arguments ("default * incoming" is a syntax error). GNU sudo
accepts all of those forms, and the VM that validated the original
render had neither ufw nor firewall-cmd installed, so the broken
entries were never generated there.

These tests lock the grammar rule so the generator cannot regress:
every entry's wildcard, if any, is exactly the final token; entries
whose variable part sits in the middle stay enumerated; the backend
keeps passing firewall-cmd values as separate arguments.

Only the standard library is used, mirroring
test_installer_production_tree.py.
"""

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"
FIREWALL_PY = REPO_ROOT / "backend" / "services" / "firewall.py"


def _sudoers_arg_specs() -> list[str]:
    """All argument specs from render_sudoers_dropin's for-loops."""
    text = INSTALL_SH.read_text(encoding="utf-8")
    start = text.index("render_sudoers_dropin()")
    end = text.index("\n}\n", start)
    body = text[start:end]
    specs: list[str] = []
    for block in re.findall(r"for args in (.*?); do", body, re.DOTALL):
        specs.extend(re.findall(r'"([^"]+)"', block))
    return specs


def test_sudoers_entry_count_is_locked():
    # Deliberate lock: changing the allowlist must update this count
    # and re-validate the render against GNU visudo AND visudo-rs.
    # 49 firewall/network specs + 1 web-terminal spec ("-l", emitted
    # for both /bin/bash and /usr/bin/bash — see below).
    assert len(_sudoers_arg_specs()) == 50


def test_web_terminal_bash_entries():
    # The backend spawns exactly `sudo -n /bin/bash -l`. On usrmerged
    # systems /bin -> /usr/bin and sudo implementations differ on
    # path canonicalization before matching, so the generator emits
    # BOTH spellings, argument pinned to exactly "-l" (no wildcard:
    # no other bash invocation is granted).
    text = INSTALL_SH.read_text(encoding="utf-8")
    start = text.index("render_sudoers_dropin()")
    end = text.index("\n}\n", start)
    body = text[start:end]
    assert "NOPASSWD: /bin/bash %s" in body
    assert "NOPASSWD: /usr/bin/bash %s" in body
    assert "-l" in _sudoers_arg_specs()
    # The backend spawn must stay in lockstep with the grant.
    terminal_py = (
        REPO_ROOT / "backend" / "services" / "terminal.py"
    ).read_text(encoding="utf-8")
    assert '["sudo", "-n", "/bin/bash", "-l"]' in terminal_py


def test_wildcard_only_as_standalone_final_argument():
    for spec in _sudoers_arg_specs():
        if "*" not in spec:
            continue
        tokens = spec.split()
        assert tokens[-1] == "*", (
            f"wildcard must be the final argument (sudo-rs grammar): {spec!r}"
        )
        assert "*" not in " ".join(tokens[:-1]), (
            f"wildcard before the final argument (sudo-rs grammar): {spec!r}"
        )


def test_no_attached_wildcards():
    for spec in _sudoers_arg_specs():
        assert "=*" not in spec, f"attached wildcard rejected by sudo-rs: {spec!r}"


def test_middle_variable_entries_are_enumerated_exactly():
    specs = _sudoers_arg_specs()
    for expected in (
        # ufw default policies (backend POLICIES = allow/deny)
        "default allow incoming",
        "default deny incoming",
        "default allow outgoing",
        "default deny outgoing",
        # iptables chain policies (backend: INPUT/OUTPUT x ACCEPT/DROP)
        "-P INPUT ACCEPT",
        "-P INPUT DROP",
        "-P OUTPUT ACCEPT",
        "-P OUTPUT DROP",
        # firewalld zone target (backend: DROP/ACCEPT only)
        "--permanent --zone=public --set-target=DROP",
        "--permanent --zone=public --set-target=ACCEPT",
        # interface name is variable: one trailing-wildcard entry
        # covers up/down/mtu (backend validates name and action)
        "link set dev *",
    ):
        assert expected in specs, f"missing enumerated sudoers entry: {expected!r}"


def test_backend_firewall_cmd_values_are_separate_arguments():
    text = FIREWALL_PY.read_text(encoding="utf-8")
    for attached in (
        "--add-port=",
        "--remove-port=",
        "--add-rich-rule=",
        "--remove-rich-rule=",
    ):
        assert attached not in text, (
            f"backend must pass the value as a separate argument, "
            f"not {attached}<value> (sudoers entry is the space form)"
        )
    for space_form in (
        '"--add-port",',
        '"--remove-port",',
        '"--add-rich-rule",',
        '"--remove-rich-rule",',
    ):
        assert space_form in text, f"missing space-form call: {space_form}"


def test_installer_surfaces_visudo_error():
    # The original failure hid the visudo output, forcing a manual
    # diagnostic round on the live server. Keep it visible.
    text = INSTALL_SH.read_text(encoding="utf-8")
    assert 'visudo_out="$(visudo -cf' in text
