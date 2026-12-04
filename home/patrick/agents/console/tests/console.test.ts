import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  enqueueWorkingJob,
  ensureScratchItemsRoot,
  envForSession,
  extractReviewItemId,
  getWorkingQueueSnapshot,
  isLeadReviewerTarget,
  isReadOnlyReviewerTarget,
  matchPtysToSessions,
  maybeRecordReviewDispatch,
  readItemReviewActivity,
  recordLeadReviewDispatch,
  recordReviewDispatch,
  resolveItemScratchDir,
  scratchRepoFolder,
  sendToPty,
  serializedRead,
  skillPrefixForTool,
} from '../data.ts'
import type { ConsoleBoard, ConsoleSnapshot, FullBoardData, FullBoardItem, PtyMeta, RegistrySession } from '../data.ts'
import { buildKanbanSnapshot, classifyKanbanColumn, collectCrGitDiffZones, extractZonePaths, extractZonePathsWithSource, fetchKanbanSnapshot } from '../kanban.ts'
import { buildDecisionsSnapshot, extractSourceRefs, fetchDecisionsSnapshot, resolveWaveFromTopics } from '../decisions.ts'
import { computeInlineWordDiff, parseUnifiedDiff } from '../cr-review.ts'
import { detectLanguage } from '../translate.ts'
import { defaultWorkflowsDocument, loadWorkflows, saveWorkflows, validateAndNormalizeWorkflowsDoc } from '../workflows.ts'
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

    const pinnedClaude = envForSession('c-456', 'claude')
    expect(pinnedClaude.CLAUDE_CODE_SESSION_ID).toBe('c-456')
    expect(pinnedClaude.ANTIGRAVITY_CONVERSATION_ID).toBeNull()

    const pinnedCodex = envForSession('x-789', 'codex')
    expect(pinnedCodex.CODEX_SESSION_ID).toBe('x-789')
    expect(pinnedCodex.ANTIGRAVITY_CONVERSATION_ID).toBeNull()
  })

  test('enqueueWorkingJob serializes and deduplicates active jobs for the same item', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const first = enqueueWorkingJob(
      { kind: 'refresh', itemId: 'p-dedup', label: 'Refresh dedup', actor: 'lead1234' },
      async () => {
        await gate
        return { ok: true, output: 'ok' }
      },
    )
    expect(first.deduplicated).toBe(false)
    await Bun.sleep(10)
    const dup = enqueueWorkingJob(
      { kind: 'refresh', itemId: 'p-dedup', label: 'Refresh dedup', actor: 'lead1234' },
      async () => ({ ok: true }),
    )
    expect(dup.deduplicated).toBe(true)
    release()
    const res = await first.promise
    expect(res.ok).toBe(true)
    expect(getWorkingQueueSnapshot().recent[0]?.itemId).toBe('p-dedup')
  })

  test('serializedRead is not blocked by an active WorkingQueue write job', async () => {
    let releaseWrite!: () => void
    const writeGate = new Promise<void>(r => { releaseWrite = r })
    let writeStarted!: () => void
    const writeStartedPromise = new Promise<void>(r => { writeStarted = r })

    const writeJob = enqueueWorkingJob(
      { kind: 'refresh', itemId: 'p-rw-decouple', label: 'Slow refresh', actor: 'lead1234' },
      async () => {
        writeStarted()
        await writeGate
        return { ok: true, output: 'done' }
      },
    )
    await writeStartedPromise
    const readVal = await serializedRead(async () => 'read-unblocked')
    expect(readVal).toBe('read-unblocked')
    releaseWrite()
    expect((await writeJob.promise).ok).toBe(true)
  })

  test('scratchRepoFolder matches bin/scratch layout and tracks review dispatch lifecycle', () => {
    const prevXdg = process.env.XDG_STATE_HOME
    const tmpState = mkdtempSync(join(tmpdir(), 'agents-state-'))
    const repoDir = mkdtempSync(join(tmpdir(), 'agents-repo.dot-'))
    try {
      process.env.XDG_STATE_HOME = tmpState
      const { folder, canonicalRepo } = scratchRepoFolder(repoDir)
      expect(folder).toBe(join(tmpState, 'agents', 'scratch', canonicalRepo.replaceAll('/', '-')))
      const itemsDir = ensureScratchItemsRoot(repoDir)
      expect(existsSync(join(folder, '.repo'))).toBe(true)
      expect(itemsDir).toBe(join(folder, 'items'))

      expect(extractReviewItemId('Review proj-a1b2c read-only', { prefix: 'proj' })).toBe('proj-a1b2c')
      expect(extractReviewItemId('No item id here read-only lead-review')).toBeNull()
      expect(isReadOnlyReviewerTarget('codex', 'worker', ['review'])).toBe(true)
      expect(isReadOnlyReviewerTarget('codex', 'lead', ['review'], 'Claim proj-a1b2c')).toBe(false)
      expect(isReadOnlyReviewerTarget('codex', 'solo', ['implement', 'review'], 'Implement proj-a1b2c')).toBe(false)
      expect(isReadOnlyReviewerTarget('codex', 'worker', ['implement'], 'Claim and implement proj-a1b2c')).toBe(false)
      expect(isReadOnlyReviewerTarget('codex', 'worker', ['implement', 'review'], 'Claim and implement proj-a1b2c')).toBe(false)
      expect(isLeadReviewerTarget('lead', 'Führe die Lead-Gegenprüfung anhand codex-review.md durch')).toBe(true)
      expect(isLeadReviewerTarget('solo', 'Lead-Review for proj-a1b2c')).toBe(true)

      // Codex Lead receiving a Lead-Review prompt records lead-review-dispatch, NOT read-only review-dispatch.
      const leadRec = maybeRecordReviewDispatch(repoDir, {
        text: 'Lead-Review für proj-b2c3d anhand codex-review.md',
        prefix: 'proj',
        tool: 'codex',
        role: 'lead',
        pulls: ['review'],
        actor: 'lead9',
        pid: process.pid,
      })
      expect(leadRec).toEqual({ kind: 'lead-review-dispatch', itemId: 'proj-b2c3d' })
      expect(existsSync(join(resolveItemScratchDir(repoDir, 'proj-b2c3d'), 'lead-review-dispatch.json'))).toBe(true)
      expect(existsSync(join(resolveItemScratchDir(repoDir, 'proj-b2c3d'), 'review-dispatch.json'))).toBe(false)

      // 1. Dispatched -> running
      recordReviewDispatch(repoDir, {
        itemId: 'proj-a1b2c',
        actor: 'rev1',
        tool: 'codex',
        pid: process.pid,
        prompt: 'Review proj-a1b2c',
      })
      const running = readItemReviewActivity(repoDir, 'proj-a1b2c')
      expect(running?.phase).toBe('running')

      // 2. Report written -> ready_for_lead; lead dispatched -> leadReview.active
      const itemDir = resolveItemScratchDir(repoDir, 'proj-a1b2c')
      writeFileSync(join(itemDir, 'codex-review.md'), '## Verdict\nPASS — looks clean\n', 'utf8')
      recordLeadReviewDispatch(repoDir, {
        itemId: 'proj-a1b2c',
        actor: 'lead1',
        tool: 'agy',
        pid: process.pid,
        prompt: 'Lead-Review for proj-a1b2c',
      })
      const ready = readItemReviewActivity(repoDir, 'proj-a1b2c')
      expect(ready?.phase).toBe('ready_for_lead')
      expect(ready?.verdictSnippet).toContain('PASS')
      expect(ready?.leadReview?.active).toBe(true)

      // 3. Newer handover check_at -> stale
      const futureIso = new Date(Date.now() + 60_000).toISOString()
      const stale = readItemReviewActivity(repoDir, 'proj-a1b2c', futureIso)
      expect(stale?.phase).toBe('stale')
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = prevXdg
      rmSync(tmpState, { recursive: true, force: true })
      rmSync(repoDir, { recursive: true, force: true })
    }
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

  test('buildKanbanSnapshot inherits parent queue, prefers git-diff zones, and detects returnState', () => {
    expect(extractZonePathsWithSource(['no paths here']).source).toBe('none')
    const snap = buildKanbanSnapshot({
      items: [
        fullItem({ id: 'p-epic', issue_type: 'epic', labels: ['queue:alice'] }),
        fullItem({
          id: 'p-cr1',
          issue_type: 'change-request',
          status: 'open',
          parent: 'p-epic',
          metadata: { check_result: 'fail', check_output: 'pytest failed' },
        }),
        fullItem({
          id: 'p-f1',
          issue_type: 'task',
          status: 'open',
          parent: 'p-cr1',
          title: 'Fix null guard',
          description: 'Finding on p-cr1 (returned by lead1234): missing guard',
        }),
        fullItem({
          id: 'p-cr2',
          issue_type: 'change-request',
          status: 'open',
        }),
      ],
      regSessions: [],
      gitDiffZonesByCr: new Map([['p-cr1', ['src/auth.ts']]]),
    })
    const cr1 = snap.cards.find(c => c.id === 'p-cr1')!
    const cr2 = snap.cards.find(c => c.id === 'p-cr2')!
    expect(cr1.queue).toBe('alice')
    expect(cr1.queueInherited).toBe(true)
    expect(cr1.zoneSource).toBe('git-diff')
    expect(cr1.zonePaths).toEqual(['src/auth.ts'])
    expect(cr1.checkOutput).toBe('pytest failed')
    expect(cr1.returnState?.phase).toBe('pending')
    expect(cr1.returnState?.returnedBy).toBe('lead1234')
    expect(cr1.returnState?.openFindings.length).toBe(1)
    expect(cr2.zoneSource).toBe('none')
    expect(snap.uncheckedZoneCount).toBe(1)
  })

  test('collectCrGitDiffZones uses merge-base diff for stale CRs and scratchRepoFolder maps worktrees to main repo', async () => {
    const prevXdg = process.env.XDG_STATE_HOME
    const tmpState = mkdtempSync(join(tmpdir(), 'agents-wt-state-'))
    const repo = mkdtempSync(join(tmpdir(), 'agents-wt-repo-'))
    const wt = join(repo, '.wt-cr1')
    const runGit = async (cwd: string, args: string[]) => {
      const p = Bun.spawn(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
      if (code !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`)
      return stdout.trim()
    }
    try {
      process.env.XDG_STATE_HOME = tmpState
      await runGit(repo, ['init', '-b', 'main'])
      await runGit(repo, ['config', 'user.email', 'test@example.com'])
      await runGit(repo, ['config', 'user.name', 'Test'])
      writeFileSync(join(repo, 'base.txt'), 'v1\n')
      await runGit(repo, ['add', 'base.txt'])
      await runGit(repo, ['commit', '-m', 'init'])

      // Create CR branch touching only cr.txt
      await runGit(repo, ['checkout', '-b', 'cr/p-cr1'])
      writeFileSync(join(repo, 'cr.txt'), 'cr change\n')
      await runGit(repo, ['add', 'cr.txt'])
      await runGit(repo, ['commit', '-m', 'cr commit'])
      const crTip = await runGit(repo, ['rev-parse', 'HEAD'])

      // Advance main with an unrelated file after CR forked (CR is now stale)
      await runGit(repo, ['checkout', 'main'])
      writeFileSync(join(repo, 'main-only.txt'), 'newer on main\n')
      await runGit(repo, ['add', 'main-only.txt'])
      await runGit(repo, ['commit', '-m', 'main advance'])
      const mainTip = await runGit(repo, ['rev-parse', 'HEAD'])

      const zones = await collectCrGitDiffZones(
        repo,
        ['p-cr1'],
        new Map([['p-cr1', { baseTip: mainTip, tip: crTip, base: 'main' }]]),
        'main',
      )
      expect(zones.get('p-cr1')).toEqual(['cr.txt'])

      // Worktree scratch folder must resolve to main repo's scratch folder (matching bin/scratch)
      await runGit(repo, ['worktree', 'add', wt, 'cr/p-cr1'])
      expect(scratchRepoFolder(wt).folder).toBe(scratchRepoFolder(repo).folder)
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = prevXdg
      rmSync(tmpState, { recursive: true, force: true })
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('fetchKanbanSnapshot and fetchDecisionsSnapshot reuse provided fullBoard without spawning board', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'agents-noboard-'))
    try {
      const fullBoard: FullBoardData = {
        target: 'main',
        person: 'alice',
        syncInfo: { shared: false, remote: null, lastPullAt: null, lastWriteAt: null, storeBytes: null },
        items: [
          fullItem({ id: 'p-cr1', issue_type: 'change-request', status: 'open', title: 'Reused CR' }),
          fullItem({ id: 'p-d1', issue_type: 'decision', status: 'open', title: 'Reused Decision', description: '## Question\nPick one.' }),
        ],
      }
      const kanban = await fetchKanbanSnapshot({ cwd: emptyDir, fullBoard, regSessions: [] })
      expect(kanban.error).toBeNull()
      expect(kanban.cards.some(c => c.id === 'p-cr1')).toBe(true)

      const decs = await fetchDecisionsSnapshot({ cwd: emptyDir, repoRoot: emptyDir, fullBoard })
      expect(decs.error).toBeNull()
      expect(decs.decisions.map(d => d.id)).toEqual(['p-d1'])
    } finally {
      rmSync(emptyDir, { recursive: true, force: true })
    }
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
      expect(snap.counts.awaitingRelease).toBe(1)
      expect(snap.counts.decided).toBe(1)
      expect(snap.counts.inForce).toBe(1)
      // 0.6.0 lifecycle sort: awaiting-release (decided) before open before in_force
      expect(snap.decisions.map(d => d.id)).toEqual(['p-d1', 'p-q1', 'p-r1'])
      const q1 = snap.decisions.find(d => d.id === 'p-q1')!
      expect(q1.canReply).toBe(true)
      expect(q1.sourceRefs.some(r => r.path === 'home/pkg/mod.nix' && r.exists)).toBe(true)
      expect(snap.decisions.find(d => d.id === 'p-d1')?.canReply).toBe(false)
      expect(snap.decisions.find(d => d.id === 'p-d1')?.choiceAwaiting).toBe(true)
      expect(snap.decisions.find(d => d.id === 'p-r1')?.canReply).toBe(false)
      expect(snap.decisions.find(d => d.id === 'p-r1')?.decisionText).toBe('Use option A.')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('resolveWaveFromTopics parses generic welle-/wave- topic labels', () => {
    expect(resolveWaveFromTopics(['topic-x', 'welle-b'])).toEqual({ key: 'B', label: 'Wave B' })
    expect(resolveWaveFromTopics(['wave-2'])).toEqual({ key: '2', label: 'Wave 2' })
    expect(resolveWaveFromTopics(['security'])).toEqual({ key: null, label: null })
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
      regSessions: [],
      round: null,
      roundError: null,
      suggestions: [{ kind: 'release', key: 'release', count: 2, isRecommended: true }],
      isRoundRole: true,
      ptyBySession: {},
      allPtys: [],
      targetPty: null,
      syncStatus: { shared: false, remote: null, person: null, targetBranch: 'main', lastPullAt: null, lastWriteAt: null, storeMb: null, gitBranch: 'main', gitAhead: 0, gitBehind: 0 },
      workingQueue: { active: null, pending: [], recent: [] },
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

describe('translate.ts & workflows.ts', () => {
  test('detectLanguage distinguishes German, English, and neutral code text', () => {
    expect(detectLanguage('Diese Änderung muss vor der Freigabe geprüft werden')).toBe('de')
    expect(detectLanguage('This change must verify the existing contract before release')).toBe('en')
    expect(detectLanguage('`proj-a1b2c` home/patrick/agents/console/web.ts')).toBe('neutral')
  })

  test('workflows validateAndNormalizeWorkflowsDoc and save/load round-trip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-wf-'))
    try {
      const initial = await loadWorkflows(dir)
      expect(initial.exists).toBe(false)
      expect(initial.doc.workflows.length).toBeGreaterThanOrEqual(1)

      const normalized = validateAndNormalizeWorkflowsDoc({
        workflows: [{
          id: 'custom-flow',
          name: 'Custom Flow',
          steps: [
            { id: 'Build_Step', title: 'Build', role: 'implementer', engine: 'claude', onReturnStepId: 'Build_Step' },
            { id: 'check', title: 'Check', role: 'reviewer', engine: 'codex', access: 'read-only', onReturnStepId: 'Build_Step' },
            { id: 'verify', title: 'Verify', role: 'verifier', engine: 'any', access: 'read-only', onReturnStepId: 'missing' },
          ],
        }],
      })
      expect(normalized.workflows[0]!.steps[0]!.id).toBe('build-step')
      expect(normalized.workflows[0]!.steps[0]!.onReturnStepId).toBeNull()
      expect(normalized.workflows[0]!.steps[1]!.onReturnStepId).toBe('build-step')
      expect(normalized.workflows[0]!.steps[2]!.onReturnStepId).toBeNull()
      expect(() => validateAndNormalizeWorkflowsDoc({ workflows: [] })).toThrow()

      const saved = await saveWorkflows(dir, defaultWorkflowsDocument())
      expect(saved.exists).toBe(true)
      const reloaded = await loadWorkflows(dir)
      expect(reloaded.exists).toBe(true)
      expect(reloaded.error).toBeNull()
      expect(reloaded.doc.workflows.length).toBe(saved.doc.workflows.length)

      // Corrupt JSON surfaces error while returning defaults
      writeFileSync(join(dir, '.agents', 'workflows.json'), '{not-json', 'utf8')
      const corrupt = await loadWorkflows(dir)
      expect(corrupt.exists).toBe(true)
      expect(corrupt.error).toBeTruthy()
      expect(corrupt.doc.workflows.length).toBeGreaterThanOrEqual(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
