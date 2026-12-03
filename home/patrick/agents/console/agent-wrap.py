#!/usr/bin/env python3
"""agents wrap: transparent PTY wrapper around `agy`, `claude`, `codex` (or any CLI)
exposing a local Unix socket so `agents send` and `agents console` (TUI & Web) can
push commands or prompts directly into a running session.

Usage:
  agents wrap [--name <label>] [--web|--no-web] <tool> [args...]

Socket files live in ~/.local/state/agents/console-pty/ (mode 0700, sockets 0600).
No macOS Accessibility permissions or window focus stealing required.
"""
from __future__ import annotations

import errno
import fcntl
import json
import os
import pty
import select
import shutil
import signal
import socket
import subprocess
import sys
import termios
import time
import tty
from pathlib import Path


def state_dir() -> Path:
    base = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    path = Path(base) / "agents" / "console-pty"
    path.mkdir(parents=True, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def resolve_binary(tool: str) -> str:
    if os.path.sep in tool:
        if os.path.isfile(tool) and os.access(tool, os.X_OK):
            return os.path.abspath(tool)
        raise FileNotFoundError(f"executable not found: {tool}")

    env_override = {
        "agy": os.environ.get("AGY_BIN"),
        "claude": os.environ.get("CLAUDE_BIN"),
        "codex": os.environ.get("CODEX_BIN"),
    }.get(tool)
    if env_override and os.access(env_override, os.X_OK):
        return env_override

    local = Path.home() / ".local" / "bin" / tool
    if local.is_file() and os.access(local, os.X_OK):
        # Avoid recursing onto ourselves if someone names a symlink identically.
        if local.resolve() != Path(__file__).resolve():
            return str(local)

    found = shutil.which(tool)
    if found and Path(found).resolve() != Path(__file__).resolve():
        return found
    raise FileNotFoundError(f"'{tool}' binary not found in ~/.local/bin or PATH")


def get_winsize(fd: int) -> bytes | None:
    try:
        return fcntl.ioctl(fd, termios.TIOCGWINSZ, b"\x00" * 8)
    except OSError:
        return None


def set_winsize(fd: int, size: bytes | None) -> None:
    if size is None:
        return
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, size)
    except OSError:
        pass


def write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    written = 0
    while written < len(data):
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                break
            written += n
        except InterruptedError:
            continue


def print_help(prog: str) -> None:
    print(
        f"""agents wrap — Transparent PTY wrapper exposing a local push socket

Usage:
  agents wrap [--name <label>] [--web|--no-web] <tool> [args...]

Examples:
  agents wrap --web agy
  agents wrap --web --name lead-claude claude
  agents wrap --name impl-claude claude
  agents wrap --name review-codex codex

Options:
  --name <label>    Optional friendly target label for agents send / web console
  --web             Auto-start & open the local Web Dashboard
  --no-web          Skip auto-starting the Web Dashboard (or set AGENTS_CONSOLE_AUTOSTART=0)
  -h, --help        Show this help (before <tool>)

Sockets are created in ~/.local/state/agents/console-pty/ (0700/0600) and
cleaned up automatically on exit.""",
        file=sys.stderr,
    )


def parse_args(argv: list[str]) -> tuple[str, list[str], str | None, bool]:
    prog = "agents wrap"
    args = list(argv[1:])

    name: str | None = None
    auto_web = False
    while args:
        head = args[0]
        if head in ("-h", "--help"):
            print_help(prog)
            raise SystemExit(0)
        if head == "--web":
            auto_web = True
            args = args[1:]
            continue
        if head == "--no-web":
            auto_web = False
            args = args[1:]
            continue
        if head == "--name":
            if len(args) < 2:
                print(f"{prog}: --name requires a value", file=sys.stderr)
                raise SystemExit(2)
            name = args[1].strip() or None
            args = args[2:]
            continue
        if head.startswith("--name="):
            name = head.split("=", 1)[1].strip() or None
            args = args[1:]
            continue
        if head == "--":
            args = args[1:]
            break
        break

    if not args:
        print_help(prog)
        raise SystemExit(2)

    return args[0], args[1:], name, auto_web


def trigger_ensure_web() -> None:
    if os.environ.get("AGENTS_CONSOLE_AUTOSTART") == "0":
        return
    sibling = Path(__file__).resolve().with_name("console")
    cmd: list[str] | None = None
    if sibling.is_file() and os.access(sibling, os.X_OK):
        cmd = [str(sibling), "--ensure-web", "--if-autostart"]
    else:
        agents_bin = shutil.which("agents")
        if agents_bin:
            cmd = [agents_bin, "console", "--ensure-web", "--if-autostart"]
    if not cmd:
        return
    try:
        subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        pass


