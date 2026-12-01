#!/usr/bin/env python3
"""Behaviour tests of bin/scratch and board-migrate's scripts (rewrite-scratch-paths, move-scratch-records, convert-design-checkpoints).

    python3 -B bin/test-scratch.py </dev/null [--only a,b] [--scratch <path to a copy of scratch>]

Everything runs in temp folders (HOME, XDG_STATE_HOME, the session registry and a fake board are all temp); the
session variables of the running agent are removed from every child. --scratch runs the suite against a mutated
copy (the break checks); scratch imports session_registry.py from beside itself, so the suite runs the copy from a
temp folder of its own with this checkout's session_registry.py.
"""
from __future__ import annotations

import argparse
import atexit
import contextlib
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from importlib import machinery, util
from pathlib import Path

HERE = Path(__file__).resolve().parent


def session_environment() -> tuple[str, ...]:
    """The session variables the board owns (board.SESSION_ENVIRONMENT): every child of the suite is scrubbed of all of them."""
    loader = machinery.SourceFileLoader('board_session_environment', str(HERE / 'board'))
    module = util.module_from_spec(util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module.SESSION_ENVIRONMENT


SESSION_ENVIRONMENT = session_environment()
parser = argparse.ArgumentParser()
parser.add_argument('--only', default='')
parser.add_argument('--scratch', default=str(HERE / 'scratch'))
OPTIONS = parser.parse_args()
SCRATCH = OPTIONS.scratch
if Path(SCRATCH).resolve().parent != HERE:  # a standalone copy: staged with the registry module it imports, in a folder of its own
    STAGED = Path(tempfile.mkdtemp(prefix='test-scratch.copy.'))
    atexit.register(shutil.rmtree, STAGED, True)
    shutil.copy(SCRATCH, STAGED / 'scratch')
    shutil.copy(HERE / 'session_registry.py', STAGED)
    SCRATCH = str(STAGED / 'scratch')
SESSION_ID = 'sess-0001-abcd1234'
ACTOR = 'abcd1234'
DAY = 86400
# A wait ends on its condition; this deadline only ends a hang, so it is sized for a loaded machine (full checks run suites in parallel).
HANG_GUARD = 120

FAKE_BOARD = '''#!{python}
import json, os, sys
items = dict(line.split() for line in open(os.environ['FAKE_BOARD_ITEMS']).read().splitlines() if line.strip())
args = sys.argv[1:]
if os.environ.get('FAKE_BOARD_LOG'):
    open(os.environ['FAKE_BOARD_LOG'], 'a').write(os.getcwd() + ' ' + ' '.join(args) + '\\n')
if os.environ.get('FAKE_BOARD_FAIL'):
    sys.exit(1)
if args[:1] == ['show']:
    full = next((i for i in (args[1], 't-' + args[1]) if i in items), None)
    if full is None:
        print('board: unknown ' + args[1], file=sys.stderr)
        sys.exit(1)
    print(json.dumps({{full: {{'status': items[full]}}}}))
elif args[:2] == ['bd', 'list']:
    print(json.dumps([{{'id': i}} for i, s in items.items() if s == 'closed']))
else:
    sys.exit(2)
'''


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def backdate(path, days: float, clock: float | None = None) -> None:
    """Make the path and everything below it (symlinks as links) last written `days` before `clock` (default: now).
    ctime cannot be set: tests that need idle data run scratch on a clock `skew` days ahead (SCRATCH_NOW)."""
    moment = (time.time() if clock is None else clock) - days * DAY
    for top, dirs, files in os.walk(path, followlinks=False):
        for name in (*dirs, *files):
            os.utime(os.path.join(top, name), (moment, moment), follow_symlinks=False)
    os.utime(path, (moment, moment), follow_symlinks=False)


def age_entry(entry: str, days: float) -> str:
    """Make a trash entry look trashed `days` ago (the time stored in it); the same path."""
    Path(f'{entry}/trashed').write_text(f'{int(time.time() - days * DAY)}\n')
    return entry


class Env:
    def __init__(self, tmp: str):
        self.tmp = os.path.realpath(tmp)
        self.home = f'{self.tmp}/home'
        self.state = f'{self.tmp}/state'
        self.sessions = f'{self.tmp}/sessions'
        self.work = f'{self.tmp}/work'
        self.items = f'{self.tmp}/items.txt'
        self.board = f'{self.tmp}/board'
        for d in (self.home, self.state, self.sessions, self.work):
            os.makedirs(d)
        Path(self.items).write_text('')
        Path(self.board).write_text(FAKE_BOARD.format(python=sys.executable))
        os.chmod(self.board, 0o755)
        self.root = f'{self.state}/agents/scratch'
        self.background = False
        self.skew = 0  # days the scratch clock runs ahead of the real one

    def environ(self, session: bool = True, **extra) -> dict:
        env = {k: v for k, v in os.environ.items()
               if k not in SESSION_ENVIRONMENT and not k.startswith(('CODEX_', 'CLAUDE', 'BEADS_', 'XDG_', 'AGENT_', 'SCRATCH_', 'GIT_'))}
        env.update(HOME=self.home, XDG_STATE_HOME=self.state, AGENT_SESSION_STATE_DIR=self.sessions,
                   AGENT_BOARD_COMMAND=self.board, FAKE_BOARD_ITEMS=self.items,
                   GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_NOSYSTEM='1')
        if not self.background:
            env['SCRATCH_NO_BACKGROUND'] = '1'
        if self.skew:
            env['SCRATCH_NOW'] = str(self.clock())
        if session:
            env['CLAUDE_CODE_SESSION_ID'] = SESSION_ID
        env.update(extra)
        return env

    def clock(self) -> float:
        return time.time() + self.skew * DAY

    def scratch(self, *args: str, cwd: str, session: bool = True, **extra) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, '-B', SCRATCH, *args], cwd=cwd, env=self.environ(session, **extra),
                              capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=HANG_GUARD)

    def repo(self, *parts: str, board: bool = False, git: bool = True) -> str:
        path = os.path.join(self.work, *parts)
        os.makedirs(path)
        if git:
            subprocess.run(['git', 'init', '-q', path], check=True, env=self.environ(False))
        if board:
            os.makedirs(f'{path}/.beads')
            Path(f'{path}/.beads/metadata.json').write_text('{}')
        return path

    def folder(self, repo: str) -> str:
        return f"{self.root}/{os.path.realpath(repo).replace('/', '-')}"

    def session_dir(self, repo: str) -> str:
        out = self.scratch('dir', cwd=repo)
        check(out.returncode == 0, f'dir failed: {out.stderr}')
        return out.stdout.strip()

    def register(self, session: str, **fields) -> None:
        entry = {'session': session, 'actor': session[-8:], 'role': 'lead', 'tool': 'claude', 'pulls': [],
                 'registered_at': '2026-01-01T00:00:00Z', **fields}
        Path(f'{self.sessions}/{session}.json').write_text(json.dumps(entry))

    def make(self, base: str, name: str, days: float = 0, body: str = 'x') -> str:
        path = os.path.join(base, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Path(path).write_text(body)
        if days or self.skew:
            backdate(os.path.join(base, name.split('/')[0]), days, self.clock())  # the entry's own mtime counts too
        return path


TESTS: dict = {}


def test(function):
    TESTS[function.__name__] = function
    return function


def lines(out: subprocess.CompletedProcess) -> list[str]:
    return out.stdout.splitlines()


# Interface

@test
def help_lists_every_verb(e: Env):
    for args in ((), ('help',)):
        out = e.scratch(*args, cwd=e.work)
        check(out.returncode == 0, f'{args}: exit {out.returncode}')
        for verb in ('dir', 'trash', 'restore', 'list', 'status', 'sweep', 'migrate'):
            check(f'scratch {verb}' in out.stdout, f'help misses an example of {verb}: {out.stdout}')
    check(e.scratch('frobnicate', cwd=e.work).returncode == 2, 'an unknown verb must exit 2')
    bare = e.scratch('sweep', cwd=e.work)
    check(bare.returncode == 0 and bare.stdout.strip() == 'nothing to sweep', f'sweep with no scratch: {bare.stdout}{bare.stderr}')
    check(not os.path.exists(e.root), 'help, refusals and an empty sweep must not create the scratch root')


# dir

@test
def dir_session_folder(e: Env):
    repo = e.repo('proj')
    out = e.scratch('dir', cwd=repo)
    expected = f'{e.folder(repo)}/sessions/{ACTOR}'
    check(out.returncode == 0 and out.stdout == expected + '\n', f'dir printed {out.stdout!r}, wanted {expected}')
    check(os.path.isdir(expected), 'dir must create the folder')
    check(Path(f'{e.folder(repo)}/.repo').read_text().strip() == repo, '.repo must hold the repo path')
    sub = os.path.join(repo, 'a', 'b')
    os.makedirs(sub)
    check(e.scratch('dir', cwd=sub).stdout == out.stdout, 'a subfolder must give the same session folder')
    worker = e.scratch('dir', cwd=repo, BEADS_ACTOR=f'{ACTOR}/ffffffff')
    check(worker.stdout == out.stdout, f"a worker uses its session's folder: {worker.stdout!r}")
    subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'],
                   cwd=repo, check=True, env=e.environ(False))
    tree = f'{repo}/.worktrees/wt'
    subprocess.run(['git', 'worktree', 'add', '-q', tree], cwd=repo, check=True, env=e.environ(False))
    check(e.scratch('dir', cwd=tree).stdout == out.stdout, 'a worktree must share the main repo folder')


@test
def dir_outside_session_refuses(e: Env):
    repo = e.repo('proj')
    out = e.scratch('dir', cwd=repo, session=False)
    check(out.returncode == 2 and '--for' in out.stderr and '--shared' in out.stderr, f'{out.returncode} {out.stderr!r}')
    check(not os.path.exists(e.root), 'a refusal must create nothing')


@test
def dir_shared_names(e: Env):
    repo = e.repo('proj')
    out = e.scratch('dir', '--shared', 'fixtures', cwd=repo, session=False)
    check(out.stdout == f'{e.folder(repo)}/shared/fixtures\n' and os.path.isdir(out.stdout.strip()), out.stdout + out.stderr)
    for bad in ('../x', 'a/b', '.hidden', '', '-x'):
        refused = e.scratch('dir', '--shared', bad, cwd=repo)
        check(refused.returncode == 2, f'--shared {bad!r} must be refused')
    check(sorted(os.listdir(f'{e.folder(repo)}/shared')) == ['fixtures'], 'a refused name must create nothing')
    check(e.scratch('dir', '--shared', 'a', '--for', 'b', cwd=repo).returncode == 2, '--for with --shared is refused')


@test
def dir_for_needs_board_and_known_id(e: Env):
    plain = e.repo('plain')
    Path(e.items).write_text('t-1 open\n')  # the (fake) board knows it; only the repo's missing .beads refuses
    out = e.scratch('dir', '--for', 't-1', cwd=plain)
    check(out.returncode == 2 and '--shared' in out.stderr and 'board' in out.stderr, f'no board: {out.stderr!r}')
    check(not os.path.exists(e.root), 'a refused --for must create nothing')
    boarded = e.repo('boarded', board=True)
    Path(e.items).write_text('t-1 open\nt-abc open\n')
    out = e.scratch('dir', '--for', 't-9', cwd=boarded)
    check(out.returncode == 2 and '--shared' in out.stderr, f'unknown id: {out.stderr!r}')
    check(not os.path.exists(f'{e.folder(boarded)}/items/t-9'), 'an unknown id must not get a folder')
    out = e.scratch('dir', '--for', 't-1', cwd=boarded, session=False)
    check(out.stdout == f'{e.folder(boarded)}/items/t-1\n', out.stdout + out.stderr)
    out = e.scratch('dir', '--for', 'abc', cwd=boarded)
    check(out.stdout == f'{e.folder(boarded)}/items/t-abc\n', f'the board\'s full id names the folder: {out.stdout!r}')


@test
def repo_folder_naming_and_clash(e: Env):
    paths = [e.repo('a-b', 'c'), e.repo('a', 'b-c'), e.repo('a', 'b', 'c')]
    base = e.folder(paths[0])
    check(base == e.folder(paths[1]) == e.folder(paths[2]), 'the three paths must share one key')
    folders = [e.session_dir(p).rsplit('/sessions/', 1)[0] for p in paths]
    check(folders == [base, base + '-2', base + '-3'], f'clash suffixes: {folders}')
    for folder, path in zip(folders, paths):
        check(Path(f'{folder}/.repo').read_text().strip() == path, f'{folder}/.repo')
    check(e.session_dir(paths[1]).startswith(base + '-2/'), 'a repo keeps its suffixed folder')
    loose = f'{e.work}/nogit'
    os.makedirs(loose)
    check(e.session_dir(loose) == f"{e.root}/{loose.replace('/', '-')}/sessions/{ACTOR}", 'outside git: the resolved folder')


@test
def repo_prints_the_folder_name(e: Env):
    paths = [e.repo('a-b', 'c'), e.repo('a', 'b-c')]
    names = []
    for path in paths:
        out = e.scratch('__repo', cwd=path)
        check(out.returncode == 0, f'repo exit {out.returncode}: {out.stderr}')
        names.append(out.stdout.strip())
    base = os.path.basename(e.folder(paths[0]))
    check(names == [base, base + '-2'], f'repo prints the folder name, -2 for a clashing path: {names}')
    check(Path(f'{e.root}/{names[1]}/.repo').read_text().strip() == paths[1], 'repo reserves the folder with its .repo')
    check(e.scratch('__repo', cwd=paths[1]).stdout.strip() == names[1], 'repo is stable')


@test
def relative_xdg_state_home_is_ignored(e: Env):
    repo = e.repo('rel')
    out = e.scratch('dir', cwd=repo, XDG_STATE_HOME='relative')
    check(out.returncode == 0 and out.stdout.startswith(f'{os.path.realpath(e.home)}/.local/state/agents/scratch/'),
          f'a relative XDG_STATE_HOME falls back to the default under HOME: {out.stdout}{out.stderr}')
    check(not os.path.exists(f'{repo}/relative'), 'nothing is written relative to the working folder')


# trash and restore

