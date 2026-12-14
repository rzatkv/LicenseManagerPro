#!/usr/bin/env python3
"""Cron task runner — invoked by the system crontab and Execute now.

    <venv python> <install>/backend/cron_runner.py <task_id> [manual]

The marked crontab block the panel syncs (services/cron.py) calls
this with just the task id (trigger=cron); Execute now appends
``manual`` (LMP_CRON_TRIGGER=manual works too). The runner loads
backend/.env beside itself (DATABASE_URL, DB_ADMIN_*), fetches the
task, executes it by type, writes one cron_logs row, appends to
<install>/cron/logs/task-<id>.log, and updates the task's
last_run_at/last_status.

Exit code: 0 once a run has been recorded — even when the task's
own command failed (that failure is the log row's status/exit_code).
Non-zero means the runner itself could not run/record (bad argv,
task not found, database unreachable), which is how Execute now
distinguishes a sudo refusal from a fast-failing task.

Secrets never reach argv or the log: the MySQL password is passed
to mysqldump via the MYSQL_PWD environment variable only, and
DATABASE_URL is never printed.
"""
import fnmatch
import gzip
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlparse

BACKEND_DIR = Path(__file__).resolve().parent
INSTALL_DIR = BACKEND_DIR.parent
sys.path.insert(0, str(BACKEND_DIR))

SHELL_TIMEOUT_SECONDS = 3600
URL_TIMEOUT_SECONDS = 60
OUTPUT_TAIL_BYTES = 64 * 1024
DEFAULT_USER_AGENT = "LicenseManagerPro-Cron/1.0"


def _load_env() -> None:
    env_file = Path(
        os.environ.get("LMP_CRON_ENV_FILE", BACKEND_DIR / ".env")
    )
    try:
        from dotenv import load_dotenv

        load_dotenv(env_file)
    except ImportError:  # pragma: no cover - dotenv is a dependency
        if env_file.exists():
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.partition("=")
                    os.environ.setdefault(key.strip(), value.strip())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def tail_text(text: str, cap: int = OUTPUT_TAIL_BYTES) -> str:
    """Last ``cap`` bytes of ``text`` (decoded lossily at the cut)."""
    encoded = text.encode("utf-8", "replace")
    if len(encoded) <= cap:
        return text
    return encoded[-cap:].decode("utf-8", "ignore")


def cron_log_dir() -> Path:
    override = os.environ.get("LMP_CRON_LOG_DIR")
    if override:
        return Path(override)
    install = Path(os.environ.get("LMP_INSTALL_DIR", INSTALL_DIR))
    return install / "cron" / "logs"


def _timestamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _unique_path(directory: Path, filename: str) -> Path:
    path = directory / filename
    if not path.exists():
        return path
    stem, dot, suffix = filename.partition(".")
    candidate = directory / f"{stem}-{os.getpid()}{dot}{suffix}"
    counter = 1
    while candidate.exists():
        candidate = directory / f"{stem}-{os.getpid()}-{counter}{dot}{suffix}"
        counter += 1
    return candidate


def prune_keep_count(directory, prefix: str, keep_count: int) -> list[str]:
    """Delete all but the newest ``keep_count`` files named
    ``<prefix>*`` in ``directory``; returns the deleted names.

    Only files carrying this task's own prefix are touched, so one
    task's pruning can never delete another task's backups (or
    foreign files sharing the backup directory).
    """
    directory = Path(directory)
    if keep_count is None or keep_count < 1 or not directory.is_dir():
        return []
    candidates = [
        entry
        for entry in directory.iterdir()
        if entry.is_file() and entry.name.startswith(prefix)
    ]
    candidates.sort(key=lambda entry: (entry.stat().st_mtime, entry.name))
    deleted = []
    for entry in candidates[:-keep_count] if len(candidates) > keep_count else []:
        try:
            entry.unlink()
            deleted.append(entry.name)
        except OSError:
            pass
    return deleted


