"""Finance round: orders/invoices/transactions/reports/groups."""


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


def test_direct_order_paid_provisions_license_and_service(client, auth_headers):
    group = client.post("/api/customers/groups", json={
        "name": "ویژه", "discount_percent": 10,
        "official_invoice_allowed": True}, headers=auth_headers).json()
    assert group["discount_percent"] == 10
    customer = _customer(client, auth_headers, group_id=group["id"])
    product = _product(client, auth_headers)
    period = product["periods"][0]
    order = client.post("/api/orders", json={
        "customer_id": customer["id"],
        "items": [{"product_id": product["id"], "period_id": period["id"],
                   "quantity": 2}]}, headers=auth_headers)
    assert order.status_code == 201, order.text
    order = order.json()
    assert order["subtotal"] == 200000
    assert order["discount_amount"] == 20000  # group discount
    assert order["total"] == 180000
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
                 "/api/financial-reports"):
        assert client.get(path, headers=headers).status_code == 403, path


def test_impersonate_stub_audited(client, auth_headers):
    customer = _customer(client, auth_headers)
    r = client.post(f"/api/customers/{customer['id']}/impersonate",
                    headers=auth_headers)
    assert r.status_code == 200
    assert "ثبت شد" in r.json()["message"]


def test_official_invoice_any_level_off_disables(client, auth_headers):
    # Group OFF + per-customer ON -> still blocked (any level off
    # disables; a customer True never re-enables the group).
    group = client.post("/api/customers/groups", json={
        "name": "بدون رسمی", "official_invoice_allowed": False},
        headers=auth_headers).json()
    customer = _customer(client, auth_headers, group_id=group["id"],
                         official_invoice_allowed=True)
    order = client.post("/api/orders", json={
        "customer_id": customer["id"],
        "items": [{"product_name": "خدمت", "quantity": 1,
                   "unit_price": 100000}]}, headers=auth_headers).json()
    blocked = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert blocked.status_code == 403, blocked.text
    # Group back ON + customer ON + global ON -> allowed.
    client.put(f"/api/customers/groups/{group['id']}",
               json={"official_invoice_allowed": True},
               headers=auth_headers)
    ok = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert ok.status_code == 201, ok.text
    # Global OFF beats group+customer ON.
    client.put("/api/settings/official_invoice_enabled",
               json={"key": "official_invoice_enabled", "value": "off"},
               headers=auth_headers)
    blocked = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert blocked.status_code == 403
    client.put("/api/settings/official_invoice_enabled",
               json={"key": "official_invoice_enabled", "value": "on"},
               headers=auth_headers)
    # Customer OFF beats group+global ON.
    client.put(f"/api/customers/{customer['id']}",
               json={"official_invoice_allowed": False},
               headers=auth_headers)
    blocked = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"}, headers=auth_headers)
    assert blocked.status_code == 403


def test_invoice_pdf_shows_site_logo(client, auth_headers, tmp_path,
                                     monkeypatch):
    """Official PDF embeds the site logo for every stored shape:
    the default ./logo.svg, an uploaded /api/settings/logo/file/…
    path, and a legacy data URL."""
    import io as _io

    from PIL import Image

    from services import logo_upload
    monkeypatch.setattr(logo_upload, "LOGO_DIR", str(tmp_path / "logos"))

    customer = _customer(client, auth_headers)
    order = client.post("/api/orders", json={
        "customer_id": customer["id"],
        "items": [{"product_name": "خدمت", "quantity": 1,
                   "unit_price": 100000}]}, headers=auth_headers).json()
    official = client.post("/api/invoices", json={
        "order_id": order["id"], "kind": "official"},
        headers=auth_headers).json()

    def pdf_has_image():
        pdf = client.get(f"/api/invoices/{official['id']}/pdf",
                         headers=auth_headers)
        assert pdf.status_code == 200, pdf.text
        assert pdf.content[:4] == b"%PDF"
        return b"/Subtype /Image" in pdf.content

    # Default logo.svg (the seeded ./logo.svg shape).
    client.put("/api/settings/logo_url",
               json={"key": "logo_url", "value": "./logo.svg"},
               headers=auth_headers)
    assert pdf_has_image()
    # Uploaded logo file path.
    buf = _io.BytesIO()
    Image.new("RGB", (80, 40), color=(10, 120, 200)).save(buf, "PNG")
    uploaded = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("logo.png", buf.getvalue(), "image/png")},
        headers=auth_headers)
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["url"].startswith("/api/settings/logo/file/")
    assert pdf_has_image()
    # Uploaded SVG logo file (rasterised for the PDF).
    svg = (b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
           b'<rect x="2" y="2" width="60" height="60" rx="12" fill="#123456"/>'
           b'<circle cx="32" cy="32" r="12" fill="#ffffff"/></svg>')
    uploaded = client.post(
        "/api/settings/logo/logo_url",
        files={"file": ("logo.svg", svg, "image/svg+xml")},
        headers=auth_headers)
    assert uploaded.status_code == 200, uploaded.text
    assert pdf_has_image()