@test
def trash_moves_into_trash(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'dump/a.txt', body='data')
    out = e.scratch('trash', 'dump', cwd=mine)
    entry = out.stdout.strip()
    check(out.returncode == 0 and entry == f'{e.root}/.trash/{os.path.basename(e.folder(repo))}/dump',
          f'{out.stdout!r} {out.stderr!r}')
    check(not os.path.exists(f'{mine}/dump') and Path(f'{entry}/data/a.txt').read_text() == 'data', 'moved with content')
    check(Path(f'{entry}/origin').read_text().strip() == f'{mine}/dump', 'origin recorded')
    e.make(mine, 'dump/b.txt')
    second = e.scratch('trash', 'dump', cwd=mine).stdout.strip()
    third = (e.make(mine, 'dump/c.txt'), e.scratch('trash', 'dump', cwd=mine).stdout.strip())[1]
    check([os.path.basename(x) for x in (entry, second, third)] == ['dump', 'dump-2', 'dump-3'], f'a clash numbers the name: {second} {third}')


@test
def trash_refuses_outside_paths(e: Env):
    repo = e.repo('proj')
    other = e.repo('other')
    mine = e.session_dir(repo)
    e.session_dir(other)
    inside = e.make(mine, 'keep.txt')
    outside = e.make(repo, 'checkout.txt')
    foreign = e.make(e.folder(other) + '/sessions/x', 'f.txt')
    link_out = os.path.join(mine, 'link')
    os.symlink(repo, link_out)
    cases = [outside, e.root, e.folder(repo), f'{e.folder(repo)}/.repo', foreign, f'{mine}/../../../../x', f'{mine}/link/../x',
             f'{mine}/missing', '/']
    for path in cases:
        out = e.scratch('trash', path, cwd=repo)
        check(out.returncode == 2, f'{path} must be refused (exit {out.returncode})')
    out = e.scratch('trash', inside, outside, cwd=repo)
    check(out.returncode == 2 and os.path.exists(inside) and os.path.exists(outside), 'one bad path moves nothing')
    for path in (e.root, e.folder(repo), outside, foreign):
        check(os.path.exists(path), f'{path} must survive')
    plain = e.repo('fresh')
    check(e.scratch('trash', outside, cwd=plain).returncode == 2, 'a repo without a scratch folder trashes nothing')