def _prune_note(directory, prefix, keep_count) -> str:
    deleted = prune_keep_count(directory, prefix, keep_count)
    if deleted:
        return f"Pruned {len(deleted)} old file(s) beyond keep_count={keep_count}.\n"
    return ""


# ---------------------------------------------------------------------------
# Task executors: each returns (exit_code, output)
# ---------------------------------------------------------------------------

def run_shell(task) -> tuple[int, str]:
    try:
        proc = subprocess.run(
            ["/bin/bash", "-c", task.script or ""],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=SHELL_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired as exc:
        output = (exc.stdout or "") + (exc.stderr or "")
        return 124, output + f"\nTimed out after {SHELL_TIMEOUT_SECONDS}s.\n"
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def run_access_url(task) -> tuple[int, str]:
    request = urllib.request.Request(
        task.url,
        headers={"User-Agent": task.user_agent or DEFAULT_USER_AGENT},
        method="GET",
    )
    try:
        with urllib.request.urlopen(
            request, timeout=URL_TIMEOUT_SECONDS
        ) as response:
            body = response.read(8192).decode("utf-8", "replace")
            status = response.status
    except urllib.error.HTTPError as exc:
        body = exc.read(8192).decode("utf-8", "replace") if exc.fp else ""
        status = exc.code
    except (urllib.error.URLError, OSError, ValueError) as exc:
        return 1, f"GET {task.url} failed: {exc}\n"
    output = f"GET {task.url} -> HTTP {status}\n"
    if body:
        output += body + ("\n" if not body.endswith("\n") else "")
    return (0 if 200 <= status < 300 else 1), output


def _database_target() -> dict:
    """Panel DB connection parts from the environment.

    Prefers the DB_ADMIN_* credentials install.sh writes (the app
    user can dump its own database too, but the admin user is the
    one guaranteed to exist with dump privileges); host/port/db
    come from DATABASE_URL. The password is returned for the
    MYSQL_PWD env var only — never argv, never logged.
    """
    url = urlparse(os.environ.get("DATABASE_URL", ""))
    admin_user = os.environ.get("DB_ADMIN_USER", "")
    admin_password = os.environ.get("DB_ADMIN_PASSWORD", "")
    # The admin credentials only make sense as a pair; a lone
    # DB_ADMIN_PASSWORD must not be combined with the app user.
    if admin_user and admin_password:
        user, password = admin_user, admin_password
    else:
        user = unquote(url.username or "")
        password = unquote(url.password or "")
    sqlite_path = None
    if url.scheme.startswith("sqlite"):
        # sqlite:////abs/path -> /abs/path; sqlite:///./rel.db and
        # sqlite:///rel.db -> relative to the backend directory.
        sqlite_path = url.path
        if sqlite_path.startswith("/./"):
            sqlite_path = str(BACKEND_DIR / sqlite_path[3:])
        elif sqlite_path and not Path(sqlite_path).is_file():
            candidate = BACKEND_DIR / sqlite_path.lstrip("/")
            if candidate.is_file():
                sqlite_path = str(candidate)
    return {
        "scheme": url.scheme,
        "host": url.hostname or "localhost",
        "port": url.port or 3306,
        "user": user,
        "password": password,
        "database": url.path.lstrip("/"),
        "sqlite_path": sqlite_path,
    }


def run_backup_database(task) -> tuple[int, str]:
    backup_dir = Path(task.backup_dir)
    backup_dir.mkdir(parents=True, exist_ok=True)
    prefix = f"task-{task.id}-database-"
    target = _database_target()

    if target["scheme"].startswith("sqlite"):
        # Dev installs only (production is MySQL): gzip a copy of
        # the SQLite file so the task type still does something real.
        source = Path(target["sqlite_path"] or "")
        if not source.is_file():
            return 1, f"SQLite database file not found: {source}\n"
        destination = _unique_path(
            backup_dir, f"{prefix}{_timestamp()}.sqlite.gz"
        )
        with source.open("rb") as raw, gzip.open(destination, "wb") as zipped:
            shutil.copyfileobj(raw, zipped)
        output = f"Backed up SQLite database to {destination}\n"
        return 0, output + _prune_note(backup_dir, prefix, task.keep_count)

    if not target["database"] or not target["user"]:
        return 1, "DATABASE_URL does not name a database/user to dump.\n"
    mysqldump = shutil.which("mysqldump")
    if mysqldump is None:
        return 1, "mysqldump is not installed on this server.\n"
    destination = _unique_path(
        backup_dir, f"{prefix}{_timestamp()}.sql.gz"
    )
    argv = [
        mysqldump,
        "--single-transaction",
        "--routines",
        "--triggers",
        "-h", target["host"],
        "-P", str(target["port"]),
        "-u", target["user"],
        target["database"],
    ]
    env = dict(os.environ)
    if target["password"]:
        env["MYSQL_PWD"] = target["password"]
    with gzip.open(destination, "wb") as zipped:
        proc = subprocess.run(
            argv, stdout=zipped, stderr=subprocess.PIPE, env=env
        )
    stderr = proc.stderr.decode("utf-8", "replace")
    if proc.returncode != 0:
        destination.unlink(missing_ok=True)
        return proc.returncode, (
            f"mysqldump of {target['database']} failed "
            f"(exit {proc.returncode}).\n{stderr}"
        )
    output = (
        f"Backed up database {target['database']} to {destination} "
        f"({destination.stat().st_size} bytes).\n"
    )
    if stderr:
        output += stderr
    return 0, output + _prune_note(backup_dir, prefix, task.keep_count)


def _excluded(relative: Path, exclusions: list[str]) -> bool:
    rel = relative.as_posix()
    for pattern in exclusions:
        pattern = pattern.strip("/")
        if not pattern:
            continue
        if (
            rel == pattern
            or rel.startswith(pattern + "/")
            or fnmatch.fnmatch(rel, pattern)
            or any(fnmatch.fnmatch(part, pattern) for part in relative.parts)
        ):
            return True
    return False


def run_backup_directory(task) -> tuple[int, str]:
    source = Path(task.source_path)
    if not source.exists():
        return 1, f"source_path does not exist: {source}\n"
    backup_dir = Path(task.backup_dir)
    backup_dir.mkdir(parents=True, exist_ok=True)
    prefix = f"task-{task.id}-directory-"
    destination = _unique_path(
        backup_dir, f"{prefix}{_timestamp()}.tar.gz"
    )
    exclusions = json.loads(task.exclusions) if task.exclusions else []
    backup_resolved = backup_dir.resolve()
    source_resolved = source.resolve()
    arcname = source.name or "root"
    added = 0

    def _filter(info: tarfile.TarInfo):
        nonlocal added
        absolute = source_resolved / Path(info.name).relative_to(
            arcname
        ) if info.name != arcname else source_resolved
        # Never archive the backup directory itself when it lives
        # inside the source tree (the archive would contain itself).
        try:
            absolute.resolve().relative_to(backup_resolved)
            return None
        except ValueError:
            pass
        relative = Path(info.name).relative_to(arcname) \
            if info.name != arcname else Path(".")
        if relative != Path(".") and _excluded(relative, exclusions):
            return None
        added += 1
        return info

    try:
        with tarfile.open(destination, "w:gz") as archive:
            archive.add(source, arcname=arcname, filter=_filter)
    except (OSError, tarfile.TarError) as exc:
        destination.unlink(missing_ok=True)
        return 1, f"backup of {source} failed: {exc}\n"
    output = (
        f"Backed up {source} to {destination} "
        f"({destination.stat().st_size} bytes, {added} entries).\n"
    )
    return 0, output + _prune_note(backup_dir, prefix, task.keep_count)


def run_cut_log(task) -> tuple[int, str]:
    source = Path(task.source_path)
    if not source.is_file():
        return 1, f"source_path is not a file: {source}\n"
    target_dir = Path(task.backup_dir) if task.backup_dir else source.parent
    target_dir.mkdir(parents=True, exist_ok=True)
    prefix = f"task-{task.id}-{source.name}-"
    rotated = _unique_path(target_dir, f"{prefix}{_timestamp()}")
    # copytruncate: copy, then truncate in place so a process
    # holding the file open keeps writing to the same inode.
    shutil.copy2(source, rotated)
    with source.open("w", encoding="utf-8"):
        pass
    output = f"Rotated {source} to {rotated} and truncated the original.\n"
    return 0, output + _prune_note(target_dir, prefix, task.keep_count)


EXECUTORS = {
    "shell": run_shell,
    "backup_database": run_backup_database,
    "backup_directory": run_backup_directory,
    "access_url": run_access_url,
    "cut_log": run_cut_log,
}


def _append_log_file(task, started_at, finished_at, status, exit_code,
                     trigger, output) -> None:
    try:
        directory = cron_log_dir()
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"task-{task.id}.log"
        with path.open("a", encoding="utf-8") as handle:
            handle.write(
                f"=== {started_at.isoformat()}Z task {task.id} "
                f"({task.name}) trigger={trigger} ===\n"
            )
            handle.write(output)
            if output and not output.endswith("\n"):
                handle.write("\n")
            handle.write(
                f"=== finished {finished_at.isoformat()}Z "
                f"status={status} exit_code={exit_code} ===\n"
            )
        # Root-run and lmp-run tasks share these files; keep them
        # group-writable (installer makes the dir setgid lmp).
        try:
            os.chmod(path, 0o664)
        except OSError:
            pass
    except OSError as exc:
        print(f"warning: could not append cron log file: {exc}",
              file=sys.stderr)


def run_task(task_id: int, trigger: str) -> int:
    _load_env()
    from database import SessionLocal
    from models import CronLog, CronTask

    db = SessionLocal()
    try:
        task = db.query(CronTask).filter(CronTask.id == task_id).first()
        if task is None:
            print(f"cron task {task_id} not found", file=sys.stderr)
            return 2
        executor = EXECUTORS.get(task.type)
        started_at = _utcnow()
        started = time.monotonic()
        if executor is None:
            exit_code, output = 1, f"unknown task type: {task.type}\n"
        else:
            try:
                exit_code, output = executor(task)
            except Exception as exc:  # noqa: BLE001 - record, don't crash
                exit_code, output = 1, f"runner error: {exc}\n"
        duration = round(time.monotonic() - started, 3)
        finished_at = _utcnow()
        status = "success" if exit_code == 0 else "failed"
        db.add(
            CronLog(
                task_id=task.id,
                started_at=started_at,
                finished_at=finished_at,
                duration_seconds=duration,
                exit_code=exit_code,
                status=status,
                trigger=trigger,
                output_tail=tail_text(output),
            )
        )
        task.last_run_at = started_at
        task.last_status = status
        db.commit()
        _append_log_file(
            task, started_at, finished_at, status, exit_code, trigger, output
        )
        print(
            f"task {task.id} ({task.name}) {status} "
            f"exit_code={exit_code} duration={duration}s"
        )
        return 0
    finally:
        db.close()


def main(argv: list[str]) -> int:
    if len(argv) < 2 or not argv[1].isdigit():
        print(
            "usage: cron_runner.py <task_id> [manual|cron]",
            file=sys.stderr,
        )
        return 2
    trigger = "cron"
    if len(argv) > 2 and argv[2] in ("manual", "cron"):
        trigger = argv[2]
    elif os.environ.get("LMP_CRON_TRIGGER") in ("manual", "cron"):
        trigger = os.environ["LMP_CRON_TRIGGER"]
    return run_task(int(argv[1]), trigger)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
