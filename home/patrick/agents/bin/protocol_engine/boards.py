"""The board CLI and the board reads several steps share (holds, statuses)."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import TYPE_CHECKING

from .base import BOARD, OVERLAP_LIMIT, ProtocolError, env

if TYPE_CHECKING:
    from .engine import Context


# Board access through the board CLI (sibling board; PROTOCOL_BOARD overrides for tests).

def board_root(start: Path) -> Path | None:
    return next((d for d in (start, *start.parents) if (d / '.beads').is_dir()), None)


class Board:
    def __init__(self, repo: str | None, actor: str):
        self.repo, self.actor = repo, actor

    def run(self, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
        command = [env()['PROTOCOL_BOARD']] if env().get('PROTOCOL_BOARD') else [sys.executable, str(BOARD)]
        try:
            return subprocess.run([*command, *args], input=stdin, capture_output=True, text=True, cwd=self.repo,
                                  env={**env(), 'BEADS_ACTOR': self.actor})
        except OSError as error:  # the round's checkout moved or went: a refusal, so best-effort callers (abandon) still finish
            raise ProtocolError(f"board at {self.repo}: {error}") from None

    def checked(self, *args: str, stdin: str | None = None) -> str:
        result = self.run(*args, stdin=stdin)
        if result.returncode != 0:
            raise ProtocolError(f"`board {' '.join(args)}` failed: {(result.stderr or result.stdout).strip()}")
        return result.stdout

    def json(self, *args: str, stdin: str | None = None):
        output = self.checked(*args, stdin=stdin)
        try:
            return json.loads(output)
        except ValueError:
            raise ProtocolError(f"`board {' '.join(args)}` printed no JSON: {output[:200]}") from None


def related_hits(board: Board, text: str) -> list[tuple[str, str]]:
    """(id, title) of the board items a new draft's text resembles, rarest shared words first."""
    found = board.json('related', '--like', '-', '--json', '--limit', str(OVERLAP_LIMIT), stdin=text)
    return [(item['id'], (item.get('title') or '') + (f" (queue {item['queue']})" if item.get('queue') else ''))
            for item in found.get('items') or []]


COUNT_KEYS = ('questions', 'decided', 'toPlan', 'toReview', 'toAccept', 'forUser')  # each {'ready': n, 'held': h, 'waiting': k} (r21-q141, q146)


def view_rows(found: dict, view: str) -> list[dict]:
    """The rows of one `board health --json --items` view. The board returns every requested view, empty ones as [], so a
    missing key is a rename the engine must name and not read as no items (r22-q158)."""
    items = found.get('items')
    if not isinstance(items, dict) or view not in items:
        raise ProtocolError(f"`agents board health --json` has no items view `{view}`: the board and the engine disagree on its name")
    return items[view] or []


def read_counts(found: dict) -> dict[str, dict]:
    """`board health --json` counts for COUNT_KEYS; a missing key is named, not counted as zero (r22-q158)."""
    counts = found.get('counts')
    missing = [key for key in COUNT_KEYS if not isinstance(counts, dict) or key not in counts]
    if missing:
        raise ProtocolError(f"`agents board health --json` has no count `{missing[0]}`: the board and the engine disagree on its name")
    return {key: counts[key] for key in COUNT_KEYS}


def session_of(actor: str) -> str:
    """A holder's or actor's session: a worker `<session>/<role>-<id>` acts for its session."""
    return actor.split('/', 1)[0]


def held_decided(board: Board, found: dict | None = None) -> list[str]:
    """The decided records this session holds, a worker's holds included (r13 q50): `board health --items decided`
    rows carry their `holder`."""
    found = found if found is not None else board.json('health', '--json', '--items', 'decided')
    return [row['id'] for row in view_rows(found, 'decided')
            if row.get('holder') and session_of(str(row['holder'])) == session_of(board.actor)]


def claim_items(ctx: Context, items: list[str]) -> None:
    """Claims items for the round. A hold the session had before (a decided record awaiting release, `board claim`'s
    "already held" line) prints no `claimed` line and stays the session's: the round releases only what it claimed itself."""
    result = ctx.board.run('claim', *items)
    keep_holds(ctx, result.stdout, 'claimed', items)
    if result.returncode != 0:
        raise ProtocolError(f"`board claim {' '.join(items)}` failed: {(result.stderr or result.stdout).strip()}")


