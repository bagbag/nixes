"""Release: the record set, starting a release and the Re-check step."""
from __future__ import annotations

import re
from pathlib import Path

from .base import lines
from . import schema, words
from .store import new_release
from .boards import held_decided, split_holds, statuses, view_rows
from .engine import Context, fail
from .told import report_hint
from .away import SWITCH_TO_SOLO
from . import release_files as files


# Release: decide.md Release run like a round (r3-q7): the engine sequences the steps, takes the go only from a
# person origin, checks the owners, and runs board ruling release, supersede and the answered closes. The reports carry
# the judgment. The run uses the round slot (state['round']) with the next run id (r4-q17).

HIT_CLASSES = {
    'revises': 'earlier ruling it revises or contradicts, closed included (supersede it)',
    'answers': 'open question it duplicates or answers (merge, or the engine closes it)',
    'premise': 'open question its own premise rests on (the record leaves the set)',
    'assumes': 'open item assuming the old state (agents board wait <item> --on <record> --for "<revised clause>")',
    'deferred': 'deferred item assuming the old state, or one it unblocks (relate it; comment the revised clause)',
    'held': 'item another session holds on the same concepts (comment or hand off)',
    'doc': "doc stating the old rule (a design-target doc: owner write now; a README or skill: owner write, or a task when it changes with the work)",
}
def in_set(ctx: Context) -> list[str]:
    """The records the release carries: in the set, or revised (kept with a corrected record text)."""
    return [rec['id'] for rec in ctx.round['set'] if rec['state'] in ('set', 'revised')]


def revised_drafts(r: dict, ids: list[str]) -> dict[str, str]:
    """The decided records among `ids` that another of them revises as a whole (`revisedBy`), with the reviser: the board
    supersedes them at the release and never releases them."""
    revisers = r.get('revisedBy') or {}
    return {rid: next(b for b in revisers[rid] if b in ids) for rid in ids if any(b in ids for b in revisers.get(rid, []))}


def refresh_revisions(ctx: Context) -> list[dict]:
    """Reads the board's decided rows into `round['revisedBy']`; returns the rows."""
    rows = view_rows(ctx.board.json('health', '--json', '--items', 'decided'), 'decided')
    ctx.round['revisedBy'] = {item['id']: item['revisedBy'] for item in rows if item.get('revisedBy')}
    return rows


def submission(ctx: Context) -> dict:
    """What the release submits, from the current state: the one owner Owners, Go and the release command read (nixes-rrnyt).
    `ids`: the carried and released records but those another of the set supersedes in full, which never release (nixes-2yhcl);
    `closes`: each answered question with the released records answering it (one only a replaced record answered stays open);
    `replaced`: each record superseded in full, with its replacement: the engine's own supersedes, and the decided records a
    live revision link of another submitted record replaces, which the board supersedes at the release and never releases
    (r9-q33; `revisedBy`, read by settle_submission)."""
    r = ctx.round
    replaced = {sup['old']: sup['new'] for sup in r['supersedes'] if sup['partial'] is None}
    ids = [rec['id'] for rec in r['set'] if rec['state'] in ('set', 'revised', 'released') and rec['id'] not in replaced]
    drafts = revised_drafts(r, ids)
    ids = [rid for rid in ids if rid not in drafts]
    replaced |= drafts
    closes = {q: kept for q, recs in r['closes'].items() if (kept := [rid for rid in recs if rid in ids])}
    return {'ids': ids, 'closes': closes, 'replaced': replaced}


def settle_submission(ctx: Context) -> dict:
    """The submission after the blocker check on exactly its ids: board ruling release refuses a record waiting on an unsettled
    item it does not release, and then releases none of the set, so such a record leaves for a round. A record waiting on one the
    set replaces leaves too (the current rule, a safe default while the user decides: it waits on the replaced record, which never
    comes into force; its supersede moves the wait to the replacement). A drop can free a replaced record or drop a dependent in
    turn: the check runs until nothing waits. Reads the board's decided rows once: the waits, and the live revisions that make a
    decided record a draft its reviser replaces."""
    blocked = None
    if ctx.board is not None:
        blocked = {item['id']: item.get('blockedBy') or [] for item in refresh_revisions(ctx)}
    while True:
        found = submission(ctx)
        carried = [rid for rid in in_set(ctx) if rid in found['ids']]
        if ctx.board is None or not carried:
            return found
        waiting = {rid: [b for b in blocked.get(rid, []) if b not in found['ids']] for rid in carried}
        waiting = {rid: blockers for rid, blockers in waiting.items() if blockers}
        if not waiting:
            return found
        status = statuses(ctx, [b for blockers in waiting.values() for b in blockers if b not in found['replaced']])
        for rid, blockers in waiting.items():
            drop(ctx, rid, words.blocker_waits(blockers, status, found['replaced']))


def scoped_records(ctx: Context) -> list[str]:
    """The revised records whose Decision text changed: only these get the scoped passes (r24-q102)."""
    return [rec['id'] for rec in ctx.round['set'] if rec['state'] == 'revised' and rec.get('decisionChanged', True)]


