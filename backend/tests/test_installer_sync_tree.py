"""Installer delete-sync tests (2026-12-15).

Repair used to overlay the fresh clone with cp -a, leaving files that
were deleted/renamed upstream behind. When the admin panel moved under
/admin, the stale frontend/src/app/(protected)/ tree stayed next to the
new legacy-redirect pages and Next.js refused to build (parallel-page
errors, repair Step 7). The sync must delete stale files while
preserving live runtime state (.env, venv, uploads, waf/, ...).

Exercises the installer's hidden --sync-tree-src/--sync-tree-dst mode.
Standard library only, like the other installer tests.
"""

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"

SRC_FILES = [
    "backend/main.py",
    "frontend/package.json",
    "frontend/src/app/admin/dashboard/page.js",
    "frontend/src/app/dashboard/page.js",  # legacy redirect page
]

STALE_FILES = [
    "frontend/src/app/(protected)/dashboard/page.js",
    "frontend/src/app/oldpage/page.js",
    "backend/routers/removed_router.py",
]

PRESERVED_FILES = [
    ".env",
    "backend/.env",
    "frontend/.env",
    ".installed",
    "backend/venv/bin/python",
    "backend/uploads/logos/logo.png",
    "backend/license_manager.db",
    "frontend/node_modules/next/package.json",
    "frontend/out/index.html",
    "waf/waf-server.conf",
    "backups/snapshot.tar",
    "cron/logs/job.log",
    "updates/pkg.tar.gz",
]


def _plant(root, rel_paths, content="x"):
    for rel in rel_paths:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)


def test_sync_deletes_stale_and_preserves_runtime(tmp_path):
    src, dst = tmp_path / "src", tmp_path / "dst"
    _plant(src, SRC_FILES)
    _plant(dst, SRC_FILES + STALE_FILES)
    _plant(dst, PRESERVED_FILES, content="live-state")

    result = subprocess.run(
        ["bash", str(INSTALL_SH),
         f"--sync-tree-src={src}", f"--sync-tree-dst={dst}"],
        capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stderr

    for rel in STALE_FILES:
        assert not (dst / rel).exists(), f"stale file survived: {rel}"
    assert not (dst / "frontend/src/app/(protected)").exists()
    for rel in PRESERVED_FILES:
        path = dst / rel
        assert path.exists(), f"runtime file deleted: {rel}"
        assert path.read_text() == "live-state", f"runtime file overwritten: {rel}"
    for rel in SRC_FILES:
        assert (dst / rel).exists(), f"synced file missing: {rel}"
