import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import {
  isRoundOpen,
  parseBoardConsole,
  parseRound,
  RELEASE_COMMAND,
  ROUND_ROLES,
  START_COMMAND,
} from '../claude/mods/console/hooks/engine.ts'
import {
  acceptText,
  answerText,
  canAcceptCr,
  canUpdateCr,
  consoleText,
  COUNT_GROUPS,
  countText,
  crCheckText,
  crDetailsText,
  crFailuresText,
  crKind,
  crLine,
  crMarks,
  crPriorityHint,
  crPriorityText,
  crRowCheckText,
  crRows,
  crRowStageText,
  crStageText,
  crSummaryText,
  crTreeText,
  crUnblocksHint,
  crUnblocksText,
  displayId,
  displayIds,
  fitText,
  isCrAccepting,
  itemSlot,
  plural,
  pullsText,
  recommendationMark,
  recommendationText,
  releasableCount,
  requestReviewText,
  returnText,
  roleText,
  roundWords,
  runNoun,
  staleHolds,
  staleSessions,
  startHint,
  suggestionText,
  updateText,
} from '../claude/mods/console/hooks/words.ts'
import type { ReviewEditsRef } from '../claude/mods/console/hooks/words.ts'
import type {
  ConsoleBoard,
  ConsoleCr,
  ConsoleItemSlot,
  ConsoleRole,
  ConsoleRound,
  ConsoleSession,
  ConsoleSuggestion,
} from '../claude/mods/console/types/index.d.ts'

export {
  acceptText,
  answerText,
  canAcceptCr,
  canUpdateCr,
  consoleText,
  COUNT_GROUPS,
  countText,
  crCheckText,
  crDetailsText,
  crFailuresText,
  crKind,
  crLine,
  crMarks,
  crPriorityHint,
  crPriorityText,
  crRowCheckText,
  crRows,
  crRowStageText,
  crStageText,
  crSummaryText,
  crTreeText,
  crUnblocksHint,
  crUnblocksText,
  displayId,
  displayIds,
  fitText,
  isCrAccepting,
  isRoundOpen,
  itemSlot,
  plural,
  pullsText,
  recommendationMark,
  recommendationText,
  RELEASE_COMMAND,
  releasableCount,
  requestReviewText,
  returnText,
  roleText,
  ROUND_ROLES,
  roundWords,
  runNoun,
  staleHolds,
  staleSessions,
  START_COMMAND,
  startHint,
  suggestionText,
  updateText,
}
export type {
  ConsoleBoard,
  ConsoleCr,
  ConsoleItemSlot,
  ConsoleRole,
  ConsoleRound,
  ConsoleSession,
  ConsoleSuggestion,
  ReviewEditsRef,
}

export type PtyMeta = {
  pid: number
  childPid: number
  tool?: string
  command?: string
  name?: string | null
  cwd: string
  socket: string
  startedAt: string
  argv: string[]
}

export type MatchedPtyTarget = {
  pty: PtyMeta
  session: RegistrySession | null
}

export type RegistrySession = {
  session: string
  role: string
  actor: string
  tool: string
  pulls: string[]
  pid: number | null
  project: string | null
  pty_socket: string | null
  registered_at: string | null
  active_at: string | null
  workers: Record<string, string>
  worker_cap: number | null
}

export type FullSyncInfo = {
  shared: boolean
  remote: string | null
  lastPullAt: string | null
  lastWriteAt: string | null
  storeBytes: number | null
}

export type FullBoardDependency = {
  issue_id: string
  depends_on_id: string
  type: string
}

export type FullBoardItem = {
  id: string
  title: string
  status: string
  priority: number
  issue_type: string
  description: string
  design: string
  assignee: string | null
  parent: string | null
  labels: string[]
  dependencies: FullBoardDependency[]
  metadata: Record<string, unknown>
  created_at: string | null
  updated_at: string | null
  comment_count: number
  kind: string | null
  stage: string | null
  after: string | null
  landingPending: boolean
  choiceAwaiting: boolean
  milestoneId: string | null
  openBlockers: string[]
}

export type FullBoardData = {
  target: string
  person: string | null
  syncInfo: FullSyncInfo
  items: FullBoardItem[]
}

export type SyncStatus = {
  shared: boolean
  remote: string | null
  person: string | null
  targetBranch: string
  lastPullAt: string | null
  lastWriteAt: string | null
  storeMb: number | null
  gitBranch: string | null
  gitAhead: number
  gitBehind: number
}

export type WorkingQueueJobKind = 'refresh' | 'sync' | 'open' | 'assign'
export type WorkingQueueJobStatus = 'pending' | 'running' | 'done' | 'error'

export type WorkingQueueJob = {
  id: string
  kind: WorkingQueueJobKind
  itemId: string | null
  label: string
  actor: string
  status: WorkingQueueJobStatus
  position: number | null
  waitingBehind: string | null
  queuedAt: string
  startedAt: string | null
  finishedAt: string | null
  output: string | null
  error: string | null
}

export type WorkingQueueSnapshot = {
  active: WorkingQueueJob | null
  pending: WorkingQueueJob[]
  recent: WorkingQueueJob[]
}

export type ConsoleSnapshot = {
  cwd: string
  repoRoot: string
  updatedAt: string
  selectedSessionId: string | null
  role: ConsoleRole | null
  board: ConsoleBoard | null
  full: FullBoardData | null
  regSessions: RegistrySession[]
  round: ConsoleRound | null
  roundError: string | null
  suggestions: ConsoleSuggestion[]
  isRoundRole: boolean
  ptyBySession: Record<string, PtyMeta>
  allPtys: PtyMeta[]
  targetPty: PtyMeta | null
  syncStatus: SyncStatus
  workingQueue: WorkingQueueSnapshot
  errors: string[]
}

export type ItemReviewReports = {
  codex: {
    stale: boolean
    finishedAt: string | null
    path: string
    summary: string
    fullText: string
  } | null
  lead: Array<{
    kind: 'pass' | 'return'
    author: string
    createdAt: string
    text: string
  }>
}

export type ItemDetail = {
  id: string
  slot: ConsoleItemSlot | null
  plain: string
  reviewReports: ItemReviewReports
  error: string | null
}

export type ItemReviewActivity = {
  phase: 'running' | 'ready_for_lead' | 'stale' | 'abandoned'
  tool: string
  actor: string | null
  startedAt: string | null
  finishedAt: string | null
  reportPath: string | null
  verdictSnippet: string | null
  leadReview?: {
    active: boolean
    actor: string | null
    tool: string
    startedAt: string
  } | null
}

const HOME = homedir()

function xdgStateHome(): string {
  const xdg = process.env.XDG_STATE_HOME || ''
  return xdg.startsWith('/') ? xdg : join(HOME, '.local', 'state')
}

const STATE_BASE = xdgStateHome()
const PTY_DIR = join(STATE_BASE, 'agents', 'console-pty')
const SESSION_STATE_DIR = join(STATE_BASE, 'agents', 'sessions')
const CODEX_LOCKS_DIR = join(HOME, '.codex', 'thread-writer-locks')

const SESSION_ENV_VARS = [
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_SOURCE_METADATA',
  'BEADS_ACTOR',
  'CLAUDE_CODE_SESSION_ID',
  'CODEX_SESSION_ID',
  'CODEX_THREAD_ID',
] as const

export function skillPrefixForTool(tool?: string | null): string {
  return tool === 'codex' ? '$' : '/'
}

export function reviewEditsRef(cr: ConsoleCr): ReviewEditsRef | null {
  if (!cr.review?.edited || !cr.worktree || !cr.review.opened) return null
  return { tree: cr.worktree, tip: cr.review.opened }
}