def handle_client(conn: socket.socket, master_fd: int, meta: dict) -> None:
    conn.settimeout(1.5)
    try:
        chunks: list[bytes] = []
        while True:
            chunk = conn.recv(4096)
            if not chunk:
                break
            chunks.append(chunk)
            if b"\n" in chunk or sum(len(c) for c in chunks) > 262144:
                break
        raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
        if not raw:
            reply = {"ok": False, "error": "empty request"}
        else:
            req = json.loads(raw)
            action = req.get("action")
            if action == "ping":
                reply = {"ok": True, **meta}
            elif action == "send":
                text = req.get("text")
                submit = bool(req.get("submit", True))
                paste = bool(req.get("paste", False))
                if not isinstance(text, str) or not text:
                    reply = {"ok": False, "error": "text must be a non-empty string"}
                else:
                    if paste:
                        payload = b"\x1b[200~" + text.encode("utf-8") + b"\x1b[201~"
                    else:
                        # Collapse newlines so TUIs never submit mid-prompt.
                        clean = " ".join(line.strip() for line in text.splitlines() if line.strip())
                        payload = clean.encode("utf-8")
                    write_all(master_fd, payload)
                    if submit:
                        # Give TUI input readers time to absorb longer prompts before Enter.
                        delay = 0.12 if len(payload) > 200 else 0.06
                        time.sleep(delay)
                        write_all(master_fd, b"\r")
                    reply = {
                        "ok": True,
                        "sent": text,
                        "submitted": submit,
                        "pid": meta["pid"],
                        "tool": meta["tool"],
                        "name": meta["name"],
                    }
            else:
                reply = {"ok": False, "error": f"unknown action: {action!r}"}
    except Exception as exc:
        reply = {"ok": False, "error": str(exc)}

    try:
        conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))
    except OSError:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


def main() -> int:
    tool_arg, tool_argv, label, auto_web = parse_args(sys.argv)
    try:
        target_bin = resolve_binary(tool_arg)
    except FileNotFoundError as exc:
        print(f"agents wrap: {exc}", file=sys.stderr)
        return 127

    if auto_web:
        trigger_ensure_web()

    tool_name = os.path.basename(tool_arg)
    pty_dir = state_dir()
    pid = os.getpid()
    sock_path = pty_dir / f"pty-{pid}.sock"
    meta_path = pty_dir / f"pty-{pid}.json"

    for old in (sock_path, meta_path):
        try:
            old.unlink()
        except FileNotFoundError:
            pass

    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(sock_path))
    os.chmod(sock_path, 0o600)
    server.listen(8)
    server.setblocking(False)

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    is_tty = os.isatty(stdin_fd)
    old_termios = termios.tcgetattr(stdin_fd) if is_tty else None
    initial_size = get_winsize(stdin_fd) if is_tty else None

    child_pid, master_fd = pty.fork()
    if child_pid == 0:
        try:
            server.close()
        except OSError:
            pass
        os.environ["AGENTS_CONSOLE_PTY_SOCKET"] = str(sock_path)
        os.environ["AGENTS_CONSOLE_PTY_PID"] = str(pid)
        if label:
            os.environ["AGENTS_CONSOLE_PTY_NAME"] = label
        os.execv(target_bin, [target_bin, *tool_argv])
        os._exit(127)

    set_winsize(master_fd, initial_size)

    meta = {
        "pid": pid,
        "childPid": child_pid,
        "tool": tool_name,
        "command": target_bin,
        "name": label,
        "cwd": os.getcwd(),
        "socket": str(sock_path),
        "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "argv": tool_argv,
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    os.chmod(meta_path, 0o600)

    def on_winch(_signum: int, _frame: object) -> None:
        if is_tty:
            set_winsize(master_fd, get_winsize(stdin_fd))
            try:
                os.kill(child_pid, signal.SIGWINCH)
            except OSError:
                pass

    signal.signal(signal.SIGWINCH, on_winch)

    def on_term(_signum: int, _frame: object) -> None:
        try:
            os.kill(child_pid, signal.SIGTERM)
        except OSError:
            pass
        raise SystemExit(143)

    signal.signal(signal.SIGTERM, on_term)

    exit_code = 0
    try:
        if is_tty:
            tty.setraw(stdin_fd)

        while True:
            read_fds = [master_fd, server.fileno()]
            if is_tty:
                read_fds.append(stdin_fd)
            try:
                ready, _, _ = select.select(read_fds, [], [], 0.25)
            except InterruptedError:
                continue

            if server.fileno() in ready:
                try:
                    conn, _ = server.accept()
                    handle_client(conn, master_fd, meta)
                except OSError:
                    pass

            if is_tty and stdin_fd in ready:
                try:
                    data = os.read(stdin_fd, 4096)
                except OSError:
                    data = b""
                if data:
                    write_all(master_fd, data)

            if master_fd in ready:
                try:
                    out = os.read(master_fd, 16384)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        out = b""
                    else:
                        raise
                if not out:
                    break
                write_all(stdout_fd, out)

            wpid, status = os.waitpid(child_pid, os.WNOHANG)
            if wpid == child_pid:
                exit_code = os.waitstatus_to_exitcode(status)
                while True:
                    try:
                        r, _, _ = select.select([master_fd], [], [], 0.02)
                        if not r:
                            break
                        tail = os.read(master_fd, 16384)
                        if not tail:
                            break
                        write_all(stdout_fd, tail)
                    except OSError:
                        break
                break
        else:
            wpid, status = os.waitpid(child_pid, 0)
            if wpid == child_pid:
                exit_code = os.waitstatus_to_exitcode(status)
    finally:
        if old_termios is not None:
            try:
                termios.tcsetattr(stdin_fd, termios.TCSAFLUSH, old_termios)
            except OSError:
                pass
        try:
            os.close(master_fd)
        except OSError:
            pass
        try:
            server.close()
        except OSError:
            pass
        for path in (sock_path, meta_path):
            try:
                path.unlink()
            except FileNotFoundError:
                pass

    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
