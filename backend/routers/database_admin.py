"""Database admin routes (admin only) — prefix /api/database.

Thin HTTP layer over services/database_admin.py: opens a connection from
the app's engine, maps service errors to HTTP statuses and audit-logs
every write. No settings keys are added and ApiDocs is untouched.

Deliberate omission: per-privilege GRANT/REVOKE editing is NOT offered.
User create/delete is included; privilege editing was left out rather
than half-built (see services/database_admin.py).
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

import config
from database import get_db
from models import User
from services.audit import log_audit
from services import database_admin as db_admin
from utils.auth import require_admin
from utils.permissions import require_permission

logger = logging.getLogger(__name__)

router = APIRouter()

_admin_engine = None


def _get_admin_engine():
    """Engine for the dedicated MySQL admin user, or None.

    The app user only holds privileges on the panel's own database, so
    server-wide work (other databases, mysql.user) needs the admin user
    install.sh creates (DB_ADMIN_USER / DB_ADMIN_PASSWORD in .env).
    """
    global _admin_engine
    if _admin_engine is not None:
        return _admin_engine
    if not (config.DB_ADMIN_USER and config.DB_ADMIN_PASSWORD):
        return None
    url = make_url(config.DATABASE_URL)
    if not url.drivername.startswith("mysql"):
        return None
    admin_url = url.set(username=config.DB_ADMIN_USER,
                        password=config.DB_ADMIN_PASSWORD,
                        database=None)
    _admin_engine = create_engine(admin_url, pool_pre_ping=True)
    return _admin_engine


def _conn(db: Session):
    """Admin connection when configured, else the app's engine."""
    engine = _get_admin_engine() or db.get_bind()
    return engine.connect()


def _db_error(exc: SQLAlchemyError) -> HTTPException:
    # Never a raw 500: surface the MySQL error (admin-only page) so the
    # cause is visible instead of a blank failure.
    logger.exception("database admin operation failed")
    orig = getattr(exc, "orig", None)
    detail = str(orig or exc).strip()
    if "denied" in detail.lower() or "privilege" in detail.lower():
        detail += (" — the database admin user is missing or lacks "
                   "privileges; run the installer with --repair to "
                   "create it.")
    return HTTPException(status_code=503, detail=detail[:500])


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except db_admin.DatabaseError as exc:
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc
    except SQLAlchemyError as exc:
        raise _db_error(exc) from exc


def _run_logged(fn, db, actor_email, action, entity, entity_id=None,
                details=None, *args, **kwargs):
    """Like _run, but a rejected mutation attempt is audit-logged as a
    failure row first (details carry the service error), then the
    mapped HTTP error is raised unchanged."""
    try:
        return fn(*args, **kwargs)
    except db_admin.DatabaseError as exc:
        merged = dict(details or {})
        merged["error"] = exc.detail
        log_audit(db, actor_email, action, entity, entity_id, merged,
                  result="failure")
        raise HTTPException(status_code=exc.status_code,
                            detail=exc.detail) from exc
    except SQLAlchemyError as exc:
        http_exc = _db_error(exc)
        merged = dict(details or {})
        merged["error"] = http_exc.detail
        log_audit(db, actor_email, action, entity, entity_id, merged,
                  result="failure")
        raise http_exc from exc


class DatabaseCreate(BaseModel):
    name: str


class DatabaseRename(BaseModel):
    new_name: str


class RowCreate(BaseModel):
    values: dict


class RowUpdate(BaseModel):
    pk: dict
    values: dict


class RowDelete(BaseModel):
    pk: dict


class ColumnCreate(BaseModel):
    name: str
    type: str
    nullable: bool = True
    default: object = None


class ColumnUpdate(BaseModel):
    name: str | None = None
    type: str | None = None
    nullable: bool | None = None
    default: object = None
    has_default: bool = False


class IndexCreate(BaseModel):
    columns: list[str]
    unique: bool = False
    name: str | None = None


class SqlRun(BaseModel):
    database: str | None = None
    sql: str
    confirm: bool = False