export function binPath(tool: string): string {
  const here = dirname(import.meta.path)
  const sibling = join(here, tool)
  if (existsSync(sibling)) return sibling
  const devBin = join(here, '..', 'bin', tool)
  if (existsSync(devBin)) return devBin
  return join(HOME, '.agents', 'bin', tool)
}

export function envForSession(sessionId: string | null, tool?: string | null): Record<string, string | null> {
  const env: Record<string, string | null> = {}
  for (const key of SESSION_ENV_VARS) env[key] = null
  if (sessionId) {
    const t = (tool || '').toLowerCase()
    if (t === 'claude') env.CLAUDE_CODE_SESSION_ID = sessionId
    else if (t === 'codex') env.CODEX_SESSION_ID = sessionId
    else env.ANTIGRAVITY_CONVERSATION_ID = sessionId
  }
  return env
}

export function getWatchPaths(repoRoot: string): string[] {
  return [
    SESSION_STATE_DIR,
    PTY_DIR,
    CODEX_LOCKS_DIR,
    join(repoRoot, '.beads'),
  ].filter(p => existsSync(p))
}

/**
 * Read-only check: Codex maintains `~/.codex/thread-writer-locks/<session>.lock` while alive.
 * Returns `true` (alive), `false` (closed), or `null` (lock directory unavailable -> unknown).
 * Never mutates session registry files (session_registry.py owns those under its lock).
 */
export function isCodexSessionAlive(sessionId: string): boolean | null {
  if (!sessionId || !existsSync(CODEX_LOCKS_DIR)) return null
  return existsSync(join(CODEX_LOCKS_DIR, `${sessionId}.lock`))
}

// Separate single-flight queues: writes (WorkingQueue jobs) never block UI reads,
// while reads stay serialized so polling never storms Dolt/bd.
let readTail: Promise<void> = Promise.resolve()
let writeTail: Promise<void> = Promise.resolve()

let jobSeq = 0
let activeQueueJob: WorkingQueueJob | null = null
const pendingQueueJobs: WorkingQueueJob[] = []
const recentQueueJobs: WorkingQueueJob[] = []
const MAX_RECENT_QUEUE_JOBS = 12
let queueListener: ((snap: WorkingQueueSnapshot) => void) | null = null

export function setWorkingQueueListener(fn: ((snap: WorkingQueueSnapshot) => void) | null): void {
  queueListener = fn
}

export function getWorkingQueueSnapshot(): WorkingQueueSnapshot {
  const behindLabel = activeQueueJob?.label ?? null
  return {
    active: activeQueueJob ? { ...activeQueueJob, position: 0, waitingBehind: null } : null,
    pending: pendingQueueJobs.map((j, idx) => ({
      ...j,
      position: idx + 1,
      waitingBehind: idx === 0 ? behindLabel : (pendingQueueJobs[idx - 1]?.label ?? behindLabel),
    })),
    recent: recentQueueJobs.map(j => ({ ...j, position: null, waitingBehind: null })),
  }
}

function notifyWorkingQueue(): void {
  if (!queueListener) return
  try {
    queueListener(getWorkingQueueSnapshot())
  } catch {}
}

export function serializedRead<T>(fn: () => Promise<T>): Promise<T> {
  const next = readTail.then(fn, fn)
  readTail = next.then(() => undefined, () => undefined)
  return next
}

export function serializedWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeTail.then(fn, fn)
  writeTail = next.then(() => undefined, () => undefined)
  return next
}

export function enqueueWorkingJob<T extends { ok: boolean; output?: string; error?: string }>(
  spec: {
    kind: WorkingQueueJobKind
    itemId: string | null
    label: string
    actor?: string | null
  },
  work: () => Promise<T>,
  onFinished?: (job: WorkingQueueJob, result: T) => void,
): { job: WorkingQueueJob; promise: Promise<T>; deduplicated: boolean } {
  // Deduplicate active or already-queued jobs of the same kind + itemId.
  if (spec.itemId) {
    if (activeQueueJob && activeQueueJob.kind === spec.kind && activeQueueJob.itemId === spec.itemId) {
      return {
        job: { ...activeQueueJob, position: 0, waitingBehind: null },
        promise: Promise.resolve({ ok: true, output: 'already running' } as T),
        deduplicated: true,
      }
    }
    const existingIdx = pendingQueueJobs.findIndex(j => j.kind === spec.kind && j.itemId === spec.itemId)
    if (existingIdx >= 0) {
      const existing = pendingQueueJobs[existingIdx]!
      return {
        job: {
          ...existing,
          position: existingIdx + 1,
          waitingBehind: existingIdx === 0 ? (activeQueueJob?.label ?? null) : (pendingQueueJobs[existingIdx - 1]?.label ?? null),
        },
        promise: Promise.resolve({ ok: true, output: 'already queued' } as T),
        deduplicated: true,
      }
    }
  }

  const job: WorkingQueueJob = {
    id: `job-${++jobSeq}`,
    kind: spec.kind,
    itemId: spec.itemId,
    label: spec.label,
    actor: spec.actor ? spec.actor.slice(-8) : 'console',
    status: 'pending',
    position: pendingQueueJobs.length + 1,
    waitingBehind: activeQueueJob?.label ?? pendingQueueJobs[pendingQueueJobs.length - 1]?.label ?? null,
    queuedAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    output: null,
    error: null,
  }
  pendingQueueJobs.push(job)
  notifyWorkingQueue()

  const promise = serializedWrite(async () => {
    const idx = pendingQueueJobs.indexOf(job)
    if (idx >= 0) pendingQueueJobs.splice(idx, 1)
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    job.position = 0
    job.waitingBehind = null
    activeQueueJob = job
    notifyWorkingQueue()

    let res: T
    try {
      res = await work()
      job.status = res.ok ? 'done' : 'error'
      job.output = res.output ? res.output.slice(0, 600) : null
      job.error = res.ok ? null : (res.error ? res.error.slice(0, 600) : 'failed')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      job.status = 'error'
      job.error = msg.slice(0, 600)
      res = { ok: false, error: msg } as T
    } finally {
      job.finishedAt = new Date().toISOString()
      job.position = null
      job.waitingBehind = null
      if (activeQueueJob === job) activeQueueJob = null
      recentQueueJobs.unshift({ ...job })
      if (recentQueueJobs.length > MAX_RECENT_QUEUE_JOBS) {
        recentQueueJobs.length = MAX_RECENT_QUEUE_JOBS
      }
      notifyWorkingQueue()
    }
    if (onFinished) {
      try {
        onFinished(job, res)
      } catch {}
    }
    return res
  })

  return { job: { ...job }, promise, deduplicated: false }
}

export type RunResult = { exitCode: number; stdout: string; stderr: string }

