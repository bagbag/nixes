"""Steps, protocols, the call context, the protocol registry and question accessors."""
from __future__ import annotations

from typing import NamedTuple

from .base import ProtocolError
from .store import Store, next_id
from .boards import Board
from . import words


# Engine: a protocol is a definition of steps; each step has an entry hook (side effects, may redirect), a
# validator taking the model's report, and the instructions for the model.

class Step:
    def __init__(self, name: str, text, accept=None, enter=None):
        self.name, self.text, self.accept, self.enter = name, text, accept, enter


class Protocol:
    def __init__(self, name: str, steps: list[Step]):
        self.name, self.steps = name, {step.name: step for step in steps}


class BoardRead(NamedTuple):
    """One close's fresh board read (`record.refresh_board`): the counts the Board line prints and the size of a bare release."""
    counts: dict
    releasable: int


class Context:
    def __init__(self, store: Store, state: dict, entry: dict, board: Board | None):
        self.store, self.state, self.entry, self.board = store, state, entry, board
        tool = entry.get('tool')
        self.console = tool in ('claude', None)  # only Claude Code ships the console mod; None is an unregistered --session call
        self.skill_prefix = '$' if tool == 'codex' else '/'
        self.away = entry.get('role') == 'autopilot'  # the registered role says whether the person can answer (r28-q126)
        self.complete = False  # a read the model asked for (`show`): says everything, records nothing as told
        self.formats: dict[str, str] = {}  # report formats the step text offered, by kind (a refused report reprints them)
        self.messages: list[str] = []  # said once, ahead of the step's instructions
        self.board_read: BoardRead | None = None  # this call's close read; never saved (the board owns the counts)
        self.applied, self.added = [], []  # this call's updates: changed ids, new ids

    @property
    def round(self) -> dict:
        return self.state['round']

    def go(self, name: str) -> None:
        """Enters a step, following redirects of entry hooks."""
        for _ in range(20):
            self.round['step'] = name
            step = PROTOCOLS[self.round['protocol']].steps[name]
            redirect = step.enter(self) if step.enter else None
            if not redirect or redirect == name:
                return
            name = redirect
        raise ProtocolError(f'step loop at {name}')

    def set_pending(self, command: str | None, args: str = '') -> None:
        self.round['pending'] = {'id': next_id(self.state, 'pending', 'p'), 'command': command, 'args': args} \
            if command else None

    def log(self, event: str, **data) -> None:
        self.store.log({'round': self.round['id'] if self.round else None, 'event': event, **data})


def fail(message: str):
    raise ProtocolError(message)


def observed_origin(ctx: Context, command: str, pending: dict | None, ran_without: str | None = None) -> str:
    """The origin of the console's observed run of a pass (`model` without a console to observe its runs). A report
    with no run since the last one is refused; with `ran_without` (what the pending pass's arguments named), so is a run
    that did not carry the pending pass's id."""
    run = ctx.round['observed'].get(command)
    if ctx.console:
        if run is None:
            fail(words.no_run(command, pending))
        if ran_without and run.get('pending') != (pending or {}).get('id'):
            fail(f"/{command} ran without {ran_without}")
    return (run or {}).get('origin', 'model')


def questions(ctx: Context, *statuses: str) -> list[dict]:
    return [q for q in ctx.round['questions'] if not statuses or q['status'] in statuses]


def clear_reading(ctx: Context) -> None:
    """The questions go out again: what the model read of them is unread."""
    for q in questions(ctx):
        q.pop('typed', None)
    ctx.round.pop('reading', None)


def by_id(ctx: Context, qid: str) -> dict:
    found = next((q for q in ctx.round['questions'] if q['id'] == qid), None)
    return found or fail(f'unknown question {qid}')


def answered(ctx: Context, qid: str) -> bool:
    return qid in ctx.state['answers']


def touch(ctx: Context, ids) -> None:
    """Stamps `ids` as changed (an update, an edit, an answer, a restart, a release from held): each pass kind's next scope
    takes a question changed after it last covered it (check.py pass_scope)."""
    coverage = ctx.round.setdefault('coverage', {'seq': 0, 'at': {}, 'seen': {}})
    coverage['seq'] += 1
    for qid in ids:
        coverage['at'][qid] = coverage['seq']


def premise_status(ctx: Context, q: dict) -> str:
    """Held while a premise question is unanswered or a named outside result (`waitsFor`: a spike, a review, the person's
    own try) has not landed (r8-q31)."""
    return 'held' if q.get('waitsFor') or any(not answered(ctx, other) for other in q.get('waitsOn') or []) else 'draft'


def unresolved(ctx: Context) -> list[tuple[dict, dict]]:
    return [(q, hit) for q in ctx.round['questions'] for hit in q['overlaps'] if hit['outcome'] is None]


PROTOCOLS: dict[str, Protocol] = {}  # name -> protocol; round.py and release.py register theirs
