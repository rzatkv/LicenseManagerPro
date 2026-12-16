"""GET /api/public/products — public read-only landing list.

No auth (like POST /api/licenses/validate), active products only,
newest first, whitelisted fields only: no webhook/license/file
settings may leak.
"""
from datetime import datetime, timedelta

SENSITIVE_KEYS = {
    "webhook_url",
    "webhook_events",
    "webhook_secret",
    "key_prefix",
    "key_segments",
    "key_segment_length",
    "license_key_length",
    "lock_ip",
    "lock_domain",
    "lock_install_path",
    "user_can_view_install_path",
    "max_reissues",
    "security_overrides",
    "notes",
    "files",
    "file_count",
    "licenses",
    "license_count",
    "status",
    "product_type",
    "billing_cycles",
    "group_id",
    "updated_at",
}


def _seed():
    """Two active products (one grouped, with periods + orders) and
    one inactive; returns (older_id, newer_id, inactive_id)."""
    from database import SessionLocal
    from models import (
        Customer,
        Order,
        OrderItem,
        Product,
        ProductGroup,
        ProductPeriod,
    )

    db = SessionLocal()
    try:
        group = ProductGroup(
            name="Hosting", slug="hosting", color="#112233", sort_order=0
        )
        db.add(group)
        db.flush()
        base = datetime(2026, 12, 1, 10, 0, 0)
        older = Product(
            name="Older Tool",
            slug="older-tool",
            description="first",
            status="active",
            group_id=group.id,
            webhook_url="https://example.com/hook",
            webhook_secret="super-secret",
            key_prefix="OLD",
            notes="admin only",
            security_overrides='{"lock_ip": false}',
            created_at=base,
            updated_at=base,
        )
        newer = Product(
            name="Newer Tool",
            slug="newer-tool",
            description=None,
            status="active",
            created_at=base + timedelta(days=2),
            updated_at=base + timedelta(days=2),
        )
        inactive = Product(
            name="Hidden Tool",
            slug="hidden-tool",
            description="not for sale",
            status="inactive",
            created_at=base + timedelta(days=5),
            updated_at=base + timedelta(days=5),
        )
        db.add_all([older, newer, inactive])
        db.flush()
        db.add_all(
            [
                ProductPeriod(
                    product_id=older.id, cycle="annual", label="Yearly",
                    duration_days=365, price=1200000, is_active=True,
                    sort_order=1,
                ),
                ProductPeriod(
                    product_id=older.id, cycle="monthly", label=None,
                    duration_days=30, price=150000, is_active=True,
                    sort_order=0,
                ),
                ProductPeriod(
                    product_id=older.id, cycle="custom", label="Retired",
                    duration_days=7, price=1000, is_active=False,
                    sort_order=2,
                ),
            ]
        )
        customer = Customer(full_name="Buyer One")
        db.add(customer)
        db.flush()
        # Two distinct orders contain the older product (one of them
        # twice) — order_count must be 2, not 3.
        for number, items in (
            ("ORD-1", [older.id, older.id]),
            ("ORD-2", [older.id]),
            ("ORD-3", [newer.id]),
        ):
            order = Order(number=number, customer_id=customer.id)
            db.add(order)
            db.flush()
            for product_id in items:
                db.add(
                    OrderItem(
                        order_id=order.id,
                        product_id=product_id,
                        product_name="x",
                    )
                )
        db.commit()
        return older.id, newer.id, inactive.id, group.id
    finally:
        db.close()


def test_public_products_no_auth_shape_and_order(client):
    older_id, newer_id, inactive_id, group_id = _seed()

    response = client.get("/api/public/products")  # no headers at all
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"currency", "products"}
    assert body["currency"] == "toman"

    products = body["products"]
    # Active only, newest first (the inactive one is newest of all).
    assert [p["id"] for p in products] == [newer_id, older_id]
    assert inactive_id not in [p["id"] for p in products]

    newer, older = products
    assert set(older) == {
        "id", "name", "slug", "description", "group",
        "created_at", "order_count", "periods",
    }
    assert older["name"] == "Older Tool"
    assert older["slug"] == "older-tool"
    assert older["description"] == "first"
    assert older["group"] == {"id": group_id, "name": "Hosting", "color": "#112233"}
    assert older["created_at"] == "2026-12-01T10:00:00"
    assert older["order_count"] == 2
    # Active periods only, in configured (sort_order) order.
    assert older["periods"] == [
        {"cycle": "monthly", "label": None, "duration_days": 30, "price": 150000},
        {"cycle": "annual", "label": "Yearly", "duration_days": 365, "price": 1200000},
    ]

    assert newer["group"] is None
    assert newer["description"] is None
    assert newer["order_count"] == 1
    assert newer["periods"] == []


def test_public_products_no_sensitive_keys(client):
    _seed()
    body = client.get("/api/public/products").json()
    assert body["products"], "seed must produce products"

    def walk(value):
        if isinstance(value, dict):
            assert not (set(value) & SENSITIVE_KEYS), value
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(body)
    raw = client.get("/api/public/products").text
    assert "super-secret" not in raw
    assert "example.com/hook" not in raw
    assert "admin only" not in raw


def test_public_products_empty_and_currency_setting(client, auth_headers):
    response = client.get("/api/public/products")
    assert response.status_code == 200, response.text
    assert response.json() == {"currency": "toman", "products": []}

    put = client.put(
        "/api/settings/system_currency",
        json={"key": "system_currency", "value": "rial"},
        headers=auth_headers,
    )
    assert put.status_code == 200, put.text
    assert client.get("/api/public/products").json()["currency"] == "rial"


def test_public_products_rate_limited(client, monkeypatch):
    import config

    monkeypatch.setattr(config, "RATE_LIMIT_PUBLIC_PER_MINUTE", 3)
    for _ in range(3):
        assert client.get("/api/public/products").status_code == 200
    assert client.get("/api/public/products").status_code == 429
