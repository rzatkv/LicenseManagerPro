"""File manager («مدیریت فایل») service — browse/edit/upload files
inside server-discovered roots only.

Roots are discovered on the server; the client only ever sends a root
id plus a root-relative path, never an absolute path:

- ``site``    the public site root (env ``LMP_SITE_ROOT``, else
  ``<install_dir>/site-root``). Files placed here are served by nginx
  at the domain root (``public_base`` ``"/"``) as static files only —
  the ``@lmp_site_root`` named location in installation/install.sh has
  no fastcgi/proxy, so uploaded code never executes. Sensitive names
  (dotfiles except ``.well-known``, key/config/log/backup extensions,
  ``config.*``/``credential*``/``secret*``) can neither be created,
  uploaded, renamed to, nor edited here, and never get a public URL;
  the nginx location mirrors the same guard with a 404, so even a
  file planted on disk by hand is not served.
- ``app``     the LicenseManagerPro install dir itself.
- ``project`` other nginx vhost document roots (``root`` directives in
  /etc/nginx/sites-enabled/* and /etc/nginx/conf.d/*.conf) plus the
  immediate subdirectories of /var/www.

Env ``LMP_FILE_ROOTS`` (JSON list of ``{id, kind, label, path,
public_base}``) replaces discovery entirely — used by tests and by
operators who want an explicit root list. A set-but-invalid value
fails closed (no roots) instead of falling back to discovery.

Security model (fail-closed):

- Every target path is validated component by component (no absolute
  paths, no ``..``, no ``/`` or ``\\`` inside a name, no NUL/control
  characters, <= 255 bytes per name) and its realpath must stay inside
  the root's realpath. A symlink that escapes the root is blocked for
  list/read/edit/download/upload-into; deleting or renaming the link
  itself is allowed (the link is unlinked/renamed, never followed).
  Recursive folder delete uses shutil.rmtree, which unlinks symlinked
  dirs inside the tree instead of following them.
- Uploads stream to a temp file in the destination directory and are
  renamed into place only when complete and within the size limit;
  an over-limit upload is aborted and the temp file removed.
- Text editing is capped (2 MB, strict UTF-8, no NUL) and writes
  atomically (temp + rename, original mode preserved). Editing a
  symlink edits its in-root target; the link itself is kept.
"""
import errno
import grp
import hashlib
import json
import logging
import os
import pwd
import re
import shutil
import stat
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_FILES_PER_UPLOAD = 20
MAX_EDIT_BYTES = 2 * 1024 * 1024

# Extensions the panel editor may open (plus extension-less files and
# empty files of any type). Content is still verified as strict UTF-8
# text without NUL bytes before it is returned or overwritten.
TEXT_EXTENSIONS = {
    "txt", "text", "md", "markdown", "rst", "json", "jsonc", "html",
    "htm", "css", "scss", "less", "js", "mjs", "cjs", "ts", "tsx",
    "jsx", "vue", "xml", "csv", "tsv", "log", "php", "py", "sh",
    "bash", "zsh", "yml", "yaml", "toml", "ini", "conf", "cfg",
    "env", "svg", "htaccess", "sql", "properties", "props", "list",
    "service", "socket", "timer", "desktop", "plist", "lock",
    "gitignore", "gitattributes", "editorconfig", "dockerignore",
    "c", "h", "cpp", "hpp", "java", "rb", "go", "rs", "pl", "lua",
    "r", "swift", "kt", "scala", "hs", "ex", "erl", "clj", "groovy",
    "gradle", "tex", "bib", "diff", "patch",
}

# Site-root sensitive extensions (mirrored by the nginx guard in
# installation/install.sh — keep the two lists in sync).
SENSITIVE_EXTENSIONS = {
    "key", "pem", "p12", "pfx", "sql", "bak", "log", "ini", "conf",
    "config", "yml", "yaml", "toml",
}
SENSITIVE_PREFIXES = ("config.", "credential", "secret")

_NGINX_DIRS = ("/etc/nginx/sites-enabled", "/etc/nginx/conf.d")
_VAR_WWW = "/var/www"
_MAX_VAR_WWW_ROOTS = 30


