"""Web terminal service: gate tickets, session registry, the
blocked-command line parser/interceptor and PTY spawning.

The terminal is a root shell (``sudo -n /bin/bash -l`` over a PTY),
so every layer here is deliberately fail-closed:

- Opening a session needs the ``terminal:use`` permission AND a
  fresh gate confirmation (password or TOTP, per the
  ``terminal_gate_mode`` setting). The confirmation mints a
  single-use ticket (60 seconds, bound to the user); the WebSocket
  consumes the ticket — a JWT never travels in a URL.
- Commands typed by anyone except the main admin (``"*"``
  permission) are checked against the ``terminal_blocked_commands``
  list before Enter reaches the shell. A blocked command never
  executes; the terminal shows exactly BLOCKED_MESSAGE.
- Every session open/close, executed command and blocked attempt
  is audit-logged by the router (entity "terminal").

The blocklist is a guardrail, not a sandbox: a root shell can reach
the same effect through other programs (an editor, a scripting
language, a copied binary). It stops the named commands being run
directly — including via compound commands, sudo, full paths and
env assignments — and makes every attempt visible in the audit log.
"""
import json
import os
import re
import secrets
import shlex
import threading
import time

from sqlalchemy.orm import Session

from services.settings import get_setting_default

# Shown in the terminal when a blocked command is refused. Exact
# wording (user-confirmed) — do not change casually.
BLOCKED_MESSAGE = "Permission denied: you are not allowed to use this command."

TICKET_TTL_SECONDS = 60.0
IDLE_TIMEOUT_SECONDS = 30 * 60.0
MAX_SESSIONS_PER_USER = 3
# One client input message may carry at most this many characters
# (a large paste); anything beyond is dropped, never buffered.
MAX_INPUT_CHARS = 65536

DEFAULT_SPAWN_COMMAND = ["sudo", "-n", "/bin/bash", "-l"]


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

def gate_mode(db: Session) -> str:
    """The configured gate mode: "password" (default) or "totp".

    Anything unrecognized in the DB reads back as "password" — the
    gate never silently disappears.
    """
    value = get_setting_default(db, "terminal_gate_mode", "password")
    return "totp" if str(value).strip().lower() == "totp" else "password"


def blocked_commands(db: Session) -> set[str]:
    """The blocked command names, lowercased. A missing/corrupt
    setting means an empty list (the settings API validates on
    write; this is only a defensive read)."""
    raw = get_setting_default(db, "terminal_blocked_commands", "[]")
    try:
        parsed = json.loads(raw or "[]")
    except ValueError:
        return set()
    if not isinstance(parsed, list):
        return set()
    return {
        str(entry).strip().lower()
        for entry in parsed
        if isinstance(entry, str) and entry.strip()
    }


# ---------------------------------------------------------------------------
# Single-use tickets (in-memory; one backend process serves the panel)
# ---------------------------------------------------------------------------

_tickets: dict[str, tuple[int, float]] = {}
_tickets_lock = threading.Lock()


def issue_ticket(user_id: int, ttl: float = TICKET_TTL_SECONDS) -> str:
    """Mint a single-use ticket bound to `user_id`, valid `ttl`
    seconds. Expired tickets are purged on every issue so the store
    cannot grow without bound."""
    now = time.monotonic()
    token = secrets.token_urlsafe(32)
    with _tickets_lock:
        expired = [t for t, (_uid, exp) in _tickets.items() if exp <= now]
        for t in expired:
            del _tickets[t]
        _tickets[token] = (user_id, now + ttl)
    return token


def consume_ticket(token: str | None) -> int | None:
    """Consume a ticket: returns the bound user id, or None when the
    ticket is missing, unknown or expired. A ticket is removed on
    first presentation either way (single-use)."""
    if not token:
        return None
    with _tickets_lock:
        entry = _tickets.pop(token, None)
    if entry is None:
        return None
    user_id, expires_at = entry
    if expires_at <= time.monotonic():
        return None
    return user_id


def reset_tickets() -> None:
    """Clear the ticket store (tests)."""
    with _tickets_lock:
        _tickets.clear()


# ---------------------------------------------------------------------------
# Concurrent-session registry
# ---------------------------------------------------------------------------

_sessions: dict[int, set[str]] = {}
_sessions_lock = threading.Lock()


