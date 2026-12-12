"""Self-update + downloads tests (v2.3). The GitHub API is mocked with a
MockTransport — no test ever hits the real GitHub API."""
import io
import zipfile

import httpx

import services.updates as update_service

# The mocked "latest" release is always NEWER than the running app
# (3.0.16) — otherwise the update path refuses with "Already up to date".
RELEASE_311 = {
    "tag_name": "v3.1.0",
    "html_url": "https://github.com/rzatkv/LicenseManagerPro/releases/tag/v3.1.0",
    "body": "## Highlights\n- something new",
    "published_at": "2026-11-25T00:00:00Z",
    "tarball_url": "https://api.github.com/repos/rzatkv/LicenseManagerPro/tarball/v3.1.0",
}

ALL_MODULES = (
    "whmcs",
    "woocommerce",
    "wordpress",
    "joomla",
    "prestashop",
    "magento",
    "opencart",
    "shopware",
    "drupal",
    "odoo",
)


def _gzip_bytes(payload: bytes = b"fake tarball") -> bytes:
    """A REAL minimal tar.gz (v2.3: stage_update validates tar members,
    so plain gzip of arbitrary bytes is rejected as a truncated tar)."""
    import tarfile

    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tf:
        info = tarfile.TarInfo("hello.txt")
        info.size = len(payload)
        tf.addfile(info, io.BytesIO(payload))
    return buffer.getvalue()


def _mock_client(monkeypatch, release=None, tarball_bytes=None, api_status=200, raise_error=None, record=None):
    def handler(request):
        if record is not None:
            record.append((request.method, str(request.url), dict(request.headers)))
        if raise_error is not None:
            raise raise_error
        url = str(request.url)
        if url.endswith("/releases/latest"):
            if api_status != 200:
                return httpx.Response(api_status, json={"message": "not found"})
            return httpx.Response(200, json=release if release is not None else RELEASE_311)
        if "tarball" in url or "codeload.github.com" in url:
            return httpx.Response(200, content=tarball_bytes if tarball_bytes is not None else _gzip_bytes())
        if url.endswith("/modules.json"):
            # whmcs has a newer version upstream; the other 9 are current.
            return httpx.Response(
                200,
                json={
                    **{m: {"version": "3.0.16"} for m in ALL_MODULES},
                    "whmcs": {"version": "3.1.0"},
                },
            )
        return httpx.Response(404, json={"message": "not found"})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        update_service,
        "create_github_client",
        lambda timeout=10.0: httpx.Client(transport=transport, timeout=timeout, trust_env=False),
    )


