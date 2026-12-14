"""Web terminal routes — prefix /api/terminal.

- GET  /api/terminal/config  -> {"gate_mode": "password"|"totp"}
- POST /api/terminal/verify  -> {"ticket": ..., "expires_in": 60}
- WS   /api/terminal/ws?ticket=...

All three require the "terminal:use" permission (no built-in role
holds it by default; the main admin grants it per role). The gate
confirmation (password or TOTP, per the terminal_gate_mode setting)
mints a single-use 60-second ticket bound to the user; the
WebSocket consumes it — a JWT never travels in a URL.

Wire protocol (JSON text frames both ways):
  client -> {"type": "input", "data": "..."}   keystrokes / paste
  client -> {"type": "resize", "cols": N, "rows": N}
  server -> {"type": "output", "data": "..."}  PTY output (utf-8)
  server -> {"type": "error", "message": "..."} then close
  server -> {"type": "exit", "code": N|null}   shell exited, then close

Close codes: 4401 invalid/expired ticket, 4403 user inactive or
terminal:use missing, 4429 too many concurrent sessions, 1011
spawn failure, 1000 normal/idle-timeout close.

Audit (entity "terminal"): terminal.gate.verify (success/failure),
terminal.session.open, terminal.command (every executed command
line), terminal.command.blocked (failure), terminal.session.close.
"""
import asyncio
import codecs
import json
import logging
import os
import secrets
import time

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket
from pydantic import BaseModel
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from database import SessionLocal, get_db
from models import User
from services import terminal as terminal_service
from services import twofa as twofa_service
from services.audit import log_audit
from services.settings import bruteforce_limits
from utils.auth import verify_password
from utils.permissions import require_permission, user_has_permission
from utils.rate_limit import (
    client_ip,
    is_ip_banned,
    rate_limit_2fa,
    record_auth_failure,
)

logger = logging.getLogger(__name__)

router = APIRouter()


def get_spawn_command() -> list[str]:
    """Dependency hook — tests override it with a harmless shell.
    Production: a root login shell via the sudoers drop-in entry
    the installer grants (NOPASSWD /bin/bash -l)."""
    return list(terminal_service.DEFAULT_SPAWN_COMMAND)


class VerifyRequest(BaseModel):
    password: str | None = None
    code: str | None = None


@router.get("/config")
def terminal_config(
    db: Session = Depends(get_db),
    _user: User = Depends(require_permission("terminal:use")),
):
    """What the gate popup must ask for."""
    return {"gate_mode": terminal_service.gate_mode(db)}


@router.post("/verify")
def terminal_verify(
    body: VerifyRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("terminal:use")),
    _rate_limited=Depends(rate_limit_2fa),
):
    """Confirm the gate (password or TOTP per terminal_gate_mode)
    and mint a single-use WebSocket ticket.

    Rate-limited like the 2FA exchange (5/min per IP) and failures
    feed the same IP-ban tracker as failed logins.
    """
    mode = terminal_service.gate_mode(db)
    max_attempts, ban_minutes = bruteforce_limits(db)
    if is_ip_banned(client_ip(request)):
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts, try again later",
        )

    def fail(status: int, detail: str, reason: str):
        record_auth_failure(request, current_user.email,
                            max_attempts, ban_minutes)
        log_audit(db, current_user.email, "terminal.gate.verify",
                  "terminal", None,
                  {"gate_mode": mode, "reason": reason},
                  result="failure")
        raise HTTPException(status_code=status, detail=detail)

    if mode == "totp":
        if not (current_user.totp_enabled and current_user.totp_secret):
            # Not a credential failure — do not feed the ban tracker.
            log_audit(db, current_user.email, "terminal.gate.verify",
                      "terminal", None,
                      {"gate_mode": mode, "reason": "totp_not_enabled"},
                      result="failure")
            raise HTTPException(
                status_code=400,
                detail=(
                    "TOTP is not enabled for your account. Enable "
                    "two-factor authentication first, or ask the main "
                    "admin to change the terminal gate mode."
                ),
            )
        if not body.code:
            raise HTTPException(status_code=400, detail="code is required")
        if not twofa_service.verify_totp_only(current_user, body.code, db):
            fail(401, "Invalid code", "invalid_code")
    else:
        if not body.password:
            raise HTTPException(status_code=400, detail="password is required")
        if not verify_password(body.password, current_user.hashed_password):
            fail(401, "Invalid password", "invalid_password")

    ticket = terminal_service.issue_ticket(current_user.id)
    log_audit(db, current_user.email, "terminal.gate.verify",
              "terminal", None, {"gate_mode": mode})
    return {
        "ticket": ticket,
        "expires_in": int(terminal_service.TICKET_TTL_SECONDS),
    }


