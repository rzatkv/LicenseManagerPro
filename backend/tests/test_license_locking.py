"""License locking + product billing-cycle tests (v2.0)."""
from datetime import UTC, datetime

from fastapi import HTTPException
import pytest

from conftest import create_license_record
from database import SessionLocal
from services import licenses as license_service
from services.licenses import add_months


def _create_product(client, auth_headers, cycles=None):
    body = {
        "name": "Widget Pro",
        "billing_cycles": cycles or ["monthly", "quarterly", "annual", "lifetime"],
    }
    response = client.post("/api/products", json=body, headers=auth_headers)
    assert response.status_code == 201, response.text
    return response.json()


def _create_license_from_product(client, auth_headers, product_id, cycle, **overrides):
    return create_license_record(product_id=product_id, billing_cycle=cycle, **overrides)


def _renew(license_id, **kwargs):
    db = SessionLocal()
    try:
        renewed = license_service.renew_license(license_id, db, **kwargs)
        return license_service.serialize_license(renewed)
    finally:
        db.close()


def test_annual_license_expiry_is_12_calendar_months(client, auth_headers):
    product = _create_product(client, auth_headers)
    created = _create_license_from_product(client, auth_headers, product["id"], "annual")
    assert created["product"] == "Widget Pro"
    assert created["product_id"] == product["id"]
    assert created["billing_cycle"] == "annual"

    now = datetime.now(UTC).replace(tzinfo=None)
    expected = add_months(now, 12)
    actual = datetime.fromisoformat(created["expires_at"])
    # Same calendar date a year later (allow a few seconds of clock skew).
    assert actual.date() == expected.date()


def test_lifetime_license_has_no_expiry(client, auth_headers):
    product = _create_product(client, auth_headers)
    created = _create_license_from_product(client, auth_headers, product["id"], "lifetime")
    assert created["expires_at"] is None
    assert created["status"] == "active"


def test_create_license_requires_cycle_for_product(client, auth_headers):
    product = _create_product(client, auth_headers)
    with pytest.raises(HTTPException) as exc:
        create_license_record(product_id=product["id"])
    assert exc.value.status_code == 400

    # v2.3 (billing-cycle sync): a cycle the product does not list is
    # ADDED to the product and the license is created with that cycle.
    created = create_license_record(product_id=product["id"], billing_cycle="biennial")
    assert created["billing_cycle"] == "biennial"
    synced = client.get(f"/api/products/{product['id']}", headers=auth_headers).json()
    assert "biennial" in synced["billing_cycles"]


def test_validate_lock_domain(client, auth_headers):
    product = _create_product(client, auth_headers)
    lic = _create_license_from_product(
        client,
        auth_headers,
        product["id"],
        "monthly",
        key="LOCK-DOM-00001",
        allowed_domains=["example.com"],
    )
    # Wrong domain rejected.
    response = client.post(
        "/api/licenses/validate",
        json={"key": lic["key"], "domain": "evil.com"},
        headers=auth_headers,
    )
    assert response.json()["valid"] is False
    assert response.json()["detail"] == "domain not allowed"

    # No domain at all is also rejected when a lock is set.
    response = client.post(
        "/api/licenses/validate", json={"key": lic["key"]}, headers=auth_headers
    )
    assert response.json()["valid"] is False

    # Exact match and subdomain match pass.
    for domain in ("example.com", "app.example.com", "EXAMPLE.COM"):
        response = client.post(
            "/api/licenses/validate",
            json={"key": lic["key"], "domain": domain},
            headers=auth_headers,
        )
        assert response.json()["valid"] is True, domain


