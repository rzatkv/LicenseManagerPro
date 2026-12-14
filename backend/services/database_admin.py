"""Database administration service (admin only).

Manages the MySQL server the panel uses (``config.DATABASE_URL``,
mysql+pymysql in production) — and, where feasible, the SQLite database
the test suite runs on, so the same code paths are exercised by tests.

* Identifiers (database / table / column / index names) are validated
  against ``^[A-Za-z0-9_]+$`` and quoted with the dialect's identifier
  preparer; values are ALWAYS bound parameters — user input is never
  interpolated into SQL. (The one exception is the raw SQL runner, where
  the admin deliberately types SQL; even there, statements are split and
  screened first.)
* The ``mysql`` / ``information_schema`` / ``performance_schema`` /
  ``sys`` system schemas are never written through the generic endpoints;
  MySQL users are managed only through the dedicated users endpoints.
* The SQL runner accepts exactly ONE statement; destructive statements
  (DROP / TRUNCATE / DELETE / UPDATE / REPLACE, including CTEs whose
  main statement is one of those) need ``confirm=true`` — a WHERE
  clause is NOT an exemption (``WHERE 1=1`` deletes everything);
  SELECT results are capped at 500 rows.
* Privilege and file operations are refused outright in the SQL runner
  and in imports (GRANT / REVOKE / CREATE|ALTER|DROP USER /
  SET PASSWORD / INTO OUTFILE|DUMPFILE / LOAD_FILE / LOAD DATA):
  MySQL users are managed only through the dedicated users endpoints,
  and the runner must never become a privilege-escalation or
  server-side file-access path.
* GRANT/REVOKE privilege editing is deliberately NOT built (see the
  router module docstring): creating/deleting users is included, but
  per-privilege editing was left out rather than half-built.

Dialect split: MySQL introspection uses information_schema / SHOW;
SQLite uses sqlite_master / PRAGMA. DDL that SQLite cannot do (CREATE /
DROP DATABASE, column type changes) returns a clear 400 instead of
failing obscurely.
"""
import logging
import re

from sqlalchemy import text

logger = logging.getLogger(__name__)

IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9_]+$")
MAX_IDENTIFIER_LEN = 64
SYSTEM_SCHEMAS = {"mysql", "information_schema", "performance_schema", "sys"}
HOST_RE = re.compile(r"^[A-Za-z0-9_.\-%]+$")

# Base types accepted for ADD / CHANGE COLUMN (the part before any "(n)").
COLUMN_BASE_TYPES = {
    "INT", "INTEGER", "BIGINT", "SMALLINT", "TINYINT", "MEDIUMINT",
    "DECIMAL", "NUMERIC", "FLOAT", "DOUBLE", "REAL",
    "VARCHAR", "CHAR", "TEXT", "MEDIUMTEXT", "LONGTEXT", "TINYTEXT",
    "DATE", "DATETIME", "TIMESTAMP", "TIME", "YEAR",
    "BOOLEAN", "BOOL", "BIT",
    "JSON", "BLOB", "MEDIUMBLOB", "LONGBLOB", "TINYBLOB",
    "ENUM", "SET",
}
_COLUMN_TYPE_RE = re.compile(r"^([A-Za-z]+)\s*(\(\s*[\d,\s]+\s*\))?\s*(.*)$")

ROW_CAP = 500          # SQL runner result cap
EXPORT_ROW_CAP = 5000  # rows per table in an export


class DatabaseError(Exception):
    """Base database-admin error; ``status_code`` is the HTTP status."""

    status_code = 400

    def __init__(self, detail: str, status_code: int | None = None):
        super().__init__(detail)
        self.detail = detail
        if status_code is not None:
            self.status_code = status_code


class DatabaseValidationError(DatabaseError):
    status_code = 400


class DatabaseNotFoundError(DatabaseError):
    status_code = 404


class DatabaseUnavailableError(DatabaseError):
    """Engine cannot do this (e.g. SQLite-only gap) — 503."""
    status_code = 503


# --------------------------------------------------------------------------
# Validation / quoting helpers (pure, unit-tested)
# --------------------------------------------------------------------------

def validate_identifier(name, kind: str = "name") -> str:
    """Database/table/column/index names: ``[A-Za-z0-9_]{1,64}`` only."""
    if not isinstance(name, str) or not name:
        raise DatabaseValidationError(f"invalid {kind}: must be a non-empty string")
    if len(name) > MAX_IDENTIFIER_LEN:
        raise DatabaseValidationError(
            f"invalid {kind}: {name!r} (max {MAX_IDENTIFIER_LEN} characters)")
    if not IDENTIFIER_RE.match(name):
        raise DatabaseValidationError(
            f"invalid {kind}: {name!r} "
            "(only letters, digits and underscore are allowed)")
    return name


def quote(conn, name: str) -> str:
    """Quote an identifier with the connection's dialect preparer."""
    return conn.dialect.identifier_preparer.quote(name)


def _is_mysql(conn) -> bool:
    return conn.dialect.name == "mysql"


def _is_sqlite(conn) -> bool:
    return conn.dialect.name == "sqlite"


def _require_mysql(conn, what: str) -> None:
    if not _is_mysql(conn):
        raise DatabaseUnavailableError(
            f"{what} is only available on MySQL (this panel database is "
            f"{conn.dialect.name})"
        )


def _forbid_system_schema(db_name: str, what: str = "write") -> None:
    if db_name.lower() in SYSTEM_SCHEMAS:
        raise DatabaseValidationError(
            f"refused: cannot {what} the system schema {db_name!r} "
            "through this endpoint"
        )


