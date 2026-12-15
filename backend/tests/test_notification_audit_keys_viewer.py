"""M8 remainder (v3.0.38): notification messages and audit-log details
embed license keys ("License <key> for ..." / {"key": ...}); a viewer
must never read the real key there — not in the list, not in a
mark-read return, not in the audit list/detail — while admin, manager
and support keep the full keys everywhere.

The key must be absent from the raw response body for viewer accounts
(redacted server-side), not merely hidden in the UI.

Note: on the real backend a viewer sees only notifications addressed
to them (broadcasts are admin-only) and holds no audit:read by
default, so the tests (a) target a notification at the viewer
directly, and (b) grant audit:read to the builtin viewer role first —
the redaction must hold for ANY viewer-role caller who can read the
endpoint, whatever permissions they hold.
"""

import json

from conftest import create_license_record
from database import SessionLocal
from models import AuditLog, Notification

KEY = "M8-TEST-KEY-0001"


def _create_user(client, auth_headers, email, role):
    response = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role": role},
        headers=auth_headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _login(client, email, password="userpass123"):
    response = client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _setup(client, auth_headers):
    """One license record + viewer/support/manager users. The
    key-carrying notification/audit rows are seeded directly below
    (license CRUD over HTTP was removed 2026-12-15)."""
    lic = create_license_record(key=KEY, product="M8 Product", expires_in_days=30)
    assert lic["key"] == KEY
    viewer = _create_user(client, auth_headers, "view@example.com", "viewer")
    support = _create_user(client, auth_headers, "supp@example.com", "support")
    _create_user(client, auth_headers, "mgr@example.com", "manager")
    # A notification addressed to the viewer itself, embedding the key
    # (the backend has no production path that targets a viewer with a
    # key today, but any such row must be redacted on read).
    db = SessionLocal()
    try:
        db.add(
            Notification(
                user_id=viewer["id"],
                title="License expiring soon",
                message=f"License {KEY} for M8 Product expires in 15 days.",
                type="warning",
                link="/admin/products",
            )
        )
        db.add(
            Notification(
                user_id=support["id"],
                title="License created",
                message=f"License {KEY} for M8 Product was created.",
                type="success",
                link="/admin/products",
            )
        )
        # An audit row whose details carry the key both as a structured
        # field and inside free text (mirrors the demo's rendered
        # channel text in details.text).
        # Broadcast license_created notification + license.create audit
        # row (formerly written by the deleted license CRUD router).
        db.add(
            Notification(
                user_id=None,
                title="License created",
                message=f"License {KEY} for M8 Product was created.",
                type="success",
                link="/admin/products",
            )
        )
        db.add(
            AuditLog(
                actor_email="admin@example.com",
                action="license.create",
                entity="license",
                entity_id=lic["id"],
                details=json.dumps({"key": KEY, "product": "M8 Product"}),
            )
        )
        db.add(
            AuditLog(
                actor_email="system",
                action="notify.sms_sent",
                entity="notification",
                entity_id=None,
                details=json.dumps(
                    {
                        "event": "license_expiring",
                        "license_key": KEY,
                        "text": f"License {KEY} for M8 Product expires in 15 days.",
                    }
                ),
            )
        )
        db.commit()
    finally:
        db.close()
    return lic["id"], {
        "viewer": _login(client, "view@example.com"),
        "support": _login(client, "supp@example.com"),
        "manager": _login(client, "mgr@example.com"),
    }


def _grant_audit_read_to_viewer(client, auth_headers):
    """Give the builtin viewer role audit:read (admin may edit its
    permissions), so the viewer can call the endpoint at all."""
    response = client.get("/api/roles", headers=auth_headers)
    assert response.status_code == 200, response.text
    viewer_role = next(r for r in response.json() if r["slug"] == "viewer")
    perms = sorted(set(viewer_role["permissions"]) | {"audit:read"})
    response = client.put(
        f"/api/roles/{viewer_role['id']}",
        json={"permissions": perms},
        headers=auth_headers,
    )
    assert response.status_code == 200, response.text
    assert "audit:read" in response.json()["permissions"]


def test_viewer_notifications_have_no_keys(client, auth_headers):
    _, headers = _setup(client, auth_headers)
    response = client.get("/api/notifications", headers=headers["viewer"])
    assert response.status_code == 200
    assert KEY not in response.text
    notes = response.json()["notifications"]
    assert len(notes) == 1
    assert notes[0]["title"] == "License expiring soon"
    assert KEY not in notes[0]["message"]
    assert "Hidden" in notes[0]["message"]
    # The mark-read return is redacted too.
    response = client.post(
        f"/api/notifications/{notes[0]['id']}/read", headers=headers["viewer"]
    )
    assert response.status_code == 200
    assert KEY not in response.text
    assert "Hidden" in response.json()["message"]


def test_support_and_admin_notifications_show_keys(client, auth_headers):
    _, headers = _setup(client, auth_headers)
    response = client.get("/api/notifications", headers=headers["support"])
    assert response.status_code == 200
    notes = response.json()["notifications"]
    assert len(notes) == 1
    assert KEY in notes[0]["message"]
    # Admin sees the broadcast license_created notification with the
    # full key in its message.
    response = client.get("/api/notifications", headers=auth_headers)
    assert response.status_code == 200
    assert KEY in response.text
    assert any(
        KEY in n["message"] for n in response.json()["notifications"]
    )


def test_viewer_audit_logs_redacted(client, auth_headers):
    _, headers = _setup(client, auth_headers)
    _grant_audit_read_to_viewer(client, auth_headers)
    response = client.get("/api/audit-logs", headers=headers["viewer"])
    assert response.status_code == 200, response.text
    assert KEY not in response.text
    rows = response.json()
    assert len(rows) >= 1
    # The license.create row: structured key field is nulled.
    create_row = next(r for r in rows if r["action"] == "license.create")
    assert create_row["details"]["key"] is None
    assert create_row["details"]["product"] == "M8 Product"
    # The channel row: structured license_key nulled, free text
    # redacted with "Hidden".
    channel_row = next(r for r in rows if r["action"] == "notify.sms_sent")
    assert channel_row["details"]["license_key"] is None
    assert KEY not in channel_row["details"]["text"]
    assert "Hidden" in channel_row["details"]["text"]


def test_manager_audit_logs_show_keys(client, auth_headers):
    _, headers = _setup(client, auth_headers)
    response = client.get("/api/audit-logs", headers=headers["manager"])
    assert response.status_code == 200
    assert KEY in response.text
    create_row = next(
        r for r in response.json() if r["action"] == "license.create"
    )
    assert create_row["details"]["key"] == KEY


def test_viewer_audit_logs_forbidden_without_permission(client, auth_headers):
    _, headers = _setup(client, auth_headers)
    response = client.get("/api/audit-logs", headers=headers["viewer"])
    assert response.status_code == 403
