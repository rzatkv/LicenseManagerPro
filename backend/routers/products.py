"""Product routes (admin panel only: every route requires a JWT;
writes need products:write).

2026-12-15: module/API-key access is gone — the only public API is
product license verification (POST /api/licenses/validate).

Priced periods need the categorized products:pricing permission and
downloadable version files need products:files (both default-none for
built-in roles — only the admin holds them via "*" until granted in Roles).
"""

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from database import get_db
from schemas import (
    MessageResponse,
    ProductCreateRequest,
    ProductFileResponse,
    ProductPeriodRequest,
    ProductPeriodResponse,
    ProductResponse,
    ProductUpdateRequest,
    TestWebhookResponse,
)
from services import product_files as product_file_service
from services import products as product_service
from services import webhooks as webhook_service
from services.audit import log_audit
from utils.auth import get_current_user
from utils.pagination import Pagination, paginate_list, pagination_params
from utils.permissions import require_permission, user_has_permission

router = APIRouter()

_write = require_permission("products:write")
_pricing = require_permission("products:pricing")
_files = require_permission("products:files")


def _require_pricing_for_periods(user, periods) -> None:
    """Periods inside a product create/update payload are pricing
    data: sending them needs products:pricing on top of
    products:write."""
    if periods is not None and not user_has_permission(user, "products:pricing"):
        raise HTTPException(
            status_code=403, detail="Permission 'products:pricing' required"
        )


@router.get("", response_model=list[ProductResponse])
def list_products(
    response: Response,
    status: str | None = Query(default=None),
    group_id: int | None = Query(
        default=None, description="Product group id; 0 = ungrouped"
    ),
    slug: str | None = Query(default=None, description="Exact product slug lookup"),
    search: str | None = Query(
        default=None, description="Text search over name, slug and description"
    ),
    product_type: str | None = Query(default=None),
    has_periods: bool | None = Query(default=None),
    has_files: bool | None = Query(default=None),
    page: Pagination = Depends(pagination_params),
    db: Session = Depends(get_db),
    current_user=Depends(get_current_user),
):
    products = product_service.list_products(
        db,
        status=status,
        group_id=group_id,
        slug=slug,
        search=search,
        product_type=product_type,
        has_periods=has_periods,
        has_files=has_files,
    )
    include_periods = user_has_permission(current_user, "products:pricing")
    return paginate_list(
        [
            product_service.serialize_product(p, include_periods=include_periods)
            for p in products
        ],
        response,
        page,
    )


@router.post("", response_model=ProductResponse, status_code=201)
def create_product(
    request: ProductCreateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_write),
):
    _require_pricing_for_periods(current_user, request.periods)
    product = product_service.create_product(request, db)
    log_audit(
        db,
        current_user.email,
        "product.create",
        "product",
        product.id,
        {"slug": product.slug, "name": product.name},
    )
    return product_service.serialize_product(
        product,
        include_periods=user_has_permission(current_user, "products:pricing"),
    )


@router.get("/{product_id}", response_model=ProductResponse)
def get_product(
    product_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_user),
):
    product = product_service.get_product(product_id, db)
    return product_service.serialize_product(
        product,
        include_periods=user_has_permission(current_user, "products:pricing"),
    )


@router.put("/{product_id}", response_model=ProductResponse)
def update_product(
    product_id: int,
    request: ProductUpdateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_write),
):
    if "periods" in request.model_fields_set:
        _require_pricing_for_periods(current_user, request.periods)
    product = product_service.update_product(product_id, request, db)
    log_audit(
        db,
        current_user.email,
        "product.update",
        "product",
        product.id,
        {"slug": product.slug},
    )
    return product_service.serialize_product(
        product,
        include_periods=user_has_permission(current_user, "products:pricing"),
    )


@router.delete("/{product_id}", response_model=MessageResponse)
def delete_product(
    product_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_write),
):
    product_service.delete_product(product_id, db)
    log_audit(db, current_user.email, "product.delete", "product", product_id)
    return {"message": "Product deleted successfully"}


# --- Priced periods (products:pricing) ------------------------------------


@router.get("/{product_id}/periods", response_model=list[ProductPeriodResponse])
def list_periods(
    product_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_pricing),
):
    product = product_service.get_product(product_id, db)
    return [
        product_service.serialize_period(period)
        for period in product_service.sorted_periods(product)
    ]


