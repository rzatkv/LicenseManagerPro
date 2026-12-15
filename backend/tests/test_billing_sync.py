"""Billing-cycle sync (v2.3): creating/renewing/updating a license
record with a valid cycle the product does not list yet adds the cycle
to the product automatically. Unknown cycles are rejected (422).
Service-layer tests since the license CRUD endpoints were removed
(2026-12-15); only public verification remains over HTTP."""

from datetime import UTC, datetime

import pytest
from fastapi import HTTPException

from conftest import create_license_record
from database import SessionLocal
from schemas import LicenseUpdateRequest
from services import licenses as license_service
from services.licenses import add_months


def _create_product(client, auth_headers, cycles=None):
    response = client.post(
        "/api/products",
        json={"name": "SyncProd", "billing_cycles": cycles or ["monthly"]},
        headers=auth_headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _get_product(client, auth_headers, product_id):
    response = client.get(f"/api/products/{product_id}", headers=auth_headers)
    assert response.status_code == 200, response.text
    return response.json()


def _create_license(client, auth_headers, product_id, cycle, **overrides):
    return create_license_record(product_id=product_id, billing_cycle=cycle, **overrides)


def _renew(license_id, **kwargs):
    db = SessionLocal()
    try:
        return license_service.serialize_license(
            license_service.renew_license(license_id, db, **kwargs)
        )
    finally:
        db.close()


def _update(license_id, **kwargs):
    db = SessionLocal()
    try:
        return license_service.serialize_license(
            license_service.update_license(
                license_id, LicenseUpdateRequest(**kwargs), db
            )
        )
    finally:
        db.close()


def _now():
    return datetime.now(UTC).replace(tzinfo=None)


def test_create_with_cycle_not_on_product_syncs_it(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    created = _create_license(client, auth_headers, product["id"], "annual")
    assert created["billing_cycle"] == "annual"
    # Expiry follows the cycle sent (12 calendar months from creation).
    actual = datetime.fromisoformat(created["expires_at"])
    assert actual.date() == add_months(_now(), 12).date()
    # The product gained the cycle (order preserved, nothing dropped).
    updated = _get_product(client, auth_headers, product["id"])
    assert updated["billing_cycles"] == ["monthly", "annual"]


def test_create_with_unknown_cycle_rejected_422(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    with pytest.raises(HTTPException) as exc:
        _create_license(client, auth_headers, product["id"], "triennial")
    assert exc.value.status_code == 422
    assert "Invalid billing_cycle" in exc.value.detail
    assert "triennial" in exc.value.detail
    # The failed create did not touch the product.
    assert _get_product(client, auth_headers, product["id"])["billing_cycles"] == ["monthly"]


def test_create_with_existing_cycle_leaves_product_unchanged(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly", "annual"])
    _create_license(client, auth_headers, product["id"], "annual")
    assert _get_product(client, auth_headers, product["id"])["billing_cycles"] == [
        "monthly",
        "annual",
    ]


def test_renew_with_new_cycle_syncs_it(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    created = _create_license(client, auth_headers, product["id"], "monthly")
    old_expiry = datetime.fromisoformat(created["expires_at"])
    renewed = _renew(created["id"], billing_cycle="annual")
    assert renewed["billing_cycle"] == "annual"
    # Expiry extended by the NEW cycle from the previous expiry.
    new_expiry = datetime.fromisoformat(str(renewed["expires_at"]))
    assert new_expiry.date() == add_months(old_expiry, 12).date()
    assert _get_product(client, auth_headers, product["id"])["billing_cycles"] == [
        "monthly",
        "annual",
    ]


def test_renew_with_unknown_cycle_rejected_422(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    created = _create_license(client, auth_headers, product["id"], "monthly")
    with pytest.raises(HTTPException) as exc:
        _renew(created["id"], billing_cycle="triennial")
    assert exc.value.status_code == 422
    assert "Invalid billing_cycle" in exc.value.detail
    assert _get_product(client, auth_headers, product["id"])["billing_cycles"] == ["monthly"]


def test_update_license_cycle_syncs_it(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    created = _create_license(client, auth_headers, product["id"], "monthly")
    updated = _update(created["id"], billing_cycle="quarterly")
    assert updated["billing_cycle"] == "quarterly"
    assert _get_product(client, auth_headers, product["id"])["billing_cycles"] == [
        "monthly",
        "quarterly",
    ]


def test_update_license_unknown_cycle_rejected_422(client, auth_headers):
    product = _create_product(client, auth_headers, cycles=["monthly"])
    created = _create_license(client, auth_headers, product["id"], "monthly")
    with pytest.raises(HTTPException) as exc:
        _update(created["id"], billing_cycle="triennial")
    assert exc.value.status_code == 422
    assert "Invalid billing_cycle" in exc.value.detail
