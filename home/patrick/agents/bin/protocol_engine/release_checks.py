"""Release: the Board-check, Own-rulings and Scoped steps."""
from __future__ import annotations

import copy
import tempfile
from pathlib import Path

from .base import REVISES, SCOPED_PASSES, lines
from . import schema, words
from .boards import statuses
from .engine import Context, fail
from .questions import disclosure_error
from .told import report_hint
from .release_set import HIT_CLASSES, apply_changes, drop, in_set, scoped_records, set_record, set_rows, settle_submission, stop


def board_check_enter(ctx: Context) -> str | None:
    """Record files have no board: the step is skipped, said in one line."""
    if ctx.board is None:
        ctx.messages.append(words.BOARD_CHECK_SKIPPED)
        return 'own-rulings'
    return None


def board_check_text(ctx: Context) -> str:
    return lines(
        words.board_check_intro(ctx.round['id']),
        *(words.hit_class_row(name, meaning) for name, meaning in HIT_CLASSES.items()),
        *set_rows(ctx),
        *(words.prefilled(rid, settled) for rid, settled in settled_in_set(ctx).items()),
        *(words.not_closed(rid, items) for rid, items in settled_split(ctx)[1].items()),
        words.BOARD_CHECK_NAMES,
        report_hint(ctx, 'board-check', words.board_check_example((in_set(ctx) or ['<id>'])[0], HIT_CLASSES)),
    )


def settled_split(ctx: Context) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """The set's rule records and the board items their questions settled (recorded in this session's state): (the ones
    still open questions, which the release closes as answered; the others, named with their status and left alone: a
    decided record or a question closed meanwhile is no open question to close)."""
    recorded = ctx.state.get('settles') or {}
    mine = {rid: recorded[rid] for rid in in_set(ctx) if recorded.get(rid)}
    status = statuses(ctx, [item for items in mine.values() for item in items]) if mine else {}
    keep = {rid: [item for item in items if status.get(item) == 'open'] for rid, items in mine.items()}
    skip = {rid: [f"{item} ({status.get(item) or 'unknown'})" for item in items if status.get(item) != 'open'] for rid, items in mine.items()}
    return {rid: items for rid, items in keep.items() if items}, {rid: items for rid, items in skip.items() if items}


def settled_in_set(ctx: Context) -> dict[str, list[str]]:
    return settled_split(ctx)[0]


def prefill_settled(ctx: Context, checks: dict, closes: dict) -> tuple[dict, dict]:
    """Adds, for each settled item of a rule record in the set, the answers row `answered: close` and the close by that
    record, so `board ruling release --closes` closes it. The report's own rows and closes stay."""
    checks, closes = copy.deepcopy(checks), copy.deepcopy(closes)
    for rid, settled in settled_in_set(ctx).items():
        classes = checks.get(rid)
        if not isinstance(classes, dict):
            continue  # the shape check names it
        rows = classes.get('answers')
        rows = [] if rows in (None, 'none') else rows
        if not isinstance(rows, list):
            continue
        for item in settled:
            if not any(isinstance(row, dict) and row.get('item') == item for row in rows):
                rows.append({'item': item, 'action': 'answered: close'})
            if isinstance(closes.get(item), list):
                closes[item] = list(dict.fromkeys([*closes[item], rid]))
            elif item not in closes:
                closes[item] = [rid]
        classes['answers'] = rows
    return checks, closes


def hit_items(checks: dict, rid: str, name: str) -> set[str]:
    rows = checks[rid][name]
    return set() if rows == 'none' else {row['item'] for row in rows}