class FileManagerError(Exception):
    """File-manager error; ``detail`` is the stable API error shape
    ``{code, message, path?}`` and ``status_code`` the HTTP status."""

    def __init__(self, code, message, status_code=400, path=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.path = path

    @property
    def detail(self):
        detail = {"code": self.code, "message": self.message}
        if self.path is not None:
            detail["path"] = self.path
        return detail


def _os_error(exc, operation, path=None):
    """Map an OSError to a FileManagerError, keeping the real OS
    error text in the message (English diagnostic)."""
    text = exc.strerror or str(exc)
    message = f"{operation} failed: {text}"
    if exc.errno is not None:
        message += f" (errno {exc.errno})"
    if exc.errno in (errno.EACCES, errno.EPERM):
        return FileManagerError("permission_denied", message, 403, path)
    if exc.errno == errno.ENOENT:
        return FileManagerError("path_not_found", message, 404, path)
    if exc.errno == errno.EEXIST:
        return FileManagerError("already_exists", message, 409, path)
    if exc.errno in (errno.ENOTEMPTY,):
        return FileManagerError("folder_not_empty", message, 409, path)
    if exc.errno == errno.ENOTDIR:
        return FileManagerError("not_a_folder", message, 400, path)
    if exc.errno == errno.EISDIR:
        return FileManagerError("not_a_file", message, 400, path)
    return FileManagerError("io_error", message, 500, path)


def is_sensitive_name(name):
    """True when ``name`` must never be public under the site root:
    dotfiles/dot-dirs (except ``.well-known``), sensitive extensions,
    and ``config.*`` / ``credential*`` / ``secret*`` names. Mirrored
    by the nginx ``@lmp_site_root`` guard in installation/install.sh."""
    lower = name.lower()
    if lower == ".well-known":
        return False
    if name.startswith("."):
        return True
    if lower.startswith(SENSITIVE_PREFIXES):
        return True
    if "." in lower[1:]:
        return lower.rsplit(".", 1)[1] in SENSITIVE_EXTENSIONS
    return False


def _is_sensitive_rel(components):
    return any(is_sensitive_name(part) for part in components)


def validate_name(name, path=None):
    """Validate a single path component. Returns the name unchanged."""
    if not isinstance(name, str) or not name:
        raise FileManagerError(
            "invalid_name", "A file or folder name is required.", 400, path)
    if name in (".", "..") or "/" in name or "\\" in name:
        raise FileManagerError(
            "invalid_name",
            f"Invalid name {name!r}: names are a single component and "
            "cannot contain '/' or '\\'.", 400, path)
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in name):
        raise FileManagerError(
            "invalid_name",
            f"Invalid name {name!r}: control characters are not allowed.",
            400, path)
    if len(name.encode("utf-8")) > 255:
        raise FileManagerError(
            "invalid_name",
            f"Invalid name: names are limited to 255 bytes "
            f"(got {len(name.encode('utf-8'))}).", 400, path)
    return name


def _validate_relpath(path):
    """Validate a root-relative path; returns its components.

    ``""`` (the root itself) is valid. Absolute paths and ``..``
    components are path_outside_root; everything else malformed is
    invalid_name. Empty and ``.`` components are normalized away."""
    if path is None:
        path = ""
    if not isinstance(path, str):
        raise FileManagerError(
            "invalid_name", "Path must be a string.", 400)
    if "\x00" in path:
        raise FileManagerError(
            "invalid_name", "Path contains a NUL byte.", 400, path)
    if path.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", path):
        raise FileManagerError(
            "path_outside_root",
            f"Path {path!r} is absolute; only root-relative paths are "
            "allowed.", 403, path)
    components = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            raise FileManagerError(
                "path_outside_root",
                f"Path {path!r} escapes the root ('..' is not allowed).",
                403, path)
        components.append(validate_name(part, path))
    return components


def _install_dir():
    override = os.environ.get("LMP_INSTALL_DIR")
    if override:
        return Path(override)
    return Path(__file__).resolve().parents[2]


def _slug(text):
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:24] or "project"


