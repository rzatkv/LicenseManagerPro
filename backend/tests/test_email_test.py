"""Test-email template + send-test-email endpoint (Settings → Email).

The test_email template renders with sample values and sends a REAL
email via the configured SMTP; failures are honest errors, never a
silent success.
"""
import smtplib

from services import mail as mail_service


def _set_email_config(client, auth_headers, payload):
    resp = client.put("/api/settings/email-config", json=payload, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _manager_headers(client, auth_headers):
    client.post(
        "/api/users",
        json={"email": "manager@example.com", "password": "managerpass123", "role": "manager"},
        headers=auth_headers,
    )
    resp = client.post(
        "/api/auth/login",
        json={"email": "manager@example.com", "password": "managerpass123"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _audit_rows(client, auth_headers):
    resp = client.get("/api/audit-logs?limit=100", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    return data if isinstance(data, list) else data.get("items", [])


class FakeSMTP:
    """Records sent messages; the monkeypatch point is
    services.mail.create_smtp_client."""

    def __init__(self):
        self.sent = []

    def send_message(self, msg):
        self.sent.append(msg)

    def quit(self):
        pass


class FailingSMTP(FakeSMTP):
    def send_message(self, msg):
        raise smtplib.SMTPException("connection refused")


def test_test_email_template_in_config(client, auth_headers):
    cfg = client.get("/api/settings/email-config", headers=auth_headers).json()
    tpl = cfg["templates"]["test_email"]
    assert "%site_name%" in tpl["subject"]
    assert "%client%" in tpl["body"]
    assert "%license%" in tpl["body"]
    assert "%code%" in tpl["body"]


def test_test_email_template_editable(client, auth_headers):
    cfg = _set_email_config(
        client,
        auth_headers,
        {"templates": {"test_email": {"subject": "CUSTOM %site_name%", "body": "CUSTOM %code%"}}},
    )
    assert cfg["templates"]["test_email"]["subject"] == "CUSTOM %site_name%"
    assert cfg["templates"]["test_email"]["body"] == "CUSTOM %code%"
    cfg = client.get("/api/settings/email-config", headers=auth_headers).json()
    assert cfg["templates"]["test_email"]["subject"] == "CUSTOM %site_name%"


def test_test_email_rejects_bad_address(client, auth_headers, monkeypatch):
    _set_email_config(client, auth_headers, {"smtp_host": "smtp.example.com"})
    fake = FakeSMTP()
    monkeypatch.setattr(mail_service, "create_smtp_client", lambda cfg: fake)
    resp = client.post(
        "/api/settings/email-config/test",
        json={"to": "not-an-email"},
        headers=auth_headers,
    )
    assert resp.status_code == 400, resp.text
    assert fake.sent == []


def test_test_email_rejects_non_admin(client, auth_headers):
    _set_email_config(client, auth_headers, {"smtp_host": "smtp.example.com"})
    mgr = _manager_headers(client, auth_headers)
    resp = client.post(
        "/api/settings/email-config/test",
        json={"to": "admin@example.com"},
        headers=mgr,
    )
    assert resp.status_code == 403, resp.text


def test_test_email_unconfigured(client, auth_headers):
    resp = client.post(
        "/api/settings/email-config/test",
        json={"to": "admin@example.com"},
        headers=auth_headers,
    )
    assert resp.status_code == 400, resp.text
    assert "SMTP is not configured" in resp.json()["detail"]


def test_test_email_sends_rendered_template(client, auth_headers, monkeypatch):
    _set_email_config(client, auth_headers, {"smtp_host": "smtp.example.com"})
    fake = FakeSMTP()
    monkeypatch.setattr(mail_service, "create_smtp_client", lambda cfg: fake)
    resp = client.post(
        "/api/settings/email-config/test",
        json={"to": "admin@example.com"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"sent": True, "error": None}
    assert len(fake.sent) == 1
    msg = fake.sent[0]
    assert msg["To"] == "admin@example.com"
    # Rendered with the sample values: site name in the subject, the
    # sample client / license / code in the body.
    assert "License Manager Pro" in str(msg["Subject"])
    body = msg.get_content()
    assert "علی رضایی" in body
    assert "XXXX-XXXX-XXXX-XXXX" in body
    assert "482917" in body
    assert "%client%" not in body and "%license%" not in body and "%code%" not in body
    rows = _audit_rows(client, auth_headers)
    row = next(
        (r for r in rows if r.get("action") == "notify.email_sent"),
        None,
    )
    assert row is not None
    assert row["details"]["event"] == "email_test"
    assert row["details"]["to"] == "admin@example.com"


def test_test_email_send_failure_reports_reason(client, auth_headers, monkeypatch):
    _set_email_config(client, auth_headers, {"smtp_host": "smtp.example.com"})
    monkeypatch.setattr(mail_service, "create_smtp_client", lambda cfg: FailingSMTP())
    resp = client.post(
        "/api/settings/email-config/test",
        json={"to": "admin@example.com"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["sent"] is False
    assert "connection refused" in (resp.json()["error"] or "")
    rows = _audit_rows(client, auth_headers)
    assert any(r.get("action") == "notify.email_failed" for r in rows)
