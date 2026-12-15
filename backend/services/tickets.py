"""Support departments + tickets business logic (tickets round,
Reza 2026-12-15).

Admin side only for now: an admin opens a ticket for a customer,
replies, adds internal notes, assigns, changes status/priority and
closes/reopens. The model already supports the future customer side
(department selection, source="customer", customer_unread/admin_unread,
internal notes hidden from customers).

The customers entity is built separately, so tickets hold a loose
integer ``customer_id`` plus denormalized name/mobile/email snapshots —
no foreign key to a table this round does not own.

Attachments: bytes under backend/uploads/tickets/ (same untracked
uploads/ tree as logos, so --repair never touches them), random stored
names, extension allowlist + size cap, download only through the
permission-gated API. SVG/HTML/scripts are rejected outright (stored
XSS / active content); downloads are served as attachments with
nosniff by the router.
"""
import logging
import os
import re
import uuid
from datetime import datetime, time, timedelta

from fastapi import HTTPException
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from database import escape_like, utcnow
from models import (
    SupportDepartment,
    Ticket,
    TicketAttachment,
    TicketMessage,
    User,
)

logger = logging.getLogger(__name__)

STATUSES = ("open", "in_progress", "answered", "closed")
PRIORITIES = ("low", "medium", "high", "urgent")

UPLOAD_DIR = os.path.normpath(
    os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "uploads", "tickets"
    )
)
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
ALLOWED_EXTENSIONS = {
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "txt", "zip",
    "doc", "docx", "xls", "xlsx", "csv", "log",
}
_EXTENSION_CONTENT_TYPES = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
    "txt": "text/plain",
    "log": "text/plain",
    "csv": "text/csv",
    "zip": "application/zip",
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls": "application/vnd.ms-excel",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}


def _clean(value):
    """Trim a string field; empty becomes None."""
    if value is None:
        return None
    value = str(value).strip()
    return value or None


def _user_name(user) -> str | None:
    if user is None:
        return None
    return user.display_name or user.email


# --- Departments -----------------------------------------------------------


def serialize_department(db: Session, dept: SupportDepartment) -> dict:
    ticket_count = (
        db.query(func.count(Ticket.id))
        .filter(Ticket.department_id == dept.id)
        .scalar()
        or 0
    )
    open_count = (
        db.query(func.count(Ticket.id))
        .filter(Ticket.department_id == dept.id, Ticket.status != "closed")
        .scalar()
        or 0
    )
    return {
        "id": dept.id,
        "name_fa": dept.name_fa,
        "name_en": dept.name_en,
        "description_fa": dept.description_fa,
        "description_en": dept.description_en,
        "is_active": dept.is_active,
        "sort_order": dept.sort_order,
        "default_priority": dept.default_priority,
        "ticket_count": ticket_count,
        "open_ticket_count": open_count,
        "created_at": dept.created_at,
        "updated_at": dept.updated_at,
    }


def get_department(department_id: int, db: Session) -> SupportDepartment:
    dept = (
        db.query(SupportDepartment)
        .filter(SupportDepartment.id == department_id)
        .first()
    )
    if not dept:
        raise HTTPException(status_code=404, detail="Department not found")
    return dept


def list_departments(db: Session, active_only: bool = False):
    query = db.query(SupportDepartment)
    if active_only:
        query = query.filter(SupportDepartment.is_active.is_(True))
    return query.order_by(
        SupportDepartment.sort_order, SupportDepartment.id
    ).all()


def create_department(request, db: Session) -> SupportDepartment:
    dept = SupportDepartment(
        name_fa=request.name_fa.strip(),
        name_en=request.name_en.strip(),
        description_fa=_clean(request.description_fa),
        description_en=_clean(request.description_en),
        is_active=request.is_active,
        sort_order=request.sort_order,
        default_priority=request.default_priority,
    )
    db.add(dept)
    db.commit()
    db.refresh(dept)
    return dept


