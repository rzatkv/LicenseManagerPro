"""Finance routes (Reza 2026-12-15, domain D) — admin only.

Mounts: /api/carts, /api/orders, /api/invoices, /api/transactions,
/api/financial-reports, /api/customer-services, /api/email-logs.
Categorized permissions, default none. Manual payment only.
Every mutation is audit-logged.
"""
from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import Response as RawResponse
from sqlalchemy.orm import Session

from database import get_db
from models import Customer, CustomerService, EmailLog, Invoice, Order, User
from schemas import (
    CartCreateRequest, CartUpdateRequest, InvoiceCreateRequest,
    InvoiceUpdateRequest, MessageResponse, OrderCreateRequest,
    OrderUpdateRequest, TransactionCreateRequest,
)
from services import finance as fin
from services.audit import log_audit
from services.mail import send_mail_detailed
from utils.pagination import Pagination, pagination_params
from utils.permissions import require_permission

carts_router = APIRouter()
orders_router = APIRouter()
invoices_router = APIRouter()
transactions_router = APIRouter()
reports_router = APIRouter()
services_router = APIRouter()
email_logs_router = APIRouter()


def _page(response, query, page):
    total = query.count()
    rows = query.offset(page.skip).limit(page.limit).all()
    response.headers["X-Total-Count"] = str(total)
    return rows


# --- Carts ---------------------------------------------------------------------

@carts_router.get("")
def list_carts(response: Response, customer_id: int | None = Query(None),
               status: str | None = Query(None),
               page: Pagination = Depends(pagination_params),
               db: Session = Depends(get_db),
               _u: User = Depends(require_permission("orders:read"))):
    from models import Cart
    query = db.query(Cart)
    if customer_id:
        query = query.filter(Cart.customer_id == customer_id)
    if status:
        query = query.filter(Cart.status == status)
    rows = _page(response, query.order_by(Cart.id.desc()), page)
    return [fin.cart_dict(c) for c in rows]


@carts_router.post("", status_code=201)
def create_cart(request: CartCreateRequest, db: Session = Depends(get_db),
                user: User = Depends(require_permission("orders:create"))):
    cart = fin.create_cart(db, request.model_dump(), actor_id=user.id)
    log_audit(db, user.email, "cart.create", "cart", cart.id,
              {"customer_id": cart.customer_id})
    return fin.cart_dict(cart)


@carts_router.get("/{cart_id}")
def get_cart(cart_id: int, db: Session = Depends(get_db),
             _u: User = Depends(require_permission("orders:read"))):
    from models import Cart
    cart = db.get(Cart, cart_id)
    if cart is None:
        raise fin._not_found("سبد خرید یافت نشد.")
    return fin.cart_dict(cart)


@carts_router.put("/{cart_id}")
def update_cart(cart_id: int, request: CartUpdateRequest,
                db: Session = Depends(get_db),
                user: User = Depends(require_permission("orders:update"))):
    cart = fin.update_cart(db, cart_id, request.model_dump(exclude_unset=True))
    log_audit(db, user.email, "cart.update", "cart", cart_id, {})
    return fin.cart_dict(cart)


@carts_router.delete("/{cart_id}", response_model=MessageResponse)
def delete_cart(cart_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_permission("orders:delete"))):
    fin.delete_cart(db, cart_id)
    log_audit(db, user.email, "cart.delete", "cart", cart_id, {})
    return {"message": "Cart deleted successfully"}


@carts_router.post("/{cart_id}/convert", status_code=201)
def convert_cart(cart_id: int, db: Session = Depends(get_db),
                 user: User = Depends(require_permission("orders:create"))):
    order = fin.convert_cart(db, cart_id, actor_id=user.id)
    log_audit(db, user.email, "cart.convert", "order", order.id,
              {"cart_id": cart_id, "number": order.number})
    return fin.order_dict(order)


# --- Orders ----------------------------------------------------------------------

@orders_router.get("")
def list_orders(response: Response, search: str | None = Query(None),
                status: str | None = Query(None),
                payment_status: str | None = Query(None),
                customer_id: int | None = Query(None),
                page: Pagination = Depends(pagination_params),
                db: Session = Depends(get_db),
                _u: User = Depends(require_permission("orders:read"))):
    query = fin.list_orders_query(db, search, status, payment_status,
                                  customer_id)
    return [fin.order_dict(o) for o in _page(response, query, page)]


