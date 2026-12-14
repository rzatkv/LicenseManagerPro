"""Database admin backend tests.

Most tests run against the real test SQLite database through HTTP
(the conftest client): identifier validation, parameterised row CRUD,
the SQL-runner guards, export/import and column/index DDL. MySQL-only
paths (databases create/delete, users) are exercised with a mocked
MySQL connection at the service level, since the suite runs on SQLite.
"""
from unittest.mock import MagicMock

import pytest

from main import app  # noqa: F401  (importing main registers the routes)
from services import database_admin as db_admin
from services.database_admin import (
    DatabaseValidationError,
    is_destructive,
    split_statements,
    validate_column_type,
    validate_identifier,
)

DB = "test"  # sqlite_db_name() of the conftest test.db


# ---------------------------------------------------------------------------
# Pure helpers: validation / splitting / destructive detection
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("name", ["users", "my_table_1", "a"])
def test_validate_identifier_ok(name):
    assert validate_identifier(name) == name


@pytest.mark.parametrize("bad", [
    "bad-name", "bad name", "users; DROP TABLE users", "users`", "",
    "a" * 65, "üser", "users.users",
])
def test_validate_identifier_rejects(bad):
    with pytest.raises(DatabaseValidationError):
        validate_identifier(bad)


@pytest.mark.parametrize("good", ["VARCHAR(255)", "INT", "TEXT",
                                  "DECIMAL(10,2)", "DATETIME",
                                  "VARCHAR(255) UNSIGNED"])
def test_validate_column_type_ok(good):
    assert validate_column_type(good)


@pytest.mark.parametrize("bad", ["VARCHAR(255); DROP TABLE x", "BLOBBER",
                                 "VARCHAR(255) ON UPDATE x", "", "INT(11) FOO"])
def test_validate_column_type_rejects(bad):
    with pytest.raises(DatabaseValidationError):
        validate_column_type(bad)


def test_split_statements_respects_quotes():
    assert split_statements(
        "INSERT INTO t VALUES ('a;b'); SELECT 1") == [
        "INSERT INTO t VALUES ('a;b')", "SELECT 1"]
    assert split_statements("SELECT '-- not a comment';") == [
        "SELECT '-- not a comment'"]
    assert split_statements("-- comment;\nSELECT 1") == ["SELECT 1"]
    assert split_statements("SELECT 1 /* ; */; SELECT 2") == [
        "SELECT 1", "SELECT 2"]
    assert split_statements("") == []


@pytest.mark.parametrize("sql,destructive", [
    ("DROP TABLE users", True),
    ("TRUNCATE TABLE users", True),
    ("DELETE FROM users", True),
    # Audit fix C-F2: a WHERE clause is NOT an exemption — WHERE 1=1
    # deletes the whole table, so every DELETE/UPDATE needs confirm.
    ("DELETE FROM users WHERE id = 1", True),
    ("DELETE FROM users WHERE 1=1", True),
    ("UPDATE users SET x = 1", True),
    ("UPDATE users SET x = 1 WHERE id = 2", True),
    ("REPLACE INTO users (id, x) VALUES (1, 2)", True),
    ("WITH _x AS (SELECT 1) DELETE FROM users", True),
    ("WITH _x AS (SELECT 1) UPDATE users SET x = 1", True),
    ("WITH _x AS (SELECT 1) SELECT * FROM users", False),
    ("SELECT * FROM users", False),
    ("DROP DATABASE foo", True),
])
def test_is_destructive(sql, destructive):
    assert is_destructive(sql) is destructive


# ---------------------------------------------------------------------------
# HTTP: browsing (SQLite)
# ---------------------------------------------------------------------------

def test_list_databases(client, auth_headers):
    response = client.get("/api/database/databases", headers=auth_headers)
    assert response.status_code == 200, response.text
    databases = response.json()["databases"]
    assert len(databases) == 1
    assert databases[0]["name"] == DB
    assert databases[0]["tables"] > 0
    assert databases[0]["size_bytes"] >= 0


def test_list_tables(client, auth_headers):
    response = client.get(f"/api/database/{DB}/tables",
                          headers=auth_headers)
    assert response.status_code == 200, response.text
    names = [t["name"] for t in response.json()["tables"]]
    assert "users" in names
    assert "system_settings" in names
    users = next(t for t in response.json()["tables"] if t["name"] == "users")
    assert users["rows"] >= 1  # the admin user
    assert users["engine"] == "sqlite"


