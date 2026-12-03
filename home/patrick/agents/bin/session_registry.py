"""Session role registry shared by Codex, Claude Code and agy: the one owner of its format, lock and prune. One JSON file per
session id under a persistent state dir, so a resumed session keeps its role. bin/session is its command line; the protocol
engine and bin/board import the read functions (state_dir, actor, show, entries, ended). Functions take the environment as an
argument: the engine runs calls with different environments in one process.

activate and actor take the session from the environment; Codex's variables win, then Claude Code's, then agy's, so a Codex
session started from Claude is itself (a Claude session started from Codex is not: it inherits CODEX_SESSION_ID; likewise an
session started from either). The session-register hook keeps workers from registering. activate and alive record the
Claude Code or agy process (pid, pid_started) so board position can tell a gone session, and the project (the resolved folder of the
board: `board bd where`) so it lists only the sessions of its own. Codex records no process: the nearest `codex` ancestor can be
an app-server daemon shared by many sessions or a per-command `codex sandbox` helper, so Codex holds keep the idle hint.

The session-activity hook records activity as file mtimes: session-active touches <session>.active for the session's own tool
calls; worker-started and worker-active create or touch one marker file per running worker in <session>.workers/ and
worker-ended deletes it, so a stopped worker has none (one file per worker: workers stopping together would overwrite each
other's marks in one shared file). Reads take no lock and write nothing; the activity times (`times=True`) cost a stat per marker
and are computed only for callers that ask: the command line, board's liveness.

After its write, activate prunes registrations idle PRUNE_DAYS (last activity, else registration) whose process ended or that
record none (Codex), skipping when the lock is busy; their actors go to `ended`, which board reads so their holds still show gone.
Registration writes and the prune hold one flock(2) lock on <state>/.lock (the lock lockf(1) takes; freed when its holder dies).

The hooks run this on every tool call: the top level imports only os and sys, the rest where a command needs it.
"""
from __future__ import annotations

import os
import sys

PULL_ORDER = ('plan', 'implement', 'review')
PRESET_PULLS = {'lead': ('plan',), 'solo': PULL_ORDER, 'autopilot': PULL_ORDER}  # agent picks its own
ROLES = ('lead', 'agent', 'solo', 'autopilot')
PRUNE_DAYS = 7
LOCK_WAIT = 10  # seconds a registration write waits for the lock
ID_CHARACTERS = frozenset('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-')
FIND_CHARACTERS = ID_CHARACTERS - {'.', '_'}
TIME_FORMAT = '%Y-%m-%dT%H:%M:%SZ'
FIELDS = ('role', 'pulls', 'actor', 'tool', 'session', 'registered_at', 'pid', 'pid_started', 'project', 'worker_cap', 'pty_socket')

HELP = """usage: agents session <verb> [args]
  agents session activate solo --without review --workers 3  register this session's role (lead|agent|solo|autopilot)
  agents session set-workers <id> --workers 2                change a session's worker target
  agents session actor                                       this session's actor name
  agents session get <id>                                    a session's role
  agents session show <id>                                   a session's registration as JSON
  agents session list                                        every registration, one JSON line each
  agents session ended                                       actors of pruned registrations
  agents session find <id>                                   transcripts and scratch folders of a session id (6+ characters)
  agents session state-dir                                   the registry folder
  agents session alive                                       record this session's process (hook)
  agents session session-active                              touch the session's activity mark (hook)
  agents session worker-started <agent-id>                   mark a worker running (hook)
  agents session worker-active <agent-id>                    touch a worker's mark (hook)
  agents session worker-ended <agent-id>                     remove a worker's mark (hook)
  agents session help                                        this list; a call with no arguments prints it too
`--pulls` sets the session's pulls; `--without` takes pulls out of the role's preset (lead: plan; solo, autopilot: all; agent:
none, so it needs `--pulls`). Without either, activate keeps the pulls set before, and a first registration takes the preset.
`--workers` sets the session's worker target; without it, activate keeps the one set.
"""


