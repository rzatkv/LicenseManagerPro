"""Finance business logic (Reza 2026-12-15, domain D).

Carts, orders, customer services, invoices (پیش‌فاکتور / فاکتور عمومی /
فاکتور رسمی), manual financial transactions and Shamsi financial
reports. Admin-only, manual payment — there is NO payment gateway.
Money is whole amounts in the system currency; item prices/names are
snapshotted so later product edits never rewrite history.
"""
import json
from datetime import date, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from database import escape_like, utcnow
from models import (
    Cart, CartItem, Customer, CustomerService, EmailLog,
    FinancialTransaction, Invoice, InvoiceItem, Order, OrderItem,
    Product, ProductPeriod,
)
from services import jalali
from services.settings import get_setting_default, system_currency

ORDER_STATUSES = ["pending", "paid", "active", "completed",
                  "cancelled", "refunded"]
INVOICE_KINDS = ["proforma", "general", "official"]
INVOICE_STATUSES = ["unpaid", "paid", "cancelled"]
TRANSACTION_KINDS = ["income", "expense", "refund"]
CART_STATUSES = ["open", "converted", "abandoned"]


def _bad(message):
    return HTTPException(status_code=400, detail=message)


def _not_found(message):
    return HTTPException(status_code=404, detail=message)


def get_customer_or_404(db, customer_id):
    customer = db.get(Customer, customer_id)
    if customer is None:
        raise _not_found("کاربر یافت نشد.")
    return customer


def customer_name(customer):
    if customer is None:
        return None
    if (customer.customer_type or "natural") == "legal" and customer.company_name:
        return customer.company_name
    return customer.full_name


def group_discount(customer):
    if customer is not None and customer.group is not None:
        return float(customer.group.discount_percent or 0)
    return 0.0


def totals(items, discount_percent):
    subtotal = sum(int(i["quantity"]) * int(i["unit_price"]) for i in items)
    discount = round(subtotal * float(discount_percent or 0) / 100)
    return subtotal, discount, subtotal - discount


def resolve_items(db, raw_items):
    """Validate + snapshot cart/order/invoice items."""
    items = []
    for raw in raw_items or []:
        data = raw.model_dump() if hasattr(raw, "model_dump") else dict(raw)
        product = None
        period = None
        if data.get("product_id"):
            product = db.get(Product, data["product_id"])
            if product is None:
                raise _bad("محصول انتخاب‌شده وجود ندارد.")
        if data.get("period_id"):
            period = db.get(ProductPeriod, data["period_id"])
            if period is None:
                raise _bad("دوره انتخاب‌شده وجود ندارد.")
            if product is not None and period.product_id != product.id:
                raise _bad("دوره انتخاب‌شده متعلق به این محصول نیست.")
            if product is None:
                product = db.get(Product, period.product_id)
        name = (data.get("product_name") or "").strip() \
            or (product.name if product else "")
        if not name:
            raise _bad("نام محصول/خدمت الزامی است.")
        unit_price = data.get("unit_price")
        if unit_price is None:
            unit_price = period.price if period else 0
        items.append({
            "product_id": product.id if product else None,
            "period_id": period.id if period else None,
            "product_name": name,
            "period_label": data.get("period_label")
                or (period.label if period else None),
            "cycle": period.cycle if period else None,
            "duration_days": period.duration_days if period else None,
            "quantity": int(data.get("quantity") or 1),
            "unit_price": int(unit_price),
        })
    return items


def item_dict(item):
    data = {
        "id": item.id, "product_id": item.product_id,
        "period_id": item.period_id, "product_name": item.product_name,
        "period_label": item.period_label, "cycle": item.cycle,
        "duration_days": item.duration_days, "quantity": item.quantity,
        "unit_price": item.unit_price,
        "line_total": item.quantity * item.unit_price,
    }
    if hasattr(item, "license_id"):
        data["license_id"] = item.license_id
        data["service_id"] = item.service_id
    return data


# --- Carts -------------------------------------------------------------------