export async function runBin(
  tool: string,
  args: string[],
  cwd: string,
  envExtra?: Record<string, string | null>,
  timeoutMs = 45_000,
): Promise<RunResult> {
  const exe = binPath(tool)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v
  }
  if (envExtra) {
    for (const [k, v] of Object.entries(envExtra)) {
      if (v === null) delete env[k]
      else env[k] = v
    }
  }
  const proc = Bun.spawn([exe, ...args], {
    cwd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const timer = setTimeout(() => {
    try { proc.kill() } catch {}
  }, timeoutMs)
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { exitCode, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveRepoRoot(cwd: string): Promise<string> {
  const proc = Bun.spawn(['git', 'rev-parse', '--show-toplevel'], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  return code === 0 && out.trim() ? resolve(out.trim()) : resolve(cwd)
}

async function runGitQuick(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const proc = Bun.spawn(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return { ok: code === 0, stdout: stdout.trim() }
  } catch {
    return { ok: false, stdout: '' }
  }
}

function parseFullBoardData(raw: unknown): FullBoardData | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const si = (obj.syncInfo && typeof obj.syncInfo === 'object' ? obj.syncInfo : {}) as Record<string, unknown>
  const rawItems = Array.isArray(obj.items) ? (obj.items as Array<Record<string, unknown>>) : []
  const items: FullBoardItem[] = rawItems
    .filter(it => it && typeof it.id === 'string')
    .map(it => ({
      id: String(it.id),
      title: typeof it.title === 'string' ? it.title : '',
      status: typeof it.status === 'string' ? it.status : 'open',
      priority: typeof it.priority === 'number' ? it.priority : 2,
      issue_type: typeof it.issue_type === 'string' ? it.issue_type : 'task',
      description: typeof it.description === 'string' ? it.description : '',
      design: typeof it.design === 'string' ? it.design : '',
      assignee: typeof it.assignee === 'string' && it.assignee ? it.assignee : null,
      parent: typeof it.parent === 'string' && it.parent ? it.parent : null,
      labels: Array.isArray(it.labels) ? it.labels.map(String) : [],
      dependencies: Array.isArray(it.dependencies) ? (it.dependencies as FullBoardDependency[]) : [],
      metadata: it.metadata && typeof it.metadata === 'object' && !Array.isArray(it.metadata)
        ? (it.metadata as Record<string, unknown>)
        : {},
      created_at: typeof it.created_at === 'string' ? it.created_at : null,
      updated_at: typeof it.updated_at === 'string' ? it.updated_at : null,
      comment_count: typeof it.comment_count === 'number' ? it.comment_count : 0,
      kind: typeof it.kind === 'string' ? it.kind : null,
      stage: typeof it.stage === 'string' ? it.stage : null,
      after: typeof it.after === 'string' ? it.after : null,
      landingPending: it.landingPending === true,
      choiceAwaiting: it.choiceAwaiting === true,
      milestoneId: typeof it.milestoneId === 'string' ? it.milestoneId : null,
      openBlockers: Array.isArray(it.openBlockers) ? it.openBlockers.map(String) : [],
    }))
  return {
    target: typeof obj.target === 'string' && obj.target.trim() ? obj.target.trim() : 'main',
    person: typeof obj.person === 'string' && obj.person.trim() ? obj.person.trim() : null,
    syncInfo: {
      shared: si.shared === true,
      remote: typeof si.remote === 'string' ? si.remote : null,
      lastPullAt: typeof si.lastPullAt === 'string' ? si.lastPullAt : null,
      lastWriteAt: typeof si.lastWriteAt === 'string' ? si.lastWriteAt : null,
      storeBytes: typeof si.storeBytes === 'number' && Number.isFinite(si.storeBytes) ? si.storeBytes : null,
    },
    items,
  }
}

export async function readSyncStatus(cwd: string, full: FullBoardData | null): Promise<SyncStatus> {
  const shared = full?.syncInfo.shared ?? false
  const remote = full?.syncInfo.remote ?? null
  const targetBranch = full?.target || 'main'
  const storeBytes = full?.syncInfo.storeBytes ?? null
  const storeMb = storeBytes !== null ? Math.round(storeBytes / (1024 * 1024)) : null
  const gitRemote = remote || 'origin'

  const [personRes, branchRes, countsRes] = await Promise.all([
    full?.person ? Promise.resolve({ ok: true, stdout: full.person }) : runGitQuick(cwd, ['config', 'agents.person']),
    runGitQuick(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGitQuick(cwd, ['rev-list', '--left-right', '--count', `${targetBranch}...${gitRemote}/${targetBranch}`]),
  ])

  let gitAhead = 0
  let gitBehind = 0
  if (countsRes.ok && countsRes.stdout) {
    const parts = countsRes.stdout.split(/\s+/)
    gitAhead = Number(parts[0]) || 0
    gitBehind = Number(parts[1]) || 0
  }

  return {
    shared,
    remote,
    person: personRes.ok && personRes.stdout ? personRes.stdout : null,
    targetBranch,
    lastPullAt: full?.syncInfo.lastPullAt ?? null,
    lastWriteAt: full?.syncInfo.lastWriteAt ?? null,
    storeMb,
    gitBranch: branchRes.ok && branchRes.stdout ? branchRes.stdout : null,
    gitAhead,
    gitBehind,
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function discoverPtys(): PtyMeta[] {
  if (!existsSync(PTY_DIR)) return []
  const live: PtyMeta[] = []
  for (const name of readdirSync(PTY_DIR)) {
    if (!name.startsWith('pty-') || !name.endsWith('.json')) continue
    const metaPath = join(PTY_DIR, name)
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as PtyMeta
      if (isPidAlive(meta.pid) && existsSync(meta.socket)) {
        live.push(meta)
      } else {
        try { unlinkSync(metaPath) } catch {}
        try { if (meta.socket) unlinkSync(meta.socket) } catch {}
      }
    } catch {
      // Ignore half-written metadata files.
    }
  }
  return live.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

async function parentPidMap(): Promise<Map<number, number>> {
  const proc = Bun.spawn(['ps', '-eo', 'pid=,ppid='], { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  const map = new Map<number, number>()
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 2) {
      const pid = Number(parts[0])
      const ppid = Number(parts[1])
      if (Number.isInteger(pid) && Number.isInteger(ppid)) map.set(pid, ppid)
    }
  }
  return map
}

function isDescendant(pid: number, ancestor: number, ppids: Map<number, number>): boolean {
  let cur: number | undefined = pid
  for (let depth = 0; depth < 16 && cur !== undefined && cur > 1; depth++) {
    if (cur === ancestor) return true
    cur = ppids.get(cur)
  }
  return false
}

function sameRepoPath(pathA: string | null | undefined, repoRoot: string): boolean {
  if (!pathA) return false
  const a = resolve(pathA).toLowerCase()
  const r = resolve(repoRoot).toLowerCase()
  return a === r || a.startsWith(`${r}/`)
}

export async function matchPtysToSessions(
  ptys: PtyMeta[],
  regSessions: RegistrySession[],
  repoRoot: string,
  ppids?: Map<number, number>,
): Promise<MatchedPtyTarget[]> {
  const matchedSessionByPty = new Map<string, RegistrySession>()
  const usedSessions = new Set<string>()

  // Pass 0: authoritative pty_socket recorded by session_registry from AGENTS_CONSOLE_PTY_SOCKET.
  for (const pty of ptys) {
    const hit = regSessions.find(r =>
      !usedSessions.has(r.session)
      && r.pty_socket !== null
      && r.pty_socket === pty.socket,
    )
    if (hit) {
      matchedSessionByPty.set(pty.socket, hit)
      usedSessions.add(hit.session)
    }
  }

  // Pass 1: exact PID or process-tree descendant match (fallback when pty_socket was not recorded).
  const needsPidMatch = ptys.some(p => !matchedSessionByPty.has(p.socket))
    && regSessions.some(r => !usedSessions.has(r.session) && r.pid !== null)
  if (needsPidMatch) {
    const pidTree = ppids ?? await parentPidMap()
    for (const pty of ptys) {
      if (matchedSessionByPty.has(pty.socket)) continue
      const hit = regSessions.find(r =>
        !usedSessions.has(r.session)
        && r.pid !== null
        && (
          r.pid === pty.childPid
          || r.pid === pty.pid
          || isDescendant(r.pid, pty.childPid, pidTree)
          || isDescendant(r.pid, pty.pid, pidTree)
        ),
      )
      if (hit) {
        matchedSessionByPty.set(pty.socket, hit)
        usedSessions.add(hit.session)
      }
    }
  }

  // Pass 2: explicit --name matching actor or session ID.
  for (const pty of ptys) {
    if (matchedSessionByPty.has(pty.socket) || !pty.name) continue
    const label = pty.name.toLowerCase()
    const hit = regSessions.find(r =>
      !usedSessions.has(r.session)
      && (r.actor.toLowerCase() === label || r.session.toLowerCase() === label),
    )
    if (hit) {
      matchedSessionByPty.set(pty.socket, hit)
      usedSessions.add(hit.session)
    }
  }

  // Pass 3: unambiguous 1-to-1 fallback for pid-less tools in the same repo (never guesses among multiple).
  const unmatchedByTool = new Map<string, PtyMeta[]>()
  for (const pty of ptys) {
    if (matchedSessionByPty.has(pty.socket) || !pty.tool || !sameRepoPath(pty.cwd, repoRoot)) continue
    const list = unmatchedByTool.get(pty.tool) ?? []
    list.push(pty)
    unmatchedByTool.set(pty.tool, list)
  }
  for (const [tool, toolPtys] of unmatchedByTool) {
    if (toolPtys.length !== 1) continue
    const candidates = regSessions.filter(
      r => !usedSessions.has(r.session) && r.pid === null && r.tool === tool && sameRepoPath(r.project, repoRoot),
    )
    if (candidates.length === 1) {
      matchedSessionByPty.set(toolPtys[0]!.socket, candidates[0]!)
      usedSessions.add(candidates[0]!.session)
    }
  }

  return ptys.map(pty => ({
    pty,
    session: matchedSessionByPty.get(pty.socket) ?? null,
  }))
}

export async function readRegistrySessions(cwd: string): Promise<RegistrySession[]> {
  const res = await runBin('session', ['list'], cwd, undefined, 10_000)
  if (res.exitCode !== 0) return []
  const items: RegistrySession[] = []
  for (const line of res.stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const raw = JSON.parse(trimmed) as Record<string, unknown>
      items.push({
        session: String(raw.session ?? ''),
        role: String(raw.role ?? ''),
        actor: String(raw.actor ?? ''),
        tool: String(raw.tool ?? ''),
        pulls: Array.isArray(raw.pulls) ? raw.pulls.map(String) : [],
        pid: typeof raw.pid === 'number' ? raw.pid : null,
        project: typeof raw.project === 'string' ? raw.project : null,
        pty_socket: typeof raw.pty_socket === 'string' && raw.pty_socket ? raw.pty_socket : null,
        registered_at: typeof raw.registered_at === 'string' ? raw.registered_at : null,
        active_at: typeof raw.active_at === 'string' ? raw.active_at : null,
        workers: raw.workers && typeof raw.workers === 'object' && !Array.isArray(raw.workers)
          ? Object.fromEntries(Object.entries(raw.workers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
          : {},
        worker_cap: typeof raw.worker_cap === 'number' ? raw.worker_cap : null,
      })
    } catch {
      // Skip non-JSON lines.
    }
  }
  return items
}

function selectSession(
  sessions: ConsoleSession[],
  preferred: string | null,
): ConsoleSession | null {
  if (sessions.length === 0) return null
  if (preferred) {
    const exact = sessions.find(s => s.session === preferred || s.actor === preferred)
    if (exact) return exact
  }
  const rank = (s: ConsoleSession): number => {
    let score = 0
    if (s.state === 'active') score += 100
    else if (s.state === 'idle') score += 50
    else if (s.state === 'gone') score -= 100
    if (s.tool === 'agy') score += 40
    if (ROUND_ROLES.includes(s.role)) score += 30
    return score
  }
  return [...sessions].sort((a, b) => rank(b) - rank(a))[0] ?? null
}

export function buildSuggestions(
  board: ConsoleBoard | null,
  role: ConsoleRole | null,
  round: ConsoleRound | null,
): ConsoleSuggestion[] {
  if (round === null || isRoundOpen(round)) return []
  const proposed: ConsoleSuggestion[] = (round.next?.rounds ?? []).map((one, i) => ({
    ...one,
    kind: 'round' as const,
    key: `round-${i}`,
    number: i + 1,
    isCompacting: one.fresh && round.isContextLarge,
    isRecommended: false,
  }))
  const releasable = releasableCount(board, role, round)
  if (releasable > 0) {
    proposed.push({ kind: 'release', key: 'release', count: releasable, isRecommended: false })
  }
  return proposed.map((one, i) => ({ ...one, isRecommended: i === 0 }))
}

const inFlightFullBoard = new Map<string, Promise<{ board: ConsoleBoard | null; full: FullBoardData | null; error: string | null }>>()

export function invalidateFullBoardCoalescing(): void {
  inFlightFullBoard.clear()
}

export async function fetchFullBoard(
  cwd: string,
  sessionId?: string | null,
): Promise<{ board: ConsoleBoard | null; full: FullBoardData | null; error: string | null }> {
  const key = `${resolve(cwd)}\0${sessionId ?? ''}`
  const existing = inFlightFullBoard.get(key)
  if (existing) return existing
  const promise = serializedRead(async () => {
    const res = await runBin('board', ['console', '--full'], cwd, envForSession(sessionId ?? null), 60_000)
    if (res.exitCode !== 0) {
      return {
        board: null,
        full: null,
        error: `board console --full failed (${res.exitCode}): ${(res.stderr || res.stdout).trim()}`,
      }
    }
    try {
      const raw = JSON.parse(res.stdout) as Record<string, unknown>
      const parsed = parseBoardConsole(raw)
      const board: ConsoleBoard = { ...parsed, agents: [], scratch: null, error: null }
      const full = parseFullBoardData(raw.full)
      return { board, full, error: null }
    } catch (err) {
      return {
        board: null,
        full: null,
        error: `board console --full parse error: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }).finally(() => {
    if (inFlightFullBoard.get(key) === promise) inFlightFullBoard.delete(key)
  })
  inFlightFullBoard.set(key, promise)
  return promise
}

export async function fetchSnapshot(opts: {
  cwd: string
  preferredSession?: string | null
}): Promise<ConsoleSnapshot> {
  return serializedRead(async () => {
    const cwd = resolve(opts.cwd)
    const repoRoot = await resolveRepoRoot(cwd)
    const errors: string[] = []
    const allPtys = discoverPtys()
    const regSessions = await readRegistrySessions(cwd)

    const preferredReg = opts.preferredSession
      ? regSessions.find(s => s.session === opts.preferredSession || s.actor === opts.preferredSession) ?? null
      : null
    const preferredId = preferredReg?.session ?? opts.preferredSession ?? null

    let board: ConsoleBoard | null = null
    let full: FullBoardData | null = null
    let chosen: ConsoleSession | null = null

    const firstBoard = await runBin('board', ['console', '--full'], cwd, envForSession(preferredId, preferredReg?.tool), 60_000)
    if (firstBoard.exitCode === 0) {
      try {
        const raw = JSON.parse(firstBoard.stdout) as Record<string, unknown>
        const parsed = parseBoardConsole(raw)
        board = { ...parsed, agents: [], scratch: null, error: null }
        full = parseFullBoardData(raw.full)
        for (const s of board.sessions) {
          if (s.tool === 'codex' && isCodexSessionAlive(s.session) === false) s.state = 'gone'
        }
        chosen = selectSession(board.sessions, opts.preferredSession ?? null)
        // If no explicit session was requested and the auto-selected one holds items, refresh its `items` slice.
        if (!preferredId && chosen && chosen.holds > 0) {
          const second = await runBin('board', ['console'], cwd, envForSession(chosen.session, chosen.tool), 60_000)
          if (second.exitCode === 0) {
            const p2 = parseBoardConsole(JSON.parse(second.stdout))
            board = { ...p2, agents: [], scratch: null, error: null }
            for (const s of board.sessions) {
              if (s.tool === 'codex' && isCodexSessionAlive(s.session) === false) s.state = 'gone'
            }
            chosen = selectSession(board.sessions, chosen.session)
          }
        }
      } catch (err) {
        errors.push(`board console: ${err instanceof Error ? err.message : String(err)}`)
      }
    } else {
      errors.push(`board console: exit ${firstBoard.exitCode}: ${(firstBoard.stderr || firstBoard.stdout).trim()}`)
    }

    const role: ConsoleRole | null = chosen
      ? { session: chosen.session, role: chosen.role, actor: chosen.actor, tool: chosen.tool }
      : null
    const isRoundRole = role !== null && ROUND_ROLES.includes(role.role)

    // Scratch line (best-effort)
    const scratchRes = await runBin('scratch', ['status', '--line'], cwd, undefined, 10_000)
    if (board && scratchRes.exitCode === 0) {
      const line = scratchRes.stdout.trim()
      board.scratch = line || null
    }

    // Protocol round state (only for deciding roles)
    let round: ConsoleRound | null = null
    let roundError: string | null = null
    if (role && isRoundRole) {
      const protoRes = await runBin(
        'protocol',
        ['--session', role.session, 'show', '--json'],
        cwd,
        envForSession(role.session, role.tool),
        45_000,
      )
      if (protoRes.exitCode === 0) {
        try {
          round = parseRound(JSON.parse(protoRes.stdout))
        } catch (err) {
          roundError = `protocol show: ${err instanceof Error ? err.message : String(err)}`
        }
      } else {
        roundError = `protocol show: exit ${protoRes.exitCode}: ${(protoRes.stderr || protoRes.stdout).trim()}`
      }
    }

    // Match PTY sockets to sessions (pty_socket first, then PID tree, --name, unambiguous 1:1 fallback).
    const ptyBySession: Record<string, PtyMeta> = {}
    const matchedPtys = await matchPtysToSessions(allPtys, regSessions, repoRoot)
    for (const entry of matchedPtys) {
      if (entry.session) ptyBySession[entry.session.session] = entry.pty
    }

    let targetPty: PtyMeta | null = role ? ptyBySession[role.session] ?? null : null
    if (!targetPty && role) {
      const sameToolRepoPtys = allPtys.filter(p =>
        sameRepoPath(p.cwd, repoRoot)
        && (!p.tool || p.tool === role.tool)
        && !Object.values(ptyBySession).some(used => used.socket === p.socket),
      )
      if (sameToolRepoPtys.length === 1) {
        targetPty = sameToolRepoPtys[0]!
        ptyBySession[role.session] = targetPty
      }
    }

    const syncStatus = await readSyncStatus(cwd, full)

    const suggestions = isRoundRole && role?.role !== 'autopilot'
      ? buildSuggestions(board, role, round)
      : []

    return {
      cwd,
      repoRoot,
      updatedAt: new Date().toISOString(),
      selectedSessionId: role?.session ?? null,
      role,
      board,
      full,
      regSessions,
      round,
      roundError,
      suggestions,
      isRoundRole,
      ptyBySession,
      allPtys,
      targetPty,
      syncStatus,
      workingQueue: getWorkingQueueSnapshot(),
      errors,
    }
  })
}

function extractReviewHeadingLines(markdown: string): { lines: string[]; headingIdx: number } {
  const lines = markdown.split(/\r?\n/)
  const headingIdx = lines.findIndex(l => /^##\s+(?:urteil|verdict|fazit|ergebnis|zusammenfassung)\b/i.test(l.trim()))
  return { lines, headingIdx }
}

function extractReviewSummaryBlock(markdown: string): string {
  const { lines, headingIdx } = extractReviewHeadingLines(markdown)
  if (headingIdx >= 0) {
    const body: string[] = []
    for (let i = headingIdx + 1; i < lines.length; i++) {
      const line = lines[i]!
      if (/^##\s+/.test(line.trim())) break
      body.push(line)
    }
    const trimmed = body.join('\n').trim()
    if (trimmed) return trimmed
  }
  return lines.slice(0, 20).join('\n').trim()
}

export async function fetchItemDetails(cwd: string, id: string, sessionId: string | null): Promise<ItemDetail> {
  return serializedRead(async () => {
    const [repoRoot, regSessions] = await Promise.all([resolveRepoRoot(cwd), readRegistrySessions(cwd)])
    const reg = sessionId ? regSessions.find(s => s.session === sessionId || s.actor === sessionId) ?? null : null
    const env = envForSession(reg?.session ?? sessionId, reg?.tool)
    const [jsonRes, plainRes] = await Promise.all([
      runBin('board', ['show', id, '--json'], cwd, env, 30_000),
      runBin('board', ['show', id], cwd, env, 30_000),
    ])
    let slot: ConsoleItemSlot | null = null
    let error: string | null = null
    let rawEntry: Record<string, unknown> | null = null
    if (jsonRes.exitCode === 0) {
      try {
        const parsed = JSON.parse(jsonRes.stdout) as Record<string, unknown>
        const entry = parsed[id]
        if (entry && typeof entry === 'object') {
          rawEntry = entry as Record<string, unknown>
          slot = itemSlot(id, rawEntry)
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
      }
    } else {
      error = (jsonRes.stderr || jsonRes.stdout).trim() || `exit ${jsonRes.exitCode}`
    }

    // Build structured review reports for both Codex (codex-review.md) and Lead (board pass / board return comments).
    const lead: ItemReviewReports['lead'] = []
    const comments = Array.isArray(rawEntry?.comments) ? (rawEntry.comments as Array<Record<string, unknown>>) : []
    for (const cm of comments) {
      const text = typeof cm.text === 'string' ? cm.text.trim() : ''
      if (/^board pass:/i.test(text)) {
        lead.push({
          kind: 'pass',
          author: typeof cm.author === 'string' ? cm.author : 'lead',
          createdAt: typeof cm.created_at === 'string' ? cm.created_at : '',
          text: text.replace(/^board pass:\s*/i, ''),
        })
      } else if (/^board return:/i.test(text)) {
        lead.push({
          kind: 'return',
          author: typeof cm.author === 'string' ? cm.author : 'lead',
          createdAt: typeof cm.created_at === 'string' ? cm.created_at : '',
          text: text.replace(/^board return:\s*/i, ''),
        })
      }
    }
    lead.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    let codex: ItemReviewReports['codex'] = null
    try {
      const reportPath = join(resolveItemScratchDir(repoRoot, id), 'codex-review.md')
      if (existsSync(reportPath)) {
        const fullText = readFileSync(reportPath, 'utf8').trim()
        const mtimeMs = statSync(reportPath).mtimeMs
        const metaObj = (rawEntry?.metadata && typeof rawEntry.metadata === 'object') ? (rawEntry.metadata as Record<string, unknown>) : null
        const checkAtStr = typeof metaObj?.check_at === 'string' ? metaObj.check_at : null
        const checkAtMs = checkAtStr ? Date.parse(checkAtStr) : 0
        const isStale = rawEntry?.status === 'in_review' && Number.isFinite(checkAtMs) && checkAtMs > 0 && mtimeMs < checkAtMs
        codex = {
          stale: isStale,
          finishedAt: mtimeMs ? new Date(mtimeMs).toISOString() : null,
          path: reportPath,
          summary: extractReviewSummaryBlock(fullText),
          fullText,
        }
      }
    } catch {}

    const plain = plainRes.exitCode === 0 ? plainRes.stdout.trim() : (plainRes.stderr || plainRes.stdout).trim()
    return { id, slot, plain, reviewReports: { codex, lead }, error }
  })
}

async function resolveSessionEnv(cwd: string, sessionId: string | null): Promise<Record<string, string | null>> {
  if (!sessionId) return envForSession(null)
  const regSessions = await readRegistrySessions(cwd)
  const reg = regSessions.find(s => s.session === sessionId || s.actor === sessionId) ?? null
  return envForSession(reg?.session ?? sessionId, reg?.tool)
}

export async function openCrReview(cwd: string, id: string, sessionId: string | null): Promise<{ ok: boolean; path?: string; error?: string }> {
  const { promise } = enqueueWorkingJob(
    { kind: 'open', itemId: id, label: `Open ${displayId(id, null)}`, actor: sessionId },
    async () => {
      const env = await resolveSessionEnv(cwd, sessionId)
      const res = await runBin('board', ['review', 'open', id], cwd, env, 45_000)
      const out = res.stdout.trim()
      if (res.exitCode === 0 && out) {
        const path = out.split('\n').pop()?.trim() ?? out
        return { ok: true, path, output: path }
      }
      return { ok: false, error: (res.stderr || res.stdout).trim() || `exit ${res.exitCode}` }
    },
  )
  return promise
}

export function enqueueRefreshCr(
  cwd: string,
  id: string,
  sessionId: string | null,
  onFinished?: (job: WorkingQueueJob, result: { ok: boolean; output?: string; error?: string }) => void,
): { job: WorkingQueueJob; promise: Promise<{ ok: boolean; output?: string; error?: string }>; deduplicated: boolean } {
  return enqueueWorkingJob(
    { kind: 'refresh', itemId: id, label: `Refresh ${displayId(id, null)}`, actor: sessionId },
    async () => {
      const env = await resolveSessionEnv(cwd, sessionId)
      const res = await runBin('board', ['cr', 'refresh', id], cwd, env, 300_000)
      const combined = (res.stdout || res.stderr).trim()
      if (res.exitCode === 0) {
        const firstLine = combined.split('\n').find(l => l.trim().length > 0) ?? 'refreshed'
        if (/\bcheck fail/i.test(firstLine)) {
          return { ok: false, output: combined, error: firstLine }
        }
        return { ok: true, output: firstLine }
      }
      return { ok: false, error: (res.stderr || res.stdout).trim() || `exit ${res.exitCode}` }
    },
    onFinished,
  )
}

export async function refreshCr(cwd: string, id: string, sessionId: string | null): Promise<{ ok: boolean; output?: string; error?: string }> {
  return enqueueRefreshCr(cwd, id, sessionId).promise
}

export async function triggerBoardSync(
  cwd: string,
  sessionId: string | null,
): Promise<{
  ok: boolean
  boardOutput?: string
  gitFetched: boolean
  syncStatus: SyncStatus
  error?: string
}> {
  const { promise } = enqueueWorkingJob(
    { kind: 'sync', itemId: null, label: 'Board & Git Sync', actor: sessionId },
    async () => {
      const env = await resolveSessionEnv(cwd, sessionId)
      const beforeRes = await runBin('board', ['console', '--full'], cwd, env, 30_000)
      const beforeFull = beforeRes.exitCode === 0
        ? (() => { try { return parseFullBoardData((JSON.parse(beforeRes.stdout) as Record<string, unknown>).full) } catch { return null } })()
        : null
      if (!beforeFull?.syncInfo.shared) {
        const syncStatus = await readSyncStatus(cwd, beforeFull)
        return {
          ok: false,
          gitFetched: false,
          syncStatus,
          error: 'Board ist lokal (nicht geteilt) — Sync ist nur für geteilte Boards aktiv.',
        }
      }

      const remote = beforeFull.syncInfo.remote || 'origin'
      const targetBranch = beforeFull.target || 'main'
      const boardRes = await runBin('board', ['bd', '--raw', '--yes', 'sync', '--remote', remote], cwd, env, 90_000)
      const fetchRes = await runGitQuick(cwd, ['fetch', '--quiet', remote, targetBranch])

      const afterRes = await runBin('board', ['console', '--full'], cwd, env, 30_000)
      const afterFull = afterRes.exitCode === 0
        ? (() => { try { return parseFullBoardData((JSON.parse(afterRes.stdout) as Record<string, unknown>).full) } catch { return null } })()
        : beforeFull
      const syncStatus = await readSyncStatus(cwd, afterFull)

      if (boardRes.exitCode === 0) {
        const out = boardRes.stdout.trim()
        return {
          ok: true,
          output: out || 'Sync complete.',
          boardOutput: out,
          gitFetched: fetchRes.ok,
          syncStatus,
        }
      }
      return {
        ok: false,
        gitFetched: fetchRes.ok,
        syncStatus,
        error: (boardRes.stderr || boardRes.stdout).trim() || `exit ${boardRes.exitCode}`,
      }
    },
  )
  return promise
}

export async function assignBoardItem(
  cwd: string,
  mode: 'route' | 'send',
  person: string,
  id: string,
  sessionId: string | null,
): Promise<{ ok: boolean; output?: string; error?: string }> {
  const cleanPerson = person.trim()
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(cleanPerson)) {
    return { ok: false, error: `Ungültiger Personenname: ${person}` }
  }
  const { promise } = enqueueWorkingJob(
    { kind: 'assign', itemId: id, label: `${mode === 'send' ? 'Inbox' : 'Queue'} → ${cleanPerson} (${displayId(id, null)})`, actor: sessionId },
    async () => {
      const env = await resolveSessionEnv(cwd, sessionId)
      const res = await runBin('board', [mode, cleanPerson, id], cwd, env, 45_000)
      if (res.exitCode === 0) {
        return { ok: true, output: res.stdout.trim() }
      }
      return { ok: false, error: (res.stderr || res.stdout).trim() || `exit ${res.exitCode}` }
    },
  )
  return promise
}

export function sendToPty(
  socketPath: string,
  text: string,
  submit = true,
  paste = false,
): Promise<{ ok: boolean; error?: string; sent?: string }> {
  return new Promise(resolvePromise => {
    const sock = createConnection({ path: socketPath })
    let buffer = ''
    let settled = false
    const finish = (result: { ok: boolean; error?: string; sent?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.destroy() } catch {}
      resolvePromise(result)
    }
    const timer = setTimeout(() => finish({ ok: false, error: 'PTY socket timeout' }), 3000)
    sock.on('connect', () => {
      sock.write(`${JSON.stringify({ action: 'send', text, submit, paste })}\n`)
    })
    sock.on('data', chunk => {
      buffer += chunk.toString('utf8')
      if (buffer.includes('\n')) {
        try {
          const parsed = JSON.parse(buffer.trim()) as { ok?: boolean; error?: string; sent?: string }
          finish({ ok: parsed.ok === true, error: parsed.error, sent: parsed.sent })
        } catch (err) {
          finish({ ok: false, error: `Invalid PTY response: ${err instanceof Error ? err.message : String(err)}` })
        }
      }
    })
    sock.on('error', err => finish({ ok: false, error: err.message }))
    sock.on('end', () => {
      if (!settled) {
        try {
          const parsed = JSON.parse(buffer.trim()) as { ok?: boolean; error?: string; sent?: string }
          finish({ ok: parsed.ok === true, error: parsed.error, sent: parsed.sent })
        } catch {
          finish({ ok: false, error: 'PTY socket closed without response' })
        }
      }
    })
  })
}

export async function copyToClipboard(text: string): Promise<{ ok: boolean; error?: string }> {
  const candidates: string[][] = process.platform === 'darwin'
    ? [['pbcopy']]
    : [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']]

  let lastErr = 'no clipboard tool available'
  for (const cmd of candidates) {
    try {
      const proc = Bun.spawn(cmd, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
      proc.stdin.write(text)
      proc.stdin.end()
      const code = await proc.exited
      if (code === 0) return { ok: true }
      lastErr = `${cmd[0]} exited ${code}`
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
  }
  return { ok: false, error: lastErr }
}

type StoredReviewDispatch = {
  itemId: string
  actor: string | null
  tool: string
  pid: number | null
  startedAt: string
  prompt: string
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/**
 * Resolve the common repository root for a git checkout or worktree, matching
 * `bin/scratch`'s `git rev-parse --path-format=absolute --git-common-dir` rule.
 */
function resolveCommonRepoPath(repoRoot: string): string {
  const canonical = canonicalPath(repoRoot)
  try {
    const dotGit = join(canonical, '.git')
    if (existsSync(dotGit) && statSync(dotGit).isFile()) {
      const content = readFileSync(dotGit, 'utf8')
      const m = content.match(/^gitdir:\s*(.+)$/m)
      if (m?.[1]) {
        const rawGitDir = m[1].trim()
        const gitDir = canonicalPath(isAbsolute(rawGitDir) ? rawGitDir : resolve(canonical, rawGitDir))
        const commonDirFile = join(gitDir, 'commondir')
        let commonGitDir = gitDir
        if (existsSync(commonDirFile)) {
          const relCommon = readFileSync(commonDirFile, 'utf8').trim()
          if (relCommon) {
            commonGitDir = canonicalPath(isAbsolute(relCommon) ? relCommon : resolve(gitDir, relCommon))
          }
        }
        return basename(commonGitDir) === '.git' ? dirname(commonGitDir) : commonGitDir
      }
    }
  } catch {}
  return canonical
}

/**
 * Resolve this repository's scratch folder matching `bin/scratch`'s layout:
 * `${XDG_STATE_HOME:-~/.local/state}/agents/scratch/<path-with-slashes-as-dashes>[-N]/`,
 * disambiguated by `.repo` when multiple paths collide.
 */
export function scratchRepoFolder(repoRoot: string): { folder: string; canonicalRepo: string } {
  const rawRoot = join(xdgStateHome(), 'agents', 'scratch')
  const scratchRoot = existsSync(rawRoot) ? canonicalPath(rawRoot) : rawRoot
  const canonicalRepo = resolveCommonRepoPath(repoRoot)
  const base = join(scratchRoot, canonicalRepo.replaceAll('/', '-'))

  for (let n = 1; n <= 32; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`
    const repoMarker = join(candidate, '.repo')
    if (existsSync(repoMarker)) {
      try {
        const held = readFileSync(repoMarker, 'utf8').trim()
        if (held === canonicalRepo) return { folder: candidate, canonicalRepo }
        continue
      } catch {
        continue
      }
    }
    if (!existsSync(candidate)) {
      return { folder: candidate, canonicalRepo }
    }
    // Existing folder without `.repo` (matches bin/scratch's takeover rule).
    return { folder: candidate, canonicalRepo }
  }
  return { folder: base, canonicalRepo }
}

export function scratchItemsRoot(repoRoot: string): string {
  return join(scratchRepoFolder(repoRoot).folder, 'items')
}

export function ensureScratchItemsRoot(repoRoot: string): string {
  const { folder, canonicalRepo } = scratchRepoFolder(repoRoot)
  mkdirSync(folder, { recursive: true })
  const repoMarker = join(folder, '.repo')
  if (!existsSync(repoMarker)) {
    try {
      writeFileSync(repoMarker, `${canonicalRepo}\n`, 'utf8')
    } catch {}
  }
  const itemsDir = join(folder, 'items')
  mkdirSync(itemsDir, { recursive: true })
  return itemsDir
}

export function resolveItemScratchDir(repoRoot: string, itemId: string): string {
  return join(scratchItemsRoot(repoRoot), itemId)
}

function latestDispatchByPidForFile(repoRoot: string, filename: string): Map<number, { itemId: string; startedAtMs: number }> {
  const map = new Map<number, { itemId: string; startedAtMs: number }>()
  try {
    const root = scratchItemsRoot(repoRoot)
    if (!existsSync(root)) return map
    for (const ent of readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const p = join(root, ent.name, filename)
      if (!existsSync(p)) continue
      try {
        const d = JSON.parse(readFileSync(p, 'utf8')) as StoredReviewDispatch
        const ms = d.startedAt ? Date.parse(d.startedAt) : 0
        if (typeof d.pid === 'number' && Number.isFinite(ms) && ms > 0) {
          const prev = map.get(d.pid)
          if (!prev || ms > prev.startedAtMs) {
            map.set(d.pid, { itemId: d.itemId || ent.name, startedAtMs: ms })
          }
        }
      } catch {}
    }
  } catch {}
  return map
}

export function latestReviewDispatchByPid(repoRoot: string): Map<number, { itemId: string; startedAtMs: number }> {
  return latestDispatchByPidForFile(repoRoot, 'review-dispatch.json')
}

export function latestLeadDispatchByPid(repoRoot: string): Map<number, { itemId: string; startedAtMs: number }> {
  return latestDispatchByPidForFile(repoRoot, 'lead-review-dispatch.json')
}

function readBoardPrefix(repoRoot?: string): string | null {
  if (!repoRoot) return null
  try {
    const metaPath = join(repoRoot, '.beads', 'metadata.json')
    if (existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { dolt_database?: unknown; prefix?: unknown }
      const raw = typeof meta.prefix === 'string' && meta.prefix.trim()
        ? meta.prefix.trim()
        : (typeof meta.dolt_database === 'string' ? meta.dolt_database.trim() : '')
      if (raw && /^[a-z][a-z0-9_-]{0,20}$/i.test(raw)) return raw.toLowerCase()
    }
  } catch {}
  return null
}

export function extractReviewItemId(text: string, opts?: { prefix?: string | null; repoRoot?: string }): string | null {
  const prefix = (opts?.prefix && opts.prefix.trim()) || readBoardPrefix(opts?.repoRoot)
  if (prefix) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_-])(${escaped}-[a-z0-9]{4,8})(?=$|[^\\p{L}\\p{N}_-])`, 'iu')
    const m = text.match(re)
    if (m?.[1]) return m[1].toLowerCase()
  }
  // Fallback when prefix is unknown: require Unicode boundaries and at least one digit in the hash suffix.
  const fallback = text.match(/(?:^|[^\p{L}\p{N}_-])([a-z][a-z0-9]{1,20}-(?=[a-z0-9]*[0-9])[a-z0-9]{4,8})(?=$|[^\p{L}\p{N}_-])/iu)
  return fallback?.[1] ? fallback[1].toLowerCase() : null
}

const DECIDING_ROLES = new Set(['lead', 'solo', 'autopilot'])

export function isReadOnlyReviewerTarget(
  _tool: string | null | undefined,
  role: string | null | undefined,
  pulls: string[] | null | undefined,
  text?: string | null,
): boolean {
  const r = (role || '').toLowerCase()
  if (DECIDING_ROLES.has(r)) return false
  const list = Array.isArray(pulls) ? pulls : []
  // Dedicated review-only worker session.
  if (list.includes('review') && !list.includes('implement')) return true
  // Multi-pull or unregistered target: require explicit 1st-review / read-only prompt intent.
  if (text && (/\b(?:read-only|codex-review\.md|review-protokoll)\b/i.test(text) || /^(?:prüfe|review|reviewe)\b/i.test(text.trim()))) {
    return true
  }
  return false
}

export function isLeadReviewerTarget(role: string | null | undefined, text: string): boolean {
  const r = (role || '').toLowerCase()
  if (r !== 'lead' && r !== 'solo') return false
  return /\b(?:lead-gegenprüfung|lead-review|lead verification|codex-review\.md|gegenprüfung)\b/i.test(text)
}

function recordDispatchFile(
  repoRoot: string,
  filename: string,
  info: { itemId: string; actor: string | null; tool: string; pid: number | null; prompt: string; startedAt?: string },
  defaultTool: string,
): void {
  try {
    const dir = join(ensureScratchItemsRoot(repoRoot), info.itemId)
    mkdirSync(dir, { recursive: true })
    const payload: StoredReviewDispatch = {
      itemId: info.itemId,
      actor: info.actor,
      tool: info.tool || defaultTool,
      pid: info.pid,
      startedAt: info.startedAt || new Date().toISOString(),
      prompt: info.prompt.slice(0, 240),
    }
    writeFileSync(join(dir, filename), JSON.stringify(payload, null, 2) + '\n', 'utf8')
  } catch {}
}

export function recordReviewDispatch(
  repoRoot: string,
  info: { itemId: string; actor: string | null; tool: string; pid: number | null; prompt: string; startedAt?: string },
): void {
  recordDispatchFile(repoRoot, 'review-dispatch.json', info, 'codex')
}

export function recordLeadReviewDispatch(
  repoRoot: string,
  info: { itemId: string; actor: string | null; tool: string; pid: number | null; prompt: string; startedAt?: string },
): void {
  recordDispatchFile(repoRoot, 'lead-review-dispatch.json', info, 'agy')
}

export function maybeRecordReviewDispatch(
  repoRoot: string,
  opts: {
    text: string
    prefix?: string | null
    tool: string | null | undefined
    role: string | null | undefined
    pulls: string[] | null | undefined
    actor: string | null
    pid: number | null
  },
): { kind: 'lead-review-dispatch' | 'review-dispatch' | 'agent-dispatch'; itemId: string } | null {
  const itemId = extractReviewItemId(opts.text, { prefix: opts.prefix, repoRoot })
  if (!itemId) return null
  if (isLeadReviewerTarget(opts.role, opts.text)) {
    recordLeadReviewDispatch(repoRoot, {
      itemId,
      actor: opts.actor,
      tool: opts.tool || 'agy',
      pid: opts.pid,
      prompt: opts.text,
    })
    return { kind: 'lead-review-dispatch', itemId }
  }
  if (isReadOnlyReviewerTarget(opts.tool, opts.role, opts.pulls, opts.text)) {
    recordReviewDispatch(repoRoot, {
      itemId,
      actor: opts.actor,
      tool: opts.tool || 'codex',
      pid: opts.pid,
      prompt: opts.text,
    })
    return { kind: 'review-dispatch', itemId }
  }
  return { kind: 'agent-dispatch', itemId }
}

function extractReviewVerdictSnippet(markdown: string): string | null {
  const { lines, headingIdx } = extractReviewHeadingLines(markdown)
  const slice = headingIdx >= 0 ? lines.slice(headingIdx + 1, headingIdx + 12) : lines.slice(0, 12)
  for (const raw of slice) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('---')) continue
    const clean = line.replace(/\*\*/g, '').replace(/`/g, '')
    return clean.length > 180 ? `${clean.slice(0, 179)}…` : clean
  }
  return null
}

export function readItemReviewActivity(
  repoRoot: string,
  itemId: string,
  handoverOrCheckAt?: string | null,
  latestByPid?: Map<number, { itemId: string; startedAtMs: number }>,
  latestLeadByPid?: Map<number, { itemId: string; startedAtMs: number }>,
): ItemReviewActivity | null {
  try {
    const dir = resolveItemScratchDir(repoRoot, itemId)
    const dispatchPath = join(dir, 'review-dispatch.json')
    const leadDispatchPath = join(dir, 'lead-review-dispatch.json')
    const reportPath = join(dir, 'codex-review.md')

    let dispatch: StoredReviewDispatch | null = null
    if (existsSync(dispatchPath)) {
      try {
        dispatch = JSON.parse(readFileSync(dispatchPath, 'utf8')) as StoredReviewDispatch
      } catch {}
    }

    const hasReport = existsSync(reportPath)
    let reportMtimeMs = 0
    if (hasReport) {
      try {
        reportMtimeMs = statSync(reportPath).mtimeMs
      } catch {}
    }

    const dispatchStartMs = dispatch?.startedAt ? Date.parse(dispatch.startedAt) : 0
    const checkAtMs = handoverOrCheckAt ? Date.parse(handoverOrCheckAt) : 0
    const hasFreshDispatch = Boolean(dispatch && Number.isFinite(dispatchStartMs) && (!Number.isFinite(checkAtMs) || dispatchStartMs >= checkAtMs - 60_000))

    if (hasFreshDispatch && dispatch && (!hasReport || reportMtimeMs < dispatchStartMs)) {
      const ageMs = Date.now() - dispatchStartMs
      const alive = dispatch.pid ? isPidAlive(dispatch.pid) : true
      const pidMap = latestByPid ?? latestReviewDispatchByPid(repoRoot)
      const newerOnSamePid = typeof dispatch.pid === 'number'
        ? pidMap.get(dispatch.pid)
        : undefined
      const superseded = Boolean(newerOnSamePid && newerOnSamePid.itemId !== itemId && newerOnSamePid.startedAtMs > dispatchStartMs)
      if (!superseded && alive && ageMs >= -60_000 && ageMs < 20 * 60_000) {
        return {
          phase: 'running',
          tool: dispatch.tool || 'codex',
          actor: dispatch.actor ?? null,
          startedAt: dispatch.startedAt,
          finishedAt: null,
          reportPath: null,
          verdictSnippet: null,
        }
      }
      if (!hasReport) {
        return {
          phase: 'abandoned',
          tool: dispatch.tool || 'codex',
          actor: dispatch.actor ?? null,
          startedAt: dispatch.startedAt,
          finishedAt: null,
          reportPath: null,
          verdictSnippet: null,
        }
      }
    }

    if (hasReport) {
      let snippet: string | null = null
      try {
        snippet = extractReviewVerdictSnippet(readFileSync(reportPath, 'utf8'))
      } catch {}
      const isStale = Number.isFinite(checkAtMs) && checkAtMs > 0 && reportMtimeMs < checkAtMs
      let leadReview: ItemReviewActivity['leadReview'] = null
      if (!isStale && existsSync(leadDispatchPath)) {
        try {
          const ld = JSON.parse(readFileSync(leadDispatchPath, 'utf8')) as StoredReviewDispatch
          const ldStartMs = ld?.startedAt ? Date.parse(ld.startedAt) : 0
          const ldAgeMs = Date.now() - ldStartMs
          const ldAlive = ld.pid ? isPidAlive(ld.pid) : true
          const leadPidMap = latestLeadByPid ?? latestLeadDispatchByPid(repoRoot)
          const newerLeadOnPid = typeof ld.pid === 'number' ? leadPidMap.get(ld.pid) : undefined
          const ldSuperseded = Boolean(newerLeadOnPid && newerLeadOnPid.itemId !== itemId && newerLeadOnPid.startedAtMs > ldStartMs)
          const fresherThanReport = !reportMtimeMs || ldStartMs >= reportMtimeMs - 60_000
          const fresherThanCheck = !Number.isFinite(checkAtMs) || checkAtMs <= 0 || ldStartMs >= checkAtMs - 60_000
          if (Number.isFinite(ldStartMs) && !ldSuperseded && ldAlive && fresherThanReport && fresherThanCheck && ldAgeMs >= -60_000 && ldAgeMs < 20 * 60_000) {
            leadReview = {
              active: true,
              actor: ld.actor ?? null,
              tool: ld.tool || 'agy',
              startedAt: ld.startedAt,
            }
          }
        } catch {}
      }
      return {
        phase: isStale ? 'stale' : 'ready_for_lead',
        tool: dispatch?.tool || 'codex',
        actor: dispatch?.actor ?? null,
        startedAt: dispatch?.startedAt ?? null,
        finishedAt: reportMtimeMs ? new Date(reportMtimeMs).toISOString() : null,
        reportPath,
        verdictSnippet: snippet,
        leadReview,
      }
    }
  } catch {}
  return null
}
