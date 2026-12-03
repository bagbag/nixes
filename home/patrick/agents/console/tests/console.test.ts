import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  envForSession,
  matchPtysToSessions,
  sendToPty,
  skillPrefixForTool,
} from '../data.ts'
import type { ConsoleBoard, ConsoleSnapshot, FullBoardItem, PtyMeta, RegistrySession } from '../data.ts'
import { buildKanbanSnapshot, classifyKanbanColumn, extractZonePaths } from '../kanban.ts'
import { buildDecisionsSnapshot, extractSourceRefs } from '../decisions.ts'
import { computeInlineWordDiff, parseUnifiedDiff } from '../cr-review.ts'
import { enrichSnapshot } from '../web.ts'

function fullItem(over: Partial<FullBoardItem> & { id: string }): FullBoardItem {
  return {
    title: `Title ${over.id}`,
    status: 'open',
    priority: 2,
    issue_type: 'task',
    description: '',
    design: '',
    assignee: null,
    parent: null,
    labels: [],
    dependencies: [],
    metadata: {},
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    comment_count: 0,
    kind: null,
    stage: null,
    after: null,
    landingPending: false,
    choiceAwaiting: false,
    milestoneId: null,
    openBlockers: [],
    ...over,
  }
}

describe('data.ts', () => {
  test('envForSession clears all tool session variables', () => {
    const cleared = envForSession(null)
    expect(cleared).toEqual({
      ANTIGRAVITY_CONVERSATION_ID: null,
      ANTIGRAVITY_SOURCE_METADATA: null,
      BEADS_ACTOR: null,
      CLAUDE_CODE_SESSION_ID: null,
      CODEX_SESSION_ID: null,
      CODEX_THREAD_ID: null,
    })

    const pinned = envForSession('sess-123')
    expect(pinned.ANTIGRAVITY_CONVERSATION_ID).toBe('sess-123')
    expect(pinned.CLAUDE_CODE_SESSION_ID).toBeNull()
    expect(pinned.CODEX_THREAD_ID).toBeNull()
    expect(pinned.CODEX_SESSION_ID).toBeNull()
    expect(pinned.ANTIGRAVITY_SOURCE_METADATA).toBeNull()
  })

  test('skillPrefixForTool uses $ for codex and / for claude and agy', () => {
    expect(skillPrefixForTool('codex')).toBe('$')
    expect(skillPrefixForTool('claude')).toBe('/')
    expect(skillPrefixForTool('agy')).toBe('/')
    expect(skillPrefixForTool(null)).toBe('/')
  })

  test('matchPtysToSessions matches concurrent pid-less codex sessions via pty_socket', async () => {
    const ptys: PtyMeta[] = [
      { pid: 1001, childPid: 1002, tool: 'codex', cwd: '/repo', socket: '/tmp/pty-1001.sock', startedAt: '2026-12-01T10:00:00Z', argv: [] },
      { pid: 2001, childPid: 2002, tool: 'codex', cwd: '/repo', socket: '/tmp/pty-2001.sock', startedAt: '2026-12-01T10:05:00Z', argv: [] },
    ]
    const regs: RegistrySession[] = [
      { session: 's-a', role: 'worker', actor: 'aaaa1111', tool: 'codex', pulls: ['implement'], pid: null, project: '/repo', pty_socket: '/tmp/pty-2001.sock', registered_at: '2026-12-01T10:01:00Z', active_at: null, workers: {}, worker_cap: null },
      { session: 's-b', role: 'worker', actor: 'bbbb2222', tool: 'codex', pulls: ['review'], pid: null, project: '/repo', pty_socket: '/tmp/pty-1001.sock', registered_at: '2026-12-01T10:06:00Z', active_at: null, workers: {}, worker_cap: null },
    ]
    const matched = await matchPtysToSessions(ptys, regs, '/repo', new Map())
    expect(matched.find(m => m.pty.socket === '/tmp/pty-1001.sock')?.session?.session).toBe('s-b')
    expect(matched.find(m => m.pty.socket === '/tmp/pty-2001.sock')?.session?.session).toBe('s-a')
  })

  test('matchPtysToSessions does not guess among ambiguous pid-less sessions without pty_socket', async () => {
    const ptys: PtyMeta[] = [
      { pid: 1001, childPid: 1002, tool: 'codex', cwd: '/repo', socket: '/tmp/pty-1001.sock', startedAt: '2026-12-01T10:00:00Z', argv: [] },
      { pid: 2001, childPid: 2002, tool: 'codex', cwd: '/repo', socket: '/tmp/pty-2001.sock', startedAt: '2026-12-01T10:05:00Z', argv: [] },
    ]
    const regs: RegistrySession[] = [
      { session: 's-a', role: 'worker', actor: 'aaaa1111', tool: 'codex', pulls: ['implement'], pid: null, project: '/repo', pty_socket: null, registered_at: '2026-12-01T10:01:00Z', active_at: null, workers: {}, worker_cap: null },
      { session: 's-b', role: 'worker', actor: 'bbbb2222', tool: 'codex', pulls: ['review'], pid: null, project: '/repo', pty_socket: null, registered_at: '2026-12-01T10:06:00Z', active_at: null, workers: {}, worker_cap: null },
    ]
    const matched = await matchPtysToSessions(ptys, regs, '/repo', new Map())
    expect(matched.every(m => m.session === null)).toBe(true)
  })
})