def cart_dict(cart):
    items = [item_dict(i) for i in cart.items]
    subtotal, discount, total = totals(items, cart.discount_percent)
    return {
        "id": cart.id, "customer_id": cart.customer_id,
        "customer_name": customer_name(cart.customer),
        "status": cart.status, "discount_percent": cart.discount_percent,
        "notes": cart.notes, "converted_order_id": cart.converted_order_id,
        "items": items, "subtotal": subtotal,
        "discount_amount": discount, "total": total,
        "created_at": cart.created_at, "updated_at": cart.updated_at,
    }


def create_cart(db, data, actor_id=None):
    customer = get_customer_or_404(db, data["customer_id"])
    items = resolve_items(db, data.get("items"))
    discount = data.get("discount_percent")
    if discount is None:
        discount = group_discount(customer)
    cart = Cart(customer_id=customer.id, discount_percent=float(discount),
                notes=data.get("notes"), created_by_id=actor_id)
    cart.items = [CartItem(**i) for i in items]
    db.add(cart)
    db.commit()
    db.refresh(cart)
    return cart


def update_cart(db, cart_id, data):
    cart = db.get(Cart, cart_id)
    if cart is None:
        raise _not_found("سبد خرید یافت نشد.")
    if cart.status == "converted":
        raise _bad("سبد تبدیل‌شده به سفارش قابل ویرایش نیست.")
    if data.get("customer_id"):
        get_customer_or_404(db, data["customer_id"])
        cart.customer_id = data["customer_id"]
    if data.get("items") is not None:
        cart.items = [CartItem(**i) for i in resolve_items(db, data["items"])]
    if data.get("discount_percent") is not None:
        cart.discount_percent = float(data["discount_percent"])
    if "notes" in data:
        cart.notes = data.get("notes")
    if data.get("status"):
        if data["status"] not in CART_STATUSES:
            raise _bad("وضعیت سبد معتبر نیست.")
        cart.status = data["status"]
    db.commit()
    db.refresh(cart)
    return cart


def delete_cart(db, cart_id):
    cart = db.get(Cart, cart_id)
    if cart is None:
        raise _not_found("سبد خرید یافت نشد.")
    db.delete(cart)
    db.commit()


# --- Orders ------------------------------------------------------------------

def order_dict(order):
    return {
        "id": order.id, "number": order.number,
        "customer_id": order.customer_id,
        "customer_name": customer_name(order.customer),
        "cart_id": order.cart_id, "status": order.status,
        "payment_status": order.payment_status,
        "discount_percent": order.discount_percent,
        "subtotal": order.subtotal, "discount_amount": order.discount_amount,
        "total": order.total, "currency": order.currency,
        "notes": order.notes, "paid_at": order.paid_at,
        "items": [item_dict(i) for i in order.items],
        "created_at": order.created_at, "updated_at": order.updated_at,
    }


def _next_order_number(db):
    count = db.query(func.count(Order.id)).scalar() or 0
    while True:
        count += 1
        number = f"ORD-{count:06d}"
        if not db.query(Order).filter(Order.number == number).first():
            return number


def _apply_order_totals(order):
    items = [item_dict(i) for i in order.items]
    order.subtotal, order.discount_amount, order.total = totals(
        items, order.discount_percent)


def create_order(db, data, actor_id=None, cart=None):
    customer = get_customer_or_404(db, data["customer_id"])
    items = resolve_items(db, data.get("items"))
    if not items:
        raise _bad("سفارش باید حداقل یک قلم داشته باشد.")
    discount = data.get("discount_percent")
    if discount is None:
        discount = group_discount(customer)
    status = data.get("status") or "pending"
    if status not in ORDER_STATUSES:
        raise _bad("وضعیت سفارش معتبر نیست.")
    order = Order(
        number=_next_order_number(db), customer_id=customer.id,
        cart_id=cart.id if cart else None, status=status,
        discount_percent=float(discount), currency=system_currency(db),
        notes=data.get("notes"), created_by_id=actor_id)
    order.items = [OrderItem(**i) for i in items]
    _apply_order_totals(order)
    db.add(order)
    db.commit()
    db.refresh(order)
    if status in ("paid", "active", "completed"):
        mark_order_paid(db, order.id)
        db.refresh(order)
    return order


