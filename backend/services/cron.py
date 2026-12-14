"""Cron service (aaPanel-style Cron page round).

Tasks live in the ``cron_tasks`` table; the REAL schedule is the
system crontab. After every mutation the backend rewrites a marked
block in root's and lmp's crontab from the enabled DB tasks (root
tasks -> root's crontab, lmp tasks -> lmp's), preserving every
foreign line outside the block byte-for-byte:

    # BEGIN LicenseManagerPro Cron
    <expr> <venv python> <install>/backend/cron_runner.py <id> # lmp-cron-<id>
    # END LicenseManagerPro Cron

Reads/writes go through services.command_runner with ``sudo -n``
(the installer grants exactly ``crontab -u root -l`` / ``-u root -``
/ ``-u lmp -l`` / ``-u lmp -`` plus the runner line for Execute
now). A sync failure (no sudo/crontab on a dev box, missing
drop-in) never breaks CRUD: the mutation response carries
``crontab_synced: false`` + ``crontab_error`` and the failure is
logged.

Paths resolve from the install layout like services.geoip.waf_dir
(this file is <install>/backend/services/cron.py), with env
overrides for tests/dev: LMP_INSTALL_DIR, LMP_CRON_RUNNER,
LMP_CRON_PYTHON, LMP_CRON_LOG_DIR.

Schedule times are server LOCAL time (that is what crontab uses);
``next_run_at`` is computed here in local time and serialized with
its UTC offset, while stored datetimes (created_at, last_run_at,
log timestamps) are naive UTC and serialized with ``+00:00``.
"""
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

from sqlalchemy.orm import Session

from models import CronLog, CronScript, CronTask
from services.command_runner import CommandError, run_command

logger = logging.getLogger(__name__)

TASK_TYPES = (
    "shell",
    "backup_database",
    "backup_directory",
    "access_url",
    "cut_log",
)
CYCLE_KINDS = ("minutes", "hourly", "daily", "weekly", "monthly")
EXECUTE_USERS = ("root", "lmp")

MAX_NAME_LENGTH = 120
MAX_SCRIPT_LENGTH = 200_000
MAX_URL_LENGTH = 2048
MAX_USER_AGENT_LENGTH = 512
MAX_PATH_LENGTH = 1024
MAX_EXCLUSIONS = 100
MAX_EXCLUSION_LENGTH = 512
MIN_KEEP_COUNT = 1
MAX_KEEP_COUNT = 365
DEFAULT_KEEP_COUNT = 7
MAX_LOG_ROWS = 100

CRONTAB_BEGIN = "# BEGIN LicenseManagerPro Cron"
CRONTAB_END = "# END LicenseManagerPro Cron"

# Cycle field -> (min, max) for each kind. Fields a kind does not
# use are stored NULL and serialized null.
_CYCLE_FIELDS = {
    "minutes": {"interval": (1, 59)},
    "hourly": {"minute": (0, 59)},
    "daily": {"hour": (0, 23), "minute": (0, 59)},
    "weekly": {"day_of_week": (0, 6), "hour": (0, 23), "minute": (0, 59)},
    "monthly": {"day_of_month": (1, 31), "hour": (0, 23), "minute": (0, 59)},
}
_CYCLE_KEYS = ("interval", "minute", "hour", "day_of_week", "day_of_month")


class CronValidationError(ValueError):
    """A task/script payload failed validation (router maps to 400)."""


class CronExecuteError(RuntimeError):
    """Execute-now could not start the runner (router maps to 503)."""


# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

def install_dir() -> Path:
    override = os.environ.get("LMP_INSTALL_DIR")
    if override:
        return Path(override)
    return Path(__file__).resolve().parents[2]


def runner_path() -> Path:
    override = os.environ.get("LMP_CRON_RUNNER")
    if override:
        return Path(override)
    return install_dir() / "backend" / "cron_runner.py"


def python_path() -> Path:
    """The interpreter crontab lines and Execute now invoke.

    On an installed server this is the backend venv python (the
    sudoers runner grant pins exactly that path). When the venv
    does not exist (dev checkout) fall back to the running
    interpreter so crontab lines stay runnable; a root Execute now
    then simply will not match the sudoers grant and reports 503.
    """
    override = os.environ.get("LMP_CRON_PYTHON")
    if override:
        return Path(override)
    venv_python = install_dir() / "backend" / "venv" / "bin" / "python"
    if venv_python.exists():
        return venv_python
    return Path(sys.executable)