describe('kanban.ts', () => {
  test('classifyKanbanColumn blocks stacked or landing-pending passed CRs', () => {
    const readyAccept = fullItem({ id: 'p-1', issue_type: 'change-request', status: 'passed', stage: 'accept' })
    const stacked = fullItem({ id: 'p-2', issue_type: 'change-request', status: 'passed', stage: 'accept', after: 'p-1' })
    const landing = fullItem({ id: 'p-3', issue_type: 'change-request', status: 'passed', stage: 'accept', landingPending: true })
    expect(classifyKanbanColumn(readyAccept, null, 0)).toBe('accept')
    expect(classifyKanbanColumn(stacked, null, 1)).toBe('blocked')
    expect(classifyKanbanColumn(landing, null, 0)).toBe('blocked')
  })

  test('extractZonePaths finds generic repo-relative paths and ignores URLs and prose docs', () => {
    const paths = extractZonePaths([
      'Touches home/patrick/agents/bin/board.py and modules/flake-parts/agent-setup.nix:12-20; see AGENTS.md and https://example.com/a/b.ts',
    ])
    expect(paths).toEqual(['home/patrick/agents/bin/board.py', 'modules/flake-parts/agent-setup.nix'])
  })

  test('buildKanbanSnapshot detects zone conflicts between unserialized CRs', () => {
    const snap = buildKanbanSnapshot({
      items: [
        fullItem({ id: 'p-a', issue_type: 'change-request', description: 'Zone: `home/patrick/agents/console/web.ts`' }),
        fullItem({ id: 'p-b', issue_type: 'change-request', description: 'Zone: `home/patrick/agents/console/**`' }),
      ],
      regSessions: [],
    })
    expect(snap.conflictPairs).toBe(1)
    expect(snap.cards[0]!.zoneConflicts.length).toBe(1)
  })
})