def update_department(department_id: int, request, db: Session) -> SupportDepartment:
    dept = get_department(department_id, db)
    data = request.model_dump(exclude_unset=True)
    for field in ("name_fa", "name_en"):
        if data.get(field) is not None:
            setattr(dept, field, data[field].strip())
    for field in ("description_fa", "description_en"):
        if field in data:
            setattr(dept, field, _clean(data[field]))
    for field in ("is_active", "sort_order", "default_priority"):
        if data.get(field) is not None:
            setattr(dept, field, data[field])
    db.commit()
    db.refresh(dept)
    return dept


def delete_department(department_id: int, db: Session) -> None:
    dept = get_department(department_id, db)
    count = (
        db.query(func.count(Ticket.id))
        .filter(Ticket.department_id == department_id)
        .scalar()
        or 0
    )
    if count:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete department: {count} ticket(s) reference it",
        )
    db.delete(dept)
    db.commit()


# --- Tickets ---------------------------------------------------------------


def _validate_assignee(db: Session, assignee_id) -> User | None:
    if assignee_id is None:
        return None
    user = db.query(User).filter(User.id == assignee_id).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=400, detail="Assignee not found")
    return user


def _validate_department_for_new_ticket(db: Session, department_id):
    if department_id is None:
        return None
    dept = get_department(department_id, db)
    if not dept.is_active:
        raise HTTPException(
            status_code=400, detail="Department is not active"
        )
    return dept


def serialize_attachment(att: TicketAttachment) -> dict:
    return {
        "id": att.id,
        "ticket_id": att.ticket_id,
        "message_id": att.message_id,
        "filename": att.filename,
        "content_type": att.content_type,
        "size_bytes": att.size_bytes,
        "created_at": att.created_at,
    }


def serialize_message(message: TicketMessage) -> dict:
    return {
        "id": message.id,
        "ticket_id": message.ticket_id,
        "author_type": message.author_type,
        "author_id": message.author_id,
        "author_name": message.author_name,
        "body": message.body,
        "is_internal_note": message.is_internal_note,
        "notification_status": message.notification_status,
        "attachments": [
            serialize_attachment(a)
            for a in sorted(message.attachments, key=lambda a: a.id)
        ],
        "created_at": message.created_at,
    }


def serialize_ticket(db: Session, ticket: Ticket) -> dict:
    dept = ticket.department
    assignee = (
        db.query(User).filter(User.id == ticket.assignee_id).first()
        if ticket.assignee_id
        else None
    )
    creator = (
        db.query(User).filter(User.id == ticket.created_by_id).first()
        if ticket.created_by_id
        else None
    )
    return {
        "id": ticket.id,
        "subject": ticket.subject,
        "department_id": ticket.department_id,
        "department_name_fa": dept.name_fa if dept else None,
        "department_name_en": dept.name_en if dept else None,
        "customer_id": ticket.customer_id,
        "customer_name": ticket.customer_name,
        "customer_mobile": ticket.customer_mobile,
        "customer_email": ticket.customer_email,
        "status": ticket.status,
        "priority": ticket.priority,
        "assignee_id": ticket.assignee_id,
        "assignee_name": _user_name(assignee),
        "created_by_id": ticket.created_by_id,
        "created_by_name": _user_name(creator),
        "source": ticket.source,
        "admin_unread": ticket.admin_unread,
        "customer_unread": ticket.customer_unread,
        "message_count": len(ticket.messages),
        "attachment_count": len(ticket.attachments),
        "last_reply_at": ticket.last_reply_at,
        "last_reply_by": ticket.last_reply_by,
        "closed_at": ticket.closed_at,
        "created_at": ticket.created_at,
        "updated_at": ticket.updated_at,
    }


def serialize_ticket_detail(db: Session, ticket: Ticket) -> dict:
    data = serialize_ticket(db, ticket)
    data["messages"] = [
        serialize_message(m)
        for m in sorted(ticket.messages, key=lambda m: (m.created_at, m.id))
    ]
    data["attachments"] = [
        serialize_attachment(a)
        for a in sorted(ticket.attachments, key=lambda a: a.id)
    ]
    return data


def get_ticket(ticket_id: int, db: Session) -> Ticket:
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return ticket


