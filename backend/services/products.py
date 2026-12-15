"""Product business logic (v2.0)."""
import json
import re

from fastapi import HTTPException
from sqlalchemy.orm import Session

from database import escape_like
from models import License, Product, ProductPeriod
from schemas import ProductCreateRequest, ProductPeriodRequest, ProductUpdateRequest

BILLING_CYCLES = [
    "monthly",
    "quarterly",
    "semiannual",
    "annual",
    "biennial",
    "lifetime",
]

# Billing cycle -> calendar months (lifetime has no expiry).
CYCLE_MONTHS = {
    "monthly": 1,
    "quarterly": 3,
    "semiannual": 6,
    "annual": 12,
    "biennial": 24,
}

PRODUCT_STATUSES = ["active", "inactive"]

# Extensible product type (2026-12-15): only "license" exists today.
# Adding a type = one entry here + its label in the frontend selector.
PRODUCT_TYPES = ["license"]

# Period cycles: the six billing cycles plus "custom" (duration_days).
PERIOD_CYCLES = BILLING_CYCLES + ["custom"]
MAX_PERIODS_PER_PRODUCT = 50

_KEY_PREFIX_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$")


def validate_product_type(product_type) -> str:
    if product_type not in PRODUCT_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid product_type: {product_type} (expected one of {PRODUCT_TYPES})",
        )
    return product_type


def normalize_key_prefix(prefix) -> str | None:
    """License prefix (e.g. "BotNotifier" in BotNotifier-xxxxx).

    A trailing dash is stripped (the generator adds the separator);
    anything outside letters/digits/dash/underscore is rejected so a
    generated key can never contain spaces or shell/URL-hostile text.
    """
    cleaned = (prefix or "").strip().rstrip("-")
    if not cleaned:
        return None
    if not _KEY_PREFIX_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail="key_prefix may contain only letters, digits, '-' and '_' (max 50 characters)",
        )
    return cleaned


def validate_billing_cycles(cycles) -> list[str]:
    """A product's billing_cycles must be a non-empty subset of the six."""
    if not cycles:
        raise HTTPException(
            status_code=400,
            detail="billing_cycles must be a non-empty list",
        )
    invalid = [c for c in cycles if c not in BILLING_CYCLES]
    if invalid:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid billing cycle(s): {invalid} (expected a subset of {BILLING_CYCLES})",
        )
    # De-duplicate, preserving order.
    seen = []
    for cycle in cycles:
        if cycle not in seen:
            seen.append(cycle)
    return seen


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return slug or "product"


def serialize_period(period: ProductPeriod) -> dict:
    return {
        "id": period.id,
        "product_id": period.product_id,
        "cycle": period.cycle,
        "duration_days": period.duration_days,
        "label": period.label,
        "price": period.price,
        "is_active": bool(period.is_active),
        "sort_order": period.sort_order,
        "created_at": period.created_at,
        "updated_at": period.updated_at,
    }


def sorted_periods(product: Product) -> list[ProductPeriod]:
    return sorted(
        product.periods or [], key=lambda period: (period.sort_order, period.id or 0)
    )


def validate_periods(periods: list[ProductPeriodRequest]) -> list[dict]:
    """Validate a full period list; returns normalized dicts.

    Prices are whole amounts in the system currency, stored as
    entered (switching system_currency relabels, never converts).
    Duplicate (cycle, duration_days) pairs are rejected so a product
    cannot carry two prices for the same period."""
    if len(periods) > MAX_PERIODS_PER_PRODUCT:
        raise HTTPException(
            status_code=400,
            detail=f"A product may have at most {MAX_PERIODS_PER_PRODUCT} periods",
        )
    seen = set()
    normalized = []
    for index, period in enumerate(periods):
        if period.cycle not in PERIOD_CYCLES:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid period cycle: {period.cycle} (expected one of {PERIOD_CYCLES})",
            )
        if period.cycle == "custom":
            if not period.duration_days:
                raise HTTPException(
                    status_code=400,
                    detail="duration_days is required for a custom period",
                )
            duration_days = period.duration_days
        else:
            duration_days = None
        key = (period.cycle, duration_days)
        if key in seen:
            raise HTTPException(
                status_code=400,
                detail=f"Duplicate period: {period.cycle}"
                + (f" ({duration_days} days)" if duration_days else ""),
            )
        seen.add(key)
        normalized.append(
            {
                "cycle": period.cycle,
                "duration_days": duration_days,
                "label": (period.label or "").strip() or None,
                "price": int(period.price),
                "is_active": bool(period.is_active),
                "sort_order": period.sort_order if period.sort_order else index,
            }
        )
    return normalized


