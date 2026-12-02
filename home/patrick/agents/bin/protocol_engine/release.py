"""Release: the Go, Owners, Release and Closed steps and the `release` protocol."""
from __future__ import annotations

import hashlib
import itertools
import json
import re
import subprocess
from pathlib import Path

from .base import ProtocolError, env, lines, markdown_section, utcnow
from . import schema, words
from .boards import statuses
from .engine import Context, PROTOCOLS, Protocol, Step, fail
from .told import first_time, report_hint
from .record import refresh_board, releasable
from .release_files import is_released, release_files_enter
from .away import away_guard
from .release_set import (
    board_plan, recheck_accept, recheck_text, release_args, release_label, set_record, settle_submission, staged_text, start_release, stop
)
from .release_checks import (
    board_check_accept, board_check_enter, board_check_text, own_rulings_accept, own_rulings_text, scoped_accept,
    scoped_enter, scoped_text
)


def give_go(ctx: Context, stamp: dict) -> str:
    """The go, with each submitted record's state as approved (its text digest and sets), which Go's inputs carry: a rerun refuses a
    record edited since, and the release goes back to Go."""
    origin = stamp['origin']
    ctx.round['go'] = {'origin': origin, 'at': utcnow(), **({'quote': stamp['quote']} if 'quote' in stamp else {})}
    if ctx.board is not None and (ids := ctx.round['submitted']):
        rows = ctx.board.json('show', *ids, '--json', '--field', 'description', '--field', 'metadata')
        ctx.round['approved'] = {rid: {'text': hashlib.sha256(((rows.get(rid) or {}).get('description') or '').strip().encode()).hexdigest(),
                                       **{key: json.loads(((rows.get(rid) or {}).get('metadata') or {}).get(key) or '[]') for key in ('replaces', 'answers')}}
                                 for rid in ids}
    ctx.log('go', origin=origin)
    return 'owners'


def go_again(ctx: Context, edited: list[str]) -> str:
    """A record edited after the go: the go no longer covers it, so the release asks for it again."""
    r = ctx.round
    r['go'] = r['stamp'] = r['approved'] = None
    ctx.messages.append(words.go_again(edited))
    ctx.log('go-lapsed', reasons=edited)
    return 'go'


def go_enter(ctx: Context) -> str | None:
    """The person's go (r3-q7, r4-q16): a typed or pressed /release-round, a plain ask, never a question. The release runs on
    from here with no question open: what needs the person has left the set for a round."""
    r = ctx.round
    if not settle_submission(ctx)['ids']:
        return stop(ctx, words.EMPTY_SET, [])
    if r['go']:
        return 'owners'
    if r['stamp']:
        return give_go(ctx, r['stamp'])
    return None


def go_text(ctx: Context) -> str:
    return words.go_text(ctx.round['id'], ctx.console, ctx.skill_prefix)


def go_accept(ctx: Context, report: dict) -> str:
    if ctx.away:
        away_guard(ctx)
    fail(words.go_waits(ctx.round['id'], ctx.console, ctx.skill_prefix))


def anchors_of(text: str) -> set[str]:
    """GitHub heading slugs (lowercase; punctuation but hyphens and spaces dropped; spaces to hyphens; repeats get
    -1, -2) outside code fences, plus explicit `<a id=…>` and `{#…}` anchors. Mirrors the validator's heading_anchors."""
    found, seen, fenced = set(), {}, False
    for line in text.splitlines():
        if re.match(r'\s*(```|~~~)', line):
            fenced = not fenced
            continue
        if fenced:
            continue
        found.update(re.findall(r'<a\s+(?:id|name)=["\']([^"\']+)["\']', line))
        found.update(re.findall(r'\{#([\w-]+)\}', line))
        heading = re.match(r'#{1,6}\s+(.+?)\s*#*\s*$', line)
        if heading:
            title = re.sub(r'\s*\{#[\w-]+\}\s*$', '', heading.group(1))
            slug = re.sub(r'[^\w\- ]', '', title.strip().lower()).replace(' ', '-')
            count = seen.get(slug, 0)
            seen[slug] = count + 1
            found.add(slug if not count else f'{slug}-{count}')
    return found


