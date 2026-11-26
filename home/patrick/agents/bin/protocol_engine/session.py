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
    """(session id, registry entry): --session, else CODEX_THREAD_ID, else the registered session whose actor
    session_registry derives from the environment."""
    try:
        if flag or env().get('CODEX_THREAD_ID'):
            session = flag or env()['CODEX_THREAD_ID']
            entry = session_registry.show(registry_env(), session)
            if not flag and not entry.get('tool'):
                entry['tool'] = 'codex'  # an unregistered Codex thread is still Codex
            return session, entry
        try:
            actor = session_registry.actor(registry_env())
        except session_registry.RegistryError as error:
            raise ProtocolError(f'no session: pass --session <id> ({error})') from None
        entry = next((row for row in session_registry.entries(registry_env()) if row.get('actor') == actor.split('/', 1)[0]), None)
    except session_registry.RegistryError as error:
        raise ProtocolError(str(error)) from None
    if entry is None:
        raise ProtocolError(f'no registered session for actor {actor}: pass --session <id> or register a role (/role)')
    return entry['session'], entry
