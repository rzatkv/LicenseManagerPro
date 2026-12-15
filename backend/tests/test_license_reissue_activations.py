"""License reissue + activation instances (v2.2), service layer since
the license CRUD endpoints were removed (2026-12-15). Public validate
is still exercised over HTTP."""

import pytest
from fastapi import HTTPException

from conftest import create_license_record
from database import SessionLocal
from services import licenses as license_service


def _create_product(client, auth_headers, **overrides):
    payload = {
        "name": "Panel",
        "billing_cycles": ["monthly", "annual"],
        "key_prefix": "PNL",
        "key_segments": 3,
        "key_segment_length": 4,
        "max_reissues": 1,
    }
    payload.update(overrides)
    response = client.post("/api/products", json=payload, headers=auth_headers)
    assert response.status_code == 201, response.text
    return response.json()


def _svc(fn, *args, **kwargs):
    """Service signatures are (license_id, db, ...) except
    deactivate_activation(license_id, activation_id, db)."""
    db = SessionLocal()
    try:
        if fn is license_service.deactivate_activation:
            return fn(args[0], args[1], db)
        return fn(args[0], db, *args[1:], **kwargs)
    finally:
        db.close()


def test_product_key_format(client, auth_headers):
    product = _create_product(client, auth_headers)
    lic = create_license_record(product_id=product["id"], billing_cycle="monthly")
    parts = lic["key"].split("-")
    assert parts[0] == "PNL"
    assert len(parts) == 4
    assert all(len(p) == 4 for p in parts[1:])


def test_reissue_replaces_key_and_counts(client, auth_headers):
    product = _create_product(client, auth_headers)
    lic = create_license_record(product_id=product["id"], billing_cycle="monthly")
    old_key = lic["key"]
    assert lic["reissue_count"] == 0

    new = _svc(license_service.reissue_license, lic["id"])
    assert new.key != old_key
    assert new.key.startswith("PNL-")
    assert new.reissue_count == 1

    # The old key no longer validates; the new one does (public API).
    response = client.post("/api/licenses/validate", json={"key": old_key})
    assert response.json()["valid"] is False
    response = client.post("/api/licenses/validate", json={"key": new.key})
    assert response.json()["valid"] is True

    # max_reissues=1: a second reissue is refused.
    with pytest.raises(HTTPException) as exc:
        _svc(license_service.reissue_license, lic["id"])
    assert exc.value.status_code == 400


def test_activation_instances(client, auth_headers):
    lic = create_license_record(product="Widget", max_activations=2)
    assert _svc(license_service.list_activations, lic["id"]) == []

    def activate(fp):
        return _svc(license_service.activate_license, lic["id"], fp, label=fp)

    r1 = activate("machine-a")
    assert r1.fingerprint == "machine-a"
    # Same fingerprint again: same record, no extra slot used.
    assert activate("machine-a").id == r1.id
    assert _svc(license_service.get_license, lic["id"]).activations == 1

    r2 = activate("machine-b")
    assert _svc(license_service.get_license, lic["id"]).activations == 2

    # Limit reached.
    with pytest.raises(HTTPException) as exc:
        activate("machine-c")
    assert exc.value.status_code == 400

    # Deactivate one instance: frees a slot.
    _svc(license_service.deactivate_activation, lic["id"], r2.id)
    assert _svc(license_service.get_license, lic["id"]).activations == 1
    assert activate("machine-c").fingerprint == "machine-c"

    # Unknown activation id.
    with pytest.raises(HTTPException) as exc:
        _svc(license_service.deactivate_activation, lic["id"], 9999)
    assert exc.value.status_code == 404


def test_validate_still_valid_after_activation_at_limit(client, auth_headers):
    """v3.0.6 (security, M1): the activation limit is enforced at
    activation time only, never by validate()."""
    lic = create_license_record(product="Widget", max_activations=1)
    _svc(license_service.activate_license, lic["id"], "fp-machine-1")
    valid = client.post("/api/licenses/validate", json={"key": lic["key"]})
    assert valid.status_code == 200
    assert valid.json()["valid"] is True, valid.text
    with pytest.raises(HTTPException) as exc:
        _svc(license_service.activate_license, lic["id"], "fp-machine-2")
    assert exc.value.status_code == 400
    assert "Activation limit reached" in exc.value.detail