def _audit(actor_email: str, action: str, session_id: str | None,
           details: dict | None = None, result: str = "success") -> None:
    """Audit-write on a short-lived session (the WebSocket handler
    must not hold a DB session for the life of the connection)."""
    db = SessionLocal()
    try:
        log_audit(db, actor_email, action, "terminal", session_id,
                  details, result=result)
    finally:
        db.close()


@router.websocket("/ws")
async def terminal_ws(
    websocket: WebSocket,
    spawn_command: list[str] = Depends(get_spawn_command),
):
    await websocket.accept()

    async def reject(code: int, message: str) -> None:
        try:
            await websocket.send_json({"type": "error", "message": message})
        except Exception:  # noqa: BLE001 - client may already be gone
            pass
        try:
            await websocket.close(code=code)
        except Exception:  # noqa: BLE001
            pass

    # Single-use ticket -> user. Re-check active + permission at WS
    # time: both may have changed since the gate confirmation.
    user_id = terminal_service.consume_ticket(
        websocket.query_params.get("ticket")
    )
    if user_id is None:
        await reject(4401, "Invalid or expired terminal ticket")
        return
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.id == user_id).first()
        if user is None or not user.is_active:
            await reject(4403, "User not found or inactive")
            return
        if not user_has_permission(user, "terminal:use"):
            await reject(4403, "Permission 'terminal:use' required")
            return
        actor_email = user.email
        is_main_admin = user_has_permission(user, "*")
        blocked = terminal_service.blocked_commands(db)
    finally:
        db.close()

    session_id = secrets.token_hex(8)
    if not terminal_service.register_session(user_id, session_id):
        await reject(
            4429,
            "Too many concurrent terminal sessions "
            f"(max {terminal_service.MAX_SESSIONS_PER_USER})",
        )
        return

    started_at = time.monotonic()
    last_activity = started_at
    close_reason = "disconnect"
    session_opened = False
    process = None
    master_fd = None
    try:
        try:
            process, master_fd = terminal_service.spawn_pty(spawn_command)
        except OSError as exc:
            logger.warning("Terminal spawn failed for %s: %s",
                           actor_email, exc)
            await websocket.send_json({
                "type": "output",
                "data": (
                    "\r\nFailed to start the terminal shell. "
                    "Check that the sudoers drop-in is installed "
                    "(re-run the installer with --repair).\r\n"
                ),
            })
            await _audit_async(actor_email, "terminal.session.open",
                               session_id, {"error": str(exc)},
                               result="failure")
            close_reason = "spawn_failed"
            await websocket.close(code=1011)
            return

        session_opened = True
        await _audit_async(actor_email, "terminal.session.open",
                           session_id,
                           {"client_ip": _ws_client_ip(websocket)})

        loop = asyncio.get_running_loop()
        output_queue: asyncio.Queue = asyncio.Queue()
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        alt_tracker = terminal_service.AltScreenTracker()

        # Audit callbacks fire from the interceptor (sync, in the
        # receive loop); queue the writes so input handling never
        # blocks on the database.
        audit_queue: asyncio.Queue = asyncio.Queue()

        def on_command(line: str) -> None:
            audit_queue.put_nowait(
                ("terminal.command", {"command": line}, "success"))

        def on_blocked(line: str, name: str | None) -> None:
            audit_queue.put_nowait((
                "terminal.command.blocked",
                {"command": line, "blocked_command": name},
                "failure",
            ))

        interceptor = terminal_service.InputInterceptor(
            blocked, is_main_admin, on_command, on_blocked
        )

        def on_pty_readable() -> None:
            try:
                data = os.read(master_fd, 65536)
            except OSError:
                data = b""
            output_queue.put_nowait(data)
            if not data:
                loop.remove_reader(master_fd)

        loop.add_reader(master_fd, on_pty_readable)

        async def audit_writer() -> None:
            while True:
                action, details, result = await audit_queue.get()
                details = dict(details, session_id=session_id)
                await _audit_async(actor_email, action, session_id,
                                   details, result=result)

        async def pty_to_ws() -> None:
            nonlocal last_activity, close_reason
            while True:
                data = await output_queue.get()
                if not data:
                    close_reason = "shell_exit"
                    tail = decoder.decode(b"", final=True)
                    if tail:
                        await websocket.send_json(
                            {"type": "output", "data": tail})
                    await websocket.send_json({
                        "type": "exit",
                        "code": process.poll(),
                    })
                    return
                last_activity = time.monotonic()
                interceptor.set_alt_screen(alt_tracker.feed(data))
                text = decoder.decode(data)
                if text:
                    await websocket.send_json(
                        {"type": "output", "data": text})

        async def ws_to_pty() -> None:
            nonlocal last_activity
            while True:
                raw = await websocket.receive_text()
                last_activity = time.monotonic()
                try:
                    message = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(message, dict):
                    continue
                msg_type = message.get("type")
                if msg_type == "input":
                    data = message.get("data")
                    if not isinstance(data, str) or not data:
                        continue
                    data = data[: terminal_service.MAX_INPUT_CHARS]
                    payload = interceptor.process(data)
                    if payload:
                        await run_in_threadpool(
                            _write_all, master_fd, payload)
                elif msg_type == "resize":
                    try:
                        cols = int(message.get("cols"))
                        rows = int(message.get("rows"))
                    except (TypeError, ValueError):
                        continue
                    try:
                        terminal_service.resize_pty(master_fd, cols, rows)
                    except OSError:
                        pass

        async def idle_watchdog() -> None:
            nonlocal close_reason
            idle_limit = terminal_service.IDLE_TIMEOUT_SECONDS
            interval = min(30.0, max(0.05, idle_limit / 2))
            while True:
                await asyncio.sleep(interval)
                if time.monotonic() - last_activity >= idle_limit:
                    close_reason = "idle_timeout"
                    return

        tasks = [
            asyncio.create_task(pty_to_ws()),
            asyncio.create_task(ws_to_pty()),
            asyncio.create_task(idle_watchdog()),
            asyncio.create_task(audit_writer()),
        ]
        try:
            # The session ends when the shell exits, the client
            # disconnects (receive raises), or the idle watchdog
            # fires. The audit writer never ends on its own.
            done, _pending = await asyncio.wait(
                tasks[:3], return_when=asyncio.FIRST_COMPLETED
            )
            for task in done:
                exc = task.exception()
                if exc is not None and not _is_disconnect(exc):
                    logger.warning(
                        "Terminal session %s ended with error: %r",
                        session_id, exc,
                    )
                    close_reason = "error"
        finally:
            for task in tasks:
                task.cancel()
            await _run_to_completion(
                asyncio.gather(*tasks, return_exceptions=True))
            try:
                loop.remove_reader(master_fd)
            except Exception:  # noqa: BLE001 - already removed
                pass
            # Flush queued command/blocked audit rows before the
            # close row, so the log order stays truthful.
            await _run_to_completion(_flush_audit_queue(
                audit_queue, actor_email, session_id))
        if close_reason == "idle_timeout":
            try:
                await websocket.send_json({
                    "type": "error",
                    "message": "Terminal closed due to inactivity",
                })
            except Exception:  # noqa: BLE001 - client already gone
                pass
        try:
            await websocket.close(code=1000)
        except Exception:  # noqa: BLE001 - client already gone
            pass
    finally:
        # Teardown must complete even when the client disconnect
        # cancels this handler mid-await: the PTY process group is
        # killed, the session slot freed and the close row written
        # no matter how the connection ended.
        await _run_to_completion(_teardown_session(
            process, master_fd, user_id, session_id,
            actor_email if session_opened else None,
            close_reason, started_at,
        ))