def convert_cart(db, cart_id, actor_id=None):
    cart = db.get(Cart, cart_id)
    if cart is None:
        raise _not_found("سبد خرید یافت نشد.")
    if cart.status == "converted" and cart.converted_order_id:
        raise _bad("این سبد قبلاً به سفارش تبدیل شده است.")
    if not cart.items:
        raise _bad("سبد خالی قابل تبدیل به سفارش نیست.")
    order = create_order(db, {
        "customer_id": cart.customer_id,
        "items": [item_dict(i) for i in cart.items],
        "discount_percent": cart.discount_percent,
        "notes": cart.notes,
    }, actor_id=actor_id, cart=cart)
    cart.status = "converted"
    cart.converted_order_id = order.id
    db.commit()
    return order


def update_order(db, order_id, data):
    order = db.get(Order, order_id)
    if order is None:
        raise _not_found("سفارش یافت نشد.")
    if data.get("items") is not None:
        if order.payment_status == "paid":
            raise _bad("اقلام سفارش پرداخت‌شده قابل ویرایش نیست.")
        order.items = [OrderItem(**i)
                       for i in resolve_items(db, data["items"])]
    if data.get("discount_percent") is not None:
        order.discount_percent = float(data["discount_percent"])
    if "notes" in data:
        order.notes = data.get("notes")
    _apply_order_totals(order)
    db.commit()
    if data.get("status"):
        return set_order_status(db, order_id, data["status"])
    db.refresh(order)
    return order


def set_order_status(db, order_id, status):
    if status not in ORDER_STATUSES:
        raise _bad("وضعیت سفارش معتبر نیست.")
    order = db.get(Order, order_id)
    if order is None:
        raise _not_found("سفارش یافت نشد.")
    if status in ("paid", "active", "completed") \
            and order.payment_status != "paid":
        return mark_order_paid(db, order_id, final_status=status)
    order.status = status
    if status == "cancelled":
        for service in db.query(CustomerService).filter(
                CustomerService.order_id == order.id).all():
            service.status = "cancelled"
    db.commit()
    db.refresh(order)
    return order


def mark_order_paid(db, order_id, final_status="paid"):
    """Manual payment: provision services + licenses (license products)."""
    from services import licenses as license_service

    order = db.get(Order, order_id)
    if order is None:
        raise _not_found("سفارش یافت نشد.")
    if order.status == "cancelled":
        raise _bad("سفارش لغوشده قابل پرداخت نیست.")
    already = order.payment_status == "paid"
    order.payment_status = "paid"
    order.status = final_status if final_status in ORDER_STATUSES else "paid"
    if not order.paid_at:
        order.paid_at = utcnow()
    if not already:
        customer = order.customer
        for item in order.items:
            for _ in range(max(1, item.quantity)):
                license_id = None
                product = db.get(Product, item.product_id) \
                    if item.product_id else None
                if product is not None and \
                        (product.product_type or "license") == "license":
                    license_ = license_service.create_license_for_order(
                        db, product,
                        owner_email=customer.email if customer else None,
                        cycle=item.cycle, duration_days=item.duration_days)
                    license_id = license_.id
                    if item.license_id is None:
                        item.license_id = license_id
                expires = utcnow() + timedelta(days=item.duration_days) \
                    if item.duration_days else None
                service = CustomerService(
                    customer_id=order.customer_id, order_id=order.id,
                    order_item_id=item.id, product_id=item.product_id,
                    license_id=license_id, name=item.product_name,
                    period_label=item.period_label, status="active",
                    starts_at=utcnow(), expires_at=expires)
                db.add(service)
                db.flush()
                if item.service_id is None:
                    item.service_id = service.id
        # Keep linked unpaid invoices in sync.
        for invoice in db.query(Invoice).filter(
                Invoice.order_id == order.id,
                Invoice.status == "unpaid").all():
            if invoice.kind != "proforma":
                invoice.status = "paid"
                invoice.paid_at = order.paid_at
    db.commit()
    db.refresh(order)
    return order


def delete_order(db, order_id):
    order = db.get(Order, order_id)
    if order is None:
        raise _not_found("سفارش یافت نشد.")
    db.delete(order)
    db.commit()


