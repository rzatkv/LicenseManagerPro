"""Self-update from GitHub releases (v2.2).

- GET /api/system/update-check: live call to the GitHub releases API,
  compared with APP_VERSION. A GitHub failure is reported, never raised.
- POST /api/system/update: downloads the latest release tarball into
  ./updates/ (staged, never overwriting live code) and verifies it is a
  gzip tarball. The actual apply is done by scripts/update.sh, which the
  backend only executes when LMP_ALLOW_SELF_UPDATE=1; otherwise the admin
  runs it by hand (the UI shows the one command).

`create_github_client` is a module-level factory so tests can monkeypatch
it with a MockTransport client instead of hitting the real GitHub API.
"""
import logging
import re
import subprocess
import tarfile
import threading
from pathlib import Path

import httpx
from sqlalchemy.orm import Session

from config import (
    APP_VERSION,
    GITHUB_API_BASE_URL,
    GITHUB_RAW_BASE_URL,
    GITHUB_REPO,
    LMP_ALLOW_SELF_UPDATE,
)
from services.github_token import github_api_headers

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parents[2]
UPDATES_DIR = REPO_ROOT / "updates"
UPDATE_SCRIPT = REPO_ROOT / "scripts" / "update.sh"

GITHUB_TIMEOUT_SECONDS = 10.0
DOWNLOAD_TIMEOUT_SECONDS = 60.0

# Audit fix D#12: a release tarball is a few MB. A compromised or
# misbehaving host must not make the updater write unbounded bytes to
# disk: the cap is checked against Content-Length up front and again
# per chunk while streaming; a partial file is deleted on abort.
MAX_TARBALL_BYTES = 512 * 1024 * 1024

# --- Latest-release cache (403 root fix, 2026-12-12) ----------------------
# Anonymous GitHub API calls are 60/hour per IP; without a cache every
# update check (and every background-job resolve) burns one. The latest
# release is cached for at most one hour (a release is a rare event),
# keyed by repo. A 403/429 (rate limit) is cached too — until
# X-RateLimit-Reset, or Retry-After, or one hour — so a limited IP
# never retry-storms. Other failures are cached briefly (5 minutes).
# Tests clear this via clear_release_cache() (conftest does it before
# every test); the cache is in-memory only, so a restart clears it.
_RELEASE_CACHE_TTL_SECONDS = 3600
_RELEASE_CACHE_ERROR_TTL_SECONDS = 300
_RELEASE_CACHE = {"repo": None, "expires_at": 0.0, "result": None}
_RELEASE_CACHE_LOCK = threading.Lock()


def clear_release_cache() -> None:
    """Drop the cached latest release (tests; never used in production
    code — the TTL handles expiry there)."""
    with _RELEASE_CACHE_LOCK:
        _RELEASE_CACHE.update({"repo": None, "expires_at": 0.0, "result": None})


def _cache_release(repo: str, result: dict, ttl_seconds: float) -> dict:
    import time as _time

    with _RELEASE_CACHE_LOCK:
        _RELEASE_CACHE.update(
            {"repo": repo, "expires_at": _time.time() + ttl_seconds, "result": dict(result)}
        )
    return dict(result)


def _cached_release(repo: str) -> dict | None:
    import time as _time

    with _RELEASE_CACHE_LOCK:
        if _RELEASE_CACHE["repo"] == repo and _time.time() < _RELEASE_CACHE["expires_at"]:
            return dict(_RELEASE_CACHE["result"])
    return None


def _rate_limit_wait_seconds(response) -> float:
    """How long to stay away from the API after a 403/429: Retry-After
    (seconds) or X-RateLimit-Reset (epoch), floored at 60s so a
    missing/garbage header still backs off. Never negative."""
    import time as _time

    now = _time.time()
    try:
        retry_after = float(response.headers.get("Retry-After") or 0)
    except (TypeError, ValueError):
        retry_after = 0
    wait = max(60.0, retry_after)
    try:
        reset = float(response.headers.get("X-RateLimit-Reset") or 0)
    except (TypeError, ValueError):
        reset = 0
    if reset > now:
        wait = max(wait, reset - now)
    return wait


def create_github_client(timeout: float = GITHUB_TIMEOUT_SECONDS) -> httpx.Client:
    # trust_env=False: same proxy-env crash as the webhook fix (v2.0) —
    # a host no_proxy entry such as bare "[::1]" makes httpx raise
    # InvalidURL at client construction.
    return httpx.Client(timeout=timeout, trust_env=False)


def parse_version(value: str) -> tuple[int, ...]:
    """'v2.1.1' -> (2, 1, 1); unparsable parts become 0."""
    clean = (value or "").strip().lstrip("vV")
    clean = re.split(r"[-+]", clean, maxsplit=1)[0]
    parts = []
    for chunk in clean.split("."):
        try:
            parts.append(int(chunk))
        except ValueError:
            parts.append(0)
    return tuple(parts) if parts else (0,)


