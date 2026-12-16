"""Dashboard routes (admin panel, JWT + dashboard:read)."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from database import get_db
from models import Customer, CustomerService, Order, Product, Ticket, User, WebhookDelivery
from schemas import DashboardSummaryResponse, WebhookStatsResponse
from utils.permissions import require_permission

router = APIRouter()


@router.get("/summary", response_model=DashboardSummaryResponse)
def get_summary(
    db: Session = Depends(get_db),
    _admin: User = Depends(require_permission("dashboard:read")),
):
    """Aggregate counts for the admin dashboard.

    License/API-key counts are gone with their menus (2026-12-15);
    license records themselves remain for verification.
    """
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
