"""Dashboard routes (admin panel, JWT + dashboard:read)."""
from datetime import datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func
from sqlalchemy.orm import Session

from database import get_db
from models import (
    Customer, CustomerService, Invoice, Order, Product, Ticket, User,
    WebhookDelivery,
)
from schemas import DashboardSummaryResponse, WebhookStatsResponse
from services.jalali import from_jalali, to_jalali
from services.settings import system_currency
from utils.permissions import require_permission, user_has_permission

router = APIRouter()

# Stored timestamps are naive UTC; Tehran is a fixed +03:30 (no DST
# since 2022), the same convention the billing boundaries use.
_TEHRAN_OFFSET = timedelta(hours=3, minutes=30)


def _tehran_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None) + _TEHRAN_OFFSET


@router.get("/summary", response_model=DashboardSummaryResponse)
def get_summary(
    db: Session = Depends(get_db),
    admin: User = Depends(require_permission("dashboard:read")),
):
    """Aggregate counts for the admin dashboard.

    License/API-key counts are gone with their menus (2026-12-15);
    license records themselves remain for verification.
    """
    # Billing widget (2026-12-16): real aggregates only. Billing =
    # paid invoices (status paid, paid_at set), summed in the system
    # currency; today/month/year boundaries are Jalali (Shamsi) in
    # Asia/Tehran. paid_at is stored naive UTC, so the Tehran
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
    # Support widget waiting-tickets list: rows only for callers
    # holding tickets:read — dashboard:read alone (viewer/support)
    # gets the counts, never ticket subjects.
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
    return {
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
        "recentTickets": recent_tickets,
    }


@router.get("/webhook-stats", response_model=WebhookStatsResponse)
def get_webhook_stats(
    db: Session = Depends(get_db),
    _admin: User = Depends(require_permission("dashboard:read")),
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
