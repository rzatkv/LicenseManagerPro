"""File manager («مدیریت فایل») routes — prefix /api/files.

Categorized permissions, server-enforced on every endpoint, no
built-in role holds any of them by default (main admin via "*"; the
main admin grants per role in Roles):

- files:read     GET /roots, /list, /info, /content
- files:create   POST /file, /folder, /upload
- files:update   PUT /content, POST /rename
- files:delete   DELETE /entry
- files:download GET /download
(the per-page audit log tab is GET /api/audit-logs?scope=files,
gated by files:read)

Roots are discovered server-side (services/file_manager.py); the
client sends a root id + root-relative path only. Every mutation and
download is audit-logged as ``files.*`` (failures included) with
entity ``file`` and entity_id ``<root_id>:<relative path>``; file
content is never in audit details. Errors are
``{code, message, path?}`` with stable codes.
"""
from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from database import get_db
from models import User
from services.audit import log_audit
from services.file_manager import FileManagerError, FileManagerService
from utils.permissions import require_permission

router = APIRouter()


def get_file_service() -> FileManagerService:
    """Dependency hook — tests override it with tmp_path roots."""
    return FileManagerService()


def _raise(exc):
    raise HTTPException(status_code=exc.status_code,
                        detail=exc.detail) from exc


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except FileManagerError as exc:
        _raise(exc)


def _entity_id(root_id, path):
    return f"{root_id}:{path}"[:512]


def _logged(db, user, action, root_id, path, details, fn, *args,
            **kwargs):
    """Run a mutation/download, audit-logging success and failure
    (ftp pattern). ``details`` carries {root, path, ...} only —
    never file content."""
    try:
        result = fn(*args, **kwargs)
    except FileManagerError as exc:
        merged = dict(details)
        merged["error"] = exc.detail
        log_audit(db, user.email, action, "file",
                  _entity_id(root_id, path), merged, result="failure")
        _raise(exc)
    log_audit(db, user.email, action, "file",
              _entity_id(root_id, path), details)
    return result


def _body_field(body, key, default=None):
    if isinstance(body, dict):
        return body.get(key, default)
    return default


def _join_rel(path, name):
    path = (path or "").strip("/")
    name = name if isinstance(name, str) else ""
    return f"{path}/{name}" if path else name


# ---------------------------------------------------------------------------
# Read (files:read)
# ---------------------------------------------------------------------------

@router.get("/roots")
def get_roots(service: FileManagerService = Depends(get_file_service),
              _user: User = Depends(require_permission("files:read"))):
    return _run(service.roots)


@router.get("/list")
def list_entries(root: str = Query(...),
                 path: str = Query(default=""),
                 q: str | None = Query(default=None),
                 sort: str = Query(default="name"),
                 order: str = Query(default="asc"),
                 page: int = Query(default=1, ge=1),
                 per_page: int = Query(default=100, ge=1, le=500),
                 service: FileManagerService = Depends(get_file_service),
                 _user: User = Depends(require_permission("files:read"))):
    return _run(service.list_entries, root, path, q=q, sort=sort,
                order=order, page=page, per_page=per_page)


@router.get("/info")
def get_info(root: str = Query(...),
             path: str = Query(default=""),
             service: FileManagerService = Depends(get_file_service),
             _user: User = Depends(require_permission("files:read"))):
    return _run(service.info, root, path)


@router.get("/content")
def get_content(root: str = Query(...),
                path: str = Query(...),
                service: FileManagerService = Depends(get_file_service),
                _user: User = Depends(require_permission("files:read"))):
    return _run(service.content, root, path)


# ---------------------------------------------------------------------------
# Create (files:create)
# ---------------------------------------------------------------------------

@router.post("/file", status_code=201)
def create_file(body: dict = Body(...),
                db: Session = Depends(get_db),
                service: FileManagerService = Depends(get_file_service),
                current_user: User = Depends(
                    require_permission("files:create"))):
    root_id = _body_field(body, "root", "")
    path = _body_field(body, "path", "")
    name = _body_field(body, "name", "")
    rel = _join_rel(path if isinstance(path, str) else "", name)
    return _logged(
        db, current_user, "files.file.create", root_id, rel,
        {"root": root_id, "path": rel},
        service.create_file, root_id, path, name)


@router.post("/folder", status_code=201)
def create_folder(body: dict = Body(...),
                  db: Session = Depends(get_db),
                  service: FileManagerService = Depends(get_file_service),
                  current_user: User = Depends(
                      require_permission("files:create"))):
    root_id = _body_field(body, "root", "")
    path = _body_field(body, "path", "")
    name = _body_field(body, "name", "")
    rel = _join_rel(path if isinstance(path, str) else "", name)
    return _logged(
        db, current_user, "files.folder.create", root_id, rel,
        {"root": root_id, "path": rel},
        service.create_folder, root_id, path, name)


