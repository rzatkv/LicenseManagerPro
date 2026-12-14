"""Shared command runner for the firewall / network admin pages.

All host commands go through here so that:

* only allowlisted argv templates are ever executed (callers build the
  exact argv list; ``shell=True`` is never used),
* a short timeout bounds every call,
* permission failures are reported honestly instead of faked — the panel
  runs as user ``lmp`` (SERVICE_USER=lmp in installation/install.sh),
  NOT root, so live firewall / ``ip`` commands are run via
  ``sudo -n`` under a least-privilege sudoers drop-in (granted by the
  server owner; the panel never installs it and never handles a
  password — ``-n`` fails instead of prompting). Callers translate
  :class:`NotPrivilegedError` into HTTP 503.

The runner is a plain function so tests can inject a fake: services take
a ``runner`` callable with the same signature and default to this one.
"""
import logging
import shutil
import subprocess

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECONDS = 10


class CommandError(Exception):
    """A command failed (non-zero exit, timeout, or missing binary)."""

    def __init__(self, message: str, returncode: int | None = None,
                 stderr: str = ""):
        super().__init__(message)
        self.returncode = returncode
        self.stderr = stderr


class NotPrivilegedError(CommandError):
    """The command was refused for lack of privilege.

    Raised when the binary is missing the capability to do its job
    (permission denied / operation not permitted) — never a reason to
    report success. Mutating endpoints map this to HTTP 503.
    """


class CommandNotFoundError(CommandError):
    """The binary itself is not installed (shutil.which returned None)."""


_PERMISSION_MARKERS = (
    "permission denied",
    "operation not permitted",
    "not permitted",
    "must be root",
    "requires root",
    "you need to be root",
    # sudo -n refusals (no password prompt, no tty): the drop-in is
    # missing or does not cover this exact command.
    "a password is required",
    "not allowed to execute",
    "not allowed to run sudo",
)


def is_permission_error(stderr: str, returncode: int | None) -> bool:
    """True when the failure looks like a privilege refusal."""
    text = (stderr or "").lower()
    if any(marker in text for marker in _PERMISSION_MARKERS):
        return True
    # RTNETLINK answers: Operation not permitted (iproute2) sometimes
    # arrives with an empty stderr on some builds; exit code 1 with no
    # output from a privileged-only binary is treated as privileged-only
    # by the callers, not here.
    return False


def run_command(argv: list[str], timeout: int = DEFAULT_TIMEOUT_SECONDS,
                sudo: bool = False, input_text: str | None = None):
    """Run ``argv`` (explicit list, no shell) and return the CompletedProcess.

    With ``sudo=True`` the executed argv is ``["sudo", "-n", *argv]``:
    non-interactive sudo, so a missing drop-in fails with
    NotPrivilegedError instead of prompting for a password. The
    ``shutil.which`` check always looks up the real binary (``argv[0]``),
    never ``"sudo"``. ``input_text`` is fed to the command's stdin
    (the Cron page writes crontabs this way: ``crontab -u <user> -``).

    Raises:
        CommandNotFoundError: binary not on PATH.
        NotPrivilegedError: the command failed with a permission refusal
            (including a sudo refusal).
        CommandError: any other non-zero exit, or a timeout.
    """
    if not argv:
        raise CommandError("empty command")
    if shutil.which(argv[0]) is None:
        raise CommandNotFoundError(f"command not found: {argv[0]}")
    effective = ["sudo", "-n", *argv] if sudo else list(argv)
    try:
        proc = subprocess.run(
            effective,
            capture_output=True,
            text=True,
            timeout=timeout,
            input=input_text,
        )
    except subprocess.TimeoutExpired:
        raise CommandError(
            f"command timed out after {timeout}s: {' '.join(effective)}"
        ) from None
    except PermissionError as exc:
        raise NotPrivilegedError(f"permission denied running {argv[0]}: {exc}") from exc
    except OSError as exc:
        raise CommandError(f"could not run {argv[0]}: {exc}") from exc
    if proc.returncode != 0:
        if is_permission_error(proc.stderr, proc.returncode):
            raise NotPrivilegedError(
                f"{argv[0]} refused: permission denied",
                returncode=proc.returncode,
                stderr=proc.stderr,
            )
        raise CommandError(
            f"{argv[0]} exited {proc.returncode}: {proc.stderr.strip()[:300]}",
            returncode=proc.returncode,
            stderr=proc.stderr,
        )
    return proc


def run_privileged_command(argv: list[str],
                           timeout: int = DEFAULT_TIMEOUT_SECONDS):
    """Run ``argv`` via ``sudo -n`` (see :func:`run_command`)."""
    return run_command(argv, timeout=timeout, sudo=True)


def which(binary: str) -> str | None:
    """shutil.which wrapper (kept here so fakes can replace the module)."""
    return shutil.which(binary)
