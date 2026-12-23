"""File manager («مدیریت فایل») tests: categorized permission slices
(each files:* key grants only its slice; none = 403 everywhere; main
admin full), the empty verification file in the site root
(27112110.txt, public_url /27112110.txt), traversal + symlink-escape
blocking (link delete/rename allowed), sensitive-name blocking in the
site root only, upload limits/overwrite, text edit roundtrip +
binary rejection, rename/delete semantics, download headers, audit
rows + scope=files gating, root discovery, and installer wiring
(site-root preserve/prune, @lmp_site_root vhost render + insertion
into an existing vhost, client_max_body_size 64m, sandbox header).
"""
import json
import os
import re
import stat
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from database import SessionLocal
from main import app
from models import AuditLog
from routers.files import get_file_service
from services.file_manager import FileManagerService, is_sensitive_name
from utils.permissions import ALL_PERMISSIONS, ROLE_PERMISSIONS

REPO = Path(__file__).resolve().parents[2]
INSTALL_SH = REPO / "installation" / "install.sh"


@pytest.fixture()
def fm(client, tmp_path):
    """File service over tmp_path roots (site dir deliberately absent
    so on-demand creation is exercised)."""
    site = tmp_path / "site-root"
    app_root = tmp_path / "app"
    proj = tmp_path / "proj"
    app_root.mkdir()
    proj.mkdir()
    service = FileManagerService(roots=[
        {"id": "site", "kind": "site", "label": "Site root",
         "path": str(site), "public_base": "/"},
        {"id": "app", "kind": "app", "label": "LicenseManagerPro",
         "path": str(app_root), "public_base": None},
        {"id": "proj", "kind": "project", "label": "example.com",
         "path": str(proj), "public_base": None},
    ])
    app.dependency_overrides[get_file_service] = lambda: service
    yield SimpleNamespace(site=site, app=app_root, proj=proj,
                          service=service, tmp=tmp_path)
    app.dependency_overrides.pop(get_file_service, None)


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123",
              "role_id": resp.json()["id"]},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "userpass123"})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _code(resp):
    return resp.json()["detail"]["code"]


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------

def test_permissions_registered_default_none():
    for perm in ("files:read", "files:create", "files:update",
                 "files:delete", "files:download"):
        assert perm in ALL_PERMISSIONS
        for role, perms in ROLE_PERMISSIONS.items():
            if role != "admin":
                assert perm not in perms, (perm, role)


def test_permission_slices(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "keep.txt").write_text("keep", encoding="utf-8")
    (fm.site / "rename-me.txt").write_text("r", encoding="utf-8")
    (fm.site / "delete-me.txt").write_text("d", encoding="utf-8")

    endpoints = [
        ("get", "/api/files/roots", None, "files:read"),
        ("get", "/api/files/list?root=site", None, "files:read"),
        ("get", "/api/files/info?root=site&path=keep.txt", None,
         "files:read"),
        ("get", "/api/files/content?root=site&path=keep.txt", None,
         "files:read"),
        ("post", "/api/files/file",
         {"root": "site", "path": "", "name": "created.txt"},
         "files:create"),
        ("post", "/api/files/folder",
         {"root": "site", "path": "", "name": "created-dir"},
         "files:create"),
        ("put", "/api/files/content",
         {"root": "site", "path": "keep.txt", "content": "kept"},
         "files:update"),
        ("post", "/api/files/rename",
         {"root": "site", "path": "rename-me.txt",
          "new_name": "renamed.txt"}, "files:update"),
        ("get", "/api/files/download?root=site&path=keep.txt", None,
         "files:download"),
        ("delete", "/api/files/entry?root=site&path=delete-me.txt",
         None, "files:delete"),
    ]
    nobody = _user_with_permissions(
        client, auth_headers, "nobody@example.com", ["dashboard:read"])
    for method, path, body, _perm in endpoints:
        resp = getattr(client, method)(
            path, json=body, headers=nobody) if body is not None \
            else getattr(client, method)(path, headers=nobody)
        assert resp.status_code == 403, (method, path, resp.text)
    # Upload is files:create only.
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files", ("up.txt", b"x", "text/plain"))],
        headers=nobody)
    assert resp.status_code == 403

    for perm in ("files:read", "files:create", "files:update",
                 "files:delete", "files:download"):
        headers = _user_with_permissions(
            client, auth_headers, f"{perm.split(':')[1]}@example.com",
            [perm])
        for method, path, body, needed in endpoints:
            resp = getattr(client, method)(
                path, json=body, headers=headers) if body is not None \
                else getattr(client, method)(path, headers=headers)
            if needed == perm:
                assert resp.status_code != 403, (perm, method, path)
            else:
                assert resp.status_code == 403, (
                    perm, method, path, resp.status_code)


# ---------------------------------------------------------------------------
# Roots + the verification file
# ---------------------------------------------------------------------------