class RegistryError(Exception):
    """A refusal the command line prints as `session: <message>`."""


class UsageError(Exception):
    """A call the command line prints the usage for."""


def valid_id(value: str) -> bool:
    return len(value) >= 8 and ID_CHARACTERS.issuperset(value)


def whole_number(text: str) -> bool:
    return text.isascii() and text.isdigit() and (text == '0' or text[0] != '0')


def state_dir(env) -> str:
    """The registry's folder: the one owner of the location (the protocol engine and the console ask here)."""
    explicit = env.get('AGENT_SESSION_STATE_DIR')
    if explicit:
        return explicit
    base = env.get('XDG_STATE_HOME')
    if not base:
        home = env.get('HOME')
        if not home:
            raise RegistryError('HOME is unset: the registry folder cannot be found')
        base = f'{home}/.local/state'
    return f'{base}/agents/sessions'


def environment_session(env) -> tuple[str, str, str] | None:
    """(session id, tool, worker id) of the agent session running this command (board-core.md#actors-and-holds), or None. Codex's
    variables win over Claude Code's, and those over agy's (ANTIGRAVITY_CONVERSATION_ID, with ANTIGRAVITY_SOURCE_METADATA's
    rootConversationId when a subagent runs a command)."""
    if env.get('CODEX_SESSION_ID'):
        return env['CODEX_SESSION_ID'], 'codex', env.get('CODEX_THREAD_ID', '')
    if env.get('CLAUDE_CODE_SESSION_ID'):
        return env['CLAUDE_CODE_SESSION_ID'], 'claude', ''
    if env.get('ANTIGRAVITY_CONVERSATION_ID'):
        conv_id = env['ANTIGRAVITY_CONVERSATION_ID']
        meta_raw = env.get('ANTIGRAVITY_SOURCE_METADATA', '')
        if meta_raw:
            import json
            try:
                meta = json.loads(meta_raw)
            except ValueError:
                meta = None
            meta_conv = meta.get('conversationId') if isinstance(meta, dict) else None
            root_id = meta.get('rootConversationId') if isinstance(meta, dict) else None
            if (meta_conv in (None, conv_id) and isinstance(root_id, str)
                    and valid_id(root_id) and root_id != conv_id):
                return root_id, 'agy', conv_id
        return conv_id, 'agy', ''
    return None


def from_environment(env) -> tuple[str, str, str]:
    found = environment_session(env)
    if found is None:
        raise RegistryError('no agent session: run inside Claude Code, Codex or agy')
    if not valid_id(found[0]):
        raise RegistryError(f"invalid session id '{found[0]}'")
    return found


def actor(env) -> str:
    """This session's actor: its id's last 8 characters, plus a worker's own id when distinct."""
    session, _, worker_id = from_environment(env)
    name = session[-8:]
    if worker_id and worker_id != session:
        name += f'/{worker_id[-8:]}'
    return name


def _stamp(seconds: float) -> str:
    import time
    return time.strftime(TIME_FORMAT, time.gmtime(int(seconds)))


def _mtime(path: str) -> str | None:
    try:
        return _stamp(os.stat(path).st_mtime)
    except OSError:
        return None


def _activity(stem: str) -> tuple[str | None, dict[str, str]]:
    """(the session's last own tool call, running workers' markers and their last tool call), from file mtimes."""
    workers = {}
    try:
        names = sorted(os.listdir(f'{stem}.workers'))
    except OSError:
        names = []
    for name in names:
        stamp = None if name.startswith('.') else _mtime(f'{stem}.workers/{name}')
        if stamp is not None:  # not a hidden file, and not removed meanwhile
            workers[name] = stamp
    return _mtime(f'{stem}.active'), workers


def _entry(data: dict, stem: str, times: bool) -> dict:
    entry = {key: data.get(key) for key in FIELDS}
    if times:
        entry['active_at'], entry['workers'] = _activity(stem)
    return entry