def test_list_tables_unknown_db_404(client, auth_headers):
    response = client.get("/api/database/nope/tables", headers=auth_headers)
    assert response.status_code == 404


def test_list_tables_bad_identifier_400(client, auth_headers):
    response = client.get("/api/database/bad-name!/tables",
                          headers=auth_headers)
    assert response.status_code == 400


def test_get_rows_and_search(client, auth_headers):
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        headers=auth_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] >= 1
    assert body["page"] == 1
    assert body["per_page"] == 25
    assert any(c["name"] == "email" for c in body["columns"])
    assert any(r["email"] == "admin@example.com" for r in body["rows"])
    # Search across text columns.
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        params={"search": "admin@example.com"}, headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["total"] == 1
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        params={"search": "nobody-matches-this"}, headers=auth_headers)
    assert response.json()["total"] == 0
    # Sort + pagination.
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        params={"sort": "email", "dir": "desc", "per_page": 1},
        headers=auth_headers)
    assert response.status_code == 200
    assert len(response.json()["rows"]) == 1


def test_get_rows_bad_sort_400(client, auth_headers):
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        params={"sort": "no_such_col"}, headers=auth_headers)
    assert response.status_code == 400


def test_get_rows_sql_injection_attempt_is_just_a_search(client, auth_headers):
    # A search term that looks like SQL must be treated as a literal.
    response = client.get(
        f"/api/database/{DB}/tables/users/rows",
        params={"search": "' OR '1'='1"}, headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["total"] == 0


def test_get_structure(client, auth_headers):
    response = client.get(
        f"/api/database/{DB}/tables/users/structure",
        headers=auth_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert any(c["name"] == "email" for c in body["columns"])
    assert body["primary_key"] == ["id"]


# ---------------------------------------------------------------------------
# HTTP: row CRUD (parameterised) on system_settings
# ---------------------------------------------------------------------------

def test_row_crud_roundtrip(client, auth_headers):
    base = f"/api/database/{DB}/tables/system_settings/rows"
    create = client.post(base, headers=auth_headers,
                         json={"values": {"key": "dbadmin_probe",
                                          "value": "v1"}})
    assert create.status_code == 201, create.text
    assert create.json()["row"]["key"] == "dbadmin_probe"
    assert create.json()["row"]["value"] == "v1"
    update = client.put(base, headers=auth_headers,
                        json={"pk": {"key": "dbadmin_probe"},
                              "values": {"value": "v2"}})
    assert update.status_code == 200, update.text
    assert update.json()["row"]["value"] == "v2"
    rows = client.get(f"/api/database/{DB}/tables/system_settings/rows",
                      params={"search": "dbadmin_probe"},
                      headers=auth_headers).json()
    assert rows["total"] == 1
    assert rows["rows"][0]["value"] == "v2"
    delete = client.request("DELETE", base, headers=auth_headers,
                            json={"pk": {"key": "dbadmin_probe"}})
    assert delete.status_code == 204, delete.text
    rows = client.get(f"/api/database/{DB}/tables/system_settings/rows",
                      params={"search": "dbadmin_probe"},
                      headers=auth_headers).json()
    assert rows["total"] == 0


def test_row_crud_unknown_column_400(client, auth_headers):
    base = f"/api/database/{DB}/tables/system_settings/rows"
    response = client.post(base, headers=auth_headers,
                           json={"values": {"key": "x",
                                            "no_such_col": 1}})
    assert response.status_code == 400


def test_row_update_missing_pk_404(client, auth_headers):
    base = f"/api/database/{DB}/tables/system_settings/rows"
    response = client.put(base, headers=auth_headers,
                          json={"pk": {"key": "no-such-key"},
                                "values": {"value": "v"}})
    assert response.status_code == 404


def test_row_delete_missing_pk_404(client, auth_headers):
    base = f"/api/database/{DB}/tables/system_settings/rows"
    response = client.request("DELETE", base, headers=auth_headers,
                              json={"pk": {"key": "no-such-key"}})
    assert response.status_code == 404


def test_row_insert_into_system_schema_refused(client, auth_headers):
    # The mysql schema does not exist on SQLite, but the refusal must
    # come from the guard, not from a missing table.
    response = client.post(
        "/api/database/mysql/tables/user/rows",
        headers=auth_headers, json={"values": {"User": "x"}})
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# HTTP: columns / indexes (SQLite DDL)
# ---------------------------------------------------------------------------

def test_column_and_index_crud(client, auth_headers):
    table = f"/api/database/{DB}/tables/system_settings"
    add = client.post(f"{table}/columns", headers=auth_headers,
                      json={"name": "probe_col", "type": "TEXT",
                            "nullable": True})
    assert add.status_code == 201, add.text
    assert any(c["name"] == "probe_col" for c in add.json()["columns"])
    rename = client.put(f"{table}/columns/probe_col",
                        headers=auth_headers,
                        json={"name": "probe_col2"})
    assert rename.status_code == 200, rename.text
    assert any(c["name"] == "probe_col2" for c in rename.json()["columns"])
    index = client.post(f"{table}/indexes", headers=auth_headers,
                        json={"columns": ["probe_col2"], "unique": False})
    assert index.status_code == 201, index.text
    created = [i for i in index.json()["indexes"]
               if i["name"].startswith("idx_")]
    assert len(created) == 1
    index_name = created[0]["name"]
    delete_index = client.delete(
        f"{table}/indexes/{index_name}", headers=auth_headers)
    assert delete_index.status_code == 200, delete_index.text
    delete_col = client.delete(f"{table}/columns/probe_col2",
                               headers=auth_headers)
    assert delete_col.status_code == 200, delete_col.text
    assert not any(c["name"] == "probe_col2"
                   for c in delete_col.json()["columns"])


def test_column_type_change_on_sqlite_is_503(client, auth_headers):
    table = f"/api/database/{DB}/tables/system_settings"
    response = client.put(f"{table}/columns/value",
                          headers=auth_headers,
                          json={"type": "VARCHAR(10)"})
    assert response.status_code == 503


def test_add_column_bad_type_400(client, auth_headers):
    table = f"/api/database/{DB}/tables/system_settings"
    response = client.post(f"{table}/columns", headers=auth_headers,
                           json={"name": "bad_col",
                                 "type": "VARCHAR(10); DROP TABLE users"})
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# HTTP: SQL runner guards
# ---------------------------------------------------------------------------

def test_sql_select(client, auth_headers):
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "SELECT 1 AS one"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["columns"] == ["one"]
    assert body["rows"] == [{"one": 1}]
    assert body["affected_rows"] == 0
    assert body["truncated"] is False


def test_sql_multi_statement_rejected(client, auth_headers):
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "SELECT 1; SELECT 2"})
    assert response.status_code == 400
    assert "one" in response.json()["detail"].lower()


