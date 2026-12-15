"""License records + verification (2026-12-15): no license CRUD over
HTTP; records are seeded through the service layer and checked through
the public validate endpoint."""

import pytest
from fastapi import HTTPException

from conftest import create_license_record


def test_create_license_record_generates_key(client, auth_headers):
    data = create_license_record(product="Test Product", expires_in_days=30)
    assert data["key"] and "-" in data["key"]
    assert data["status"] == "active"
    assert data["product"] == "Test Product"


def test_create_license_record_duplicate_key_rejected(client, auth_headers):
    create_license_record(product="Widget", key="DUP-LIC-KEY-0001")
    with pytest.raises(HTTPException) as exc:
        create_license_record(product="Other", key="DUP-LIC-KEY-0001")
    assert exc.value.status_code == 400


def test_expired_status_is_derived(client, auth_headers):
    data = create_license_record(product="Widget", key="EXP-LIC-0001", expires_in_days=-1)
    assert data["status"] == "expired"
    body = client.post("/api/licenses/validate", json={"key": "EXP-LIC-0001"}).json()
    assert body["valid"] is False
    assert body["detail"] == "License has expired"


def test_validate_license(client, auth_headers):
    lic = create_license_record(product="Widget", key="VAL-LIC-0001")
    body = client.post("/api/licenses/validate", json={"key": lic["key"]}).json()
    assert body["valid"] is True
    assert body["detail"] == "License is valid"
    assert body["license"]["product"] == "Widget"
    assert "key" not in body["license"]
    missing = client.post("/api/licenses/validate", json={"key": "VAL-NOPE-0001"}).json()
    assert missing["valid"] is False
    assert missing["license"] is None


def test_inactive_license_does_not_validate(client, auth_headers):
    create_license_record(product="Widget", key="INA-LIC-0001", status="inactive")
    body = client.post("/api/licenses/validate", json={"key": "INA-LIC-0001"}).json()
    assert body["valid"] is False
    assert body["detail"] == "License is inactive"