def list_tickets(
    db: Session,
    search: str | None = None,
    status: str | None = None,
    priority: str | None = None,
    department_id: int | None = None,
    assignee_id: int | None = None,
    customer_id: int | None = None,
    date_from=None,
    date_to=None,
    unread_only: bool = False,
):
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=400, detail="Invalid status")
    if priority is not None and priority not in PRIORITIES:
        raise HTTPException(status_code=400, detail="Invalid priority")
    query = db.query(Ticket)
    if status:
        query = query.filter(Ticket.status == status)
    if priority:
        query = query.filter(Ticket.priority == priority)
    if department_id is not None:
        query = query.filter(Ticket.department_id == department_id)
    if assignee_id is not None:
        # -1 is the "unassigned" filter the UI sends.
        if assignee_id < 0:
            query = query.filter(Ticket.assignee_id.is_(None))
        else:
            query = query.filter(Ticket.assignee_id == assignee_id)
    if customer_id is not None:
        query = query.filter(Ticket.customer_id == customer_id)
    if unread_only:
        query = query.filter(Ticket.admin_unread.is_(True))
    if date_from is not None:
        query = query.filter(
            Ticket.created_at >= datetime.combine(date_from, time.min)
        )
    if date_to is not None:
        query = query.filter(
            Ticket.created_at
            < datetime.combine(date_to + timedelta(days=1), time.min)
        )
    if search:
        term = f"%{escape_like(search.strip())}%"
        conditions = [
            Ticket.subject.like(term, escape="\\"),
            Ticket.customer_name.like(term, escape="\\"),
            Ticket.customer_mobile.like(term, escape="\\"),
            Ticket.customer_email.like(term, escape="\\"),
        ]
        if search.strip().isdigit():
            conditions.append(Ticket.id == int(search.strip()))
            conditions.append(Ticket.customer_id == int(search.strip()))
        query = query.filter(or_(*conditions))
    # Unread first, then most recently active.
    return query.order_by(
        Ticket.admin_unread.desc(), Ticket.updated_at.desc(), Ticket.id.desc()
    )


def ticket_stats(db: Session) -> dict:
    today_start = datetime.combine(utcnow().date(), time.min)

    def count(*conditions):
        return (
            db.query(func.count(Ticket.id)).filter(*conditions).scalar() or 0
        )

    return {
        "total": count(),
        "open": count(Ticket.status == "open"),
        "in_progress": count(Ticket.status == "in_progress"),
        "answered": count(Ticket.status == "answered"),
        "closed": count(Ticket.status == "closed"),
        "closed_today": count(
            Ticket.status == "closed", Ticket.closed_at >= today_start
        ),
        "created_today": count(Ticket.created_at >= today_start),
        "unread": count(Ticket.admin_unread.is_(True)),
        "unassigned": count(
            Ticket.assignee_id.is_(None), Ticket.status != "closed"
        ),
        "urgent_open": count(
            Ticket.priority == "urgent", Ticket.status != "closed"
        ),
    }


def _notify_customer(db: Session, ticket: Ticket, body: str,
                     notify_sms: bool, notify_email: bool) -> str | None:
    """Optional SMS/email notification of an admin reply.

    Best-effort and graceful: unconfigured channels / missing contact
    details are reported in the returned status string, never raised.
    Returns None when no notification was requested.
    """
    if not notify_sms and not notify_email:
        return None
    outcomes = []
    text = (
        f"پاسخ جدید برای تیکت #{ticket.id} «{ticket.subject}» ثبت شد.\n"
        f"{body[:300]}"
    )
    if notify_sms:
        if not ticket.customer_mobile:
            outcomes.append("sms:no_contact")
        else:
            try:
                from services.sms import send_sms

                sent = send_sms(db, ticket.customer_mobile, text)
                outcomes.append("sms:sent" if sent else "sms:not_configured")
            except Exception:  # noqa: BLE001 - notification never breaks a reply
                logger.exception("Ticket SMS notification failed")
                outcomes.append("sms:failed")
    if notify_email:
        if not ticket.customer_email:
            outcomes.append("email:no_contact")
        else:
            try:
                from services.mail import send_mail_detailed

                sent, reason = send_mail_detailed(
                    db,
                    ticket.customer_email,
                    f"پاسخ تیکت #{ticket.id}: {ticket.subject}",
                    text,
                )
                outcomes.append(
                    "email:sent" if sent else f"email:{reason or 'failed'}"
                )
            except Exception:  # noqa: BLE001
                logger.exception("Ticket email notification failed")
                outcomes.append("email:failed")
    return ",".join(outcomes) or None