def fetch_latest_release(repo: str = GITHUB_REPO) -> dict:
    """Call the GitHub releases API; returns a dict with either the
    release fields or an 'error' key. Never raises. The result is
    cached (see _RELEASE_CACHE): at most one API call per hour per
    repo, and a 403/429 rate limit is cached until the reset time, so
    a limited IP never retry-storms. With a GITHUB_TOKEN configured
    the call is authenticated (5,000/hour); without one it stays
    anonymous and degrades gracefully."""
    cached = _cached_release(repo)
    if cached is not None:
        return cached
    try:
        with create_github_client() as client:
            response = client.get(
                f"{GITHUB_API_BASE_URL}/repos/{repo}/releases/latest",
                headers=github_api_headers(),
            )
        if response.status_code in (403, 429):
            # Rate-limited: log once (the cache stops repeats) and
            # report a plain-language error; never raise, never retry.
            wait = _rate_limit_wait_seconds(response)
            logger.warning(
                "GitHub update check rate-limited (HTTP %d); "
                "pausing update checks for ~%d seconds",
                response.status_code,
                int(wait),
            )
            return _cache_release(
                repo,
                {"error": "GitHub API rate limit reached — update check paused, try again later"},
                wait,
            )
        if response.status_code != 200:
            return _cache_release(
                repo,
                {"error": f"GitHub API returned HTTP {response.status_code}"},
                _RELEASE_CACHE_ERROR_TTL_SECONDS,
            )
        data = response.json()
        return _cache_release(
            repo,
            {
                "latest_version": (data.get("tag_name") or "").lstrip("vV") or None,
                "release_url": data.get("html_url"),
                "release_notes": data.get("body"),
                "published_at": data.get("published_at"),
                "tarball_url": data.get("tarball_url"),
            },
            _RELEASE_CACHE_TTL_SECONDS,
        )
    except Exception as exc:
        # v3.0.6 (security): the detail stays in the server log only.
        # The old code returned str(exc) to the caller, so an internal
        # failure (a NameError, an httpx error with host details, ...) was
        # exposed verbatim in the update-check `error` field and, via
        # stage_update, in the apply-update 400 detail. Callers get a
        # generic message; nothing internal ever leaves the server.
        logger.warning("GitHub update check failed: %s", exc)
        return _cache_release(
            repo, {"error": "GitHub update check failed"}, _RELEASE_CACHE_ERROR_TTL_SECONDS
        )


def check_update(db: Session | None = None, repo: str = GITHUB_REPO) -> dict:
    """Current vs latest release; update_available is False on any error."""
    current = APP_VERSION
    release = fetch_latest_release(repo)
    if release.get("error") or not release.get("latest_version"):
        return {
            "current_version": current,
            "latest_version": None,
            "update_available": False,
            "release_url": None,
            "release_notes": None,
            "published_at": None,
            "error": release.get("error") or "No release found",
        }
    latest = release["latest_version"]
    return {
        "current_version": current,
        "latest_version": latest,
        "update_available": parse_version(latest) > parse_version(current),
        "release_url": release.get("release_url"),
        "release_notes": release.get("release_notes"),
        "published_at": release.get("published_at"),
        "error": None,
    }


def fetch_modules_manifest(repo: str = GITHUB_REPO) -> dict:
    """The repo's modules.json (module versions) from GitHub raw content.
    Returns {} on any failure."""
    try:
        with create_github_client() as client:
            response = client.get(
                f"{GITHUB_RAW_BASE_URL}/{repo}/main/modules.json"
            )
        if response.status_code != 200:
            return {}
        data = response.json()
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        logger.warning("Could not fetch modules.json: %s", exc)
        return {}


GITHUB_TIMEOUT_SECONDS = 10.0
DOWNLOAD_TIMEOUT_SECONDS = 60.0

# --- Background update job (v3.0.14) ---------------------------------------
# The About page's update popup polls GET /system/update-status while
# the job runs: the job reports its stage + progress (0-100) here, in
# memory, under a lock. The service restart at the end kills this
# process, so the status stays at "restarting" until the process dies;
# the frontend treats that (and the status endpoint going away) as
# "the service is coming back" and polls /system/ready instead.
# Statuses: idle, checking, downloading, verifying, staging, applying,
# restarting, done, failed. Only one job runs at a time: start_update
# returns the live status when a job is already running instead of
# starting a second one.
_UPDATE_RUNNING = ("checking", "downloading", "verifying", "staging", "applying", "restarting")
_UPDATE_STATE = {
    "status": "idle",
    "progress": 0,
    "version": None,
    "message": None,
    "error": None,
    "auto_applied": False,
    "next_step": None,
}
_UPDATE_LOCK = threading.Lock()