def owner_root(ctx: Context) -> str:
    """Where a repo-relative owner path starts: the board's repository root, else (record files) the directory the release
    started in."""
    return ctx.board.repo if ctx.board else ctx.round['cwd']


def owner_path(ctx: Context, written: str) -> Path:
    """Repo-relative paths resolve from the owner root; absolute and ~ or $HOME paths as written."""
    home = env().get('HOME') or str(Path.home())
    if written.startswith('$HOME/') or written == '$HOME':
        written = home + written[5:]
    elif written.startswith('~/') or written == '~':
        written = home + written[1:]
    path = Path(written)
    return path if path.is_absolute() else Path(owner_root(ctx)) / path


def git_ignored(ctx: Context, shown: str) -> bool:
    """Whether git ignores a repository-relative owner path (an installed `~`/`$HOME` or absolute path is not checked).
    Without git, or outside a git repository, nothing is ignored: the check is skipped."""
    if shown.startswith(('~', '$HOME', '/')):
        return False
    try:
        return subprocess.run(['git', 'check-ignore', '-q', '--', shown], cwd=owner_root(ctx), capture_output=True).returncode == 0
    except OSError:
        return False


def record_text(ctx: Context, rid: str) -> str:
    """The record's text: Board check's staged correction, else the board's description, or the record file."""
    if ctx.board is None:
        return Path(set_record(ctx, rid)['file']).read_text(encoding='utf-8', errors='replace')
    staged = staged_text(ctx, rid)
    if staged is not None:
        return staged
    return (ctx.board.json('show', rid, '--json', '--field', 'description').get(rid) or {}).get('description') or ''


def rule_owner_text(description: str) -> str:
    return markdown_section(description or '', 'Rule owner') or ''


def memory_section(name: str) -> str:
    """A `##` section of project-memory.md, read from the installed file. Durable owners says where each kind of rule is
    written, Closure what a doc write owes (r20-q72)."""
    path = Path(env().get('HOME') or str(Path.home())) / '.agents' / 'skills' / 'shared' / 'project-memory.md'
    try:
        body = markdown_section(path.read_text(encoding='utf-8'), name)
    except OSError:
        body = None
    if body is None or not body.strip():
        return words.memory_missing(name, path)
    return words.memory_heading(name, body)


def owners_text(ctx: Context) -> str:
    ids = ctx.round['submitted']
    return lines(
        words.owners_intro(ctx.round['id'], ctx.board is None),
        lines(memory_section('Durable owners'), memory_section('Closure')) if first_time(ctx, 'owners') else '',
        *(words.set_row(set_record(ctx, rid)) for rid in ids),
        report_hint(ctx, 'owners', words.owners_example((ids or ['<id>'])[0])),
    )