def board_check_accept(ctx: Context, report: dict) -> str:
    r = ctx.round
    schema.require(schema.BoardCheck, report, 'checks')
    checks = report['checks']
    if isinstance(report.get('closes') or {}, dict):
        checks, merged = prefill_settled(ctx, checks, report.get('closes') or {})
        report = {**report, 'closes': merged}
    current = in_set(ctx)
    problems = [f'no board check for {rid}' for rid in current if rid not in checks]
    problems += [f'{rid} is not in the set' for rid in checks if rid not in current]
    for rid, classes in checks.items():
        if not isinstance(classes, dict):
            problems.append(f'checks.{rid}: map each hit class to "none" or rows')
            continue
        problems += [f'checks.{rid}: no `{name}` entry ("none" allowed)' for name in HIT_CLASSES if name not in classes]
        problems += [f'checks.{rid}: unknown hit class {name}' for name in classes if name not in HIT_CLASSES]
        for name, rows in classes.items():
            if rows != 'none' and not (isinstance(rows, list) and rows and all(
                    isinstance(row, dict) and not schema.problems(schema.HitRow, row) for row in rows)):
                problems.append(f'checks.{rid}.{name}: "none" or rows {{"item", "action"}}')
    if problems:
        fail('board check: ' + '; '.join(problems))
    supersedes = report.get('supersedes') or []
    closes = report.get('closes') or {}
    schema.require_all(schema.BoardCheck, report, 'supersedes', 'closes')
    for index, sup in enumerate(supersedes):
        if not isinstance(sup, dict) or schema.problems(schema.Supersede, sup):
            problems.append(f'supersedes[{index}]: {{"old", "new"}}')
        elif extra := sorted(set(sup) - {'old', 'new'}):  # an earlier form's `partial`: a ruling is superseded whole now
            problems.append(f"supersedes[{index}]: takes only old and new, not {', '.join(extra)}: " + words.WHOLE_SUPERSEDE)
        elif sup['new'] not in current:
            problems.append(f"supersedes[{index}]: {sup['new']} is not in the set")
        elif sup['old'] not in hit_items(checks, sup['new'], 'revises'):
            problems.append(f"supersedes[{index}]: {sup['old']} is no `revises` hit of {sup['new']}")
    for question, recs in closes.items():
        if not isinstance(recs, list) or not recs or not all(isinstance(x, str) for x in recs):
            problems.append(f'closes.{question}: the records answering it, as a list')
        elif [x for x in recs if x not in current]:
            problems.append(f"closes.{question}: not in the set: {', '.join(x for x in recs if x not in current)}")
        elif [x for x in recs if question not in hit_items(checks, x, 'answers')]:
            problems.append(f"closes.{question}: no `answers` hit of {', '.join(x for x in recs if question not in hit_items(checks, x, 'answers'))}")
    if problems:
        fail('board check: ' + '; '.join(problems))
    r['checks'] = checks
    r['supersedes'] = [{'old': sup['old'], 'new': sup['new']} for sup in supersedes]
    r['closes'] = {question: list(dict.fromkeys(recs)) for question, recs in closes.items()}
    ctx.log('board-checked', supersedes=len(supersedes), closes=sorted(closes))
    stopped = apply_changes(ctx, report.get('changed') or {}, 'changed', every=False)
    if stopped:
        return stopped
    for rid in in_set(ctx):  # decide.md: an open question its premise rests on holds the record
        waiting = sorted(hit_items(checks, rid, 'premise'))
        if waiting:
            drop(ctx, rid, words.premise_waits(waiting))
    record_replaces(ctx)
    found = settle_submission(ctx)  # a record the board refuses leaves before its own rulings are asked; Go, Owners and Release settle it again
    if found['refused']:  # a close the board refuses: the report can still change
        fail('board check: ' + words.board_refusals(found['refused']))
    if not in_set(ctx):
        return stop(ctx, words.EMPTY_SET, [])
    return 'own-rulings'


def record_replaces(ctx: Context) -> None:
    """A supersede the check finds is a replacement by the new record (decide.md Round 8): the record is recorded again with `--replaces`
    naming what it already replaces and the new olds, so the board judges each and writes its revision link. A decided old is superseded
    there and then (a record of the set so replaced leaves it, `replaced`); one in force or planned is superseded at the release. A record
    that links them all already is done (a rerun). A refusal fails the report, which can still change."""
    olds: dict[str, list[str]] = {}
    for sup in ctx.round['supersedes']:  # the rows of records still in the set (drop removes the others)
        olds.setdefault(sup['new'], []).append(sup['old'])
    if not olds:
        return
    rows = ctx.board.json('show', *olds, '--json', '--field', 'description', '--field', 'dependencies')
    before = statuses(ctx, [old for named in olds.values() for old in named])
    for rid, named in olds.items():
        row = rows.get(rid) or {}
        linked = [dep['depends_on_id'] for dep in row.get('dependencies') or [] if dep.get('issue_id') == rid and dep.get('type') == REVISES]
        if set(named) <= set(linked):
            continue
        replaces = ','.join(dict.fromkeys([*linked, *named]))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / f'{rid}.md'
            path.write_text(row.get('description') or '', encoding='utf-8')
            result = ctx.board.run('ruling', 'record', rid, str(path), '--replaces', replaces)
        if result.returncode != 0:
            fail(f"board check: supersedes of {rid}: `agents board ruling record {rid} <its record> --replaces {replaces}` exited "
                 f"{result.returncode}: " + (result.stderr.strip() or result.stdout.strip()))
        ctx.log('replaces-recorded', record=rid, replaces=named)
        for old, status in statuses(ctx, named).items():
            if before[old] == 'decided' and status == 'closed':  # a draft, superseded at the record
                ctx.round['superseded'].append({'old': old, 'new': rid, 'done': True})
                ctx.log('superseded', old=old, new=rid)
                if old in in_set(ctx):
                    set_record(ctx, old)['state'] = 'replaced'


def session_rulings(ctx: Context) -> dict[str, dict]:
    """The set's records this session recorded as retired points (r3-q18): its disclosed, entailed rulings, listed with the own
    rulings without a report."""
    kept = ctx.state.get('sessionRulings') or {}
    return {rid: kept[rid] for rid in in_set(ctx) if rid in kept}


