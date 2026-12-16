"""Dashboard routes (admin panel, JWT + dashboard:read)."""
from datetime import datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from database import get_db
from models import (
    Customer, CustomerService, Invoice, Order, Product, Ticket, User,
    WebhookDelivery,
)
from schemas import (
    DashboardAutomationResponse, DashboardOverviewResponse,
    DashboardSummaryResponse, WebhookStatsResponse,
)
from services.jalali import from_jalali, to_jalali
from services.settings import system_currency
from utils.permissions import require_permission, user_has_permission

router = APIRouter()

# Stored timestamps are naive UTC; Tehran is a fixed +03:30 (no DST
# since 2022), the same convention the billing boundaries use.
_TEHRAN_OFFSET = timedelta(hours=3, minutes=30)


def _tehran_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None) + _TEHRAN_OFFSET


def _to_tehran(stored: datetime) -> datetime:
    return stored + _TEHRAN_OFFSET


@router.get("/summary", response_model=DashboardSummaryResponse)
def get_summary(
    db: Session = Depends(get_db),
    admin: User = Depends(require_permission("dashboard:read")),
):
    """Aggregate counts for the admin dashboard.

    License/API-key counts are gone with their menus (2026-12-15);
    license records themselves remain for verification.
    """
    # WHMCS-style widgets (Reza 2026-12-16): real aggregates only.
    # Billing = paid invoices (status paid, paid_at set), summed in the
    # system currency; today/month/year boundaries are Jalali (Shamsi)
    # in Asia/Tehran. paid_at is stored naive UTC, so the Tehran
    # boundary is shifted back by the fixed +03:30 offset.
    tehran_now = _tehran_now()
    jy, jm, _jd = to_jalali(tehran_now.date())
    offset = _TEHRAN_OFFSET

    def _boundary(d):
        return datetime.combine(d, time.min) - offset

    paid = db.query(func.coalesce(func.sum(Invoice.total), 0)).filter(
        Invoice.status == "paid", Invoice.paid_at.isnot(None),
        Invoice.currency == system_currency(db),
    )
    billing_today = paid.filter(Invoice.paid_at >= _boundary(tehran_now.date())).scalar()
    billing_month = paid.filter(Invoice.paid_at >= _boundary(from_jalali(jy, jm, 1))).scalar()
    billing_year = paid.filter(Invoice.paid_at >= _boundary(from_jalali(jy, 1, 1))).scalar()
    billing_total = paid.scalar()
    # Dariush zebra lists (2026-12-16): rows only for callers holding
    # the page permission — dashboard:read alone (viewer/support)
    # gets the counts, never ticket subjects or customer names.
    recent_tickets = []
    if user_has_permission(admin, "tickets:read"):
        rows = (
            db.query(Ticket)
            .filter(Ticket.status.in_(("open", "in_progress")))
            .order_by(Ticket.last_reply_at.desc(), Ticket.id.desc())
            .limit(5)
            .all()
        )
        recent_tickets = [
            {
                "id": row.id,
                "subject": row.subject,
                "status": row.status,
                "last_reply_at": row.last_reply_at,
                "created_at": row.created_at,
            }
            for row in rows
        ]
    recent_customers = []
    if user_has_permission(admin, "customers:read"):
        rows = (
            db.query(Customer)
            .order_by(Customer.created_at.desc(), Customer.id.desc())
            .limit(8)
            .all()
        )
        recent_customers = [
            {
                "id": row.id,
                "name": row.full_name,
                "company_name": row.company_name,
                "status": row.status,
                "created_at": row.created_at,
            }
            for row in rows
        ]
    return {
        "billingToday": int(billing_today or 0),
        "billingMonth": int(billing_month or 0),
        "billingYear": int(billing_year or 0),
        "billingTotal": int(billing_total or 0),
        "currency": system_currency(db),
        "ticketsAwaitingReply": db.query(Ticket).filter(
            Ticket.status.in_(("open", "in_progress"))
        ).count(),
        "ticketsAssignedToMe": db.query(Ticket).filter(
            Ticket.assignee_id == admin.id, Ticket.status != "closed"
        ).count(),
        "activeCustomersCount": db.query(Customer).filter(
            Customer.status == "active"
        ).count(),
        # No customer login area yet, so there is no real customer
        # online signal — null renders as an honest dash, never a
        # fabricated number.
        "onlineCustomersLastHour": None,
        "invoicesCreatedCount": db.query(Invoice).count(),
        "recentTickets": recent_tickets,
        "recentCustomers": recent_customers,
        "usersCount": db.query(User).count(),
        "productsCount": db.query(Product).count(),
        "customersCount": db.query(Customer).count(),
        "ordersCount": db.query(Order).count(),
        "activeServicesCount": db.query(CustomerService).filter(
            CustomerService.status == "active"
        ).count(),
        "pendingTicketsCount": db.query(Ticket).filter(
            Ticket.status.in_(("open", "in_progress"))
        ).count(),
    }