def _read(path: str):
    import json
    with open(path, encoding='utf-8') as handle:
        return json.load(handle)


def _load(path: str) -> dict:
    """A registration that must be readable: a refusal, not a traceback, when it is not."""
    try:
        data = _read(path)
    except (OSError, ValueError) as error:
        raise RegistryError(f'unreadable registration {path}: {error}') from None
    if not isinstance(data, dict):
        raise RegistryError(f'unreadable registration {path}')
    return data


def show(env, session: str, times: bool = False) -> dict:
    """A session's registration; an unregistered one answers a null role. `times` adds active_at and workers (what the
    command line prints); the engine's reads leave them out."""
    if not valid_id(session):
        raise RegistryError(f"invalid session id '{session}'")
    path = f'{state_dir(env)}/{session}.json'
    if os.path.isfile(path):
        return _entry(_load(path), path[:-5], times)
    entry = {'role': None, 'pulls': [], 'actor': session[-8:], 'tool': None, 'session': session, 'registered_at': None,
             'pid': None, 'pid_started': None, 'project': None, 'pty_socket': None}
    if times:
        entry.update(active_at=None, workers={})
    return entry


def entries(env, times: bool = False):
    """Every readable registration as `show` prints it, and {"unreadable": <file>} for one that cannot be read or parsed (an
    empty file lists nothing), in file-name order. Reads only."""
    directory = state_dir(env)
    try:
        names = sorted(name for name in os.listdir(directory) if name.endswith('.json') and not name.startswith('.'))
    except OSError:
        return
    for name in names:
        path = f'{directory}/{name}'
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding='utf-8') as handle:
                text = handle.read()
        except (OSError, ValueError):
            yield {'unreadable': path}
            continue
        if not text.strip():
            continue
        import json
        try:
            data = json.loads(text)
        except ValueError:
            data = None
        yield _entry(data, path[:-5], times) if isinstance(data, dict) else {'unreadable': path}


def ended(env) -> list[str]:
    """Actors of pruned registrations."""
    try:
        with open(f'{state_dir(env)}/ended', encoding='utf-8') as handle:
            return handle.read().split()
    except OSError:
        return []


# Writes

def _registered(env) -> tuple[str, str, str] | None:
    """(session, registration path, tool) of this session when it is registered; hook-run commands end silently otherwise: a
    failing SubagentStop hook would keep the worker running."""
    found = environment_session(env)
    if found is None or not valid_id(found[0]):
        return None
    path = f'{state_dir(env)}/{found[0]}.json'
    return (found[0], path, found[1]) if os.path.isfile(path) else None


def _touch(path: str) -> None:
    try:
        os.utime(path)
    except FileNotFoundError:
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600))


def _write(path: str, data: dict) -> None:
    """Atomically: a reader sees the old or the new file, never half of one."""
    import json
    import tempfile
    directory, name = os.path.split(path)
    handle, pending = tempfile.mkstemp(dir=directory, prefix=f'.{name[:-5]}.')
    try:
        with os.fdopen(handle, 'w', encoding='utf-8') as out:
            json.dump(data, out, indent=2, ensure_ascii=False)
            out.write('\n')
        os.replace(pending, path)
    except BaseException:
        if os.path.exists(pending):
            os.unlink(pending)
        raise


class _Lock:
    """The registry lock: flock(2) on <state>/.lock, waiting up to `wait` seconds (0: one try). Held means acquired."""

    def __init__(self, env, wait: float):
        self.path, self.wait, self.fd, self.held = f'{state_dir(env)}/.lock', wait, None, False

    def __enter__(self):
        import fcntl
        import time
        try:
            os.makedirs(os.path.dirname(self.path), mode=0o700, exist_ok=True)
            self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        except OSError:
            return self
        deadline = time.monotonic() + self.wait
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.held = True
                return self
            except OSError:
                if time.monotonic() >= deadline:
                    return self
                time.sleep(0.02)

    def __exit__(self, *_):
        if self.fd is not None:
            os.close(self.fd)  # releases the lock

    def require(self) -> None:
        if self.fd is None:  # the lock file could not be opened: no wait was spent
            raise RegistryError(f'the registry is not writable ({self.path})')
        if not self.held:
            raise RegistryError(f'the registry is locked by another writer ({self.path})')


