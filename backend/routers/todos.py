"""Per-admin to-do list (Dariush dashboard widget, 2026-12-16; JWT).

Each admin owns their own items: list/create/update/delete are all
scoped to the authenticated user, and another admin's id 404s — the
existence of another admin's item is never leaked (the
calendar-events pattern). No extra permission: it is the admin's own
personal list, like their dashboard layout preferences.
"""
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session

from database import get_db
from models import AdminTodo, User
from schemas import TodoCreateRequest, TodoResponse, TodoUpdateRequest
from utils.auth import get_current_user

router = APIRouter()


def _serialize(row: AdminTodo) -> dict:
    return {
        "id": row.id,
        "title": row.title,
        "done": row.done,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _owned_todo(db: Session, todo_id: int, admin_id: int) -> AdminTodo:
    """The admin's own item, or 404 (also for another admin's id)."""
    row = (
        db.query(AdminTodo)
        .filter(AdminTodo.id == todo_id, AdminTodo.admin_id == admin_id)
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="To-do item not found")
    return row


@router.get("", response_model=list[TodoResponse])
def list_todos(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The caller's own items: open first (oldest first), then done."""
    rows = (
        db.query(AdminTodo)
        .filter(AdminTodo.admin_id == current_user.id)
        .order_by(AdminTodo.done.asc(), AdminTodo.id.asc())
        .all()
    )
    return [_serialize(row) for row in rows]


@router.post("", response_model=TodoResponse, status_code=201)
def create_todo(
    request: TodoCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    row = AdminTodo(
        admin_id=current_user.id,
        title=request.title.strip(),
        done=False,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _serialize(row)


@router.put("/{todo_id}", response_model=TodoResponse)
def update_todo(
    todo_id: int,
    request: TodoUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Partial update: title and/or done (check/uncheck, rename)."""
    row = _owned_todo(db, todo_id, current_user.id)
    data = request.model_dump(exclude_unset=True)
    if "title" in data and data["title"] is not None:
        row.title = data["title"].strip()
    if "done" in data and data["done"] is not None:
        row.done = data["done"]
    db.commit()
    db.refresh(row)
    return _serialize(row)


@router.delete("/{todo_id}", status_code=204)
def delete_todo(
    todo_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    row = _owned_todo(db, todo_id, current_user.id)
    db.delete(row)
    db.commit()
    return Response(status_code=204)