def own_rulings_text(ctx: Context) -> str:
    return lines(
        words.own_rulings_intro(ctx.round['id']),
        *set_rows(ctx),
        *(words.session_ruling_row(rid) for rid in session_rulings(ctx)),
        report_hint(ctx, 'own-rulings', words.own_rulings_example((in_set(ctx) or ['<id>'])[0])),
    )


def own_rulings_accept(ctx: Context, report: dict) -> str:
    schema.require(schema.OwnRulings, report)
    rulings = report['rulings']
    current = in_set(ctx)
    for index, ruling in enumerate(rulings):
        if not isinstance(ruling, dict) or ruling.get('record') not in current:
            fail(f'rulings[{index}]: `record` names a record of the set')
        error = disclosure_error(ruling, f'rulings[{index}]', schema.OwnRuling)
        if error:
            fail(error)
    listed = {x['record'] for x in rulings}
    rulings = [*rulings, *(x for rid, x in session_rulings(ctx).items() if rid not in listed)]
    ctx.round['rulings'] = rulings
    unsure = [x for x in rulings if not x['sure']]
    ctx.log('own-rulings', rulings=len(rulings), unsure=len(unsure))
    for rid in dict.fromkeys(x['record'] for x in unsure):  # a ruling of mine the user may rule on goes to a round (nixes-8pl6d)
        drop(ctx, rid, words.drop_unsure(next(x['ruling'] for x in unsure if x['record'] == rid)))
    return stop(ctx, words.EMPTY_SET, []) if not in_set(ctx) else 'scoped'


def scoped_args(ctx: Context) -> str:
    return ' '.join(scoped_records(ctx))


def scoped_enter(ctx: Context) -> str | None:
    """The scoped step-back, then ground, on the revised records (r8-q36), once per release: the pending pass waits for
    its report; without revised records, or once both ran, the go follows."""
    r = ctx.round
    done = r.setdefault('scoped', {'done': []})['done']
    command = next((one for one in SCOPED_PASSES if one not in done), None)
    if command is None or not scoped_records(ctx):
        ctx.set_pending(None)
        return 'go'
    args = scoped_args(ctx)
    if (r['pending'] or {}).get('command') != command or r['pending'].get('args') != args:
        ctx.set_pending(command, args)
    return None


def scoped_text(ctx: Context) -> str:
    r = ctx.round
    pending = r['pending'] or {}
    command, args = pending.get('command'), pending.get('args')
    if not ctx.codex:
        return words.HAND_OVER
    return lines(words.scoped_text(r['id'], command, args, True),
                 report_hint(ctx, 'scoped', words.scoped_example(command, scoped_records(ctx)[:1])))


def start_scope(ctx: Context, report: dict) -> dict:
    schema.require(schema.Scope, report)
    r = ctx.round
    if not r:
        return {'covers': [], 'text': ''}
    pending = r.get('pending') or {}
    if r.get('protocol') != 'release' or r.get('step') != 'scoped' or pending.get('command') != report['command']:
        return {'covers': [], 'text': ''}
    if report.get('pending') != pending.get('id'):
        return {'covers': [], 'text': ''}
    records = scoped_records(ctx)
    command, args = pending['command'], pending.get('args') or ''
    text = words.scoped_text(r['id'], command, args, False)
    text += '\n' + report_hint(ctx, 'scoped', words.scoped_example(command, records[:1]))
    return {'covers': records, 'text': text}


def scoped_accept(ctx: Context, report: dict) -> str:
    r = ctx.round
    pending = r['pending'] or {}
    command = report.get('pass')
    if command != pending.get('command'):
        fail(f"`pass` is {pending.get('command')}, the scoped pass waiting; the other follows its report")
    if not ctx.codex:  # Codex has no console to observe its runs
        if command not in r['observed']:
            fail(words.no_run(command, pending))
        if r['observed'][command].get('pending') != pending.get('id'):
            fail(f"/{command} ran without the revised records as its argument (`{pending.get('args')}`)")
    origin = (r['observed'].get(command) or {}).get('origin', 'model')
    raw = report.get('records')
    ids = scoped_records(ctx)
    changed = [rid for rid, value in raw.items() if value != 'unchanged'] if isinstance(raw, dict) else []
    ctx.log('pass', command=command, changes=len(changed), questions=changed, added=[], origin=origin,
            summary=report.get('summary'), scope='release', records=ids,
            kind='scoped', scoped=ids)  # queued: a refusal drops it
    stopped = apply_changes(ctx, raw, 'records', every=True, scope=ids)
    r['observed'].pop(command, None)
    r['scoped']['done'].append(command)  # once per release: a later revision does not re-arm the pair
    r['pending'] = None
    return stopped or 'scoped'