def _ps(env, *arguments: str) -> tuple[int, str]:
    import shutil
    import subprocess
    try:
        done = subprocess.run([shutil.which('ps') or '/bin/ps', *arguments], capture_output=True, text=True,
                              env={**env, 'LC_ALL': 'C', 'TZ': 'UTC0'})
    except OSError:
        return 127, ''
    return done.returncode, done.stdout.strip()


PROCESS_NAMES = {'claude': ('claude',), 'agy': ('agy', 'antigravity')}


def _process_identity(env, tool: str) -> tuple[int, str] | None:
    """(pid, UTC start time) of the session's CLI process running this command, or None (Codex, no matching ancestor, ps
    unavailable). UTC, as board compares it: a time-zone change must not read as a new process."""
    wanted = PROCESS_NAMES.get(tool)
    if not wanted:
        return None
    pid = os.getpid()
    while pid > 1:
        status, name = _ps(env, '-o', 'comm=', '-p', str(pid))
        if status:
            return None
        base = name.rsplit('/', 1)[-1]
        if base in wanted:
            status, started = _ps(env, '-o', 'lstart=', '-p', str(pid))
            return (pid, ' '.join(started.split())) if not status and started else None
        if base == 'codex':
            return None
        status, parent = _ps(env, '-o', 'ppid=', '-p', str(pid))
        if status or not parent.isascii() or not parent.isdigit():
            return None
        pid = int(parent)
    return None


def _project(env) -> str | None:
    """The resolved folder holding the board (first line of `board bd where`: its .beads path; it works from a git
    worktree), None outside a board or when the lookup fails. Fails open."""
    import subprocess
    board = os.path.join(os.path.dirname(os.path.realpath(__file__)), 'board')
    if not os.path.isfile(board):
        return None
    try:
        done = subprocess.run([sys.executable, board, 'bd', 'where'], capture_output=True, text=True, env=dict(env),
                              stdin=subprocess.DEVNULL)
    except OSError:
        return None
    where = (done.stdout.splitlines() or [''])[0]
    folder = os.path.dirname(where)
    return os.path.realpath(folder) if where.startswith('/') and os.path.isdir(folder) else None


def _identity(env, tool: str) -> dict:
    found = _process_identity(env, tool)
    return {'pid': found[0], 'pid_started': found[1]} if found else {}


def _pty_socket(env) -> str | None:
    """Path to this session's `agents wrap` push socket when running inside one, else None."""
    value = (env.get('AGENTS_CONSOLE_PTY_SOCKET') or '').strip()
    return value if value.startswith('/') else None