def create_ticket(request, db: Session, current_user) -> Ticket:
    if request.customer_id is None and not _clean(request.customer_name):
        raise HTTPException(
            status_code=400,
            detail="customer_name or customer_id is required",
        )
    dept = _validate_department_for_new_ticket(db, request.department_id)
    _validate_assignee(db, request.assignee_id)
    priority = request.priority or (
        dept.default_priority if dept else "medium"
    )
    now = utcnow()
    ticket = Ticket(
        subject=request.subject.strip(),
        department_id=request.department_id,
        customer_id=request.customer_id,
        customer_name=_clean(request.customer_name),
        customer_mobile=_clean(request.customer_mobile),
        customer_email=_clean(
            str(request.customer_email) if request.customer_email else None
        ),
        status="open",
        priority=priority,
        assignee_id=request.assignee_id,
        created_by_id=current_user.id,
        source="admin",
        admin_unread=False,
        customer_unread=True,
        last_reply_at=now,
        last_reply_by="admin",
    )
    db.add(ticket)
    db.flush()
    message = TicketMessage(
        ticket_id=ticket.id,
        author_type="admin",
        author_id=current_user.id,
        author_name=_user_name(current_user),
        body=request.message.strip(),
        is_internal_note=False,
    )
    db.add(message)
    db.flush()
    message.notification_status = _notify_customer(
        db, ticket, message.body, request.notify_sms, request.notify_email
    )
    db.commit()
    db.refresh(ticket)
    return ticket


def reply_ticket(ticket_id: int, request, db: Session, current_user) -> TicketMessage:
    ticket = get_ticket(ticket_id, db)
    if ticket.status == "closed" and not request.is_internal_note:
        raise HTTPException(
            status_code=400,
            detail="Ticket is closed; reopen it before replying",
        )
    now = utcnow()
    message = TicketMessage(
        ticket_id=ticket.id,
        author_type="admin",
        author_id=current_user.id,
        author_name=_user_name(current_user),
        body=request.body.strip(),
        is_internal_note=bool(request.is_internal_note),
    )
    db.add(message)
    db.flush()
    if not message.is_internal_note:
        # A public admin reply means the ball is in the customer's
        # court; internal notes change neither status nor unread flags.
        ticket.status = "answered"
        ticket.closed_at = None
        ticket.customer_unread = True
        ticket.admin_unread = False
        ticket.last_reply_at = now
        ticket.last_reply_by = "admin"
        message.notification_status = _notify_customer(
            db, ticket, message.body, request.notify_sms, request.notify_email
        )
    ticket.updated_at = now
    db.commit()
    db.refresh(message)
    return message


def update_ticket(ticket_id: int, request, db: Session) -> Ticket:
    ticket = get_ticket(ticket_id, db)
    data = request.model_dump(exclude_unset=True)
    if "department_id" in data:
        # Moving to an inactive department is allowed only as a
        # historical record; new assignments must be active. An
        # explicit null clears the department.
        if data["department_id"] is not None and data["department_id"] != ticket.department_id:
            _validate_department_for_new_ticket(db, data["department_id"])
        ticket.department_id = data["department_id"]
    if "assignee_id" in data:
        _validate_assignee(db, data["assignee_id"])
        ticket.assignee_id = data["assignee_id"]
    if data.get("subject"):
        ticket.subject = data["subject"].strip()
    if data.get("priority"):
        ticket.priority = data["priority"]
    if "customer_id" in data:
        ticket.customer_id = data["customer_id"]
    for field in ("customer_name", "customer_mobile"):
        if field in data:
            setattr(ticket, field, _clean(data[field]))
    if "customer_email" in data:
        value = data["customer_email"]
        ticket.customer_email = _clean(str(value) if value else None)
    if data.get("status"):
        ticket.status = data["status"]
        ticket.closed_at = utcnow() if data["status"] == "closed" else None
    ticket.updated_at = utcnow()
    db.commit()
    db.refresh(ticket)
    return ticket