def test_sql_destructive_without_confirm_rejected(client, auth_headers):
    for sql in ("DELETE FROM system_settings",
                "DROP TABLE users",
                "TRUNCATE TABLE users"):
        response = client.post("/api/database/sql", headers=auth_headers,
                               json={"sql": sql})
        assert response.status_code == 400, sql
        assert "confirm" in response.json()["detail"].lower()


def test_sql_destructive_with_confirm_runs(client, auth_headers):
    client.post(
        f"/api/database/{DB}/tables/system_settings/rows",
        headers=auth_headers,
        json={"values": {"key": "dbadmin_drop_me", "value": "x"}})
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "DELETE FROM system_settings "
                                       "WHERE key = 'dbadmin_drop_me'",
                                 "confirm": True})
    assert response.status_code == 200, response.text
    assert response.json()["affected_rows"] == 1


def test_sql_system_schema_blocked(client, auth_headers):
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "SELECT * FROM mysql.user"})
    assert response.status_code == 400
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "SELECT 1", "database": "mysql"})
    assert response.status_code == 400


def test_sql_unknown_database_404(client, auth_headers):
    response = client.post("/api/database/sql", headers=auth_headers,
                           json={"sql": "SELECT 1", "database": "nope"})
    assert response.status_code == 404


# ---------------------------------------------------------------------------
# HTTP: export / import
# ---------------------------------------------------------------------------

def test_export_returns_sql_dump(client, auth_headers):
    response = client.get(f"/api/database/{DB}/export",
                          headers=auth_headers)
    assert response.status_code == 200, response.text
    assert "text/plain" in response.headers["content-type"]
    assert "attachment" in response.headers["content-disposition"]
    assert f"{DB}_export.sql" in response.headers["content-disposition"]
    assert "system_settings" in response.text
    assert "INSERT INTO" in response.text