class ImportRun(BaseModel):
    database: str
    sql: str
    confirm: bool = False


class UserCreate(BaseModel):
    user: str
    host: str = "%"
    password: str


# -- databases ---------------------------------------------------------------

@router.get("/databases")
def list_databases(
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        return _run(db_admin.list_databases, conn)


@router.post("/databases", status_code=201)
def create_database(
    body: DatabaseCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.create_database, db, current_user.email,
                         "database.create", "database", body.name, None,
                         conn, body.name)
    log_audit(db, current_user.email, "database.create",
              "database", body.name)
    return result


@router.delete("/databases/{name}", status_code=204)
def delete_database(
    name: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        _run_logged(db_admin.delete_database, db, current_user.email,
                "database.delete", "database", name, None, conn, name)
    log_audit(db, current_user.email, "database.delete", "database", name)
    return Response(status_code=204)


@router.put("/databases/{name}/rename")
def rename_database(
    name: str,
    body: DatabaseRename,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.rename_database, db, current_user.email,
                         "database.rename", "database", name,
                         {"new_name": body.new_name},
                         conn, name, body.new_name)
    log_audit(db, current_user.email, "database.rename", "database", name,
              {"new_name": body.new_name})
    return result


# -- tables ---------------------------------------------------------------------

@router.get("/{db_name}/tables")
def list_tables(
    db_name: str,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        return _run(db_admin.list_tables, conn, db_name)


@router.get("/{db_name}/tables/{table}/rows")
def get_rows(
    db_name: str,
    table: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(25, ge=1, le=100),
    sort: str | None = Query(None),
    dir: str = Query("asc"),
    search: str | None = Query(None),
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        return _run(db_admin.get_table_rows, conn, db_name, table,
                    page, per_page, sort, dir, search)


@router.get("/{db_name}/tables/{table}/structure")
def get_structure(
    db_name: str,
    table: str,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        return _run(db_admin.get_table_structure, conn, db_name, table)


@router.post("/{db_name}/tables/{table}/rows", status_code=201)
def insert_row(
    db_name: str,
    table: str,
    body: RowCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.insert_row, db, current_user.email,
                         "database.row.create", "database_table",
                         f"{db_name}.{table}", body.values,
                         conn, db_name, table, body.values)
    log_audit(db, current_user.email, "database.row.create",
              "database_table", f"{db_name}.{table}", body.values)
    return result


@router.put("/{db_name}/tables/{table}/rows")
def update_row(
    db_name: str,
    table: str,
    body: RowUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.update_row, db, current_user.email,
                         "database.row.update", "database_table",
                         f"{db_name}.{table}",
                         {"pk": body.pk, "values": body.values},
                         conn, db_name, table, body.pk, body.values)
    log_audit(db, current_user.email, "database.row.update",
              "database_table", f"{db_name}.{table}",
              {"pk": body.pk, "values": body.values})
    return result


@router.delete("/{db_name}/tables/{table}/rows", status_code=204)
def delete_row(
    db_name: str,
    table: str,
    body: RowDelete,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        _run_logged(db_admin.delete_row, db, current_user.email,
                "database.row.delete", "database_table",
                f"{db_name}.{table}", {"pk": body.pk},
                conn, db_name, table, body.pk)
    log_audit(db, current_user.email, "database.row.delete",
              "database_table", f"{db_name}.{table}", {"pk": body.pk})
    return Response(status_code=204)


@router.post("/{db_name}/tables/{table}/columns", status_code=201)
def add_column(
    db_name: str,
    table: str,
    body: ColumnCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.add_column, db, current_user.email,
                         "database.column.create", "database_table",
                         f"{db_name}.{table}", body.model_dump(),
                         conn, db_name, table,
                         body.name, body.type, body.nullable, body.default)
    log_audit(db, current_user.email, "database.column.create",
              "database_table", f"{db_name}.{table}", body.model_dump())
    return result


@router.put("/{db_name}/tables/{table}/columns/{col}")
def update_column(
    db_name: str,
    table: str,
    col: str,
    body: ColumnUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(
            db_admin.update_column, db, current_user.email,
            "database.column.update", "database_table",
            f"{db_name}.{table}", body.model_dump(),
            conn, db_name, table, col,
            new_name=body.name, col_type=body.type,
            nullable=body.nullable, default=body.default,
            _has_default=body.has_default)
    log_audit(db, current_user.email, "database.column.update",
              "database_table", f"{db_name}.{table}", body.model_dump())
    return result


@router.delete("/{db_name}/tables/{table}/columns/{col}")
def delete_column(
    db_name: str,
    table: str,
    col: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.delete_column, db, current_user.email,
                         "database.column.delete", "database_table",
                         f"{db_name}.{table}", {"column": col},
                         conn, db_name, table, col)
    log_audit(db, current_user.email, "database.column.delete",
              "database_table", f"{db_name}.{table}", {"column": col})
    return result


@router.post("/{db_name}/tables/{table}/indexes", status_code=201)
def add_index(
    db_name: str,
    table: str,
    body: IndexCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.add_index, db, current_user.email,
                         "database.index.create", "database_table",
                         f"{db_name}.{table}", body.model_dump(),
                         conn, db_name, table,
                         body.columns, body.unique, body.name)
    log_audit(db, current_user.email, "database.index.create",
              "database_table", f"{db_name}.{table}", body.model_dump())
    return result


@router.delete("/{db_name}/tables/{table}/indexes/{name}")
def delete_index(
    db_name: str,
    table: str,
    name: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.delete_index, db, current_user.email,
                         "database.index.delete", "database_table",
                         f"{db_name}.{table}", {"index": name},
                         conn, db_name, table, name)
    log_audit(db, current_user.email, "database.index.delete",
              "database_table", f"{db_name}.{table}", {"index": name})
    return result


# -- SQL runner / export / import ---------------------------------------------

@router.post("/sql")
def run_sql(
    body: SqlRun,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.run_sql, db, current_user.email,
                         "database.sql.run", "database", body.database,
                         {"sql": body.sql[:500]},
                         conn, body.database, body.sql, body.confirm)
    log_audit(db, current_user.email, "database.sql.run",
              "database", body.database, {"sql": body.sql[:500]})
    return result


@router.get("/{db_name}/export")
def export_database(
    db_name: str,
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        dump = _run(db_admin.export_database, conn, db_name)
    return PlainTextResponse(
        content=dump,
        headers={"Content-Disposition":
                 f'attachment; filename="{db_name}_export.sql"'},
    )


@router.post("/import")
def import_sql(
    body: ImportRun,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.import_sql, db, current_user.email,
                         "database.import", "database", body.database,
                         None, conn, body.database, body.sql,
                         body.confirm)
    log_audit(db, current_user.email, "database.import",
              "database", body.database,
              {"applied_statements": result["applied_statements"]})
    return result


# -- MySQL users ---------------------------------------------------------------

@router.get("/users")
def list_users(
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("database:read")),
):
    with _conn(db) as conn:
        return _run(db_admin.list_users, conn)


@router.post("/users", status_code=201)
def create_user(
    body: UserCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        result = _run_logged(db_admin.create_user, db, current_user.email,
                         "database.user.create", "database_user",
                         f"{body.user}@{body.host}", None,
                         conn, body.user, body.host, body.password)
    log_audit(db, current_user.email, "database.user.create",
              "database_user", f"{body.user}@{body.host}")
    return result


@router.delete("/users", status_code=204)
def delete_user(
    user: str = Query(...),
    host: str = Query("%"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    with _conn(db) as conn:
        _run_logged(db_admin.delete_user, db, current_user.email,
                "database.user.delete", "database_user",
                f"{user}@{host}", None, conn, user, host)
    log_audit(db, current_user.email, "database.user.delete",
              "database_user", f"{user}@{host}")
    return Response(status_code=204)