def list_orders_query(db, search=None, status=None, payment_status=None,
                      customer_id=None):
    query = db.query(Order).join(Customer, Order.customer_id == Customer.id)
    if status:
        query = query.filter(Order.status == status)
    if payment_status:
        query = query.filter(Order.payment_status == payment_status)
    if customer_id:
        query = query.filter(Order.customer_id == customer_id)
    if search and search.strip():
        term = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            Order.number.like(term, escape="\\"),
            Customer.full_name.like(term, escape="\\"),
            Customer.company_name.like(term, escape="\\"),
            Customer.mobile.like(term, escape="\\"),
            Customer.email.like(term, escape="\\"),
        ))
    return query.order_by(Order.id.desc())


# --- Customer services ---------------------------------------------------------

def service_dict(db, service):
    license_key = None
    if service.license_id:
        from models import License
        license_ = db.get(License, service.license_id)
        license_key = license_.key if license_ else None
    return {
        "id": service.id, "customer_id": service.customer_id,
        "order_id": service.order_id, "product_id": service.product_id,
        "license_id": service.license_id, "license_key": license_key,
        "name": service.name, "period_label": service.period_label,
        "status": service.status, "starts_at": service.starts_at,
        "expires_at": service.expires_at, "created_at": service.created_at,
    }


# --- Invoices ------------------------------------------------------------------

def vat_percent(db):
    try:
        return float(get_setting_default(db, "vat_percent", "10"))
    except (TypeError, ValueError):
        return 10.0


def official_invoice_allowed(db, customer):
    """Global switch -> group flag -> per-customer override."""
    if get_setting_default(db, "official_invoice_enabled", "on") != "on":
        return False
    if customer is not None and customer.official_invoice_allowed is not None:
        return bool(customer.official_invoice_allowed)
    if customer is not None and customer.group is not None:
        return bool(customer.group.official_invoice_allowed)
    return True


def seller_snapshot(db):
    keys = {
        "name": "seller_name", "economic_code": "seller_economic_code",
        "national_id": "seller_national_id",
        "register_number": "seller_register_number",
        "province": "seller_province", "county": "seller_county",
        "city": "seller_city", "address": "seller_address",
        "postal_code": "seller_postal_code", "phone": "seller_phone",
    }
    seller = {k: get_setting_default(db, v, "") for k, v in keys.items()}
    if not seller["name"]:
        seller["name"] = get_setting_default(db, "site_name_fa", "") \
            or get_setting_default(db, "site_name", "")
    return seller


def buyer_snapshot(customer):
    legal = (customer.customer_type or "natural") == "legal"
    return {
        "name": customer.company_name if legal and customer.company_name
                else customer.full_name,
        "customer_type": customer.customer_type or "natural",
        "province": (customer.company_province if legal else customer.province)
                    or customer.province,
        "county": customer.county,
        "city": (customer.company_city if legal else customer.city)
                or customer.city,
        "address": (customer.company_address if legal else customer.address)
                   or customer.address,
        "economic_code": customer.economic_code if legal else None,
        "postal_code": (customer.company_postal_code if legal
                        else customer.postal_code) or customer.postal_code,
        "national_id": customer.legal_national_code if legal
                       else customer.national_code,
        "register_number": customer.company_register_number if legal else None,
        "phone": customer.mobile,
        "email": customer.email,
    }


def invoice_dict(invoice):
    try:
        seller = json.loads(invoice.seller_json or "{}")
    except ValueError:
        seller = {}
    try:
        buyer = json.loads(invoice.buyer_json or "{}")
    except ValueError:
        buyer = {}
    return {
        "id": invoice.id, "kind": invoice.kind, "number": invoice.number,
        "serial": invoice.serial, "order_id": invoice.order_id,
        "order_number": invoice.order.number if invoice.order else None,
        "customer_id": invoice.customer_id,
        "customer_name": customer_name(invoice.customer),
        "status": invoice.status, "subtotal": invoice.subtotal,
        "discount_amount": invoice.discount_amount,
        "vat_percent": invoice.vat_percent, "vat_amount": invoice.vat_amount,
        "total": invoice.total, "currency": invoice.currency,
        "seller": seller, "buyer": buyer, "notes": invoice.notes,
        "validity_days": invoice.validity_days,
        "due_date": invoice.due_date, "paid_at": invoice.paid_at,
        "amount_in_words": jalali.amount_in_words(invoice.total),
        "items": [{
            "id": i.id, "description": i.description,
            "quantity": i.quantity, "unit_price": i.unit_price,
            "discount_amount": i.discount_amount,
            "vat_amount": i.vat_amount, "total": i.total,
            "line_total": i.quantity * i.unit_price,
        } for i in invoice.items],
        "created_at": invoice.created_at, "updated_at": invoice.updated_at,
    }