def test_import_applies_statements(client, auth_headers):
    dump = (
        "CREATE TABLE import_probe (id INTEGER PRIMARY KEY, name TEXT);"
        "INSERT INTO import_probe VALUES (1, 'a');"
        "INSERT INTO import_probe VALUES (2, 'b');"
    )
    response = client.post("/api/database/import", headers=auth_headers,
                           json={"database": DB, "sql": dump})
    assert response.status_code == 200, response.text
    assert response.json()["applied_statements"] == 3
    rows = client.get(f"/api/database/{DB}/tables/import_probe/rows",
                      headers=auth_headers).json()
    assert rows["total"] == 2


def test_import_destructive_without_confirm_rejected(client, auth_headers):
    response = client.post("/api/database/import", headers=auth_headers,
                           json={"database": DB,
                                 "sql": "DROP TABLE users;"})
    assert response.status_code == 400
    assert "confirm" in response.json()["detail"].lower()


def test_import_into_system_schema_refused(client, auth_headers):
    response = client.post("/api/database/import", headers=auth_headers,
                           json={"database": "mysql",
                                 "sql": "SELECT 1;"})
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# HTTP: databases create/delete on SQLite (engine limitation)
# ---------------------------------------------------------------------------

def test_create_database_on_sqlite_is_503(client, auth_headers):
    response = client.post("/api/database/databases", headers=auth_headers,
                           json={"name": "newdb"})
    assert response.status_code == 503


def test_delete_database_system_schema_refused(client, auth_headers):
    response = client.delete("/api/database/databases/mysql",
                             headers=auth_headers)
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# HTTP: users on SQLite (MySQL only)
# ---------------------------------------------------------------------------

def test_users_on_sqlite_is_503(client, auth_headers):
    response = client.get("/api/database/users", headers=auth_headers)
    assert response.status_code == 503
    response = client.post("/api/database/users", headers=auth_headers,
                           json={"user": "app", "host": "%",
                                 "password": "secret"})
    assert response.status_code == 503


# ---------------------------------------------------------------------------
# HTTP: auth
# ---------------------------------------------------------------------------

def test_delete_primary_key_index_refused(client, auth_headers):
    structure = client.get(
        f"/api/database/{DB}/tables/system_settings/structure",
        headers=auth_headers).json()
    autoindex = next(
        (i["name"] for i in structure["indexes"]
         if i["name"].startswith("sqlite_autoindex_")), None)
    assert autoindex is not None  # the PRIMARY KEY backing index
    response = client.delete(
        f"/api/database/{DB}/tables/system_settings/indexes/{autoindex}",
        headers=auth_headers)
    assert response.status_code == 400
    assert "primary key" in response.json()["detail"].lower()