def register_session(user_id: int, session_id: str) -> bool:
    """Claim a session slot for the user. False when the user is
    already at MAX_SESSIONS_PER_USER."""
    with _sessions_lock:
        active = _sessions.setdefault(user_id, set())
        if len(active) >= MAX_SESSIONS_PER_USER:
            return False
        active.add(session_id)
        return True


def unregister_session(user_id: int, session_id: str) -> None:
    with _sessions_lock:
        active = _sessions.get(user_id)
        if active is not None:
            active.discard(session_id)
            if not active:
                del _sessions[user_id]


def active_session_count(user_id: int) -> int:
    with _sessions_lock:
        return len(_sessions.get(user_id, ()))


def reset_sessions() -> None:
    """Clear the session registry (tests)."""
    with _sessions_lock:
        _sessions.clear()


# ---------------------------------------------------------------------------
# Blocked-command parsing
# ---------------------------------------------------------------------------

_ENV_ASSIGNMENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
# Wrapper commands whose real command follows them: "sudo rm x",
# "env FOO=1 rm x", "command rm x" must all resolve to "rm".
_WRAPPERS = {"sudo", "env", "command", "builtin", "exec", "nohup"}
# Wrapper flags that consume the following token as their value
# (sudo -u root rm ...). "--user=root" style needs no handling.
_WRAPPER_VALUE_FLAGS = {"-u", "-g", "-h", "-p", "-C", "-T", "-t", "-D"}


def _split_segments(line: str) -> list[str]:
    """Split a command line into compound segments on ; & | and
    newlines, respecting single/double quotes and backslash
    escapes. Command substitution ($(...) and `...`) starts a new
    segment so the substituted command is checked too."""
    segments: list[str] = []
    current: list[str] = []
    quote: str | None = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote == "'":
            current.append(ch)
            if ch == "'":
                quote = None
            i += 1
            continue
        if quote == '"':
            current.append(ch)
            if ch == "\\" and i + 1 < len(line):
                current.append(line[i + 1])
                i += 2
                continue
            if ch == '"':
                quote = None
            i += 1
            continue
        if ch in ("'", '"'):
            quote = ch
            current.append(ch)
            i += 1
            continue
        if ch == "\\" and i + 1 < len(line):
            current.append(ch)
            current.append(line[i + 1])
            i += 2
            continue
        if ch == "$" and i + 1 < len(line) and line[i + 1] == "(":
            segments.append("".join(current))
            current = []
            i += 2
            continue
        if ch == "`":
            segments.append("".join(current))
            current = []
            i += 1
            continue
        if ch in ";&|\n":
            segments.append("".join(current))
            current = []
            # && and || are one separator, not two.
            if ch in "&|" and i + 1 < len(line) and line[i + 1] == ch:
                i += 1
            i += 1
            continue
        current.append(ch)
        i += 1
    segments.append("".join(current))
    return segments


def _segment_command(segment: str) -> str | None:
    """The command name a segment would run: first token after
    leading env assignments and wrappers, basename, lowercased.
    None for an empty/comment-only segment."""
    text = segment.strip()
    # Subshell / grouping parentheses: "(rm x)" runs rm.
    while text.startswith("("):
        text = text[1:].lstrip()
    if not text or text.startswith("#"):
        return None
    try:
        tokens = shlex.split(text, posix=True)
    except ValueError:
        # Unbalanced quote etc.: fall back to a plain split so the
        # first token is still checked.
        tokens = text.split()
    index = 0
    while index < len(tokens):
        token = tokens[index].strip("()")
        if not token:
            index += 1
            continue
        if _ENV_ASSIGNMENT_RE.match(token):
            index += 1
            continue
        name = token.rsplit("/", 1)[-1].lower()
        if name in _WRAPPERS:
            index += 1
            # Skip the wrapper's own flags (and flag values), then
            # keep resolving: env assignments after `env`/`sudo`
            # are handled by the loop.
            while index < len(tokens) and tokens[index].startswith("-") \
                    and tokens[index] != "-":
                flag = tokens[index]
                index += 1
                if flag in _WRAPPER_VALUE_FLAGS and index < len(tokens):
                    index += 1
            continue
        return name or None
    return None


def line_commands(line: str) -> list[str]:
    """Every command name a line would run, in order."""
    names = []
    for segment in _split_segments(line):
        name = _segment_command(segment)
        if name:
            names.append(name)
    return names


def find_blocked_command(line: str, blocked: set[str]) -> str | None:
    """The first blocked command name in the line, or None."""
    if not blocked:
        return None
    for name in line_commands(line):
        if name in blocked:
            return name
    return None