def take_and_claim(ctx: Context, gone: list[str], free: list[str]) -> None:
    """Takes over the gone sessions' holds and claims the free items, both for the round to release."""
    if gone:
        result = ctx.board.run('take', *gone)
        keep_holds(ctx, result.stdout, 'took', gone)
        if result.returncode != 0:
            raise ProtocolError(f"`board take {' '.join(gone)}` failed: {(result.stderr or result.stdout).strip()}")
    if free:
        claim_items(ctx, free)


def keep_holds(ctx: Context, output: str, verb: str, items: list[str]) -> None:
    """Records each hold the board reported (`took <id>`, `claimed <id>` in its output) for the round's release as soon as the call returns, in the saved round
    too: a refused step saves nothing, yet a batch that fails part way (each id is its own write) or a later failed read leaves the holds
    taken. Only these ids are added to the saved round, nothing of the rejected report."""
    held = [line.split()[1] for line in output.splitlines() if line.startswith(f'{verb} ') and line.split()[1] in items]
    if not held:
        return
    ctx.round['claimed'] = [*ctx.round.get('claimed', []), *held]
    saved = ctx.store.load()
    if saved.get('round'):
        saved['round']['claimed'] = [*saved['round'].get('claimed', []), *(item for item in held if item not in saved['round'].get('claimed', []))]
        ctx.store.save(saved)


def split_holds(ctx: Context, holders: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
    """(live, gone) among the records another session holds (id -> holder), by the board's mark for the holder."""
    foreign = {rid: holder for rid, holder in holders.items() if holder and session_of(holder) != session_of(ctx.board.actor)}
    if not foreign:
        return {}, {}
    return foreign_holds(ctx, [{'id': rid, 'holder': holder} for rid, holder in foreign.items()], ctx.board.json('position', '--json'))


def foreign_holds(ctx: Context, items: list[dict], position: dict) -> tuple[dict[str, str], dict[str, str]]:
    """(live, gone): item id -> holder of the items another session holds, split by the board's mark for the holder
    (`board position` `held`): a gone session's hold can be taken over, a live one's cannot be claimed."""
    holders = {item['id']: str(item['holder']) for item in items
               if item.get('holder') and session_of(str(item['holder'])) != session_of(ctx.board.actor)}
    marks = {h['id']: h.get('mark') for h in position.get('held') or []} if holders else {}
    return ({rid: holder for rid, holder in holders.items() if marks.get(rid) != 'gone'},
            {rid: holder for rid, holder in holders.items() if marks.get(rid) == 'gone'})


def statuses(ctx: Context, ids) -> dict[str, str | None]:
    ids = list(dict.fromkeys(ids))
    found = ctx.board.json('show', *ids, '--json', '--field', 'status') if ids else {}
    return {rid: (found.get(rid) or {}).get('status') for rid in ids}


def question_holds(ctx: Context, ids: list[str]) -> dict[str, str]:
    """Current open block edges and board reach for existing questions."""
    ids = list(dict.fromkeys(ids))
    if not ctx.board or not ids:
        return {}
    rows = ctx.board.json('show', *ids, '--json', '--field', 'dependencies', '--field', 'holds', '--field', 'holdsAll')
    edges = {qid: list(dict.fromkeys(dep['issue_id'] for dep in (rows.get(qid) or {}).get('dependencies') or []
                                    if dep.get('depends_on_id') == qid and dep.get('type') == 'blocks')) for qid in ids}
    targets = list(dict.fromkeys(target for targets in edges.values() for target in targets))
    if not targets:
        return {}
    states = statuses(ctx, targets)
    missing = [target for target in targets if states.get(target) is None]
    if missing:
        raise ProtocolError(f"`agents board show --field status` has no status for held item `{missing[0]}`")
    result = {}
    for qid, targets in edges.items():
        opened = [target for target in targets if states[target] != 'closed']
        if opened:
            row = rows.get(qid) or {}
            counts = (row.get('holds'), row.get('holdsAll'))
            if not counts or not all(isinstance(count, int) for count in counts):
                raise ProtocolError(f"`agents board show --json` has no reach for question `{qid}`")
            result[qid] = f"{', '.join(opened)} (holds {counts[0]}/{counts[1]})"
    return result