def cron_log_dir() -> Path:
    override = os.environ.get("LMP_CRON_LOG_DIR")
    if override:
        return Path(override)
    return install_dir() / "cron" / "logs"


def default_backup_dir() -> str:
    return str(install_dir() / "backups" / "cron")


# ---------------------------------------------------------------------------
# Dangerous-command warnings
# ---------------------------------------------------------------------------

# (pattern, label). Mutations are main-admin-only and the main admin
# already has a root web terminal, so these never block him: they
# come back as response "warnings". The validator exists so the
# panel can surface the risk, and so a future non-main-admin
# mutation path can block with 400 (see routers/cron.py).
# (?<![\w-]) / (?![\w-]) instead of \b so hyphenated words like
# "shutdown-scheduled" or "reboot-required" do not false-positive,
# while /sbin/reboot and "sudo reboot" still match.
_DANGEROUS_PATTERNS = (
    (r"(?<![\w-])shutdown(?![\w-])", "shutdown"),
    (r"(?<![\w-])(?:tel)?init\s+[06](?![\w-])", "init 0/6"),
    (r"(?<![\w-])mkfs(?:\.[a-z0-9]+)?(?![\w-])", "mkfs"),
    (r"(?<![\w-])passwd(?![\w-])", "passwd"),
    (r"(?<![\w-])chpasswd(?![\w-])", "chpasswd"),
    (r"(?<![\w-])reboot(?![\w-])", "reboot"),
    (r"(?<![\w-])halt(?![\w-])", "halt"),
    (r"(?<![\w-])poweroff(?![\w-])", "poweroff"),
    (r"\bdd\b[^|;&\n]*\bof=/dev/", "dd of=/dev/*"),
    (
        r"\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+"
        r"(?:--no-preserve-root\s+)?/(?:\*|\s|$|;|&|\|)",
        "rm -rf /",
    ),
    (r"--no-preserve-root\b", "--no-preserve-root"),
)


