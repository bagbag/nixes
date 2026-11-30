"""Release: the record set, starting a release and the Re-check step."""
from __future__ import annotations

import json
from pathlib import Path

from .base import lines, markdown_section
from . import schema, words
from .store import new_release
from .boards import held_decided, split_holds
from .engine import Context, fail
from .told import report_hint
from .away import SWITCH_TO_SOLO
from . import release_files as files


# Release: decide.md Release run like a round (r3-q7): the engine sequences the steps, takes the go only from a
# person origin, checks the owners, and runs board ruling release with the answered closes. The reports carry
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


def release_args(ctx: Context, ids: list[str]) -> list[str]:
    """`board ruling release <ids> --inputs <file>`: the submitted records and Go's inputs (go_inputs). What they replace and answer the
    board reads from their `replaces` and `answers`."""
    return ['ruling', 'release', *ids, '--inputs', write_inputs(ctx, ids)]


def go_inputs(ctx: Context, ids: list[str]) -> dict[str, dict]:
    """Go's inputs for the submitted records: the Board check findings the user accepts with the go (decide.md Release): the corrected
    texts it staged, the records its supersedes add to `replaces`, the questions its closes add to `answers`; and once the go is given,
    each record's state as approved (`approved`), so a rerun refuses a record edited since."""
    r = ctx.round
    records = {rid: {} for rid in ids}
    for rid, path in (r.get('staged') or {}).items():
        if rid in records:
            records[rid]['text'] = path
    for sup in r['supersedes']:
        if sup['new'] in records:
            records[sup['new']].setdefault('replaces', []).append(sup['old'])
    for question, recs in r['closes'].items():
        for rid in recs:
            if rid in records:
                records[rid].setdefault('answers', []).append(question)
    for rid, stamp in (r.get('approved') or {}).items():
        if rid in records:
            records[rid]['approved'] = stamp
    return records


def write_inputs(ctx: Context, ids: list[str]) -> str:
    """The inputs file, rewritten from the state for every call (the store's folder: a rerun finds it)."""
    path = ctx.store.dir / f"{ctx.round['id']}-go-inputs.json"
    path.write_text(json.dumps({'records': go_inputs(ctx, ids)}, indent=1), encoding='utf-8')
    return str(path)


def board_plan(ctx: Context, ids: list[str]) -> dict:
    """The board's answer for release_args: its write list in order ({write, id, by}), what is done or displaced and what it refuses,
    every check and no write. The board owns these rules; the engine reads them."""
    return ctx.board.json(*release_args(ctx, ids), '--dry-run', '--json')


def hand_scope(ctx: Context, rid: str, by: str | None) -> None:
    """A replaced record's Board check findings (its supersedes and closes) go to the record replacing it, so the approved scope is
    released with it rather than dropped with the draft (nixes-b8zo4: no draft outlives its replacement)."""
    if not by:
        return
    r = ctx.round
    r['supersedes'] = [{**sup, 'new': by} if sup['new'] == rid else sup for sup in r['supersedes'] if not (sup['new'] == rid and sup['old'] == by)]
    r['closes'] = {question: list(dict.fromkeys(by if one == rid else one for one in recs)) for question, recs in r['closes'].items()}


def candidates(ctx: Context) -> list[str]:
    """The carried and released records."""
    return [rec['id'] for rec in ctx.round['set'] if rec['state'] in ('set', 'revised', 'released')]