def mark_read(ticket_id: int, db: Session) -> Ticket:
    ticket = get_ticket(ticket_id, db)
    if ticket.admin_unread:
        ticket.admin_unread = False
        db.commit()
        db.refresh(ticket)
    return ticket


def delete_ticket(ticket_id: int, db: Session) -> None:
    ticket = get_ticket(ticket_id, db)
    stored = [a.stored_name for a in ticket.attachments]
    db.delete(ticket)
    db.commit()
    for name in stored:
        _remove_stored_file(name)


def list_assignees(db: Session):
    users = (
        db.query(User)
        .filter(User.is_active.is_(True))
        .order_by(User.display_name, User.email)
        .all()
    )
    return [
        {"id": u.id, "name": _user_name(u), "email": u.email} for u in users
    ]


# --- Attachments -----------------------------------------------------------


def _remove_stored_file(stored_name: str) -> None:
    try:
        path = os.path.join(UPLOAD_DIR, os.path.basename(stored_name))
        if os.path.isfile(path):
            os.remove(path)
    except OSError:
        logger.warning("Could not remove ticket attachment %s", stored_name)


def _safe_display_name(filename: str) -> str:
    name = os.path.basename((filename or "file").replace("\\", "/"))
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    return name[:255] or "file"


async def save_attachment(
    ticket_id: int, upload, message_id, db: Session, current_user
) -> TicketAttachment:
    ticket = get_ticket(ticket_id, db)
    if message_id is not None:
        message = (
            db.query(TicketMessage)
            .filter(
                TicketMessage.id == message_id,
                TicketMessage.ticket_id == ticket_id,
            )
            .first()
        )
        if not message:
            raise HTTPException(status_code=404, detail="Message not found")
    display_name = _safe_display_name(upload.filename or "")
    extension = display_name.rsplit(".", 1)[-1].lower() if "." in display_name else ""
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="File type is not allowed for ticket attachments",
        )
    content = await upload.read(MAX_ATTACHMENT_BYTES + 1)
    if len(content) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(
            status_code=400, detail="Attachment exceeds the 10 MB limit"
        )
    if not content:
        raise HTTPException(status_code=400, detail="Attachment is empty")
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex}.{extension}"
    path = os.path.join(UPLOAD_DIR, stored_name)
    with open(path, "wb") as handle:
        handle.write(content)
    attachment = TicketAttachment(
        ticket_id=ticket.id,
        message_id=message_id,
        filename=display_name,
        stored_name=stored_name,
        # Server-derived from the allowlisted extension, never the
        # client-supplied header.
        content_type=_EXTENSION_CONTENT_TYPES[extension],
        size_bytes=len(content),
        uploaded_by_id=current_user.id,
    )
    db.add(attachment)
    ticket.updated_at = utcnow()
    db.commit()
    db.refresh(attachment)
    return attachment


def get_attachment(ticket_id: int, attachment_id: int, db: Session):
    attachment = (
        db.query(TicketAttachment)
        .filter(
            TicketAttachment.id == attachment_id,
            TicketAttachment.ticket_id == ticket_id,
        )
        .first()
    )
    if not attachment:
        raise HTTPException(status_code=404, detail="Attachment not found")
    path = os.path.join(UPLOAD_DIR, os.path.basename(attachment.stored_name))
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Attachment file missing")
    return attachment, path


def delete_attachment(ticket_id: int, attachment_id: int, db: Session) -> None:
    attachment, _path = get_attachment(ticket_id, attachment_id, db)
    stored = attachment.stored_name
    db.delete(attachment)
    db.commit()
    _remove_stored_file(stored)