def activate(env, role: str, pulls: str | None = None, without: str = '', workers: str = '') -> None:
    """Registers this session's role; `pulls` None keeps the stored pulls (a first or unreadable registration takes the role's
    preset). Raises UsageError for a role that is none."""
    if role not in ROLES:
        raise UsageError
    session, tool, worker_id = from_environment(env)
    if worker_id and worker_id != session:
        raise RegistryError("workers do not register a role; the session's registration covers its workers")
    if pulls is not None and without:
        raise RegistryError('give --pulls or --without, not both')
    preset = PRESET_PULLS.get(role, ())
    path = f'{state_dir(env)}/{session}.json'
    if without:
        if not preset:
            raise RegistryError(f'{role} has no preset pulls to take out of; give --pulls')
        dropped = _split(without)
        for pull in dropped:
            if pull not in preset:
                raise RegistryError(f"{role}'s preset has no pull '{pull}'; it has: {' '.join(preset)}")
        pulls = ','.join(pull for pull in preset if pull not in dropped)
    if pulls is not None:
        selected = _selected(role, pulls)
    if workers and not whole_number(workers):
        raise RegistryError(f"--workers takes a whole number, not '{workers}'")
    import time
    identity, project, pty_socket = _identity(env, tool), _project(env), _pty_socket(env)
    with _Lock(env, LOCK_WAIT) as lock:
        lock.require()
        if pulls is None:  # the stored pulls are read under the lock: a writer's change meanwhile stays
            try:
                stored = ','.join(_read(path)['pulls'])
            except (OSError, ValueError, KeyError, TypeError):
                stored = ','.join(preset)
            selected = _selected(role, stored)
        cap = int(workers) if workers else None
        if cap is None:
            try:
                cap = _read(path).get('worker_cap')
            except (OSError, ValueError, AttributeError):
                cap = None
        entry = {'session': session, 'role': role, 'pulls': selected, 'actor': session[-8:], 'tool': tool,
                 'registered_at': _stamp(time.time()), **identity}
        if project:
            entry['project'] = project
        if cap is not None:
            entry['worker_cap'] = cap
        if pty_socket:
            entry['pty_socket'] = pty_socket
        _write(path, entry)
        _drop_legacy_marker(path[:-5])
    try:
        prune(env)
    except OSError:
        pass  # best effort: the registration is written


def _split(text: str) -> list[str]:
    """A comma list as the shell's `read -a` split it: one trailing comma ends the list."""
    return (text[:-1] if text.endswith(',') else text).split(',') if text else []


def _selected(role: str, pulls: str) -> list[str]:
    requested = _split(pulls)
    for pull in requested:
        if pull not in PULL_ORDER:
            raise RegistryError(f"unknown pull '{pull}'; choose from: {' '.join(PULL_ORDER)}")
    selected = [pull for pull in PULL_ORDER if pull in requested]
    if role == 'agent' and not selected:
        raise RegistryError(f"agent needs --pulls with at least one of: {' '.join(PULL_ORDER)}")
    return selected


def set_workers(env, session: str, workers: str) -> None:
    if not valid_id(session):
        raise RegistryError(f"invalid session id '{session}'")
    path = f'{state_dir(env)}/{session}.json'
    with _Lock(env, LOCK_WAIT) as lock:
        lock.require()
        if not os.path.isfile(path):
            raise RegistryError(f'session {session} has no role')
        data = _load(path)
        data['worker_cap'] = int(workers)
        _write(path, data)


def alive(env) -> None:
    """Records this session's process and the board's folder in the registration; a no-op for an unregistered session, and
    a lock-free fast path when the stored process identity and project are already current (agy PreInvocation runs every turn)."""
    found = _registered(env)
    if found is None:
        return
    _, path, tool = found
    existing = _load(path)
    identity = _identity(env, tool)
    pty_socket = _pty_socket(env)
    if (tool == 'agy' and identity and existing.get('pid') == identity['pid']
            and existing.get('pid_started') == identity['pid_started']
            and existing.get('pty_socket') == pty_socket and 'ended_workers' not in existing):
        return
    project = _project(env)
    with _Lock(env, LOCK_WAIT) as lock:
        lock.require()
        if not os.path.isfile(path):  # pruned meanwhile: it registers again
            return
        data = {key: value for key, value in _load(path).items() if key not in ('pid', 'pid_started', 'project', 'ended_workers', 'pty_socket')}
        data.update(identity)
        if project:
            data['project'] = project
        if pty_socket:
            data['pty_socket'] = pty_socket
        _write(path, data)


def session_active(env) -> None:
    found = _registered(env)
    if found:
        _touch(f'{found[1][:-5]}.active')