def test_update_check_newer_available(client, auth_headers, monkeypatch):
    _mock_client(monkeypatch)
    response = client.get("/api/system/update-check", headers=auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert data["current_version"] == "3.0.16"
    assert data["latest_version"] == "3.1.0"
    assert data["update_available"] is True
    assert "3.1.0" in data["release_url"]
    assert "something new" in (data["release_notes"] or "")


def test_update_check_already_latest(client, auth_headers, monkeypatch):
    _mock_client(monkeypatch, release={**RELEASE_311, "tag_name": "v3.0.16"})
    response = client.get("/api/system/update-check", headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["update_available"] is False
    assert response.json()["latest_version"] == "3.0.16"


def test_update_check_github_failure(client, auth_headers, monkeypatch):
    _mock_client(monkeypatch, api_status=500)
    response = client.get("/api/system/update-check", headers=auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert data["update_available"] is False
    assert data["error"]


def test_update_check_exception_leaks_nothing(client, auth_headers, monkeypatch):
    """v3.0.6 (security): when the GitHub call itself raises, the raw
    exception text must NEVER reach the client. Before the fix the
    update-check `error` field (and the apply-update 400 detail, via
    stage_update) echoed str(exc) verbatim — e.g. a NameError naming an
    internal symbol. Now both return the generic message only."""
    leaked = "name 'INTERNAL_SECRET' is not defined"
    _mock_client(monkeypatch, raise_error=RuntimeError(leaked))
    response = client.get("/api/system/update-check", headers=auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert data["update_available"] is False
    assert data["error"] == "GitHub update check failed"
    assert leaked not in response.text
    response = client.post("/api/system/update", headers=auth_headers)
    assert response.status_code == 400
    assert response.json()["detail"] == "GitHub update check failed"
    assert leaked not in response.text


def test_stage_update_downloads_and_verifies(client, auth_headers, monkeypatch, tmp_path):
    _mock_client(monkeypatch)
    staged = update_service.UPDATES_DIR / "license-manager-pro-3.1.0.tar.gz"
    if staged.exists():
        staged.unlink()
    try:
        response = client.post("/api/system/update", headers=auth_headers)
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["staged"] is True
        assert data["version"] == "3.1.0"
        assert data["auto_applied"] is False
        assert "update.sh" in data["next_step"]
        assert staged.exists()
        # The staged file is a real tar.gz containing hello.txt.
        import tarfile

        with tarfile.open(staged, "r:gz") as tf:
            member = tf.getmember("hello.txt")
            assert tf.extractfile(member).read() == b"fake tarball"
    finally:
        if staged.exists():
            staged.unlink()


def test_stage_update_rejects_non_tarball(client, auth_headers, monkeypatch):
    _mock_client(monkeypatch, tarball_bytes=b"this is not gzip")
    response = client.post("/api/system/update", headers=auth_headers)
    assert response.status_code == 400
    assert "gzip" in response.json()["detail"]


def test_downloads_list_and_zip(client, auth_headers):
    response = client.get("/api/downloads", headers=auth_headers)
    assert response.status_code == 200
    items = {item["id"]: item for item in response.json()}
    # v2.3: all 10 modules, each at the app version, with a DIRECT GitHub
    # release-asset link (version parity).
    assert set(items) == set(ALL_MODULES)
    for module_id, item in items.items():
        assert item["version"] == "3.0.16", module_id
        assert item["download_url"] == (
            "https://github.com/rzatkv/LicenseManagerPro/releases/download/"
            f"v3.0.16/licensemanagerpro-{module_id}-3.0.16.zip"
        ), module_id
        assert item["zip_url"] == f"/api/downloads/{module_id}"

    response = client.get("/api/downloads/whmcs", headers=auth_headers)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(response.content))
    names = zf.namelist()
    assert any(n.endswith("licensemanagerpro.php") for n in names), names
    assert any(n.endswith("ApiClient.php") for n in names), names

    response = client.get("/api/downloads/woocommerce", headers=auth_headers)
    assert response.status_code == 200
    zf = zipfile.ZipFile(io.BytesIO(response.content))
    names = zf.namelist()
    assert any(n.endswith("licensemanagerpro-woocommerce.php") for n in names), names

    assert client.get("/api/downloads/nope", headers=auth_headers).status_code == 404


def test_module_versions_against_manifest(client, auth_headers, monkeypatch):
    _mock_client(monkeypatch)
    response = client.get("/api/downloads/versions", headers=auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert set(data) == set(ALL_MODULES)
    assert data["whmcs"]["local"] == "3.0.16"
    assert data["whmcs"]["latest"] == "3.1.0"
    assert data["whmcs"]["update_available"] is True
    assert data["woocommerce"]["local"] == "3.0.16"
    assert data["woocommerce"]["latest"] == "3.0.16"
    assert data["woocommerce"]["update_available"] is False


def test_stage_update_refuses_foreign_tarball_host(client, auth_headers, monkeypatch):
    """v3.0.6 (security, M4): the tarball URL comes from the GitHub API
    response. Before the fix any host was fetched — a compromised or
    moved repo could point the updater at an arbitrary server. Only
    GitHub's own hosts are allowed."""
    evil = {**RELEASE_311, "tarball_url": "https://evil.example.com/repo/archive/v3.1.0.tar.gz"}
    _mock_client(monkeypatch, release=evil)
    resp = client.post("/api/system/update", headers=auth_headers)
    assert resp.status_code == 400, resp.text
    assert "unexpected host" in resp.json()["detail"]


def test_update_check_is_cached_one_call_per_hour(client, auth_headers, monkeypatch):
    """403 root fix (2026-12-12): the latest release is cached for an
    hour — two update checks in a row cost one GitHub API call, not
    two. Without the cache every check burned one of the 60/hour
    anonymous calls."""
    calls = []
    _mock_client(monkeypatch, record=calls)
    first = client.get("/api/system/update-check", headers=auth_headers)
    second = client.get("/api/system/update-check", headers=auth_headers)
    assert first.status_code == 200 and second.status_code == 200
    assert first.json()["latest_version"] == "3.1.0"
    assert second.json()["latest_version"] == "3.1.0"
    release_calls = [c for c in calls if c[1].endswith("/releases/latest")]
    assert len(release_calls) == 1, release_calls


def test_update_check_rate_limit_degrades_and_caches(client, auth_headers, monkeypatch):
    """403 root fix (2026-12-12): a 403/429 is a graceful degraded
    answer, never a crash — and it is cached, so a limited IP does
    not retry-storm the API on every check."""
    calls = []
    _mock_client(monkeypatch, api_status=403, record=calls)
    first = client.get("/api/system/update-check", headers=auth_headers)
    second = client.get("/api/system/update-check", headers=auth_headers)
    assert first.status_code == 200 and second.status_code == 200
    assert first.json()["update_available"] is False
    assert "rate limit" in (first.json()["error"] or "").lower()
    assert second.json()["error"] == first.json()["error"]
    release_calls = [c for c in calls if c[1].endswith("/releases/latest")]
    assert len(release_calls) == 1, release_calls


def test_update_check_sends_github_token_when_configured(client, auth_headers, monkeypatch):
    """403 root fix (2026-12-12): with GITHUB_TOKEN set, the releases
    call is authenticated (5,000/hour instead of 60/hour) — and the
    token itself never leaks into any response."""
    calls = []
    monkeypatch.setenv("GITHUB_TOKEN", "test-token-123")
    _mock_client(monkeypatch, record=calls)
    response = client.get("/api/system/update-check", headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["latest_version"] == "3.1.0"
    release_calls = [c for c in calls if c[1].endswith("/releases/latest")]
    assert len(release_calls) == 1
    assert release_calls[0][2].get("authorization") == "Bearer test-token-123"
    assert "test-token-123" not in response.text


def test_stage_update_downloads_from_codeload_not_api(client, auth_headers, monkeypatch, tmp_path):
    """403 root fix (2026-12-12): the API tarball URL is rewritten to
    codeload for the actual download — the archive is identical, but
    codeload costs no API quota."""
    calls = []
    _mock_client(monkeypatch, record=calls)
    staged = update_service.UPDATES_DIR / "license-manager-pro-3.1.0.tar.gz"
    if staged.exists():
        staged.unlink()
    try:
        response = client.post("/api/system/update", headers=auth_headers)
        assert response.status_code == 200, response.text
        assert response.json()["staged"] is True
        downloads = [c for c in calls if "codeload.github.com" in c[1]]
        assert len(downloads) == 1, calls
        assert downloads[0][1] == (
            "https://codeload.github.com/rzatkv/LicenseManagerPro/tar.gz/refs/tags/v3.1.0"
        )
        assert not [c for c in calls if "api.github.com" in c[1] and "tarball" in c[1]]
    finally:
        if staged.exists():
            staged.unlink()


def test_stage_update_allows_github_tarball_host(client, auth_headers, monkeypatch):
    """The allowlist must not break the normal path: a codeload URL
    (what GitHub's tarball_url actually points at) stages fine."""
    from services import updates as update_service

    monkeypatch.setattr(update_service, "LMP_ALLOW_SELF_UPDATE", False)
    good = {**RELEASE_311, "tarball_url": "https://codeload.github.com/rzatkv/LicenseManagerPro/tar.gz/refs/tags/v3.1.0"}
    _mock_client(monkeypatch, release=good)
    resp = client.post("/api/system/update", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["staged"] is True


# --- Background update job (v3.0.14) ---------------------------------------
# The job state is module-level (one job per process): reset it before
# every test, or a previous test's terminal "restarting" state (the
# process never really restarts in tests) would make the next test's
# start_update return the old job instead of starting a new one.
import pytest


@pytest.fixture(autouse=True)
def _reset_update_state():
    with update_service._UPDATE_LOCK:
        update_service._UPDATE_STATE.update(
            {
                "status": "idle",
                "progress": 0,
                "version": None,
                "message": None,
                "error": None,
                "auto_applied": False,
                "next_step": None,
            }
        )
    yield
    with update_service._UPDATE_LOCK:
        update_service._UPDATE_STATE.update(
            {
                "status": "idle",
                "progress": 0,
                "version": None,
                "message": None,
                "error": None,
                "auto_applied": False,
                "next_step": None,
            }
        )


def _manager_headers(client, auth_headers):
    client.post(
        "/api/users",
        json={"email": "manager@example.com", "password": "managerpass123", "role": "manager"},
        headers=auth_headers,
    )
    resp = client.post(
        "/api/auth/login",
        json={"email": "manager@example.com", "password": "managerpass123"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _poll_status(client, auth_headers, timeout=10.0):
    """Poll GET /api/system/update-status until a terminal state
    (done/failed/restarting) or the timeout; returns the last state."""
    import time

    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        resp = client.get("/api/system/update-status", headers=auth_headers)
        assert resp.status_code == 200, resp.text
        last = resp.json()
        if last["status"] in ("done", "failed", "restarting"):
            return last
        time.sleep(0.05)
    return last


def test_update_status_idle_initially(client, auth_headers):
    response = client.get("/api/system/update-status", headers=auth_headers)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "idle"
    assert data["progress"] == 0
    assert data["version"] is None


def test_update_start_stages_and_finishes(client, auth_headers, monkeypatch):
    """The background job downloads + verifies the mocked release and
    finishes with done (apply off, env off: staged only, manual step)."""
    _mock_client(monkeypatch)
    staged = update_service.UPDATES_DIR / "license-manager-pro-3.1.0.tar.gz"
    if staged.exists():
        staged.unlink()
    try:
        response = client.post(
            "/api/system/update/start", json={"apply": False}, headers=auth_headers
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] in (
            "checking",
            "downloading",
            "verifying",
            "staging",
            "done",
        )
        final = _poll_status(client, auth_headers)
        assert final["status"] == "done", final
        assert final["version"] == "3.1.0"
        assert final["progress"] == 100
        assert final["auto_applied"] is False
        assert "update.sh" in (final["next_step"] or "")
        assert staged.exists()
    finally:
        if staged.exists():
            staged.unlink()


def test_update_start_apply_runs_script(client, auth_headers, monkeypatch):
    """apply=True is the admin's explicit click: the apply script runs
    even though LMP_ALLOW_SELF_UPDATE is off in tests."""
    import subprocess

    _mock_client(monkeypatch)
    calls = []

    class _FakePopen:
        def __init__(self, args, **kwargs):
            calls.append(args)

    monkeypatch.setattr(subprocess, "Popen", _FakePopen)
    staged = update_service.UPDATES_DIR / "license-manager-pro-3.1.0.tar.gz"
    if staged.exists():
        staged.unlink()
    try:
        response = client.post(
            "/api/system/update/start", json={"apply": True}, headers=auth_headers
        )
        assert response.status_code == 200, response.text
        final = _poll_status(client, auth_headers)
        # The script launch is the last thing the job does; the process
        # would be killed by the real restart, so "restarting" is the
        # terminal state the frontend ever sees.
        assert final["status"] == "restarting", final
        assert final["auto_applied"] is True
        assert final["version"] == "3.1.0"
        assert len(calls) == 1, calls
        assert "update.sh" in calls[0][1]
        assert str(staged) in calls[0][2]
    finally:
        if staged.exists():
            staged.unlink()


def test_update_start_second_call_returns_running_job(client, auth_headers, monkeypatch):
    """A second start while a job is running must NOT start a second
    download: it returns the live (running) state."""
    import threading

    import httpx

    release_event = threading.Event()
    downloads = []

    def handler(request):
        url = str(request.url)
        if url.endswith("/releases/latest"):
            return httpx.Response(200, json=RELEASE_311)
        if "tarball" in url or "codeload.github.com" in url:
            downloads.append(1)
            assert release_event.wait(timeout=10), "download never released"
            return httpx.Response(200, content=_gzip_bytes())
        return httpx.Response(404, json={})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        update_service,
        "create_github_client",
        lambda timeout=10.0: httpx.Client(transport=transport, timeout=timeout, trust_env=False),
    )
    staged = update_service.UPDATES_DIR / "license-manager-pro-3.1.0.tar.gz"
    if staged.exists():
        staged.unlink()
    try:
        first = client.post(
            "/api/system/update/start", json={"apply": False}, headers=auth_headers
        )
        assert first.status_code == 200, first.text
        second = client.post(
            "/api/system/update/start", json={"apply": False}, headers=auth_headers
        )
        assert second.status_code == 200, second.text
        assert second.json()["status"] in (
            "checking",
            "downloading",
            "verifying",
            "staging",
        ), second.json()
        release_event.set()
        final = _poll_status(client, auth_headers)
        assert final["status"] == "done", final
        assert len(downloads) == 1, downloads
    finally:
        release_event.set()
        if staged.exists():
            staged.unlink()


def test_update_start_failed_download(client, auth_headers, monkeypatch):
    """A download that is not a tarball ends the job as failed (with
    the human message), not stuck running."""
    _mock_client(monkeypatch, tarball_bytes=b"this is not gzip")
    response = client.post(
        "/api/system/update/start", json={"apply": False}, headers=auth_headers
    )
    assert response.status_code == 200, response.text
    final = _poll_status(client, auth_headers)
    assert final["status"] == "failed", final
    assert "gzip" in (final["error"] or "")


def test_update_start_requires_update_permission(client, auth_headers):
    """A manager (no system:update) cannot start an update, and cannot
    read its status either."""
    headers = _manager_headers(client, auth_headers)
    assert client.post(
        "/api/system/update/start", json={"apply": True}, headers=headers
    ).status_code == 403
    assert client.get("/api/system/update-status", headers=headers).status_code == 403