describe('decisions.ts', () => {
  test('buildDecisionsSnapshot separates open questions from decided and in_force rulings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-console-dec-'))
    try {
      mkdirSync(join(dir, 'home', 'pkg'), { recursive: true })
      writeFileSync(join(dir, 'home', 'pkg', 'mod.nix'), 'x = 1\n', 'utf8')
      const snap = buildDecisionsSnapshot({
        repoRoot: dir,
        prefix: 'p',
        items: [
          fullItem({
            id: 'p-r1',
            issue_type: 'decision',
            status: 'in_force',
            title: 'Active ruling',
            description: '## Decision\nUse option A.',
          }),
          fullItem({
            id: 'p-q1',
            issue_type: 'decision',
            status: 'open',
            title: 'Open question',
            description: '## Question\nCheck home/pkg/mod.nix:1\n## Options\n- **A (Empfohlen):** Keep\n- **B:** Drop',
          }),
          fullItem({
            id: 'p-d1',
            issue_type: 'decision',
            status: 'decided',
            title: 'Decided question',
            choiceAwaiting: true,
          }),
        ],
      })
      expect(snap.counts.open).toBe(1)
      expect(snap.counts.decided).toBe(1)
      expect(snap.counts.inForce).toBe(1)
      expect(snap.decisions[0]!.id).toBe('p-q1')
      expect(snap.decisions[0]!.canReply).toBe(true)
      expect(snap.decisions[0]!.sourceRefs.some(r => r.path === 'home/pkg/mod.nix' && r.exists)).toBe(true)
      expect(snap.decisions.find(d => d.id === 'p-d1')?.canReply).toBe(false)
      expect(snap.decisions.find(d => d.id === 'p-d1')?.choiceAwaiting).toBe(true)
      expect(snap.decisions.find(d => d.id === 'p-r1')?.canReply).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('extractSourceRefs ignores URLs and missing bare names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-console-src-'))
    try {
      writeFileSync(join(dir, 'flake.nix'), '{}\n', 'utf8')
      const refs = extractSourceRefs('See flake.nix and https://bun.sh/docs/foo.ts and ghost.ts', dir)
      expect(refs.map(r => r.path)).toEqual(['flake.nix'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('cr-review.ts', () => {
  test('parseUnifiedDiff & computeInlineWordDiff highlight changed words', () => {
    const diff = [
      '@@ -1,2 +1,2 @@',
      ' const a = 1',
      '-const b = oldName',
      '+const b = newName',
    ].join('\n')
    const parsed = parseUnifiedDiff(diff)
    expect(parsed.hunkCount).toBe(1)
    expect(parsed.additions).toBe(1)
    expect(parsed.deletions).toBe(1)
    const mod = parsed.rows.find(r => r.kind === 'mod')
    expect(mod?.leftSegs?.some(s => s.changed && s.text === 'oldName')).toBe(true)
    expect(mod?.rightSegs?.some(s => s.changed && s.text === 'newName')).toBe(true)

    const same = computeInlineWordDiff('hello', 'hello')
    expect(same.leftSegs).toEqual([{ text: 'hello', changed: false }])
  })
})

describe('web.ts enrichSnapshot', () => {
  test('uses $ skill prefix for codex sessions and propagates review.edited to accept command', () => {
    const board: ConsoleBoard = {
      counts: null,
      forYou: [],
      items: [],
      crs: [{
        id: 'p-cr1',
        title: 'Test CR',
        status: 'passed',
        stage: 'accept',
        holder: null,
        look: 'before',
        view: 'code',
        base: 'main',
        branch: 'cr/p-cr1',
        worktree: '/repo/.worktrees/p-cr1',
        tip: '01'.repeat(20),
        baseTip: '02'.repeat(20),
        check: { state: 'current', tip: '01'.repeat(20), baseTip: '02'.repeat(20), at: null, result: 'pass', kind: 'full', command: null, reason: null, newFailures: [], baseCount: null, tipCount: null },
        parent: null,
        children: [],
        unblocks: 0,
        unblocksDirect: 0,
        shares: 0,
        milestone: null,
        problems: [],
        review: { opened: '01'.repeat(20), edited: true, files: ['a.ts'] },
        acceptance: { seenTip: null, seenBaseTip: null, delta: 'full change', fullChange: true, noAgentReviewReason: null },
        after: null,
        open: 'review',
        priority: 2,
        ownPriority: 2,
        raisedBy: null,
      }],
      waitingOnYou: 1,
      queued: 0,
      prefix: 'p',
      sync: null,
      queues: null,
      isMissing: false,
      sessions: [],
      held: [],
      agents: [],
      scratch: null,
      error: null,
    }
    const snap: ConsoleSnapshot = {
      cwd: '/repo',
      repoRoot: '/repo',
      updatedAt: '2026-12-01T10:00:00Z',
      selectedSessionId: 's-1',
      role: { session: 's-1', role: 'lead', actor: 'aaaa1111', tool: 'codex' },
      board,
      full: null,
      round: null,
      roundError: null,
      suggestions: [{ kind: 'release', key: 'release', count: 2, isRecommended: true }],
      isRoundRole: true,
      ptyBySession: {},
      allPtys: [],
      targetPty: null,
      syncStatus: { shared: false, remote: null, person: null, targetBranch: 'main', lastPullAt: null, lastWriteAt: null, storeMb: null, gitBranch: 'main', gitAhead: 0, gitBehind: 0 },
      errors: [],
    }
    const enriched = enrichSnapshot(snap)
    expect(enriched.skillPrefix).toBe('$')
    expect(enriched.round.open).toBe(false)
    if (!enriched.round.open) {
      expect(enriched.round.suggestions[0]?.command).toBe('$release-round')
    }
    expect(enriched.board?.crs[0]?.commands.accept).toContain('--tip')
    expect(enriched.board?.crs[0]?.commands.accept).toContain('agents board cr edits p-cr1')
    expect(enriched.board?.crs[0]?.commands.return).toContain('agents board cr edits p-cr1')
  })
})

describe('agent-wrap.py', () => {
  test('exposes PTY socket and preserves newlines under paste=true', async () => {
    const stateDir = mkdtempSync('/tmp/aw-')
    const outFile = join(stateDir, 'captured.txt')
    const wrapPath = join(import.meta.dir, '..', 'agent-wrap.py')
    const childScript = `import os, sys
open(${JSON.stringify(outFile)}, 'w').write(os.environ.get('AGENTS_CONSOLE_PTY_SOCKET', '') + '\\n')
data = sys.stdin.readline()
open(${JSON.stringify(outFile)}, 'a').write(repr(data) + '\\n')
`
    const proc = Bun.spawn(
      ['python3', wrapPath, '--no-web', '--name', 'test-wrap', 'python3', '-c', childScript],
      {
        env: { ...process.env, XDG_STATE_HOME: stateDir },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    try {
      const ptyDir = join(stateDir, 'agents', 'console-pty')
      let sockPath: string | null = null
      for (let i = 0; i < 40; i++) {
        await Bun.sleep(50)
        const cand = join(ptyDir, `pty-${proc.pid}.sock`)
        if (existsSync(cand)) {
          sockPath = cand
          break
        }
      }
      if (!sockPath) {
        const err = await new Response(proc.stderr).text()
        throw new Error(`socket not created; stderr=${err}`)
      }
      const res = await sendToPty(sockPath, 'hello\nworld', true, true)
      expect(res.ok).toBe(true)
      const code = await proc.exited
      expect(code).toBe(0)
      const captured = await Bun.file(outFile).text()
      expect(captured).toContain(sockPath)
      expect(captured).toContain('hello')
    } finally {
      try { proc.kill() } catch {}
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})