def test_database_requires_auth_and_admin(client, auth_headers):
    assert client.get("/api/database/databases").status_code == 401
    # The admin already exists (auth_headers fixture); register a viewer
    # with the admin token — a bare register would bootstrap an admin.
    response = client.post(
        "/api/auth/register",
        headers=auth_headers,
        json={"email": "viewer@example.com",
              "password": "viewerpass123", "role": "viewer"})
    assert response.status_code == 201, response.text
    login = client.post("/api/auth/login",
                        json={"email": "viewer@example.com",
                              "password": "viewerpass123"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/database/databases",
                      headers=headers).status_code == 403


# ---------------------------------------------------------------------------
# Service level: mocked MySQL paths (suite runs on SQLite)
# ---------------------------------------------------------------------------

def _mysql_conn():
    conn = MagicMock()
    conn.dialect.name = "mysql"
    # identifier_preparer.quote must behave like a real preparer.
    conn.dialect.identifier_preparer.quote.side_effect = (
        lambda name: f"`{name}`")
    return conn


def test_mysql_create_database_calls_ddl():
    conn = _mysql_conn()
    result = db_admin.create_database(conn, "shop")
    assert result["name"] == "shop"
    executed = " ".join(str(c.args[0]) for c in conn.execute.call_args_list)
    assert "CREATE DATABASE `shop`" in executed
    conn.commit.assert_called()


def test_mysql_create_database_bad_name():
    conn = _mysql_conn()
    with pytest.raises(DatabaseValidationError):
        db_admin.create_database(conn, "bad-name")
    conn.execute.assert_not_called()


def test_mysql_delete_database():
    conn = _mysql_conn()
    conn.execute.return_value.scalar.return_value = 1
    db_admin.delete_database(conn, "shop")
    executed = " ".join(str(c.args[0]) for c in conn.execute.call_args_list)
    assert "DROP DATABASE `shop`" in executed


def test_mysql_list_users_uses_mysql_user_table():
    conn = _mysql_conn()
    result = MagicMock()
    result.mappings.return_value.all.return_value = [
        {"user": "app", "host": "%"}]
    conn.execute.return_value = result
    assert db_admin.list_users(conn) == {"users": [{"user": "app",
                                                    "host": "%"}]}
    executed = str(conn.execute.call_args_list[0].args[0])
    assert "mysql.user" in executed


def test_mysql_create_user_validation():
    conn = _mysql_conn()
    with pytest.raises(DatabaseValidationError):
        db_admin.create_user(conn, "bad user!", "%", "secret")
    with pytest.raises(DatabaseValidationError):
        db_admin.create_user(conn, "app", "bad host!", "secret")
    with pytest.raises(DatabaseValidationError):
        db_admin.create_user(conn, "app", "%", "")
    conn.execute.assert_not_called()


def test_mysql_create_user_binds_password():
    conn = _mysql_conn()
    result = db_admin.create_user(conn, "app", "%", "s3cret")
    assert result == {"user": "app", "host": "%"}
    first = conn.execute.call_args_list[0]
    assert "CREATE USER 'app'@'%'" in str(first.args[0])
    # The password travels as a bind parameter, never in the SQL text.
    assert "s3cret" not in str(first.args[0])
    assert first.args[1] == {"password": "s3cret"}


def test_mysql_delete_user():
    conn = _mysql_conn()
    db_admin.delete_user(conn, "app", "%")
    executed = " ".join(str(c.args[0]) for c in conn.execute.call_args_list)
    assert "DROP USER 'app'@'%'" in executed


# ---------------------------------------------------------------------------
# Live 500 regression (2026-12-14): the page ran on the app connection
# (privileges only on the panel database) and MySQL-only SQL was never
# exercised by the SQLite suite.
# ---------------------------------------------------------------------------

def test_mysql_reserved_aliases_are_quoted():
    """ROWS is reserved in MySQL 8.0.2+/9: `TABLE_ROWS AS rows` is a
    syntax error there, which surfaced as a raw 500 live."""
    import inspect

    src = inspect.getsource(db_admin)
    assert "AS `rows`" in src
    assert "AS `tables`" in src
    assert "AS rows" not in src.replace("AS `rows`", "")


def test_router_maps_sqlalchemy_errors_to_503():
    """Access-denied etc. must surface as a clear 503, never raw 500."""
    from fastapi import HTTPException
    from sqlalchemy.exc import OperationalError

    from routers import database_admin as db_router

    def boom():
        raise OperationalError(
            "SELECT", {}, Exception(
                "(1142, \"SELECT command denied to user 'lmp'@'%' "
                "for table 'user'\")"))

    with pytest.raises(HTTPException) as caught:
        db_router._run(boom)
    assert caught.value.status_code == 503
    assert "denied" in caught.value.detail
    assert "--repair" in caught.value.detail


def test_installer_creates_database_admin_user():
    """install.sh must create the server-wide admin user on fresh
    install AND repair, and persist its credentials in backend/.env."""
    import pathlib

    script = (pathlib.Path(__file__).resolve().parents[2]
              / "installation" / "install.sh").read_text()
    assert 'DB_ADMIN_USER="${DB_USER}_admin"' in script
    # fresh install + repair both create/grant it
    assert script.count(
        'GRANT ALL PRIVILEGES ON *.* TO') >= 2
    assert "DB_ADMIN_PASSWORD=%s" in script


def test_installer_env_grep_cannot_kill_repair():
    """set -euo pipefail + grep-no-match in a command substitution
    killed the repair silently at Step 5 (live 2026-12-14)."""
    import pathlib

    script = (pathlib.Path(__file__).resolve().parents[2]
              / "installation" / "install.sh").read_text()
    assert "cut -d= -f2- || true" in script