def _sync_billing_cycles_from_periods(product: Product) -> None:
    """Keep the legacy billing_cycles list in step with the priced
    periods: the active periods' standard cycles, in period order.
    An empty/custom-only period list leaves billing_cycles untouched
    (license creation still needs a standard cycle)."""
    cycles = []
    for period in sorted_periods(product):
        if (
            period.is_active
            and period.cycle in BILLING_CYCLES
            and period.cycle not in cycles
        ):
            cycles.append(period.cycle)
    if cycles:
        product.billing_cycles = json.dumps(cycles)


def replace_periods(
    db: Session, product: Product, periods: list[ProductPeriodRequest]
) -> None:
    """Replace ALL periods of a product (caller commits)."""
    normalized = validate_periods(periods)
    for existing in list(product.periods or []):
        db.delete(existing)
    db.flush()
    product.periods = [
        ProductPeriod(product_id=product.id, **row) for row in normalized
    ]
    db.flush()
    _sync_billing_cycles_from_periods(product)


def get_period(db: Session, product_id: int, period_id: int) -> ProductPeriod:
    period = (
        db.query(ProductPeriod)
        .filter(ProductPeriod.id == period_id, ProductPeriod.product_id == product_id)
        .first()
    )
    if not period:
        raise HTTPException(status_code=404, detail="Product period not found")
    return period


def _periods_as_requests(product: Product) -> list[ProductPeriodRequest]:
    return [
        ProductPeriodRequest(
            cycle=period.cycle,
            duration_days=period.duration_days,
            label=period.label,
            price=period.price,
            is_active=bool(period.is_active),
            sort_order=period.sort_order,
        )
        for period in sorted_periods(product)
    ]


def create_period(
    db: Session, product: Product, request: ProductPeriodRequest
) -> ProductPeriod:
    validate_periods(_periods_as_requests(product) + [request])
    row = validate_periods([request])[0]
    if not request.sort_order:
        row["sort_order"] = len(product.periods or [])
    period = ProductPeriod(product_id=product.id, **row)
    db.add(period)
    db.flush()
    db.refresh(product)
    _sync_billing_cycles_from_periods(product)
    db.commit()
    db.refresh(period)
    return period


def update_period(
    db: Session,
    product: Product,
    period_id: int,
    request: ProductPeriodRequest,
) -> ProductPeriod:
    period = get_period(db, product.id, period_id)
    others = [
        item
        for item in _periods_as_requests(product)
        if not (
            item.cycle == period.cycle
            and item.duration_days == period.duration_days
        )
    ]
    validate_periods(others + [request])
    row = validate_periods([request])[0]
    for field, value in row.items():
        setattr(period, field, value)
    db.flush()
    db.refresh(product)
    _sync_billing_cycles_from_periods(product)
    db.commit()
    db.refresh(period)
    return period


def delete_period(db: Session, product: Product, period_id: int) -> None:
    period = get_period(db, product.id, period_id)
    db.delete(period)
    db.flush()
    db.refresh(product)
    _sync_billing_cycles_from_periods(product)
    db.commit()


def serialize_product(product: Product, include_periods: bool = False) -> dict:
    """Product as a dict. Priced periods are included only for actors
    holding products:pricing (the router decides); counts are safe
    for every actor, including module API keys."""
    try:
        cycles = json.loads(product.billing_cycles or "[]")
    except (TypeError, ValueError):
        cycles = []
    try:
        events = json.loads(product.webhook_events or "[]")
    except (TypeError, ValueError):
        events = []
    try:
        security_overrides = json.loads(product.security_overrides or "null")
    except (TypeError, ValueError):
        security_overrides = None
    return {
        "id": product.id,
        "name": product.name,
        "slug": product.slug,
        "description": product.description,
        "status": product.status,
        "billing_cycles": cycles,
        "webhook_url": product.webhook_url,
        "webhook_events": events,
        "webhook_secret": product.webhook_secret,
        "product_type": getattr(product, "product_type", None) or "license",
        "group_id": product.group_id,
        "key_prefix": product.key_prefix,
        "key_segments": product.key_segments,
        "key_segment_length": product.key_segment_length,
        "license_key_length": getattr(product, "license_key_length", None),
        "lock_ip": bool(getattr(product, "lock_ip", True)),
        "lock_domain": bool(getattr(product, "lock_domain", True)),
        "lock_install_path": bool(getattr(product, "lock_install_path", True)),
        "user_can_view_install_path": bool(
            getattr(product, "user_can_view_install_path", False)
        ),
        "periods": (
            [serialize_period(period) for period in sorted_periods(product)]
            if include_periods
            else []
        ),
        "period_count": len(product.periods or []),
        "file_count": len(product.files or []),
        "license_count": len(product.licenses or []),
        "max_reissues": product.max_reissues,
        "security_overrides": security_overrides,
        "notes": product.notes,
        "created_at": product.created_at,
        "updated_at": product.updated_at,
    }