# ---------------------------------------------------------------------------
# Input interception
# ---------------------------------------------------------------------------

# Alternate-screen enter/leave (vim, less, htop, ...). While the
# alternate screen is active, input is forwarded raw: keystrokes
# belong to the full-screen program, not to a shell command line.
_ALT_SCREEN_RE = re.compile(rb"\x1b\[\?(?:1049|1047|47)([hl])")


class AltScreenTracker:
    """Tracks alternate-screen mode from the PTY output stream.
    A short tail is kept so a sequence split across chunks is
    still recognized; re-applying a matched h/l is idempotent."""

    def __init__(self) -> None:
        self.active = False
        self._tail = b""

    def feed(self, data: bytes) -> bool:
        """Feed one output chunk; returns the (new) active state."""
        combined = self._tail + data
        for match in _ALT_SCREEN_RE.finditer(combined):
            self.active = match.group(1) == b"h"
        self._tail = combined[-16:]
        return self.active


class InputInterceptor:
    """Char-by-char filter between the client and the PTY.

    Everything is forwarded immediately EXCEPT Enter: the current
    line is tracked (printable chars, backspace, Ctrl-C/Ctrl-U/
    Ctrl-W) and, on Enter, checked against the blocklist first.

    - Allowed (or main admin, or empty blocklist): Enter is
      forwarded and `on_command(line)` fires for audit logging
      (empty lines are not reported).
    - Blocked: Enter is NOT forwarded. Ctrl-C cancels the typed
      line in the shell, then an internal echo prints
      BLOCKED_MESSAGE. The echo is generated here, never fed back
      through the interceptor, so it is not itself checked or
      logged as a user command. `on_blocked(line, name)` fires.
    - Unverifiable line: history recall (arrow up/down), tab
      completion and mid-line editing keys (Ctrl-A/E/B/F/K/Y,
      Ctrl-R) make the shell's real line diverge from the tracked
      one. For a non-main-admin with a non-empty blocklist such a
      line is refused the same way (fail-closed) rather than
      executed unchecked.
    - Alternate-screen mode: everything raw, no tracking/logging.
    """

    def __init__(self, blocked: set[str], is_main_admin: bool,
                 on_command, on_blocked) -> None:
        self._blocked = blocked
        self._is_main_admin = is_main_admin
        self._on_command = on_command
        self._on_blocked = on_blocked
        self._line: list[str] = []
        self._unverifiable = False
        self._swallow_lf = False
        self.alt_screen = False

    def set_alt_screen(self, active: bool) -> None:
        if active != self.alt_screen:
            self.alt_screen = active
            self._reset_line()

    def _reset_line(self) -> None:
        self._line = []
        self._unverifiable = False

    def _enter(self, out: bytearray) -> None:
        line = "".join(self._line)
        unverifiable = self._unverifiable
        self._reset_line()
        if self._is_main_admin or not self._blocked:
            out += b"\r"
            if line.strip():
                self._on_command(line)
            return
        blocked_name = find_blocked_command(line, self._blocked)
        if blocked_name is None and not unverifiable:
            out += b"\r"
            if line.strip():
                self._on_command(line)
            return
        # Refuse: cancel the typed line, print the exact message.
        # The message contains no single quote, so the echo is safe.
        out += b"\x03"
        out += f"echo '{BLOCKED_MESSAGE}'\r".encode()
        self._on_blocked(line, blocked_name)

    def process(self, data: str) -> bytes:
        """Filter one client input message; returns the bytes to
        write to the PTY (possibly empty). Paste is handled by
        processing char by char, so an embedded Enter is checked
        exactly like a typed one."""
        if self.alt_screen:
            return data.encode("utf-8", errors="replace")
        out = bytearray()
        i = 0
        while i < len(data):
            ch = data[i]
            if self._swallow_lf:
                self._swallow_lf = False
                if ch == "\n":
                    i += 1
                    continue
            if ch in ("\r", "\n"):
                if ch == "\r":
                    self._swallow_lf = True
                self._enter(out)
                i += 1
                continue
            if ch == "\x1b":
                consumed, is_history = self._escape_sequence(data, i)
                out += data[i:i + consumed].encode("utf-8", errors="replace")
                if is_history:
                    self._unverifiable = True
                i += consumed
                continue
            if ch in ("\x7f", "\x08"):  # backspace
                if self._line:
                    self._line.pop()
                out += ch.encode()
            elif ch in ("\x03", "\x15"):  # Ctrl-C / Ctrl-U: line gone
                self._reset_line()
                out += ch.encode()
            elif ch == "\x17":  # Ctrl-W: delete word backwards
                while self._line and self._line[-1] == " ":
                    self._line.pop()
                while self._line and self._line[-1] != " ":
                    self._line.pop()
                out += ch.encode()
            elif ch == "\t":  # tab completion rewrites the line
                self._unverifiable = True
                out += ch.encode()
            elif ch in ("\x01", "\x05", "\x02", "\x06", "\x0b", "\x19",
                        "\x12"):  # Ctrl-A/E/B/F/K/Y/R: mid-line editing
                self._unverifiable = True
                out += ch.encode()
            elif ch < " " or ch == "\x7f":
                # Other control chars (Ctrl-L, Ctrl-D, ...): forward,
                # tracked line unchanged.
                out += ch.encode("utf-8", errors="replace")
            else:
                self._line.append(ch)
                out += ch.encode("utf-8", errors="replace")
            i += 1
        return bytes(out)

    @staticmethod
    def _escape_sequence(data: str, start: int) -> tuple[int, bool]:
        """Length of the escape sequence at `start`, and whether it
        is a history-recall key (arrow up/down) that replaces the
        shell's line with one we cannot see."""
        if start + 1 >= len(data):
            return 1, False
        nxt = data[start + 1]
        if nxt == "[":  # CSI: ESC [ params final(@-~)
            j = start + 2
            while j < len(data) and not ("@" <= data[j] <= "~"):
                j += 1
            if j >= len(data):
                return len(data) - start, False
            final = data[j]
            return j - start + 1, final in ("A", "B")
        if nxt == "O":  # SS3: ESC O final
            if start + 2 < len(data):
                return 3, data[start + 2] in ("A", "B")
            return len(data) - start, False
        # Alt+key and friends: two bytes.
        return 2, False