@router.get("/overview", response_model=DashboardOverviewResponse)
def get_overview(
    period: str = Query(default="month", pattern="^(today|month|year)$"),
    db: Session = Depends(get_db),
    admin: User = Depends(require_permission("dashboard:read")),
):
    """Dariush Overview chart (2026-12-16): new orders + activated
    services (bars) and paid-invoice income (line) per bucket —
    hourly today, daily for the last 30 Tehran days, or monthly for
    the last 12 Jalali months. Bucket labels are the bucket start
    (hour number / ISO date) so the frontend formats them in the
    panel calendar. Income follows the Billing rule: paid invoices
    in the system currency only."""
    tehran_now = _tehran_now()
    currency = system_currency(db)
    if period == "today":
        starts = [
            datetime.combine(tehran_now.date(), time(hour=h)) for h in range(24)
        ]
        labels = [str(h) for h in range(24)]

        def key_of(local: datetime):
            return local.hour if local.date() == tehran_now.date() else None
    elif period == "month":
        first_day = tehran_now.date() - timedelta(days=29)
        days = [first_day + timedelta(days=i) for i in range(30)]
        starts = [datetime.combine(d, time.min) for d in days]
        labels = [d.isoformat() for d in days]
        index = {d: i for i, d in enumerate(days)}

        def key_of(local: datetime):
            return index.get(local.date())
    else:
        jy, jm, _jd = to_jalali(tehran_now.date())
        months = []
        y, m = jy, jm
        for _ in range(12):
            months.append((y, m))
            m -= 1
            if m == 0:
                y, m = y - 1, 12
        months.reverse()
        starts = [
            datetime.combine(from_jalali(y, m, 1), time.min) for y, m in months
        ]
        labels = [from_jalali(y, m, 1).isoformat() for y, m in months]
        index = {ym: i for i, ym in enumerate(months)}

        def key_of(local: datetime):
            ly, lm, _ld = to_jalali(local.date())
            return index.get((ly, lm))

    points = [
        {"label": label, "orders": 0, "services": 0, "income": 0}
        for label in labels
    ]
    range_start_utc = starts[0] - _TEHRAN_OFFSET

    def add(rows, field, amount_of=None):
        for row in rows:
            stamp = getattr(row, field)
            if stamp is None:
                continue
            idx = key_of(_to_tehran(stamp))
            if idx is None:
                continue
            if amount_of is None:
                points[idx][
                    "orders" if field == "created_at" and isinstance(row, Order)
                    else "services"
                ] += 1
            else:
                points[idx]["income"] += int(amount_of(row) or 0)

    add(
        db.query(Order).filter(Order.created_at >= range_start_utc).all(),
        "created_at",
    )
    add(
        db.query(CustomerService)
        .filter(CustomerService.created_at >= range_start_utc)
        .all(),
        "created_at",
    )
    add(
        db.query(Invoice)
        .filter(
            Invoice.status == "paid",
            Invoice.paid_at.isnot(None),
            Invoice.paid_at >= range_start_utc,
            Invoice.currency == currency,
        )
        .all(),
        "paid_at",
        amount_of=lambda row: row.total,
    )
    return {"period": period, "currency": currency, "points": points}


@router.get("/automation", response_model=DashboardAutomationResponse)
def get_automation(
    db: Session = Depends(get_db),
    admin: User = Depends(require_permission("dashboard:read")),
):
    """Dariush Automation sparklines (2026-12-16): today's count plus
    the last 7 Tehran days for six real event streams (invoices /
    orders / tickets / customers created, tickets closed, services
    activated). LMP has no WHMCS-style cron counters, so these are
    the honest equivalents; last_activity_at is the newest event
    across the six streams (the Dariush 'last automation run' line,
    labelled as last recorded activity in the UI)."""
    tehran_now = _tehran_now()
    days = [tehran_now.date() - timedelta(days=6 - i) for i in range(7)]
    index = {d: i for i, d in enumerate(days)}
    range_start_utc = datetime.combine(days[0], time.min) - _TEHRAN_OFFSET

    streams = [
        ("invoicesCreated", Invoice, Invoice.created_at),
        ("ordersCreated", Order, Order.created_at),
        ("ticketsCreated", Ticket, Ticket.created_at),
        ("ticketsClosed", Ticket, Ticket.closed_at),
        ("customersCreated", Customer, Customer.created_at),
        ("servicesActivated", CustomerService, CustomerService.created_at),
    ]
    metrics = []
    last_activity = None
    for key, model, column in streams:
        series = [0] * 7
        stamps = (
            db.query(column)
            .filter(column.isnot(None), column >= range_start_utc)
            .all()
        )
        for (stamp,) in stamps:
            idx = index.get(_to_tehran(stamp).date())
            if idx is not None:
                series[idx] += 1
        newest = db.query(func.max(column)).scalar()
        if newest is not None and (
            last_activity is None or newest > last_activity
        ):
            last_activity = newest
        metrics.append({"key": key, "today": series[-1], "series": series})
    return {"metrics": metrics, "last_activity_at": last_activity}


@router.get("/webhook-stats", response_model=WebhookStatsResponse)
def get_webhook_stats(
    db: Session = Depends(get_db),
    admin: User = Depends(require_permission("dashboard:read")),
):
    """Webhook delivery success rate overall + per event (v2.3)."""
    deliveries = db.query(WebhookDelivery).all()
    total = len(deliveries)
    success = sum(1 for d in deliveries if d.success)
    by_event: dict[str, dict] = {}
    for d in deliveries:
        entry = by_event.setdefault(d.event, {"total": 0, "success": 0})
        entry["total"] += 1
        if d.success:
            entry["success"] += 1
    return {
        "total": total,
        "success": success,
        "failed": total - success,
        "success_rate": round(100.0 * success / total, 1) if total else 100.0,
        "by_event": by_event,
    }