def get_product(product_id: int, db: Session) -> Product:
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    return product


def list_products(
    db: Session,
    status: str | None = None,
    group_id: int | None = None,
    slug: str | None = None,
    search: str | None = None,
    product_type: str | None = None,
    has_periods: bool | None = None,
    has_files: bool | None = None,
):
    """Filtered product list. `group_id=0` means "ungrouped" (NULL);
    `search` matches name/slug/description; `has_periods` /
    `has_files` filter by priced-period / version-file presence."""
    query = db.query(Product)
    if status is not None:
        if status not in PRODUCT_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid status: {status} (expected one of {PRODUCT_STATUSES})",
            )
        query = query.filter(Product.status == status)
    if product_type is not None:
        validate_product_type(product_type)
        query = query.filter(Product.product_type == product_type)
    if group_id is not None:
        if group_id == 0:
            query = query.filter(Product.group_id.is_(None))
        else:
            query = query.filter(Product.group_id == group_id)
    if slug is not None:
        # Exact slug lookup (used by the WHMCS module / WooCommerce plugin).
        query = query.filter(Product.slug == slug)
    if search:
        pattern = f"%{escape_like(search.strip())}%"
        query = query.filter(
            Product.name.ilike(pattern, escape="\\")
            | Product.slug.ilike(pattern, escape="\\")
            | Product.description.ilike(pattern, escape="\\")
        )
    if has_periods is not None:
        query = query.filter(
            Product.periods.any() if has_periods else ~Product.periods.any()
        )
    if has_files is not None:
        query = query.filter(
            Product.files.any() if has_files else ~Product.files.any()
        )
    return query.order_by(Product.id).all()


def validate_webhook_url_scheme(url: str | None) -> None:
    """Reject non-http(s) webhook URLs at write time (400). The full
    SSRF check (private/internal hosts) runs at dispatch time in
    services.webhooks.validate_webhook_url — a local dev webhook
    (http://localhost:...) is storable but never dispatched."""
    if not url:
        return
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(
            status_code=400,
            detail="webhook_url must be an http(s) URL with a host",
        )


def create_product(request: ProductCreateRequest, db: Session) -> Product:
    cycles = validate_billing_cycles(request.billing_cycles)
    validate_webhook_url_scheme(request.webhook_url)
    # v3.0: notes are rejected while the notes feature is disabled.
    from services.settings import require_notes_enabled

    require_notes_enabled(db, request.notes)
    validate_product_type(request.product_type)
    key_prefix = normalize_key_prefix(request.key_prefix)
    if request.periods is not None:
        validate_periods(request.periods)
    if request.status not in PRODUCT_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid status: {request.status} (expected one of {PRODUCT_STATUSES})",
        )
    slug = request.slug or slugify(request.name)
    if db.query(Product).filter(Product.slug == slug).first():
        raise HTTPException(status_code=400, detail=f"Product slug '{slug}' already exists")
    if request.group_id is not None:
        from models import ProductGroup

        if not db.query(ProductGroup).filter(ProductGroup.id == request.group_id).first():
            raise HTTPException(
                status_code=400, detail=f"Product group {request.group_id} not found"
            )
    product = Product(
        name=request.name,
        slug=slug,
        description=request.description,
        status=request.status,
        product_type=request.product_type,
        billing_cycles=json.dumps(cycles),
        webhook_url=request.webhook_url,
        webhook_events=json.dumps(request.webhook_events or []),
        webhook_secret=request.webhook_secret,
        group_id=request.group_id,
        key_prefix=key_prefix,
        key_segments=request.key_segments,
        key_segment_length=request.key_segment_length,
        license_key_length=request.license_key_length,
        lock_ip=bool(request.lock_ip),
        lock_domain=bool(request.lock_domain),
        lock_install_path=bool(request.lock_install_path),
        user_can_view_install_path=bool(request.user_can_view_install_path),
        max_reissues=request.max_reissues,
        security_overrides=(
            json.dumps(request.security_overrides)
            if request.security_overrides is not None
            else None
        ),
        notes=request.notes,
    )
    db.add(product)
    db.flush()
    if request.periods is not None:
        replace_periods(db, product, request.periods)
    db.commit()
    db.refresh(product)
    return product