def decision_text(text: str) -> str | None:
    found = re.search(r'^## Decision[ \t]*\n(.*?)(?=^## |\Z)', text, re.M | re.S)
    return ' '.join(found.group(1).split()) if found else None


def decision_changed(ctx: Context, rid: str, path: str) -> bool:
    """Whether a corrected record's Decision differs from the board's; anything unreadable counts as changed."""
    raw = ctx.board.json('show', rid, '--json', '--field', 'description')
    before = decision_text((raw.get(rid) or {}).get('description') or '')
    try:
        after = decision_text((Path(ctx.board.repo or '.') / path).read_text(encoding='utf-8'))
    except OSError:
        return True
    return before is None or after != before


def set_record(ctx: Context, rid: str) -> dict:
    return next((rec for rec in ctx.round['set'] if rec['id'] == rid), None) or fail(f'{rid} is not in this release')


def release_label(ctx: Context) -> str:
    """`the session's records`, or the named ids: the run's title in the pane and the headline."""
    return words.release_label(bool(ctx.round.get('source')), [rec['id'] for rec in ctx.round['set']])


def default_set(ctx: Context) -> list[str]:
    """What a bare release takes (r13 q50): the decided records this session holds, read from the board now, minus the ones
    a release dropped or stopped (`dropReasons`, cleared by a re-recording or a release)."""
    held = held_decided(ctx.board)
    dropped = ctx.state.get('dropReasons') or {}
    ids = [rid for rid in held if rid not in dropped]
    if not ids:
        fail('no default set: ' + (f"every decided record this session holds ({', '.join(held)}) was dropped or stopped by a "
                                   'release: it goes to a round first' if held else 'this session holds no decided records')
             + '; name the ids: `protocol start release <id> …`')
    return ids


def start_release(ctx: Context, ids: list[str]) -> None:
    """The set (r4-q12, r13 q50): the named ids, else the decided records this session holds, minus the dropped. Ids
    another live session holds are refused; a gone session's hold is taken, unheld records are claimed."""
    if ctx.away:
        fail(f'only the person gives a release its go: {SWITCH_TO_SOLO}')
    if ctx.board is None:
        fail('a release needs a board: run it in the repository whose board holds the records; '
             'records of a --no-board round: `protocol start release --no-board [<ids>]`')
    source = None
    if not ids:
        source, ids = 'the session', default_set(ctx)
    ids = list(dict.fromkeys(ids))
    found = ctx.board.json('show', *ids, '--json', '--field', 'status', '--field', 'issue_type', '--field', 'title',
                           '--field', 'assignee')
    rows = {rid: found.get(rid) or {} for rid in ids}
    undecided = [rid for rid in ids if rows[rid].get('issue_type') != 'decision' or rows[rid].get('status') != 'decided']
    if undecided:
        fail('not decided records: ' + ', '.join(f"{rid} ({rows[rid].get('status')} {rows[rid].get('issue_type')})"
                                                  for rid in undecided))
    live, gone_holds = split_holds(ctx, {rid: rows[rid].get('assignee') or '' for rid in ids})
    if live:
        fail('held by another live session: ' + ', '.join(f'{rid} ({holder})' for rid, holder in live.items())
             + '; ask it to hand them off, or name other ids')
    gone = list(gone_holds)
    claim = [rid for rid in ids if rid not in gone and rows[rid].get('assignee') != ctx.board.actor]
    if gone:
        ctx.board.checked('take', *gone)
    if claim:
        ctx.board.checked('claim', *claim)
    ctx.state['round'] = new_release(ctx.state, repo=ctx.board.repo, source=source, records=None,
                                     set=[{'id': rid, 'title': rows[rid].get('title') or '', 'state': 'set', 'reason': None} for rid in ids])
    ctx.round['title'] = release_label(ctx)
    ctx.log('start', protocol='release', repo=ctx.board.repo, records=ids, taken=gone, source=source)
    ctx.go('recheck')


def set_rows(ctx: Context) -> list[str]:
    return [words.set_row(rec) for rec in ctx.round['set'] if rec['state'] in ('set', 'revised')]


def drop(ctx: Context, rid: str, reason: str) -> None:
    """A record leaves the set (a contained change, an unsure own ruling, or a premise still open); it stays decided and held
    for a round."""
    r = ctx.round
    rec = set_record(ctx, rid)
    rec.update(state='dropped', reason=reason)
    r['supersedes'] = [sup for sup in r['supersedes'] if sup['new'] != rid]
    r['closes'] = {q: [x for x in recs if x != rid] for q, recs in r['closes'].items() if [x for x in recs if x != rid]}
    ctx.log('record-dropped', record=rid, reason=reason)


def revise(ctx: Context, rid: str, change: str, changed_decision: bool = True) -> None:
    """A contained change of the model's own rationale or evidence: the record stays in the release, its corrected text written
    and the release report lists the change (r8-q36, nixes-ylqad)."""
    rec = set_record(ctx, rid)
    rec.update(state='revised', reason=words.revise_reason(change), change=change,
               decisionChanged=rec.get('decisionChanged', False) or changed_decision)
    ctx.log('record-revised', record=rid, reason=change)