def validate_column_type(raw_type: str) -> str:
    """Validate a column type like ``VARCHAR(255)`` or ``INT``."""
    if not isinstance(raw_type, str) or not raw_type.strip():
        raise DatabaseValidationError("column type is required")
    raw = raw_type.strip()
    if len(raw) > 100 or ";" in raw or "`" in raw:
        raise DatabaseValidationError(f"invalid column type: {raw!r}")
    m = _COLUMN_TYPE_RE.match(raw)
    if not m or m.group(1).upper() not in COLUMN_BASE_TYPES:
        raise DatabaseValidationError(
            f"invalid column type: {raw!r} (unsupported base type)")
    base = m.group(1).upper()
    size = m.group(2) or ""
    rest = (m.group(3) or "").strip()
    # Trailing modifiers: only UNSIGNED / ZEROFILL are accepted.
    if rest and rest.upper() not in ("UNSIGNED", "ZEROFILL",
                                     "UNSIGNED ZEROFILL"):
        raise DatabaseValidationError(
            f"invalid column type: {raw!r} (unsupported modifier {rest!r})")
    return base + size + (f" {rest.upper()}" if rest else "")


def _sql_literal(value) -> str:
    """Render a Python value as a SQL literal (exports only)."""
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, (bytes, bytearray)):
        return "X'" + bytes(value).hex() + "'"
    text_value = str(value).replace("'", "''")
    return f"'{text_value}'"


def _jsonable(value):
    """Make a DB value JSON-safe for API responses."""
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).hex()
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def _rows_to_dicts(result) -> list[dict]:
    return [{k: _jsonable(v) for k, v in row.items()}
            for row in result.mappings().all()]


# --------------------------------------------------------------------------
# SQL splitting / screening (pure, unit-tested)
# --------------------------------------------------------------------------

def split_statements(sql: str) -> list[str]:
    """Split SQL into statements on ``;`` outside quotes/comments."""
    statements = []
    buf: list[str] = []
    i = 0
    n = len(sql or "")
    quote_char = None
    while i < n:
        ch = sql[i]
        two = sql[i:i + 2]
        if quote_char is not None:
            buf.append(ch)
            if ch == quote_char:
                # '' inside a string literal is an escaped quote.
                if i + 1 < n and sql[i + 1] == quote_char:
                    buf.append(sql[i + 1])
                    i += 2
                    continue
                quote_char = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            quote_char = ch
            buf.append(ch)
            i += 1
            continue
        if two == "--" and (i + 2 >= n or sql[i + 2] in " \t\r\n"):
            while i < n and sql[i] != "\n":
                i += 1
            continue
        if two == "/*":
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
            continue
        if ch == ";":
            stmt = "".join(buf).strip()
            if stmt:
                statements.append(stmt)
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        statements.append(tail)
    return statements


def _first_keyword(statement: str) -> str:
    stripped = statement.strip()
    stripped = re.sub(r"^\(\s*", "", stripped)
    m = re.match(r"([A-Za-z]+)", stripped)
    return m.group(1).upper() if m else ""


def _strip_sql_code(sql: str) -> str:
    """Return ``sql`` with comments and quoted-literal contents blanked.

    Screening (forbidden operations, destructive detection) runs on
    this, so a keyword hidden in a comment (``-- GRANT``) or inside a
    string literal (``INSERT ... VALUES ('GRANT')``) can neither hide
    a real operation nor trigger a false positive. Quotes and
    backticks are kept (as ``'`` / ``"`` / `` ` ``) so the statement
    shape survives; only the contents are replaced with spaces.
    """
    out: list[str] = []
    i = 0
    n = len(sql or "")
    while i < n:
        ch = sql[i]
        two = sql[i:i + 2]
        if ch in ("'", '"', "`"):
            out.append(ch)
            i += 1
            while i < n:
                if sql[i] == ch:
                    # '' inside a literal is an escaped quote.
                    if i + 1 < n and sql[i + 1] == ch:
                        out.append("  ")
                        i += 2
                        continue
                    out.append(ch)
                    i += 1
                    break
                out.append(" ")
                i += 1
            continue
        if two == "--" and (i + 2 >= n or sql[i + 2] in " \t\r\n"):
            while i < n and sql[i] != "\n":
                out.append(" ")
                i += 1
            continue
        if two == "/*":
            end = sql.find("*/", i + 2)
            if end == -1:
                out.extend(" " * (n - i))
                i = n
            else:
                out.extend(" " * (end + 2 - i))
                i = end + 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


# Privilege / file operations the SQL runner and imports must refuse
# outright (audit fix C-F1). Matched case-insensitively with word
# boundaries on comment/literal-stripped SQL, so `-- GRANT` cannot
# hide one and `'GRANT'` inside a value cannot fake one.
_FORBIDDEN_OPERATIONS = (
    (re.compile(r"\bGRANT\b", re.IGNORECASE), "GRANT"),
    (re.compile(r"\bREVOKE\b", re.IGNORECASE), "REVOKE"),
    (re.compile(r"\bCREATE\s+USER\b", re.IGNORECASE), "CREATE USER"),
    (re.compile(r"\bALTER\s+USER\b", re.IGNORECASE), "ALTER USER"),
    (re.compile(r"\bDROP\s+USER\b", re.IGNORECASE), "DROP USER"),
    (re.compile(r"\bSET\s+PASSWORD\b", re.IGNORECASE), "SET PASSWORD"),
    (re.compile(r"\bINTO\s+OUTFILE\b", re.IGNORECASE), "INTO OUTFILE"),
    (re.compile(r"\bINTO\s+DUMPFILE\b", re.IGNORECASE), "INTO DUMPFILE"),
    (re.compile(r"\bLOAD_FILE\b", re.IGNORECASE), "LOAD_FILE"),
    (re.compile(r"\bLOAD\s+DATA\b", re.IGNORECASE), "LOAD DATA"),
)