def test_roots_shape_and_limits(client, auth_headers, fm):
    assert not fm.site.exists()
    resp = client.get("/api/files/roots", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["limits"] == {
        "max_upload_bytes": 50 * 1024 * 1024,
        "max_files_per_upload": 20,
        "max_edit_bytes": 2 * 1024 * 1024,
    }
    by_id = {root["id"]: root for root in data["roots"]}
    assert by_id["site"]["kind"] == "site"
    assert by_id["site"]["public_base"] == "/"
    assert by_id["site"]["writable"] is True
    assert by_id["app"]["public_base"] is None
    assert by_id["proj"]["kind"] == "project"
    # Site root is created on demand.
    assert fm.site.is_dir()


def test_create_empty_verification_file_in_site_root(
        client, auth_headers, fm):
    assert not fm.site.exists()
    resp = client.post(
        "/api/files/file",
        json={"root": "site", "path": "", "name": "27112110.txt"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    entry = resp.json()
    assert entry["name"] == "27112110.txt"
    assert entry["path"] == "27112110.txt"
    assert entry["type"] == "file"
    assert entry["size"] == 0
    assert entry["public_url"] == "/27112110.txt"
    assert entry["editable"] is True
    assert entry["is_symlink"] is False
    assert entry["permissions"] == "644"
    assert entry["permissions_text"] == "rw-r--r--"
    placed = fm.site / "27112110.txt"
    assert placed.is_file() and placed.stat().st_size == 0

    listed = client.get("/api/files/list?root=site",
                        headers=auth_headers).json()
    assert listed["root"]["id"] == "site"
    assert listed["path"] == ""
    assert listed["breadcrumb"] == []
    assert [e["name"] for e in listed["entries"]] == ["27112110.txt"]
    assert listed["total"] == 1

    info = client.get("/api/files/info?root=site&path=27112110.txt",
                      headers=auth_headers).json()
    assert info["owner"] and info["group"]
    content = client.get(
        "/api/files/content?root=site&path=27112110.txt",
        headers=auth_headers).json()
    assert content == {
        "name": "27112110.txt", "path": "27112110.txt", "content": "",
        "size": 0, "modified_at": content["modified_at"]}


def test_create_folder_file_and_errors(client, auth_headers, fm):
    resp = client.post(
        "/api/files/folder",
        json={"root": "site", "path": "", "name": "docs"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["type"] == "folder"
    assert resp.json()["size"] is None
    assert resp.json()["public_url"] == "/docs/"

    resp = client.post(
        "/api/files/file",
        json={"root": "site", "path": "docs", "name": "a b.txt"},
        headers=auth_headers)
    assert resp.status_code == 201
    assert resp.json()["path"] == "docs/a b.txt"
    assert resp.json()["public_url"] == "/docs/a%20b.txt"

    # Duplicate -> already_exists.
    resp = client.post(
        "/api/files/file",
        json={"root": "site", "path": "docs", "name": "a b.txt"},
        headers=auth_headers)
    assert resp.status_code == 409 and _code(resp) == "already_exists"

    # Invalid names.
    for name in ("a/b.txt", "..", ".", "", "a\\b.txt", "x" * 256,
                 "bad\x01name"):
        resp = client.post(
            "/api/files/file",
            json={"root": "site", "path": "", "name": name},
            headers=auth_headers)
        assert resp.status_code == 400, (name, resp.text)
        assert _code(resp) == "invalid_name"

    resp = client.get("/api/files/list?root=nope", headers=auth_headers)
    assert resp.status_code == 404 and _code(resp) == "root_not_found"
    resp = client.get("/api/files/list?root=site&path=missing",
                      headers=auth_headers)
    assert resp.status_code == 404 and _code(resp) == "path_not_found"
    resp = client.get("/api/files/list?root=site&path=docs/a%20b.txt",
                      headers=auth_headers)
    assert resp.status_code == 400 and _code(resp) == "not_a_folder"


def test_list_search_sort_pagination_breadcrumb(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "sub").mkdir()
    (fm.site / "sub" / "deep.txt").write_text("x", encoding="utf-8")
    (fm.site / "aaa.txt").write_text("123", encoding="utf-8")
    (fm.site / "bbb.txt").write_text("1", encoding="utf-8")
    (fm.site / "ccc.log.txt").write_text("12", encoding="utf-8")

    data = client.get("/api/files/list?root=site&sort=size&order=desc",
                      headers=auth_headers).json()
    names = [e["name"] for e in data["entries"]]
    assert names[0] == "sub"  # folders first
    assert names[1:] == ["aaa.txt", "ccc.log.txt", "bbb.txt"]

    data = client.get("/api/files/list?root=site&q=BBB",
                      headers=auth_headers).json()
    assert [e["name"] for e in data["entries"]] == ["bbb.txt"]
    assert data["total"] == 1

    data = client.get(
        "/api/files/list?root=site&page=2&per_page=2",
        headers=auth_headers).json()
    assert data["total"] == 4 and len(data["entries"]) == 2
    assert data["page"] == 2 and data["per_page"] == 2

    data = client.get("/api/files/list?root=site&path=sub",
                      headers=auth_headers).json()
    assert data["breadcrumb"] == [{"name": "sub", "path": "sub"}]
    assert data["entries"][0]["public_url"] == "/sub/deep.txt"


# ---------------------------------------------------------------------------
# Traversal + symlinks
# ---------------------------------------------------------------------------

def test_traversal_blocked(client, auth_headers, fm):
    fm.site.mkdir()
    outside = fm.tmp / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    attempts = [
        ("get", "/api/files/list?root=site&path=..", None),
        ("get", "/api/files/list?root=site&path=../app", None),
        ("get", "/api/files/content?root=site&path=../outside.txt",
         None),
        ("get", "/api/files/content?root=site&path=/etc/passwd", None),
        ("get", "/api/files/download?root=site&path=../outside.txt",
         None),
        ("post", "/api/files/file",
         {"root": "site", "path": "..", "name": "evil.txt"}),
        ("post", "/api/files/rename",
         {"root": "site", "path": "x.txt", "new_name": "../evil.txt"}),
        ("delete", "/api/files/entry?root=site&path=../outside.txt",
         None),
    ]
    (fm.site / "x.txt").write_text("x", encoding="utf-8")
    for method, path, body in attempts:
        resp = getattr(client, method)(
            path, json=body, headers=auth_headers) if body is not None \
            else getattr(client, method)(path, headers=auth_headers)
        assert resp.status_code in (400, 403), (method, path, resp.text)
        assert _code(resp) in ("path_outside_root", "invalid_name"), (
            method, path, resp.text)
    assert outside.read_text(encoding="utf-8") == "secret"
    assert not (fm.tmp / "evil.txt").exists()


def test_symlink_escape_blocked_but_link_ops_allowed(
        client, auth_headers, fm):
    fm.site.mkdir()
    outside_dir = fm.tmp / "outside"
    outside_dir.mkdir()
    (outside_dir / "secret.txt").write_text("s3cret", encoding="utf-8")
    os.symlink(outside_dir, fm.site / "linkdir")
    os.symlink(outside_dir / "secret.txt", fm.site / "linkfile.txt")

    for method, path, body in [
        ("get", "/api/files/list?root=site&path=linkdir", None),
        ("get", "/api/files/content?root=site&path=linkfile.txt", None),
        ("get", "/api/files/download?root=site&path=linkfile.txt", None),
        ("put", "/api/files/content",
         {"root": "site", "path": "linkfile.txt", "content": "pwned"}),
        ("post", "/api/files/file",
         {"root": "site", "path": "linkdir", "name": "evil.txt"}),
    ]:
        resp = getattr(client, method)(
            path, json=body, headers=auth_headers) if body is not None \
            else getattr(client, method)(path, headers=auth_headers)
        assert resp.status_code == 403, (method, path, resp.text)
        assert _code(resp) == "path_outside_root"
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": "linkdir"},
        files=[("files", ("evil.txt", b"x", "text/plain"))],
        headers=auth_headers)
    assert resp.status_code == 403
    assert _code(resp) == "path_outside_root"
    assert (outside_dir / "secret.txt").read_text(
        encoding="utf-8") == "s3cret"
    assert not (outside_dir / "evil.txt").exists()

    # Info shows the link itself; renaming/deleting the link is fine.
    info = client.get("/api/files/info?root=site&path=linkfile.txt",
                      headers=auth_headers).json()
    assert info["type"] == "symlink" and info["is_symlink"] is True
    assert info["public_url"] is None
    resp = client.post(
        "/api/files/rename",
        json={"root": "site", "path": "linkfile.txt",
              "new_name": "moved-link.txt"},
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert (fm.site / "moved-link.txt").is_symlink()
    for link in ("moved-link.txt", "linkdir"):
        resp = client.delete(
            f"/api/files/entry?root=site&path={link}",
            headers=auth_headers)
        assert resp.status_code == 200, resp.text
    assert (outside_dir / "secret.txt").read_text(
        encoding="utf-8") == "s3cret"


def test_symlink_inside_root_editable(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "real.txt").write_text("before", encoding="utf-8")
    os.symlink("real.txt", fm.site / "alias.txt")
    content = client.get(
        "/api/files/content?root=site&path=alias.txt",
        headers=auth_headers).json()
    assert content["content"] == "before"
    resp = client.put(
        "/api/files/content",
        json={"root": "site", "path": "alias.txt", "content": "after"},
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert (fm.site / "real.txt").read_text(encoding="utf-8") == "after"
    assert (fm.site / "alias.txt").is_symlink()


# ---------------------------------------------------------------------------
# Sensitive names (site root only)
# ---------------------------------------------------------------------------

def test_sensitive_name_rules():
    for name in (".env", ".env.local", ".hidden", "x.key", "x.PEM",
                 "dump.sql", "a.bak", "app.log", "php.ini", "nginx.conf",
                 "web.config", "a.yml", "a.yaml", "a.toml",
                 "config.php", "credentials.json", "secret.txt",
                 "SECRET"):
        assert is_sensitive_name(name), name
    for name in (".well-known", "27112110.txt", "index.html",
                 "security.txt", "mysecret.txt", "config", "a.env.txt"):
        assert not is_sensitive_name(name), name


def test_sensitive_names_blocked_in_site_root_only(
        client, auth_headers, fm):
    for name in (".env", "x.key", "config.php", "secret.txt",
                 "app.log"):
        resp = client.post(
            "/api/files/file",
            json={"root": "site", "path": "", "name": name},
            headers=auth_headers)
        assert resp.status_code == 403, (name, resp.text)
        assert _code(resp) == "sensitive_name"
        assert not (fm.site / name).exists()
    resp = client.post(
        "/api/files/folder",
        json={"root": "site", "path": "", "name": ".hidden"},
        headers=auth_headers)
    assert resp.status_code == 403 and _code(resp) == "sensitive_name"

    # .well-known is the one dot-dir allowed (verification files).
    resp = client.post(
        "/api/files/folder",
        json={"root": "site", "path": "", "name": ".well-known"},
        headers=auth_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/files/file",
        json={"root": "site", "path": ".well-known",
              "name": "security.txt"},
        headers=auth_headers)
    assert resp.status_code == 201
    assert resp.json()["public_url"] == "/.well-known/security.txt"

    # The same names are fine in the app root, with no public URL.
    for name in (".env", "x.key"):
        resp = client.post(
            "/api/files/file",
            json={"root": "app", "path": "", "name": name},
            headers=auth_headers)
        assert resp.status_code == 201, (name, resp.text)
        assert resp.json()["public_url"] is None

    # Upload + rename-to + edit of a planted sensitive file: blocked.
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files", (".env", b"SECRET=1", "text/plain"))],
        headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["uploaded"] == []
    assert resp.json()["errors"][0]["code"] == "sensitive_name"
    assert not (fm.site / ".env").exists()

    (fm.site / "plain.txt").write_text("p", encoding="utf-8")
    resp = client.post(
        "/api/files/rename",
        json={"root": "site", "path": "plain.txt", "new_name": ".env"},
        headers=auth_headers)
    assert resp.status_code == 403 and _code(resp) == "sensitive_name"

    (fm.site / ".env").write_text("PLANTED=1", encoding="utf-8")
    resp = client.put(
        "/api/files/content",
        json={"root": "site", "path": ".env", "content": "CHANGED=1"},
        headers=auth_headers)
    assert resp.status_code == 403 and _code(resp) == "sensitive_name"
    listed = client.get("/api/files/list?root=site",
                        headers=auth_headers).json()
    planted = [e for e in listed["entries"] if e["name"] == ".env"][0]
    assert planted["public_url"] is None
    assert planted["editable"] is False


# ---------------------------------------------------------------------------
# Upload
# ---------------------------------------------------------------------------

def test_upload_overwrite_and_sanitized_name(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "exists.txt").write_text("old", encoding="utf-8")
    resp = client.post(
        "/api/files/upload",
        data={"root": "site", "path": "", "overwrite": "false"},
        files=[("files", ("exists.txt", b"new", "text/plain")),
               ("files", ("fresh.txt", b"fresh", "text/plain"))],
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert [e["name"] for e in data["uploaded"]] == ["fresh.txt"]
    assert data["errors"][0]["name"] == "exists.txt"
    assert data["errors"][0]["code"] == "already_exists"
    assert (fm.site / "exists.txt").read_text(encoding="utf-8") == "old"
    assert data["uploaded"][0]["public_url"] == "/fresh.txt"

    resp = client.post(
        "/api/files/upload",
        data={"root": "site", "path": "", "overwrite": "true"},
        files=[("files", ("exists.txt", b"new", "text/plain"))],
        headers=auth_headers)
    assert resp.json()["errors"] == []
    assert (fm.site / "exists.txt").read_text(encoding="utf-8") == "new"

    # A traversal filename is sanitized to its basename inside root.
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files", ("../../evil.txt", b"x", "text/plain"))],
        headers=auth_headers)
    assert [e["name"] for e in resp.json()["uploaded"]] == ["evil.txt"]
    assert (fm.site / "evil.txt").is_file()
    assert not (fm.tmp / "evil.txt").exists()

    # The files[] field name is accepted too.
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files[]", ("bracket.txt", b"x", "text/plain"))],
        headers=auth_headers)
    assert [e["name"] for e in resp.json()["uploaded"]] == [
        "bracket.txt"]


def test_upload_limits(client, auth_headers, fm):
    fm.site.mkdir()
    fm.service.max_upload_bytes = 10
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files", ("big.txt", b"x" * 11, "text/plain")),
               ("files", ("small.txt", b"x" * 10, "text/plain"))],
        headers=auth_headers)
    data = resp.json()
    assert [e["name"] for e in data["uploaded"]] == ["small.txt"]
    assert data["errors"][0]["code"] == "file_too_large"
    assert not (fm.site / "big.txt").exists()
    # No temp leftovers from the aborted upload.
    assert [p.name for p in fm.site.iterdir()
            if p.name.startswith(".lmp-tmp-")] == []

    fm.service.max_files_per_upload = 1
    resp = client.post(
        "/api/files/upload", data={"root": "site", "path": ""},
        files=[("files", ("a.txt", b"x", "text/plain")),
               ("files", ("b.txt", b"x", "text/plain"))],
        headers=auth_headers)
    assert resp.status_code == 400
    assert _code(resp) == "too_many_files"


# ---------------------------------------------------------------------------
# Edit / rename / delete / download
# ---------------------------------------------------------------------------

def test_edit_roundtrip_binary_and_size(client, auth_headers, fm):
    fm.app.mkdir(exist_ok=True)
    target = fm.app / "notes.txt"
    target.write_text("سلام", encoding="utf-8")
    os.chmod(target, 0o640)
    resp = client.put(
        "/api/files/content",
        json={"root": "app", "path": "notes.txt",
              "content": "متن تازه"},
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["size"] == len("متن تازه".encode("utf-8"))
    assert stat.S_IMODE(target.stat().st_mode) == 0o640
    content = client.get("/api/files/content?root=app&path=notes.txt",
                         headers=auth_headers).json()
    assert content["content"] == "متن تازه"

    (fm.app / "bin.dat").write_bytes(b"\x00\x01\x02")
    resp = client.get("/api/files/content?root=app&path=bin.dat",
                      headers=auth_headers)
    assert resp.status_code == 415 and _code(resp) == "not_text"
    resp = client.put(
        "/api/files/content",
        json={"root": "app", "path": "bin.dat", "content": "text"},
        headers=auth_headers)
    assert resp.status_code == 415 and _code(resp) == "not_text"
    assert (fm.app / "bin.dat").read_bytes() == b"\x00\x01\x02"

    fm.service.max_edit_bytes = 4
    resp = client.get("/api/files/content?root=app&path=notes.txt",
                      headers=auth_headers)
    assert resp.status_code == 413 and _code(resp) == "file_too_large"
    resp = client.put(
        "/api/files/content",
        json={"root": "app", "path": "notes.txt", "content": "12345"},
        headers=auth_headers)
    assert resp.status_code == 413 and _code(resp) == "file_too_large"


def test_rename_and_delete(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "a.txt").write_text("a", encoding="utf-8")
    (fm.site / "b.txt").write_text("b", encoding="utf-8")
    resp = client.post(
        "/api/files/rename",
        json={"root": "site", "path": "a.txt", "new_name": "b.txt"},
        headers=auth_headers)
    assert resp.status_code == 409 and _code(resp) == "already_exists"
    resp = client.post(
        "/api/files/rename",
        json={"root": "site", "path": "a.txt", "new_name": "c.txt"},
        headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["path"] == "c.txt"
    assert resp.json()["public_url"] == "/c.txt"
    resp = client.post(
        "/api/files/rename",
        json={"root": "site", "path": "missing.txt", "new_name": "d.txt"},
        headers=auth_headers)
    assert resp.status_code == 404 and _code(resp) == "path_not_found"

    resp = client.delete("/api/files/entry?root=site&path=c.txt",
                         headers=auth_headers)
    assert resp.json() == {"deleted": True, "path": "c.txt"}
    assert not (fm.site / "c.txt").exists()

    folder = fm.site / "tree"
    (folder / "inner").mkdir(parents=True)
    (folder / "inner" / "leaf.txt").write_text("leaf", encoding="utf-8")
    outside = fm.tmp / "outside-keep.txt"
    outside.write_text("keep", encoding="utf-8")
    os.symlink(outside, folder / "escape-link")
    resp = client.delete("/api/files/entry?root=site&path=tree",
                         headers=auth_headers)
    assert resp.status_code == 409 and _code(resp) == "folder_not_empty"
    assert folder.is_dir()
    resp = client.delete(
        "/api/files/entry?root=site&path=tree&recursive=true",
        headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert not folder.exists()
    # Recursive delete unlinks symlinks; it never follows them out.
    assert outside.read_text(encoding="utf-8") == "keep"

    resp = client.delete("/api/files/entry?root=site&path=",
                         headers=auth_headers)
    assert resp.status_code == 400 and _code(resp) == "invalid_name"
    resp = client.delete("/api/files/entry?root=site&path=missing.txt",
                         headers=auth_headers)
    assert resp.status_code == 404 and _code(resp) == "path_not_found"


def test_download(client, auth_headers, fm):
    fm.site.mkdir()
    (fm.site / "report.txt").write_bytes(b"hello download")
    resp = client.get("/api/files/download?root=site&path=report.txt",
                      headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.content == b"hello download"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert "report.txt" in resp.headers["content-disposition"]
    assert resp.headers["content-type"].startswith(
        "application/octet-stream")

    (fm.site / "dir").mkdir()
    resp = client.get("/api/files/download?root=site&path=dir",
                      headers=auth_headers)
    assert resp.status_code == 400 and _code(resp) == "not_a_file"
    resp = client.get("/api/files/download?root=site&path=missing.txt",
                      headers=auth_headers)
    assert resp.status_code == 404 and _code(resp) == "path_not_found"


# ---------------------------------------------------------------------------
# Audit
# ---------------------------------------------------------------------------

def test_audit_rows_and_scope(client, auth_headers, fm):
    client.post("/api/files/file",
                json={"root": "site", "path": "", "name": "audit.txt"},
                headers=auth_headers)
    client.put("/api/files/content",
               json={"root": "site", "path": "audit.txt",
                     "content": "top secret content"},
               headers=auth_headers)
    client.post("/api/files/upload", data={"root": "site", "path": ""},
                files=[("files", ("up.txt", b"x", "text/plain"))],
                headers=auth_headers)
    client.post("/api/files/rename",
                json={"root": "site", "path": "up.txt",
                      "new_name": "up2.txt"},
                headers=auth_headers)
    client.get("/api/files/download?root=site&path=audit.txt",
               headers=auth_headers)
    client.delete("/api/files/entry?root=site&path=up2.txt",
                  headers=auth_headers)
    # A rejected mutation is logged as a failure.
    client.post("/api/files/file",
                json={"root": "site", "path": "", "name": ".env"},
                headers=auth_headers)

    db = SessionLocal()
    try:
        rows = db.query(AuditLog).filter(
            AuditLog.action.like("files.%")).all()
    finally:
        db.close()
    by_action = {}
    for row in rows:
        by_action.setdefault(row.action, []).append(row)
        assert row.entity == "file"
        assert row.entity_id.startswith("site:")
        assert "top secret content" not in (row.details or "")
    for action in ("files.file.create", "files.file.edit",
                   "files.file.upload", "files.entry.rename",
                   "files.file.download", "files.entry.delete"):
        assert action in by_action, action
        assert by_action[action][0].result == "success"
    failures = [r for r in by_action["files.file.create"]
                if r.result == "failure"]
    assert failures and failures[0].entity_id == "site:.env"
    assert json.loads(failures[0].details)["error"]["code"] == \
        "sensitive_name"

    # scope=files follows files:read (no audit:read needed).
    reader = _user_with_permissions(
        client, auth_headers, "reader@example.com", ["files:read"])
    resp = client.get("/api/audit-logs?scope=files", headers=reader)
    assert resp.status_code == 200, resp.text
    assert resp.json() and all(
        row["action"].startswith("files.") for row in resp.json())
    resp = client.get("/api/audit-logs/summary?scope=files",
                      headers=reader)
    assert resp.status_code == 200 and resp.json()["total"] >= 7
    nobody = _user_with_permissions(
        client, auth_headers, "nobody2@example.com", ["dashboard:read"])
    resp = client.get("/api/audit-logs?scope=files", headers=nobody)
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# Root discovery
# ---------------------------------------------------------------------------

def test_root_discovery(tmp_path, monkeypatch):
    monkeypatch.delenv("LMP_FILE_ROOTS", raising=False)
    monkeypatch.delenv("LMP_SITE_ROOT", raising=False)
    install = tmp_path / "install"
    (install / "frontend" / "out").mkdir(parents=True)
    proj = tmp_path / "proj"
    proj.mkdir()
    other = tmp_path / "other"
    other.mkdir()
    sites_enabled = tmp_path / "sites-enabled"
    conf_d = tmp_path / "conf.d"
    sites_enabled.mkdir()
    conf_d.mkdir()
    (sites_enabled / "example").write_text(
        "server {\n"
        "    listen 80;\n"
        "    server_name example.com www.example.com;\n"
        f"    root {proj};\n"
        "    location /api/ {\n"
        f"        root {other};\n"
        "    }\n"
        "}\n"
        "server {\n"
        "    listen 80;\n"
        "    server_name panel.example.com;\n"
        f"    root {install / 'frontend' / 'out'};\n"
        "}\n"
        "server {\n"
        "    listen 80;\n"
        "    root $variable_root;\n"
        "}\n"
        "server {\n"
        "    listen 80;\n"
        f"    root {tmp_path / 'missing'};\n"
        "}\n",
        encoding="utf-8")
    (conf_d / "extra.conf").write_text(
        "server {\n"
        "    server_name extra.example.com;\n"
        f"    root {other};\n"
        "}\n",
        encoding="utf-8")
    (conf_d / "ignored.txt").write_text(
        f"server {{ root {tmp_path}; }}", encoding="utf-8")
    var_www = tmp_path / "www"
    (var_www / "site1").mkdir(parents=True)
    (var_www / "site2").mkdir()
    (var_www / "afile.txt").write_text("x", encoding="utf-8")

    service = FileManagerService(
        install_dir=install,
        nginx_dirs=[str(sites_enabled), str(conf_d)],
        var_www=str(var_www))
    roots = service.roots()["roots"]
    by_kind = {}
    for root in roots:
        by_kind.setdefault(root["kind"], []).append(root)
    assert by_kind["site"][0]["path"] == str(install / "site-root")
    assert by_kind["site"][0]["public_base"] == "/"
    assert by_kind["app"][0]["path"] == str(install)
    project_paths = {root["path"] for root in by_kind["project"]}
    assert project_paths == {
        str(proj), str(other), str(var_www / "site1"),
        str(var_www / "site2")}
    labels = {root["path"]: root["label"] for root in by_kind["project"]}
    assert labels[str(proj)] == "example.com"
    assert labels[str(other)] == "extra.example.com"
    # Stable ids across constructions.
    again = FileManagerService(
        install_dir=install,
        nginx_dirs=[str(sites_enabled), str(conf_d)],
        var_www=str(var_www)).roots()["roots"]
    assert [r["id"] for r in roots] == [r["id"] for r in again]


def test_env_roots_override(tmp_path, monkeypatch):
    site = tmp_path / "custom-site"
    monkeypatch.setenv("LMP_FILE_ROOTS", json.dumps([
        {"id": "site", "kind": "site", "label": "Custom",
         "path": str(site), "public_base": "/"},
    ]))
    roots = FileManagerService().roots()["roots"]
    assert len(roots) == 1
    assert roots[0]["label"] == "Custom"
    assert site.is_dir()  # created on demand

    # Invalid explicit config fails closed, never falls back.
    monkeypatch.setenv("LMP_FILE_ROOTS", "{not json")
    assert FileManagerService().roots()["roots"] == []


# ---------------------------------------------------------------------------
# Installer wiring
# ---------------------------------------------------------------------------

def _run_installer(*args, cwd=None):
    return subprocess.run(
        ["bash", str(INSTALL_SH), *args],
        cwd=cwd, capture_output=True, text=True, timeout=120)


def test_installer_static_contract():
    text = INSTALL_SH.read_text(encoding="utf-8")
    # site-root preserved by the delete-sync, skipped by the prune.
    assert '"site-root"' in text
    assert '-path "$dir/site-root"' in text
    # Vhost render: fallback + named location + 64m + sandbox.
    assert "try_files \\$uri \\$uri.html \\$uri/index.html " \
        "@lmp_site_root;" in text
    assert "location @lmp_site_root {" in text
    assert "root $INSTALL_DIR/site-root;" in text
    assert "autoindex off;" in text
    assert "client_max_body_size 64m;" in text
    assert "client_max_body_size 10m;" not in text
    assert 'add_header Content-Security-Policy "sandbox" always;' \
        in text
    assert 'add_header X-Robots-Tag "noindex" always;' in text
    assert "setup_site_root" in text
    assert "ensure_site_root_vhost" in text
    # Foreign/duplicate vhost discovery + live probe (2026-12-23
    # mrwhmcs.ir/27112110.txt 404: the installer vhost was wired
    # but the block actually serving was not).
    assert "nginx -T" in text
    assert "--site-root-scan" in text
    assert "location ^~ /__lmp_site_root/ {" in text
    assert "lmp-site-root-probe-" in text
    assert "SITE-ROOT SERVING PROBE FAILED" in text
    # Explicit .txt site-root location (2026-12-23): the RSC
    # if-blocks in location / break its try_files fallback to
    # @lmp_site_root for .txt URIs, so top-level/.well-known
    # .txt is served before location / with a frontend fallback
    # (top-level RSC flight .txt preserved; nested flight .txt
    # never matches the regex).
    pattern = r"^/(?:\.well-known/.+|[^/]+)\.txt$"
    assert pattern in text  # patcher TXT_PATTERN
    assert ("location ~* ^/(?:\\.well-known/.+|[^/]+)\\.txt\\$ {"
            in text)  # generated vhost (heredoc-escaped $)
    assert "location @lmp_txt_frontend {" in text
    assert "try_files \\$uri @lmp_txt_frontend;" in text
    assert "root $INSTALL_DIR/frontend/out;" in text
    for uri in ("/27112110.txt", "/.well-known/security.txt",
                "/.well-known/pki-validation/abc.txt"):
        assert re.match(pattern, uri), uri
    for uri in ("/admin/analytics.txt", "/admin.txt.bak",
                "/robots.txt/extra"):
        assert not re.match(pattern, uri), uri
    # RSC navigation if-blocks stay in location / exactly once:
    # the WAF failopen template must not carry them (they break
    # its @lmp_site_root fallback for .txt, and the backend WAF
    # generator emits the if-free shape on every sync).
    assert text.count('\n        set \\$lmp_rsc "";') == 1
    assert 'if (\\$lmp_rsc = "1") { rewrite ^(.*[^/])\\$ ' \
        '\\$1.txt last; rewrite ^(.*)/\\$ \\$1.txt last; }' in text
    # Admin noindex (2026-12-23; map design 2026-12-24): one
    # case-insensitive pattern, shared by the http-context map
    # in the fingerprint conf and the repair patcher's
    # ADMIN_ROBOTS_PATTERN, driving a variable X-Robots-Tag in
    # location / - public pages keep the noai default, admin
    # in any form gains noindex/nofollow. The value must NEVER
    # be computed by a set/if inside location / again: that if
    # created an implicit location and 301-looped /admin/ onto
    # itself (live 2026-12-24, panel unreachable).
    assert "ADMIN_ROBOTS_PATTERN" in text
    assert _ROBOTS_MAP_LINE in text
    # Full pattern once (the map); the patcher constant is
    # the same pattern split across concatenated lines.
    assert text.count(_ADMIN_ROBOTS_PATTERN) == 1
    assert "ADMIN_ROBOTS_PATTERN = (" in text
    assert 'set $lmp_robots_tag' not in text
    assert 'set \\$lmp_robots_tag' not in text
    assert "add_header X-Robots-Tag \\$lmp_robots_tag always;" \
        in text
    # .html forms matter: exact /admin internally rewrites
    # via try_files to /admin.html, so $uri at map evaluation
    # is /admin.html (live 2026-12-24: /admin lacked noindex
    # while /admin/files had it). Same for legacy roots.
    for uri in ("/admin", "/admin/", "/ADMIN", "/Admin",
                "/AdMiN/login", "/admin/login", "/admin/files",
                "/admin/files/", "/admin.txt", "/admin.html",
                "/ADMIN.html", "/settings.html",
                "/dashboard.html",
                "/ADMIN.txt", "/dashboard", "/settings",
                "/auth/callback", "/reset-password",
                "/product-groups", "/products"):
        assert re.search(_ADMIN_ROBOTS_PATTERN, uri, re.I), uri
    for uri in ("/", "/magazine", "/magazine/article",
                "/magazine.html", "/administrator.html",
                "/admin.html.bak",
                "/privacy-policy", "/terms-of-service",
                "/administrator", "/admin.txt.bak", "/about-us",
                "/productsx", "/27112110.txt", "/robots.txt",
                "/sitemap.xml"):
        assert not re.search(_ADMIN_ROBOTS_PATTERN, uri, re.I), uri


def test_installer_dry_run_renders_site_root_vhost(tmp_path):
    target = tmp_path / "dryrun-target"
    result = _run_installer(
        "--dry-run", f"--install-dir={target}",
        "--domain=example.com", "--admin-email=admin@example.com",
        cwd=str(tmp_path))
    assert result.returncode == 0, result.stdout + result.stderr
    output = result.stdout + result.stderr
    assert f"Would create the file-manager site root " \
        f"{target}/site-root (owner lmp, mode 755)" in output
    assert "location @lmp_site_root {" in output
    assert f"root {target}/site-root;" in output
    assert "try_files $uri $uri.html $uri/index.html " \
        "@lmp_site_root;" in output
    assert "client_max_body_size 64m;" in output
    assert 'add_header Content-Security-Policy "sandbox" always;' \
        in output
    assert "well-known" in output  # sensitive-name guard rendered
    assert "Would verify the file-manager site-root location" in output
    # Explicit .txt location rendered before location /, with
    # the frontend fallback; RSC rewrite and the exact
    # /robots.txt location (which wins over the regex) intact.
    assert ("location ~* ^/(?:\\.well-known/.+|[^/]+)\\.txt$ {"
            in output)
    assert "location @lmp_txt_frontend {" in output
    assert f"root {target}/frontend/out;" in output
    assert "try_files $uri @lmp_txt_frontend;" in output
    assert output.index("@lmp_txt_frontend") \
        < output.index("    location / {")
    assert 'set $lmp_rsc "";' in output
    assert 'if ($lmp_rsc = "1") { rewrite ^(.*[^/])$ ' \
        '$1.txt last; rewrite ^(.*)/$ $1.txt last; }' in output
    assert "location = /robots.txt {" in output
    # Admin noindex: the http-context map is rendered with the
    # fingerprint conf, location / only emits the variable -
    # no set/if computing it there (the 2026-12-24 /admin/
    # 301 self-loop).
    assert _ROBOTS_MAP_LINE in output
    assert "license-manager-fingerprint.conf" in output
    assert 'set $lmp_robots_tag' not in output
    assert f'if ($uri ~* "{_ADMIN_ROBOTS_PATTERN}")' not in output
    assert "add_header X-Robots-Tag $lmp_robots_tag always;" \
        in output
    assert 'add_header X-Robots-Tag "noai, noimageai" always;' \
        not in output
    # Dry-run describes discovery + probe, performs neither.
    assert "nginx -T" in output
    assert "probe actual serving" in output


def test_installer_site_root_vhost_insertion(tmp_path):
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 80;\n"
        "    server_name example.com;\n"
        "    return 301 https://$host$request_uri;\n"
        "}\n"
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 10m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        try_files $uri $uri.html $uri/index.html =404;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result = _run_installer(
        "--install-dir=/opt/license-manager",
        f"--site-root-vhost={vhost}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == "changed"
    text = vhost.read_text(encoding="utf-8")
    # Redirect block untouched; serving block wired.
    assert text.count("location @lmp_site_root {") == 1
    assert "root /opt/license-manager/site-root;" in text
    assert "try_files $uri $uri.html $uri/index.html " \
        "@lmp_site_root;" in text
    assert "client_max_body_size 64m;" in text
    assert "client_max_body_size 10m;" not in text
    assert 'add_header Content-Security-Policy "sandbox" always;' \
        in text
    # Idempotent.
    result = _run_installer(
        "--install-dir=/opt/license-manager",
        f"--site-root-vhost={vhost}")
    assert result.returncode == 0
    assert result.stdout.strip() == "unchanged"
    assert vhost.read_text(encoding="utf-8") == text


def test_installer_sync_and_prune_preserve_site_root(tmp_path):
    src = tmp_path / "src"
    dst = tmp_path / "dst"
    for tree in (src, dst):
        (tree / "backend").mkdir(parents=True)
        (tree / "frontend").mkdir(parents=True)
        (tree / "backend" / "main.py").write_text(
            "# app\n", encoding="utf-8")
        (tree / "frontend" / "package.json").write_text(
            "{}\n", encoding="utf-8")
    (dst / "site-root").mkdir()
    (dst / "site-root" / "27112110.txt").write_text(
        "", encoding="utf-8")
    (dst / "stale.txt").write_text("stale", encoding="utf-8")
    result = _run_installer(
        f"--sync-tree-src={src}", f"--sync-tree-dst={dst}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert (dst / "site-root" / "27112110.txt").is_file()
    assert not (dst / "stale.txt").exists()

    # Prune never touches site-root user files, even prune-pattern
    # names; real test files elsewhere are still pruned.
    (dst / "site-root" / "test_keep.py").write_text(
        "keep\n", encoding="utf-8")
    (dst / "backend" / "tests").mkdir()
    (dst / "backend" / "tests" / "test_drop.py").write_text(
        "drop\n", encoding="utf-8")
    result = _run_installer(f"--prune-production-tree={dst}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert (dst / "site-root" / "27112110.txt").is_file()
    assert (dst / "site-root" / "test_keep.py").is_file()
    assert not (dst / "backend" / "tests" / "test_drop.py").exists()


def _site_root_vhost(vhost, domain=None):
    """Run the hidden --site-root-vhost mode; return (result, text)."""
    args = ["--install-dir=/opt/license-manager"]
    if domain:
        args.append(f"--domain={domain}")
    args.append(f"--site-root-vhost={vhost}")
    result = _run_installer(*args)
    assert result.returncode == 0, result.stdout + result.stderr
    return result, vhost.read_text(encoding="utf-8")


def _assert_site_root_idempotent(vhost, domain=None):
    """Second run must report unchanged and not touch a byte."""
    before = vhost.read_text(encoding="utf-8")
    result, after = _site_root_vhost(vhost, domain)
    assert result.stdout.strip() == "unchanged"
    assert after == before


def test_installer_site_root_vhost_already_wired_unchanged(tmp_path):
    # (i) Installer-generated shape: explicit .txt location +
    # fallback + named location + 64m + admin-noindex header
    # (map-era shape) already present, so the pass is a
    # byte-exact no-op.
    vhost = tmp_path / "license-manager"
    original = (
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 64m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location ~* ^/(?:\\.well-known/.+|[^/]+)\\.txt$ {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri @lmp_txt_frontend;\n"
        "    }\n"
        "    location @lmp_txt_frontend {\n"
        "        root /opt/license-manager/frontend/out;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "    location / {\n"
        + _ROBOTS_HEADER
        + "        try_files $uri $uri.html $uri/index.html "
        "@lmp_site_root;\n"
        "    }\n"
        "    location @lmp_site_root {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "}\n")
    vhost.write_text(original, encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "unchanged"
    assert text == original


def test_installer_site_root_vhost_aapanel_proxy(tmp_path):
    # (ii) aaPanel-style foreign vhost: location / proxies, no
    # try_files, foreign root. The existence route + internal
    # alias location must be inserted, the proxy preserved, and
    # the sibling ai.* block in the same file left untouched
    # (exact server_name token match only).
    vhost = tmp_path / "example.com.conf"
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl http2;\n"
        "    server_name example.com www.example.com;\n"
        "    root /www/wwwroot/example.com;\n"
        "    index index.php index.html;\n"
        "    client_max_body_size 50m;\n"
        "    location / {\n"
        "        proxy_pass http://127.0.0.1:8000;\n"
        "        proxy_set_header Host $host;\n"
        "    }\n"
        "    location ~ \\.php$ {\n"
        "        fastcgi_pass unix:/tmp/php.sock;\n"
        "    }\n"
        "}\n"
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name ai.example.com;\n"
        "    root /www/wwwroot/ai;\n"
        "    location / { proxy_pass http://127.0.0.1:9000; }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost, domain="example.com")
    assert result.stdout.strip() == "changed"
    # Existence route inside location /, before the proxy.
    assert "if (-f /opt/license-manager/site-root$uri)" in text
    assert "rewrite ^ /__lmp_site_root$uri last;" in text
    assert text.index("/__lmp_site_root$uri") \
        < text.index("proxy_pass http://127.0.0.1:8000;")
    assert "proxy_pass http://127.0.0.1:8000;" in text
    # Internal static location: alias, sensitive guard, sandbox.
    assert "location ^~ /__lmp_site_root/ {" in text
    assert "internal;" in text
    assert "alias /opt/license-manager/site-root/;" in text
    assert "location @lmp_site_root {" in text
    assert "root /opt/license-manager/site-root;" in text
    # No explicit .txt regex location on the proxy shape: the
    # existence route already serves site-root .txt, and a regex
    # location would shadow backend .txt (e.g. /robots.txt).
    assert "@lmp_txt_frontend" not in text
    assert text.count("well-known") >= 2  # guard in both locations
    assert 'add_header Content-Security-Policy "sandbox" always;' \
        in text
    assert "client_max_body_size 64m;" in text
    assert "client_max_body_size 50m;" not in text
    # The ai.* sibling block is byte-untouched.
    ai_block = text[text.index("server_name ai.example.com;"):]
    assert "lmp_site_root" not in ai_block
    assert "client_max_body_size" not in ai_block
    _assert_site_root_idempotent(vhost, domain="example.com")


def test_installer_site_root_vhost_try_files_variants(tmp_path):
    # (iii) Variant try_files: odd spacing and a $uri/ form ending
    # in =404 get the trailing =404 replaced; a static-URI SPA
    # fallback (/index.html) gets the existence route instead,
    # because appending @lmp_site_root after it would never be
    # reached. Both serving blocks (80 non-redirect and 443) wire.
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 80;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        try_files   $uri    $uri.html     =404;\n"
        "    }\n"
        "}\n"
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        try_files $uri $uri/ /index.html;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    assert "try_files   $uri    $uri.html     @lmp_site_root;" in text
    # SPA fallback preserved, existence route added before it.
    assert "try_files $uri $uri/ /index.html;" in text
    assert "if (-f /opt/license-manager/site-root$uri)" in text
    assert text.count("location @lmp_site_root {") == 2
    assert text.count("location ^~ /__lmp_site_root/ {") == 1
    assert text.count("client_max_body_size 64m;") == 2
    # Only the static try_files block gets the explicit .txt
    # location; the SPA-fallback block routes by existence.
    assert text.count("location @lmp_txt_frontend {") == 1
    assert text.count(r"\.txt$ {") == 1
    _assert_site_root_idempotent(vhost)


def test_installer_site_root_vhost_comment_mention_only(tmp_path):
    # (iv) @lmp_site_root mentioned only in comments does not
    # count as wired: the real location and fallback are added.
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    # location @lmp_site_root { } TODO: add this\n"
        "    location / {\n"
        "        # try_files $uri @lmp_site_root;\n"
        "        try_files $uri $uri.html =404;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    assert "\n    location @lmp_site_root {\n" in text
    assert "root /opt/license-manager/site-root;" in text
    assert "try_files $uri $uri.html @lmp_site_root;" in text
    _assert_site_root_idempotent(vhost)


def test_installer_site_root_scan_discovers_duplicate_vhost(tmp_path):
    # (v) `nginx -T` discovery: the installer file and a foreign
    # duplicate serving the same host are both found; sibling,
    # wildcard, look-alike and redirect-only blocks are not.
    # Patching every discovered file wires both, idempotently.
    installer = tmp_path / "license-manager"
    installer.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        try_files $uri $uri.html =404;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    foreign = tmp_path / "example.com.conf"
    foreign.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com www.example.com;\n"
        "    root /www/wwwroot/example.com;\n"
        "    location / { proxy_pass http://127.0.0.1:8000; }\n"
        "}\n",
        encoding="utf-8")
    ai = tmp_path / "ai.example.com.conf"
    ai.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name ai.example.com;\n"
        "    root /www/wwwroot/ai;\n"
        "    location / { proxy_pass http://127.0.0.1:9000; }\n"
        "}\n",
        encoding="utf-8")
    ai_before = ai.read_text(encoding="utf-8")
    dump = tmp_path / "nginx-T.txt"
    dump.write_text(
        "# configuration file /etc/nginx/nginx.conf:\n"
        "user www-data;\n"
        "http {\n"
        "    include /etc/nginx/sites-enabled/*;\n"
        "    upstream backend { server 127.0.0.1:8000; }\n"
        "}\n"
        "# configuration file /etc/nginx/mime.types:\n"
        "types { text/html html; text/plain txt; }\n"
        f"# configuration file {installer}:\n"
        + installer.read_text(encoding="utf-8")
        + f"# configuration file {foreign}:\n"
        + foreign.read_text(encoding="utf-8")
        + f"# configuration file {ai}:\n"
        + ai_before
        + "# configuration file /etc/nginx/conf.d/redirect.conf:\n"
        "server {\n"
        "    listen 80;\n"
        "    server_name example.com;\n"
        "    return 301 https://$host$request_uri;\n"
        "}\n"
        "# configuration file /etc/nginx/conf.d/wild.conf:\n"
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name *.example.com example.com.evil.com;\n"
        "    root /www/wwwroot/wild;\n"
        "    location / { proxy_pass http://127.0.0.1:9001; }\n"
        "}\n",
        encoding="utf-8")
    result = _run_installer(
        "--domain=example.com", f"--site-root-scan={dump}")
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.splitlines() == [str(installer), str(foreign)]

    # Patch every discovered file, as ensure_site_root_vhost does.
    for candidate in (installer, foreign):
        result, text = _site_root_vhost(
            candidate, domain="example.com")
        assert result.stdout.strip() == "changed"
        assert "location @lmp_site_root {" in text
        assert "root /opt/license-manager/site-root;" in text
        _assert_site_root_idempotent(candidate, domain="example.com")
    # The foreign proxy block got the existence route.
    assert "location ^~ /__lmp_site_root/ {" in \
        foreign.read_text(encoding="utf-8")
    # The sibling was never discovered or patched.
    assert ai.read_text(encoding="utf-8") == ai_before


_RSC_BLOCK = (
    '        set $lmp_rsc "";\n'
    '        if ($arg__rsc) { set $lmp_rsc "1"; }\n'
    '        if ($uri ~ \\.txt$) { set $lmp_rsc ""; }\n'
    '        if ($lmp_rsc = "1") { rewrite ^(.*[^/])$ $1.txt last; '
    'rewrite ^(.*)/$ $1.txt last; }\n')

# Admin noindex (2026-12-23; map design 2026-12-24): the exact
# pattern the fingerprint-conf http-context map and the vhost
# patcher share. $uri is decoded/normalised and ~* is
# case-insensitive, so this one regex covers /admin, /ADMIN,
# /Admin, mixed case, /%61dmin (decoded before matching),
# trailing slash, subpaths, any query string (not in $uri) and
# the RSC flight file /admin.txt.
_ADMIN_ROBOTS_PATTERN = (
    r"^/(admin|about|analytics|api-keys|audit-logs|auth|"
    r"blacklist|calendar-events|cron|dashboard|database|docs|"
    r"downloads|firewall|ftp|ippanel|jibit|languages|licenses|"
    r"monitor|network|notifications|product-groups|products|"
    r"profile|reset-password|roles|settings|ssl|terminal|"
    r"users|waf)(/|\.(txt|html)$|$)")

_ROBOTS_MAP_LINE = (
    'map $uri $lmp_robots_tag { '
    f'"~*{_ADMIN_ROBOTS_PATTERN}" '
    '"noindex, nofollow, noai, noimageai"; '
    'default "noai, noimageai"; }')

_ROBOTS_HEADER = (
    "        add_header X-Robots-Tag $lmp_robots_tag always;\n")

# The BROKEN first-version wiring (2026-12-23, removed
# 2026-12-24): a set/if inside location / whose if created an
# implicit location and 301-looped /admin/ (and nested routes
# like /admin/files, whose static-export directory exists
# beside files.html) onto itself. Repair must strip it and
# keep only the header; the map computes the value.
_BROKEN_ROBOTS_WIRING = (
    '        set $lmp_robots_tag "noai, noimageai";\n'
    f'        if ($uri ~* "{_ADMIN_ROBOTS_PATTERN}") '
    '{ set $lmp_robots_tag "noindex, nofollow, noai, '
    'noimageai"; }\n')


def test_installer_txt_location_inserted_into_existing_vhost(
        tmp_path):
    # (vi) Live installer shape before the fix: RSC if-blocks in
    # location / + try_files fallback to @lmp_site_root (broken
    # for .txt URIs). Repair inserts the explicit .txt location
    # before location /, preserves the RSC lines verbatim, and
    # is idempotent.
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 64m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        + _RSC_BLOCK
        + "        try_files $uri $uri.html $uri/index.html "
        "@lmp_site_root;\n"
        "    }\n"
        "    location @lmp_site_root {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "    location = /robots.txt {\n"
        "        proxy_pass http://127.0.0.1:8000;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    # Inserted once, before location /, site-root first with a
    # frontend fallback (top-level RSC flight .txt preserved).
    assert text.count(
        r"location ~* ^/(?:\.well-known/.+|[^/]+)\.txt$ {") == 1
    assert text.count("location @lmp_txt_frontend {") == 1
    assert text.index("@lmp_txt_frontend") \
        < text.index("    location / {")
    txt_block = text[text.index("location ~*"):
                     text.index("    location / {")]
    assert "root /opt/license-manager/site-root;" in txt_block
    assert "try_files $uri @lmp_txt_frontend;" in txt_block
    assert "root /opt/license-manager/frontend/out;" in txt_block
    assert "try_files $uri =404;" in txt_block
    assert 'add_header X-Content-Type-Options "nosniff" always;' \
        in txt_block
    assert 'add_header Content-Security-Policy "sandbox" always;' \
        in txt_block
    assert 'add_header X-Robots-Tag "noindex" always;' in txt_block
    # RSC navigation and the exact /robots.txt location intact.
    assert _RSC_BLOCK in text
    assert "location = /robots.txt {" in text
    _assert_site_root_idempotent(vhost)


def test_installer_txt_location_manual_block_recognised(tmp_path):
    # (vii) Reza's manual live patch (2026-12-23, verified 200):
    # ^/[^/]+\.txt$ + @lmp_txt_frontend. Repair recognises it:
    # neither duplicated nor removed. Fully wired otherwise
    # (incl. admin-noindex), so the pass is a byte-exact no-op.
    manual = (
        "    location ~ ^/[^/]+\\.txt$ {\n"
        "        root /opt/license-manager/site-root;\n"
        "        try_files $uri @lmp_txt_frontend;\n"
        '        add_header X-Content-Type-Options "nosniff" '
        "always;\n"
        '        add_header Content-Security-Policy "sandbox" '
        "always;\n"
        '        add_header X-Robots-Tag "noindex" always;\n'
        "    }\n"
        "    location @lmp_txt_frontend {\n"
        "        root /opt/license-manager/frontend/out;\n"
        "        try_files $uri =404;\n"
        "    }\n")
    vhost = tmp_path / "license-manager"
    original = (
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 64m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        + manual
        + "    location / {\n"
        + _ROBOTS_HEADER
        + _RSC_BLOCK
        + "        try_files $uri $uri.html $uri/index.html "
        "@lmp_site_root;\n"
        "    }\n"
        "    location @lmp_site_root {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "}\n")
    vhost.write_text(original, encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "unchanged"
    assert text == original
    assert text.count("@lmp_txt_frontend") == 2  # ref + definition

    # Manual .txt block present but the rest unwired: the other
    # wiring is added, the manual block stays exactly once.
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        + manual
        + "    location / {\n"
        + _RSC_BLOCK
        + "        try_files $uri $uri.html =404;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    assert manual in text
    assert text.count("location @lmp_txt_frontend {") == 1
    assert text.count(r"location ~ ^/[^/]+\.txt$ {") == 1
    assert "location @lmp_site_root {" in text
    assert _RSC_BLOCK in text
    _assert_site_root_idempotent(vhost)


def test_installer_admin_noindex_inserted_into_live_vhost(tmp_path):
    # (viii) Reza's live shape: certbot HTTPS block, location /
    # with the literal noai X-Robots-Tag. Repair points the
    # header at the map variable (public default = the old
    # literal), leaves the redirect block and /api/ alone,
    # and is idempotent.
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 80;\n"
        "    server_name example.com;\n"
        "    return 301 https://$host$request_uri;\n"
        "}\n"
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 64m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        auth_request /__lmp_waf_challenge_check;\n"
        + _RSC_BLOCK
        + "        try_files $uri $uri.html $uri/index.html "
        "@lmp_site_root;\n"
        '        add_header X-Frame-Options "DENY" always;\n'
        '        add_header X-Robots-Tag "noai, noimageai" '
        "always;\n"
        '        add_header TDM-Reservation "1" always;\n'
        "    }\n"
        "    location @lmp_site_root {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "    location /api/ {\n"
        "        proxy_pass http://127.0.0.1:8000;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    # Header only: the map computes the value, no set/if is
    # inserted into location / (2026-12-24 redirect loop).
    assert 'set $lmp_robots_tag' not in text
    assert f'if ($uri ~* "{_ADMIN_ROBOTS_PATTERN}")' not in text
    assert "add_header X-Robots-Tag $lmp_robots_tag always;" \
        in text
    assert 'add_header X-Robots-Tag "noai, noimageai" always;' \
        not in text
    # Challenge/RSC/try_files and the other headers untouched;
    # wiring only in the serving block, never the redirect.
    assert "auth_request /__lmp_waf_challenge_check;" in text
    assert _RSC_BLOCK in text
    assert 'add_header TDM-Reservation "1" always;' in text
    assert text.count("$lmp_robots_tag") == 1
    assert text.index("$lmp_robots_tag") \
        > text.index("listen 443")
    _assert_site_root_idempotent(vhost)


def test_installer_admin_noindex_foreign_vhost_keeps_hsts(tmp_path):
    # (ix) Foreign proxy vhost: location / has NO add_header, so
    # inserting one must repeat the inherited server-level HSTS
    # or it would silently drop for every response there.
    vhost = tmp_path / "example.com.conf"
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        '    add_header Strict-Transport-Security '
        '"max-age=31536000; includeSubDomains" always;\n'
        "    location / {\n"
        "        proxy_pass http://127.0.0.1:3000;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    loc = text[text.index("    location / {"):]
    assert 'add_header Strict-Transport-Security ' \
        '"max-age=31536000; includeSubDomains" always;' in loc
    assert "add_header X-Robots-Tag $lmp_robots_tag always;" \
        in loc
    assert 'set $lmp_robots_tag' not in loc
    assert f'if ($uri ~* "{_ADMIN_ROBOTS_PATTERN}")' not in loc
    _assert_site_root_idempotent(vhost)


def test_installer_admin_noindex_existing_noindex_left_alone(
        tmp_path):
    # (x) A location / whose literal X-Robots-Tag already says
    # noindex needs no variable wiring; only the site-root
    # wiring is added, the header stays byte-identical.
    vhost = tmp_path / "license-manager"
    vhost.write_text(
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "    location / {\n"
        "        try_files $uri $uri.html =404;\n"
        '        add_header X-Robots-Tag "noindex, nofollow" '
        "always;\n"
        "    }\n"
        "}\n",
        encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    assert 'add_header X-Robots-Tag "noindex, nofollow" always;' \
        in text
    assert "$lmp_robots_tag" not in text
    _assert_site_root_idempotent(vhost)


def test_installer_admin_noindex_broken_set_if_removed(tmp_path):
    # (xi) The live 2026-12-24 defect: the first admin-noindex
    # version computed $lmp_robots_tag with a set/if inside
    # location /. The if created an implicit location, so for
    # /admin and /admin/ (and nested routes like /admin/files,
    # whose static-export directory exists beside files.html)
    # the trailing-slash rewrite and try_files were bypassed,
    # $uri matched the admin/ directory and nginx
    # 301-redirected /admin/ to itself forever. Repair strips
    # the set/if (installer comment shape AND patcher-inserted
    # comment shape), keeps the variable header (the
    # fingerprint-conf map computes the value), leaves
    # challenge/RSC/try_files untouched, and is idempotent.
    shapes = (
        # Installer shape: long comment, blank lines around.
        "        auth_request /__lmp_waf_challenge_check;\n"
        "\n"
        "        # Admin noindex (Reza, 2026-12-23: /admin in\n"
        "        # ANY form out of Google): X-Robots-Tag gains\n"
        "        # noindex/nofollow for the admin segment.\n"
        + _BROKEN_ROBOTS_WIRING
        + "\n",
        # Patcher-inserted shape: short comment at the top.
        "        # Admin noindex (install.sh): /admin in\n"
        "        # any form (case/encoded/slash/query)\n"
        "        # out of search; public pages keep the\n"
        "        # default tag below.\n"
        + _BROKEN_ROBOTS_WIRING,
    )
    for shape in shapes:
        vhost = tmp_path / "license-manager"
        vhost.write_text(
            "server {\n"
            "    listen 443 ssl;\n"
            "    server_name example.com;\n"
            "    client_max_body_size 64m;\n"
            "    root /opt/license-manager/frontend/out;\n"
            "    location / {\n"
            + shape
            + _RSC_BLOCK
            + "        rewrite ^(.+)/$ $1 break;\n"
            "        try_files $uri $uri.html $uri/index.html "
            "@lmp_site_root;\n"
            + _ROBOTS_HEADER
            + "    }\n"
            "    location @lmp_site_root {\n"
            "        root /opt/license-manager/site-root;\n"
            "        autoindex off;\n"
            "        try_files $uri =404;\n"
            "    }\n"
            "}\n",
            encoding="utf-8")
        result, text = _site_root_vhost(vhost)
        assert result.stdout.strip() == "changed"
        assert 'set $lmp_robots_tag' not in text
        assert f'if ($uri ~* "{_ADMIN_ROBOTS_PATTERN}")' \
            not in text
        assert "Admin noindex (Reza" not in text
        assert "Admin noindex (install.sh)" not in text
        # Header survives exactly once; the rest untouched.
        assert text.count("$lmp_robots_tag") == 1
        assert _ROBOTS_HEADER in text
        assert _RSC_BLOCK in text
        assert "rewrite ^(.+)/$ $1 break;" in text
        assert "try_files $uri $uri.html $uri/index.html " \
            "@lmp_site_root;" in text
        _assert_site_root_idempotent(vhost)


def test_installer_admin_emergency_location_removed(tmp_path):
    # (xii) A manual emergency admin location added while the
    # panel was unreachable (2026-12-24) is removed on repair
    # ONLY when clearly marked "# Admin emergency"; an
    # unmarked admin location may be intentional, so it stays
    # and the tool reports it on stderr.
    base = (
        "server {\n"
        "    listen 443 ssl;\n"
        "    server_name example.com;\n"
        "    client_max_body_size 64m;\n"
        "    root /opt/license-manager/frontend/out;\n"
        "{emergency}"
        "    location / {\n"
        "        try_files $uri $uri.html $uri/index.html "
        "@lmp_site_root;\n"
        + _ROBOTS_HEADER
        + "    }\n"
        "    location @lmp_site_root {\n"
        "        root /opt/license-manager/site-root;\n"
        "        autoindex off;\n"
        "        try_files $uri =404;\n"
        "    }\n"
        "}\n")
    marked = (
        "    # Admin emergency (2026-12-24): panel "
        "unreachable\n"
        "    location ~* ^/admin(/|$) {\n"
        "        try_files $uri $uri.html =404;\n"
        "    }\n")
    vhost = tmp_path / "license-manager"
    vhost.write_text(base.replace("{emergency}", marked),
                     encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert result.stdout.strip() == "changed"
    assert "Admin emergency" not in text
    assert "location ~* ^/admin" not in text
    assert _ROBOTS_HEADER in text
    _assert_site_root_idempotent(vhost)

    unmarked = (
        "    location /admin {\n"
        "        try_files $uri $uri.html =404;\n"
        "    }\n")
    vhost.write_text(base.replace("{emergency}", unmarked),
                     encoding="utf-8")
    result, text = _site_root_vhost(vhost)
    assert unmarked in text
    assert "unmarked admin location" in result.stderr
    _assert_site_root_idempotent(vhost)
