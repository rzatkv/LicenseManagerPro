"""Public read-only endpoints for the client landing page.

GET /api/public/products is PUBLIC: no API key and no JWT, like
POST /api/licenses/validate, and carries the same per-IP rate limit
(60/min by default, its own bucket so landing traffic can never
starve license validation). It returns ACTIVE products only,
newest first, with an explicit field whitelist — no webhook,
license-key-generator, lock, security-override, notes or file
fields ever leave through here.
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, inspect
from sqlalchemy.orm import Session, selectinload

from database import get_db
from models import Order, OrderItem, Product
from services.settings import system_currency
from utils.rate_limit import rate_limit_public

router = APIRouter()


class PublicProductGroup(BaseModel):
    id: int
    name: str
    color: str


class PublicProductPeriod(BaseModel):
    cycle: str
    label: str | None
    duration_days: int | None
    price: int


class PublicProduct(BaseModel):
    id: int
    name: str
    slug: str
    description: str | None
    group: PublicProductGroup | None
    created_at: str
    order_count: int
    periods: list[PublicProductPeriod]


class PublicProductsResponse(BaseModel):
    currency: str
    products: list[PublicProduct]


def _order_counts(db: Session, product_ids: list[int]) -> dict[int, int]:
    """Real order count per product: distinct orders containing it
    (via order_items). 0 when there are no products or the orders
    tables do not exist (pre-finance installs)."""
    if not product_ids:
        return {}
    inspector = inspect(db.get_bind())
    if not (inspector.has_table("orders") and inspector.has_table("order_items")):
        return {}
    rows = (
        db.query(OrderItem.product_id, func.count(func.distinct(Order.id)))
        .join(Order, Order.id == OrderItem.order_id)
        .filter(OrderItem.product_id.in_(product_ids))
        .group_by(OrderItem.product_id)
        .all()
    )
    return {product_id: int(count) for product_id, count in rows}


@router.get("/products", response_model=PublicProductsResponse)
def list_public_products(
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_public),
):
    """Active products for the client landing page, newest first.

    PUBLIC: no API key and no JWT; the 60/min per-IP rate limit
    still applies. Only whitelisted fields are returned: id, name,
    slug, description, group (id/name/color), created_at (ISO),
    order_count and the active periods (cycle/label/duration_days/
    price, in their configured order). Prices are whole amounts in
    the system currency (``currency``)."""
    products = (
        db.query(Product)
        .options(selectinload(Product.group), selectinload(Product.periods))
        .filter(Product.status == "active")
        .order_by(Product.created_at.desc(), Product.id.desc())
        .all()
    )
    counts = _order_counts(db, [product.id for product in products])
    return {
        "currency": system_currency(db),
        "products": [
            {
                "id": product.id,
                "name": product.name,
                "slug": product.slug,
                "description": product.description,
                "group": (
                    {
                        "id": product.group.id,
                        "name": product.group.name,
                        "color": product.group.color,
                    }
                    if product.group is not None
                    else None
                ),
                "created_at": product.created_at.isoformat(),
                "order_count": counts.get(product.id, 0),
                "periods": [
                    {
                        "cycle": period.cycle,
                        "label": period.label,
                        "duration_days": period.duration_days,
                        "price": period.price,
                    }
                    for period in sorted(
                        product.periods or [],
                        key=lambda period: (period.sort_order, period.id or 0),
                    )
                    if period.is_active
                ],
            }
            for product in products
        ],
    }
