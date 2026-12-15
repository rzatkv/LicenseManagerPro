"""Ticket + support-department routes (tickets round, 2026-12-15).

Categorized permissions, default none (only the admin role holds them
via "*"): tickets:read / create / reply / update / delete and
departments:read / write / delete. The department list is also
readable with tickets:read or tickets:create (the ticket form needs
it), and the assignee list with tickets:read — neither leaks more
than the ticket pages already show.
"""
from datetime import date
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
)
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from database import get_db
from schemas import (
    DepartmentCreateRequest,
    DepartmentResponse,
    DepartmentUpdateRequest,
    MessageResponse,
    TicketAssigneeResponse,
    TicketAttachmentResponse,
    TicketCreateRequest,
    TicketDetailResponse,
    TicketMessageResponse,
    TicketReplyRequest,
    TicketResponse,
    TicketStatsResponse,
    TicketUpdateRequest,
)
from services import tickets as ticket_service
from services.audit import log_audit
from utils.auth import get_current_user
from utils.pagination import Pagination, paginate_query, pagination_params
from utils.permissions import require_permission, user_has_permission

router = APIRouter()
departments_router = APIRouter()

_read = require_permission("tickets:read")
_create = require_permission("tickets:create")
_reply = require_permission("tickets:reply")
_update = require_permission("tickets:update")
_delete = require_permission("tickets:delete")
_dept_write = require_permission("departments:write")
_dept_delete = require_permission("departments:delete")


def _require_attachment_upload(current_user=Depends(get_current_user)):
    # The create form attaches to the first message (tickets:create);
    # replies attach to theirs (tickets:reply). Either may upload.
    if not any(
        user_has_permission(current_user, perm)
        for perm in ("tickets:create", "tickets:reply")
    ):
        raise HTTPException(
            status_code=403, detail="Permission 'tickets:reply' required"
        )
    return current_user


def _require_department_read(current_user=Depends(get_current_user)):
    if not any(
        user_has_permission(current_user, perm)
        for perm in ("departments:read", "tickets:read", "tickets:create")
    ):
        raise HTTPException(
            status_code=403, detail="Permission 'departments:read' required"
        )
    return current_user


# --- Departments -----------------------------------------------------------


@departments_router.get("", response_model=list[DepartmentResponse])
def list_departments(
    active_only: bool = Query(default=False),
    db: Session = Depends(get_db),
    _current_user=Depends(_require_department_read),
):
    return [
        ticket_service.serialize_department(db, dept)
        for dept in ticket_service.list_departments(db, active_only=active_only)
    ]


@departments_router.post("", response_model=DepartmentResponse, status_code=201)
def create_department(
    request: DepartmentCreateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_dept_write),
):
    dept = ticket_service.create_department(request, db)
    log_audit(
        db, current_user.email, "department.create", "department", dept.id,
        {"name_fa": dept.name_fa, "name_en": dept.name_en},
    )
    return ticket_service.serialize_department(db, dept)


@departments_router.get("/{department_id}", response_model=DepartmentResponse)
def get_department(
    department_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_require_department_read),
):
    return ticket_service.serialize_department(
        db, ticket_service.get_department(department_id, db)
    )


@departments_router.put("/{department_id}", response_model=DepartmentResponse)
def update_department(
    department_id: int,
    request: DepartmentUpdateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_dept_write),
):
    dept = ticket_service.update_department(department_id, request, db)
    log_audit(
        db, current_user.email, "department.update", "department", dept.id,
        {"name_fa": dept.name_fa, "is_active": dept.is_active},
    )
    return ticket_service.serialize_department(db, dept)


@departments_router.delete("/{department_id}", response_model=MessageResponse)
def delete_department(
    department_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_dept_delete),
):
    ticket_service.delete_department(department_id, db)
    log_audit(
        db, current_user.email, "department.delete", "department", department_id
    )
    return {"message": "Department deleted successfully"}


# --- Tickets ---------------------------------------------------------------