def create_invoice(db, data, actor_id=None):
    kind = data.get("kind") or "general"
    if kind not in INVOICE_KINDS:
        raise _bad("نوع فاکتور معتبر نیست.")
    order = None
    if data.get("order_id"):
        order = db.get(Order, data["order_id"])
        if order is None:
            raise _not_found("سفارش یافت نشد.")
    customer_id = data.get("customer_id") or (order.customer_id if order else None)
    if not customer_id:
        raise _bad("کاربر فاکتور الزامی است.")
    customer = get_customer_or_404(db, customer_id)
    if kind == "official" and not official_invoice_allowed(db, customer):
        raise HTTPException(
            status_code=403,
            detail="صدور فاکتور رسمی برای این کاربر غیرفعال است.")
    if data.get("items"):
        raw = resolve_items(db, data["items"])
        discount_percent = data.get("discount_percent")
        if discount_percent is None:
            discount_percent = group_discount(customer)
    elif order is not None:
        raw = [item_dict(i) for i in order.items]
        discount_percent = data.get("discount_percent")
        if discount_percent is None:
            discount_percent = order.discount_percent
    else:
        raise _bad("فاکتور باید سفارش یا اقلام داشته باشد.")
    if not raw:
        raise _bad("فاکتور باید حداقل یک قلم داشته باشد.")
    subtotal, discount, after = totals(raw, discount_percent)
    vat_pct = data.get("vat_percent")
    if vat_pct is None:
        vat_pct = vat_percent(db) if kind == "official" else 0
    vat = round(after * float(vat_pct) / 100)
    number = (db.query(func.max(Invoice.number))
              .filter(Invoice.kind == kind).scalar() or 0) + 1
    prefix = {"proforma": "PF", "general": "INV", "official": "OFF"}[kind]
    validity = data.get("validity_days")
    if kind == "proforma" and validity is None:
        try:
            validity = int(get_setting_default(
                db, "proforma_validity_days", "7"))
        except ValueError:
            validity = 7
    notes = data.get("notes")
    if notes is None:
        notes = get_setting_default(db, "invoice_notes", "") or None
    invoice = Invoice(
        kind=kind, number=number, serial=f"{prefix}-{number}",
        order_id=order.id if order else None, customer_id=customer.id,
        status="paid" if order is not None
        and order.payment_status == "paid" and kind != "proforma"
        else "unpaid",
        subtotal=subtotal, discount_amount=discount,
        vat_percent=float(vat_pct), vat_amount=vat, total=after + vat,
        currency=system_currency(db),
        seller_json=json.dumps(seller_snapshot(db), ensure_ascii=False),
        buyer_json=json.dumps(buyer_snapshot(customer), ensure_ascii=False),
        notes=notes, validity_days=validity,
        due_date=(date.today() + timedelta(days=validity)) if validity else None,
        paid_at=order.paid_at if order is not None
        and order.payment_status == "paid" and kind != "proforma" else None,
        created_by_id=actor_id)
    # Per-line discount/VAT shares (proportional, last line absorbs rest).
    remaining_discount, remaining_vat = discount, vat
    for index, item in enumerate(raw):
        line = item["quantity"] * item["unit_price"]
        if index == len(raw) - 1:
            line_discount, line_vat = remaining_discount, remaining_vat
        else:
            share = line / subtotal if subtotal else 0
            line_discount = round(discount * share)
            line_vat = round(vat * share)
            remaining_discount -= line_discount
            remaining_vat -= line_vat
        description = item["product_name"]
        if item.get("period_label"):
            description += f" — {item['period_label']}"
        invoice.items.append(InvoiceItem(
            description=description, quantity=item["quantity"],
            unit_price=item["unit_price"], discount_amount=line_discount,
            vat_amount=line_vat,
            total=line - line_discount + line_vat))
    db.add(invoice)
    db.commit()
    db.refresh(invoice)
    return invoice


def update_invoice(db, invoice_id, data):
    invoice = db.get(Invoice, invoice_id)
    if invoice is None:
        raise _not_found("فاکتور یافت نشد.")
    if data.get("status"):
        if data["status"] not in INVOICE_STATUSES:
            raise _bad("وضعیت فاکتور معتبر نیست.")
        invoice.status = data["status"]
        invoice.paid_at = utcnow() if data["status"] == "paid" else None
    if "notes" in data:
        invoice.notes = data.get("notes")
    db.commit()
    db.refresh(invoice)
    return invoice


def delete_invoice(db, invoice_id):
    invoice = db.get(Invoice, invoice_id)
    if invoice is None:
        raise _not_found("فاکتور یافت نشد.")
    db.delete(invoice)
    db.commit()


def list_invoices_query(db, search=None, kind=None, status=None,
                        customer_id=None, order_id=None):
    query = db.query(Invoice).join(
        Customer, Invoice.customer_id == Customer.id)
    if kind:
        query = query.filter(Invoice.kind == kind)
    if status:
        query = query.filter(Invoice.status == status)
    if customer_id:
        query = query.filter(Invoice.customer_id == customer_id)
    if order_id:
        query = query.filter(Invoice.order_id == order_id)
    if search and search.strip():
        term = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            Invoice.serial.like(term, escape="\\"),
            Customer.full_name.like(term, escape="\\"),
            Customer.company_name.like(term, escape="\\"),
            Customer.mobile.like(term, escape="\\"),
        ))
    return query.order_by(Invoice.id.desc())


# --- Transactions --------------------------------------------------------------

def transaction_dict(tx):
    return {
        "id": tx.id, "kind": tx.kind, "amount": tx.amount,
        "currency": tx.currency, "customer_id": tx.customer_id,
        "customer_name": customer_name(tx.customer),
        "order_id": tx.order_id, "invoice_id": tx.invoice_id,
        "method": tx.method, "reference": tx.reference,
        "description": tx.description, "occurred_at": tx.occurred_at,
        "created_at": tx.created_at,
    }


def create_transaction(db, data, actor_id=None):
    if data.get("kind") not in TRANSACTION_KINDS:
        raise _bad("نوع تراکنش معتبر نیست.")
    if data.get("customer_id"):
        get_customer_or_404(db, data["customer_id"])
    if data.get("order_id") and db.get(Order, data["order_id"]) is None:
        raise _not_found("سفارش یافت نشد.")
    if data.get("invoice_id") and db.get(Invoice, data["invoice_id"]) is None:
        raise _not_found("فاکتور یافت نشد.")
    tx = FinancialTransaction(
        kind=data["kind"], amount=int(data["amount"]),
        currency=system_currency(db), customer_id=data.get("customer_id"),
        order_id=data.get("order_id"), invoice_id=data.get("invoice_id"),
        method=data.get("method"), reference=data.get("reference"),
        description=data.get("description"),
        occurred_at=data.get("occurred_at") or utcnow(),
        created_by_id=actor_id)
    db.add(tx)
    db.commit()
    db.refresh(tx)
    return tx


def delete_transaction(db, tx_id):
    tx = db.get(FinancialTransaction, tx_id)
    if tx is None:
        raise _not_found("تراکنش یافت نشد.")
    db.delete(tx)
    db.commit()


def list_transactions_query(db, search=None, kind=None, customer_id=None,
                            order_id=None, invoice_id=None):
    query = db.query(FinancialTransaction)
    if kind:
        query = query.filter(FinancialTransaction.kind == kind)
    if customer_id:
        query = query.filter(FinancialTransaction.customer_id == customer_id)
    if order_id:
        query = query.filter(FinancialTransaction.order_id == order_id)
    if invoice_id:
        query = query.filter(FinancialTransaction.invoice_id == invoice_id)
    if search and search.strip():
        term = f"%{escape_like(search.strip())}%"
        query = query.filter(or_(
            FinancialTransaction.reference.like(term, escape="\\"),
            FinancialTransaction.description.like(term, escape="\\"),
            FinancialTransaction.method.like(term, escape="\\"),
        ))
    return query.order_by(FinancialTransaction.id.desc())


