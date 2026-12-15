"""Finance round: carts/orders/invoices/transactions/reports/groups."""


def _customer(client, headers, **extra):
    body = {"full_name": "علی رضایی", "email": "ali@example.com",
            "mobile": "09123456789"}
    body.update(extra)
    r = client.post("/api/customers", json=body, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def _product(client, headers):
    r = client.post("/api/products", json={
        "name": "BotNotifier", "product_type": "license", "billing_cycles": ["monthly"],
        "key_prefix": "BotNotifier", "license_key_length": 5,
        "periods": [{"cycle": "monthly", "price": 100000,
                     "duration_days": 30, "label": "ماهانه"}],
    }, headers=headers)
    assert r.status_code in (200, 201), r.text
    return r.json()


def test_cart_order_paid_provisions_license_and_service(client, auth_headers):
    group = client.post("/api/customers/groups", json={
        "name": "ویژه", "discount_percent": 10,
        "official_invoice_allowed": True}, headers=auth_headers).json()
    assert group["discount_percent"] == 10
    customer = _customer(client, auth_headers, group_id=group["id"])
    product = _product(client, auth_headers)
    period = product["periods"][0]
    cart = client.post("/api/carts", json={
        "customer_id": customer["id"],
        "items": [{"product_id": product["id"], "period_id": period["id"],
                   "quantity": 2}]}, headers=auth_headers)
    assert cart.status_code == 201, cart.text
    cart = cart.json()
    assert cart["subtotal"] == 200000
    assert cart["discount_amount"] == 20000  # group discount
    assert cart["total"] == 180000
    order = client.post(f"/api/carts/{cart['id']}/convert",
                        headers=auth_headers)
    assert order.status_code == 201, order.text
    order = order.json()
    assert order["payment_status"] == "unpaid"
    paid = client.post(f"/api/orders/{order['id']}/mark-paid",
                       headers=auth_headers).json()
    assert paid["payment_status"] == "paid"
    services = client.get(
        f"/api/customer-services?customer_id={customer['id']}",
        headers=auth_headers).json()
    assert len(services) == 2
    assert services[0]["license_key"].startswith("BotNotifier-")
    assert len(services[0]["license_key"].split("-", 1)[1]) == 5
    # Idempotent: paying again provisions nothing new.
    client.post(f"/api/orders/{order['id']}/mark-paid", headers=auth_headers)
    services = client.get(
        f"/api/customer-services?customer_id={customer['id']}",
        headers=auth_headers).json()
    assert len(services) == 2


def test_invoices_kinds_vat_numbering_and_official_gate(client, auth_headers):
    customer = _customer(client, auth_headers)
    order = client.post("/api/orders", json={
        "customer_id": customer["id"],
        "items": [{"product_name": "خدمت", "quantity": 1,
                   "unit_price": 100000}]}, headers=auth_headers).json()
    proforma = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "proforma"},
        headers=auth_headers).json()
    assert proforma["serial"] == "PF-1"
    assert proforma["vat_amount"] == 0
    assert proforma["validity_days"] == 7
    official = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"},
        headers=auth_headers).json()
    assert official["serial"] == "OFF-1"
    assert official["vat_percent"] == 10
    assert official["vat_amount"] == 10000
    assert official["total"] == 110000
    assert "یکصد و ده هزار" in official["amount_in_words"]
    # Global switch off -> Persian 403.
    client.put("/api/settings/official_invoice_enabled",
               json={"key": "official_invoice_enabled", "value": "off"}, headers=auth_headers)
    blocked = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert blocked.status_code == 403
    assert "فاکتور رسمی" in blocked.json()["detail"]
    client.put("/api/settings/official_invoice_enabled",
               json={"key": "official_invoice_enabled", "value": "on"}, headers=auth_headers)
    # Per-customer override off.
    client.put(f"/api/customers/{customer['id']}",
               json={"official_invoice_allowed": False},
               headers=auth_headers)
    blocked = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert blocked.status_code == 403
    # PDF renders with embedded font.
    pdf = client.get(f"/api/invoices/{official['id']}/pdf",
                     headers=auth_headers)
    assert pdf.status_code == 200
    assert pdf.content[:4] == b"%PDF"
    assert b"BNazanin" in pdf.content


def test_transactions_and_shamsi_report(client, auth_headers):
    customer = _customer(client, auth_headers)
    order = client.post("/api/orders", json={
        "customer_id": customer["id"], "status": "paid",
        "items": [{"product_name": "خدمت", "unit_price": 50000}]},
        headers=auth_headers).json()
    assert order["payment_status"] == "paid"
    tx = client.post("/api/transactions", json={
        "kind": "income", "amount": 50000, "customer_id": customer["id"],
        "order_id": order["id"], "method": "کارت‌به‌کارت",
        "reference": "123"}, headers=auth_headers)
    assert tx.status_code == 201, tx.text
    report = client.get("/api/financial-reports?granularity=month",
                        headers=auth_headers).json()
    assert report["totals"]["paid_amount"] == 50000
    assert report["totals"]["transaction_income"] == 50000
    assert report["rows"] and "/" in report["rows"][0]["key"]


def test_finance_permissions_default_none(client, auth_headers):
    # A viewer-role user gets 403 on finance endpoints.
    client.post("/api/users", json={
        "email": "viewer@example.com", "password": "viewerpass123",
        "role": "viewer"}, headers=auth_headers)
    token = client.post("/api/auth/login", json={
        "email": "viewer@example.com",
        "password": "viewerpass123"}).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    for path in ("/api/orders", "/api/invoices", "/api/transactions",
                 "/api/financial-reports", "/api/carts"):
        assert client.get(path, headers=headers).status_code == 403, path


def test_impersonate_stub_audited(client, auth_headers):
    customer = _customer(client, auth_headers)
    r = client.post(f"/api/customers/{customer['id']}/impersonate",
                    headers=auth_headers)
    assert r.status_code == 200
    assert "ثبت شد" in r.json()["message"]
