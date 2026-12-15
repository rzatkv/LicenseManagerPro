"""Products round (2026-12-15): product type, license prefix/length,
lock toggles, priced periods, version files, system currency.

Permissions: products:pricing / products:files are categorized and
default-none for built-in roles (jibit:read pattern) — a manager with
products:write still cannot see prices or files until granted.
"""
import re

import pytest


@pytest.fixture(autouse=True)
def _files_dir(tmp_path, monkeypatch):
    from services import product_files

    monkeypatch.setattr(product_files, "FILES_DIR", str(tmp_path / "product-files"))


def _create(client, headers, **overrides):
    body = {"name": "BotNotifier", "billing_cycles": ["monthly", "annual"]}
    body.update(overrides)
    response = client.post("/api/products", json=body, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _user_with_permissions(client, auth_headers, email, permissions):
    resp = client.post(
        "/api/roles",
        json={"name": f"Role for {email}", "permissions": permissions},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    resp = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role_id": resp.json()["id"]},
        headers=auth_headers,
    )
    assert resp.status_code == 201, resp.text
    login = client.post(
        "/api/auth/login", json={"email": email, "password": "userpass123"}
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_product_type_defaults_and_validation(client, auth_headers):
    created = _create(client, auth_headers)
    assert created["product_type"] == "license"
    assert created["lock_ip"] is True
    assert created["lock_domain"] is True
    assert created["lock_install_path"] is True
    assert created["user_can_view_install_path"] is False
    assert created["periods"] == []
    assert created["period_count"] == 0
    assert created["file_count"] == 0
    assert created["license_count"] == 0

    bad = client.post(
        "/api/products",
        json={"name": "Bad", "billing_cycles": ["monthly"], "product_type": "hosting"},
        headers=auth_headers,
    )
    assert bad.status_code == 400


def test_license_key_prefix_and_unique_length(client, auth_headers):
    product = _create(
        client,
        auth_headers,
        key_prefix="BotNotifier-",
        license_key_length=5,
        lock_ip=False,
        user_can_view_install_path=True,
    )
    # Trailing dash normalized away; the generator adds the separator.
    assert product["key_prefix"] == "BotNotifier"
    assert product["license_key_length"] == 5
    assert product["lock_ip"] is False
    assert product["user_can_view_install_path"] is True

    # Licenses admin API was removed (only public validate remains);
    # provisioning happens through the service layer (orders).
    from database import SessionLocal
    from schemas import LicenseCreateRequest
    from services import licenses as license_service

    db = SessionLocal()
    try:
        license_ = license_service.create_license(
            LicenseCreateRequest(product_id=product["id"],
                                 billing_cycle="monthly"), db)
        assert re.fullmatch(r"BotNotifier-[A-Z0-9]{5}", license_.key), license_.key
        reissued = license_service.reissue_license(license_.id, db)
        assert re.fullmatch(r"BotNotifier-[A-Z0-9]{5}", reissued.key)
    finally:
        db.close()


def test_key_prefix_validation(client, auth_headers):
    bad = client.post(
        "/api/products",
        json={
            "name": "Bad Prefix",
            "billing_cycles": ["monthly"],
            "key_prefix": "has space",
        },
        headers=auth_headers,
    )
    assert bad.status_code == 400


def test_lock_toggle_disables_enforcement(client, auth_headers):
    """lock_ip=False: a license locked to one IP validates from
    another IP; with the toggle on (default) it does not."""
    locked = _create(client, auth_headers, name="LockedApp")
    unlocked = _create(client, auth_headers, name="UnlockedApp", lock_ip=False)
    from database import SessionLocal
    from schemas import LicenseCreateRequest
    from services import licenses as license_service

    keys = {}
    db = SessionLocal()
    try:
        for product in (locked, unlocked):
            license_ = license_service.create_license(
                LicenseCreateRequest(
                    product_id=product["id"], billing_cycle="monthly",
                    allowed_ips=["203.0.113.10"]), db)
            keys[product["name"]] = license_.key
    finally:
        db.close()

    def validate(key):
        return client.post(
            "/api/licenses/validate", json={"key": key, "ip": "198.51.100.7"}
        )

    assert validate(keys["LockedApp"]).json()["valid"] is False
    assert validate(keys["UnlockedApp"]).json()["valid"] is True


def test_periods_crud_and_billing_cycle_sync(client, auth_headers):
    product = _create(
        client,
        auth_headers,
        periods=[
            {"cycle": "monthly", "price": 50000},
            {"cycle": "annual", "price": 500000},
            {"cycle": "custom", "duration_days": 45, "price": 70000, "label": "45 روزه"},
            {"cycle": "lifetime", "price": 2000000, "is_active": False},
        ],
    )
    assert [p["cycle"] for p in product["periods"]] == [
        "monthly",
        "annual",
        "custom",
        "lifetime",
    ]
    assert product["period_count"] == 4
    # Active standard cycles sync into billing_cycles (lifetime off).
    assert product["billing_cycles"] == ["monthly", "annual"]

    pid = product["id"]
    listed = client.get(f"/api/products/{pid}/periods", headers=auth_headers)
    assert listed.status_code == 200
    assert listed.json()[2]["duration_days"] == 45

    created = client.post(
        f"/api/products/{pid}/periods",
        json={"cycle": "quarterly", "price": 140000},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    period_id = created.json()["id"]
    assert "quarterly" in client.get(
        f"/api/products/{pid}", headers=auth_headers
    ).json()["billing_cycles"]

    updated = client.put(
        f"/api/products/{pid}/periods/{period_id}",
        json={"cycle": "quarterly", "price": 150000},
        headers=auth_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["price"] == 150000

    # Duplicate period and custom-without-days are rejected.
    dup = client.post(
        f"/api/products/{pid}/periods",
        json={"cycle": "monthly", "price": 1},
        headers=auth_headers,
    )
    assert dup.status_code == 400
    nodays = client.post(
        f"/api/products/{pid}/periods",
        json={"cycle": "custom", "price": 1},
        headers=auth_headers,
    )
    assert nodays.status_code == 400

    deleted = client.delete(
        f"/api/products/{pid}/periods/{period_id}", headers=auth_headers
    )
    assert deleted.status_code == 200

    # Replace-all via product update.
    replaced = client.put(
        f"/api/products/{pid}",
        json={"periods": [{"cycle": "semiannual", "price": 260000}]},
        headers=auth_headers,
    )
    assert replaced.status_code == 200, replaced.text
    assert [p["cycle"] for p in replaced.json()["periods"]] == ["semiannual"]
    assert replaced.json()["billing_cycles"] == ["semiannual"]


def test_product_filters(client, auth_headers):
    group = client.post(
        "/api/product-groups", json={"name": "Tools"}, headers=auth_headers
    ).json()
    _create(
        client,
        auth_headers,
        name="Alpha Tool",
        group_id=group["id"],
        periods=[{"cycle": "monthly", "price": 1000}],
    )
    _create(client, auth_headers, name="Beta", status="inactive")
    _create(client, auth_headers, name="Gamma", description="special widget")

    def names(params):
        resp = client.get("/api/products", params=params, headers=auth_headers)
        assert resp.status_code == 200, resp.text
        return [p["name"] for p in resp.json()]

    assert names({"search": "alpha"}) == ["Alpha Tool"]
    assert names({"search": "widget"}) == ["Gamma"]
    assert names({"status": "inactive"}) == ["Beta"]
    assert names({"group_id": group["id"]}) == ["Alpha Tool"]
    assert names({"group_id": 0}) == ["Beta", "Gamma"]
    assert names({"product_type": "license"}) == ["Alpha Tool", "Beta", "Gamma"]
    assert names({"has_periods": True}) == ["Alpha Tool"]
    assert names({"has_periods": False}) == ["Beta", "Gamma"]
    assert names({"has_files": False}) == ["Alpha Tool", "Beta", "Gamma"]
    assert (
        client.get(
            "/api/products", params={"product_type": "nope"}, headers=auth_headers
        ).status_code
        == 400
    )


def test_pricing_and_files_permissions_default_none(client, auth_headers):
    product = _create(
        client,
        auth_headers,
        periods=[{"cycle": "monthly", "price": 50000}],
    )
    # Manager-equivalent: products:write but neither new permission.
    manager = _user_with_permissions(
        client, auth_headers, "mgr2@example.com", ["products:write"]
    )
    listed = client.get("/api/products", headers=manager).json()
    assert listed[0]["periods"] == []  # prices hidden
    assert listed[0]["period_count"] == 1  # count still visible
    assert (
        client.get(f"/api/products/{product['id']}/periods", headers=manager).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/products/{product['id']}/periods",
            json={"cycle": "annual", "price": 1},
            headers=manager,
        ).status_code
        == 403
    )
    assert (
        client.put(
            f"/api/products/{product['id']}",
            json={"periods": [{"cycle": "annual", "price": 1}]},
            headers=manager,
        ).status_code
        == 403
    )
    assert (
        client.get(f"/api/products/{product['id']}/files", headers=manager).status_code
        == 403
    )
    # Plain product edit still works for the manager.
    assert (
        client.put(
            f"/api/products/{product['id']}",
            json={"description": "edited by manager"},
            headers=manager,
        ).status_code
        == 200
    )
    # Granted explicitly, pricing opens up.
    priced = _user_with_permissions(
        client,
        auth_headers,
        "priced@example.com",
        ["products:write", "products:pricing", "products:files"],
    )
    assert (
        client.get(f"/api/products/{product['id']}/periods", headers=priced).status_code
        == 200
    )
    assert client.get("/api/products", headers=priced).json()[0]["periods"]


def test_version_files_upload_download_delete(client, auth_headers):
    product = _create(client, auth_headers)
    pid = product["id"]

    uploaded = client.post(
        f"/api/products/{pid}/files",
        data={"version_label": "1.2.0"},
        files={"file": ("botnotifier-1.2.0.zip", b"PK\x03\x04fake-zip", "application/zip")},
        headers=auth_headers,
    )
    assert uploaded.status_code == 201, uploaded.text
    file_id = uploaded.json()["id"]
    assert uploaded.json()["version_label"] == "1.2.0"
    assert uploaded.json()["size_bytes"] == len(b"PK\x03\x04fake-zip")
    assert "stored_filename" not in uploaded.json()

    listed = client.get(f"/api/products/{pid}/files", headers=auth_headers)
    assert [f["id"] for f in listed.json()] == [file_id]
    assert (
        client.get(f"/api/products/{pid}", headers=auth_headers).json()["file_count"]
        == 1
    )
    assert [
        p["name"]
        for p in client.get(
            "/api/products", params={"has_files": True}, headers=auth_headers
        ).json()
    ] == ["BotNotifier"]

    downloaded = client.get(
        f"/api/products/{pid}/files/{file_id}/download", headers=auth_headers
    )
    assert downloaded.status_code == 200
    assert downloaded.content == b"PK\x03\x04fake-zip"
    assert "botnotifier-1.2.0.zip" in downloaded.headers["content-disposition"]
    assert downloaded.headers["x-content-type-options"] == "nosniff"

    # Script/web types and empty files are rejected.
    for name, content in (("shell.php", b"<?php"), ("page.html", b"<html>"), ("x.zip", b"")):
        rejected = client.post(
            f"/api/products/{pid}/files",
            data={"version_label": "9.9.9"},
            files={"file": (name, content, "application/octet-stream")},
            headers=auth_headers,
        )
        assert rejected.status_code == 400, (name, rejected.text)

    # A file id under the wrong product 404s.
    other = _create(client, auth_headers, name="Other")
    assert (
        client.get(
            f"/api/products/{other['id']}/files/{file_id}/download",
            headers=auth_headers,
        ).status_code
        == 404
    )

    deleted = client.delete(
        f"/api/products/{pid}/files/{file_id}", headers=auth_headers
    )
    assert deleted.status_code == 200
    assert client.get(f"/api/products/{pid}/files", headers=auth_headers).json() == []
    assert (
        client.get(
            f"/api/products/{pid}/files/{file_id}/download", headers=auth_headers
        ).status_code
        == 404
    )


def test_system_currency_setting(client, auth_headers):
    current = client.get("/api/settings/system_currency", headers=auth_headers)
    assert current.status_code == 200, current.text
    assert current.json()["value"] == "toman"

    saved = client.put(
        "/api/settings/system_currency",
        json={"key": "system_currency", "value": "rial"},
        headers=auth_headers,
    )
    assert saved.status_code == 200, saved.text
    assert (
        client.get("/api/settings/system_currency", headers=auth_headers).json()["value"]
        == "rial"
    )

    bad = client.put(
        "/api/settings/system_currency",
        json={"key": "system_currency", "value": "usd"},
        headers=auth_headers,
    )
    assert bad.status_code == 400

    # Switching the currency never converts stored period prices.
    product = _create(
        client, auth_headers, periods=[{"cycle": "monthly", "price": 50000}]
    )
    client.put(
        "/api/settings/system_currency",
        json={"key": "system_currency", "value": "toman"},
        headers=auth_headers,
    )
    periods = client.get(
        f"/api/products/{product['id']}/periods", headers=auth_headers
    ).json()
    assert periods[0]["price"] == 50000