# ---------------------------------------------------------------------------
# PTY spawning
# ---------------------------------------------------------------------------

def spawn_pty(argv: list[str], cols: int = 80, rows: int = 24):
    """Spawn `argv` attached to a new PTY.

    Returns (process, master_fd). The child is a session leader
    (setsid) so teardown can kill the whole process group. cwd is
    /root when the panel user can enter it, else / (the sudo'd
    shell still runs as root either way). Raises OSError when the
    spawn itself fails.
    """
    import fcntl
    import pty
    import struct
    import subprocess
    import termios

    master_fd, slave_fd = pty.openpty()
    try:
        winsize = struct.pack("HHHH", max(1, rows), max(1, cols), 0, 0)
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, winsize)
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        cwd = "/root" if os.access("/root", os.X_OK) else "/"

        def _become_session_leader_with_ctty() -> None:
            # New session + the PTY slave as controlling terminal.
            # Without TIOCSCTTY the shell has no job control and,
            # critically, the line discipline has no foreground
            # process group to deliver SIGINT to — Ctrl-C (which
            # cancels a blocked command line, and interrupts running
            # commands) would silently do nothing.
            os.setsid()
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)

        process = subprocess.Popen(
            argv,
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            cwd=cwd,
            env=env,
            preexec_fn=_become_session_leader_with_ctty,
            close_fds=True,
        )
    except BaseException:
        os.close(master_fd)
        raise
    finally:
        os.close(slave_fd)
    return process, master_fd


def resize_pty(master_fd: int, cols: int, rows: int) -> None:
    """Apply a client resize to the PTY (clamped to sane bounds)."""
    import fcntl
    import struct
    import termios

    cols = min(500, max(1, int(cols)))
    rows = min(500, max(1, int(rows)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(master_fd, termios.TIOCSWINSZ, winsize)


def terminate_pty(process, master_fd: int) -> None:
    """Kill the child's whole process group and close the master.
    Safe to call more than once / after natural exit."""
    import signal

    try:
        # SIGHUP first (a terminal hangup — login shells exit on
        # it; interactive shells ignore SIGTERM), then SIGTERM,
        # then SIGKILL for anything still holding on.
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGKILL):
            if process.poll() is not None:
                break
            try:
                os.killpg(process.pid, sig)
            except (ProcessLookupError, PermissionError):
                break
            try:
                process.wait(timeout=1)
            except Exception:  # noqa: BLE001 - escalate
                continue
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass
