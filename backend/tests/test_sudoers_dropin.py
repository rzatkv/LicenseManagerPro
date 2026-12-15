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
    # for both /bin/bash and /usr/bin/bash — see below) + 2 WAF specs
    # (systemctl "reload nginx", nginx "-t" — see below) + 5 Cron
    # specs (4 pinned crontab read/write + the runner "*" — see
    # test_cron_entries below) + 2 pinned-helper specs (ftp_helper.py
    # and ssl_helper.py "*", FTP/SSL pages — same pattern as the cron
    # runner; granting pure-pw/certbot directly would be
    # root-equivalent).
    assert len(_sudoers_arg_specs()) == 59


def test_waf_nginx_entries():
    # WAF config apply (2026-12-14): the backend writes candidate
    # waf-http.conf / waf-server.conf, validates with exactly
    # `sudo -n nginx -t`, then `sudo -n systemctl reload nginx`.
    # Both grants pin exact arguments — no wildcard anywhere — so
    # no other nginx/systemctl invocation is granted (in particular
    # not `nginx -s reload` or a bare `nginx`).
    specs = _sudoers_arg_specs()
    assert "reload nginx" in specs
    assert "-t" in specs
    for spec in ("reload nginx", "-t"):
        assert "*" not in spec
    text = INSTALL_SH.read_text(encoding="utf-8")
    start = text.index("render_sudoers_dropin()")
    end = text.index("\n}\n", start)
    body = text[start:end]
    # nginx path resolved at install time like every other binary,
    # with the same absent-binary skip handling.
    assert 'nginx_bin="$(command -v nginx' in body
    assert 'SUDOERS_SKIPPED="$SUDOERS_SKIPPED nginx"' in body
    assert 'NOPASSWD: %s %s\\n\' "$SERVICE_USER" "$nginx_bin" "$args"' in body
    # The backend resolves nginx via PATH with a /usr/sbin/nginx
    # fallback, and sudo implementations differ on path
    # canonicalization — the fallback spelling is emitted too when
    # it exists and differs (same reasoning as the bash entries).
    assert "NOPASSWD: /usr/sbin/nginx %s" in body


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


def test_cron_entries():
    # Cron round: the backend syncs its marked block in root's and
    # lmp's crontab (`crontab -u <user> -l` read, `crontab -u
    # <user> -` write on stdin) and Execute now spawns root tasks
    # via `sudo -n <venv python> <install>/backend/cron_runner.py
    # <id> manual`. The crontab arguments are pinned exactly (no
    # wildcard: no `crontab -r`, no other user); the runner entry
    # pins interpreter + script path with the task id as the sole
    # final wildcard argument (sudo-rs grammar).
    specs = _sudoers_arg_specs()
    for spec in ("-u root -l", "-u root -",
                 "-u $SERVICE_USER -l", "-u $SERVICE_USER -"):
        assert spec in specs, f"missing cron sudoers entry: {spec!r}"
        assert "*" not in spec
    assert "*" in specs  # the runner task-id wildcard, counted above
    text = INSTALL_SH.read_text(encoding="utf-8")
    start = text.index("render_sudoers_dropin()")
    end = text.index("\n}\n", start)
    body = text[start:end]
    # crontab path resolved at install time like every other binary,
    # with the same absent-binary skip handling.
    assert 'crontab_bin="$(command -v crontab' in body
    assert 'SUDOERS_SKIPPED="$SUDOERS_SKIPPED crontab"' in body
    assert 'NOPASSWD: %s %s\\n\' "$SERVICE_USER" "$crontab_bin" "$args"' in body
    # Runner entry pins the venv interpreter + runner path under the
    # install dir (the backend resolves the same paths).
    assert (
        "NOPASSWD: %s/backend/venv/bin/python "
        "%s/backend/cron_runner.py %s" in body
    )
    # The backend side of the contract stays in lockstep: exact
    # crontab argv, sudo -n runner spawn for root tasks.
    cron_py = (REPO_ROOT / "backend" / "services" / "cron.py").read_text(
        encoding="utf-8"
    )
    assert '["crontab", "-u", user, "-l"]' in cron_py
    assert '["crontab", "-u", user, "-"]' in cron_py
    assert 'argv = ["sudo", "-n", *argv]' in cron_py
    # Installer creates the runner log dir and ensures the cron
    # service (best effort) before rendering the drop-in, so a
    # fresh host without cron still gets the crontab entries.
    assert "ensure_cron_runtime" in text
    assert 'mkdir -p "$INSTALL_DIR/cron/logs"' in text
    assert text.index("ensure_cron_runtime\n") < text.index(
        "install_sudoers_dropin\n"
    )