@test
def trash_never_follows_symlinks(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    target = f'{e.tmp}/outside'
    e.make(target, 'precious.txt', body='keep')
    os.symlink(target, f'{mine}/node_modules')
    out = e.scratch('trash', f'{mine}/node_modules', cwd=repo)
    entry = out.stdout.strip()
    check(out.returncode == 0 and os.path.islink(f'{entry}/data') and os.readlink(f'{entry}/data') == target,
          f'the link itself goes to the trash: {out.stdout!r} {out.stderr!r}')
    check(Path(f'{target}/precious.txt').read_text() == 'keep', 'the link target is untouched')
    os.symlink(target, f'{mine}/again')
    check(e.scratch('trash', f'{mine}/again/precious.txt', cwd=repo).returncode == 2, 'a path through a link is outside')
    check(os.path.exists(f'{target}/precious.txt'), 'precious.txt survives')


@test
def restore_lists_and_moves_back(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'dump/a.txt', body='data')
    entry = e.scratch('trash', f'{mine}/dump', cwd=repo).stdout.strip()
    listing = e.scratch('restore', cwd=repo)
    columns = listing.stdout.strip().split('\t')
    check(columns[0] == os.path.basename(entry) and columns[1] == f'{mine}/dump' and 'days left' in columns[2],
          f'listing: {listing.stdout!r}')
    out = e.scratch('restore', 'dump', cwd=repo)
    check(out.returncode == 0 and Path(f'{mine}/dump/a.txt').read_text() == 'data' and not os.path.exists(entry),
          f'restore: {out.stdout!r} {out.stderr!r}')
    check(e.scratch('restore', cwd=repo).stdout == '', 'the trash is empty after restoring')
    check(e.scratch('restore', 'nothing', cwd=repo).returncode == 2, 'an unknown name is refused')
    # parents that vanished are recreated
    e.make(mine, 'deep/er/f.txt')
    entry = e.scratch('trash', f'{mine}/deep/er/f.txt', cwd=repo).stdout.strip()
    shutil.rmtree(f'{mine}/deep')
    check(e.scratch('restore', os.path.basename(entry), cwd=repo).returncode == 0 and os.path.exists(f'{mine}/deep/er/f.txt'),
          'restore recreates missing parents')


@test
def restore_by_name_or_original_path(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)

    def trash_twice() -> list[str]:
        entries = []
        for body in ('v1', 'v2'):
            e.make(mine, 'dump/a.txt', body=body)
            entries.append(e.scratch('trash', f'{mine}/dump', cwd=repo).stdout.strip())
        age_entry(entries[0], 1)  # the first one is older
        return entries

    first, second = trash_twice()
    check([os.path.basename(x) for x in (first, second)] == ['dump', 'dump-2'], 'plain names, then -2')
    shutil.rmtree(os.path.dirname(first))
    for form in ('absolute', 'relative', '~'):
        trash_twice()
        argument = {'absolute': f'{mine}/dump', 'relative': './dump', '~': f"~{mine[len(e.tmp):]}/dump"}[form]
        out = e.scratch('restore', argument, cwd=mine, HOME=e.tmp)
        check(out.returncode == 0 and Path(f'{mine}/dump/a.txt').read_text() == 'v2', f'{form}: {out.stderr!r}')
        check('newest of 2' in out.stderr and 'dump-2' in out.stderr, f'{form}: the output says which won: {out.stderr!r}')
        shutil.rmtree(f'{mine}/dump')
        shutil.rmtree(os.path.dirname(first))
    trash_twice()
    out = e.scratch('restore', 'dump', cwd=repo)  # a plain trash name picks exactly that entry
    check(out.returncode == 0 and Path(f'{mine}/dump/a.txt').read_text() == 'v1' and not out.stderr, f'by the plain name: {out.stderr!r}')
    check(e.scratch('restore', f'{mine}/never-trashed', cwd=repo).returncode == 2, 'an unknown path is refused')


@test
def restore_refuses_occupied_origin(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    for kind in ('file', 'fulldir'):
        e.make(mine, 'x', body='old')
        entry = e.scratch('trash', f'{mine}/x', cwd=repo).stdout.strip()
        if kind == 'file':
            Path(f'{mine}/x').write_text('new')
        else:
            e.make(mine, 'x/occupant.txt')
        out = e.scratch('restore', os.path.basename(entry), cwd=repo)
        check(out.returncode == 2 and os.path.exists(f'{entry}/data'), f'{kind}: occupied origin must be refused')
        check(os.path.exists(f'{mine}/x'), f'{kind}: the occupant stays')
        shutil.rmtree(entry)
        if kind == 'file':
            os.unlink(f'{mine}/x')
        else:
            shutil.rmtree(f'{mine}/x')


@test
def restore_over_an_empty_folder(e: Env):
    repo = e.repo('proj')
    shared = e.scratch('dir', '--shared', 'x', cwd=repo).stdout.strip()
    e.make(shared, 'f.txt', body='data')
    entry = e.scratch('trash', shared, cwd=repo).stdout.strip()
    e.scratch('dir', '--shared', 'x', cwd=repo)  # recreates the empty folder
    out = e.scratch('restore', 'x', cwd=repo)
    check(out.returncode == 0 and Path(f'{shared}/f.txt').read_text() == 'data' and not os.path.exists(entry), f'{out.stderr!r}')


@test
def restore_dot_name_takes_only_its_own_origin(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'venv/a.txt', body='plain')
    e.scratch('trash', f'{mine}/venv', cwd=repo)
    e.make(mine, '.venv/a.txt', body='dot')
    e.scratch('trash', f'{mine}/.venv', cwd=repo)
    out = e.scratch('restore', '.venv', cwd=repo)
    check(out.returncode == 0 and Path(f'{mine}/.venv/a.txt').read_text() == 'dot' and not os.path.exists(f'{mine}/venv'),
          f'.venv restores the dot entry, not venv: {out.stderr!r}')
    check(e.scratch('restore', '.nothing', cwd=repo).returncode == 2, 'a dot name without an origin of that name is refused')


@test
def newest_wins_when_the_times_tie(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    pinned = {'SCRATCH_NOW': str(time.time())}
    for body in ('v1', 'v2'):
        e.make(mine, 'dump/a.txt', body=body)
        e.scratch('trash', f'{mine}/dump', cwd=repo, **pinned)
    out = e.scratch('restore', f'{mine}/dump', cwd=repo)
    check(out.returncode == 0 and Path(f'{mine}/dump/a.txt').read_text() == 'v2', f'the later trashing wins a tie: {out.stderr!r}')
    # without a pinned clock, a later trashing within the second still sorts later
    shutil.rmtree(f'{mine}/dump')
    stored = []
    for body in ('a', 'b'):
        e.make(mine, 'late/f.txt', body=body)
        stored.append(float(Path(e.scratch('trash', f'{mine}/late', cwd=repo).stdout.strip(), 'trashed').read_text()))
    check(stored[1] > stored[0], f'the stored time has sub-second precision: {stored}')


@test
def purge_after_seven_days(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    entries = {}
    for name in ('old', 'young'):
        e.make(mine, f'{name}/f.txt')
        entries[name] = e.scratch('trash', f'{mine}/{name}', cwd=repo).stdout.strip()
    entries['old'] = age_entry(entries['old'], 8)
    entries['young'] = age_entry(entries['young'], 6)
    out = e.scratch('list', cwd=repo)
    check(out.returncode == 0, out.stderr)
    trash = os.path.dirname(entries['old'])
    check(sorted(os.listdir(trash)) == [os.path.basename(entries['young'])], f'trash after purge: {os.listdir(trash)}')
    check(e.scratch('restore', 'young', cwd=repo).returncode == 0, 'the younger entry is still restorable')
    # background mode: renamed at once, deleted by a detached process
    e.background = True
    e.make(mine, 'old2/f.txt')
    entry = e.scratch('trash', f'{mine}/old2', cwd=repo).stdout.strip()
    entry = age_entry(entry, 8)
    e.scratch('restore', cwd=repo)
    wait_for(lambda: not (os.path.exists(trash) and os.listdir(trash)))
    check(not os.listdir(trash), f'the background delete did not finish: {os.listdir(trash)}')
    wait_idle(e, repo)


# list, ready, scan

def rows(out: subprocess.CompletedProcess) -> list[dict]:
    check(out.returncode == 0, out.stderr)
    return json.loads(out.stdout)


def ready_rows(out: subprocess.CompletedProcess) -> list[dict]:
    return [r for r in rows(out) if r['ready']]


@test
def list_entries_and_owners(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'dump/deep/f.txt', body='12345')
    e.make(mine, 'note.txt')
    shared = f"{e.scratch('dir', '--shared', 'fx', cwd=repo).stdout.strip()}"
    e.make(shared, 'one/a.txt')
    e.make(shared, 'two.txt')
    found = rows(e.scratch('list', '--json', cwd=repo))
    paths = sorted(r['path'] for r in found)
    check(paths == sorted([f'{mine}/dump', f'{mine}/note.txt', shared]), f'top-level entries, shared as one: {paths}')
    by = {r['path']: r for r in found}
    check(by[shared]['owner'] == 'shared fx' and by[f'{mine}/dump']['owner'] == f'session {ACTOR}', f'owners: {found}')
    check(all(r['ready'] is None and r['size'] > 0 and r['modified'].endswith('Z') for r in found), f'fresh and sized: {found}')
    text = e.scratch('list', cwd=repo).stdout.splitlines()
    check(len(text) == 3 and all(l.split('\t')[0].startswith('/') and len(l.split('\t')) == 5 for l in text), f'text rows: {text}')
    check(e.scratch('list', '--ready', cwd=repo).returncode == 2, 'list --ready is gone')
    check(e.scratch('list', cwd=e.repo('empty')).stdout == '', 'a repo without a folder lists nothing')


@test
def ready_idle_judged_per_entry_by_newest_write(e: Env):
    e.skew = 20
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'stale/f.txt', days=15)
    e.make(mine, 'mixed/old.txt', days=15)
    e.make(mine, 'mixed/sub/new.txt')  # newest write keeps the whole entry live
    for folder in ('mixed', 'mixed/sub'):
        old = e.clock() - 15 * DAY
        os.utime(f'{mine}/{folder}', (old, old))  # only the nested file is fresh
    e.make(mine, 'fresh.txt')
    shared_old = e.scratch('dir', '--shared', 'old', cwd=repo).stdout.strip()
    e.make(shared_old, 'a/f.txt', days=15)
    backdate(shared_old, 15, e.clock())
    shared_live = e.scratch('dir', '--shared', 'live', cwd=repo).stdout.strip()
    e.make(shared_live, 'a/f.txt', days=15)
    e.make(shared_live, 'b.txt')
    ready = {r['path']: r['ready'] for r in ready_rows(e.scratch('list', '--json', cwd=repo))}
    check(set(ready) == {f'{mine}/stale', shared_old}, f'ready: {ready}')
    check(all(reason.startswith('idle') for reason in ready.values()), f'reasons: {ready}')


@test
def ready_is_idle_only_except_for_open_items(e: Env):
    repo = e.repo('proj', board=True)
    Path(e.items).write_text('t-done closed\nt-open open\n')
    for item in ('t-done', 't-open'):
        e.make(e.scratch('dir', '--for', item, cwd=repo).stdout.strip(), 'f.txt')
    sessions = f'{e.folder(repo)}/sessions'
    started = subprocess.run(['ps', '-o', 'lstart=', '-p', str(os.getpid())], capture_output=True, text=True,
                             env={**os.environ, 'LC_ALL': 'C', 'TZ': 'UTC0'}).stdout
    e.register(SESSION_ID, pid=os.getpid(), pid_started=' '.join(started.split()))  # live: this process
    e.register('sess-0002-deadbeef', pid=2 ** 22 - 3, pid_started='Mon Jan  1 00:00:00 2024')  # process ended
    for actor in (ACTOR, 'deadbeef', 'endedone'):
        e.make(f'{sessions}/{actor}', 'f.txt')
    Path(f'{e.sessions}/ended').write_text('endedone\n')
    e.make(e.scratch('dir', '--shared', 'fx', cwd=repo).stdout.strip(), 'f.txt')

    def ready_at(days: int) -> dict:
        found = rows(e.scratch('list', '--json', cwd=repo, session=False, SCRATCH_NOW=str(time.time() + days * DAY)))  # readiness reads no session
        return {r['path']: r['ready'] for r in found if r['ready']}

    check(ready_at(13) == {}, f'nothing idle under 14 days is ready, whatever the owner state: {ready_at(13)}')
    later = ready_at(15)
    check(len(later) == 5 and all(reason == 'idle 15 days' for reason in later.values())
          and not any('t-open' in path for path in later),
          f'closed item, gone, ended, live and shared alike are ready after 15 days, the open item is not: {later}')


def item_repo(e: Env, **status: str):
    """A boarded repo whose items hold one idle entry each (20 days on a clock 20 days ahead); status: id -> board
    status, an id the board does not list ('gone') gets a folder made by hand. Returns (repo, {id: entry path})."""
    e.skew = 20
    repo = e.repo('proj', board=True)
    Path(e.items).write_text(''.join(f'{i} {s}\n' for i, s in status.items() if s != 'gone'))
    e.session_dir(repo)  # creates the repo folder and its .repo
    entries = {}
    for item in status:
        base = f'{e.folder(repo)}/items/{item}'
        if status[item] != 'gone':
            base = e.scratch('dir', '--for', item, cwd=repo).stdout.strip()
        entries[item] = e.make(base, 'f.txt', days=20)
    return repo, entries


@test
def item_entries_expire_only_once_the_item_is_closed(e: Env):
    repo, entries = item_repo(e, **{'t-open': 'open', 't-done': 'closed', 't-gone': 'gone'})
    listed = {r['path']: r['ready'] for r in rows(e.scratch('list', '--json', cwd=repo))}
    check(listed == {entries['t-open']: None, entries['t-done']: 'idle 20 days', entries['t-gone']: 'idle 20 days'},
          f'list must agree with the scan (open kept, closed and unknown ready): {listed}')
    e.scratch('__scan', cwd=repo)
    check(os.path.exists(entries['t-open']), 'an open item\'s idle entry stays')
    check(not os.path.exists(entries['t-done']) and not os.path.exists(entries['t-gone']), 'closed and unknown items expire')


@test
def item_entries_stay_when_the_board_cannot_answer(e: Env):
    repo, entries = item_repo(e, **{'t-done': 'closed'})
    e.scratch('__scan', cwd=repo, FAKE_BOARD_FAIL='1')
    check(os.path.exists(entries['t-done']), 'a failing board command keeps the entry')
    blind = e.scratch('list', '--json', cwd=repo, AGENT_BOARD_COMMAND='/nonexistent')
    check([r['ready'] for r in rows(blind)] == [None], f'an unreachable board keeps it: {blind.stdout}')
    held = f'{e.folder(repo)}/.repo'
    Path(held).write_text(f'{e.tmp}/moved-away\n')
    e.scratch('sweep', cwd=e.work)
    check(os.path.exists(entries['t-done']), 'a repo path that is gone keeps it')
    Path(held).write_text(repo + '\n')
    e.scratch('__scan', cwd=repo)
    check(not os.path.exists(entries['t-done']), 'and the answer closed expires it')


@test
def item_entries_without_a_board_expire_by_time(e: Env):
    e.skew = 20
    repo = e.repo('plain')
    folder = e.folder(repo)
    e.session_dir(repo)
    entry = e.make(f'{folder}/items/t-1', 'f.txt', days=20)
    log = f'{e.tmp}/board.log'
    e.scratch('__scan', cwd=repo, FAKE_BOARD_LOG=log, FAKE_BOARD_FAIL='1')
    check(not os.path.exists(entry) and not os.path.exists(log), 'a repo without .beads has no board: time decides')


@test
def the_board_is_read_only_for_idle_item_entries_once_per_item(e: Env):
    repo, entries = item_repo(e, **{'t-a': 'closed', 't-b': 'closed'})
    log = f'{e.tmp}/board.log'
    fresh = e.make(f'{e.folder(repo)}/items/t-b', 'new.txt', days=0)
    e.make(f'{e.folder(repo)}/items/t-b', 'g.txt', days=20)
    second = e.make(f'{e.folder(repo)}/items/t-a', 'g.txt', days=20)
    e.make(e.scratch('dir', '--shared', 'fx', cwd=repo).stdout.strip(), 'f.txt', days=20)
    e.make(e.session_dir(repo), 'f.txt', days=20)
    out = e.scratch('sweep', cwd=e.work, FAKE_BOARD_LOG=log)  # from outside the repo
    check(out.returncode == 0, out.stderr)
    calls = Path(log).read_text().splitlines()
    real = os.path.realpath(repo)
    check(sorted(calls) == sorted(f'{real} show {i} --json --field status' for i in ('t-a', 't-b')),
          f'one read per idle item, in its repo: {calls}')
    check(os.path.exists(fresh) and not os.path.exists(entries['t-a']) and not os.path.exists(second), f'expiry: {out.stdout}')
    os.remove(log)
    e.scratch('__scan', cwd=repo, FAKE_BOARD_LOG=log)
    check(not os.path.exists(log), 'nothing idle in an item: no board read (shared and session entries never read it)')


@test
def a_change_in_ctime_counts_as_new(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    source = f'{e.tmp}/source'
    e.make(source, 'dir/f.txt')
    e.make(source, 'file.txt')
    for path in (f'{source}/dir/f.txt', f'{source}/dir', f'{source}/file.txt'):
        os.utime(path, (1_600_000_000,) * 2)
    for name in ('dir', 'file.txt'):
        subprocess.run(['cp', '-a', f'{source}/{name}', f'{mine}/{name}'], check=True)
        check(os.lstat(f'{mine}/{name}').st_mtime == 1_600_000_000, 'the copy kept its old mtime')
    found = {r['path']: r['ready'] for r in rows(e.scratch('list', '--json', cwd=repo))}
    check(found == {f'{mine}/dir': None, f'{mine}/file.txt': None}, f'cp -a data is new: {found}')
    e.scratch('__scan', cwd=repo)
    check(os.path.exists(f'{mine}/dir/f.txt') and os.path.exists(f'{mine}/file.txt'), 'the scan keeps it')


@test
def a_file_overwritten_with_old_mtime_keeps_its_entry_live(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    old = (1_600_000_000,) * 2
    e.make(mine, 'dataset/f.txt', body='v1')
    e.make(e.tmp, 'v2.txt', body='v2')
    for path in (f'{mine}/dataset/f.txt', f'{mine}/dataset', f'{e.tmp}/v2.txt'):
        os.utime(path, old)
    time.sleep(1.2)
    subprocess.run(['cp', '-a', f'{e.tmp}/v2.txt', f'{mine}/dataset/f.txt'], check=True)  # in place: the folder is untouched
    check(os.lstat(f'{mine}/dataset/f.txt').st_mtime == old[0] and Path(f'{mine}/dataset/f.txt').read_text() == 'v2', 'overwritten, old mtime')
    changed = os.lstat(f'{mine}/dataset/f.txt').st_ctime
    check(os.lstat(f'{mine}/dataset').st_ctime < changed - 1, 'the folder itself did not change')
    found = rows(e.scratch('list', '--json', cwd=repo, SCRATCH_NOW=str(changed + 14 * DAY - 0.5)))
    check([r['ready'] for r in found] == [None], f'the file\'s ctime keeps the entry live: {found}')


@test
def a_restored_entry_stays_through_the_next_scan(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'keep.txt')
    os.utime(f'{mine}/keep.txt', (1_600_000_000,) * 2)  # old content: only the ctime says otherwise
    entry = e.scratch('trash', f'{mine}/keep.txt', cwd=repo).stdout.strip()
    time.sleep(1.2)
    check(e.scratch('restore', os.path.basename(entry), cwd=repo).returncode == 0, 'restore')
    changed = os.lstat(f'{mine}/keep.txt').st_ctime
    # a clock just short of 14 days after the restore: the rename's ctime (not the trash one, 1.2 s earlier) must count
    clock = str(changed + 14 * DAY - 0.5)
    found = rows(e.scratch('list', '--json', cwd=repo, SCRATCH_NOW=clock))
    check([r['ready'] for r in found] == [None], f'restored entry judged: {found}')
    e.scratch('__scan', cwd=repo, SCRATCH_NOW=clock)
    check(os.path.exists(f'{mine}/keep.txt'), 'the next scan leaves the restored entry')
    e.scratch('__scan', cwd=repo, SCRATCH_NOW=str(changed + 14 * DAY + 5))
    check(not os.path.exists(f'{mine}/keep.txt'), 'it expires 14 days after the restore')


@test
def empty_owner_folders_expire(e: Env):
    repo = e.repo('proj', board=True)
    Path(e.items).write_text('t-1 open\n')
    folder = e.folder(repo)
    mine = e.session_dir(repo)
    e.make(mine, 'f.txt')
    empty_session = f'{folder}/sessions/emptyone'
    empty_item = e.scratch('dir', '--for', 't-1', cwd=repo).stdout.strip()
    os.makedirs(empty_session)
    base = time.time()
    e.scratch('__scan', cwd=repo, SCRATCH_NOW=str(base + 13 * DAY))
    check(os.path.isdir(empty_session) and os.path.isdir(empty_item), 'empty owner folders stay under 14 days')
    e.scratch('__scan', cwd=repo, SCRATCH_NOW=str(base + 15 * DAY))
    check(not os.path.exists(empty_session) and not os.path.exists(empty_item), 'empty owner folders unchanged for 14 days go')
    check(os.path.isdir(mine) and not os.path.exists(f'{mine}/f.txt'), 'a folder that just lost its entry stays (it changed)')
    e.scratch('__scan', cwd=repo, SCRATCH_NOW=str(base + 30 * DAY))
    check(not os.path.exists(mine), 'and goes 14 days after it emptied')
    check(os.path.isdir(f'{folder}/sessions') and os.path.exists(f'{folder}/.repo'), 'only the owner folders go')


@test
def walks_never_follow_symlinks(e: Env):
    e.skew = 20
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    outside = f'{e.tmp}/outside'
    e.make(outside, 'big.bin', body='x' * 2_000_000)
    e.make(mine, 'entry/old.txt', body='y', days=15)
    os.symlink(outside, f'{mine}/entry/node_modules')
    os.symlink('.', f'{mine}/entry/loop')
    backdate(f'{mine}/entry', 15, e.clock())  # the fresh target must not make the entry live
    found = rows(e.scratch('list', '--json', cwd=repo))
    (entry,) = [r for r in found if r['path'] == f'{mine}/entry']
    check(entry['size'] < 500_000, f"the link target was counted: {entry['size']}")
    check(entry['ready'] and entry['ready'].startswith('idle'), f'a fresh link target made the entry live: {entry}')


@test
def list_all_flags_gone_repos(e: Env):
    repo = e.repo('proj')
    e.session_dir(repo)
    gone = f'{e.root}/-nowhere-gone'
    os.makedirs(f'{gone}/sessions/x')
    Path(f'{gone}/.repo').write_text(f'{e.tmp}/nowhere/gone\n')
    e.make(f'{gone}/sessions/x', 'f.txt', body='z')
    os.makedirs(f'{e.root}/.trash/q')
    found = {r['path']: r for r in rows(e.scratch('list', '--all', '--json', cwd=repo))}
    check(set(found) == {e.folder(repo), gone}, f'repo folders: {sorted(found)}')
    check(found[gone]['gone'] is True and found[e.folder(repo)]['gone'] is False, f'gone flags: {found}')
    check(found[gone]['repo'] == f'{e.tmp}/nowhere/gone', 'the .repo path is shown')
    check(os.path.isdir(gone), 'list --all never removes a repo folder')


def scan_lock(e: Env, repo: str) -> str:
    return f'{e.root}/.cache/{os.path.basename(e.folder(repo))}/scan.lock'


@contextlib.contextmanager
def holding(lock: str):
    """Holds the scan lock from this process, as a running scan would."""
    os.makedirs(os.path.dirname(lock), exist_ok=True)
    fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def held(lock: str) -> bool:
    try:
        fd = os.open(lock, os.O_RDWR)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return False
    except OSError:
        return True
    finally:
        os.close(fd)


def wait_for(done) -> None:
    deadline = time.time() + HANG_GUARD
    while not done() and time.time() < deadline:
        time.sleep(0.1)


def wait_idle(e: Env, repo: str) -> None:
    wait_for(lambda: not held(scan_lock(e, repo)))


def cache_path(e: Env, repo: str) -> str:
    return f'{e.root}/.cache/{os.path.basename(e.folder(repo))}/cache.json'


def seed_ready(e: Env, repo: str, count: int = 2) -> str:
    mine = e.session_dir(repo)
    for i in range(count):
        e.make(mine, f'old{i}/f.txt', days=15, body='x' * 1000)
    e.make(mine, 'fresh.txt')
    return mine


@test
def scan_trashes_ready_entries(e: Env):
    e.skew = 20
    repo = e.repo('proj')
    mine = seed_ready(e, repo)
    long_name = 'n' * 255  # cannot be trashed (its trash name is taken and a -2 suffix is too long): skipped, the rest goes
    e.make(mine, long_name, days=15)
    os.makedirs(f'{e.root}/.trash/{os.path.basename(e.folder(repo))}/{long_name}')
    link = f'{mine}/link'
    target = f'{e.tmp}/outside'
    e.make(target, 'precious.txt', body='keep')
    os.symlink(target, link)
    os.utime(link, (e.clock() - 15 * DAY,) * 2, follow_symlinks=False)
    shared = e.scratch('dir', '--shared', 'old', cwd=repo).stdout.strip()
    e.make(shared, 'a/f.txt', days=15)
    backdate(shared, 15, e.clock())
    out = e.scratch('__scan', cwd=repo)
    check(out.returncode == 0 and 'Traceback' not in out.stderr, out.stderr)
    for gone in ('old0', 'old1', 'link'):
        check(not os.path.lexists(f'{mine}/{gone}'), f'{gone} is trashed by the scan')
    check(os.path.exists(f'{mine}/fresh.txt') and os.path.exists(f'{mine}/{long_name}'), 'fresh and untrashable entries stay')
    check(not os.path.exists(shared), 'an idle shared folder goes as one entry')
    check(os.path.isdir(f'{e.folder(repo)}/sessions') and os.path.exists(f'{e.folder(repo)}/.repo'), 'the repo and owner folders stay')
    check(Path(f'{target}/precious.txt').read_text() == 'keep', 'a link is trashed as a link')
    listing = e.scratch('restore', cwd=repo).stdout
    check('old0\t' in listing and 'link\t' in listing, f'trash holds them: {listing!r}')
    cached = json.loads(Path(cache_path(e, repo)).read_text())
    check('ready' not in cached and cached['total_entries'] == 2, f'the cache counts what remains (fresh.txt, long name): {cached}')
    check(e.scratch('restore', 'old0', cwd=repo).returncode == 0 and os.path.exists(f'{mine}/old0/f.txt'), 'scan-trashed entries restore')
    check(not [n for n in os.listdir(os.path.dirname(cache_path(e, repo))) if n.startswith('.')] and not held(scan_lock(e, repo)),
          'the scan leaves no temporary file and releases its lock')


@test
def dir_starts_the_hourly_scan(e: Env):
    e.skew = 20
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'old/f.txt', days=15)
    e.background = True
    e.scratch('dir', cwd=repo)
    wait_for(lambda: not os.path.exists(f'{mine}/old'))
    check(not os.path.exists(f'{mine}/old'), 'dir starts a background scan that trashes the idle entry')
    wait_idle(e, repo)
    e.make(mine, 'old2/f.txt', days=15)
    e.scratch('dir', cwd=repo)
    time.sleep(1.5)  # absence check: gives a broken implementation time to scan again
    check(os.path.exists(f'{mine}/old2'), 'no second scan within the hour')


@test
def trash_age_is_the_stored_time(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'old-contents/f.txt', days=30)
    by_trash = e.scratch('trash', f'{mine}/old-contents', cwd=repo).stdout.strip()
    trash = os.path.dirname(by_trash)
    os.utime(by_trash, (time.time() - 30 * DAY,) * 2)  # the wrapper's mtime says old; the stored time says now
    e.scratch('list', cwd=repo)
    check(os.path.exists(by_trash), 'a folder with 30-day-old contents trashed now is not purged')
    check('within 7 days' in e.scratch('status', '--line', cwd=repo).stdout, 'restorable-until measures from the stored time')
    by_trash = age_entry(by_trash, 8)
    os.utime(by_trash, (time.time(),) * 2)  # fresh mtime, old stamp
    e.scratch('list', cwd=repo)
    check(not os.path.exists(by_trash), 'it is purged once the stored time is over seven days old')
    # the expiry scan trashes by the same rule
    e.skew = 20
    e.make(mine, 'stale/f.txt', days=30)
    e.scratch('__scan', cwd=repo)
    (entry,) = [os.path.join(trash, n) for n in os.listdir(trash)]
    e.scratch('list', cwd=repo)
    check(os.path.exists(entry), 'a scan-trashed 30-day-old folder survives until seven days after the scan')
    # an unparsable name falls back to the mtime
    odd = os.path.join(trash, 'odd-name')
    os.makedirs(odd)
    os.utime(odd, (time.time() - 8 * DAY,) * 2)
    e.scratch('list', cwd=repo)
    check(not os.path.exists(odd) and os.path.exists(entry), 'an entry without a stored time ages by its mtime')
    garbled = os.path.join(trash, 'garbled')
    os.makedirs(garbled)
    Path(f'{garbled}/trashed').write_text('not a time\n')
    os.utime(garbled, (time.time() - 8 * DAY,) * 2)
    e.scratch('list', cwd=repo)
    check(not os.path.exists(garbled), 'an unreadable stored time falls back to the mtime too')


@test
def status_line_reports_the_trash(e: Env):
    repo = e.repo('proj')
    check(e.scratch('status', '--line', cwd=repo).stdout == '' and not os.path.exists(e.root), 'no folder: empty, nothing created')
    mine = e.session_dir(repo)
    check(e.scratch('status', '--line', cwd=repo).stdout == '', 'empty trash: empty line')
    e.make(mine, 'a/f.txt', body='x' * 5000)
    e.make(mine, 'b/f.txt')
    first = e.scratch('trash', f'{mine}/a', cwd=repo).stdout.strip()
    e.scratch('trash', f'{mine}/b', cwd=repo)
    out = e.scratch('status', '--line', cwd=repo)
    check(re.fullmatch(r'scratch: 2 trashed \([\d.]+ (B|KB|MB)\), the first is deleted within 7 days \(agents scratch restore\)\n', out.stdout), out.stdout)
    age_entry(first, 5.5)
    out = e.scratch('status', '--line', cwd=repo)
    check('deleted within 2 days' in out.stdout, f'the oldest entry sets the time: {out.stdout!r}')
    full = e.scratch('status', cwd=repo).stdout
    check('trash: 2 entries' in full and 'entries:' in full, full)
    other = e.repo('other')
    e.session_dir(other)
    check(e.scratch('status', '--line', cwd=other).stdout == '', 'another repo\'s trash is not counted')


@test
def scan_lock_and_hourly_rule(e: Env):
    repo = e.repo('proj')
    seed_ready(e, repo)
    lock = scan_lock(e, repo)
    old = time.time() - 2 * 3600
    with holding(lock):
        os.utime(lock, (old, old))  # a scan running for hours, or a clock ahead, still holds it
        e.scratch('__scan', cwd=repo)
        check(not os.path.exists(cache_path(e, repo)), 'a held lock means no second scan, however old it looks')
    e.scratch('__scan', cwd=repo)
    check(os.path.exists(cache_path(e, repo)), 'the lock file a finished or dead scan leaves does not block')
    # background scans: none within the hour of the root's last scan, one when stale, one when missing
    e.background = True
    marker = f'{e.root}/.cache/.scanned.json'
    sentinel = {'scanned_at': time.time(), 'total_entries': 9, 'total_size': 9, 'ready': []}
    Path(cache_path(e, repo)).write_text(json.dumps(sentinel))
    Path(marker).write_text(json.dumps({'scanned_at': time.time()}))
    e.scratch('status', '--line', cwd=repo)
    time.sleep(1.5)  # absence check: gives a broken implementation time to rescan
    check(json.loads(Path(cache_path(e, repo)).read_text()) == sentinel, 'a root scanned within the hour is not rescanned')
    Path(marker).write_text(json.dumps({'scanned_at': time.time() - 2 * 3600}))
    e.scratch('status', '--line', cwd=repo)
    wait_for(lambda: json.loads(Path(cache_path(e, repo)).read_text()).get('total_entries') != 9)
    check(json.loads(Path(cache_path(e, repo)).read_text())['total_entries'] == 3, 'a stale root marker is rescanned in the background')
    wait_idle(e, repo)
    # the scan writes the marker after it releases the lock: wait for the refreshed one before removing it
    wait_for(lambda: json.loads(Path(marker).read_text()).get('scanned_at', 0) > time.time() - 3600)
    os.unlink(cache_path(e, repo))
    os.unlink(marker)
    e.scratch('status', '--line', cwd=repo)
    wait_for(lambda: os.path.exists(cache_path(e, repo)))
    check(os.path.exists(cache_path(e, repo)), 'a missing marker is scanned in the background')
    wait_idle(e, repo)


# every repository

def two_repos_with_idle_entries(e: Env) -> tuple:
    e.skew = 20
    here, there = e.repo('here'), e.repo('there')
    mine, theirs = e.session_dir(here), e.session_dir(there)
    e.make(mine, 'old/f.txt', days=15)
    e.make(theirs, 'old/f.txt', days=15, body='x' * 1000)
    e.make(theirs, 'recent/f.txt', days=13)
    e.make(theirs, 'fresh.txt')
    return here, there, mine, theirs


@test
def the_scan_covers_every_repository(e: Env):
    here, there, mine, theirs = two_repos_with_idle_entries(e)
    e.scratch('__scan', cwd=here)
    check(not os.path.exists(f'{mine}/old') and not os.path.exists(f'{theirs}/old'), 'a scan started in one repository trashes every repository\'s idle entry')
    check(os.path.exists(f'{theirs}/recent/f.txt') and os.path.exists(f'{theirs}/fresh.txt'), 'an entry changed within 14 days stays')
    back = e.scratch('restore', f'{theirs}/old', cwd=there)
    check(back.returncode == 0 and os.path.exists(f'{theirs}/old/f.txt'), f'restore from inside that repository brings it back: {back.stderr}')
    check(e.scratch('restore', f'{theirs}/old', cwd=here).returncode != 0, 'the other repository does not restore it')


@test
def sweep_runs_the_scan_now_and_says_what_it_trashed(e: Env):
    here, there, mine, theirs = two_repos_with_idle_entries(e)
    e.scratch('__scan', cwd=here)  # the hourly limit now holds for the root
    e.make(theirs, 'later/f.txt', days=16)
    out = e.scratch('sweep', cwd=here)
    lines = out.stdout.strip().splitlines()
    named = [line for line in lines if line.startswith(os.path.basename(e.folder(there)) + '\t')]
    check(out.returncode == 0 and len(named) == 1 and f'{theirs}/later' in named[0] and 'idle 16 days' in named[0],
          f'sweep ignores the hourly limit and prints repo folder, path, size, idle days per entry: {out.stdout}{out.stderr}')
    check(not os.path.exists(f'{theirs}/later') and os.path.exists(f'{theirs}/recent/f.txt'), 'sweep applies the 14-day rule')
    again = e.scratch('sweep', cwd=here)
    check(again.returncode == 0 and again.stdout.strip() == 'nothing to sweep', f'an empty sweep says so: {again.stdout}')


@test
def sweep_skips_a_locked_repository_and_concurrent_scans_corrupt_nothing(e: Env):
    here, there, mine, theirs = two_repos_with_idle_entries(e)
    for i in range(30):
        e.make(mine, f'bulk{i}/f.txt', days=15)
        e.make(theirs, f'bulk{i}/f.txt', days=15)
    with holding(scan_lock(e, there)):
        out = e.scratch('sweep', cwd=here)
    check(out.returncode == 0 and os.path.exists(f'{theirs}/old') and not os.path.exists(f'{mine}/old'),
          f'a repository under its scan lock is skipped, the others swept: {out.stdout}{out.stderr}')
    # Two public sweeps at once, without the command's trash purge: on the test's skewed clock a purge takes a trash entry
    # still being built (its wrapper has no time stored yet and looks weeks old), which is not what this test is about.
    sweep = ('import importlib.machinery as m, importlib.util as u, sys\n'
             'spec = u.spec_from_loader("scratch", m.SourceFileLoader("scratch", sys.argv[1]))\n'
             'module = u.module_from_spec(spec); spec.loader.exec_module(module)\n'
             'module.purge_trash = lambda: None\n'
             'sys.exit(module.main(["sweep"]))')
    runs = [subprocess.Popen([sys.executable, '-B', '-c', sweep, SCRATCH], cwd=here, env=e.environ(), stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True) for _ in range(2)]
    results = [r.communicate(timeout=HANG_GUARD) + (r.returncode,) for r in runs]
    check(all(r[2] == 0 for r in results), f'two sweeps together both exit 0: {results}')
    trash = [(repo, n) for repo in os.listdir(f'{e.root}/.trash') for n in os.listdir(f'{e.root}/.trash/{repo}')]
    check(len(trash) == 62 and len(set(trash)) == 62, f'every idle entry is trashed once: {len(trash)}')
    incomplete = [t for t in trash if not os.path.exists(f'{e.root}/.trash/{t[0]}/{t[1]}/data/f.txt')
                  or not all(os.path.getsize(f'{e.root}/.trash/{t[0]}/{t[1]}/{n}') for n in ('origin', 'trashed', 'size'))]
    check(not incomplete, f'every trash entry holds its payload and complete records: {incomplete}')
    locks = [str(p) for p in Path(f'{e.root}/.cache').glob('*/scan.lock*')]
    check(not any(held(lock) for lock in locks) and all(Path(lock).name == 'scan.lock' for lock in locks),
          f'no scan lock stays held, none is left under another name: {locks}')
    check(os.path.exists(f'{theirs}/recent/f.txt') and os.path.exists(f'{theirs}/fresh.txt'), 'recent entries stay')


# A command that leaves a marker file when it reaches the trash lock's wait ("wait": it is about to block on it) or after
# a non-waiting try ("busy" or "free").
COMPETITOR = ('import importlib.machinery as m, importlib.util as u, sys\n'
              'spec = u.spec_from_loader("scratch", m.SourceFileLoader("scratch", sys.argv[1]))\n'
              'module = u.module_from_spec(spec); spec.loader.exec_module(module)\n'
              'marker, real = sys.argv[2], module.lock_file\n'
              'def reaching(lock, wait=False):\n'
              '    if wait:\n'
              '        open(marker, "w").write("wait")\n'
              '    fd = real(lock, wait)\n'
              '    if not wait and str(lock).endswith(".trash.lock"):\n'
              '        open(marker, "w").write("busy" if fd is None else "free")\n'
              '    return fd\n'
              'module.lock_file = reaching\n'
              'sys.exit(module.main(sys.argv[3:]))')

# Driver-side helpers: start a competitor, wait until it reached the lock, probe whether the lock is held.
COMPETITOR_HELPERS = ('import fcntl, os, subprocess, sys, time\n'
                      'def command(marker, *args):\n'
                      '    return subprocess.Popen([sys.executable, "-B", "-c", COMPETITOR, sys.argv[1], marker, *args],\n'
                      '                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)\n'
                      'def reached(p, marker):\n'
                      '    deadline = time.time() + 120\n'
                      '    while not os.path.exists(marker) and p.poll() is None and time.time() < deadline:\n'
                      '        time.sleep(0.01)\n'
                      '    assert os.path.exists(marker), "the competitor ended or timed out before reaching the trash lock"\n'
                      'def held(lock):\n'
                      '    fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)\n'
                      '    try:\n'
                      '        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n'
                      '        return False\n'
                      '    except BlockingIOError:\n'
                      '        return True\n'
                      '    finally:\n'
                      '        os.close(fd)\n')


def paused_purge(e: Env, scenario: str) -> tuple[str, str, dict]:
    """Purge A passes the age check of the expired trash entry `old` and pauses (a hook on trashed_at), holding the trash
    lock. Meanwhile, in the scenario `purge`, another purge runs to its end (it skips: the lock is busy); in `restore`,
    `restore old` starts and is awaited at the lock's wait; then a command trashes a fresh `old` payload, awaited the same
    way; A then resumes. Returns the trash folder, the fresh payload's origin and the competitors' exit codes."""
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'old/f.txt', body='expired')
    entry = age_entry(e.scratch('trash', f'{mine}/old', cwd=repo).stdout.strip(), 8)
    e.make(mine, 'again/old/f.txt', body='fresh')  # trashed while A is paused, under the same name
    lock = f'{e.root}/.cache/.trash.lock'
    drive = (COMPETITOR_HELPERS +
             'import importlib.machinery as m, importlib.util as u, json\n'
             'spec = u.spec_from_loader("scratch", m.SourceFileLoader("scratch", sys.argv[1]))\n'
             'module = u.module_from_spec(spec); spec.loader.exec_module(module)\n'
             'scenario, fresh, lock, marks = sys.argv[2:6]\n'
             'real, paused, started = module.trashed_at, [], {}\n'
             'def hook(entry):\n'
             '    held_time = real(entry)\n'
             '    if not paused:\n'
             '        paused.append(1)\n'
             '        assert held(lock), "the purge decides under the trash lock"\n'
             '        if scenario == "purge":\n'
             '            started["purge"] = command(marks + "/purge", "list")  # a purge never waits: it ends\n'
             '            started["purge"].wait(120)\n'
             '            assert open(marks + "/purge").read() == "busy", "the competing purge found the trash lock busy"\n'
             '        else:\n'
             '            started["restore"] = command(marks + "/restore", "restore", "old")\n'
             '            reached(started["restore"], marks + "/restore")\n'
             '        started["trash"] = command(marks + "/trash", "trash", fresh)\n'
             '        reached(started["trash"], marks + "/trash")\n'
             '    return held_time\n'
             'module.trashed_at = hook\n'
             'module.purge_trash()\n'
             'print(json.dumps({k: [*p.communicate(timeout=120), p.returncode] for k, p in started.items()}))')
    marks = f'{e.tmp}/marks'
    os.makedirs(marks)
    out = subprocess.run([sys.executable, '-B', '-c', f'COMPETITOR = {COMPETITOR!r}\n' + drive, SCRATCH, scenario,
                          f'{mine}/again/old', lock, marks], cwd=repo, env=e.environ(), capture_output=True, text=True,
                         timeout=HANG_GUARD)
    check(out.returncode == 0, f'the driven commands end cleanly: {out.stdout}{out.stderr}')
    codes = json.loads(out.stdout.splitlines()[-1]) if out.returncode == 0 else {}
    return os.path.dirname(entry), f'{mine}/again/old', codes


def fresh_payloads(trash: str) -> list[str]:
    return [Path(f'{trash}/{n}/data/f.txt').read_text() for n in os.listdir(trash)
            if not n.startswith('.') and os.path.exists(f'{trash}/{n}/data/f.txt')]


@test
def a_purge_paused_after_its_age_check_never_deletes_a_reused_trash_name(e: Env):
    trash, _, codes = paused_purge(e, 'purge')
    check({k: v[2] for k, v in codes.items()} == {'purge': 0, 'trash': 0}, f'the competitors end cleanly: {codes}')
    check('fresh' in fresh_payloads(trash), f'the payload trashed after the age check survives: {os.listdir(trash)}')


@test
def a_restore_while_a_purge_is_paused_never_frees_its_name_for_reuse(e: Env):
    trash, origin, codes = paused_purge(e, 'restore')
    # Restore and trash both wait for A's lock and take it in either order: restore finds no `old` (A deleted it: exit 2)
    # or, after the trash, takes the fresh entry back (exit 0).
    back = os.path.exists(f'{origin}/f.txt') and Path(f'{origin}/f.txt').read_text() == 'fresh'
    check(codes['trash'][2] == 0 and codes['restore'][2] == (0 if back else 2), f'the competitors end as their order says: {codes}')
    check('fresh' in fresh_payloads(trash) or back, f'the payload trashed after the age check survives: {os.listdir(trash)}')


@test
def a_restore_holds_its_trash_name_from_selection_to_wrapper_removal(e: Env):
    """Restore has moved the payload and pauses before its cleanup (a hook on os.rename); then a purge runs to the end, a
    trash of a fresh payload starts (it ends first unless restore holds the trash lock), and restore resumes."""
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'old/f.txt', body='expired')
    entry = e.scratch('trash', f'{mine}/old', cwd=repo).stdout.strip()
    e.make(mine, 'again/old/f.txt', body='fresh')
    drive = (COMPETITOR_HELPERS +
             'import importlib.machinery as m, importlib.util as u, json\n'
             'spec = u.spec_from_loader("scratch", m.SourceFileLoader("scratch", sys.argv[1]))\n'
             'module = u.module_from_spec(spec); spec.loader.exec_module(module)\n'
             'entry, fresh, lock, marks = sys.argv[2:6]\n'
             'real, outcome = os.rename, {}\n'
             'def hook(source, target):\n'
             '    real(source, target)\n'
             '    if str(source) == entry + "/data" and "purge" not in outcome:\n'
             '        open(entry + "/trashed", "w").write(f"{time.time() - 8 * 86400}\\n")  # expired from here on\n'
             '        assert held(lock), "restore holds the trash lock"\n'
             '        purge = command(marks + "/purge", "list")  # a purge never waits: it ends\n'
             '        outcome["purge"] = purge.communicate(timeout=120)[1], purge.returncode\n'
             '        assert open(marks + "/purge").read() == "busy", "the competing purge found the trash lock busy"\n'
             '        outcome["trash"] = command(marks + "/trash", "trash", fresh)\n'
             '        reached(outcome["trash"], marks + "/trash")\n'
             'os.rename = hook\n'
             'code = module.main(["restore", os.path.basename(entry)])\n'
             'os.rename = real\n'
             'out, err = outcome["trash"].communicate(timeout=120)\n'
             'print(json.dumps({"restore": code, "purge": outcome["purge"], "trash": [out.strip(), err, outcome["trash"].returncode]}))')
    marks = f'{e.tmp}/marks'
    os.makedirs(marks)
    out = subprocess.run([sys.executable, '-B', '-c', f'COMPETITOR = {COMPETITOR!r}\n' + drive, SCRATCH, entry,
                          f'{mine}/again/old', f'{e.root}/.cache/.trash.lock', marks], cwd=repo, env=e.environ(), capture_output=True, text=True, timeout=HANG_GUARD)
    check(out.returncode == 0, f'the driven commands end cleanly: {out.stdout}{out.stderr}')
    result = json.loads(out.stdout.splitlines()[-1])  # after restore's own line
    check(result['restore'] == 0 and Path(f'{mine}/old/f.txt').read_text() == 'expired', f'restore brings the old payload back: {result}')
    check(result['purge'][1] == 0, f'the purge ends cleanly: {result}')
    fresh, _, code = result['trash']
    check(code == 0 and os.path.exists(f'{fresh}/data/f.txt') and Path(f'{fresh}/data/f.txt').read_text() == 'fresh'
          and not os.path.exists(f'{mine}/again/old'), f'the fresh payload stays in the trash entry trash printed: {result}')


@test
def a_trash_lock_that_cannot_be_opened_is_reported_not_skipped_silently(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, 'f/f.txt')
    check(e.scratch('trash', f'{mine}/f', cwd=repo).returncode == 0, 'trashed')
    lock = f'{e.root}/.cache/.trash.lock'
    os.remove(lock)
    os.mkdir(lock)  # a directory cannot be opened as the lock file
    out = e.scratch('list', cwd=repo)
    check(out.returncode == 0 and 'trash purge skipped' in out.stderr, f'the skipped purge is reported: {out.stderr}')
    entry = f'{e.root}/.trash/{os.path.basename(e.folder(repo))}/f'
    out = e.scratch('restore', 'f', cwd=repo)
    check(out.returncode == 2 and os.path.exists(f'{entry}/data/f.txt') and not os.path.exists(f'{mine}/f'),
          f'restore refuses before anything moves: {out.stderr}')
    e.make(mine, 'g/f.txt')
    out = e.scratch('trash', f'{mine}/g', cwd=repo)
    check(out.returncode == 2 and os.path.exists(f'{mine}/g/f.txt'), f'trash refuses before anything moves: {out.stderr}')


# migrate

@test
def migrate_moves_scratch_folders(e: Env):
    repo = e.repo('proj')
    subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'],
                   cwd=repo, check=True, env=e.environ(False))
    tree = f'{repo}/.worktrees/wt'
    subprocess.run(['git', 'worktree', 'add', '-q', tree], cwd=repo, check=True, env=e.environ(False))
    main = f'{repo}/.scratch'
    e.make(main, 'topic/arc/f.txt', body='keep')
    os.symlink('f.txt', f'{main}/topic/arc/inside')
    os.symlink(f'{e.tmp}', f'{main}/topic/absolute')
    os.symlink('../../../outside-file', f'{main}/topic/arc/leaving')
    e.make(main, 'clash/main.txt')
    e.make(main, 'preexisting/f.txt')
    e.make(main, 'loose.txt')
    os.makedirs(f'{main}/emptyclash')
    os.makedirs(f'{e.folder(repo)}/shared/emptyclash')  # macOS rename would replace an empty directory
    e.make(f'{tree}/.scratch', 'wt-topic/f.txt')
    e.make(f'{tree}/.scratch', 'clash/wt.txt')
    e.make(f'{repo}/.worktrees/.scratch', 'stray/f.txt')
    folder = e.folder(repo)
    e.make(f'{e.scratch("dir", "--shared", "preexisting", cwd=repo).stdout.strip()}', 'mine.txt')
    stamp = os.lstat(f'{main}/topic/arc/f.txt').st_mtime
    out = e.scratch('migrate', cwd=repo, session=False)
    check(out.returncode == 0, out.stderr)
    shared = f'{folder}/shared'
    check(Path(f'{shared}/topic/arc/f.txt').read_text() == 'keep' and os.lstat(f'{shared}/topic/arc/f.txt').st_mtime == stamp,
          'folders move unchanged')
    check(os.readlink(f'{shared}/topic/arc/inside') == 'f.txt' and os.readlink(f'{shared}/topic/absolute') == e.tmp, 'links keep their text')
    check(os.path.exists(f'{shared}/wt-topic/f.txt') and os.path.exists(f'{shared}/stray/f.txt'), 'worktree and stray .scratch move too')
    check(Path(f'{shared}/clash/main.txt').exists() and Path(f'{tree}/.scratch/clash/wt.txt').exists(), 'the first clash winner moves, the other stays')
    check(Path(f'{main}/preexisting/f.txt').exists() and Path(f'{shared}/preexisting/mine.txt').exists(), 'an existing shared folder is not merged')
    check(Path(f'{main}/loose.txt').exists(), 'loose files stay')
    check(os.path.isdir(f'{main}/emptyclash'), 'a clash with an empty folder is still a clash')
    for needle in (f'{tree}/.scratch/clash', f'{main}/preexisting', f'{main}/emptyclash', f'{main}/loose.txt', f'{shared}/topic/arc/leaving'):
        check(needle in out.stdout, f'{needle} must be listed:\n{out.stdout}')
    check(f'{shared}/topic/arc/inside' not in out.stdout and f'{shared}/topic/absolute' not in out.stdout, 'working links are not listed')
    check(not os.path.exists(f'{repo}/.worktrees/.scratch'), 'an emptied .scratch is removed')
    again = e.scratch('migrate', cwd=repo, session=False)
    check('moved ' not in again.stdout, f'a second run moves nothing:\n{again.stdout}')


@test
def migrate_runs_the_expiry_scan_at_once(e: Env):
    e.skew = 20
    repo = e.repo('proj')
    main = f'{repo}/.scratch'
    e.make(main, 'stale/f.txt', days=20, body='x' * 3000)
    e.make(main, 'recent/f.txt')
    out = e.scratch('migrate', cwd=repo, session=False)
    shared = f'{e.folder(repo)}/shared'
    check(out.returncode == 0, out.stderr)
    check(not os.path.exists(f'{shared}/stale') and os.path.exists(f'{shared}/recent/f.txt'),
          'the old folder is trashed, the recent one stays in shared/')
    row = next((l for l in lines(out) if l.startswith('trashed ')), '')
    columns = row.split('\t')
    check(len(columns) == 4 and columns[0] == 'trashed stale' and 'KB' in columns[1] and columns[2] == 'idle 20 days'
          and columns[3] == f'{shared}/stale', f'trashed row: {out.stdout!r}')
    check('scratch restore <name' in out.stdout and '7 days' in out.stdout, f'restore hint: {out.stdout!r}')
    check([l.split('\t')[0] for l in lines(out) if l.startswith('trashed ')] == ['trashed stale'], 'only the old one is reported')  # the name column: the row's path holds the random temp dir
    check(e.scratch('restore', 'stale', cwd=repo).returncode == 0 and os.path.exists(f'{shared}/stale/f.txt'), 'it restores')


@test
def migrate_finds_nested_scratch_folders(e: Env):
    repo = e.repo('proj')
    subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'],
                   cwd=repo, check=True, env=e.environ(False))
    tree = f'{repo}/.worktrees/wt'
    subprocess.run(['git', 'worktree', 'add', '-q', tree], cwd=repo, check=True, env=e.environ(False))
    outside = f'{e.tmp}/wt-elsewhere'  # a worktree outside the main tree is found through the worktree list
    subprocess.run(['git', 'worktree', 'add', '-q', outside, '-b', 'other'], cwd=repo, check=True, env=e.environ(False))
    e.make(f'{repo}/.scratch', 'clash/root.txt')
    e.make(f'{repo}/base/.scratch', 'clash/nested.txt')
    e.make(f'{repo}/base/.scratch', 'only-nested/f.txt')
    e.make(f'{tree}/deep/er/.scratch', 'in-worktree/f.txt')
    e.make(f'{outside}/sub/.scratch', 'in-outside/f.txt')
    e.make(f'{repo}/.scratch/keep/.scratch', 'inner/f.txt')  # a .scratch inside a .scratch is content
    e.make(f'{repo}/node_modules/pkg/.scratch', 'dep/f.txt')
    e.make(f'{repo}/.git/hooks/.scratch', 'git/f.txt')
    real = f'{e.tmp}/linked-target'
    e.make(f'{real}/.scratch', 'via-link/f.txt')
    os.symlink(real, f'{repo}/linkdir')
    out = e.scratch('migrate', cwd=repo, session=False)
    shared = f'{e.folder(repo)}/shared'
    check(out.returncode == 0, out.stderr)
    for name in ('clash', 'only-nested', 'in-worktree', 'in-outside', 'keep'):
        check(os.path.isdir(f'{shared}/{name}'), f'{name} moved:\n{out.stdout}')
    check(os.path.exists(f'{shared}/keep/.scratch/inner/f.txt'), 'the inner .scratch moved as content of keep')
    check(Path(f'{shared}/clash/root.txt').exists() and Path(f'{repo}/base/.scratch/clash/nested.txt').exists(),
          'the shallower source wins a clash, the other stays')
    check(f'{repo}/base/.scratch/clash' in out.stdout and 'name clash' in out.stdout, f'the clash names its source:\n{out.stdout}')
    check(f'moved {repo}/base/.scratch/only-nested ->' in out.stdout, f'a moved entry shows its source:\n{out.stdout}')
    check(os.path.exists(f'{repo}/node_modules/pkg/.scratch/dep/f.txt') and os.path.exists(f'{repo}/.git/hooks/.scratch/git/f.txt'),
          'node_modules and .git are not walked')
    check(os.path.exists(f'{real}/.scratch/via-link/f.txt') and not os.path.exists(f'{shared}/via-link'), 'symlinks are not followed')
    check(f'{repo}/.scratch/keep/.scratch' not in out.stdout and 'skipped (not a plain folder' not in out.stdout,
          f'a .scratch inside a .scratch is no source, no folder is a source twice:\n{out.stdout}')
    check(out.stdout.count('moved ') == 5, f'each entry moves once (no double count through the worktree list):\n{out.stdout}')