def owners_accept(ctx: Context, report: dict) -> str:
    schema.require(schema.Owners, report)
    owners = report['owners']
    found = settle_submission(ctx)
    current = found['ids']
    if not current:
        return stop(ctx, words.EMPTY_SET, [])
    if found['edited']:
        return go_again(ctx, found['edited'])
    problems = [f'no owners for {rid}' for rid in current if not owners.get(rid)]
    problems += [f'{rid} is not in the set' for rid in owners if rid not in current]
    written, pending = {}, {}
    for rid, entries in owners.items():
        for index, entry in enumerate(entries if isinstance(entries, list) else [None]):
            where = f'owners.{rid}[{index}]'
            kind = next(iter(entry), None) if isinstance(entry, dict) and len(entry) == 1 else None
            body = entry.get(kind) if kind else None
            if kind == 'written' and isinstance(body, dict) and not schema.problems(schema.WrittenOwner, body):
                written.setdefault(rid, []).append((body['path'].strip(), (body.get('anchor') or '').lstrip('#')))
            elif kind == 'none' and isinstance(body, dict) and not schema.problems(schema.NoOwner, body):
                pass
            elif kind == 'pending' and isinstance(body, dict) and not schema.problems(schema.PendingOwner, body):
                pending.setdefault(body['item'].strip(), []).append(rid)
            else:
                problems.append(f'{where}: one of {{"written": {{"path", "anchor"?}}}}, {{"none": {{"reason"}}}}, '
                                '{"pending": {"item"}}')
    if problems:
        fail('owner writes: ' + '; '.join(problems))
    for rid, paths in written.items():
        for shown, anchor in paths:
            path = owner_path(ctx, shown)
            resolved = path.resolve()
            if not resolved.is_file():  # the installed state: a rendered, linked file counts as it reads
                problems.append(f'{rid}: {shown} does not exist ({path})')
            elif git_ignored(ctx, shown):
                problems.append(f'{rid}: {shown} is ignored by git (e.g. .scratch): write the rule into a tracked or trackable owner')
            elif anchor and resolved.suffix.lower() not in ('.md', '.markdown'):
                problems.append(f'{rid}: {shown}#{anchor}: anchors name Markdown headings; name the section in words')
            elif anchor and anchor not in (found := anchors_of(resolved.read_text(encoding='utf-8', errors='replace'))):
                problems.append(f'{rid}: {shown} has no heading or anchor #{anchor}' if found else
                                f'{rid}: {shown} has no headings: give the path without an anchor')
    if pending and ctx.board is None:
        problems.append('pending items need a board: ' + ', '.join(f'{item} ({", ".join(rids)})' for item, rids in pending.items())
                        + '; write the owner now, or give none {reason}')
    elif pending:
        try:
            found = ctx.board.json('show', *pending, '--json', '--field', 'status')
        except ProtocolError as error:
            found = {}
            problems.append(f"pending items: {error}")
        problems += [f"{', '.join(rids)}: pending item {item} is {(found.get(item) or {}).get('status')}, not open"
                     for item, rids in pending.items() if item in found and found[item].get('status') == 'closed']
    if written:
        texts = {rid: record_text(ctx, rid) for rid in written}
        for rid, paths in written.items():
            section = rule_owner_text(texts[rid])
            problems += [f'{rid}: its ## Rule owner does not name {shown}; fix the record text and run '
                         + (f'`agents board ruling record {rid} --body-file <file>`' if ctx.board else f'edit {set_record(ctx, rid)["file"]}')
                         + ' (it voids the go and asks it again)'
                         for shown, _ in paths if shown not in section]
    if problems:
        fail('owner writes: ' + '; '.join(problems))
    ctx.round['owners'] = owners
    ctx.log('owners-checked', written=sum(len(paths) for paths in written.values()), pending=sorted(pending))
    return 'release'


