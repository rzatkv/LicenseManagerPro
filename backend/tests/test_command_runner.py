"""command_runner tests: the opt-in sudo mode.

* ``sudo=True`` runs ``["sudo", "-n", <binary>, <args...>]`` — explicit
  list, no shell, same timeout and error mapping.
* The ``shutil.which`` check looks up the real binary, never ``"sudo"``.
* sudo's own refusals ("a password is required" / "not allowed to
  execute") map to NotPrivilegedError, never success.
* ``sudo=False`` (default) keeps the old behaviour exactly.
"""
from types import SimpleNamespace

import pytest

from services import command_runner
from services.command_runner import (
    CommandError,
    CommandNotFoundError,
    NotPrivilegedError,
    run_command,
    run_privileged_command,
)


class _Recorder:
    """Fake subprocess.run: records argv, returns a canned result."""

    def __init__(self, returncode=0, stdout="", stderr=""):
        self.argv = None
        self.kwargs = None
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr

    def __call__(self, argv, **kwargs):
        self.argv = list(argv)
        self.kwargs = kwargs
        return SimpleNamespace(returncode=self.returncode,
                               stdout=self.stdout, stderr=self.stderr)


def _patch(monkeypatch, recorder, which=None):
    monkeypatch.setattr(command_runner.subprocess, "run", recorder)
    if which is not None:
        monkeypatch.setattr(command_runner.shutil, "which", which)
    else:
        monkeypatch.setattr(command_runner.shutil, "which",
                            lambda binary: f"/usr/bin/{binary}")


def test_sudo_prefixes_argv(monkeypatch):
    recorder = _Recorder(stdout="Status: active\n")
    _patch(monkeypatch, recorder)
    proc = run_command(["ufw", "status"], sudo=True)
    assert recorder.argv == ["sudo", "-n", "ufw", "status"]
    assert recorder.kwargs["timeout"] == 10
    assert proc.stdout == "Status: active\n"


def test_sudo_uses_same_timeout(monkeypatch):
    recorder = _Recorder(stdout="")
    _patch(monkeypatch, recorder)
    run_command(["ip", "-json", "address", "show"], timeout=3, sudo=True)
    assert recorder.argv == ["sudo", "-n", "ip", "-json", "address", "show"]
    assert recorder.kwargs["timeout"] == 3


def test_no_sudo_by_default(monkeypatch):
    recorder = _Recorder(stdout="ok\n")
    _patch(monkeypatch, recorder)
    run_command(["ufw", "status"])
    assert recorder.argv == ["ufw", "status"]


def test_which_checks_real_binary_not_sudo(monkeypatch):
    # sudo exists but ufw does not: must be CommandNotFoundError for ufw.
    recorder = _Recorder()
    _patch(monkeypatch, recorder,
           which=lambda binary: "/usr/bin/sudo" if binary == "sudo" else None)
    with pytest.raises(CommandNotFoundError) as excinfo:
        run_command(["ufw", "status"], sudo=True)
    assert "ufw" in str(excinfo.value)
    assert recorder.argv is None  # never executed


def test_sudo_password_required_is_not_privileged(monkeypatch):
    recorder = _Recorder(returncode=1, stderr="sudo: a password is required\n")
    _patch(monkeypatch, recorder)
    with pytest.raises(NotPrivilegedError):
        run_command(["ufw", "status"], sudo=True)
    assert recorder.argv == ["sudo", "-n", "ufw", "status"]


def test_sudo_not_allowed_is_not_privileged(monkeypatch):
    recorder = _Recorder(
        returncode=1,
        stderr="sudo: user lmp is not allowed to execute "
               "'/usr/sbin/ufw status' as root\n")
    _patch(monkeypatch, recorder)
    with pytest.raises(NotPrivilegedError):
        run_command(["ufw", "status"], sudo=True)


def test_other_sudo_failure_stays_command_error(monkeypatch):
    recorder = _Recorder(returncode=1, stderr="ERROR: something else\n")
    _patch(monkeypatch, recorder)
    with pytest.raises(CommandError):
        run_command(["ufw", "status"], sudo=True)


def test_run_privileged_command_wrapper(monkeypatch):
    recorder = _Recorder(stdout="")
    _patch(monkeypatch, recorder)
    run_privileged_command(["nft", "-j", "list", "ruleset"])
    assert recorder.argv == ["sudo", "-n", "nft", "-j", "list", "ruleset"]


def test_unprivileged_permission_error_still_maps(monkeypatch):
    recorder = _Recorder(returncode=1, stderr="Operation not permitted\n")
    _patch(monkeypatch, recorder)
    with pytest.raises(NotPrivilegedError):
        run_command(["iptables", "-S"])