@router.post(
    "/{product_id}/periods", response_model=ProductPeriodResponse, status_code=201
)
def create_period(
    product_id: int,
    request: ProductPeriodRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_pricing),
):
    product = product_service.get_product(product_id, db)
    period = product_service.create_period(db, product, request)
    log_audit(
        db,
        current_user.email,
        "product.period.create",
        "product",
        product_id,
        {"period_id": period.id, "cycle": period.cycle, "price": period.price},
    )
    return product_service.serialize_period(period)


@router.put("/{product_id}/periods/{period_id}", response_model=ProductPeriodResponse)
def update_period(
    product_id: int,
    period_id: int,
    request: ProductPeriodRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_pricing),
):
    product = product_service.get_product(product_id, db)
    period = product_service.update_period(db, product, period_id, request)
    log_audit(
        db,
        current_user.email,
        "product.period.update",
        "product",
        product_id,
        {"period_id": period.id, "cycle": period.cycle, "price": period.price},
    )
    return product_service.serialize_period(period)


@router.delete("/{product_id}/periods/{period_id}", response_model=MessageResponse)
def delete_period(
    product_id: int,
    period_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_pricing),
):
    product = product_service.get_product(product_id, db)
    product_service.delete_period(db, product, period_id)
    log_audit(
        db,
        current_user.email,
        "product.period.delete",
        "product",
        product_id,
        {"period_id": period_id},
    )
    return {"message": "Product period deleted successfully"}


# --- Downloadable version files (products:files) --------------------------


@router.get("/{product_id}/files", response_model=list[ProductFileResponse])
def list_files(
    product_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_files),
):
    product_service.get_product(product_id, db)
    return [
        product_file_service.serialize_file(item)
        for item in product_file_service.list_files(db, product_id)
    ]


@router.post("/{product_id}/files", response_model=ProductFileResponse, status_code=201)
async def upload_file(
    product_id: int,
    version_label: str = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user=Depends(_files),
):
    product = product_service.get_product(product_id, db)
    # Chunked read with a hard cap: an oversized upload is rejected
    # (413) without ever being fully buffered past the limit.
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > product_file_service.MAX_FILE_BYTES:
            raise HTTPException(
                status_code=413,
                detail=(
                    "File exceeds the "
                    f"{product_file_service.MAX_FILE_BYTES // (1024 * 1024)} MB limit"
                ),
            )
        chunks.append(chunk)
    product_file = product_file_service.store_file(
        db,
        product,
        version_label=version_label,
        filename=file.filename or "",
        content_type=file.content_type,
        content=b"".join(chunks),
        uploaded_by=current_user.email,
    )
    log_audit(
        db,
        current_user.email,
        "product.file.upload",
        "product",
        product_id,
        {
            "file_id": product_file.id,
            "version_label": product_file.version_label,
            "filename": product_file.original_filename,
            "size_bytes": product_file.size_bytes,
        },
    )
    return product_file_service.serialize_file(product_file)


@router.get("/{product_id}/files/{file_id}/download")
def download_file(
    product_id: int,
    file_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_files),
):
    product_file = product_file_service.get_file(db, product_id, file_id)
    path = product_file_service.file_path(product_file)
    log_audit(
        db,
        current_user.email,
        "product.file.download",
        "product",
        product_id,
        {"file_id": product_file.id, "filename": product_file.original_filename},
    )
    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=product_file.original_filename,
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.delete("/{product_id}/files/{file_id}", response_model=MessageResponse)
def delete_file(
    product_id: int,
    file_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_files),
):
    product_service.get_product(product_id, db)
    product_file = product_file_service.delete_file(db, product_id, file_id)
    log_audit(
        db,
        current_user.email,
        "product.file.delete",
        "product",
        product_id,
        {"file_id": file_id, "filename": product_file.original_filename},
    )
    return {"message": "Product file deleted successfully"}


@router.post("/{product_id}/test-webhook", response_model=TestWebhookResponse)
def test_webhook(
    product_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_write),
):
    """Send a {event: "license.test"} payload to the product's webhook_url."""
    product = product_service.get_product(product_id, db)
    if not product.webhook_url:
        return {"success": False, "status_code": None}
    delivery = webhook_service.dispatch_webhook(
        db,
        product,
        webhook_service.EVENT_TEST,
        {"event": webhook_service.EVENT_TEST, "product_slug": product.slug},
    )
    if delivery is None:
        return {"success": False, "status_code": None}
    return {"success": delivery.success, "status_code": delivery.status_code}
