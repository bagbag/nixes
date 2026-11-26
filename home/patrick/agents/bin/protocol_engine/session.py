"""The session registry as the engine reads it: session_registry (beside bin/protocol) owns the format and the state dir."""
from __future__ import annotations

import sys
from pathlib import Path

from .base import BIN, ProtocolError, env

if str(BIN) not in sys.path:
    sys.path.insert(0, str(BIN))
import session_registry  # noqa: E402


def state_root() -> Path:
    """The registry's state dir for this call's environment."""
    try:
        return Path(session_registry.state_dir(env()))
    except session_registry.RegistryError as error:
        raise ProtocolError(str(error)) from None


def resolve_session(flag: str | None) -> tuple[str, dict]:
    """(session id, registry entry): --session, else CODEX_THREAD_ID, else the registered session whose actor
    session_registry derives from the environment."""
    try:
        if flag or env().get('CODEX_THREAD_ID'):
            session = flag or env()['CODEX_THREAD_ID']
            entry = session_registry.show(env(), session)
            if not flag and not entry.get('tool'):
                entry['tool'] = 'codex'  # an unregistered Codex thread is still Codex
            return session, entry
        try:
            actor = session_registry.actor(env())
        except session_registry.RegistryError as error:
            raise ProtocolError(f'no session: pass --session <id> ({error})') from None
        entry = next((row for row in session_registry.entries(env()) if row.get('actor') == actor.split('/', 1)[0]), None)
    except session_registry.RegistryError as error:
        raise ProtocolError(str(error)) from None
    if entry is None:
        raise ProtocolError(f'no registered session for actor {actor}: pass --session <id> or register a role (/role)')
    return entry['session'], entry