def dangerous_command_warnings(script: str | None) -> list[str]:
    """Human-readable warnings for destructive shell commands."""
    if not script:
        return []
    warnings = []
    for pattern, label in _DANGEROUS_PATTERNS:
        if re.search(pattern, script):
            warnings.append(
                f"Dangerous command detected: {label}. "
                "This task will run it on schedule as the execute user."
            )
    return warnings


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def _require_int(value, field: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise CronValidationError(f"{field} must be an integer")
    if not low <= value <= high:
        raise CronValidationError(f"{field} must be between {low} and {high}")
    return value


def _clean_name(value) -> str:
    if not isinstance(value, str) or not value.strip():
        raise CronValidationError("name is required")
    name = value.strip()
    if len(name) > MAX_NAME_LENGTH:
        raise CronValidationError(
            f"name must be at most {MAX_NAME_LENGTH} characters"
        )
    return name


def _clean_absolute_path(value, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise CronValidationError(f"{field} is required")
    path = value.strip()
    if len(path) > MAX_PATH_LENGTH:
        raise CronValidationError(
            f"{field} must be at most {MAX_PATH_LENGTH} characters"
        )
    if "\x00" in path or "\n" in path or "\r" in path:
        raise CronValidationError(f"{field} contains invalid characters")
    if not path.startswith("/"):
        raise CronValidationError(f"{field} must be an absolute path")
    return path


def validate_cycle(raw) -> dict:
    """Validate a cycle dict; returns all five fields (unused = None)."""
    if not isinstance(raw, dict):
        raise CronValidationError("cycle is required")
    kind = raw.get("kind")
    if kind not in CYCLE_KINDS:
        raise CronValidationError(
            f"cycle.kind must be one of: {', '.join(CYCLE_KINDS)}"
        )
    cycle = {"kind": kind}
    for key in _CYCLE_KEYS:
        cycle[key] = None
    for key, (low, high) in _CYCLE_FIELDS[kind].items():
        if raw.get(key) is None:
            raise CronValidationError(f"cycle.{key} is required for {kind}")
        cycle[key] = _require_int(raw[key], f"cycle.{key}", low, high)
    return cycle


def validate_task_payload(body, base: dict | None = None) -> dict:
    """Validate a create/update payload into CronTask column values.

    ``base`` (the current task as an input-shaped dict) is merged
    under ``body`` for updates, so a partial PUT keeps the fields
    it does not send. Type-irrelevant fields are nulled, so
    switching a task's type never leaves stale settings behind.
    """
    if not isinstance(body, dict):
        raise CronValidationError("request body must be an object")
    merged = dict(base or {})
    for key, value in body.items():
        if key == "cycle" and isinstance(value, dict) and isinstance(
            merged.get("cycle"), dict
        ):
            merged["cycle"] = {**merged["cycle"], **value}
        else:
            merged[key] = value

    task_type = merged.get("type")
    if task_type not in TASK_TYPES:
        raise CronValidationError(
            f"type must be one of: {', '.join(TASK_TYPES)}"
        )
    enabled = merged.get("enabled", True)
    if not isinstance(enabled, bool):
        raise CronValidationError("enabled must be a boolean")
    execute_user = merged.get("execute_user", "lmp")
    if execute_user not in EXECUTE_USERS:
        raise CronValidationError("execute_user must be root or lmp")
    cycle = validate_cycle(merged.get("cycle"))
    if merged.get("exclusions") is not None and not isinstance(
        merged["exclusions"], (list, str)
    ):
        raise CronValidationError(
            "exclusions must be a list or a comma/newline-separated string"
        )

    cleaned = {
        "name": _clean_name(merged.get("name")),
        "type": task_type,
        "enabled": enabled,
        "cycle_kind": cycle["kind"],
        "cycle_interval": cycle["interval"],
        "cycle_minute": cycle["minute"],
        "cycle_hour": cycle["hour"],
        "cycle_day_of_week": cycle["day_of_week"],
        "cycle_day_of_month": cycle["day_of_month"],
        "execute_user": execute_user,
        "script": None,
        "url": None,
        "user_agent": None,
        "backup_dir": None,
        "keep_count": None,
        "source_path": None,
        "exclusions": None,
    }

    if task_type == "shell":
        script = merged.get("script")
        if not isinstance(script, str) or not script.strip():
            raise CronValidationError("script is required for shell tasks")
        if len(script) > MAX_SCRIPT_LENGTH:
            raise CronValidationError(
                f"script must be at most {MAX_SCRIPT_LENGTH} characters"
            )
        cleaned["script"] = script
    elif task_type == "access_url":
        url = merged.get("url")
        if not isinstance(url, str) or not url.strip():
            raise CronValidationError("url is required for access_url tasks")
        url = url.strip()
        if len(url) > MAX_URL_LENGTH or any(c.isspace() for c in url):
            raise CronValidationError("url is invalid")
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise CronValidationError("url must be an http:// or https:// URL")
        cleaned["url"] = url
        user_agent = merged.get("user_agent")
        if user_agent is not None:
            if not isinstance(user_agent, str):
                raise CronValidationError("user_agent must be a string")
            user_agent = user_agent.strip() or None
            if user_agent and (
                len(user_agent) > MAX_USER_AGENT_LENGTH
                or "\n" in user_agent
                or "\r" in user_agent
            ):
                raise CronValidationError("user_agent is invalid")
        cleaned["user_agent"] = user_agent
    else:
        # backup_database / backup_directory / cut_log
        if task_type in ("backup_directory", "cut_log"):
            cleaned["source_path"] = _clean_absolute_path(
                merged.get("source_path"), "source_path"
            )
        backup_dir = merged.get("backup_dir")
        if backup_dir is None or (
            isinstance(backup_dir, str) and not backup_dir.strip()
        ):
            # Backups default to <install>/backups/cron; cut_log
            # defaults to rotating beside the source file (NULL).
            cleaned["backup_dir"] = (
                None if task_type == "cut_log" else default_backup_dir()
            )
        else:
            cleaned["backup_dir"] = _clean_absolute_path(
                backup_dir, "backup_dir"
            )
        keep_count = merged.get("keep_count", DEFAULT_KEEP_COUNT)
        cleaned["keep_count"] = _require_int(
            keep_count, "keep_count", MIN_KEEP_COUNT, MAX_KEEP_COUNT
        )
        if task_type == "backup_directory":
            # The panel sends exclusions as one comma/newline
            # separated string (aaPanel style); a JSON list is
            # accepted too. Stored as a JSON list, serialized back
            # as a newline-joined string (see serialize_task).
            raw_exclusions = merged.get("exclusions") or []
            if isinstance(raw_exclusions, str):
                exclusions = [
                    part
                    for chunk in raw_exclusions.splitlines()
                    for part in chunk.split(",")
                ]
            else:
                exclusions = raw_exclusions
            exclusions = [
                entry.strip() if isinstance(entry, str) else entry
                for entry in exclusions
            ]
            exclusions = [entry for entry in exclusions if entry != ""]
            if len(exclusions) > MAX_EXCLUSIONS:
                raise CronValidationError(
                    f"exclusions must have at most {MAX_EXCLUSIONS} entries"
                )
            cleaned_exclusions = []
            for entry in exclusions:
                if not isinstance(entry, str) or not entry.strip():
                    raise CronValidationError(
                        "each exclusion must be a non-empty string"
                    )
                entry = entry.strip()
                if (
                    len(entry) > MAX_EXCLUSION_LENGTH
                    or "\x00" in entry
                    or "\n" in entry
                    or entry.startswith("/")
                    or ".." in Path(entry).parts
                ):
                    raise CronValidationError(
                        f"invalid exclusion (relative path expected): {entry}"
                    )
                cleaned_exclusions.append(entry)
            cleaned["exclusions"] = json.dumps(cleaned_exclusions)
    return cleaned


def validate_script_payload(body, base: dict | None = None) -> dict:
    if not isinstance(body, dict):
        raise CronValidationError("request body must be an object")
    merged = {**(base or {}), **body}
    content = merged.get("content")
    if not isinstance(content, str) or not content.strip():
        raise CronValidationError("content is required")
    if len(content) > MAX_SCRIPT_LENGTH:
        raise CronValidationError(
            f"content must be at most {MAX_SCRIPT_LENGTH} characters"
        )
    description = merged.get("description")
    if description is not None:
        if not isinstance(description, str):
            raise CronValidationError("description must be a string")
        description = description.strip() or None
        if description and len(description) > 500:
            raise CronValidationError(
                "description must be at most 500 characters"
            )
    return {
        "name": _clean_name(merged.get("name")),
        "description": description,
        "content": content,
    }


def task_warnings(cleaned: dict) -> list[str]:
    warnings = []
    if cleaned.get("type") == "shell":
        warnings.extend(dangerous_command_warnings(cleaned.get("script")))
    if cleaned.get("type") == "backup_directory" and cleaned.get(
        "source_path"
    ) == "/":
        warnings.append(
            "source_path is the filesystem root (/): the backup will "
            "archive the whole system."
        )
    return warnings


# ---------------------------------------------------------------------------
# Schedule: cycle -> crontab expression + next run (server local time)
# ---------------------------------------------------------------------------

def cycle_of(task: CronTask) -> dict:
    return {
        "kind": task.cycle_kind,
        "interval": task.cycle_interval,
        "minute": task.cycle_minute,
        "hour": task.cycle_hour,
        "day_of_week": task.cycle_day_of_week,
        "day_of_month": task.cycle_day_of_month,
    }


def cycle_expression(cycle: dict) -> str:
    kind = cycle["kind"]
    if kind == "minutes":
        return f"*/{cycle['interval']} * * * *"
    if kind == "hourly":
        return f"{cycle['minute']} * * * *"
    if kind == "daily":
        return f"{cycle['minute']} {cycle['hour']} * * *"
    if kind == "weekly":
        return (
            f"{cycle['minute']} {cycle['hour']} * * {cycle['day_of_week']}"
        )
    if kind == "monthly":
        return (
            f"{cycle['minute']} {cycle['hour']} {cycle['day_of_month']} * *"
        )
    raise CronValidationError(f"unknown cycle kind: {kind}")


def _cron_day_of_week(day) -> int:
    """Python weekday() is Mon=0..Sun=6; cron is Sun=0..Sat=6."""
    return (day.weekday() + 1) % 7


def next_run_at(cycle: dict, now: datetime | None = None) -> datetime:
    """Next fire time strictly after ``now`` (aware, local time).

    Monthly day 31 skips short months exactly like cron (no Feb 31,
    so the next run is Mar 31).
    """
    if now is None:
        now = datetime.now().astimezone()
    kind = cycle["kind"]
    if kind == "minutes":
        interval = cycle["interval"]
        candidate = now.replace(second=0, microsecond=0) + timedelta(
            minutes=1
        )
        # */N fires when minute % N == 0; at most 59 steps.
        while candidate.minute % interval != 0:
            candidate += timedelta(minutes=1)
        return candidate
    if kind == "hourly":
        candidate = now.replace(
            minute=cycle["minute"], second=0, microsecond=0
        )
        if candidate <= now:
            candidate += timedelta(hours=1)
        return candidate
    # daily / weekly / monthly: walk days (monthly-31 needs up to
    # ~2 months; 800 days is a generous bound).
    for offset in range(800):
        day = now.date() + timedelta(days=offset)
        if kind == "weekly" and _cron_day_of_week(day) != cycle["day_of_week"]:
            continue
        if kind == "monthly" and day.day != cycle["day_of_month"]:
            continue
        candidate = datetime(
            day.year,
            day.month,
            day.day,
            cycle["hour"],
            cycle["minute"],
            tzinfo=now.tzinfo,
        )
        if candidate > now:
            return candidate
    raise CronValidationError(f"no next run found for cycle {cycle!r}")


# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------

def _utc_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat()


def serialize_task(task: CronTask, now: datetime | None = None) -> dict:
    cycle = cycle_of(task)
    return {
        "id": task.id,
        "name": task.name,
        "type": task.type,
        "enabled": bool(task.enabled),
        "cycle": cycle,
        "execute_user": task.execute_user,
        "script": task.script,
        "url": task.url,
        "user_agent": task.user_agent,
        "backup_dir": task.backup_dir,
        "keep_count": task.keep_count,
        "source_path": task.source_path,
        # Newline-joined string (the panel's textarea shape) or
        # null when the task has no exclusions.
        "exclusions": (
            "\n".join(json.loads(task.exclusions))
            if task.exclusions and json.loads(task.exclusions)
            else None
        ),
        "last_run_at": _utc_iso(task.last_run_at),
        "last_status": task.last_status,
        "next_run_at": (
            next_run_at(cycle, now).isoformat() if task.enabled else None
        ),
        "created_at": _utc_iso(task.created_at),
    }


def task_input_shape(task: CronTask) -> dict:
    """The task as a create/update payload (PUT merge base)."""
    shape = serialize_task(task)
    for key in ("id", "last_run_at", "last_status", "next_run_at",
                "created_at"):
        shape.pop(key, None)
    return shape


def serialize_script(script: CronScript) -> dict:
    return {
        "id": script.id,
        "name": script.name,
        "description": script.description,
        "content": script.content,
        "created_at": _utc_iso(script.created_at),
    }


def serialize_log(log: CronLog) -> dict:
    return {
        "id": log.id,
        "started_at": _utc_iso(log.started_at),
        "finished_at": _utc_iso(log.finished_at),
        "duration_seconds": log.duration_seconds,
        "exit_code": log.exit_code,
        "status": log.status,
        "trigger": log.trigger,
        "output_tail": log.output_tail,
    }


# ---------------------------------------------------------------------------
# System crontab sync
# ---------------------------------------------------------------------------

def crontab_line(task: CronTask) -> str:
    return (
        f"{cycle_expression(cycle_of(task))} {python_path()} "
        f"{runner_path()} {task.id} # lmp-cron-{task.id}"
    )


def merge_crontab(existing: str, lines: list[str]) -> str:
    """Replace the marked block in ``existing`` with ``lines``.

    Foreign lines outside the block are preserved byte-for-byte
    (including a missing trailing newline when no block is added).
    An empty ``lines`` removes the block entirely. A BEGIN marker
    with no END (truncated block) is treated as ours to the end of
    file, so a half-written block can never duplicate.
    """
    foreign = []
    in_block = False
    for raw_line in existing.splitlines(keepends=True):
        stripped = raw_line.strip()
        if stripped == CRONTAB_BEGIN:
            in_block = True
            continue
        if stripped == CRONTAB_END and in_block:
            in_block = False
            continue
        if not in_block:
            foreign.append(raw_line)
    merged = "".join(foreign)
    if not lines:
        return merged
    if merged and not merged.endswith("\n"):
        merged += "\n"
    block = [CRONTAB_BEGIN, *lines, CRONTAB_END]
    return merged + "\n".join(block) + "\n"


def _read_crontab(user: str, runner) -> str:
    try:
        proc = runner(["crontab", "-u", user, "-l"], sudo=True)
    except CommandError as exc:
        text = f"{exc} {getattr(exc, 'stderr', '')}".lower()
        if "no crontab for" in text:
            return ""
        raise
    return proc.stdout or ""


def sync_crontabs(db: Session, runner=None) -> dict:
    """Rewrite both users' marked blocks from the enabled tasks.

    Returns {"ok": bool, "error": str | None}; never raises — a
    sync failure is reported, logged, and leaves the DB change in
    place (the next successful mutation re-syncs everything).
    """
    runner = runner or run_command
    errors = []
    for user in EXECUTE_USERS:
        try:
            tasks = (
                db.query(CronTask)
                .filter(
                    CronTask.enabled.is_(True),
                    CronTask.execute_user == user,
                )
                .order_by(CronTask.id)
                .all()
            )
            lines = [crontab_line(task) for task in tasks]
            existing = _read_crontab(user, runner)
            merged = merge_crontab(existing, lines)
            if merged != existing:
                runner(
                    ["crontab", "-u", user, "-"],
                    sudo=True,
                    input_text=merged,
                )
        except Exception as exc:  # noqa: BLE001 - sync must not break CRUD
            logger.warning("Cron crontab sync failed for %s: %s", user, exc)
            errors.append(f"{user}: {exc}")
    return {"ok": not errors, "error": "; ".join(errors) or None}


# ---------------------------------------------------------------------------
# Execute now
# ---------------------------------------------------------------------------

# Injectable for tests (fake Popen).
_popen = subprocess.Popen


def execute_task(task: CronTask) -> None:
    """Spawn the runner detached for one manual run.

    Root tasks go through ``sudo -n`` (the installer's runner
    grant); lmp tasks run directly. A runner that dies inside the
    grace window (sudo refusal, missing interpreter, DB error)
    raises CronExecuteError so the API answers a clear 503 instead
    of claiming the task started. The runner itself exits 0 once
    a run is recorded, even when the task's own command failed.
    """
    argv = [str(python_path()), str(runner_path()), str(task.id), "manual"]
    if task.execute_user == "root":
        if shutil.which("sudo") is None:
            raise CronExecuteError(
                "sudo is not available on this server, so root cron "
                "tasks cannot be executed from the panel"
            )
        argv = ["sudo", "-n", *argv]
    err_file = tempfile.NamedTemporaryFile(
        mode="w+b", prefix="lmp-cron-exec-", delete=False
    )
    try:
        try:
            proc = _popen(
                argv,
                stdout=subprocess.DEVNULL,
                stderr=err_file,
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError as exc:
            raise CronExecuteError(
                f"could not start the cron runner: {exc}"
            ) from exc
        deadline = time.monotonic() + 0.5
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            time.sleep(0.05)
        if proc.poll() is not None and proc.returncode != 0:
            err_file.seek(0)
            tail = err_file.read().decode("utf-8", "replace").strip()
            detail = tail[-300:] if tail else f"exit code {proc.returncode}"
            if task.execute_user == "root":
                raise CronExecuteError(
                    "could not execute the task as root via sudo "
                    f"(is the sudoers drop-in installed?): {detail}"
                )
            raise CronExecuteError(
                f"the cron runner failed to start: {detail}"
            )
    finally:
        err_file.close()
        try:
            os.unlink(err_file.name)
        except OSError:
            pass


def sync_crontabs_on_startup() -> dict | None:
    """Best-effort crontab re-sync at app startup.

    After a repair/reinstall the DB tasks survive but the marked
    crontab block may be stale or missing (new sudoers drop-in,
    recreated users); re-syncing on boot heals that without
    waiting for the next panel mutation. Guarded off under pytest
    and via LMP_DISABLE_CRON_SYNC=1, like the monitor/WAF workers;
    never raises.
    """
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    if os.environ.get("LMP_DISABLE_CRON_SYNC") == "1":
        return None
    try:
        from database import SessionLocal

        db = SessionLocal()
        try:
            result = sync_crontabs(db)
        finally:
            db.close()
        if not result["ok"]:
            logger.warning(
                "Cron crontab startup sync failed: %s", result["error"]
            )
        return result
    except Exception:  # noqa: BLE001 - must never crash the app
        logger.exception("Cron crontab startup sync failed")
        return None