@router.get("/stats", response_model=TicketStatsResponse)
def ticket_stats(
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    return ticket_service.ticket_stats(db)


@router.get("/assignees", response_model=list[TicketAssigneeResponse])
def list_assignees(
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    return ticket_service.list_assignees(db)


@router.get("", response_model=list[TicketResponse])
def list_tickets(
    response: Response,
    search: str | None = Query(default=None),
    status: str | None = Query(default=None),
    priority: str | None = Query(default=None),
    department_id: int | None = Query(default=None),
    assignee_id: int | None = Query(default=None),
    customer_id: int | None = Query(default=None),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    unread_only: bool = Query(default=False),
    page: Pagination = Depends(pagination_params),
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    query = ticket_service.list_tickets(
        db,
        search=search,
        status=status,
        priority=priority,
        department_id=department_id,
        assignee_id=assignee_id,
        customer_id=customer_id,
        date_from=date_from,
        date_to=date_to,
        unread_only=unread_only,
    )
    rows = paginate_query(query, response, page)
    return [ticket_service.serialize_ticket(db, t) for t in rows]


@router.post("", response_model=TicketDetailResponse, status_code=201)
def create_ticket(
    request: TicketCreateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_create),
):
    ticket = ticket_service.create_ticket(request, db, current_user)
    log_audit(
        db, current_user.email, "ticket.create", "ticket", ticket.id,
        {
            "subject": ticket.subject,
            "department_id": ticket.department_id,
            "customer_id": ticket.customer_id,
            "priority": ticket.priority,
        },
    )
    return ticket_service.serialize_ticket_detail(db, ticket)


@router.get("/{ticket_id}", response_model=TicketDetailResponse)
def get_ticket(
    ticket_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    return ticket_service.serialize_ticket_detail(
        db, ticket_service.get_ticket(ticket_id, db)
    )


@router.put("/{ticket_id}", response_model=TicketResponse)
def update_ticket(
    ticket_id: int,
    request: TicketUpdateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_update),
):
    ticket = ticket_service.update_ticket(ticket_id, request, db)
    log_audit(
        db, current_user.email, "ticket.update", "ticket", ticket.id,
        {
            "status": ticket.status,
            "priority": ticket.priority,
            "assignee_id": ticket.assignee_id,
            "department_id": ticket.department_id,
        },
    )
    return ticket_service.serialize_ticket(db, ticket)


@router.post("/{ticket_id}/read", response_model=TicketResponse)
def mark_ticket_read(
    ticket_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    ticket = ticket_service.mark_read(ticket_id, db)
    return ticket_service.serialize_ticket(db, ticket)


@router.post(
    "/{ticket_id}/messages",
    response_model=TicketMessageResponse,
    status_code=201,
)
def reply_ticket(
    ticket_id: int,
    request: TicketReplyRequest,
    db: Session = Depends(get_db),
    current_user=Depends(_reply),
):
    message = ticket_service.reply_ticket(ticket_id, request, db, current_user)
    log_audit(
        db, current_user.email,
        "ticket.internal_note" if message.is_internal_note else "ticket.reply",
        "ticket", ticket_id,
        {"message_id": message.id,
         "notification_status": message.notification_status},
    )
    return ticket_service.serialize_message(message)


@router.delete("/{ticket_id}", response_model=MessageResponse)
def delete_ticket(
    ticket_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_delete),
):
    ticket_service.delete_ticket(ticket_id, db)
    log_audit(db, current_user.email, "ticket.delete", "ticket", ticket_id)
    return {"message": "Ticket deleted successfully"}


# --- Attachments -----------------------------------------------------------


@router.post(
    "/{ticket_id}/attachments",
    response_model=TicketAttachmentResponse,
    status_code=201,
)
async def upload_attachment(
    ticket_id: int,
    file: UploadFile = File(...),
    message_id: int | None = Form(default=None),
    db: Session = Depends(get_db),
    current_user=Depends(_require_attachment_upload),
):
    attachment = await ticket_service.save_attachment(
        ticket_id, file, message_id, db, current_user
    )
    log_audit(
        db, current_user.email, "ticket.attachment_upload", "ticket",
        ticket_id,
        {"attachment_id": attachment.id, "filename": attachment.filename,
         "size_bytes": attachment.size_bytes},
    )
    return ticket_service.serialize_attachment(attachment)


@router.get("/{ticket_id}/attachments/{attachment_id}/download")
def download_attachment(
    ticket_id: int,
    attachment_id: int,
    db: Session = Depends(get_db),
    _current_user=Depends(_read),
):
    attachment, path = ticket_service.get_attachment(
        ticket_id, attachment_id, db
    )
    return FileResponse(
        path,
        media_type=attachment.content_type or "application/octet-stream",
        headers={
            "Content-Disposition": (
                "attachment; filename*=UTF-8''"
                + quote(attachment.filename)
            ),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete(
    "/{ticket_id}/attachments/{attachment_id}",
    response_model=MessageResponse,
)
def delete_attachment(
    ticket_id: int,
    attachment_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(_update),
):
    ticket_service.delete_attachment(ticket_id, attachment_id, db)
    log_audit(
        db, current_user.email, "ticket.attachment_delete", "ticket",
        ticket_id, {"attachment_id": attachment_id},
    )
    return {"message": "Attachment deleted successfully"}
