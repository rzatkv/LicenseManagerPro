"""GitHub API token resolution (403 root fix, 2026-12-12).

Anonymous GitHub API calls are limited to 60/hour per IP; the server
and the browsers behind its IP exhaust that quota, so every anonymous
call (update check, tarball download) 403s. A token raises the quota
to 5,000/hour. The token is NEVER hardcoded, committed, or logged —
it is read, in order, from:

1. the GITHUB_TOKEN environment variable (backend/.env or the
   service environment — see config.py, which load_dotenv()s
   backend/.env at import);
2. the file /root/.github_token (whole file is the token; the
   installer and manual commands use this path);
3. the file /etc/license-manager/github.env (KEY=VALUE lines;
   wired into the service by install.sh via
   EnvironmentFile=-/etc/license-manager/github.env — the leading
   "-" means a missing file does not fail the service).

Token files are root-only 600; this module only READS them, never
creates one, and never prints the value. With no token anywhere the
callers work without one (cached + graceful on 403) — a token only
raises the quota, it is never required.
"""
import os

_TOKEN_FILE = "/root/.github_token"
_TOKEN_ENV_FILE = "/etc/license-manager/github.env"


def _read_token_file(path: str) -> str | None:
    try:
        with open(path, encoding="utf-8") as fh:
            value = fh.read().strip()
    except (OSError, UnicodeDecodeError):
        return None
    return value or None


def _read_token_env_file(path: str) -> str | None:
    try:
        with open(path, encoding="utf-8") as fh:
            lines = fh.readlines()
    except (OSError, UnicodeDecodeError):
        return None
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        if key.strip() == "GITHUB_TOKEN":
            value = value.strip().strip("\"'")
            return value or None
    return None


def get_github_token() -> str | None:
    """Resolve the GitHub API token (env, then token files). The value
    is read fresh on every call — no caching — so a rotated token (or
    one added after startup) is picked up without a restart, and tests
    can set/unset the env var freely. Never log the return value."""
    return (
        (os.getenv("GITHUB_TOKEN") or "").strip()
        or _read_token_file(_TOKEN_FILE)
        or _read_token_env_file(_TOKEN_ENV_FILE)
    )


def github_api_headers() -> dict:
    """Headers for an anonymous-or-authenticated GitHub API call: the
    Bearer token when one resolves, nothing extra otherwise. The
    token is sent ONLY to api.github.com / codeload.github.com
    callers — never to raw.githubusercontent.com (public, no auth
    needed) and never to the per-user OAuth calls in social_auth."""
    token = get_github_token()
    if token:
        return {"Authorization": f"Bearer {token}"}
    return {}