def release_enter(ctx: Context) -> str | None:
    """Runs board ruling release with Go's inputs when the board's plan has writes left, then asks the board again: the release is done
    when its dry run has nothing left to write and refuses nothing (r4-q19: a rerun after a stop finishes from the board, with the same
    inputs). A record edited after the go sends the release back to Go. The report names what the board wrote: the records in force,
    the `supersedes` edges and the closed questions, read from the board. Record files: their Released block is appended instead."""
    r = ctx.round
    if ctx.board is None:
        return release_files_enter(ctx)
    found = settle_submission(ctx)  # from the current state and the board's plan: a resumed release submits what a fresh one would
    ids = found['ids']
    if not ids:
        return stop(ctx, words.EMPTY_SET, [])
    if found['edited']:
        return go_again(ctx, found['edited'])
    if found['refused']:  # the release would refuse the whole set: nothing is written until it is settled on the board
        ctx.messages.append(words.board_refusals(found['refused']))
        return None
    if found['writes']:
        argv = release_args(ctx, ids)
        result = ctx.board.run(*argv)
        ctx.log('board-release', records=ids, closes=sorted({w['id'] for w in found['writes'] if w['write'] == 'close'}), exit=result.returncode)
        if result.returncode != 0:
            ctx.messages.append(words.board_exited(argv, result.returncode, result.stderr.strip() or result.stdout.strip()))
    try:  # the writes above stand: a failing read leaves the step to rerun
        left = board_plan(ctx, ids)
        rows = ctx.board.json('show', *ids, '--json', '--field', 'status', '--field', 'metadata')
        sets = {rid: {key: json.loads(((rows.get(rid) or {}).get('metadata') or {}).get(key) or '[]') for key in ('replaces', 'answers')} for rid in ids}
        olds = list(dict.fromkeys(old for one in sets.values() for old in one['replaces']))
        old_rows = ctx.board.json('show', *olds, '--json', '--field', 'dependencies') if olds else {}
        answered = list(dict.fromkeys(q for one in sets.values() for q in one['answers']))
        after = statuses(ctx, answered)
    except ProtocolError as error:
        ctx.messages.append(words.statuses_unavailable(error))
        return None
    for rid in ids:
        if (rows.get(rid) or {}).get('status') == 'in_force':
            set_record(ctx, rid)['state'] = 'released'
    superseded = [{'old': old, 'new': rid} for rid in ids for old in sets[rid]['replaces']
                  if any(dep.get('issue_id') == old and dep.get('depends_on_id') == rid and dep.get('type') == 'supersedes'
                         for dep in (old_rows.get(old) or {}).get('dependencies') or [])]
    r['outcome'] = {'closed': [q for q in answered if after[q] == 'closed'], 'open': [q for q in answered if after[q] != 'closed'],
                    'by': {q: [rid for rid in ids if q in sets[rid]['answers']] for q in answered}, 'superseded': superseded}
    if left['writes'] or left['refused']:
        ctx.messages.append(words.RELEASE_UNFINISHED)
        return None
    for pair in superseded:
        ctx.log('superseded', old=pair['old'], new=pair['new'])
    ctx.log('release-done', records=ids, closed=r['outcome']['closed'])
    return 'closed'


def abandon_split(ctx: Context) -> tuple[list[str], list[str]]:
    """(released, left) among the records the release submitted: a board's `in_force` status, a record file's Released block."""
    ids = ctx.round.get('submitted') or []  # an older version's open release has none: it takes only abandon (r62-q151)
    try:  # abandon finishes either way: an unreadable status is named and the plain text follows
        if ctx.board is None:
            done = {rid: is_released(Path(set_record(ctx, rid)['file']).read_text(encoding='utf-8')) for rid in ids}
        else:
            done = {rid: status == 'in_force' for rid, status in statuses(ctx, ids).items()}
    except (ProtocolError, OSError) as error:
        ctx.messages.append(words.abandon_unread(error))
        return [], ids
    return [rid for rid in ids if done[rid]], [rid for rid in ids if not done[rid]]


def release_text(ctx: Context) -> str:
    return words.release_waiting(ctx.round['id'])


def release_step_accept(ctx: Context, report: dict) -> str:
    return 'release'


def release_closed_enter(ctx: Context) -> None:
    """A release that ran to its close settles what it did to the records: a released one is clear of any drop reason; a
    dropped one, and each record a stop held back, gets one (the next round's Stage shows it, a bare release leaves the record
    out until a round records it again or a release releases it). An abandoned release gets here never."""
    r = ctx.round
    r['pending'], r['batch'] = None, None
    reasons = ctx.state.setdefault('dropReasons', {}) if ctx.board else {}  # the default set of record files is read from the files
    stopped = r.get('stopped') or {'reason': None, 'ids': []}
    for rec in r['set']:
        if rec['state'] == 'released':
            reasons.pop(rec['id'], None)
        elif rec['state'] == 'dropped' or rec['id'] in stopped['ids']:
            reasons[rec['id']] = rec['reason'] if rec['state'] == 'dropped' else stopped['reason']
    if ctx.board:
        refresh_board(ctx)
    ctx.log('closed', protocol='release', released=[rec['id'] for rec in r['set'] if rec['state'] == 'released'])


