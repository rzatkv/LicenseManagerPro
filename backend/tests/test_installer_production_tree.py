"""Production-install cleanliness tests (2026-12-13).

The installer must deploy runtime files ONLY to the production server
(mrwhmcs.ir): no test files, no skills, no trace of tests/skills/AI, no
dev/CI configs, and no .git directory. These tests exercise the
installer's own file-selection logic through its hidden modes
(--verify-production-tree / --prune-production-tree) and assert zero
excluded paths survive.

Only the standard library is used here, so this file stays runnable even
when the backend dependencies are not installed; the suite's conftest
still applies when the whole suite runs.
"""

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO_ROOT / "installation" / "install.sh"

# Runtime files the panel genuinely reads - they must NEVER be pruned.
RUNTIME_FILES = [
    "backend/main.py",
    "backend/requirements.txt",
    "backend/.env.example",
    "scripts/update.sh",
    "news.json",
    "frontend/package.json",
    "frontend/src/App.js",
    "installation/install.sh",
    "LICENSE",
]

# One planted violation per excluded class.
PLANTED_VIOLATIONS = [
    "backend/tests/test_example.py",
    "backend/tests/conftest.py",
    "backend/smoke_test_999.py",
    "frontend/src/components/Widget.test.js",
    "frontend/src/components/Other.spec.jsx",
    "frontend/scripts/check-demo.js",
    "skills/example.skill",
    ".muse/notes.md",
    ".git/HEAD",
    "docker-compose.yml",
    "backend/Dockerfile",
    "scripts/build-module-zips.sh",
    "modules.json",
    "modules/whmcs/version.json",
]


def _run_installer(*args, cwd=None):
    return subprocess.run(
        ["bash", str(INSTALL_SH), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        timeout=120,
    )


def _make_tree(base, with_violations=True):
    """Build a minimal fake LicenseManagerPro tree in base."""
    base = Path(base)
    for rel in RUNTIME_FILES:
        path = base / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# runtime placeholder\n", encoding="utf-8")
    if with_violations:
        for rel in PLANTED_VIOLATIONS:
            path = base / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("# planted violation\n", encoding="utf-8")
    return base


def test_verify_fails_on_dirty_tree(tmp_path):
    """The check must fail loudly and name every planted violation."""
    tree = _make_tree(tmp_path / "dirty")
    result = _run_installer(f"--verify-production-tree={tree}")
    assert result.returncode != 0, result.stdout + result.stderr
    output = result.stdout + result.stderr
    assert "Production-tree check FAILED" in output
    for rel in PLANTED_VIOLATIONS:
        # Files inside an excluded directory are reported as the directory
        # itself (find does not descend into a matched dir); every other
        # planted path is reported as-is.
        if rel.startswith("backend/tests/"):
            assert "backend/tests" in output
        elif rel.startswith("frontend/scripts/"):
            assert "frontend/scripts" in output
        elif rel.startswith(".muse/"):
            assert ".muse" in output
        elif rel.startswith(".git/"):
            assert ".git" in output
        elif rel.startswith("modules/"):
            assert "modules" in output
        else:
            assert rel in output, f"{rel} not listed in:\n{output}"
    for rel in RUNTIME_FILES:
        assert rel not in output, f"runtime file {rel} wrongly flagged:\n{output}"


def test_verify_passes_on_clean_tree(tmp_path):
    """A runtime-only tree must pass the check."""
    tree = _make_tree(tmp_path / "clean", with_violations=False)
    result = _run_installer(f"--verify-production-tree={tree}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Production-tree check passed" in result.stdout + result.stderr


def test_prune_removes_excluded_and_keeps_runtime(tmp_path):
    """Prune must delete every excluded path and keep every runtime file."""
    tree = _make_tree(tmp_path / "pruned")
    result = _run_installer(f"--prune-production-tree={tree}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Pruned the production tree" in result.stdout + result.stderr
    for rel in PLANTED_VIOLATIONS:
        assert not (tree / rel).exists(), f"{rel} survived the prune"
    assert not (tree / "backend" / "tests").exists()
    assert not (tree / ".git").exists()
    assert not (tree / "skills").exists()
    assert not (tree / ".muse").exists()
    for rel in RUNTIME_FILES:
        assert (tree / rel).is_file(), f"runtime file {rel} was pruned"
    # A pruned tree must now verify clean.
    verify = _run_installer(f"--verify-production-tree={tree}")
    assert verify.returncode == 0, verify.stdout + verify.stderr


def test_prune_refuses_non_project_dir(tmp_path):
    """Prune must refuse a directory that is not a LicenseManagerPro tree."""
    other = tmp_path / "not-a-project"
    other.mkdir()
    (other / "random.txt").write_text("x", encoding="utf-8")
    result = _run_installer(f"--prune-production-tree={other}")
    assert result.returncode != 0
    assert "not a LicenseManagerPro tree" in result.stdout + result.stderr
    assert (other / "random.txt").is_file()


def test_exclusions_match_real_repo_files():
    """The patterns must match the repo's REAL test files (not just fakes).

    Runs the installer's own check against the repo root: it must fail,
    name backend/tests, and never flag a runtime file
    (scripts/update.sh, news.json, ...).
    """
    result = _run_installer(f"--verify-production-tree={REPO_ROOT}")
    assert result.returncode != 0, "repo root verified clean - exclusions match nothing"
    output = result.stdout + result.stderr
    assert "backend/tests" in output
    assert "frontend/src/components/AccentCycle.test.js" in output
    assert "frontend/src/components/DatePicker.test.js" in output
    assert "frontend/scripts" in output
    # scripts/build-module-zips.sh and modules/ were deleted from the
    # repo 2026-12-15; the prune list still covers stale server copies
    # (planted-violation tests above).
    assert "docker-compose.yml" in output
    assert "backend/Dockerfile" in output
    assert ".git" in output
    for rel in RUNTIME_FILES:
        assert rel not in output, f"runtime file {rel} wrongly flagged:\n{output}"


def test_dry_run_shows_exclusion_and_verification_steps(tmp_path):
    """--dry-run must show the prune step, the final check, and Step 3's
    sudoers drop-in (the 849817b work must stay intact)."""
    result = _run_installer(
        "--dry-run",
        f"--install-dir={tmp_path / 'dryrun-target'}",
        "--domain=example.com",
        "--admin-email=admin@example.com",
        cwd=str(tmp_path),
    )
    assert result.returncode == 0, result.stdout + result.stderr
    output = result.stdout + result.stderr
    assert "Would prune the production tree" in output
    assert "Final check - Production tree contains runtime files only" in output
    assert "Step 3/10" in output
    assert "sudoers drop-in" in output
    assert "visudo -cf" in output
