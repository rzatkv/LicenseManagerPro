"""Dashboard summary (2026-12-15): product/user counts only; the
license/activation trend endpoints were deleted with the Licenses menu."""


def test_dashboard_summary_counts(client, auth_headers):
    response = client.get("/api/dashboard/summary", headers=auth_headers)
    assert response.status_code == 200, response.text
    assert response.json() == {"usersCount": 1, "productsCount": 0, "customersCount": 0, "ordersCount": 0, "activeServicesCount": 0, "pendingTicketsCount": 0, "billingToday": 0, "billingMonth": 0, "billingYear": 0, "billingTotal": 0, "currency": "toman", "ticketsAwaitingReply": 0, "ticketsAssignedToMe": 0, "recentTickets": []}
    for path in ("/api/dashboard/license-trend", "/api/dashboard/activations-trend",
                 "/api/dashboard/overview", "/api/dashboard/automation", "/api/todos"):
        assert client.get(path, headers=auth_headers).status_code == 404


def test_dashboard_billing_support_aggregates(client, auth_headers):
    """Billing/Support widgets (2026-12-16): billing + ticket counts
    and the waiting-tickets list come from real rows."""
    from datetime import datetime, timedelta, timezone

    from database import SessionLocal
    from models import Customer, Invoice, Ticket, User

    db_session = SessionLocal()

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    admin = db_session.query(User).first()
    customer = Customer(full_name="مشتری", status="active", permissions_json="{}")
    db_session.add(customer)
    db_session.flush()
    db_session.add_all([
        Invoice(kind="general", number=1, serial="G-1", customer_id=customer.id,
                status="paid", total=500000, currency="toman", paid_at=now),
        Invoice(kind="general", number=2, serial="G-2", customer_id=customer.id,
                status="unpaid", total=999000, currency="toman"),
        Ticket(subject="کمک", status="open", assignee_id=admin.id),
        Ticket(subject="بسته", status="closed", assignee_id=admin.id,
               closed_at=now - timedelta(days=1)),
    ])
    db_session.commit()
    db_session.close()
    body = client.get("/api/dashboard/summary", headers=auth_headers).json()
    assert body["billingToday"] == 500000
    assert body["billingMonth"] == 500000
    assert body["billingYear"] == 500000
    assert body["billingTotal"] == 500000
    assert body["ticketsAwaitingReply"] == 1
    assert body["ticketsAssignedToMe"] == 1
    assert [t["subject"] for t in body["recentTickets"]] == ["کمک"]
