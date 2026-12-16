"""Dariush dashboard widgets (2026-12-16): summary zebra lists are
permission-gated, overview/automation series are real buckets, and
the per-admin to-do list is own-items-only."""


def _login_as(client, auth_headers, email, role):
    created = client.post(
        "/api/users",
        json={"email": email, "password": "testpass123", "role": role},
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    login = client.post(
        "/api/auth/login", json={"email": email, "password": "testpass123"}
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _seed_rows():
    from database import SessionLocal
    from models import Customer, Invoice, Order, Ticket

    db = SessionLocal()
    try:
        customer = Customer(full_name="مشتری تست", status="active")
        db.add(customer)
        db.flush()
        db.add(Ticket(subject="تیکت تست", status="open", customer_id=customer.id))
        db.add(Order(number="ORD-TEST-1", customer_id=customer.id,
                     status="pending", payment_status="unpaid"))
        db.add(Invoice(number=1, serial="PF-1", customer_id=customer.id,
                       status="unpaid", total=1000, currency="toman"))
        db.commit()
    finally:
        db.close()


def test_summary_lists_gated_by_page_permission(client, auth_headers):
    _seed_rows()
    admin = client.get("/api/dashboard/summary", headers=auth_headers).json()
    assert [t["subject"] for t in admin["recentTickets"]] == ["تیکت تست"]
    assert [c["name"] for c in admin["recentCustomers"]] == ["مشتری تست"]

    viewer = _login_as(client, auth_headers, "viewer-dariush@example.com", "viewer")
    body = client.get("/api/dashboard/summary", headers=viewer).json()
    # Counts still show (dashboard:read), rows never leak.
    assert body["ticketsAwaitingReply"] == 1
    assert body["recentTickets"] == []
    assert body["recentCustomers"] == []


def test_overview_buckets(client, auth_headers):
    _seed_rows()
    for period, size in (("today", 24), ("month", 30), ("year", 12)):
        resp = client.get(
            f"/api/dashboard/overview?period={period}", headers=auth_headers
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["period"] == period
        assert len(body["points"]) == size
        assert sum(p["orders"] for p in body["points"]) == 1
        # The seeded invoice is unpaid: no income anywhere.
        assert sum(p["income"] for p in body["points"]) == 0
    bad = client.get("/api/dashboard/overview?period=week", headers=auth_headers)
    assert bad.status_code == 422


def test_automation_series(client, auth_headers):
    _seed_rows()
    resp = client.get("/api/dashboard/automation", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    keys = [m["key"] for m in body["metrics"]]
    assert keys == [
        "invoicesCreated", "ordersCreated", "ticketsCreated",
        "ticketsClosed", "customersCreated", "servicesActivated",
    ]
    for metric in body["metrics"]:
        assert len(metric["series"]) == 7
        assert metric["today"] == metric["series"][-1]
    by_key = {m["key"]: m for m in body["metrics"]}
    assert by_key["invoicesCreated"]["today"] == 1
    assert by_key["ticketsClosed"]["today"] == 0
    assert body["last_activity_at"] is not None


def test_todos_own_items_only(client, auth_headers):
    created = client.post(
        "/api/todos", json={"title": "کار اول"}, headers=auth_headers
    )
    assert created.status_code == 201, created.text
    todo_id = created.json()["id"]
    assert created.json()["done"] is False

    blank = client.post("/api/todos", json={"title": "   "}, headers=auth_headers)
    assert blank.status_code == 422

    checked = client.put(
        f"/api/todos/{todo_id}", json={"done": True}, headers=auth_headers
    )
    assert checked.status_code == 200
    assert checked.json()["done"] is True

    # Another admin neither sees nor touches the item (404, not 403).
    other = _login_as(client, auth_headers, "support-todo@example.com", "support")
    assert client.get("/api/todos", headers=other).json() == []
    assert client.put(
        f"/api/todos/{todo_id}", json={"done": False}, headers=other
    ).status_code == 404
    assert client.delete(f"/api/todos/{todo_id}", headers=other).status_code == 404

    mine = client.get("/api/todos", headers=auth_headers).json()
    assert [t["title"] for t in mine] == ["کار اول"]
    assert client.delete(
        f"/api/todos/{todo_id}", headers=auth_headers
    ).status_code == 204
    assert client.get("/api/todos", headers=auth_headers).json() == []