class FileManagerService:
    """Root discovery + all file operations. Constructed per request
    (the ftp pattern), so roots always reflect the current host.

    ``roots`` (list of dicts like the LMP_FILE_ROOTS entries) replaces
    discovery — the test seam. ``max_upload_bytes`` /
    ``max_files_per_upload`` / ``max_edit_bytes`` default to the
    module limits and are overridable in tests."""

    def __init__(self, roots=None, install_dir=None, nginx_dirs=None,
                 var_www=None, max_upload_bytes=None,
                 max_files_per_upload=None, max_edit_bytes=None):
        self._roots_override = roots
        self._install_dir = Path(install_dir) if install_dir else _install_dir()
        self._nginx_dirs = nginx_dirs
        self._var_www = var_www
        self.max_upload_bytes = (
            MAX_UPLOAD_BYTES if max_upload_bytes is None else max_upload_bytes)
        self.max_files_per_upload = (
            MAX_FILES_PER_UPLOAD if max_files_per_upload is None
            else max_files_per_upload)
        self.max_edit_bytes = (
            MAX_EDIT_BYTES if max_edit_bytes is None else max_edit_bytes)

    # ------------------------------------------------------------------
    # Roots
    # ------------------------------------------------------------------

    def _site_root_path(self):
        override = os.environ.get("LMP_SITE_ROOT")
        if override:
            return Path(override)
        return self._install_dir / "site-root"

    def _normalize_root(self, raw):
        kind = raw.get("kind") or "project"
        path = Path(str(raw.get("path") or "")).expanduser()
        if not path.is_absolute():
            path = (self._install_dir / path)
        public_base = raw.get("public_base")
        if public_base is None and kind == "site":
            public_base = "/"
        return {
            "id": str(raw.get("id") or _slug(str(path))),
            "kind": kind,
            "label": str(raw.get("label") or path),
            "path": Path(os.path.normpath(str(path))),
            "public_base": public_base,
        }

    def _discover_roots(self):
        if self._roots_override is not None:
            raw_roots = self._roots_override
        elif os.environ.get("LMP_FILE_ROOTS"):
            try:
                raw_roots = json.loads(os.environ["LMP_FILE_ROOTS"])
                if not isinstance(raw_roots, list):
                    raise ValueError("LMP_FILE_ROOTS must be a JSON list")
            except (ValueError, TypeError) as exc:
                # Fail closed: a broken explicit root list must not
                # silently fall back to host discovery.
                logger.error("Invalid LMP_FILE_ROOTS (%s); no file roots "
                             "are exposed.", exc)
                return []
        else:
            raw_roots = [
                {"id": "site", "kind": "site", "label": "Site root",
                 "path": str(self._site_root_path()), "public_base": "/"},
                {"id": "app", "kind": "app",
                 "label": "LicenseManagerPro",
                 "path": str(self._install_dir), "public_base": None},
            ] + self._discover_project_roots()
        roots = []
        seen_ids = set()
        for raw in raw_roots:
            if not isinstance(raw, dict) or not raw.get("path"):
                continue
            root = self._normalize_root(raw)
            if root["id"] in seen_ids:
                continue
            seen_ids.add(root["id"])
            roots.append(root)
        return roots

    def _discover_project_roots(self):
        install = self._install_dir
        excluded = {
            os.path.realpath(install),
            os.path.realpath(install / "frontend" / "out"),
            os.path.realpath(self._site_root_path()),
        }
        found = {}  # realpath -> root dict

        def add(path, label):
            try:
                if not path or "$" in path or not os.path.isabs(path):
                    return
                if not os.path.isdir(path):
                    return
                real = os.path.realpath(path)
            except OSError:
                return
            if real in excluded or real in found:
                return
            digest = hashlib.sha1(real.encode("utf-8")).hexdigest()[:12]
            found[real] = {
                "id": f"{_slug(label or real)}-{digest}",
                "kind": "project",
                "label": label or real,
                "path": real,
                "public_base": None,
            }

        nginx_dirs = self._nginx_dirs or _NGINX_DIRS
        for directory in nginx_dirs:
            try:
                names = sorted(os.listdir(directory))
            except OSError:
                continue
            for name in names:
                if directory.endswith("conf.d") and not name.endswith(".conf"):
                    continue
                conf = os.path.join(directory, name)
                try:
                    if not os.path.isfile(conf):
                        continue
                    with open(conf, encoding="utf-8",
                              errors="replace") as handle:
                        text = handle.read()
                except OSError:
                    continue  # unreadable vhost: skip, never crash
                for label, root_path in _parse_nginx_roots(text):
                    add(root_path, label)

        var_www = self._var_www or _VAR_WWW
        try:
            children = sorted(os.listdir(var_www))
        except OSError:
            children = []
        added = 0
        for name in children:
            if added >= _MAX_VAR_WWW_ROOTS:
                break
            child = os.path.join(var_www, name)
            before = len(found)
            add(child, name)
            if len(found) > before:
                added += 1
        return sorted(found.values(),
                      key=lambda root: root["label"].lower())

    def _ensure_site_root(self, root):
        """Create the site root on demand (install.sh creates it too;
        this covers a deleted dir or a fresh dev checkout)."""
        if root["kind"] != "site":
            return
        try:
            existed = root["path"].exists()
            root["path"].mkdir(parents=True, exist_ok=True)
            if not existed:
                # nginx must traverse/read the public root whatever
                # the service umask is (install.sh does the same).
                os.chmod(root["path"], 0o755)
        except OSError:
            pass  # writable=False in the listing tells the story

    def _public_root(self, root):
        self._ensure_site_root(root)
        path = root["path"]
        if path.exists():
            writable = os.access(path, os.W_OK | os.X_OK)
        else:
            writable = os.access(path.parent, os.W_OK | os.X_OK)
        return {
            "id": root["id"],
            "kind": root["kind"],
            "label": root["label"],
            "path": str(path),
            "writable": bool(writable),
            "public_base": root["public_base"],
        }

    def roots(self):
        return {
            "roots": [self._public_root(root)
                      for root in self._discover_roots()],
            "limits": {
                "max_upload_bytes": self.max_upload_bytes,
                "max_files_per_upload": self.max_files_per_upload,
                "max_edit_bytes": self.max_edit_bytes,
            },
        }

    def _get_root(self, root_id):
        for root in self._discover_roots():
            if root["id"] == root_id:
                self._ensure_site_root(root)
                return root
        raise FileManagerError(
            "root_not_found", f"Unknown file root {root_id!r}.", 404)

    # ------------------------------------------------------------------
    # Path resolution
    # ------------------------------------------------------------------

    def _resolve(self, root, components, follow_final=True):
        """Return (candidate, real) for ``components`` under ``root``.

        ``candidate`` is the lexical path under the root's realpath;
        ``real`` is its fully resolved path. With follow_final the
        realpath must stay inside the root (symlink escape blocked).
        Without it (delete/rename of a symlink itself) only the parent
        chain must stay inside; the final component is never followed.
        """
        root_real = os.path.realpath(root["path"])
        candidate = os.path.join(root_real, *components) if components \
            else root_real
        rel = "/".join(components)
        if follow_final or not os.path.islink(candidate):
            real = os.path.realpath(candidate)
            if real != root_real and not real.startswith(root_real + os.sep):
                raise FileManagerError(
                    "path_outside_root",
                    f"Path {rel!r} resolves outside the root "
                    f"({root['label']}).", 403, rel)
            return candidate, real
        parent_real = os.path.realpath(os.path.dirname(candidate))
        if parent_real != root_real and not parent_real.startswith(
                root_real + os.sep):
            raise FileManagerError(
                "path_outside_root",
                f"Path {rel!r} resolves outside the root "
                f"({root['label']}).", 403, rel)
        return candidate, candidate

    def _existing(self, root, components, follow_final=True):
        """Resolve + lstat; path_not_found when absent."""
        rel = "/".join(components)
        candidate, real = self._resolve(root, components, follow_final)
        try:
            lst = os.lstat(candidate)
        except OSError as exc:
            raise _os_error(exc, f"Accessing {rel or '.'}", rel) from exc
        return candidate, real, lst

    def _check_sensitive(self, root, components):
        if root["kind"] == "site" and _is_sensitive_rel(components):
            rel = "/".join(components)
            raise FileManagerError(
                "sensitive_name",
                f"{rel!r} is a sensitive name and cannot be placed in "
                "the public site root (dotfiles, keys, config, log, "
                "backup and credential files are never served).",
                403, rel)

    # ------------------------------------------------------------------
    # Entries
    # ------------------------------------------------------------------

    def _entry(self, root, components, candidate, lst=None):
        rel = "/".join(components)
        if lst is None:
            lst = os.lstat(candidate)
        is_link = stat.S_ISLNK(lst.st_mode)
        if is_link:
            entry_type = "symlink"
            size = lst.st_size
        elif stat.S_ISDIR(lst.st_mode):
            entry_type = "folder"
            size = None
        elif stat.S_ISREG(lst.st_mode):
            entry_type = "file"
            size = lst.st_size
        else:
            entry_type = "other"
            size = lst.st_size
        name = components[-1] if components else (
            root["path"].name or root["label"])
        editable = False
        if entry_type == "file" and size <= self.max_edit_bytes:
            lower = name.lower()
            ext = lower.rsplit(".", 1)[1] if "." in lower[1:] else ""
            editable = (
                size == 0 or not ext or ext in TEXT_EXTENSIONS
                or lower in (".env", ".htaccess"))
            if root["kind"] == "site" and _is_sensitive_rel(components):
                editable = False
        public_url = None
        if (root["public_base"] and components
                and entry_type in ("file", "folder")
                and not _is_sensitive_rel(components)):
            public_url = root["public_base"].rstrip("/") + "/" + quote(
                rel, safe="/")
            if entry_type == "folder":
                public_url += "/"
        return {
            "name": name,
            "path": rel,
            "type": entry_type,
            "size": size,
            "modified_at": datetime.fromtimestamp(
                lst.st_mtime, tz=timezone.utc).isoformat(),
            "permissions": format(
                stat.S_IMODE(lst.st_mode), "o").zfill(3),
            "permissions_text": stat.filemode(lst.st_mode)[1:],
            "is_symlink": is_link,
            "editable": editable,
            "public_url": public_url,
        }

    # ------------------------------------------------------------------
    # Read operations
    # ------------------------------------------------------------------

    def list_entries(self, root_id, path="", q=None, sort="name",
                     order="asc", page=1, per_page=100):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        candidate, _real, _lst = self._existing(root, components)
        rel = "/".join(components)
        if not os.path.isdir(candidate):
            raise FileManagerError(
                "not_a_folder", f"{rel or '.'!r} is not a folder.",
                400, rel)
        entries = []
        try:
            with os.scandir(candidate) as scan:
                children = list(scan)
        except OSError as exc:
            raise _os_error(exc, f"Listing {rel or '.'}", rel) from exc
        for child in children:
            try:
                child_lst = child.stat(follow_symlinks=False)
            except OSError:
                continue  # vanished between scandir and stat
            entries.append(self._entry(
                root, components + [child.name], child.path, child_lst))
        if q:
            needle = q.lower()
            entries = [entry for entry in entries
                       if needle in entry["name"].lower()]
        reverse = order == "desc"
        if sort == "size":
            key = lambda e: (e["size"] if e["size"] is not None else -1,
                             e["name"].lower())
        elif sort == "modified":
            key = lambda e: (e["modified_at"], e["name"].lower())
        else:
            key = lambda e: e["name"].lower()
        # Folders first (file-manager convention), then the sort key;
        # desc reverses within each group, folders stay on top.
        folders = sorted((e for e in entries if e["type"] == "folder"),
                         key=key, reverse=reverse)
        rest = sorted((e for e in entries if e["type"] != "folder"),
                      key=key, reverse=reverse)
        entries = folders + rest
        total = len(entries)
        page = max(1, page)
        per_page = min(500, max(1, per_page))
        start = (page - 1) * per_page
        breadcrumb = [
            {"name": part, "path": "/".join(components[:idx + 1])}
            for idx, part in enumerate(components)
        ]
        return {
            "root": self._public_root(root),
            "path": rel,
            "breadcrumb": breadcrumb,
            "entries": entries[start:start + per_page],
            "total": total,
            "page": page,
            "per_page": per_page,
        }

    def info(self, root_id, path=""):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        candidate, _real, lst = self._existing(
            root, components, follow_final=False)
        entry = self._entry(root, components, candidate, lst)
        try:
            entry["owner"] = pwd.getpwuid(lst.st_uid).pw_name
        except (KeyError, OverflowError):
            entry["owner"] = str(lst.st_uid)
        try:
            entry["group"] = grp.getgrgid(lst.st_gid).gr_name
        except (KeyError, OverflowError):
            entry["group"] = str(lst.st_gid)
        return entry

    def _read_text_file(self, root, components):
        """Resolve a regular in-root file and return (real, bytes,
        lst). Enforces the edit size cap and strict UTF-8/no-NUL."""
        rel = "/".join(components)
        candidate, real, lst = self._existing(root, components)
        try:
            followed = os.stat(candidate)
        except OSError as exc:
            raise _os_error(exc, f"Accessing {rel}", rel) from exc
        if not stat.S_ISREG(followed.st_mode):
            raise FileManagerError(
                "not_a_file", f"{rel!r} is not a regular file.", 400, rel)
        if followed.st_size > self.max_edit_bytes:
            raise FileManagerError(
                "file_too_large",
                f"{rel!r} is {followed.st_size} bytes; the editor "
                f"limit is {self.max_edit_bytes} bytes.", 413, rel)
        try:
            with open(real, "rb") as handle:
                data = handle.read(self.max_edit_bytes + 1)
        except OSError as exc:
            raise _os_error(exc, f"Reading {rel}", rel) from exc
        if len(data) > self.max_edit_bytes:
            raise FileManagerError(
                "file_too_large",
                f"{rel!r} exceeds the editor limit of "
                f"{self.max_edit_bytes} bytes.", 413, rel)
        if b"\x00" in data:
            raise FileManagerError(
                "not_text",
                f"{rel!r} contains NUL bytes and is not a text file.",
                415, rel)
        try:
            content = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise FileManagerError(
                "not_text",
                f"{rel!r} is not valid UTF-8 text ({exc}).",
                415, rel) from exc
        return real, content, followed, lst

    def content(self, root_id, path):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        if not components:
            raise FileManagerError(
                "not_a_file", "The root itself is not a file.", 400, "")
        _real, text, followed, _lst = self._read_text_file(root, components)
        return {
            "name": components[-1],
            "path": "/".join(components),
            "content": text,
            "size": followed.st_size,
            "modified_at": datetime.fromtimestamp(
                followed.st_mtime, tz=timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Mutations
    # ------------------------------------------------------------------

    def _parent_dir(self, root, components):
        """Resolve the containing directory of a create/upload target;
        returns its lexical candidate path."""
        rel = "/".join(components)
        candidate, _real, _lst = self._existing(root, components)
        if not os.path.isdir(candidate):
            raise FileManagerError(
                "not_a_folder",
                f"{rel or '.'!r} is not a folder.", 400, rel)
        return candidate

    def create_file(self, root_id, path, name):
        root = self._get_root(root_id)
        parent = _validate_relpath(path)
        validate_name(name)
        components = parent + [name]
        self._check_sensitive(root, components)
        parent_candidate = self._parent_dir(root, parent)
        target = os.path.join(parent_candidate, name)
        rel = "/".join(components)
        try:
            fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                         0o644)
            if root["kind"] == "site":
                # Public files must be readable by the nginx worker
                # whatever the service umask is.
                os.fchmod(fd, 0o644)
        except OSError as exc:
            raise _os_error(exc, f"Creating file {rel}", rel) from exc
        os.close(fd)
        return self._entry(root, components, target)

    def create_folder(self, root_id, path, name):
        root = self._get_root(root_id)
        parent = _validate_relpath(path)
        validate_name(name)
        components = parent + [name]
        self._check_sensitive(root, components)
        parent_candidate = self._parent_dir(root, parent)
        target = os.path.join(parent_candidate, name)
        rel = "/".join(components)
        try:
            os.mkdir(target, 0o755)
            if root["kind"] == "site":
                os.chmod(target, 0o755)
        except OSError as exc:
            raise _os_error(exc, f"Creating folder {rel}", rel) from exc
        return self._entry(root, components, target)

    def write_content(self, root_id, path, content):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        rel = "/".join(components)
        if not components:
            raise FileManagerError(
                "not_a_file", "The root itself is not a file.", 400, "")
        self._check_sensitive(root, components)
        if not isinstance(content, str):
            raise FileManagerError(
                "not_text", "Content must be a string.", 400, rel)
        if "\x00" in content:
            raise FileManagerError(
                "not_text", "Content contains a NUL byte.", 415, rel)
        data = content.encode("utf-8")
        if len(data) > self.max_edit_bytes:
            raise FileManagerError(
                "file_too_large",
                f"Content is {len(data)} bytes; the editor limit is "
                f"{self.max_edit_bytes} bytes.", 413, rel)
        # Existing file must itself be editable text (never silently
        # truncate a large file or destroy a binary one via the
        # editor); a symlink edits its in-root target.
        real, _old, followed, _lst = self._read_text_file(root, components)
        directory = os.path.dirname(real)
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(prefix=".lmp-tmp-", dir=directory)
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, stat.S_IMODE(followed.st_mode))
            os.replace(tmp, real)
            tmp = None
        except OSError as exc:
            raise _os_error(exc, f"Writing {rel}", rel) from exc
        finally:
            if tmp is not None:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
        candidate, _real = self._resolve(root, components)
        return self._entry(root, components, candidate)

    def upload(self, root_id, path, overwrite, files):
        """Stream each upload to a temp file in the destination dir,
        then rename into place. Per-file failures are collected in
        ``errors``; the rest still upload. ``files`` items expose
        ``filename`` and a binary ``file`` object (UploadFile)."""
        root = self._get_root(root_id)
        parent = _validate_relpath(path)
        if not files:
            raise FileManagerError(
                "no_files", "No files were uploaded.", 400,
                "/".join(parent))
        if len(files) > self.max_files_per_upload:
            raise FileManagerError(
                "too_many_files",
                f"At most {self.max_files_per_upload} files can be "
                f"uploaded at once (got {len(files)}).", 400,
                "/".join(parent))
        parent_candidate = self._parent_dir(root, parent)
        uploaded = []
        errors = []
        for upload_file in files:
            raw_name = getattr(upload_file, "filename", "") or ""
            name = raw_name.replace("\\", "/").rstrip("/").split("/")[-1]
            try:
                entry = self._upload_one(
                    root, parent, parent_candidate, name, overwrite,
                    upload_file)
                uploaded.append(entry)
            except FileManagerError as exc:
                errors.append({
                    "name": name or raw_name,
                    "code": exc.code,
                    "message": exc.message,
                })
        return {"uploaded": uploaded, "errors": errors}

    def _upload_one(self, root, parent, parent_candidate, name,
                    overwrite, upload_file):
        validate_name(name)
        components = parent + [name]
        rel = "/".join(components)
        self._check_sensitive(root, components)
        target = os.path.join(parent_candidate, name)
        existing_mode = 0o644
        if os.path.lexists(target):
            if not overwrite:
                raise FileManagerError(
                    "already_exists",
                    f"{rel!r} already exists and overwrite is off.",
                    409, rel)
            lst = os.lstat(target)
            if stat.S_ISDIR(lst.st_mode):
                raise FileManagerError(
                    "not_a_file",
                    f"{rel!r} is a folder and cannot be overwritten "
                    "by an upload.", 400, rel)
            if stat.S_ISREG(lst.st_mode):
                existing_mode = stat.S_IMODE(lst.st_mode)
            # A symlink is replaced itself by the rename below; its
            # target is never written through.
        tmp = None
        total = 0
        try:
            fd, tmp = tempfile.mkstemp(prefix=".lmp-tmp-",
                                       dir=parent_candidate)
            with os.fdopen(fd, "wb") as out:
                source = upload_file.file
                while True:
                    chunk = source.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > self.max_upload_bytes:
                        raise FileManagerError(
                            "file_too_large",
                            f"{name!r} exceeds the upload limit of "
                            f"{self.max_upload_bytes} bytes.", 413, rel)
                    out.write(chunk)
                out.flush()
                os.fsync(out.fileno())
            os.chmod(tmp, existing_mode)
            os.replace(tmp, target)
            tmp = None
        except FileManagerError:
            raise
        except OSError as exc:
            raise _os_error(exc, f"Uploading {rel}", rel) from exc
        finally:
            if tmp is not None:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
        return self._entry(root, components, target)

    def rename(self, root_id, path, new_name):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        rel = "/".join(components)
        if not components:
            raise FileManagerError(
                "invalid_name", "The root itself cannot be renamed.",
                400, "")
        validate_name(new_name, rel)
        destination = components[:-1] + [new_name]
        self._check_sensitive(root, destination)
        candidate, _real, _lst = self._existing(
            root, components, follow_final=False)
        if new_name == components[-1]:
            return self._entry(root, components, candidate)
        target = os.path.join(os.path.dirname(candidate), new_name)
        dest_rel = "/".join(destination)
        if os.path.lexists(target):
            raise FileManagerError(
                "already_exists",
                f"{dest_rel!r} already exists.", 409, dest_rel)
        try:
            os.rename(candidate, target)
        except OSError as exc:
            raise _os_error(
                exc, f"Renaming {rel} to {dest_rel}", rel) from exc
        return self._entry(root, destination, target)

    def delete(self, root_id, path, recursive=False):
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        rel = "/".join(components)
        if not components:
            raise FileManagerError(
                "invalid_name", "The root itself cannot be deleted.",
                400, "")
        candidate, _real, lst = self._existing(
            root, components, follow_final=False)
        try:
            if stat.S_ISDIR(lst.st_mode):
                # A real directory (a symlink to a dir has S_ISLNK
                # here and is unlinked below, never followed).
                if recursive:
                    # rmtree unlinks symlinked dirs inside the tree;
                    # it never follows them out of the root.
                    shutil.rmtree(candidate)
                else:
                    os.rmdir(candidate)
            else:
                os.unlink(candidate)
        except OSError as exc:
            if exc.errno in (errno.ENOTEMPTY, errno.EEXIST) \
                    and stat.S_ISDIR(lst.st_mode):
                raise FileManagerError(
                    "folder_not_empty",
                    f"Folder {rel!r} is not empty; delete it "
                    "recursively to remove its contents.", 409,
                    rel) from exc
            raise _os_error(exc, f"Deleting {rel}", rel) from exc
        return {"deleted": True, "path": rel}

    def prepare_download(self, root_id, path):
        """Validate a download; returns (real_path, filename, size)."""
        root = self._get_root(root_id)
        components = _validate_relpath(path)
        rel = "/".join(components)
        if not components:
            raise FileManagerError(
                "not_a_file", "The root itself is not a file.", 400, "")
        candidate, real, _lst = self._existing(root, components)
        try:
            followed = os.stat(candidate)
        except OSError as exc:
            raise _os_error(exc, f"Accessing {rel}", rel) from exc
        if not stat.S_ISREG(followed.st_mode):
            raise FileManagerError(
                "not_a_file",
                f"{rel!r} is not a regular file and cannot be "
                "downloaded.", 400, rel)
        return real, components[-1], followed.st_size