# --- Email log -------------------------------------------------------------------

def log_email(db, customer_id, recipient, subject, body=None,
              status="sent", error=None):
    entry = EmailLog(customer_id=customer_id, recipient=recipient,
                     subject=subject, body=body, status=status, error=error)
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def email_log_dict(entry):
    return {
        "id": entry.id, "customer_id": entry.customer_id,
        "recipient": entry.recipient, "subject": entry.subject,
        "body": entry.body, "status": entry.status, "error": entry.error,
        "created_at": entry.created_at,
    }


# --- Financial reports (Shamsi fiscal periods) -----------------------------------

def _period_key(jy, jm, jd, granularity, weekday):
    if granularity == "year":
        return (jy,), f"{jy}"
    if granularity == "quarter":
        q = (jm - 1) // 3 + 1
        return (jy, q), f"{jy} Q{q}"
    if granularity == "month":
        return (jy, jm), f"{jy}/{jm:02d}"
    if granularity == "week":
        # Week = 7-day block from Farvardin 1 of the fiscal year.
        start = jalali.from_jalali(jy, 1, 1)
        current = jalali.from_jalali(jy, jm, jd)
        week = (current - start).days // 7 + 1
        return (jy, week), f"{jy} W{week}"
    return (jy, jm, jd), f"{jy}/{jm:02d}/{jd:02d}"


def financial_report(db, granularity="month", year=None):
    if granularity not in ("year", "quarter", "month", "week", "day"):
        raise _bad("بازه گزارش معتبر نیست.")
    orders = db.query(Order).filter(Order.status != "cancelled").all()
    buckets = {}
    for order in orders:
        when = order.paid_at or order.created_at
        jy, jm, jd = jalali.to_jalali(when)
        if year and jy != int(year):
            continue
        key, label = _period_key(jy, jm, jd, granularity, when.weekday())
        bucket = buckets.setdefault(key, {
            "key": label, "year": jy, "orders": 0, "paid_orders": 0,
            "unpaid_orders": 0, "revenue": 0, "paid_amount": 0,
            "unpaid_amount": 0})
        bucket["orders"] += 1
        bucket["revenue"] += order.total
        if order.payment_status == "paid":
            bucket["paid_orders"] += 1
            bucket["paid_amount"] += order.total
        else:
            bucket["unpaid_orders"] += 1
            bucket["unpaid_amount"] += order.total
    rows = [buckets[k] for k in sorted(buckets)]
    # Transaction income/expense for the same fiscal year.
    tx_income = tx_expense = 0
    for tx in db.query(FinancialTransaction).all():
        jy, _jm, _jd = jalali.to_jalali(tx.occurred_at)
        if year and jy != int(year):
            continue
        if tx.kind == "income":
            tx_income += tx.amount
        elif tx.kind == "expense":
            tx_expense += tx.amount
        else:
            tx_expense += tx.amount
    current_year = jalali.to_jalali(date.today())[0]
    years = sorted({jalali.to_jalali(o.paid_at or o.created_at)[0]
                    for o in orders} | {current_year}, reverse=True)
    return {
        "granularity": granularity,
        "year": int(year) if year else None,
        "currency": system_currency(db),
        "rows": rows,
        "totals": {
            "orders": sum(r["orders"] for r in rows),
            "paid_orders": sum(r["paid_orders"] for r in rows),
            "unpaid_orders": sum(r["unpaid_orders"] for r in rows),
            "revenue": sum(r["revenue"] for r in rows),
            "paid_amount": sum(r["paid_amount"] for r in rows),
            "unpaid_amount": sum(r["unpaid_amount"] for r in rows),
            "transaction_income": tx_income,
            "transaction_expense": tx_expense,
        },
        "years": years,
    }