def release_closed_text(ctx: Context) -> str:
    r = ctx.round
    board = words.board_line(ctx.board_read.counts if ctx.board_read else None, ctx.board is not None)
    if r['stopped']:
        return words.release_closed_stopped(r['id'], r['stopped']['reason'], r['stopped']['ids'], board, ctx.board is not None, releasable(ctx))
    return words.release_closed(r, board, releasable(ctx)) if ctx.board else words.release_files_closed(r)


ID_WORD = re.compile(r'^[A-Za-z][\w]*-[\w.]+$')


def named_ids(text: str | None) -> list[str]:
    parts = (word for word in re.split(r'[,\s]+', str(text or '')) if word)  # `fx-a, fx-b` and `fx-a,fx-b` name two ids
    return list(itertools.takewhile(ID_WORD.match, parts))


def stamp_release(ctx: Context, origin: str, args: str = '', quote: str | None = None) -> str:
    """A /release-round the person typed or pressed (r4-q16, press: user 2026-10-31): the go for the open release, or for the
    release it starts, kept as the stamp until the Go step takes it; ordinary drops and corrections do not lapse it. Leading
    id-shaped words after the command name the set; the rest is the skill's focus."""
    if origin not in ('composer', 'bridge', 'press', 'model-reported'):
        fail(f'release-round: only the person gives the go (origin composer, bridge, press or, without a console, model-reported), not {origin}')
    if origin == 'model-reported' and not (quote or '').strip():
        fail("release-round: origin model-reported needs `quote`, the user's exact words")
    ids = named_ids(args)
    if origin == 'model-reported':  # the quote is the user's word, the args the model's: the quote names the set
        quoted = re.match(r'\s*[/$]release-round(?=\s|$)(.*)', quote, re.S)
        if not quoted:
            fail("release-round: origin model-reported needs a `quote` beginning with the user's typed $release-round or /release-round (the ids after it), not other words")
        quoted_ids = named_ids(quoted.group(1))
        if ids and sorted(ids) != sorted(quoted_ids):
            fail(f"release-round: args name {', '.join(ids)} but the quoted words name {', '.join(quoted_ids) or 'no ids'}")
        ids = quoted_ids
    r = ctx.round
    if r and r['step'] != 'closed' and r['protocol'] != 'release':
        fail(f"round {r['id']} is open at {r['step']}: the release starts once it closes")
    if not r or r['step'] == 'closed':
        start_release(ctx, ids)
        r = ctx.round
    elif ids and sorted(ids) != sorted(rec['id'] for rec in r['set']):
        fail(f"release {r['id']} is open on {', '.join(rec['id'] for rec in r['set'])}: finish it, or `protocol abandon`, "
             'before releasing other ids')
    if r['go']:
        return words.release_has_go(r['id'])
    r['stamp'] = {'origin': origin, 'at': utcnow(), **({'quote': quote.strip()} if origin == 'model-reported' else {})}
    ctx.log('stamped', origin=origin)
    if r['step'] == 'go':
        ctx.go('go')
    return words.release_stamped(r['id'])


RELEASE = Protocol('release', [
    Step('recheck', recheck_text, recheck_accept),
    Step('board-check', board_check_text, board_check_accept, board_check_enter),
    Step('own-rulings', own_rulings_text, own_rulings_accept),
    Step('scoped', scoped_text, scoped_accept, scoped_enter),
    Step('go', go_text, go_accept, go_enter),
    Step('owners', owners_text, owners_accept),
    Step('release', release_text, release_step_accept, release_enter),
    Step('closed', release_closed_text, None, release_closed_enter),
])
PROTOCOLS['release'] = RELEASE
