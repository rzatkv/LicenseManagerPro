"""Support departments + tickets (tickets round, 2026-12-15)."""
import os

import pytest


def _dept(client, headers, **overrides):
    payload = {
        "name_fa": "پشتیبانی فنی",
        "name_en": "Technical Support",
        "description_fa": "مشکلات فنی",
        "description_en": "Technical issues",
        "default_priority": "high",
        "sort_order": 1,
    }
    payload.update(overrides)
    response = client.post("/api/departments", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _ticket(client, headers, **overrides):
    payload = {
        "subject": "مشکل ورود به پنل",
        "message": "سلام، امکان ورود نیست.",
        "customer_name": "مشتری نمونه",
        "customer_mobile": "09120000000",
        "customer_email": "customer@example.com",
    }
    payload.update(overrides)
    response = client.post("/api/tickets", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _make_user(client, headers, email, role):
    response = client.post(
        "/api/users",
        json={"email": email, "password": "userpass123", "role": role},
        headers=headers,
    )
    assert response.status_code in (200, 201), response.text
    login = client.post(
        "/api/auth/login", json={"email": email, "password": "userpass123"}
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_department_crud_and_ticket_counts(client, auth_headers):
    dept = _dept(client, auth_headers)
    assert dept["ticket_count"] == 0
    ticket = _ticket(client, auth_headers, department_id=dept["id"])
    # Priority defaults to the department default.
    assert ticket["priority"] == "high"
    assert ticket["department_name_fa"] == "پشتیبانی فنی"

    listed = client.get("/api/departments", headers=auth_headers).json()
    assert listed[0]["ticket_count"] == 1
    assert listed[0]["open_ticket_count"] == 1

    updated = client.put(
        f"/api/departments/{dept['id']}",
        json={"is_active": False},
        headers=auth_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["is_active"] is False
    assert client.get(
        "/api/departments?active_only=true", headers=auth_headers
    ).json() == []

    # A department with tickets cannot be deleted.
    blocked = client.delete(
        f"/api/departments/{dept['id']}", headers=auth_headers
    )
    assert blocked.status_code == 400

    empty = _dept(client, auth_headers, name_fa="مالی", name_en="Billing")
    assert client.delete(
        f"/api/departments/{empty['id']}", headers=auth_headers
    ).status_code == 200


def test_create_ticket_requires_customer_and_active_department(
    client, auth_headers
):
    response = client.post(
        "/api/tickets",
        json={"subject": "x", "message": "y"},
        headers=auth_headers,
    )
    assert response.status_code == 400

    dept = _dept(client, auth_headers, is_active=False)
    response = client.post(
        "/api/tickets",
        json={
            "subject": "x", "message": "y",
            "customer_name": "c", "department_id": dept["id"],
        },
        headers=auth_headers,
    )
    assert response.status_code == 400

    # customer_id alone (loose reference) is enough.
    ticket = _ticket(
        client, auth_headers, customer_name=None, customer_id=42
    )
    assert ticket["customer_id"] == 42
    assert ticket["status"] == "open"
    assert ticket["source"] == "admin"
    assert ticket["customer_unread"] is True
    assert ticket["admin_unread"] is False
    assert len(ticket["messages"]) == 1


def test_reply_internal_note_status_flow_and_closed_guard(
    client, auth_headers
):
    ticket = _ticket(client, auth_headers)
    tid = ticket["id"]

    note = client.post(
        f"/api/tickets/{tid}/messages",
        json={"body": "یادداشت داخلی", "is_internal_note": True,
              "notify_sms": True},
        headers=auth_headers,
    )
    assert note.status_code == 201, note.text
    assert note.json()["is_internal_note"] is True
    assert note.json()["notification_status"] is None
    detail = client.get(f"/api/tickets/{tid}", headers=auth_headers).json()
    assert detail["status"] == "open"  # note does not move status

    reply = client.post(
        f"/api/tickets/{tid}/messages",
        json={"body": "پاسخ پشتیبانی"},
        headers=auth_headers,
    )
    assert reply.status_code == 201
    detail = client.get(f"/api/tickets/{tid}", headers=auth_headers).json()
    assert detail["status"] == "answered"
    assert detail["last_reply_by"] == "admin"
    assert detail["message_count"] == 3

    closed = client.put(
        f"/api/tickets/{tid}", json={"status": "closed"},
        headers=auth_headers,
    )
    assert closed.json()["closed_at"] is not None
    blocked = client.post(
        f"/api/tickets/{tid}/messages", json={"body": "دیر"},
        headers=auth_headers,
    )
    assert blocked.status_code == 400
    # Internal notes are still allowed on a closed ticket.
    assert client.post(
        f"/api/tickets/{tid}/messages",
        json={"body": "بسته شد", "is_internal_note": True},
        headers=auth_headers,
    ).status_code == 201

    reopened = client.put(
        f"/api/tickets/{tid}", json={"status": "in_progress"},
        headers=auth_headers,
    )
    assert reopened.json()["closed_at"] is None


def test_list_filters_search_stats_and_unread(client, auth_headers):
    dept = _dept(client, auth_headers)
    first = _ticket(client, auth_headers, department_id=dept["id"],
                    priority="urgent")
    second = _ticket(
        client, auth_headers, subject="سؤال مالی",
        customer_name="مشتری دوم", priority="low",
        customer_mobile="09990000000", customer_email="second@example.com",
    )
    client.put(
        f"/api/tickets/{second['id']}", json={"status": "closed"},
        headers=auth_headers,
    )

    def ids(url):
        response = client.get(url, headers=auth_headers)
        assert response.status_code == 200, response.text
        return [t["id"] for t in response.json()], response

    assert ids("/api/tickets?status=closed")[0] == [second["id"]]
    assert ids("/api/tickets?priority=urgent")[0] == [first["id"]]
    assert ids(f"/api/tickets?department_id={dept['id']}")[0] == [first["id"]]
    assert ids("/api/tickets?assignee_id=-1")[0] == [
        first["id"], second["id"]
    ] or set(ids("/api/tickets?assignee_id=-1")[0]) == {
        first["id"], second["id"]
    }
    assert ids("/api/tickets?search=مالی")[0] == [second["id"]]
    assert ids(f"/api/tickets?search={first['id']}")[0] == [first["id"]]
    assert client.get("/api/tickets?status=bogus", headers=auth_headers).status_code == 400

    _rows, response = ids("/api/tickets?skip=0&limit=1")
    assert response.headers["X-Total-Count"] == "2"

    stats = client.get("/api/tickets/stats", headers=auth_headers).json()
    assert stats["total"] == 2
    assert stats["open"] == 1
    assert stats["closed"] == 1
    assert stats["closed_today"] == 1
    assert stats["created_today"] == 2
    assert stats["urgent_open"] == 1
    assert stats["unassigned"] == 1

    # Simulate a customer reply flagging admin_unread, then mark read.
    from database import SessionLocal
    from models import Ticket

    db = SessionLocal()
    row = db.query(Ticket).filter(Ticket.id == first["id"]).first()
    row.admin_unread = True
    db.commit()
    db.close()
    assert ids("/api/tickets?unread_only=true")[0] == [first["id"]]
    read = client.post(
        f"/api/tickets/{first['id']}/read", headers=auth_headers
    )
    assert read.json()["admin_unread"] is False


def test_assign_and_unassign(client, auth_headers):
    assignees = client.get(
        "/api/tickets/assignees", headers=auth_headers
    ).json()
    assert assignees and assignees[0]["email"] == "admin@example.com"
    ticket = _ticket(client, auth_headers)
    assigned = client.put(
        f"/api/tickets/{ticket['id']}",
        json={"assignee_id": assignees[0]["id"]},
        headers=auth_headers,
    )
    assert assigned.json()["assignee_name"]
    unassigned = client.put(
        f"/api/tickets/{ticket['id']}", json={"assignee_id": None},
        headers=auth_headers,
    )
    assert unassigned.json()["assignee_id"] is None
    bad = client.put(
        f"/api/tickets/{ticket['id']}", json={"assignee_id": 99999},
        headers=auth_headers,
    )
    assert bad.status_code == 400


def test_permissions_default_none(client, auth_headers):
    ticket = _ticket(client, auth_headers)
    viewer = _make_user(client, auth_headers, "viewer2@example.com", "viewer")
    support = _make_user(
        client, auth_headers, "support2@example.com", "support"
    )
    for headers in (viewer, support):
        assert client.get("/api/tickets", headers=headers).status_code == 403
        assert client.get(
            "/api/departments", headers=headers
        ).status_code == 403
        assert client.post(
            "/api/tickets",
            json={"subject": "x", "message": "y", "customer_name": "c"},
            headers=headers,
        ).status_code == 403
        assert client.delete(
            f"/api/tickets/{ticket['id']}", headers=headers
        ).status_code == 403
    # Unauthenticated too.
    assert client.get("/api/tickets").status_code in (401, 403)


def test_attachment_upload_validation_download_delete(
    client, auth_headers, tmp_path, monkeypatch
):
    from services import tickets as ticket_service

    monkeypatch.setattr(ticket_service, "UPLOAD_DIR", str(tmp_path))
    ticket = _ticket(client, auth_headers)
    message_id = ticket["messages"][0]["id"]

    bad = client.post(
        f"/api/tickets/{ticket['id']}/attachments",
        files={"file": ("evil.svg", b"<svg onload=alert(1)>", "image/svg+xml")},
        headers=auth_headers,
    )
    assert bad.status_code == 400
    traversal = client.post(
        f"/api/tickets/{ticket['id']}/attachments",
        files={"file": ("../../evil.php", b"<?php", "text/php")},
        headers=auth_headers,
    )
    assert traversal.status_code == 400

    ok = client.post(
        f"/api/tickets/{ticket['id']}/attachments",
        files={"file": ("گزارش.txt", "متن گزارش".encode(), "text/plain")},
        data={"message_id": str(message_id)},
        headers=auth_headers,
    )
    assert ok.status_code == 201, ok.text
    attachment = ok.json()
    assert attachment["message_id"] == message_id
    assert attachment["content_type"] == "text/plain"
    assert os.listdir(tmp_path)  # stored under a random name

    download = client.get(
        f"/api/tickets/{ticket['id']}/attachments/{attachment['id']}/download",
        headers=auth_headers,
    )
    assert download.status_code == 200
    assert download.content.decode() == "متن گزارش"
    assert "attachment" in download.headers["content-disposition"]

    deleted = client.delete(
        f"/api/tickets/{ticket['id']}/attachments/{attachment['id']}",
        headers=auth_headers,
    )
    assert deleted.status_code == 200
    assert os.listdir(tmp_path) == []


def test_notify_hooks_graceful_and_recorded(client, auth_headers, monkeypatch):
    from services import mail as mail_service
    from services import sms as sms_service

    sent = {}
    monkeypatch.setattr(
        sms_service, "send_sms",
        lambda db, to, text: sent.setdefault("sms", (to, text)) or True,
    )
    monkeypatch.setattr(
        mail_service, "send_mail_detailed",
        lambda db, to, subject, body: (True, None),
    )
    ticket = _ticket(client, auth_headers)
    reply = client.post(
        f"/api/tickets/{ticket['id']}/messages",
        json={"body": "پاسخ", "notify_sms": True, "notify_email": True},
        headers=auth_headers,
    )
    assert reply.status_code == 201, reply.text
    assert reply.json()["notification_status"] == "sms:sent,email:sent"
    assert sent["sms"][0] == "09120000000"

    # No contact details -> recorded, never an error.
    bare = _ticket(
        client, auth_headers, customer_mobile=None, customer_email=None
    )
    reply = client.post(
        f"/api/tickets/{bare['id']}/messages",
        json={"body": "پاسخ", "notify_sms": True, "notify_email": True},
        headers=auth_headers,
    )
    assert reply.json()["notification_status"] == (
        "sms:no_contact,email:no_contact"
    )


def test_delete_ticket_removes_thread(client, auth_headers):
    ticket = _ticket(client, auth_headers)
    assert client.delete(
        f"/api/tickets/{ticket['id']}", headers=auth_headers
    ).status_code == 200
    assert client.get(
        f"/api/tickets/{ticket['id']}", headers=auth_headers
    ).status_code == 404


@pytest.mark.parametrize("path", ["/api/tickets/stats", "/api/tickets/assignees"])
def test_stats_and_assignees_not_shadowed_by_id(client, auth_headers, path):
    assert client.get(path, headers=auth_headers).status_code == 200