def _parse_nginx_roots(text):
    """Yield (server_name label or None, root path) per server block.

    Deliberately tolerant: comments are stripped, braces matched
    textually, and anything unparsable is skipped — discovery must
    never crash on a hand-edited vhost."""
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        lines.append(re.sub(r"\s+#.*$", "", line))
    text = "\n".join(lines)
    results = []
    for match in re.finditer(r"\bserver\s*\{", text):
        depth = 0
        end = None
        for idx in range(match.end() - 1, len(text)):
            if text[idx] == "{":
                depth += 1
            elif text[idx] == "}":
                depth -= 1
                if depth == 0:
                    end = idx
                    break
        if end is None:
            continue
        block = text[match.end():end]
        # Only server-level directives: blank out nested location
        # blocks so a location root is not taken for the vhost root.
        block = _blank_nested_blocks(block)
        label = None
        name_match = re.search(r"\bserver_name\s+([^;]+);", block)
        if name_match:
            names = [n for n in name_match.group(1).split()
                     if n not in ("_",) and "$" not in n]
            if names:
                label = names[0].lstrip("*.")
        for root_match in re.finditer(r"\broot\s+([^;\s]+)\s*;", block):
            results.append((label, root_match.group(1).strip("\"'")))
    return results


def _blank_nested_blocks(block):
    """Replace nested ``{...}`` block bodies with spaces (keeping
    length), so only top-level directives remain visible."""
    chars = list(block)
    depth = 0
    for idx, ch in enumerate(chars):
        if ch == "{":
            depth += 1
            chars[idx] = " "
        elif ch == "}":
            depth = max(0, depth - 1)
            chars[idx] = " "
        elif depth > 0 and ch != "\n":
            chars[idx] = " "
    return "".join(chars)