@test
def migrate_does_not_follow_a_symlinked_scratch(e: Env):
    repo = e.repo('proj')
    elsewhere = f'{e.tmp}/elsewhere'
    e.make(elsewhere, 'topic/f.txt')
    os.symlink(elsewhere, f'{repo}/.scratch')
    out = e.scratch('migrate', cwd=repo, session=False)
    check(os.path.exists(f'{elsewhere}/topic/f.txt') and f'{repo}/.scratch' in out.stdout, f'not followed, but listed: {out.stdout}')
    check(not os.path.exists(f'{e.folder(repo)}/shared/topic'), 'nothing is moved out of a linked .scratch')


@test
def trash_dot_named_entry_restores_and_purges(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    e.make(mine, '.venv/f.txt', body='v')
    entry = e.scratch('trash', f'{mine}/.venv', cwd=repo).stdout.strip()
    check(entry and not os.path.basename(entry).startswith('.'), f'a trash name never starts with a dot: {entry!r}')
    check(Path(f'{entry}/origin').read_text().strip() == f'{mine}/.venv', 'the origin keeps the dot name')
    check(os.path.basename(entry) in e.scratch('restore', cwd=repo).stdout, 'the dot entry is listed')
    for name in ('.venv', 'venv'):
        out = e.scratch('restore', name, cwd=repo)
        check(out.returncode == 0 and Path(f'{mine}/.venv/f.txt').read_text() == 'v', f'restore {name!r}: {out.stderr!r}')
        entry = e.scratch('trash', f'{mine}/.venv', cwd=repo).stdout.strip()
    entry = age_entry(entry, 8)
    e.scratch('list', cwd=repo)
    check(not os.path.exists(entry) and e.scratch('restore', cwd=repo).stdout == '', 'a dot entry is purged after seven days')


@test
def session_actor_comes_from_the_registry_for_codex(e: Env):
    repo = e.repo('proj')
    codex = {'CODEX_SESSION_ID': 'sess-0003-codex001', 'CODEX_THREAD_ID': 'thread-0003-thread01'}
    out = e.scratch('dir', cwd=repo, session=False, **codex)
    check(out.returncode == 0 and out.stdout.strip() == f'{e.folder(repo)}/sessions/codex001', f'{out.stdout!r} {out.stderr!r}')
    same = e.scratch('dir', cwd=repo, session=False, CODEX_SESSION_ID='sess-0003-codex001')
    check(same.stdout == out.stdout, 'a Codex thread shares its session folder')
    alone = e.scratch('dir', cwd=repo, session=False, CODEX_THREAD_ID='thread-0003-thread01')
    check(alone.returncode == 2, 'a thread id without a session id is no session (as the registry judges)')


@test
def races_and_unreadable_folders_end_in_messages(e: Env):
    repo = e.repo('proj')
    mine = e.session_dir(repo)
    # restore: the origin cannot be recreated
    e.make(mine, 'x/f.txt')
    entry = e.scratch('trash', f'{mine}/x', cwd=repo).stdout.strip()
    Path(f'{entry}/origin').write_text(f'{mine}/blocker/x\n')
    Path(f'{mine}/blocker').write_text('a file where a folder is needed')
    out = e.scratch('restore', os.path.basename(entry), cwd=repo)
    check(out.returncode == 2 and 'Traceback' not in out.stderr and os.path.exists(f'{entry}/data'), f'restore: {out.returncode} {out.stderr!r}')
    # restore: the entry vanished between listing and moving (a purge took it)
    shutil.rmtree(entry)
    check(e.scratch('restore', os.path.basename(entry), cwd=repo).returncode == 2, 'a vanished entry is refused')
    # over-long names
    long_name = 'n' * 255
    e.make(mine, long_name, body='keep')
    first = e.scratch('trash', f'{mine}/{long_name}', cwd=repo)
    check(first.returncode == 0, f'a 255-character name fits the trash: {first.stderr!r}')
    e.make(mine, long_name, body='keep')
    out = e.scratch('trash', f'{mine}/{long_name}', cwd=repo)  # the -2 suffix does not fit
    check(out.returncode == 2 and 'Traceback' not in out.stderr and os.path.exists(f'{mine}/{long_name}'), f'long name: {out.stderr!r}')
    out = e.scratch('dir', '--shared', 'n' * 300, cwd=repo)
    check(out.returncode == 2 and 'Traceback' not in out.stderr, f'long --shared: {out.stderr!r}')
    if os.geteuid() == 0:
        return
    # an unreadable session folder is skipped, the rest is listed
    e.make(mine, 'seen/f.txt')
    hidden = f'{e.folder(repo)}/sessions/hidden0'
    e.make(hidden, 'f.txt')
    os.chmod(hidden, 0)
    try:
        out = e.scratch('list', cwd=repo)
        check(out.returncode == 0 and 'Traceback' not in out.stderr and f'{mine}/seen' in out.stdout and 'hidden0' in out.stderr,
              f'list: {out.returncode} {out.stdout!r} {out.stderr!r}')
    finally:
        os.chmod(hidden, 0o700)
    # migrate: an unreadable folder inside a moved folder does not stop the run
    main = f'{repo}/.scratch'
    e.make(main, 'topic/locked/f.txt')
    e.make(main, 'second/f.txt')
    os.chmod(f'{main}/topic/locked', 0)
    try:
        out = e.scratch('migrate', cwd=repo, session=False)
        check(out.returncode == 0 and 'Traceback' not in out.stderr and 'second' in out.stdout
              and os.path.isdir(f'{e.folder(repo)}/shared/second'), f'migrate: {out.stdout!r} {out.stderr!r}')
        check('locked' in out.stdout, f'the unchecked folder is named: {out.stdout!r}')
    finally:
        for top, dirs, _ in os.walk(e.folder(repo)):
            for d in dirs:
                os.chmod(os.path.join(top, d), 0o700)


@test
def migrate_lists_absolute_links_into_the_moved_scratch(e: Env):
    repo = e.repo('proj')
    main = f'{repo}/.scratch'
    e.make(main, 'topic/f.txt')
    e.make(main, 'other/f.txt')
    e.make(main, 'kept/f.txt')
    os.makedirs(f'{e.folder(repo)}/shared/kept')  # a clash: kept stays in .scratch
    os.symlink(f'{main}/other/f.txt', f'{main}/topic/into-moved')
    os.symlink(f'{main}/kept/f.txt', f'{main}/topic/into-staying')
    os.symlink('../other/f.txt', f'{main}/topic/sibling')
    os.symlink(f'{main}/gone.txt', f'{main}/topic/dangling')
    out = e.scratch('migrate', cwd=repo, session=False)
    shared = f'{e.folder(repo)}/shared'
    check(out.returncode == 0, out.stderr)
    check(f'{shared}/topic/into-moved' in out.stdout, f'an absolute link into a moved folder is listed:\n{out.stdout}')
    for name in ('into-staying', 'sibling', 'dangling'):
        check(f'{shared}/topic/{name}' not in out.stdout, f'{name} still works or was already broken:\n{out.stdout}')



# board-migrate's path rewrite (skills/board-migrate/scripts/rewrite-scratch-paths.py)

REWRITE = HERE.parent / 'skills' / 'board-migrate' / 'scripts' / 'rewrite-scratch-paths.py'
REWRITE_BOARD = """#!{python}
import json, os, sys
args = sys.argv[1:]
if args[:2] == ['bd', 'export']:
    print(open(os.environ['FAKE_EXPORT']).read(), end='')
elif args[:2] == ['bd', 'memories'] and '--json' in args:
    print(open(os.environ['FAKE_MEMORIES']).read())
elif args[:2] == ['field', 'export']:  # the board's field flow: one file per named field, the old text in it
    rows = {r['id']: r for r in map(json.loads, open(os.environ['FAKE_EXPORT']).read().splitlines()) if 'id' in r}
    names = [args[i + 1] for i, a in enumerate(args) if a == '--field']
    folder = os.path.join(os.path.dirname(os.environ['FAKE_WRITES']), 'fields-' + args[2])
    os.makedirs(folder, exist_ok=True)
    for name in names:
        path = os.path.join(folder, name + '.md')
        open(path, 'w').write(rows[args[2]].get({'acceptance': 'acceptance_criteria'}.get(name, name)) or '')
        print(path)
elif args[:2] == ['field', 'apply']:
    folder = os.path.join(os.path.dirname(os.environ['FAKE_WRITES']), 'fields-' + args[2])
    names = [args[i + 1] for i, a in enumerate(args) if a == '--field']
    with open(os.environ['FAKE_WRITES'], 'a') as f:
        f.write(json.dumps(['field', 'apply', args[2], {name: open(os.path.join(folder, name + '.md')).read() for name in names}]) + '\\n')
elif args[:4] == ['bd', '--raw', '--yes', 'remember']:
    with open(os.environ['FAKE_WRITES'], 'a') as f:
        f.write(json.dumps(args) + '\\n')
else:
    sys.exit(2)
"""


@test
def rewrite_paths_maps_live_items_and_memories(e: Env):
    home_repo = f'{e.home}/proj'
    os.makedirs(home_repo)
    subprocess.run(['git', 'init', '-q', home_repo], check=True, env=e.environ(False))
    state = f'{e.home}/.local/state'
    e.make(f'{home_repo}/.scratch', 'overhaul/plan.md')
    out = e.scratch('migrate', cwd=home_repo, session=False, XDG_STATE_HOME=state)
    check(out.returncode == 0 and 'moved ' in out.stdout, out.stdout + out.stderr)
    log = f'{e.tmp}/migrate.log'
    Path(log).write_text(out.stdout)
    real = os.path.realpath(home_repo)
    new = '~/.local/state/agents/scratch/' + real.replace('/', '-') + '/shared/overhaul'
    records = f'{e.home}/.local/share/agents/decisions/proj'
    rows = [
        {'id': 'p-1', 'status': 'open', 'issue_type': 'task', 'title': 't',
         'description': 'see .scratch/overhaul/plan.md and `' + real + '/.scratch/overhaul`', 'notes': 'keeps .scratch/overhauled/x',
         'design': '~/proj/.scratch/overhaul/plan.md', 'acceptance_criteria': ''},
        {'id': 'p-2', 'status': 'closed', 'issue_type': 'task', 'description': '.scratch/overhaul/plan.md'},
        {'id': 'p-3', 'status': 'decided', 'issue_type': 'decision', 'description': '.scratch/overhaul/plan.md'},
        {'id': 'p-4', 'status': 'open', 'issue_type': 'decision', 'description': 'record: .scratch/decided/r1.md'},
        {'_type': 'memory', 'key': 'x', 'value': 'not an issue'},
    ]
    Path(f'{e.tmp}/export.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
    Path(f'{e.tmp}/memories.json').write_text(json.dumps({'m1': 'evidence in .scratch/overhaul/plan.md', 'm2': 'no path', 'schema_version': 1}))
    board = f'{e.tmp}/rewrite-board'
    Path(board).write_text(REWRITE_BOARD.replace('{python}', sys.executable))
    os.chmod(board, 0o755)
    writes = f'{e.tmp}/writes.jsonl'
    env = e.environ(False, AGENT_BOARD_COMMAND=board, FAKE_EXPORT=f'{e.tmp}/export.jsonl',
                    FAKE_MEMORIES=f'{e.tmp}/memories.json', FAKE_WRITES=writes)

    def run(*args):
        record_log = f'{e.tmp}/records.log'
        Path(record_log).write_text(f'moved {real}/.scratch/decided -> {records}\n')
        return subprocess.run([sys.executable, '-B', str(REWRITE), '--moves', log, '--moves', record_log, *args],
                              cwd=home_repo, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=HANG_GUARD)

    dry = run()
    check(dry.returncode == 0, dry.stderr)
    check(not os.path.exists(writes), 'a dry run writes nothing')
    check('p-1' in dry.stdout and 'p-4' in dry.stdout and 'm1' in dry.stdout, f'the dry run names what it would change:\n{dry.stdout}')
    check(f'.scratch/overhaul -> {new}' in dry.stdout, f'the dry run shows each old -> new form:\n{dry.stdout}')
    for kept in ('p-2', 'p-3', 'm2'):
        # a bare substring would match a temp path fragment (test-scratch.<random>): match the id only as a token
        check(not re.search(rf'(?<![\w./-]){re.escape(kept)}(?![\w./-])', dry.stdout), f'{kept} stays as written:\n{dry.stdout}')
    applied = run('--apply')
    check(applied.returncode == 0, applied.stderr)
    done = [json.loads(line) for line in Path(writes).read_text().splitlines()]
    by = {(w[2] if w[0] == 'field' else w[w.index('--key') + 1]): w for w in done}
    fields = {k: w[3] for k, w in by.items() if w[0] == 'field'}
    check(sorted(by) == ['m1', 'p-1', 'p-4'], f'writes only the live items and memories with paths: {done}')
    one = fields['p-1']
    check(one.get('description') == f'see {new}/plan.md and `{new}`', f'relative and absolute forms, through the field files: {by["p-1"]}')
    check(one.get('design') == f'{new}/plan.md', f'the ~ form: {one}')
    check(sorted(one) == ['description', 'design'], f'unchanged fields are not written (a longer name is no match): {one}')
    check(fields['p-4'].get('description') == 'record: ~/.local/share/agents/decisions/proj/r1.md', f'a second --moves log maps record moves: {fields["p-4"]}')
    check(by['m1'][-2:] == ['--', f'evidence in {new}/plan.md'], f'the memory is rewritten under its key, after --: {by["m1"]}')



@test
def rewrite_paths_resolves_a_relative_form_of_several_checkouts_by_what_exists(e: Env):
    repo = e.repo('amb')
    real = os.path.realpath(repo)
    tree = f'{real}/.worktrees/w'
    subprocess.run(['git', 'init', '-q', tree], check=True, env=e.environ(False))
    main_new, tree_new = f'{e.tmp}/data/main-role', f'{e.tmp}/data/w-role'
    e.make(main_new, 'only-main.md')
    e.make(main_new, 'both.md')
    e.make(tree_new, 'both.md')
    log = f'{e.tmp}/amb.log'
    Path(log).write_text(f'moved {real}/.scratch/role -> {main_new}\nmoved {tree}/.scratch/role -> {tree_new}\n')
    text = f'see .scratch/role/only-main.md, .scratch/role/both.md and {tree}/.scratch/role/y.md'
    rows = [{'id': 'a-1', 'status': 'open', 'issue_type': 'task', 'description': text}]
    Path(f'{e.tmp}/amb.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
    Path(f'{e.tmp}/amb-mem.json').write_text('{}')
    board = f'{e.tmp}/amb-board'
    Path(board).write_text(REWRITE_BOARD.replace('{python}', sys.executable))
    os.chmod(board, 0o755)
    writes = f'{e.tmp}/amb-writes.jsonl'
    env = e.environ(False, AGENT_BOARD_COMMAND=board, FAKE_EXPORT=f'{e.tmp}/amb.jsonl', FAKE_MEMORIES=f'{e.tmp}/amb-mem.json', FAKE_WRITES=writes)
    run = lambda *a: subprocess.run([sys.executable, '-B', str(REWRITE), '--moves', log, *a], cwd=repo, env=env,
                                    capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=HANG_GUARD)
    dry = run()
    check(dry.returncode == 0 and f'ambiguous .scratch/role/both.md: {main_new} | {tree_new}' in dry.stdout,
          f'a relative path present in several moved checkouts is named with their targets:\n{dry.stdout}{dry.stderr}')
    check(run('--apply').returncode == 0, 'apply')
    done = [json.loads(line) for line in Path(writes).read_text().splitlines()]
    want = f'see {main_new}/only-main.md, .scratch/role/both.md and {tree_new}/y.md'
    check(done == [['field', 'apply', 'a-1', {'description': want}]],
          f'the path one target holds and the absolute form are rewritten, the ambiguous one left: {done}')


def rewrite_reports(e: Env, texts: list[str], moves: str, memory: str = '') -> dict:
    """Run the path rewriter over one open item per text (plus a closed one citing .scratch/closed-only, and a
    memory) and return {'dry': stdout, 'apply': stdout} after checking both exit 0."""
    rows = [{'id': f'r-{n}', 'status': 'open', 'issue_type': 'task', 'description': text} for n, text in enumerate(texts)]
    rows.append({'id': 'r-closed', 'status': 'closed', 'issue_type': 'task', 'description': '.scratch/closed-only'})
    Path(f'{e.tmp}/rep.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
    Path(f'{e.tmp}/rep-mem.json').write_text(json.dumps({'m': memory} if memory else {}))
    log, board = f'{e.tmp}/rep.log', f'{e.tmp}/rep-board'
    Path(log).write_text(moves)
    Path(board).write_text(REWRITE_BOARD.replace('{python}', sys.executable))
    os.chmod(board, 0o755)
    env = e.environ(False, AGENT_BOARD_COMMAND=board, FAKE_EXPORT=f'{e.tmp}/rep.jsonl', FAKE_MEMORIES=f'{e.tmp}/rep-mem.json',
                    FAKE_WRITES=f'{e.tmp}/rep-writes.jsonl')
    out = {}
    for mode, args in (('dry', []), ('apply', ['--apply'])):
        done = subprocess.run([sys.executable, '-B', str(REWRITE), '--moves', log, *args], cwd=e.work, env=env,
                              capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=HANG_GUARD)
        check(done.returncode == 0, f'{mode}: the reports never change the exit code: {done.returncode} {done.stderr}')
        out[mode] = done.stdout
    return out


@test
def rewrite_paths_reports_new_paths_that_do_not_exist(e: Env):
    real = os.path.realpath(e.work)
    kept, trashed = f'{e.tmp}/data/kept', f'{e.tmp}/data/trashed'
    e.make(kept, 'here.md')
    out = rewrite_reports(e, ['.scratch/kept/here.md and .scratch/kept/lost.md and .scratch/trashed/x.md.',
                              'again .scratch/trashed/x.md and .scratch/trashed'],
                          f'moved {real}/.scratch/kept -> {kept}\nmoved {real}/.scratch/trashed -> {trashed}\n')
    for mode, text in out.items():
        check(f'missing {trashed}/x.md: 2 items (scratch restore trashed)' in text, f'{mode}: a missing target with its item count:\n{text}')
        check(f'missing {trashed}: 1 items (scratch restore trashed)' in text, f'{mode}: the bare folder form:\n{text}')
        check(f'missing {kept}/lost.md: 1 items (scratch restore kept)' in text, f'{mode}: a missing path below an existing folder:\n{text}')
        check(f'{kept}/here.md:' not in text and f'missing {kept}:' not in text, f'{mode}: an existing target is not reported:\n{text}')
        check('items, 0 memories' in text, f'{mode}: the summary line stays:\n{text}')


@test
def rewrite_paths_reports_scratch_names_with_no_move(e: Env):
    real = os.path.realpath(e.work)
    moved = f'{e.tmp}/data/moved'
    e.make(moved, 'a.md')
    tree = f'{real}/.worktrees/w'
    subprocess.run(['git', 'init', '-q', tree], check=True, env=e.environ(False))
    out = rewrite_reports(e, ['see .scratch/loose/a.md and .scratch/moved/a.md', 'the .scratch/loose.', 'x .scratch/loosely',
                              'and .scratch/twice/f.md'],
                          f'moved {real}/.scratch/moved -> {moved}\nmoved {real}/.scratch/twice -> {e.tmp}/d/one\n'
                          f'moved {tree}/.scratch/twice -> {e.tmp}/d/two\n', memory='from .scratch/loose')
    for mode, text in out.items():
        check('unmapped .scratch/loose: 3 items' in text, f'{mode}: a name with no move, counting items and memories:\n{text}')
        check('unmapped .scratch/loosely: 1 items' in text, f'{mode}: a longer name is its own:\n{text}')
        check('unmapped .scratch/moved' not in text and 'closed-only' not in text and 'unmapped .scratch/twice' not in text,
              f'{mode}: a moved name (even an ambiguous one) and a closed item are not reported:\n{text}')


MOVE_RECORDS = HERE.parent / 'skills' / 'board-migrate' / 'scripts' / 'move-scratch-records.py'
RECORD = '## Question\nKeep it?\n\n## Decision\nYes\n'


@test
def move_records_takes_record_files_out_by_shape(e: Env):
    repo = e.repo('rec')
    records = f'{e.tmp}/data/agents/decisions/rec'
    fake = f'{e.tmp}/protocol'
    Path(fake).write_text(f'#!/bin/sh\n[ "$1" = records ] && echo {records}\n')
    os.chmod(fake, 0o755)
    e.make(f'{repo}/.scratch', 'topic/decisions/r1-q1.md', body=RECORD)
    e.make(f'{repo}/.scratch', 'topic/log.txt')
    e.make(f'{repo}/.scratch', 'topic/notes.md', body='## Question\nonly a question\n')
    e.make(f'{repo}/packages/p/.scratch', 'd/r2.md', body=RECORD)
    env = e.environ(False, AGENT_PROTOCOL_COMMAND=fake)

    def run(*args):
        return subprocess.run([sys.executable, '-B', str(MOVE_RECORDS), *args], cwd=repo, env=env, capture_output=True,
                              text=True, stdin=subprocess.DEVNULL, timeout=HANG_GUARD)

    real = os.path.realpath(repo)
    dry = run()
    check(dry.returncode == 0 and os.path.exists(f'{repo}/.scratch/topic/decisions/r1-q1.md'), f'a dry run moves nothing: {dry.stdout}{dry.stderr}')
    check(f'would move {real}/.scratch/topic/decisions/r1-q1.md -> {records}/topic/decisions/r1-q1.md' in dry.stdout, dry.stdout)
    out = run('--apply')
    check(out.returncode == 0, out.stderr)
    check(Path(f'{records}/topic/decisions/r1-q1.md').read_text() == RECORD, 'the record moves under its .scratch-relative path')
    check(Path(f'{records}/packages/p/d/r2.md').is_file(), 'a nested .scratch keeps its place below the checkout')
    for kept in ('topic/log.txt', 'topic/notes.md'):
        check(os.path.exists(f'{repo}/.scratch/{kept}'), f'{kept} is no record and stays for scratch migrate')
    check(f'moved {real}/.scratch/topic/decisions/r1-q1.md -> {records}/topic/decisions/r1-q1.md' in out.stdout, f'moved lines for the path helper:\n{out.stdout}')
    e.make(f'{repo}/.scratch', 'topic/decisions/r1-q1.md', body=RECORD + 'changed\n')
    again = run('--apply')
    check(os.path.exists(f'{repo}/.scratch/topic/decisions/r1-q1.md') and Path(f'{records}/topic/decisions/r1-q1.md').read_text() == RECORD,
          f'an existing record is never overwritten: {again.stdout}')
    check('skipped (exists' in again.stdout, again.stdout)

CONVERT = HERE.parent / 'skills' / 'board-migrate' / 'scripts' / 'convert-design-checkpoints.py'
CONVERT_BOARD = """#!{python}
import json, os, sys
path = os.environ['FAKE_STATE']
state = json.load(open(path))
args = sys.argv[1:]
state['calls'].append(args)
items = {{i['id']: i for i in state['items']}}
def save():
    json.dump(state, open(path, 'w'))
def deps(item):
    return [d for d in state['deps'] if item['id'] in (d['issue_id'], d['depends_on_id'])]
def row(item):
    return {{k: v for k, v in item.items() if k not in ('metadata', 'comments')}} | {{'dependencies': deps(item)}}
def full(item):
    return {{**item, 'dependencies': deps(item), 'comments': [{{'text': t}} for t in item.get('comments', [])]}}
def fail(text):
    print(text, file=sys.stderr)
    save()
    sys.exit(1)
raw = args[:3] == ['bd', '--raw', '--yes']
if args[:2] == ['bd', 'list']:
    found = [i for i in state['items'] if '--parent' not in args or i.get('parent') == args[args.index('--parent') + 1]]
    print(json.dumps([row(i) for i in found]))
elif args[0] == 'show':
    print(json.dumps({{i: full(items[i]) for i in args[2:]}}))
elif raw and args[3] == 'update':
    item, flags = items[args[4]], args[5:]
    if flags[-1:] == ['--json'] and len(flags) % 2 == 1 and all(flag in ('--status', '--assignee', '--unset-metadata') for flag in flags[:-1:2]):
        pairs = list(zip(flags[:-1:2], flags[1:-1:2]))
        if ('--unset-metadata', 'checkpoint') in pairs and state.get('fail_clear'):
            state['fail_clear'] -= 1
            fail('update refused')
        for flag, value in pairs:
            if flag == '--unset-metadata':
                item['metadata'].pop(value, None)
            else:
                item[flag[2:]] = value or None
    else:
        fail('unexpected raw update ' + repr(flags))
elif raw and args[3] == 'comments':
    items[args[5]].setdefault('comments', []).append(args[6])
elif raw and args[3] == 'batch':
    lines = [line.split() for line in sys.stdin.read().splitlines() if line.strip()]
    if state.get('fail_wait') and any(line[:2] == ['dep', 'add'] and line[4] == 'blocks' for line in lines):
        state['fail_wait'] -= 1
        fail('batch refused')
    for line in lines:
        if line[:2] == ['dep', 'remove']:
            state['deps'] = [d for d in state['deps'] if (d['issue_id'], d['depends_on_id']) != (line[2], line[3])]
        else:
            state['deps'].append({{'issue_id': line[2], 'depends_on_id': line[3], 'type': line[4]}})
else:
    fail('unexpected ' + repr(args))
save()
"""
CONVERT_SESSION = """#!{python}
import json, os, sys
print('lead0001' if sys.argv[1:] == ['actor'] else json.dumps({{'actor': 'lead0001', 'role': os.environ.get('TEST_ROLE', 'lead')}}))
"""


class Convert:
    """A stateful fake board (raw bd writes and the reads the conversion makes) beside a real git checkout with cr/<id> branches. The script runs from
    a copy laid out as agents/skills/board-migrate/scripts, so it finds the fake agents/bin/board beside it."""

    def __init__(self, e: Env, folder: str = 'proj'):
        self.e = e
        self.repo = f'{e.tmp}/{folder}'
        self.state_path = f'{e.tmp}/convert-state.json'
        self.mapping = f'{e.tmp}/mapping.json'
        bins = Path(e.tmp) / 'agents' / 'bin'
        scripts = Path(e.tmp) / 'agents' / 'skills' / 'board-migrate' / 'scripts'
        bins.mkdir(parents=True)
        scripts.mkdir(parents=True)
        for name, text in (('board', CONVERT_BOARD), ('session', CONVERT_SESSION)):
            (bins / name).write_text(text.format(python=sys.executable))
            (bins / name).chmod(0o755)
        self.script = scripts / CONVERT.name
        self.script.write_text(CONVERT.read_text())
        os.makedirs(self.repo)
        self.git('init', '-q', '-b', 'main')
        self.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base')
        self.state = {'items': [], 'deps': [], 'calls': []}

    def git(self, *args: str) -> str:
        return subprocess.run(['git', '-C', self.repo, *args], check=True, capture_output=True, text=True, env=self.e.environ(False)).stdout.strip()

    def branch(self, cr: str) -> None:
        self.git('branch', f'cr/{cr}')

    def item(self, id: str, type: str, status: str = 'open', parent: str | None = None, **fields) -> None:
        labels = ['kind:design'] if type == 'design' else []  # a design is a task labelled kind:design
        self.state['items'].append({'id': id, 'title': id, 'issue_type': 'task' if type == 'design' else type, 'status': status, 'parent': parent, 'metadata': {},
                                    'labels': labels, **fields})

    def wait(self, waiter: str, on: str) -> None:
        self.state['deps'].append({'issue_id': waiter, 'depends_on_id': on, 'type': 'blocks'})

    def save(self) -> None:
        Path(self.state_path).write_text(json.dumps(self.state))

    def load(self) -> dict:
        self.state = json.loads(Path(self.state_path).read_text())
        return {i['id']: i for i in self.state['items']}

    def run(self, *args: str, role: str = 'lead') -> subprocess.CompletedProcess:
        self.save()
        return subprocess.run([sys.executable, '-B', str(self.script), *args], cwd=self.repo, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                              env=self.e.environ(False, FAKE_STATE=self.state_path, TEST_ROLE=role), timeout=HANG_GUARD)

    def writes(self) -> int:
        self.load()
        return sum(c[:3] == ['bd', '--raw', '--yes'] for c in self.state['calls'])


def checkpoint_board(e: Env, folder: str = 'proj') -> Convert:
    c = Convert(e, folder)
    body = 'Design text of the checkpoint.'
    c.item('cp-user', 'change-request', 'passed', metadata={'checkpoint': 'user', 'review_tip': 'abc'}, comments=['board handover: checks green'])
    c.item('d-user', 'design', 'open', 'cp-user', design=body)
    c.item('d-user2', 'design', 'open', 'cp-user', design=body)
    c.item('cp-agent', 'change-request', 'open', metadata={'checkpoint': 'agent'})
    c.item('d-agent', 'design', 'open', 'cp-agent', design=body)
    c.item('cp-ret', 'change-request', 'open', metadata={'checkpoint': 'user'}, comments=['board return: findings'])
    c.item('d-ret', 'design', 'open', 'cp-ret', design=body)
    scratch = Path(e.tmp) / 'scratch' / 'items' / 'x' / 'design.md'
    scratch.parent.mkdir(parents=True)
    scratch.write_text('the approved text\n')
    c.item('cp-scratch', 'change-request', 'open', metadata={'checkpoint': 'agent'})
    c.item('d-scratch', 'design', 'open', 'cp-scratch', design=f'Body: {scratch}')
    c.item('cp-noprov', 'change-request', 'passed', metadata={'checkpoint': 'user'})
    c.item('d-noprov', 'design', 'open', 'cp-noprov', design=body)
    c.item('cp-held', 'change-request', 'open', assignee='someone', metadata={'checkpoint': 'agent'})  # no hold key: none is unset
    c.item('cp-heldrev', 'change-request', 'in_review', assignee='someone', metadata={'checkpoint': 'agent', 'review_tip': 'abc', 'hold': 'work'})
    c.item('d-heldrev', 'design', 'open', 'cp-heldrev', design=body)
    c.item('d-held', 'design', 'open', 'cp-held', design=body)
    c.item('cp-review', 'change-request', 'in_review', metadata={'checkpoint': 'agent', 'review_tip': 'abc'})
    c.item('d-review', 'design', 'open', 'cp-review', design=body)
    c.item('cp-deferred', 'change-request', 'deferred', metadata={'checkpoint': 'agent'})
    c.item('d-deferred', 'design', 'open', 'cp-deferred', design=body)
    c.item('passed', 'change-request', 'open')  # a change request with a design item and no checkpoint metadata is no checkpoint
    c.item('d-passed', 'design', 'closed', 'passed', design=body, close_reason='passed: accepted design checkpoint')
    c.item('impl', 'task', 'open', 'passed')
    for waiter in ('w-design', 'w-cr', 'w-passed', 'w-held'):
        c.item(waiter, 'task', 'open', assignee='someone' if waiter == 'w-held' else None)
    c.wait('w-design', 'd-user')
    c.wait('w-cr', 'cp-user')
    c.wait('w-passed', 'd-passed')
    c.wait('w-held', 'd-agent')
    # A closed design inside an unlanded CR, waited on from another CR whose item the first CR waits on: a cycle on the new runtime.
    c.item('other', 'change-request', 'open')
    c.item('x-src', 'task', 'open', 'other')
    c.wait('x-src', 'd-passed')
    c.wait('impl', 'x-src')
    for cr in ('cp-user', 'cp-agent', 'cp-ret', 'cp-scratch', 'cp-noprov', 'cp-held', 'cp-heldrev', 'cp-review', 'cp-deferred', 'passed'):
        c.branch(cr)
    return c


@test
def convert_checkpoints_inventories_without_writing(e: Env):
    c = checkpoint_board(e)
    out = c.run('inventory', '--mapping', c.mapping)
    check(out.returncode == 0, out.stderr)
    text = out.stdout
    check('live checkpoint with outstanding design: back to open' in text.split('cp-user')[1].split('cp-')[0], f'a user checkpoint at Accept goes back to open:\n{text}')
    for cr, kind in (('cp-agent', 'clear the marker'), ('cp-ret', 'clear the marker'), ('cp-scratch', 'clear the marker'),
                     ('cp-noprov', 'hold'), ('cp-held', 'clear the marker'), ('cp-review', 'back to open'), ('cp-deferred', 'clear the marker')):
        section = text.split(f'\n{cr}  ')[1].split('\n  transition: ')[1].splitlines()[0]
        check(kind in section, f'{cr} maps to {kind}: {section}')
    check('\npassed  ' not in text and not text.startswith('passed  '), f'a change request without checkpoint metadata is no checkpoint:\n{text}')
    check('missing provenance' in text, f'hold reasons are listed:\n{text}')
    check("ends: someone's hold" in text.split('\ncp-held  ')[1].split('\ncp-')[0], f'a hold from before the switch is ended by apply, not a hold reason:\n{text}')
    check('w-design waits on d-user (unsatisfied delivery wait' in text and 'w-cr waits on cp-user (the change request' in text
          and 'x-src waits on d-passed, a closed design in unlanded passed: met under the old runtime' in text and 'w-held waits on d-agent' in text and 'held by someone: once its holder releases' in text,
          f'edge directions and kinds are listed:\n{text}')
    check('body held in scratch' in text and 'sha256' in text, f'manual steps are listed, not done:\n{text}')
    check(c.writes() == 0, 'inventory writes nothing')
    mapping = json.loads(Path(c.mapping).read_text())
    check(sorted(r['cr'] for r in mapping['records'] if r['kind'] == 'hold') == ['cp-noprov'], str(mapping['records']))
    check(next(r for r in mapping['records'] if r['cr'] == 'cp-held')['steps'] == ['release', 'clear']
          and next(r for r in mapping['records'] if r['cr'] == 'cp-heldrev')['steps'] == ['release', 'return', 'clear'], str(mapping['records']))
    refused = c.run('apply', c.mapping)
    check(refused.returncode and 'approved_by' in refused.stderr, f'an unapproved mapping is refused: {refused.stderr}')


@test
def convert_checkpoints_applies_reruns_and_refuses_divergence(e: Env):
    c = checkpoint_board(e)
    c.run('inventory', '--mapping', c.mapping)
    mapping = json.loads(Path(c.mapping).read_text())
    mapping['approved_by'] = 'owner'
    Path(c.mapping).write_text(json.dumps(mapping))
    before = c.run('verify')
    check(before.returncode == 1 and 'x-src: still waits on d-passed' in before.stdout, f'verify names a met wait left: {before.stdout}')
    dry = c.run('apply', c.mapping)
    check(dry.returncode == 0 and 'cp-user: back to open' in dry.stdout and c.writes() == 0, f'a dry run writes nothing: {dry.stdout}{dry.stderr}')
    check(c.run('apply', c.mapping, '--apply', role='agent').returncode and c.writes() == 0, 'only a lead or solo session writes')
    refused = c.run('apply', c.mapping, '--apply', '--copy', c.repo, role='agent')
    check(refused.returncode and c.writes() == 0 and 'not that rehearsal copy' in refused.stderr, 'a real board refuses --copy, even naming its own folder: ' + refused.stderr)
    rehearsal = checkpoint_board(Env(tempfile.mkdtemp(prefix='test-scratch.', dir=e.tmp)), 'board-rehearsal-x')
    rehearsal.run('inventory', '--mapping', rehearsal.mapping)
    Path(rehearsal.mapping).write_text(json.dumps({**json.loads(Path(rehearsal.mapping).read_text()), 'approved_by': 'owner'}))
    elsewhere = rehearsal.run('apply', rehearsal.mapping, '--apply', '--copy', c.repo, role='agent')
    check(elsewhere.returncode and rehearsal.writes() == 0, 'a rehearsal copy is the folder --copy names, not another: ' + elsewhere.stderr)
    check(rehearsal.run('apply', rehearsal.mapping, '--apply', '--copy', rehearsal.repo, role='agent').returncode == 0 and rehearsal.load()['cp-user']['status'] == 'open',
          'a rehearsal copy needs no deciding session')
    c = checkpoint_board(Env(tempfile.mkdtemp(prefix='test-scratch.', dir=e.tmp)))
    c.run('inventory', '--mapping', c.mapping)
    Path(c.mapping).write_text(json.dumps({**json.loads(Path(c.mapping).read_text()), 'approved_by': 'owner'}))

    # A tip that moved after approval stops the whole run before any write; so does a hold taken later.
    c.git('checkout', '-q', 'cr/cp-agent')
    c.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'doc')
    c.git('checkout', '-q', 'main')
    stopped = c.run('apply', c.mapping, '--apply')
    check(stopped.returncode and 'cp-agent diverged' in stopped.stderr and 'tip' in stopped.stderr and c.writes() == 0 and c.load()['cp-agent']['metadata'].get('checkpoint'),
          f'a changed tip stops before the first write: {stopped.stderr}')
    c.git('branch', '-f', 'cr/cp-agent', 'main')
    c.load()['cp-user']['assignee'] = 'reviewer'
    stopped = c.run('apply', c.mapping, '--apply')
    check(stopped.returncode and 'cp-user diverged' in stopped.stderr and 'holder' in stopped.stderr and c.writes() == 0,
          f'a changed hold stops before any write: {stopped.stderr}')
    c.load()['cp-user']['assignee'] = None

    # A stop between the return to open and the clear: the rerun resumes without returning again.
    c.state['fail_clear'] = 1
    stopped = c.run('apply', c.mapping, '--apply')
    items = c.load()
    check(stopped.returncode and items['cp-user']['status'] == 'open' and items['cp-user']['metadata'].get('checkpoint'),
          f'the run stopped after the return, before the clear: {stopped.stderr}')

    # A write failing midway leaves a partial conversion; the rerun finishes it without repeating writes.
    c.state['fail_wait'] = 1
    partial = c.run('apply', c.mapping, '--apply')
    items = c.load()
    check(partial.returncode and not items['cp-user']['metadata'].get('checkpoint') and items['cp-user']['status'] == 'open',
          f'return and clear landed before the wait failed: {partial.stderr}')
    returns = sum(call[3:5] == ['update', 'cp-user'] and '--status' in call for call in c.state['calls'])
    done = c.run('apply', c.mapping, '--apply')
    items = c.load()
    check(done.returncode == 0, done.stderr)
    check(sum(call[3:5] == ['update', 'cp-user'] and '--status' in call for call in c.state['calls']) == returns, 'the rerun does not return again')
    for cr in ('cp-user', 'cp-agent', 'cp-ret', 'cp-scratch', 'cp-review', 'cp-deferred', 'cp-held'):
        check(not items[cr]['metadata'].get('checkpoint'), f'{cr} has no checkpoint marker')
    for cr in ('cp-held', 'cp-heldrev'):
        check(items[cr]['status'] == 'open' and not items[cr].get('assignee') and 'hold' not in items[cr]['metadata']
              and any("ended someone's hold" in text for text in items[cr].get('comments', [])),
              f'{cr}: a hold from before the switch is ended (and its hold key), with a comment naming its holder, and the record is open')
    check(items['cp-review']['status'] == 'open' and items['cp-deferred']['status'] == 'deferred',
          'an unheld in-review checkpoint returns to open; a deferred one stays deferred')
    check(items['cp-noprov']['metadata'].get('checkpoint'), 'cp-noprov stays as it was (a hold)')
    check({'issue_id': 'w-design', 'depends_on_id': 'cp-user', 'type': 'blocks'} in c.state['deps']
          and {'issue_id': 'w-design', 'depends_on_id': 'd-user', 'type': 'blocks'} in c.state['deps'],
          'the unsatisfied waiter also waits on the design CR and keeps its old edge')
    for waiter in ('w-passed', 'x-src'):
        kinds = [d['type'] for d in c.state['deps'] if (d['issue_id'], d['depends_on_id']) == (waiter, 'd-passed')]
        check(kinds == ['relates-to'], f'{waiter}: the met wait on d-passed became relates-to: {kinds}')
    check({'issue_id': 'impl', 'depends_on_id': 'x-src', 'type': 'blocks'} in c.state['deps'], 'an unrelated wait stays')
    check(not any(d['issue_id'] in ('w-passed', 'w-held') and d['depends_on_id'] in ('cp-user', 'cp-agent', 'passed') and d['type'] == 'blocks' for d in c.state['deps']),
          'satisfied and held waits get no new edge')
    writes = c.writes()
    again = c.run('apply', c.mapping, '--apply')
    check(again.returncode == 0 and c.writes() == writes and 'converted already' in again.stdout, f'a second run writes nothing: {again.stdout}{again.stderr}')
    left = c.run('verify')
    check(left.returncode == 1 and 'cp-noprov' in left.stdout and 'cp-user' not in left.stdout, f'verify names what is left:\n{left.stdout}')
    items = c.load()
    items['cp-noprov']['metadata'].pop('checkpoint')
    clean = c.run('verify')
    check(clean.returncode == 0 and 'conversion complete' in clean.stdout, f'a converted board verifies: {clean.stdout}{clean.stderr}')


def main() -> int:
    wanted = [n for n in OPTIONS.only.split(',') if n] or list(TESTS)
    unknown = [n for n in wanted if n not in TESTS]
    if unknown:
        print(f'unknown tests: {unknown}', file=sys.stderr)
        return 2
    failed = 0
    for name in wanted:
        tmp = tempfile.mkdtemp(prefix='test-scratch.')
        try:
            TESTS[name](Env(tmp))
            print(f'ok   {name}')
        except Exception:
            failed += 1
            print(f'FAIL {name}\n{traceback.format_exc()}')
        finally:
            time.sleep(0.05)
            shutil.rmtree(tmp, ignore_errors=True)
    print(f'{len(wanted) - failed} passed, {failed} failed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