def test_validate_lock_ip_and_install_path(client, auth_headers):
    """The IP lock is enforced against the OBSERVED connection IP
    (v3.0.6, H2) — the TestClient presents itself as "testclient",
    the same IP the rate limiter sees. A body `ip` that disagrees
    with the connection neither helps nor hurts: it is ignored."""
    product = _create_product(client, auth_headers)
    lic = _create_license_from_product(
        client,
        auth_headers,
        product["id"],
        "monthly",
        key="LOCK-IP-000001",
        allowed_domains=["example.com"],
        allowed_ips=["testclient"],
        install_path="/opt/app",
    )
    good = {"key": lic["key"], "domain": "example.com", "install_path": "/opt/app"}
    response = client.post("/api/licenses/validate", json=good, headers=auth_headers)
    assert response.json()["valid"] is True

    # A wrong body ip changes nothing: the observed IP still matches.
    wrong_body_ip = dict(good, ip="9.9.9.9")
    response = client.post("/api/licenses/validate", json=wrong_body_ip, headers=auth_headers)
    assert response.json()["valid"] is True

    # But a spoofed body ip cannot satisfy the lock when the observed
    # IP does not match: a license locked to 1.2.3.4 stays denied even
    # when the caller claims to be 1.2.3.4 (H2 regression).
    lic2 = _create_license_from_product(
        client,
        auth_headers,
        product["id"],
        "monthly",
        key="LOCK-IP-000002",
        allowed_domains=["example.com"],
        allowed_ips=["1.2.3.4"],
        install_path="/opt/app",
    )
    spoof = {"key": lic2["key"], "domain": "example.com", "ip": "1.2.3.4", "install_path": "/opt/app"}
    response = client.post("/api/licenses/validate", json=spoof, headers=auth_headers)
    assert response.json()["valid"] is False
    assert response.json()["detail"] == "ip not allowed"

    bad_path = dict(good, install_path="/other/app")
    response = client.post("/api/licenses/validate", json=bad_path, headers=auth_headers)
    assert response.json()["valid"] is False
    assert response.json()["detail"] == "install path not allowed"


def test_renew_monthly_extends_one_calendar_month(client, auth_headers):
    product = _create_product(client, auth_headers)
    created = _create_license_from_product(client, auth_headers, product["id"], "monthly")
    old_expiry = datetime.fromisoformat(created["expires_at"])
    renewed = _renew(created["id"])
    new_expiry = datetime.fromisoformat(str(renewed["expires_at"]))
    assert new_expiry.date() == add_months(old_expiry, 1).date()


def test_renew_with_extend_days_overrides_cycle(client, auth_headers):
    product = _create_product(client, auth_headers)
    created = _create_license_from_product(client, auth_headers, product["id"], "monthly")
    old_expiry = datetime.fromisoformat(created["expires_at"])
    renewed = _renew(created["id"], extend_days=10)
    new_expiry = datetime.fromisoformat(str(renewed["expires_at"]))
    assert (new_expiry - old_expiry).days == 10


def test_renew_lifetime_rejected(client, auth_headers):
    product = _create_product(client, auth_headers)
    created = _create_license_from_product(client, auth_headers, product["id"], "lifetime")
    with pytest.raises(HTTPException) as exc:
        _renew(created["id"])
    assert exc.value.status_code == 400
    assert "lifetime" in exc.value.detail.lower()


def test_lock_fields_accept_comma_separated_string(client, auth_headers):
    """Lock fields accept comma-separated strings in the service layer
    (and still return lists on read)."""
    created = create_license_record(
        product="Widget",
        allowed_domains="example.com, shop.example.com",
        # v3.0.6 (security, H2): the good case must list the OBSERVED
        # ip — the TestClient presents itself as "testclient", and
        # the route enforces the IP lock against the connection IP,
        # never the body `ip`.
        allowed_ips="1.2.3.4, testclient",
        install_path="/var/www/app",
    )
    assert created["allowed_domains"] == ["example.com", "shop.example.com"]
    assert created["allowed_ips"] == ["1.2.3.4", "testclient"]

    # The locks are enforced with the string form stored.
    bad = client.post(
        "/api/licenses/validate",
        json={"key": created["key"], "domain": "evil.com"},
        headers=auth_headers,
    )
    assert bad.status_code == 200
    assert bad.json()["valid"] is False
    good = client.post(
        "/api/licenses/validate",
        json={"key": created["key"], "domain": "shop.example.com", "ip": "1.2.3.4", "install_path": "/var/www/app"},
        headers=auth_headers,
    )
    assert good.status_code == 200
    assert good.json()["valid"] is True