def update_product(product_id: int, request: ProductUpdateRequest, db: Session) -> Product:
    product = get_product(product_id, db)
    if request.product_type is not None:
        validate_product_type(request.product_type)
        product.product_type = request.product_type
    if "periods" in request.model_fields_set and request.periods is not None:
        validate_periods(request.periods)
    if "notes" in request.model_fields_set:
        # v3.0: notes are rejected while the notes feature is disabled.
        from services.settings import require_notes_enabled

        require_notes_enabled(db, request.notes)
        product.notes = request.notes
    if request.billing_cycles is not None:
        product.billing_cycles = json.dumps(validate_billing_cycles(request.billing_cycles))
    if request.name is not None:
        product.name = request.name
    if request.slug is not None:
        if request.slug != product.slug and db.query(Product).filter(
            Product.slug == request.slug
        ).first():
            raise HTTPException(
                status_code=400, detail=f"Product slug '{request.slug}' already exists"
            )
        product.slug = request.slug
    if request.description is not None:
        product.description = request.description
    if request.status is not None:
        if request.status not in PRODUCT_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid status: {request.status} (expected one of {PRODUCT_STATUSES})",
            )
        product.status = request.status
    if request.webhook_url is not None:
        validate_webhook_url_scheme(request.webhook_url)
        product.webhook_url = request.webhook_url
    if request.webhook_events is not None:
        product.webhook_events = json.dumps(request.webhook_events)
    if request.webhook_secret is not None:
        product.webhook_secret = request.webhook_secret
    # Nullable fields: an explicitly-sent null clears the value (e.g. a
    # product can be ungrouped). model_fields_set tells "sent" from "omitted".
    fields_set = request.model_fields_set
    if "group_id" in fields_set:
        if request.group_id is not None:
            from models import ProductGroup

            if not db.query(ProductGroup).filter(
                ProductGroup.id == request.group_id
            ).first():
                raise HTTPException(
                    status_code=400,
                    detail=f"Product group {request.group_id} not found",
                )
        product.group_id = request.group_id
    if "key_prefix" in fields_set:
        product.key_prefix = normalize_key_prefix(request.key_prefix)
    if request.key_segments is not None:
        product.key_segments = request.key_segments
    if request.key_segment_length is not None:
        product.key_segment_length = request.key_segment_length
    if "license_key_length" in fields_set:
        product.license_key_length = request.license_key_length
    for lock_field in (
        "lock_ip",
        "lock_domain",
        "lock_install_path",
        "user_can_view_install_path",
    ):
        if getattr(request, lock_field) is not None:
            setattr(product, lock_field, bool(getattr(request, lock_field)))
    if "periods" in fields_set and request.periods is not None:
        replace_periods(db, product, request.periods)
    if "max_reissues" in fields_set:
        product.max_reissues = request.max_reissues
    if "security_overrides" in fields_set:
        # v2.3: per-product license-security overrides; null clears them.
        product.security_overrides = (
            json.dumps(request.security_overrides)
            if request.security_overrides is not None
            else None
        )
    db.commit()
    db.refresh(product)
    return product


def delete_product(product_id: int, db: Session) -> None:
    product = get_product(product_id, db)
    count = db.query(License).filter(License.product_id == product_id).count()
    if count:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete product: {count} license(s) reference it",
        )
    # Version-file bytes go with the product (rows cascade in the ORM).
    from services import product_files as product_file_service

    product_file_service.delete_files_for_product(db, product_id)
    db.delete(product)
    db.commit()
