"""Product group business logic (v2.2)."""
import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from sqlalchemy import case, func, or_

from database import escape_like
from models import Product, ProductGroup
from schemas import ProductGroupCreateRequest, ProductGroupUpdateRequest
from services.products import slugify


GROUP_STATUSES = ("active", "inactive", "empty")


def group_status(product_count: int, active_product_count: int) -> str:
    """Derived group status: a group has no status column of its
    own — "active" = holds at least one active product, "inactive"
    = holds products but none active, "empty" = holds none."""
    if product_count == 0:
        return "empty"
    return "active" if active_product_count else "inactive"


def serialize_group(group: ProductGroup, product_count: int = 0,
                    active_product_count: int = 0) -> dict:
    return {
        "id": group.id,
        "name": group.name,
        "slug": group.slug,
        "description": group.description,
        "color": group.color,
        "sort_order": group.sort_order,
        "product_count": product_count,
        "active_product_count": active_product_count,
        "status": group_status(product_count, active_product_count),
        "created_at": group.created_at,
        "updated_at": group.updated_at,
    }


def serialize_group_with_counts(db: Session, group: ProductGroup) -> dict:
    total = db.query(func.count(Product.id)).filter(
        Product.group_id == group.id).scalar() or 0
    active = db.query(func.count(Product.id)).filter(
        Product.group_id == group.id,
        Product.status == "active").scalar() or 0
    return serialize_group(group, int(total), int(active))


def get_group(group_id: int, db: Session) -> ProductGroup:
    group = db.query(ProductGroup).filter(ProductGroup.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Product group not found")
    return group


def list_groups(db: Session, search: str | None = None,
                status: str | None = None):
    """Groups with product counts, optionally filtered by search
    (name/slug/description) and derived status
    (active/inactive/empty — see group_status). Returns
    [(group, product_count, active_product_count), ...]."""
    if status is not None and status not in GROUP_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid status: {status} "
                   f"(expected one of {', '.join(GROUP_STATUSES)})")
    product_count = func.count(Product.id)
    active_count = func.coalesce(
        func.sum(case((Product.status == "active", 1), else_=0)), 0)
    query = (
        db.query(ProductGroup, product_count, active_count)
        .outerjoin(Product, Product.group_id == ProductGroup.id)
        .group_by(ProductGroup.id)
    )
    if search and search.strip():
        term = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            ProductGroup.name.like(term, escape="\\"),
            ProductGroup.slug.like(term, escape="\\"),
            ProductGroup.description.like(term, escape="\\"),
        ))
    rows = query.order_by(
        ProductGroup.sort_order, ProductGroup.name).all()
    result = [(group, int(total or 0), int(active or 0))
              for group, total, active in rows]
    if status is not None:
        result = [row for row in result
                  if group_status(row[1], row[2]) == status]
    return result


def _validate_color(color: str) -> str:
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color or ""):
        raise HTTPException(
            status_code=400,
            detail=f"Invalid color: {color} (expected a #RRGGBB hex value)",
        )
    return color


def create_group(request: ProductGroupCreateRequest, db: Session) -> ProductGroup:
    slug = request.slug or slugify(request.name)
    if db.query(ProductGroup).filter(ProductGroup.slug == slug).first():
        raise HTTPException(
            status_code=400, detail=f"Product group slug '{slug}' already exists"
        )
    group = ProductGroup(
        name=request.name,
        slug=slug,
        description=request.description,
        color=_validate_color(request.color),
        sort_order=request.sort_order,
    )
    db.add(group)
    db.commit()
    db.refresh(group)
    return group


def update_group(
    group_id: int, request: ProductGroupUpdateRequest, db: Session
) -> ProductGroup:
    group = get_group(group_id, db)
    if request.slug is not None and request.slug != group.slug:
        if db.query(ProductGroup).filter(ProductGroup.slug == request.slug).first():
            raise HTTPException(
                status_code=400,
                detail=f"Product group slug '{request.slug}' already exists",
            )
        group.slug = request.slug
    if request.name is not None:
        group.name = request.name
    if request.description is not None:
        group.description = request.description
    if request.color is not None:
        group.color = _validate_color(request.color)
    if request.sort_order is not None:
        group.sort_order = request.sort_order
    db.commit()
    db.refresh(group)
    return group


def delete_group(group_id: int, db: Session) -> None:
    group = get_group(group_id, db)
    count = db.query(Product).filter(Product.group_id == group_id).count()
    if count:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete group: {count} product(s) reference it",
        )
    db.delete(group)
    db.commit()