@orders_router.post("", status_code=201)
def create_order(request: OrderCreateRequest, db: Session = Depends(get_db),
                 user: User = Depends(require_permission("orders:create"))):
    order = fin.create_order(db, request.model_dump(), actor_id=user.id)
    log_audit(db, user.email, "order.create", "order", order.id,
              {"number": order.number, "total": order.total})
    return fin.order_dict(order)


@orders_router.get("/{order_id}")
def get_order(order_id: int, db: Session = Depends(get_db),
              _u: User = Depends(require_permission("orders:read"))):
    order = db.get(Order, order_id)
    if order is None:
        raise fin._not_found("سفارش یافت نشد.")
    return fin.order_dict(order)


@orders_router.put("/{order_id}")
def update_order(order_id: int, request: OrderUpdateRequest,
                 db: Session = Depends(get_db),
                 user: User = Depends(require_permission("orders:update"))):
    order = fin.update_order(db, order_id,
                             request.model_dump(exclude_unset=True))
    log_audit(db, user.email, "order.update", "order", order_id,
              {"status": order.status})
    return fin.order_dict(order)


@orders_router.post("/{order_id}/mark-paid")
def mark_paid(order_id: int, db: Session = Depends(get_db),
              user: User = Depends(require_permission("orders:update"))):
    order = fin.mark_order_paid(db, order_id)
    log_audit(db, user.email, "order.mark_paid", "order", order_id,
              {"number": order.number, "total": order.total})
    return fin.order_dict(order)


@orders_router.post("/{order_id}/cancel")
def cancel_order(order_id: int, db: Session = Depends(get_db),
                 user: User = Depends(require_permission("orders:update"))):
    order = fin.set_order_status(db, order_id, "cancelled")
    log_audit(db, user.email, "order.cancel", "order", order_id, {})
    return fin.order_dict(order)


@orders_router.delete("/{order_id}", response_model=MessageResponse)
def delete_order(order_id: int, db: Session = Depends(get_db),
                 user: User = Depends(require_permission("orders:delete"))):
    fin.delete_order(db, order_id)
    log_audit(db, user.email, "order.delete", "order", order_id, {})
    return {"message": "Order deleted successfully"}


# --- Customer services -----------------------------------------------------------

@services_router.get("")
def list_services(response: Response, customer_id: int | None = Query(None),
                  status: str | None = Query(None),
                  page: Pagination = Depends(pagination_params),
                  db: Session = Depends(get_db),
                  _u: User = Depends(require_permission("orders:read"))):
    query = db.query(CustomerService)
    if customer_id:
        query = query.filter(CustomerService.customer_id == customer_id)
    if status:
        query = query.filter(CustomerService.status == status)
    rows = _page(response, query.order_by(CustomerService.id.desc()), page)
    return [fin.service_dict(db, s) for s in rows]


# --- Invoices ----------------------------------------------------------------------

@invoices_router.get("")
def list_invoices(response: Response, search: str | None = Query(None),
                  kind: str | None = Query(None),
                  status: str | None = Query(None),
                  customer_id: int | None = Query(None),
                  order_id: int | None = Query(None),
                  page: Pagination = Depends(pagination_params),
                  db: Session = Depends(get_db),
                  _u: User = Depends(require_permission("invoices:read"))):
    query = fin.list_invoices_query(db, search, kind, status, customer_id,
                                    order_id)
    return [fin.invoice_dict(i) for i in _page(response, query, page)]


@invoices_router.post("", status_code=201)
def create_invoice(request: InvoiceCreateRequest,
                   db: Session = Depends(get_db),
                   user: User = Depends(require_permission("invoices:create"))):
    invoice = fin.create_invoice(db, request.model_dump(), actor_id=user.id)
    log_audit(db, user.email, "invoice.create", "invoice", invoice.id,
              {"serial": invoice.serial, "kind": invoice.kind,
               "total": invoice.total})
    return fin.invoice_dict(invoice)


@invoices_router.get("/{invoice_id}")
def get_invoice(invoice_id: int, db: Session = Depends(get_db),
                _u: User = Depends(require_permission("invoices:read"))):
    invoice = db.get(Invoice, invoice_id)
    if invoice is None:
        raise fin._not_found("فاکتور یافت نشد.")
    return fin.invoice_dict(invoice)


@invoices_router.put("/{invoice_id}")
def update_invoice(invoice_id: int, request: InvoiceUpdateRequest,
                   db: Session = Depends(get_db),
                   user: User = Depends(require_permission("invoices:update"))):
    invoice = fin.update_invoice(db, invoice_id,
                                 request.model_dump(exclude_unset=True))
    log_audit(db, user.email, "invoice.update", "invoice", invoice_id,
              {"status": invoice.status})
    return fin.invoice_dict(invoice)


