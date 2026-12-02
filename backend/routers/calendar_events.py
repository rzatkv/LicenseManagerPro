"""Custom calendar events (v3.0.23; JWT).

Each admin owns their own events: list/create/update/delete are all
scoped to the authenticated user, and another admin's id 404s — the
existence of another admin's event is never leaked (the same row is
indistinguishable from a nonexistent one).
"""
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from database import get_db
from models import CustomCalendarEvent, User
from schemas import (
    CalendarEventCreateRequest,
    CalendarEventResponse,
    CalendarEventUpdateRequest,
)
from utils.auth import get_current_user

router = APIRouter()


def _serialize(row: CustomCalendarEvent) -> dict:
    return {
        "id": row.id,
        "date": row.date.isoformat(),
        "title": row.title,
        "description": row.description,
    }


def _owned_event(db: Session, event_id: int, admin_id: int) -> CustomCalendarEvent:
    """The admin's own event, or 404 (also for another admin's id)."""
    row = (
        db.query(CustomCalendarEvent)
        .filter(
            CustomCalendarEvent.id == event_id,
            CustomCalendarEvent.admin_id == admin_id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Calendar event not found")
    return row


@router.get("", response_model=list[CalendarEventResponse])
def list_events(
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """List the caller's own events, newest date first. `from`/`to`
    (YYYY-MM-DD, inclusive) narrow the range; without them, all of
    the admin's events are returned."""
    query = db.query(CustomCalendarEvent).filter(
        CustomCalendarEvent.admin_id == current_user.id
    )
    if from_date is not None:
        query = query.filter(CustomCalendarEvent.date >= from_date)
    if to_date is not None:
        query = query.filter(CustomCalendarEvent.date <= to_date)
    rows = query.order_by(
        CustomCalendarEvent.date.desc(), CustomCalendarEvent.id.desc()
    ).all()
    return [_serialize(row) for row in rows]


@router.post("", response_model=CalendarEventResponse, status_code=201)
def create_event(
    request: CalendarEventCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    row = CustomCalendarEvent(
        admin_id=current_user.id,
        date=request.date,
        title=request.title,
        description=request.description,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _serialize(row)


@router.put("/{event_id}", response_model=CalendarEventResponse)
def update_event(
    event_id: int,
    request: CalendarEventUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Partial update: only the fields present in the body change
    (an explicit null clears the description)."""
    row = _owned_event(db, event_id, current_user.id)
    for field, value in request.model_dump(exclude_unset=True).items():
        setattr(row, field, value)
    db.commit()
    db.refresh(row)
    return _serialize(row)


@router.delete("/{event_id}", status_code=204)
def delete_event(
    event_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    row = _owned_event(db, event_id, current_user.id)
    db.delete(row)
    db.commit()
    return Response(status_code=204)