async def _run_to_completion(coro):
    """Await `coro` to completion even if the surrounding handler
    is cancelled (client disconnect during teardown). The
    cancellation is swallowed once the work is done: the handler
    is ending either way, and re-raising would only surface as a
    spurious server error for a normal disconnect."""
    task = asyncio.ensure_future(coro)
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            continue
    return task.result()


async def _flush_audit_queue(audit_queue, actor_email, session_id):
    while not audit_queue.empty():
        action, details, result = audit_queue.get_nowait()
        details = dict(details, session_id=session_id)
        await _audit_async(actor_email, action, session_id,
                           details, result=result)


async def _teardown_session(process, master_fd, user_id, session_id,
                            actor_email, close_reason, started_at):
    if process is not None and master_fd is not None:
        await run_in_threadpool(
            terminal_service.terminate_pty, process, master_fd)
    terminal_service.unregister_session(user_id, session_id)
    if actor_email is not None:
        await _audit_async(
            actor_email, "terminal.session.close", session_id,
            {
                "reason": close_reason,
                "duration_seconds": round(
                    time.monotonic() - started_at, 1),
            },
        )


async def _audit_async(actor_email, action, session_id, details=None,
                       result="success") -> None:
    await run_in_threadpool(
        _audit, actor_email, action, session_id, details, result)


def _ws_client_ip(websocket: WebSocket) -> str | None:
    return websocket.client.host if websocket.client else None


def _write_all(fd: int, payload: bytes) -> None:
    """Write every byte to the PTY (os.write may write partially)."""
    view = memoryview(payload)
    while view:
        try:
            written = os.write(fd, view)
        except OSError:
            return
        view = view[written:]


def _is_disconnect(exc: BaseException) -> bool:
    from starlette.websockets import WebSocketDisconnect

    if isinstance(exc, WebSocketDisconnect):
        return True
    # Sending on a socket the client already closed raises
    # RuntimeError("... close message has been sent ...").
    return isinstance(exc, RuntimeError) and "close" in str(exc)
