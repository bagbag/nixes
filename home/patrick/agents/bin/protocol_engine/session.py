"""The session registry as the engine reads it: session_registry (beside bin/protocol) owns the format and the state dir."""
from __future__ import annotations

import sys
from pathlib import Path

from .base import BIN, ProtocolError, _call, env

if str(BIN) not in sys.path:
    sys.path.insert(0, str(BIN))
import session_registry  # noqa: E402


def registry_env() -> dict[str, str]:
    """The call's environment with a relative state location made the call's own: against its directory, not the process's."""
    call = _call.get()
    return {**call.env, **{name: str(Path(call.cwd) / value) for name in ('AGENT_SESSION_STATE_DIR', 'XDG_STATE_HOME')
                           if (value := call.env.get(name)) and not Path(value).is_absolute()}}


def state_root() -> Path:
    """The registry's state dir for this call's environment."""
    try:
        return Path(session_registry.state_dir(registry_env()))
    except session_registry.RegistryError as error:
        raise ProtocolError(str(error)) from None


def resolve_session(flag: str | None) -> tuple[str, dict]:
    """(session id, registry entry): --session, else CODEX_THREAD_ID, else the environment's session via session_registry
    (unregistered Codex and agy sessions still resolve for consoleless --no-board runs; Claude Bash calls without --session
    require a registration)."""
    reg_env = registry_env()
    try:
        if flag:
            return flag, session_registry.show(reg_env, flag)
        if env().get('CODEX_THREAD_ID'):
            session = env()['CODEX_THREAD_ID']
            entry = session_registry.show(reg_env, session)
            if not entry.get('tool'):
                entry['tool'] = 'codex'
            return session, entry
        found = session_registry.environment_session(reg_env)
        if found is None:
            raise ProtocolError('no session: pass --session <id> (no agent session: run inside Claude Code, Codex or agy)')
        session, tool, _ = found
        entry = session_registry.show(reg_env, session)
        if entry.get('role') is not None:
            return session, entry
        if tool != 'claude':
            if not entry.get('tool'):
                entry['tool'] = tool
            return session, entry
    except session_registry.RegistryError as error:
        raise ProtocolError(str(error)) from None
    raise ProtocolError(f'no registered session for actor {session[-8:]}: pass --session <id> or register a role (/role)')