def stop(ctx: Context, reason: str, ids: list[str]) -> str:
    """Nothing releases; the records stay decided and held; the close names the round they go to (r4-q14)."""
    r = ctx.round
    for rid in ids:
        set_record(ctx, rid)['state'] = 'changed'
    r['stopped'] = {'reason': reason,
                    'ids': [rec['id'] for rec in r['set'] if rec['state'] in ('set', 'revised', 'changed', 'dropped')]}
    ctx.log('release-stopped', reason=reason, records=ids)
    return 'closed'


def apply_changes(ctx: Context, raw, where: str, every: bool, scope: list[str] | None = None) -> str | None:
    """Per record `unchanged`, or {change, reach, why, touches, file?}: contained (with `why` no other ruling moves)
    either keeps the record revised (touches own: the model's own rationale or evidence; `file` is the corrected
    record text, which `board ruling record` writes) or drops it (touches decision); spreads stops the run. Returns 'closed'
    when the run stops."""
    if not isinstance(raw, dict):
        fail(f'{where}: map each record id to "unchanged" or {{"change", "reach", "why", "touches"}}')
    current = in_set(ctx) if scope is None else scope  # a scoped pass maps the revised records only
    unknown = [rid for rid in raw if rid not in current]
    missing = [rid for rid in current if rid not in raw] if every else []
    if unknown or missing:
        fail(f"{where}: " + '; '.join(part for part in (
            f"not in the {'set' if scope is None else 'revised records'}: {', '.join(unknown)}" if unknown else '',
            f"no line for {', '.join(missing)}" if missing else '') if part))
    spreads, contained = [], []
    for rid, value in raw.items():
        if value == 'unchanged':
            continue
        if not isinstance(value, dict) or schema.problems(schema.Change, value, 'change'):
            fail(f'{where}.{rid}: "unchanged", or {{"change": "<what changed>", "reach": "contained" or "spreads"}}')
        if schema.problems(schema.Change, value, 'reach'):
            fail(f'{where}.{rid}: reach is contained or spreads; unsure is spreads')
        if value['reach'] == 'contained':
            if bad := schema.problems(schema.Change, value, 'why', due=('why',)):
                fail(f'{where}.{rid}: {bad[0]}')
            if schema.problems(schema.Change, value, 'touches', due=('touches',)):
                fail(f'{where}.{rid}: a contained change says what it ' + words.TOUCHES_HINT)
            if value['touches'] == 'own' and (bad := schema.problems(schema.Change, value, 'file', due=('file',))):
                fail(f'{where}.{rid}: {bad[0]}')
        (spreads if value['reach'] == 'spreads' else contained).append((rid, value))
    if spreads:
        return stop(ctx, words.spreads_reason(spreads), [rid for rid, _ in spreads])
    # The board writes come first and all-or-nothing for the state: a failure refuses the report, so it is sent again
    # (board ruling record rewrites the same text).
    if ctx.board is None:  # record files: the corrected text replaces the file
        decisions = {rid: files.decision_changed_file(ctx, set_record(ctx, rid), value['file'].strip())
                     for rid, value in contained if value['touches'] == 'own'}
        for rid, value in contained:
            if value['touches'] == 'own':
                files.write_correction(ctx, set_record(ctx, rid), value['file'].strip())
    else:
        decisions = {rid: decision_changed(ctx, rid, value['file'].strip()) for rid, value in contained if value['touches'] == 'own'}
    for rid, value in contained:
        if value['touches'] == 'own' and ctx.board is not None:
            result = ctx.board.run('ruling', 'record', rid, value['file'].strip())
            if result.returncode != 0:
                fail(f"{where}.{rid}: `agents board ruling record {rid} {value['file']}` exited {result.returncode}: "
                     + (result.stderr.strip() or result.stdout.strip()) + '; fix the file and report again')
    for rid, value in contained:
        if value['touches'] == 'own':
            revise(ctx, rid, value['change'], decisions[rid])
        else:
            drop(ctx, rid, words.drop_changed(value['change']))
    if not in_set(ctx):
        return stop(ctx, words.EMPTY_SET, [])
    return None


def recheck_text(ctx: Context) -> str:
    return lines(
        words.recheck_intro(ctx.round['id'], release_label(ctx)),
        *([words.BARE_RELEASE] if ctx.round.get('source') else []),
        *([words.RECHECK_FILES] if ctx.board is None else []),
        *set_rows(ctx),
        report_hint(ctx, 'recheck', words.recheck_example(in_set(ctx)[:1])),
    )


def recheck_accept(ctx: Context, report: dict) -> str:
    raw = report.get('records')
    changed = [rid for rid, value in raw.items() if value != 'unchanged'] if isinstance(raw, dict) else []
    ctx.log('rechecked', unchanged=len(raw or {}) - len(changed), changed=changed)  # queued: a refusal drops it
    return apply_changes(ctx, raw, 'records', every=True) or 'board-check'