def settle_submission(ctx: Context) -> dict:
    """What the release submits, from the current state and the board's answer: the one owner Board check, Go, Owners and the
    release command read (nixes-rrnyt, nixes-mph93). The board plans the candidates exactly as submitted; a record it refuses leaves for
    a round with the board's reason, and the plan runs again until nothing leaves: board ruling release refuses the whole set otherwise.
    A set conflict (a refusal naming no record) leaves nothing: it stands until the report changes; a record edited after the go
    (`status.release-inputs`) leaves nothing either: the go is asked again. An empty set asks the board nothing.
    Returns {ids, writes (the board's write list), refused (the board's refusals no record's leaving settles), edited}."""
    r = ctx.round
    while True:
        ids = candidates(ctx)
        if ctx.board is None or not ids:
            r['submitted'] = ids
            return {'ids': ids, 'writes': [], 'refused': [], 'edited': []}
        plan = board_plan(ctx, ids)
        edited = [row['reason'] for row in plan['refused'] if row.get('cell') == 'status.release-inputs']
        stands = [row for row in plan['refused'] if row.get('cell') != 'status.release-inputs']
        refused = {row['id']: row['reason'] for row in stands if row['id']}
        leaving = [] if edited or any(not row['id'] for row in stands) else [(rid, words.board_refuses(refused[rid])) for rid in in_set(ctx) if rid in refused]
        for rid, reason in leaving:
            drop(ctx, rid, reason)
        if leaving:  # plan again first: a refused plan has no writes, so no `draft` write names a replaced record's replacer
            continue
        # A draft another record replaces: its replacement's release supersedes it. Only from a plan that stands, whose writes name the
        # replacer.
        replaced = [rid for rid in in_set(ctx) if rid in plan['skipped']] if not plan['refused'] else []
        for rid in replaced:
            set_record(ctx, rid)['state'] = 'replaced'
            hand_scope(ctx, rid, next((w['by'] for w in plan['writes'] if w['write'] == 'draft' and w['id'] == rid), None))
            ctx.log('record-replaced', record=rid)
        if replaced:
            continue
        r['submitted'] = ids
        return {'ids': ids, 'writes': plan['writes'], 'refused': [row['reason'] for row in stands], 'edited': edited}


def scoped_records(ctx: Context) -> list[str]:
    """The revised records whose Decision text changed: only these get the scoped passes (r24-q102)."""
    return [rec['id'] for rec in ctx.round['set'] if rec['state'] == 'revised' and rec.get('decisionChanged', True)]


def decision_text(text: str) -> str | None:
    body = markdown_section(text, 'Decision')
    return ' '.join(body.split()) if body is not None else None


def staged_text(ctx: Context, rid: str) -> str | None:
    """The record's text as Board check corrected it, staged for Go's inputs (the release writes it); None when none is staged."""
    path = (ctx.round.get('staged') or {}).get(rid)
    if not path:
        return None
    try:
        return Path(path).read_text(encoding='utf-8')
    except OSError as error:
        fail(f'{rid}: the staged record text {path} is gone ({error}); report Board check again')


def decision_changed(ctx: Context, rid: str, path: str) -> bool:
    """Whether a corrected record's Decision differs from the record's as it stands (a staged text first); anything unreadable counts as changed."""
    staged = staged_text(ctx, rid)
    raw = {} if staged is not None else ctx.board.json('show', rid, '--json', '--field', 'description')
    before = decision_text(staged if staged is not None else (raw.get(rid) or {}).get('description') or '')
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
    (r.get('staged') or {}).pop(rid, None)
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


def apply_changes(ctx: Context, raw, where: str, every: bool, scope: list[str] | None = None, stage: bool = False) -> str | None:
    """Per record `unchanged`, or {change, reach, why, touches, file?}: contained (with `why` no other ruling moves)
    either keeps the record revised (touches own: the model's own rationale or evidence; `file` is the corrected
    record text, which `board ruling record` writes, or with `stage` (Board check, which writes nothing) Go's inputs carry to the
    release) or drops it (touches decision); spreads stops the run. Returns 'closed' when the run stops."""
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
            path = Path(ctx.board.repo or '.') / value['file'].strip()
            if stage:  # a copy in the store: what the go approves cannot change under it
                try:
                    text = path.read_text(encoding='utf-8')
                except (OSError, UnicodeDecodeError) as error:
                    fail(f"{where}.{rid}: cannot read {value['file']} ({error}); fix the file and report again")
                copy = ctx.store.dir / f"{ctx.round['id']}-{rid}-staged.md"
                copy.write_text(text, encoding='utf-8')
                ctx.round.setdefault('staged', {})[rid] = str(copy)
                continue
            result = ctx.board.run('ruling', 'record', rid, '--body-file', value['file'].strip())
            if result.returncode != 0:
                fail(f"{where}.{rid}: `agents board ruling record {rid} --body-file {value['file']}` exited {result.returncode}: "
                     + (result.stderr.strip() or result.stdout.strip()) + '; fix the file and report again')
            (ctx.round.get('staged') or {}).pop(rid, None)  # the text written now holds the staged correction (it was read through it)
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