def get_update_status() -> dict:
    """A copy of the background update job's current state."""
    with _UPDATE_LOCK:
        return dict(_UPDATE_STATE)


def _set_update_state(**fields) -> None:
    with _UPDATE_LOCK:
        _UPDATE_STATE.update(fields)


def start_update(apply: bool = False) -> dict:
    """Start the background update job (or return the live state when
    one is already running). `apply` is the admin's explicit click in
    the update popup: it runs the apply script even when
    LMP_ALLOW_SELF_UPDATE is off — the click itself is the opt-in.
    Without it, the job stages the tarball only (the old behaviour)."""
    with _UPDATE_LOCK:
        if _UPDATE_STATE["status"] in _UPDATE_RUNNING:
            return dict(_UPDATE_STATE)
        _UPDATE_STATE.update(
            {
                "status": "checking",
                "progress": 2,
                "version": None,
                "message": None,
                "error": None,
                "auto_applied": False,
                "next_step": None,
            }
        )
    thread = threading.Thread(target=_run_update, args=(apply,), daemon=True)
    thread.start()
    return get_update_status()


def _run_update(apply: bool) -> None:
    try:
        latest, tarball_url = _resolve_release()
        _set_update_state(status="downloading", progress=5, version=latest)

        def on_progress(downloaded: int, total: int | None) -> None:
            if total:
                pct = 5 + int(60 * downloaded / total)
            else:
                # No Content-Length: grow 1% per MB, capped at 65.
                pct = 5 + min(60, downloaded // (1024 * 1024))
            _set_update_state(progress=min(65, pct))

        target = _download_tarball(latest, tarball_url, on_progress=on_progress)
        _set_update_state(status="verifying", progress=70)
        _verify_tarball(target)
        _set_update_state(status="staging", progress=80)
        if apply or LMP_ALLOW_SELF_UPDATE:
            if _apply_tarball(target):
                _set_update_state(
                    status="applying",
                    progress=90,
                    auto_applied=True,
                    next_step="Update is being applied in the background; the service restarts itself.",
                )
                # The apply script restarts the service, which kills
                # this process; "restarting" is the last state the
                # frontend ever sees from this process.
                _set_update_state(status="restarting", progress=95)
                return
        _set_update_state(
            status="done",
            progress=100,
            auto_applied=False,
            next_step=f"bash {UPDATE_SCRIPT} {target}",
        )
    except ValueError as exc:
        _set_update_state(status="failed", error=str(exc))
    except Exception as exc:
        logger.warning("Background update failed: %s", exc)
        _set_update_state(status="failed", error="Update failed")


def _resolve_release(repo: str = GITHUB_REPO) -> tuple[str, str]:
    """Fetch the latest release and validate it (version, tarball URL,
    host). Returns (latest_version, tarball_url). Raises ValueError
    with a human message on any problem."""
    release = fetch_latest_release(repo)
    if release.get("error") or not release.get("latest_version"):
        raise ValueError(release.get("error") or "No release found on GitHub")
    latest = release["latest_version"]
    if parse_version(latest) <= parse_version(APP_VERSION):
        raise ValueError(f"Already up to date (running {APP_VERSION})")
    # The version string comes from GitHub (repo-owner controlled) but is
    # used in a filename: allow only safe characters so a crafted tag
    # can never escape the updates directory.
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", latest or ""):
        raise ValueError(f"Refusing to stage a release with an unsafe version: {latest!r}")
    tarball_url = release.get("tarball_url")
    if not tarball_url:
        raise ValueError("The latest GitHub release has no tarball to download")
    # v3.0.6 (security, M4): the tarball URL comes from the GitHub API
    # response, so only the hosts GitHub itself uses are allowed —
    # a compromised/moved repo must not redirect the updater at an
    # arbitrary server.
    # 403 root fix (2026-12-12): prefer codeload for the actual
    # download. The API tarball URL
    # (api.github.com/repos/<owner>/<repo>/tarball/<ref>) is itself an
    # anonymous API call against the 60/hour quota; the identical
    # archive is served quota-free from
    # codeload.github.com/<owner>/<repo>/tar.gz/refs/tags/<ref>, so
    # rewrite it (derived from the validated API URL's own path, never
    # from an untrusted string). api.github.com stays in the allowlist
    # below so a non-API-shaped tarball URL still works.
    from urllib.parse import urlparse

    tarball_host = urlparse(tarball_url).hostname
    if tarball_host == "api.github.com":
        match = re.fullmatch(
            r"/repos/([^/]+)/([^/]+)/tarball/([^/]+)", urlparse(tarball_url).path or ""
        )
        if match:
            owner, name, ref = match.groups()
            tarball_url = (
                f"https://codeload.github.com/{owner}/{name}/tar.gz/refs/tags/{ref}"
            )
            tarball_host = "codeload.github.com"
    if tarball_host not in {"api.github.com", "github.com", "codeload.github.com"}:
        raise ValueError(
            f"Refusing to download a tarball from an unexpected host: {tarball_host!r}"
        )
    return latest, tarball_url


def _download_tarball(latest: str, tarball_url: str, on_progress=None) -> Path:
    """Stream the release tarball into ./updates/. on_progress, when
    given, is called per chunk with (bytes_downloaded, total_or_None).
    Returns the target path. Raises ValueError on download failure."""
    UPDATES_DIR.mkdir(parents=True, exist_ok=True)
    target = UPDATES_DIR / f"license-manager-pro-{latest}.tar.gz"
    try:
        with create_github_client(timeout=DOWNLOAD_TIMEOUT_SECONDS) as client:
            with client.stream(
                "GET", tarball_url, headers=github_api_headers()
            ) as response:
                if response.status_code != 200:
                    raise ValueError(
                        f"Tarball download failed (HTTP {response.status_code})"
                    )
                total = response.headers.get("content-length")
                total = int(total) if total and total.isdigit() else None
                if total is not None and total > MAX_TARBALL_BYTES:
                    raise ValueError(
                        f"Tarball too large (Content-Length {total} bytes, "
                        f"limit {MAX_TARBALL_BYTES})"
                    )
                downloaded = 0
                with open(target, "wb") as fh:
                    for chunk in response.iter_bytes(chunk_size=65536):
                        fh.write(chunk)
                        downloaded += len(chunk)
                        if downloaded > MAX_TARBALL_BYTES:
                            raise ValueError(
                                f"Tarball too large (over "
                                f"{MAX_TARBALL_BYTES} bytes downloaded)"
                            )
                        if on_progress is not None:
                            on_progress(downloaded, total)
    except ValueError:
        # Never leave a partial/oversize file behind for a later step
        # to mistake for a staged release.
        target.unlink(missing_ok=True)
        raise
    except Exception as exc:
        target.unlink(missing_ok=True)
        raise ValueError(f"Tarball download failed: {exc}") from exc
    return target


def _verify_tarball(target: Path) -> None:
    """Verify the staged file is really a gzip tarball before calling
    it \"staged\". (GitHub's auto-generated tarballs carry no published
    checksum, so there is no hash to compare against — gzip + tar
    validity over HTTPS from the releases API is the verification
    available here.) Raises ValueError and deletes the file on failure."""
    try:
        with open(target, "rb") as fh:
            if fh.read(2) != b"\x1f\x8b":
                raise ValueError("Downloaded file is not a gzip tarball")
        with tarfile.open(target, "r:gz") as tf:
            for member in tf.getmembers():
                # A crafted archive must not escape the extract directory
                # (absolute paths or ".." members) or contain device files.
                if member.name.startswith(("/", "\\")) or ".." in Path(member.name).parts:
                    raise ValueError(f"Tarball contains an unsafe member: {member.name!r}")
                if member.isdev() or member.issym() or member.islnk():
                    raise ValueError(f"Tarball contains a non-regular member: {member.name!r}")
    except ValueError:
        target.unlink(missing_ok=True)
        raise


def _apply_tarball(target: Path) -> bool:
    """Launch scripts/update.sh on the staged tarball (detached, so the
    service restart it triggers cannot kill the caller). Returns True
    when the script was launched, False when it does not exist or the
    launch failed (the caller then falls back to the manual step)."""
    if not UPDATE_SCRIPT.exists():
        return False
    try:
        subprocess.Popen(
            ["bash", str(UPDATE_SCRIPT), str(target)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return True
    except Exception as exc:
        logger.warning("Could not auto-apply update: %s", exc)
        return False


def stage_update(repo: str = GITHUB_REPO) -> dict:
    """Download the latest release tarball into ./updates/.

    Returns {staged, version, file, next_step, auto_applied}. Raises
    ValueError with a human message when no update is available or the
    download is not a valid tarball.
    """
    latest, tarball_url = _resolve_release(repo)
    target = _download_tarball(latest, tarball_url)
    _verify_tarball(target)

    next_step = f"bash {UPDATE_SCRIPT} {target}"
    auto_applied = False
    if LMP_ALLOW_SELF_UPDATE and UPDATE_SCRIPT.exists():
        if _apply_tarball(target):
            auto_applied = True
            next_step = "Update is being applied in the background; the service restarts itself."
    elif not UPDATE_SCRIPT.exists():
        next_step = (
            f"Apply it with the update script once it exists: bash scripts/update.sh {target}"
        )

    return {
        "staged": True,
        "version": latest,
        "file": str(target),
        "next_step": next_step,
        "auto_applied": auto_applied,
    }