@router.post("/upload")
def upload_files(root: str = Form(...),
                 path: str = Form(default=""),
                 overwrite: str = Form(default="false"),
                 files: list[UploadFile] = File(default=[]),
                 files_bracket: list[UploadFile] = File(
                     default=[], alias="files[]"),
                 db: Session = Depends(get_db),
                 service: FileManagerService = Depends(get_file_service),
                 current_user: User = Depends(
                     require_permission("files:create"))):
    # Accept both multipart field names: "files" and "files[]".
    uploads = list(files or []) + list(files_bracket or [])
    overwrite_flag = str(overwrite).strip().lower() in (
        "true", "1", "yes")
    try:
        result = service.upload(root, path, overwrite_flag, uploads)
    except FileManagerError as exc:
        log_audit(db, current_user.email, "files.file.upload", "file",
                  _entity_id(root, path),
                  {"root": root, "path": path,
                   "overwrite": overwrite_flag, "error": exc.detail},
                  result="failure")
        _raise(exc)
    for entry in result["uploaded"]:
        log_audit(db, current_user.email, "files.file.upload", "file",
                  _entity_id(root, entry["path"]),
                  {"root": root, "path": entry["path"],
                   "size": entry["size"], "overwrite": overwrite_flag})
    for error in result["errors"]:
        rel = _join_rel(path, error["name"])
        log_audit(db, current_user.email, "files.file.upload", "file",
                  _entity_id(root, rel),
                  {"root": root, "path": rel,
                   "overwrite": overwrite_flag,
                   "error": {"code": error["code"],
                             "message": error["message"]}},
                  result="failure")
    return result


# ---------------------------------------------------------------------------
# Update (files:update)
# ---------------------------------------------------------------------------

@router.put("/content")
def put_content(body: dict = Body(...),
                db: Session = Depends(get_db),
                service: FileManagerService = Depends(get_file_service),
                current_user: User = Depends(
                    require_permission("files:update"))):
    root_id = _body_field(body, "root", "")
    path = _body_field(body, "path", "")
    content = _body_field(body, "content", "")
    rel = path if isinstance(path, str) else ""
    size = len(content.encode("utf-8")) if isinstance(content, str) \
        else None
    return _logged(
        db, current_user, "files.file.edit", root_id, rel,
        {"root": root_id, "path": rel, "size": size},
        service.write_content, root_id, path, content)


@router.post("/rename")
def rename_entry(body: dict = Body(...),
                 db: Session = Depends(get_db),
                 service: FileManagerService = Depends(get_file_service),
                 current_user: User = Depends(
                     require_permission("files:update"))):
    root_id = _body_field(body, "root", "")
    path = _body_field(body, "path", "")
    new_name = _body_field(body, "new_name", "")
    rel = path if isinstance(path, str) else ""
    parent = rel.rsplit("/", 1)[0] if "/" in rel.strip("/") else ""
    dest = _join_rel(parent, new_name)
    return _logged(
        db, current_user, "files.entry.rename", root_id, dest,
        {"root": root_id, "path": rel, "new_path": dest},
        service.rename, root_id, path, new_name)


# ---------------------------------------------------------------------------
# Delete (files:delete)
# ---------------------------------------------------------------------------

@router.delete("/entry")
def delete_entry(root: str = Query(...),
                 path: str = Query(...),
                 recursive: bool = Query(default=False),
                 db: Session = Depends(get_db),
                 service: FileManagerService = Depends(get_file_service),
                 current_user: User = Depends(
                     require_permission("files:delete"))):
    return _logged(
        db, current_user, "files.entry.delete", root, path,
        {"root": root, "path": path, "recursive": recursive},
        service.delete, root, path, recursive)


# ---------------------------------------------------------------------------
# Download (files:download)
# ---------------------------------------------------------------------------

@router.get("/download")
def download_file(root: str = Query(...),
                  path: str = Query(...),
                  db: Session = Depends(get_db),
                  service: FileManagerService = Depends(get_file_service),
                  current_user: User = Depends(
                      require_permission("files:download"))):
    real_path, filename, size = _logged(
        db, current_user, "files.file.download", root, path,
        {"root": root, "path": path},
        service.prepare_download, root, path)
    return FileResponse(
        real_path,
        media_type="application/octet-stream",
        filename=filename,
        headers={"X-Content-Type-Options": "nosniff",
                 "Content-Length": str(size)},
    )
