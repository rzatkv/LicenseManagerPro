"""Product license verification — the ONLY public/external API.

Reza (2026-12-15): «توی api فقط بررسی لایسنس محصول بمونه» and the
Licenses menu/page are deleted entirely. There is no license CRUD
endpoint any more (no list/create/update/delete/renew/reissue/
activations over HTTP, for JWT users or API keys). License records,
the model and the service layer stay — products and this verification
depend on them.

POST /api/licenses/validate is PUBLIC: no API key and no JWT — any
server may call it. The blacklist, the license locks and the 60/min
per-IP rate limit still apply, and the response carries only
valid/detail/license/grace/warnings.
"""

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from database import get_db
from schemas import LicenseValidateRequest, LicenseValidateResponse
from services import licenses as license_service
from services import webhooks as webhook_service
from utils.rate_limit import rate_limit_validate

router = APIRouter()


@router.post("/validate", response_model=LicenseValidateResponse)
def validate_license(
    http_request: Request,
    body: LicenseValidateRequest,
    db: Session = Depends(get_db),
    _rate_limited=Depends(rate_limit_validate),
):
    """Validate a product license key (exists, active, not expired,
    plus domain/IP/install-path locks when set). PUBLIC: no API key
    and no JWT. The blacklist is still enforced first, the locks
    still apply, and the 60/min per-IP rate limit still holds; the
    response reveals only valid/detail/license/grace/warnings.
    Enforcement follows the effective license-security config;
    lenient mode returns valid=true with grace=true and warnings
    instead of denying.

    The IP used for the blacklist and the IP lock is the OBSERVED
    connection IP (`request.client.host`), never the `ip` field of
    the request body — the body value is caller-asserted and would
    defeat both checks. The body `ip` is ignored for enforcement
    (kept in the schema so existing callers keep sending it); the
    domain and install-path locks stay client-asserted, as they
    cannot be verified remotely. Behind a proxy the observed IP is
    the proxy's (run uvicorn with --proxy-headers in that case).
    """
    client_ip = http_request.client.host if http_request.client else None
    result = license_service.validate_license(
        body.key,
        db,
        domain=body.domain,
        ip=client_ip,
        install_path=body.install_path,
    )
    valid = result["valid"]
    detail = result["detail"]
    license_ = result["license"]
    if not valid and license_ is not None and license_.product_id is not None:
        webhook_service.notify_license_event(
            db,
            license_,
            webhook_service.EVENT_LICENSE_VALIDATED_FAILED,
            reason=detail,
        )
    return {
        "valid": valid,
        "detail": detail,
        "license": license_service.serialize_license_public(license_) if license_ else None,
        "grace": result["grace"],
        "warnings": result["warnings"],
    }