@invoices_router.delete("/{invoice_id}", response_model=MessageResponse)
def delete_invoice(invoice_id: int, db: Session = Depends(get_db),
                   user: User = Depends(require_permission("invoices:delete"))):
    fin.delete_invoice(db, invoice_id)
    log_audit(db, user.email, "invoice.delete", "invoice", invoice_id, {})
    return {"message": "Invoice deleted successfully"}


@invoices_router.get("/{invoice_id}/pdf")
def invoice_pdf(invoice_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_permission("invoices:read"))):
    from services.invoice_pdf import render_invoice_pdf
    invoice = db.get(Invoice, invoice_id)
    if invoice is None:
        raise fin._not_found("فاکتور یافت نشد.")
    pdf = render_invoice_pdf(db, invoice)
    log_audit(db, user.email, "invoice.pdf", "invoice", invoice_id,
              {"serial": invoice.serial})
    return RawResponse(
        content=pdf, media_type="application/pdf",
        headers={"Content-Disposition":
                 f'attachment; filename="{invoice.serial}.pdf"'})


@invoices_router.post("/{invoice_id}/send-email")
def send_invoice_email(invoice_id: int, db: Session = Depends(get_db),
                       user: User = Depends(require_permission("invoices:update"))):
    invoice = db.get(Invoice, invoice_id)
    if invoice is None:
        raise fin._not_found("فاکتور یافت نشد.")
    customer = db.get(Customer, invoice.customer_id)
    if customer is None or not customer.email:
        raise fin._bad("برای این کاربر ایمیلی ثبت نشده است.")
    subject = f"فاکتور {invoice.serial}"
    body = (f"فاکتور {invoice.serial} به مبلغ {invoice.total:,} "
            f"{invoice.currency} صادر شد.")
    ok, error = send_mail_detailed(db, customer.email, subject, body)
    fin.log_email(db, customer.id, customer.email, subject, body,
                  status="sent" if ok else "failed", error=error)
    log_audit(db, user.email, "invoice.send_email", "invoice", invoice_id,
              {"sent": ok})
    return {"sent": ok, "error": error}


# --- Transactions ------------------------------------------------------------------

@transactions_router.get("")
def list_transactions(response: Response, search: str | None = Query(None),
                      kind: str | None = Query(None),
                      customer_id: int | None = Query(None),
                      order_id: int | None = Query(None),
                      invoice_id: int | None = Query(None),
                      page: Pagination = Depends(pagination_params),
                      db: Session = Depends(get_db),
                      _u: User = Depends(require_permission("finance:read"))):
    query = fin.list_transactions_query(db, search, kind, customer_id,
                                        order_id, invoice_id)
    return [fin.transaction_dict(t) for t in _page(response, query, page)]


@transactions_router.post("", status_code=201)
def create_transaction(request: TransactionCreateRequest,
                       db: Session = Depends(get_db),
                       user: User = Depends(require_permission("finance:write"))):
    tx = fin.create_transaction(db, request.model_dump(), actor_id=user.id)
    log_audit(db, user.email, "transaction.create", "transaction", tx.id,
              {"kind": tx.kind, "amount": tx.amount})
    return fin.transaction_dict(tx)


@transactions_router.delete("/{tx_id}", response_model=MessageResponse)
def delete_transaction(tx_id: int, db: Session = Depends(get_db),
                       user: User = Depends(require_permission("finance:write"))):
    fin.delete_transaction(db, tx_id)
    log_audit(db, user.email, "transaction.delete", "transaction", tx_id, {})
    return {"message": "Transaction deleted successfully"}


# --- Reports + email logs ------------------------------------------------------------

@reports_router.get("")
def financial_report(granularity: str = Query("month"),
                     year: int | None = Query(None),
                     db: Session = Depends(get_db),
                     _u: User = Depends(require_permission("reports:read"))):
    return fin.financial_report(db, granularity, year)


@email_logs_router.get("")
def list_email_logs(response: Response, customer_id: int | None = Query(None),
                    page: Pagination = Depends(pagination_params),
                    db: Session = Depends(get_db),
                    _u: User = Depends(require_permission("customers:read"))):
    query = db.query(EmailLog)
    if customer_id:
        query = query.filter(EmailLog.customer_id == customer_id)
    rows = _page(response, query.order_by(EmailLog.id.desc()), page)
    return [fin.email_log_dict(e) for e in rows]