def find_forbidden_operation(statement: str) -> str | None:
    """The forbidden operation in ``statement`` (e.g. "GRANT"), or None.

    The check runs before any driver executes the statement, so it is
    driver-independent: it blocks on SQLite exactly as on MySQL.
    """
    code = _strip_sql_code(statement or "")
    for pattern, label in _FORBIDDEN_OPERATIONS:
        if pattern.search(code):
            return label
    return None


def _cte_main_keyword(code: str) -> str | None:
    """The main-statement keyword of a WITH ... statement, or None.

    Skips the CTE definitions (``name [(cols)] AS (balanced parens)``,
    comma-separated) and returns the first keyword after them, e.g.
    "DELETE" for ``WITH _x AS (SELECT 1) DELETE FROM t``. None when
    the CTE list cannot be parsed (callers then fail closed).
    """
    m = re.match(r"\s*WITH\s+(?:RECURSIVE\s+)?", code, re.IGNORECASE)
    if not m:
        return None
    i = m.end()
    n = len(code)
    while True:
        m = re.match(r"\s*(?:`[^`]*`|\"[^\"]*\"|'[^']*'|[A-Za-z0-9_]+)", code[i:])
        if not m:
            return None
        i += m.end()
        m = re.match(r"\s*\([^)]*\)\s*", code[i:])
        if m:
            i += m.end()
        m = re.match(r"\s*AS\s*\(", code[i:], re.IGNORECASE)
        if not m:
            return None
        i += m.end() - 1  # at the '('
        depth = 0
        while i < n:
            if code[i] == "(":
                depth += 1
            elif code[i] == ")":
                depth -= 1
                if depth == 0:
                    i += 1
                    break
            i += 1
        if depth != 0:
            return None
        m = re.match(r"\s*,", code[i:])
        if m:
            i += m.end()
            continue
        break
    m = re.match(r"\s*([A-Za-z]+)", code[i:])
    return m.group(1).upper() if m else None


def is_destructive(statement: str) -> bool:
    """True for statements that need confirm=true.

    DROP / TRUNCATE / DELETE / UPDATE / REPLACE always — a WHERE
    clause is NOT an exemption (``WHERE 1=1`` deletes the whole
    table, so it never counted as protection). A CTE whose main
    statement is destructive counts too (``WITH ... DELETE``).
    """
    code = _strip_sql_code(statement or "")
    keyword = _first_keyword(code)
    if keyword in ("DROP", "TRUNCATE", "DELETE", "UPDATE", "REPLACE"):
        return True
    if keyword == "WITH":
        main = _cte_main_keyword(code)
        if main is not None:
            return main in ("DROP", "TRUNCATE", "DELETE", "UPDATE", "REPLACE")
        # Unparseable CTE: fail closed when any destructive keyword
        # appears anywhere in the statement.
        return bool(re.search(
            r"\b(DELETE|UPDATE|REPLACE|DROP|TRUNCATE)\b", code, re.IGNORECASE))
    return False


def touches_system_schema(statement: str) -> bool:
    """True when the statement references a mysql.* system schema object."""
    return bool(re.search(
        r"(?i)(?:`|\"|')?(mysql|information_schema|performance_schema|sys)"
        r"(?:`|\"|')?\s*\.",
        statement or "",
    ))


def _single_statement(sql: str) -> str:
    statements = split_statements(sql or "")
    if not statements:
        raise DatabaseValidationError("no SQL statement given")
    if len(statements) > 1:
        raise DatabaseValidationError(
            "only one SQL statement is allowed per request "
            f"({len(statements)} given)"
        )
    return statements[0]


# --------------------------------------------------------------------------
# Introspection
# --------------------------------------------------------------------------

def sqlite_db_name(conn) -> str:
    """The SQLite 'database' name: the file stem, or 'main' for :memory:."""
    import os

    url_db = str(getattr(conn.engine.url, "database", "") or "")
    if not url_db or url_db == ":memory:":
        return "main"
    return os.path.splitext(os.path.basename(url_db))[0]