def worker(env, verb: str, agent: str) -> None:
    """worker-started, worker-active, worker-ended: the marker is named by the agent id's last 8 characters. A stopped worker
    makes no tool calls, so a heartbeat may create the marker: it covers a worker whose SubagentStart was missed."""
    found = _registered(env)
    if not found:
        return
    marker = f'{found[1][:-5]}.workers/{agent[-8:]}'
    if verb == 'worker-ended':
        try:
            os.unlink(marker)
        except FileNotFoundError:
            pass
        return
    os.makedirs(os.path.dirname(marker), mode=0o700, exist_ok=True)
    _touch(marker)


def _drop_legacy_marker(stem: str) -> None:
    """The legacy <session>.ended/ folder marked stopped workers, which a missing marker now expresses."""
    import shutil
    shutil.rmtree(f'{stem}.ended', ignore_errors=True)


def _process_ended(env, pid: int, started: str) -> bool:
    """Whether the registered process is gone: ps finds no such pid, or the pid now names a process started at another time.
    Unknown (no ps, ps failing for another reason) is not ended."""
    status, current = _ps(env, '-o', 'lstart=', '-p', str(pid))
    if status == 0 and current:
        return ' '.join(current.split()) != started
    return status == 1 and not current


def _stale(env) -> list[tuple[str, int | None, str, str]]:
    """(session, pid, pid_started, actor) of each registration idle over PRUNE_DAYS; pid is None without a recorded process."""
    import time
    cutoff = _stamp(time.time() - PRUNE_DAYS * 86400)
    rows = []
    for entry in entries(env, times=True):
        if 'unreadable' in entry:
            continue
        marks = [entry.get('registered_at'), entry['active_at'], *entry['workers'].values()]
        last = max((mark for mark in marks if isinstance(mark, str)), default=None)
        if last is None or last >= cutoff:
            continue
        pid, started = entry.get('pid'), entry.get('pid_started')
        recorded = isinstance(pid, int) and not isinstance(pid, bool) and isinstance(started, str)
        rows.append((entry.get('session'), pid if recorded else None, started if recorded else '', entry.get('actor')))
    return rows


def prune(env) -> int:
    """Removes the registrations idle over PRUNE_DAYS whose process ended (or that record none), best effort and only while
    the lock is free; returns how many. It reads the registrations under the lock, so a session that registered meanwhile
    keeps its registration. The actor reaches `ended` first, so an interrupted prune leaves a registration, never a lost actor."""
    import shutil
    removed = 0
    directory = state_dir(env)
    with _Lock(env, 0) as lock:
        if not lock.held:
            return 0
        for session, pid, started, name in _stale(env):
            if not isinstance(session, str) or not valid_id(session) or not name:
                continue
            if pid is not None and not _process_ended(env, pid, started):
                continue
            known = [line for line in ended(env) if line != name]
            _write_lines(f'{directory}/ended', [*known, name])
            stem = f'{directory}/{session}'
            for suffix in ('.json', '.active'):
                if os.path.exists(stem + suffix):
                    os.unlink(stem + suffix)
            shutil.rmtree(f'{stem}.workers', ignore_errors=True)
            _drop_legacy_marker(stem)
            removed += 1
    return removed


def _write_lines(path: str, lines: list[str]) -> None:
    import tempfile
    handle, pending = tempfile.mkstemp(dir=os.path.dirname(path), prefix='.ended.')
    try:
        with os.fdopen(handle, 'w', encoding='utf-8') as out:
            out.write(''.join(f'{line}\n' for line in lines))
        os.replace(pending, path)
    except BaseException:
        if os.path.exists(pending):
            os.unlink(pending)
        raise


def find(env, fragment: str) -> list[str]:
    """Transcripts and scratch folders of a session id, by file names alone (an actor is the id's last 8 characters): Claude
    projects/<project>/<id>.jsonl, Codex sessions/Y/M/D/rollout-<time>-<id>.jsonl, agy brain/<id>/.system_generated/logs/transcript.jsonl,
    scratch <project>/sessions/<actor>."""
    import glob
    if len(fragment) < 6 or not FIND_CHARACTERS.issuperset(fragment):
        raise RegistryError('find needs 6 or more characters of a session id')
    home = env.get('HOME', '')
    state_home = env.get('XDG_STATE_HOME') or f'{home}/.local/state'
    claude = env.get('CLAUDE_CONFIG_DIR') or f'{home}/.claude'
    codex = env.get('CODEX_HOME') or f'{home}/.codex'
    agy = env.get('ANTIGRAVITY_APP_DATA_DIR') or f'{home}/.gemini/antigravity-cli'
    tail = fragment[-8:]
    found = []
    for kind, pattern in (('claude', f'{glob.escape(claude)}/projects/*/*{fragment}*.jsonl'),
                          ('codex', f'{glob.escape(codex)}/sessions/*/*/*/*{fragment}*.jsonl'),
                          ('agy', f'{glob.escape(agy)}/brain/*{fragment}*/.system_generated/logs/transcript.jsonl'),
                          ('scratch', f'{glob.escape(state_home)}/agents/scratch/*/sessions/*{tail}')):
        found += [f'{kind} {path}' for path in sorted(glob.glob(pattern))]
    return found


# Command line

def _dump(value) -> str:
    import json
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def main(argv: list[str], env=None) -> int:
    env = os.environ if env is None else env
    if not argv or argv[0] == 'help':
        sys.stdout.write(HELP)
        return 0
    try:
        return _run(env, argv[0], *_parse(argv[1:]))
    except UsageError:
        sys.stderr.write(HELP)
        return 2
    except RegistryError as error:
        sys.stderr.write(f'session: {error}\n')
        return 2


def _parse(arguments: list[str]) -> tuple[str, str | None, str, str]:
    """(positional, pulls or None when not given, without, workers)."""
    positional = ''
    values = {'--pulls': 'pulls', '--without': 'without', '--workers': 'workers'}
    taken = {'pulls': None, 'without': '', 'workers': ''}
    index = 0
    while index < len(arguments):
        argument = arguments[index]
        name, equals, value = argument.partition('=')
        if name in values:
            if not equals:
                index += 1
                if index >= len(arguments):
                    raise UsageError
                value = arguments[index]
            taken[values[name]] = value
        elif argument.startswith('-') or positional:
            raise UsageError
        else:
            positional = argument
        index += 1
    return positional, taken['pulls'], taken['without'], taken['workers']


def _run(env, command: str, positional: str, pulls: str | None, without: str, workers: str) -> int:
    if (without or pulls is not None) and command != 'activate':
        raise UsageError
    if workers and command not in ('activate', 'set-workers'):
        raise UsageError
    if command == 'activate':
        activate(env, positional, pulls, without, workers)
    elif command == 'set-workers':
        if not positional or not whole_number(workers):
            raise UsageError
        set_workers(env, positional, workers)
    elif command in ('alive', 'session-active', 'actor', 'state-dir', 'list', 'ended'):
        if positional:
            raise UsageError
        if command == 'alive':
            alive(env)
        elif command == 'session-active':
            session_active(env)
        elif command == 'actor':
            print(actor(env))
        elif command == 'state-dir':
            print(state_dir(env))
        elif command == 'list':
            for entry in entries(env, times=True):
                print(_dump(entry))
        else:
            for name in ended(env):
                print(name)
    elif command in ('worker-started', 'worker-active', 'worker-ended'):
        if not valid_id(positional):
            raise UsageError
        worker(env, command, positional)
    elif command in ('get', 'show'):
        if not positional:
            raise RegistryError(f'{command} needs a session id')
        entry = show(env, positional, times=command == 'show')
        if command == 'show':
            print(_dump(entry))
        elif os.path.isfile(f'{state_dir(env)}/{positional}.json'):  # a session without a registration has no role to print
            print('null' if entry['role'] is None else entry['role'])
    elif command == 'find':
        found = find(env, positional)
        if not found:
            return 1
        print('\n'.join(found))
    else:
        raise UsageError
    return 0