def list_databases(conn) -> dict:
    """Every database the connection can see (not just the app's own)."""
    if _is_mysql(conn):
        rows = _rows_to_dicts(conn.execute(text(
            "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA "
            "ORDER BY SCHEMA_NAME")))
        databases = []
        for row in rows:
            name = row["name"]
            stats = conn.execute(text(
                "SELECT COUNT(*) AS `tables`, "
                "COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS size_bytes "
                "FROM information_schema.TABLES "
                "WHERE TABLE_SCHEMA = :schema"),
                {"schema": name}).mappings().first()
            databases.append({
                "name": name,
                "tables": int(stats["tables"] or 0),
                "size_bytes": int(stats["size_bytes"] or 0),
            })
        return {"databases": databases}
    if _is_sqlite(conn):
        import os

        name = sqlite_db_name(conn)
        count = conn.execute(text(
            "SELECT COUNT(*) AS n FROM sqlite_master "
            "WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        ).scalar() or 0
        size = 0
        url_db = str(getattr(conn.engine.url, "database", "") or "")
        if url_db and url_db != ":memory:" and os.path.exists(url_db):
            size = os.path.getsize(url_db)
        return {"databases": [{"name": name, "tables": int(count),
                               "size_bytes": int(size)}]}
    raise DatabaseUnavailableError(
        f"database listing is not supported on {conn.dialect.name}")


def _check_database_exists(conn, db_name: str) -> None:
    if _is_mysql(conn):
        exists = conn.execute(text(
            "SELECT 1 FROM information_schema.SCHEMATA "
            "WHERE SCHEMA_NAME = :schema"),
            {"schema": db_name}).scalar()
        if not exists:
            raise DatabaseNotFoundError(f"no database named {db_name!r}")
    elif _is_sqlite(conn):
        if db_name != sqlite_db_name(conn):
            raise DatabaseNotFoundError(f"no database named {db_name!r}")


def _qualified(conn, db_name: str, table: str) -> str:
    """Qualified table reference: `db`.`table` on MySQL, `table` on SQLite."""
    if _is_mysql(conn):
        return f"{quote(conn, db_name)}.{quote(conn, table)}"
    return quote(conn, table)


def _check_table_exists(conn, db_name: str, table: str) -> None:
    _check_database_exists(conn, db_name)
    if _is_mysql(conn):
        exists = conn.execute(text(
            "SELECT 1 FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA = :schema AND TABLE_NAME = :table"),
            {"schema": db_name, "table": table}).scalar()
    else:
        exists = conn.execute(text(
            "SELECT 1 FROM sqlite_master "
            "WHERE type = 'table' AND name = :table"),
            {"table": table}).scalar()
    if not exists:
        raise DatabaseNotFoundError(
            f"no table {table!r} in database {db_name!r}")


def list_tables(conn, db_name: str) -> dict:
    db_name = validate_identifier(db_name, "database")
    _check_database_exists(conn, db_name)
    if _is_mysql(conn):
        rows = _rows_to_dicts(conn.execute(text(
            "SELECT TABLE_NAME AS name, TABLE_ROWS AS `rows`, "
            "DATA_LENGTH + INDEX_LENGTH AS size_bytes, "
            "ENGINE AS engine, TABLE_COLLATION AS collation "
            "FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA = :schema ORDER BY TABLE_NAME"),
            {"schema": db_name}))
        return {"tables": [{
            "name": r["name"],
            "rows": int(r["rows"] or 0),
            "size_bytes": int(r["size_bytes"] or 0),
            "engine": r["engine"],
            "collation": r["collation"],
        } for r in rows]}
    rows = _rows_to_dicts(conn.execute(text(
        "SELECT name FROM sqlite_master WHERE type = 'table' "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name")))
    # Per-table sizes come from dbstat when the build has it; a failed
    # probe must not poison the connection's transaction, so it runs in
    # a SAVEPOINT and degrades to 0 on any error.
    sizes: dict = {}
    try:
        with conn.begin_nested():
            for row in conn.execute(
                    text("SELECT name, SUM(pgsize) AS s FROM dbstat "
                         "GROUP BY name")).mappings().all():
                sizes[row["name"]] = row["s"]
    except Exception:  # noqa: BLE001 - dbstat may be unavailable
        sizes = {}
    tables = []
    for row in rows:
        name = row["name"]
        count = conn.execute(
            text(f"SELECT COUNT(*) FROM {quote(conn, name)}")).scalar() or 0
        tables.append({"name": name, "rows": int(count),
                       "size_bytes": int(sizes.get(name) or 0),
                       "engine": "sqlite",
                       "collation": None})
    return {"tables": tables}


def get_columns(conn, db_name: str, table: str) -> list[dict]:
    """Column metadata for a table (both dialects)."""
    db_name = validate_identifier(db_name, "database")
    table = validate_identifier(table, "table")
    _check_table_exists(conn, db_name, table)
    if _is_mysql(conn):
        rows = _rows_to_dicts(conn.execute(text(
            "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, "
            "IS_NULLABLE AS nullable, COLUMN_KEY AS `key`, "
            "COLUMN_DEFAULT AS `default`, EXTRA AS extra "
            "FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = :schema AND TABLE_NAME = :table "
            "ORDER BY ORDINAL_POSITION"),
            {"schema": db_name, "table": table}))
        return [{
            "name": r["name"],
            "type": r["type"],
            "nullable": str(r["nullable"]).upper() == "YES",
            "key": r["key"] or "",
            "default": r["default"],
            "extra": r["extra"] or "",
        } for r in rows]
    rows = _rows_to_dicts(conn.execute(
        text(f"PRAGMA table_info({quote(conn, table)})")))
    columns = []
    for r in rows:
        columns.append({
            "name": r["name"],
            "type": r["type"] or "",
            "nullable": not bool(r["notnull"]),
            "key": "PRI" if r["pk"] else "",
            "default": r["dflt_value"],
            "extra": "",
        })
    return columns


def get_indexes(conn, db_name: str, table: str) -> list[dict]:
    db_name = validate_identifier(db_name, "database")
    table = validate_identifier(table, "table")
    _check_table_exists(conn, db_name, table)
    if _is_mysql(conn):
        rows = _rows_to_dicts(conn.execute(text(
            "SELECT INDEX_NAME AS name, COLUMN_NAME AS `column`, "
            "NON_UNIQUE AS non_unique "
            "FROM information_schema.STATISTICS "
            "WHERE TABLE_SCHEMA = :schema AND TABLE_NAME = :table "
            "ORDER BY INDEX_NAME, SEQ_IN_INDEX"),
            {"schema": db_name, "table": table}))
        grouped: dict[str, dict] = {}
        for r in rows:
            entry = grouped.setdefault(r["name"], {
                "name": r["name"], "columns": [],
                "unique": not bool(r["non_unique"]),
            })
            entry["columns"].append(r["column"])
        return list(grouped.values())
    index_rows = _rows_to_dicts(conn.execute(
        text(f"PRAGMA index_list({quote(conn, table)})")))
    indexes = []
    for idx in index_rows:
        cols = _rows_to_dicts(conn.execute(
            text(f"PRAGMA index_info({quote(conn, idx['name'])})")))
        indexes.append({
            "name": idx["name"],
            "columns": [c["name"] for c in sorted(
                cols, key=lambda c: c["seqno"])],
            "unique": bool(idx["unique"]),
        })
    return indexes


def get_table_structure(conn, db_name: str, table: str) -> dict:
    columns = get_columns(conn, db_name, table)
    indexes = get_indexes(conn, db_name, table)
    primary_key = [c["name"] for c in columns if c["key"] == "PRI"]
    return {
        "columns": columns,
        "indexes": indexes,
        "primary_key": primary_key,
    }


# --------------------------------------------------------------------------
# Row browsing / CRUD
# --------------------------------------------------------------------------

def _validate_columns_exist(columns: list[dict], names, what: str) -> None:
    known = {c["name"] for c in columns}
    for name in names:
        validate_identifier(name, "column")
        if name not in known:
            raise DatabaseValidationError(
                f"unknown {what} column: {name!r}")


def get_table_rows(conn, db_name: str, table: str, page: int = 1,
                   per_page: int = 25, sort: str | None = None,
                   direction: str = "asc", search: str | None = None) -> dict:
    from database import escape_like

    columns = get_columns(conn, db_name, table)
    table = validate_identifier(table, "table")
    page = max(1, int(page or 1))
    per_page = min(100, max(1, int(per_page or 25)))
    direction = str(direction or "asc").lower()
    if direction not in ("asc", "desc"):
        raise DatabaseValidationError("dir must be 'asc' or 'desc'")
    if sort:
        _validate_columns_exist(columns, [sort], "sort")
    qualified = _qualified(conn, db_name, table)
    where = ""
    params: dict = {}
    if search:
        text_cols = [c["name"] for c in columns
                     if any(t in (c["type"] or "").upper()
                            for t in ("CHAR", "TEXT", "VARCHAR", "ENUM", "SET"))]
        if text_cols:
            like = f"%{escape_like(search)}%"
            clauses = []
            for i, col in enumerate(text_cols):
                key = f"search_{i}"
                clauses.append(f"{quote(conn, col)} LIKE :{key} ESCAPE '\\'")
                params[key] = like
            where = " WHERE " + " OR ".join(clauses)
    total = conn.execute(
        text(f"SELECT COUNT(*) FROM {qualified}{where}"), params).scalar() or 0
    order = ""
    if sort:
        order = f" ORDER BY {quote(conn, sort)} {direction.upper()}"
    result = conn.execute(
        text(f"SELECT * FROM {qualified}{where}{order} "
             f"LIMIT :limit OFFSET :offset"),
        {**params, "limit": per_page, "offset": (page - 1) * per_page})
    return {
        "columns": [{"name": c["name"], "type": c["type"]} for c in columns],
        "rows": _rows_to_dicts(result),
        "total": int(total),
        "page": page,
        "per_page": per_page,
    }


def _where_pk(conn, columns: list[dict], pk: dict) -> tuple[str, dict]:
    if not isinstance(pk, dict) or not pk:
        raise DatabaseValidationError("pk is required (object of column:value)")
    _validate_columns_exist(columns, list(pk.keys()), "pk")
    clauses = []
    params = {}
    for i, (col, value) in enumerate(pk.items()):
        key = f"pk_{i}"
        clauses.append(f"{quote(conn, col)} = :{key}")
        params[key] = value
    return " AND ".join(clauses), params


def _select_by_pk(conn, db_name: str, table: str,
                  columns: list[dict], pk: dict) -> dict | None:
    where, params = _where_pk(conn, columns, pk)
    qualified = _qualified(conn, db_name, table)
    result = conn.execute(
        text(f"SELECT * FROM {qualified} WHERE {where} LIMIT 1"), params)
    rows = _rows_to_dicts(result)
    return rows[0] if rows else None


def insert_row(conn, db_name: str, table: str, values: dict) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"),
                          "insert into")
    columns = get_columns(conn, db_name, table)
    if not isinstance(values, dict) or not values:
        raise DatabaseValidationError("values is required (object of column:value)")
    _validate_columns_exist(columns, list(values.keys()), "value")
    qualified = _qualified(conn, db_name, table)
    col_sql = ", ".join(quote(conn, c) for c in values)
    placeholders = ", ".join(f":v_{i}" for i in range(len(values)))
    params = {f"v_{i}": v for i, v in enumerate(values.values())}
    result = conn.execute(
        text(f"INSERT INTO {qualified} ({col_sql}) VALUES ({placeholders})"),
        params)
    conn.commit()
    pk_cols = [c["name"] for c in columns if c["key"] == "PRI"]
    row = None
    # Re-select by the generated id only when the PK was NOT supplied by
    # the caller (a supplied string PK, e.g. system_settings.key, must
    # never be overwritten with the SQLite rowid).
    if (len(pk_cols) == 1 and pk_cols[0] not in values
            and result.lastrowid is not None):
        row = _select_by_pk(conn, db_name, table, columns,
                            {pk_cols[0]: result.lastrowid})
    if row is None:
        row = dict(values)
        if (len(pk_cols) == 1 and pk_cols[0] not in row
                and result.lastrowid is not None):
            row[pk_cols[0]] = result.lastrowid
    return {"row": row}


def update_row(conn, db_name: str, table: str, pk: dict,
               values: dict) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"),
                          "update in")
    columns = get_columns(conn, db_name, table)
    if not isinstance(values, dict) or not values:
        raise DatabaseValidationError("values is required (object of column:value)")
    _validate_columns_exist(columns, list(values.keys()), "value")
    for col in pk:
        if col in values:
            raise DatabaseValidationError(
                "primary-key columns cannot be changed through values")
    qualified = _qualified(conn, db_name, table)
    set_sql = ", ".join(
        f"{quote(conn, c)} = :set_{i}" for i, c in enumerate(values))
    params = {f"set_{i}": v for i, v in enumerate(values.values())}
    where, pk_params = _where_pk(conn, columns, pk)
    params.update(pk_params)
    result = conn.execute(
        text(f"UPDATE {qualified} SET {set_sql} WHERE {where}"), params)
    if result.rowcount == 0:
        conn.rollback()
        raise DatabaseNotFoundError("no row matches the given pk")
    conn.commit()
    row = _select_by_pk(conn, db_name, table, columns, pk)
    return {"row": row if row is not None else dict(values)}


def delete_row(conn, db_name: str, table: str, pk: dict) -> None:
    _forbid_system_schema(validate_identifier(db_name, "database"),
                          "delete from")
    columns = get_columns(conn, db_name, table)
    qualified = _qualified(conn, db_name, table)
    where, params = _where_pk(conn, columns, pk)
    result = conn.execute(
        text(f"DELETE FROM {qualified} WHERE {where}"), params)
    if result.rowcount == 0:
        conn.rollback()
        raise DatabaseNotFoundError("no row matches the given pk")
    conn.commit()


# --------------------------------------------------------------------------
# Databases (MySQL only for create/delete/rename)
# --------------------------------------------------------------------------

def create_database(conn, name: str) -> dict:
    name = validate_identifier(name, "database")
    if name.lower() in SYSTEM_SCHEMAS:
        raise DatabaseValidationError(
            f"refused: cannot create the system schema {name!r}")
    _require_mysql(conn, "creating databases")
    conn.execute(text(
        f"CREATE DATABASE {quote(conn, name)} "
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"))
    conn.commit()
    return {"name": name, "tables": 0, "size_bytes": 0}


def delete_database(conn, name: str) -> None:
    name = validate_identifier(name, "database")
    _forbid_system_schema(name, "drop")
    _require_mysql(conn, "deleting databases")
    _check_database_exists(conn, name)
    conn.execute(text(f"DROP DATABASE {quote(conn, name)}"))
    conn.commit()


def rename_database(conn, name: str, new_name: str) -> dict:
    """Rename by creating the target, moving tables, dropping the old one.

    MySQL removed RENAME DATABASE, so this is the supported sequence.
    """
    name = validate_identifier(name, "database")
    new_name = validate_identifier(new_name, "database")
    _forbid_system_schema(name, "rename")
    if new_name.lower() in SYSTEM_SCHEMAS:
        raise DatabaseValidationError(
            f"refused: cannot rename to the system schema {new_name!r}")
    _require_mysql(conn, "renaming databases")
    _check_database_exists(conn, name)
    tables = list_tables(conn, name)["tables"]
    conn.execute(text(
        f"CREATE DATABASE {quote(conn, new_name)} "
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"))
    try:
        for table in tables:
            conn.execute(text(
                f"RENAME TABLE {quote(conn, name)}.{quote(conn, table['name'])} "
                f"TO {quote(conn, new_name)}.{quote(conn, table['name'])}"))
        conn.execute(text(f"DROP DATABASE {quote(conn, name)}"))
    except Exception:
        conn.rollback()
        raise
    conn.commit()
    return {"name": new_name, "tables": len(tables), "size_bytes": 0}


# --------------------------------------------------------------------------
# Columns / indexes (DDL)
# --------------------------------------------------------------------------

def _default_sql(value) -> str:
    """Render a column DEFAULT as a literal (validated, never raw input).

    Numbers pass through; recognised keywords pass through; anything else
    is a single-quoted string with quotes doubled. Semicolons are refused.
    """
    if value is None:
        return ""
    if isinstance(value, bool):
        return " DEFAULT 1" if value else " DEFAULT 0"
    if isinstance(value, (int, float)):
        return f" DEFAULT {value!r}"
    text_value = str(value).strip()
    if not text_value or ";" in text_value or "`" in text_value:
        raise DatabaseValidationError(
            f"invalid column default: {value!r}")
    if text_value.upper() in ("NULL", "CURRENT_TIMESTAMP"):
        return f" DEFAULT {text_value.upper()}"
    return " DEFAULT '" + text_value.replace("'", "''") + "'"


def add_column(conn, db_name: str, table: str, name: str, col_type: str,
               nullable: bool = True, default=None) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"), "alter")
    columns = get_columns(conn, db_name, table)
    name = validate_identifier(name, "column")
    if any(c["name"] == name for c in columns):
        raise DatabaseValidationError(f"column {name!r} already exists")
    sql_type = validate_column_type(col_type)
    default_sql = _default_sql(default)
    null_sql = " NULL" if nullable else " NOT NULL"
    if not nullable and default is None and _is_sqlite(conn):
        raise DatabaseValidationError(
            "SQLite cannot add a NOT NULL column without a default value")
    qualified = _qualified(conn, db_name, table)
    conn.execute(text(
        f"ALTER TABLE {qualified} ADD COLUMN {quote(conn, name)} "
        f"{sql_type}{null_sql}{default_sql}"))
    conn.commit()
    return {"columns": get_columns(conn, db_name, table)}


def update_column(conn, db_name: str, table: str, col: str,
                  new_name: str | None = None, col_type: str | None = None,
                  nullable: bool | None = None,
                  default=None, _has_default: bool = False) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"), "alter")
    columns = get_columns(conn, db_name, table)
    col = validate_identifier(col, "column")
    existing = next((c for c in columns if c["name"] == col), None)
    if existing is None:
        raise DatabaseNotFoundError(f"no column {col!r}")
    target_name = validate_identifier(new_name, "column") if new_name else col
    if target_name != col and any(c["name"] == target_name for c in columns):
        raise DatabaseValidationError(f"column {target_name!r} already exists")
    qualified = _qualified(conn, db_name, table)
    if _is_mysql(conn):
        sql_type = validate_column_type(col_type) if col_type else existing["type"]
        null_sql = ""
        if nullable is not None:
            null_sql = " NULL" if nullable else " NOT NULL"
        default_sql = _default_sql(default) if _has_default else ""
        conn.execute(text(
            f"ALTER TABLE {qualified} CHANGE COLUMN {quote(conn, col)} "
            f"{quote(conn, target_name)} {sql_type}{null_sql}{default_sql}"))
        conn.commit()
    else:
        # SQLite: only renames are supported; type/nullability changes
        # need a table rebuild, which is out of scope here.
        if col_type is not None or nullable is not None:
            raise DatabaseUnavailableError(
                "SQLite supports only renaming a column here; changing a "
                "column type needs a table rebuild")
        if target_name == col:
            raise DatabaseValidationError("nothing to change")
        conn.execute(text(
            f"ALTER TABLE {qualified} RENAME COLUMN "
            f"{quote(conn, col)} TO {quote(conn, target_name)}"))
        conn.commit()
    return {"columns": get_columns(conn, db_name, table)}


def delete_column(conn, db_name: str, table: str, col: str) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"), "alter")
    columns = get_columns(conn, db_name, table)
    col = validate_identifier(col, "column")
    if not any(c["name"] == col for c in columns):
        raise DatabaseNotFoundError(f"no column {col!r}")
    if len(columns) <= 1:
        raise DatabaseValidationError("refused: cannot drop the only column")
    qualified = _qualified(conn, db_name, table)
    conn.execute(text(
        f"ALTER TABLE {qualified} DROP COLUMN {quote(conn, col)}"))
    conn.commit()
    return {"columns": get_columns(conn, db_name, table)}


def add_index(conn, db_name: str, table: str, columns: list[str],
              unique: bool = False, name: str | None = None) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"), "alter")
    existing_columns = get_columns(conn, db_name, table)
    if not columns:
        raise DatabaseValidationError("columns is required (non-empty list)")
    _validate_columns_exist(existing_columns, columns, "index")
    index_name = (validate_identifier(name, "index") if name else
                  f"idx_{table}_{'_'.join(columns)}"[:MAX_IDENTIFIER_LEN])
    indexes = get_indexes(conn, db_name, table)
    if any(i["name"] == index_name for i in indexes):
        raise DatabaseValidationError(f"index {index_name!r} already exists")
    col_sql = ", ".join(quote(conn, c) for c in columns)
    unique_sql = "UNIQUE " if unique else ""
    if _is_mysql(conn):
        conn.execute(text(
            f"CREATE {unique_sql}INDEX {quote(conn, index_name)} "
            f"ON {_qualified(conn, db_name, table)} ({col_sql})"))
    else:
        conn.execute(text(
            f"CREATE {unique_sql}INDEX {quote(conn, index_name)} "
            f"ON {quote(conn, table)} ({col_sql})"))
    conn.commit()
    return {"indexes": get_indexes(conn, db_name, table)}


def delete_index(conn, db_name: str, table: str, name: str) -> dict:
    _forbid_system_schema(validate_identifier(db_name, "database"), "alter")
    get_columns(conn, db_name, table)  # 404 when the table is missing
    name = validate_identifier(name, "index")
    indexes = get_indexes(conn, db_name, table)
    if not any(i["name"] == name for i in indexes):
        raise DatabaseNotFoundError(f"no index {name!r}")
    # The primary-key backing index cannot be dropped (SQLite reports
    # "index associated with UNIQUE or PRIMARY KEY constraint cannot be
    # dropped"; MySQL refuses PRIMARY the same way) — refuse clearly.
    if _is_sqlite(conn) and name.startswith("sqlite_autoindex_"):
        raise DatabaseValidationError(
            f"refused: index {name!r} backs the primary key and cannot "
            "be dropped (drop the primary key instead)")
    if _is_mysql(conn) and name.upper() == "PRIMARY":
        raise DatabaseValidationError(
            "refused: the PRIMARY index cannot be dropped")
    if _is_mysql(conn):
        conn.execute(text(
            f"DROP INDEX {quote(conn, name)} "
            f"ON {_qualified(conn, db_name, table)}"))
    else:
        conn.execute(text(f"DROP INDEX {quote(conn, name)}"))
    conn.commit()
    return {"indexes": get_indexes(conn, db_name, table)}


# --------------------------------------------------------------------------
# SQL runner / export / import
# --------------------------------------------------------------------------

def run_sql(conn, database: str | None, sql: str,
            confirm: bool = False) -> dict:
    statement = _single_statement(sql)
    if touches_system_schema(statement):
        raise DatabaseValidationError(
            "refused: statements touching the mysql.* system schemas are "
            "blocked here (use the users endpoints for MySQL users)")
    forbidden = find_forbidden_operation(statement)
    if forbidden:
        raise DatabaseValidationError(
            f"refused: {forbidden} is not allowed in the SQL runner "
            "(privilege and file operations are blocked; use the "
            "dedicated users endpoints for MySQL users)")
    if database:
        db_name = validate_identifier(database, "database")
        if db_name.lower() in SYSTEM_SCHEMAS:
            raise DatabaseValidationError(
                f"refused: cannot run SQL against the system schema {db_name!r}")
        _check_database_exists(conn, db_name)
        if _is_mysql(conn):
            conn.exec_driver_sql(f"USE {quote(conn, db_name)}")
    if is_destructive(statement) and not confirm:
        raise DatabaseValidationError(
            "this statement is destructive (DROP / TRUNCATE / DELETE / "
            "UPDATE / REPLACE). Pass confirm=true to run it.",
        )
    keyword = _first_keyword(statement)
    # exec_driver_sql: the statement is admin-typed SQL, so it must not
    # be parsed for :bind params (a ':' inside a string literal or a
    # cast would otherwise break it).
    result = conn.exec_driver_sql(statement)
    if keyword in ("SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN"):
        columns = list(result.keys())
        rows = _rows_to_dicts(result)
        truncated = len(rows) > ROW_CAP
        return {
            "columns": columns,
            "rows": rows[:ROW_CAP],
            "affected_rows": 0,
            "truncated": truncated,
        }
    affected = result.rowcount if result.rowcount is not None and result.rowcount >= 0 else 0
    conn.commit()
    return {"columns": [], "rows": [], "affected_rows": int(affected),
            "truncated": False}


def export_database(conn, db_name: str) -> str:
    """A text/plain SQL dump (schema + rows, capped per table)."""
    db_name = validate_identifier(db_name, "database")
    _check_database_exists(conn, db_name)
    lines = [
        f"-- LicenseManagerPro export of database `{db_name}`",
        "-- Generated by the database admin page.",
        "",
    ]
    tables = list_tables(conn, db_name)["tables"]
    for table in tables:
        name = table["name"]
        lines.append(f"-- Table `{name}`")
        if _is_mysql(conn):
            create = conn.execute(text(
                f"SHOW CREATE TABLE {_qualified(conn, db_name, name)}")
            ).mappings().first()
            create_sql = (create.get("Create Table") or "") if create else ""
            lines.append(f"DROP TABLE IF EXISTS {quote(conn, name)};")
            if create_sql:
                lines.append(create_sql.rstrip(";") + ";")
        else:
            row = conn.execute(text(
                "SELECT sql FROM sqlite_master "
                "WHERE type = 'table' AND name = :table"),
                {"table": name}).mappings().first()
            if row and row.get("sql"):
                lines.append(f"DROP TABLE IF EXISTS {quote(conn, name)};")
                lines.append(row["sql"].rstrip(";") + ";")
        columns = get_columns(conn, db_name, name)
        col_names = [c["name"] for c in columns]
        result = conn.execute(text(
            f"SELECT * FROM {_qualified(conn, db_name, name)} "
            f"LIMIT {EXPORT_ROW_CAP + 1}"))
        rows = result.mappings().all()
        truncated = len(rows) > EXPORT_ROW_CAP
        for row in rows[:EXPORT_ROW_CAP]:
            values = ", ".join(_sql_literal(row[c]) for c in col_names)
            cols = ", ".join(quote(conn, c) for c in col_names)
            lines.append(
                f"INSERT INTO {quote(conn, name)} ({cols}) "
                f"VALUES ({values});")
        if truncated:
            lines.append(
                f"-- TRUNCATED: table `{name}` has more than "
                f"{EXPORT_ROW_CAP} rows; only the first {EXPORT_ROW_CAP} "
                "were exported.")
        lines.append("")
    return "\n".join(lines)


def import_sql(conn, database: str, sql: str, confirm: bool = False) -> dict:
    """Apply a multi-statement SQL dump to ``database``."""
    db_name = validate_identifier(database, "database")
    _forbid_system_schema(db_name, "import into")
    _check_database_exists(conn, db_name)
    statements = split_statements(sql or "")
    if not statements:
        raise DatabaseValidationError("no SQL statements given")
    for stmt in statements:
        if touches_system_schema(stmt):
            raise DatabaseValidationError(
                "refused: statements touching the mysql.* system schemas "
                "are blocked here")
        forbidden = find_forbidden_operation(stmt)
        if forbidden:
            raise DatabaseValidationError(
                f"refused: {forbidden} is not allowed in an import "
                "(privilege and file operations are blocked; use the "
                "dedicated users endpoints for MySQL users)")
        if is_destructive(stmt) and not confirm:
            raise DatabaseValidationError(
                "this import contains a destructive statement (DROP / "
                "TRUNCATE / DELETE / UPDATE / REPLACE). Pass "
                "confirm=true to apply it.")
    if _is_mysql(conn):
        conn.exec_driver_sql(f"USE {quote(conn, db_name)}")
    applied = 0
    try:
        for stmt in statements:
            conn.exec_driver_sql(stmt)
            applied += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return {"applied_statements": applied}


# --------------------------------------------------------------------------
# MySQL users (MySQL only — no GRANT/REVOKE editor by design)
# --------------------------------------------------------------------------

def list_users(conn) -> dict:
    _require_mysql(conn, "user management")
    rows = _rows_to_dicts(conn.execute(text(
        "SELECT User AS user, Host AS host FROM mysql.user "
        "ORDER BY User, Host")))
    return {"users": rows}


def create_user(conn, user: str, host: str, password: str) -> dict:
    _require_mysql(conn, "user management")
    if not isinstance(user, str) or not IDENTIFIER_RE.match(user or ""):
        raise DatabaseValidationError(
            f"invalid user: {user!r} (letters, digits and underscore only)")
    if not isinstance(host, str) or not HOST_RE.match(host or ""):
        raise DatabaseValidationError(
            f"invalid host: {host!r}")
    if not isinstance(password, str) or not password:
        raise DatabaseValidationError("password is required")
    if len(password) > 256:
        raise DatabaseValidationError("password is too long (max 256)")
    # User/host are validated identifiers (no quotes possible), so they
    # are safe to place in the statement; the password is a bind param.
    conn.execute(
        text(f"CREATE USER '{user}'@'{host}' IDENTIFIED BY :password"),
        {"password": password})
    conn.execute(text("FLUSH PRIVILEGES"))
    conn.commit()
    return {"user": user, "host": host}


def delete_user(conn, user: str, host: str) -> None:
    _require_mysql(conn, "user management")
    if not isinstance(user, str) or not IDENTIFIER_RE.match(user or ""):
        raise DatabaseValidationError(
            f"invalid user: {user!r} (letters, digits and underscore only)")
    if not isinstance(host, str) or not HOST_RE.match(host or ""):
        raise DatabaseValidationError(
            f"invalid host: {host!r}")
    result = conn.execute(text(f"DROP USER '{user}'@'{host}'"))
    if result.rowcount == 0:
        # MySQL reports 0 affected rows when the user did not exist only
        # on some versions; verify explicitly instead of trusting it.
        exists = conn.execute(text(
            "SELECT 1 FROM mysql.user WHERE User = :user AND Host = :host"),
            {"user": user, "host": host}).scalar()
        if exists:
            conn.rollback()
            raise DatabaseError("could not delete user")
    conn.execute(text("FLUSH PRIVILEGES"))
    conn.commit()
