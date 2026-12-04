import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import {
  acceptText,
  canAcceptCr,
  canUpdateCr,
  displayId,
  fetchFullBoard,
  isCrAccepting,
  latestLeadDispatchByPid,
  latestReviewDispatchByPid,
  readItemReviewActivity,
  readRegistrySessions,
  requestReviewText,
  resolveRepoRoot,
  returnText,
  reviewEditsRef,
  updateText,
} from './data.ts'
import type {
  ConsoleBoard,
  ConsoleCr,
  ConsoleSession,
  FullBoardData,
  FullBoardItem,
  ItemReviewActivity,
  RegistrySession,
} from './data.ts'

const execFileAsync = promisify(execFile)

export type KanbanColumn =
  | 'ready'
  | 'in_progress'
  | 'review'
  | 'accept'
  | 'blocked'
  | 'deferred'
  | 'done'

export type KanbanWorkKind = 'implement' | 'review' | 'plan' | 'refresh'

export type KanbanHolder = {
  rawActor: string
  actor: string
  workerId: string | null
  tool: string
  role: string
  pulls: string[]
  workKind: KanbanWorkKind
  workKindLabel: string
  executorMode: 'worker' | 'agent-with-workers' | 'agent'
  executorLabel: string
  activeWorkers: Array<{ id: string; activeAt: string }>
  sessionState: string
  activeAt: string | null
}

export type KanbanRef = {
  id: string
  displayId: string
  title: string
  status: string
  type: string
  assignee?: string | null
}

export type KanbanZoneConflict = {
  id: string
  displayId: string
  title: string
  queue: string | null
  column: KanbanColumn
  sharedPaths: string[]
}

export type KanbanZoneSource = 'git-diff' | 'explicit' | 'inferred' | 'none'

export type KanbanReturnState = {
  phase: 'pending' | 'in_progress' | 'blocked'
  returnedBy: string | null
  returnedAt: string | null
  openFindings: Array<{ id: string; displayId: string; title: string }>
  totalFindings: number
  resolvedFindings: number
}

export type KanbanCard = {
  id: string
  displayId: string
  title: string
  status: string
  type: string
  kind: string | null
  stage: string | null
  after: string | null
  landingPending: boolean
  choiceAwaiting: boolean
  level: 'top' | 'child'
  column: KanbanColumn
  priority: number
  parentId: string | null
  milestoneId: string | null
  milestoneTitle: string | null
  topics: string[]
  queue: string | null
  queueInherited: boolean
  forPerson: string | null
  planFirst: boolean
  base: string | null
  checkResult: string | null
  checkAt: string | null
  checkNew: string | null
  checkOutput: string | null
  resume: string | null
  holder: KanbanHolder | null
  returnState: KanbanReturnState | null
  reviewActivity: ItemReviewActivity | null
  children: KanbanRef[]
  childrenDone: number
  childrenTotal: number
  openBlockers: KanbanRef[]
  unblocks: KanbanRef[]
  zonePaths: string[]
  zoneSource: KanbanZoneSource
  zoneConflicts: KanbanZoneConflict[]
  updatedAt: string | null
  commentCount: number
  crActions: {
    open: boolean
    canUpdate: boolean
    canAccept: boolean
    accepting: boolean
    acceptCmd: string | null
    returnCmd: string | null
    reviewCmd: string | null
    updateCmd: string | null
  } | null
}

export type KanbanMilestone = {
  id: string
  displayId: string
  title: string
  status: string
  total: number
  done: number
  accept: number
  review: number
  inProgress: number
  ready: number
  blocked: number
}

export type KanbanSnapshot = {
  updatedAt: string
  prefix: string | null
  cards: KanbanCard[]
  milestones: KanbanMilestone[]
  topics: string[]
  queues: string[]
  counts: Record<KanbanColumn, number>
  conflictPairs: number
  uncheckedZoneCount: number
  totals: {
    all: number
    deferredShown: number
    deferredTotal: number
    doneShown: number
    doneTotal: number
  }
  error: string | null
}

const GENERIC_BASENAMES = new Set([
  'index.ts', 'index.tsx', 'index.js', 'types.ts', 'de.ts', 'en.ts',
  'readme.md', 'package.json', 'tsconfig.json', 'main.ts', 'main.test.ts',
  'register.ts', 'migrate.ts',
])

// Guidance files often cited in prose ("see AGENTS.md") are only treated as owned zone files
// when explicitly listed on a `Zone:` / `Dateizone:` line.
const PROSE_DOC_BASENAMES = new Set(['claude.md', 'agents.md', 'readme.md'])

function expandBraces(token: string): string[] {
  const m = token.match(/^([^{]*)\{([^}]+)\}(.*)$/)
  if (!m) return [token]
  return m[2]!.split(',').map(part => `${m[1]}${part.trim()}${m[3]}`).filter(Boolean)
}

export function extractZonePathsWithSource(texts: Array<string | undefined>): { paths: string[]; source: KanbanZoneSource } {
  const explicit = new Set<string>()
  const fallback = new Set<string>()
  const filePathRe = /(?<![A-Za-z0-9_/:.-])([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._@{},-]+)+\.[a-z][a-z0-9]{0,5})(?::\d+(?:-\d+)?)?/gi
  const zoneLineRe = /(?:^|\n)\s*(?:\*\*)?(?:Zone|Dateizone)(?:\*\*)?:\s*([^\n]+)/gi

  for (const text of texts) {
    if (!text) continue
    let zm: RegExpExecArray | null
    while ((zm = zoneLineRe.exec(text)) !== null) {
      const line = zm[1]!
      const backticks = [...line.matchAll(/`([^`]+)`/g)].map(x => x[1]!.trim())
      for (const rawTok of backticks) {
        for (const expanded of expandBraces(rawTok)) {
          const clean = expanded.replace(/:\d+(?:-\d+)?$/, '').replace(/^\.\//, '').replace(/\/+$/, '')
          if (clean && !clean.includes(' ') && (clean.endsWith('/**') || clean.endsWith('/*') || /\.[a-z0-9]{1,6}$/i.test(clean))) {
            explicit.add(clean)
          }
        }
      }
    }
    const noUrls = text.replace(/https?:\/\/\S+/gi, ' ')
    let pm: RegExpExecArray | null
    while ((pm = filePathRe.exec(noUrls)) !== null) {
      for (const expanded of expandBraces(pm[1]!)) {
        const clean = expanded.replace(/:\d+(?:-\d+)?$/, '').replace(/^\.\//, '').replace(/\/+$/, '')
        const base = clean.split('/').pop()?.toLowerCase() ?? ''
        if (clean && !clean.startsWith('..') && !PROSE_DOC_BASENAMES.has(base)) {
          fallback.add(clean)
        }
      }
    }
  }
  // Prefer explicit Zone declarations when present so prose citations don't cause false overlaps.
  if (explicit.size > 0) return { paths: [...explicit].sort(), source: 'explicit' }
  if (fallback.size > 0) return { paths: [...fallback].sort(), source: 'inferred' }
  return { paths: [], source: 'none' }
}

export function extractZonePaths(texts: Array<string | undefined>): string[] {
  return extractZonePathsWithSource(texts).paths
}

export async function collectCrGitDiffZones(
  cwd: string,
  crIds: string[],
  refsById: Map<string, { baseTip: string | null; tip: string | null; base: string | null }>,
  targetBranch = 'main',
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  if (crIds.length === 0) return result
  const target = targetBranch.trim() || 'main'
  const branchRefById = new Map<string, string>()
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['for-each-ref', '--format=%(refname)', 'refs/heads/cr/', 'refs/remotes/board/cr/'],
      { cwd, timeout: 4000 },
    )
    for (const rawRef of stdout.split('\n').map(s => s.trim()).filter(Boolean)) {
      if (rawRef.startsWith('refs/heads/cr/')) {
        const id = rawRef.slice('refs/heads/cr/'.length)
        branchRefById.set(id, `cr/${id}`)
      } else if (rawRef.startsWith('refs/remotes/board/cr/')) {
        const id = rawRef.slice('refs/remotes/board/cr/'.length)
        if (!branchRefById.has(id)) branchRefById.set(id, rawRef)
      }
    }
  } catch {
    return result
  }

  const matched = crIds.filter(id => branchRefById.has(id))
  if (matched.length === 0) return result

  await Promise.all(matched.map(async id => {
    const branchRef = branchRefById.get(id)!
    const meta = refsById.get(id)
    const tipRef = meta?.tip || branchRef
    const ranges: string[] = []
    // Use three-dot merge-base diff so stale CRs never inherit unrelated target-branch commits.
    if (meta?.baseTip) ranges.push(`${meta.baseTip}...${tipRef}`)
    if (meta?.base && meta.base !== target) {
      const baseCrRef = branchRefById.get(meta.base)
      if (baseCrRef) ranges.push(`${baseCrRef}...${branchRef}`)
    }
    ranges.push(`${target}...${branchRef}`)

    for (const range of ranges) {
      try {
        const { stdout } = await execFileAsync('git', ['diff', '--name-only', range], { cwd, timeout: 3000 })
        const files = stdout.split('\n').map(s => s.trim()).filter(Boolean).sort()
        if (files.length > 0) {
          result.set(id, files)
          return
        }
      } catch {
        // Try next range.
      }
    }
  }))
  return result
}

export function pathsOverlap(a: string, b: string): boolean {
  const na = a.toLowerCase()
  const nb = b.toLowerCase()
  if (na === nb) return true

  // Directory glob overlap (e.g. apps/api/src/admin/branding/** vs .../branding.service.ts)
  const dirA = na.endsWith('/**') ? na.slice(0, -3) : (na.endsWith('/*') ? na.slice(0, -2) : null)
  const dirB = nb.endsWith('/**') ? nb.slice(0, -3) : (nb.endsWith('/*') ? nb.slice(0, -2) : null)
  if (dirA && (nb === dirA || nb.startsWith(`${dirA}/`))) return true
  if (dirB && (na === dirB || na.startsWith(`${dirB}/`))) return true
  if (dirA && dirB && (dirA.startsWith(`${dirB}/`) || dirB.startsWith(`${dirA}/`))) return true

  // Suffix match when one CR names a relative subpath (e.g. useAuth.tsx or admin/branding/service/branding.service.ts)
  const baseA = na.split('/').pop() ?? ''
  const baseB = nb.split('/').pop() ?? ''
  if (baseA && baseA === baseB && !GENERIC_BASENAMES.has(baseA)) {
    if (!na.includes('/') || !nb.includes('/') || na.endsWith(`/${nb}`) || nb.endsWith(`/${na}`)) {
      return true
    }
  }
  return false
}

const ACTIVE_STATUSES = new Set(['open', 'in_progress', 'in_review', 'passed', 'in_force', 'decided'])

function extractLabelValues(labels: string[], prefix: string): string[] {
  return labels
    .filter(l => l.startsWith(prefix))
    .map(l => l.slice(prefix.length))
    .filter(Boolean)
}

function workKindLabel(kind: KanbanWorkKind): string {
  switch (kind) {
    case 'review': return 'Review'
    case 'plan': return 'Planung'
    case 'refresh': return 'Refresh'
    default: return 'Implementierung'
  }
}

function resolveHolder(
  raw: FullBoardItem,
  rawActor: string,
  regByActor: Map<string, RegistrySession>,
  consoleSessByActor: Map<string, ConsoleSession>,
  consoleCr: ConsoleCr | undefined,
): KanbanHolder {
  const parts = rawActor.split('/')
  const actor = parts[0] || rawActor
  const workerId = parts.length > 1 && parts[1] ? parts[1] : null
  const reg = regByActor.get(actor)
  const cs = consoleSessByActor.get(actor)

  const tool = cs?.tool || reg?.tool || 'unknown'
  const role = cs?.role || reg?.role || 'unknown'
  const pulls = cs?.pulls ?? reg?.pulls ?? []
  const sessionState = cs?.state ?? (reg ? 'idle' : 'unknown')
  const activeWorkers = Object.entries(reg?.workers ?? {}).map(([id, activeAt]) => ({ id, activeAt }))

  let workKind: KanbanWorkKind = 'implement'
  if (raw.status === 'in_review' || raw.stage === 'in_review' || consoleCr?.stage === 'in_review') {
    workKind = 'review'
  } else if (consoleCr?.problems?.some(p => p.next?.action === 'refresh') && pulls.includes('review') && !pulls.includes('implement')) {
    workKind = 'refresh'
  } else if (Boolean(raw.metadata?.plan_first) || raw.status === 'in_force' || raw.issue_type === 'decision' || raw.kind === 'plan') {
    workKind = 'plan'
  } else if (pulls.includes('review') && !pulls.includes('implement')) {
    workKind = 'review'
  }

  let executorMode: KanbanHolder['executorMode'] = 'agent'
  let executorLabel = 'Agent selbst'
  if (workerId) {
    executorMode = 'worker'
    executorLabel = `Worker ${workerId}`
  } else if (activeWorkers.length > 0) {
    executorMode = 'agent-with-workers'
    const ids = activeWorkers.map(w => w.id).slice(0, 2).join(', ')
    executorLabel = `Agent + ${activeWorkers.length} Worker (${ids}${activeWorkers.length > 2 ? '…' : ''})`
  }

  const workerHeartbeat = workerId ? (reg?.workers?.[workerId] ?? null) : null
  const activeAt = workerHeartbeat ?? reg?.active_at ?? null

  return {
    rawActor,
    actor,
    workerId,
    tool,
    role,
    pulls,
    workKind,
    workKindLabel: workKindLabel(workKind),
    executorMode,
    executorLabel,
    activeWorkers,
    sessionState,
    activeAt,
  }
}

export function classifyKanbanColumn(
  raw: FullBoardItem,
  holder: KanbanHolder | null,
  openBlockersCount: number,
): KanbanColumn {
  if (raw.status === 'closed') return 'done'
  if (raw.status === 'deferred') return 'deferred'
  if (raw.issue_type === 'change-request') {
    if (raw.status === 'passed') {
      if (raw.after || raw.landingPending || openBlockersCount > 0) {
        return holder !== null ? 'in_progress' : 'blocked'
      }
      return 'accept'
    }
    if (raw.status === 'in_review' || raw.stage === 'in_review') return 'review'
  }
  if (holder !== null || raw.status === 'in_progress') return 'in_progress'
  if (openBlockersCount > 0) return 'blocked'
  return 'ready'
}

export function buildKanbanSnapshot(opts: {
  items: FullBoardItem[]
  regSessions: RegistrySession[]
  consoleBoard?: ConsoleBoard | null
  isRoundRole?: boolean
  selectedSessionPulls?: string[]
  gitDiffZonesByCr?: Map<string, string[]>
  reviewActivityById?: Map<string, ItemReviewActivity | null>
}): KanbanSnapshot {
  const emptyCounts: Record<KanbanColumn, number> = {
    ready: 0, in_progress: 0, review: 0, accept: 0, blocked: 0, deferred: 0, done: 0,
  }
  const items = opts.items
  const regSessions = opts.regSessions
  const prefix = opts.consoleBoard?.prefix ?? null
  const shown = (id: string) => displayId(id, prefix)
  const byId = new Map<string, FullBoardItem>(items.map(it => [it.id, it]))
  const regByActor = new Map<string, RegistrySession>(regSessions.map(r => [r.actor, r]))
  const consoleSessByActor = new Map<string, ConsoleSession>((opts.consoleBoard?.sessions ?? []).map(s => [s.actor, s]))
  const consoleCrById = new Map<string, ConsoleCr>((opts.consoleBoard?.crs ?? []).map(cr => [cr.id, cr]))

  const childrenByParent = new Map<string, FullBoardItem[]>()
  for (const it of items) {
    if (!it.parent) continue
    const list = childrenByParent.get(it.parent) ?? []
    list.push(it)
    childrenByParent.set(it.parent, list)
  }

  const effectiveOpenBlockerIds = new Map<string, Set<string>>()
  for (const it of items) {
    const set = new Set<string>(it.openBlockers)
    if (it.after && !set.has(it.after)) set.add(it.after)
    effectiveOpenBlockerIds.set(it.id, set)
  }

  // Reverse map: which active items wait on X?
  const unblocksIds = new Map<string, Set<string>>()
  for (const [waiterId, blockers] of effectiveOpenBlockerIds) {
    const waiter = byId.get(waiterId)
    if (!waiter || !ACTIVE_STATUSES.has(waiter.status)) continue
    for (const blockerId of blockers) {
      const set = unblocksIds.get(blockerId) ?? new Set<string>()
      set.add(waiterId)
      unblocksIds.set(blockerId, set)
    }
  }

  const toRef = (it: FullBoardItem): KanbanRef => ({
    id: it.id,
    displayId: shown(it.id),
    title: it.title,
    status: it.status,
    type: it.issue_type || 'task',
    assignee: it.assignee ?? null,
  })

  const activeItems: FullBoardItem[] = []
  const deferredItems: FullBoardItem[] = []
  const closedItems: FullBoardItem[] = []

  for (const it of items) {
    if (it.issue_type === 'epic' || it.issue_type === 'milestone') continue
    if (it.status === 'closed') closedItems.push(it)
    else if (it.status === 'deferred') deferredItems.push(it)
    else activeItems.push(it)
  }

  deferredItems.sort((a, b) => a.priority - b.priority || (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
  closedItems.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))

  const deferredShown = deferredItems.slice(0, 80)
  const doneShown = closedItems.slice(0, 40)
  const selectedRaw = [...activeItems, ...deferredShown, ...doneShown]

  // Match `agents board` CLI queue resolution: walk up parent chain (including closed ancestors)
  // until a `queue:<Person>` label is found.
  const resolveEffectiveQueue = (item: FullBoardItem): { queue: string | null; inherited: boolean } => {
    let cur: FullBoardItem | undefined = item
    for (let depth = 0; depth < 8 && cur; depth++) {
      const qs = extractLabelValues(cur.labels ?? [], 'queue:')
      if (qs.length > 0) return { queue: qs[0]!, inherited: depth > 0 }
      cur = cur.parent ? byId.get(cur.parent) : undefined
    }
    return { queue: null, inherited: false }
  }

  const topicSet = new Set<string>()
  const queueSet = new Set<string>()
  const counts: Record<KanbanColumn, number> = { ...emptyCounts }
  const cards: KanbanCard[] = []

  for (const raw of selectedRaw) {
    const labels = raw.labels ?? []
    const topics = extractLabelValues(labels, 'topic:')
    const resolvedQ = resolveEffectiveQueue(raw)
    const forPersons = extractLabelValues(labels, 'for:')
    for (const t of topics) topicSet.add(t)
    if (resolvedQ.queue) queueSet.add(resolvedQ.queue)

    const parent = raw.parent ? byId.get(raw.parent) : undefined
    const isChildOfCr = Boolean(parent && parent.issue_type === 'change-request')
    const level: 'top' | 'child' = isChildOfCr ? 'child' : 'top'

    const milestone = raw.milestoneId ? byId.get(raw.milestoneId) ?? null : null
    const childrenRaw = (childrenByParent.get(raw.id) ?? []).filter(c => c.issue_type !== 'milestone')
    const children = childrenRaw.map(toRef)
    const childrenDone = childrenRaw.filter(c => c.status === 'closed').length

    const openBlockers = [...(effectiveOpenBlockerIds.get(raw.id) ?? [])]
      .map(id => byId.get(id))
      .filter((x): x is FullBoardItem => Boolean(x))
      .map(toRef)

    const unblocks = [...(unblocksIds.get(raw.id) ?? [])]
      .map(id => byId.get(id))
      .filter((x): x is FullBoardItem => Boolean(x))
      .map(toRef)

    const consoleCr = consoleCrById.get(raw.id)
    const isActiveItem = ACTIVE_STATUSES.has(raw.status)
    const directAssignee = isActiveItem && raw.assignee ? raw.assignee : null
    const childAssignee = isActiveItem && !directAssignee && raw.issue_type === 'change-request'
      ? childrenRaw.find(c => ACTIVE_STATUSES.has(c.status) && c.assignee)?.assignee ?? null
      : null
    const holderRaw = isActiveItem ? (directAssignee || consoleCr?.holder || childAssignee) : null
    const holder = holderRaw
      ? resolveHolder(raw, holderRaw, regByActor, consoleSessByActor, consoleCr)
      : null

    const column = classifyKanbanColumn(raw, holder, openBlockers.length)
    if (level === 'top') counts[column]++

    const crActions = raw.issue_type === 'change-request'
      ? {
        open: Boolean(consoleCr?.open),
        canUpdate: consoleCr ? canUpdateCr(consoleCr, Boolean(opts.isRoundRole), opts.selectedSessionPulls ?? []) : false,
        canAccept: consoleCr ? canAcceptCr(consoleCr) : false,
        accepting: consoleCr ? isCrAccepting(consoleCr) : (raw.status === 'passed' && !raw.after && !raw.landingPending),
        acceptCmd: consoleCr ? acceptText(consoleCr, consoleCr.tip, consoleCr.baseTip, reviewEditsRef(consoleCr)) : null,
        returnCmd: consoleCr ? returnText(consoleCr, reviewEditsRef(consoleCr)) : null,
        reviewCmd: consoleCr ? requestReviewText(consoleCr) : null,
        updateCmd: consoleCr ? updateText(consoleCr) : null,
      }
      : null

    let zonePaths: string[] = []
    let zoneSource: KanbanZoneSource = 'none'
    if (raw.issue_type === 'change-request' && isActiveItem) {
      const gitFiles = opts.gitDiffZonesByCr?.get(raw.id)
      if (gitFiles && gitFiles.length > 0) {
        zonePaths = gitFiles
        zoneSource = 'git-diff'
      } else {
        const extracted = extractZonePathsWithSource([
          raw.description,
          raw.design,
          ...childrenRaw.filter(c => ACTIVE_STATUSES.has(c.status)).flatMap(c => [c.design, c.description]),
        ])
        zonePaths = extracted.paths
        zoneSource = extracted.source
      }
    }

    let returnState: KanbanReturnState | null = null
    if (raw.issue_type === 'change-request' && (raw.status === 'open' || raw.status === 'in_progress')) {
      const findingRe = /^Finding on [^\s]+ \(returned by ([^)]+)\):/i
      const findingChildren = childrenRaw.filter(c => typeof c.description === 'string' && findingRe.test(c.description))
      if (findingChildren.length > 0) {
        const openFindings = findingChildren
          .filter(c => c.status !== 'closed')
          .map(c => ({ id: c.id, displayId: shown(c.id), title: c.title }))
        const resolvedFindings = findingChildren.length - openFindings.length
        const sortedFindings = [...findingChildren].sort((a, b) =>
          String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')),
        )
        const newest = sortedFindings[0]
        const byMatch = typeof newest?.description === 'string' ? newest.description.match(findingRe) : null
        const phase: KanbanReturnState['phase'] = holder !== null
          ? 'in_progress'
          : openBlockers.length > 0
            ? 'blocked'
            : 'pending'
        returnState = {
          phase,
          returnedBy: byMatch?.[1] ?? null,
          returnedAt: newest?.created_at ?? newest?.updated_at ?? null,
          openFindings,
          totalFindings: findingChildren.length,
          resolvedFindings,
        }
      }
    }

    const reviewActivity = raw.issue_type === 'change-request' && raw.status === 'in_review'
      ? (opts.reviewActivityById?.get(raw.id) ?? null)
      : null

    cards.push({
      id: raw.id,
      displayId: shown(raw.id),
      title: raw.title,
      status: raw.status,
      type: raw.issue_type || 'task',
      kind: raw.kind,
      stage: raw.stage,
      after: raw.after,
      landingPending: raw.landingPending,
      choiceAwaiting: raw.choiceAwaiting,
      level,
      column,
      priority: raw.priority,
      parentId: raw.parent,
      milestoneId: milestone?.id ?? raw.milestoneId,
      milestoneTitle: milestone?.title ?? null,
      topics,
      queue: resolvedQ.queue,
      queueInherited: resolvedQ.inherited,
      forPerson: forPersons[0] ?? null,
      planFirst: Boolean(raw.metadata?.plan_first),
      base: typeof raw.metadata?.base === 'string' ? raw.metadata.base : null,
      checkResult: typeof raw.metadata?.check_result === 'string' ? raw.metadata.check_result : null,
      checkAt: typeof raw.metadata?.check_at === 'string' ? raw.metadata.check_at : null,
      checkNew: typeof raw.metadata?.check_new === 'string' ? raw.metadata.check_new : null,
      checkOutput: typeof raw.metadata?.check_output === 'string' ? raw.metadata.check_output : null,
      resume: typeof raw.metadata?.resume === 'string' ? raw.metadata.resume : null,
      holder,
      returnState,
      reviewActivity,
      children,
      childrenDone,
      childrenTotal: children.length,
      openBlockers,
      unblocks,
      zonePaths,
      zoneSource,
      zoneConflicts: [],
      updatedAt: raw.updated_at,
      commentCount: raw.comment_count,
      crActions,
    })
  }

  // Compute cross-CR file-zone overlaps for active CRs NOT already serialized by a transitive waits-on edge.
  const allActiveCrCards = cards.filter(c => c.type === 'change-request' && c.column !== 'done' && c.column !== 'deferred')
  const uncheckedZoneCount = allActiveCrCards.filter(c => c.zoneSource === 'none').length
  const activeCrCards = allActiveCrCards.filter(c => c.zonePaths.length > 0)
  const transitiveWaitsCache = new Map<string, Set<string>>()
  const getTransitiveWaits = (id: string): Set<string> => {
    const cached = transitiveWaitsCache.get(id)
    if (cached) return cached
    const visited = new Set<string>()
    const stack = [...(effectiveOpenBlockerIds.get(id) ?? [])]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (visited.has(cur)) continue
      visited.add(cur)
      for (const next of effectiveOpenBlockerIds.get(cur) ?? []) stack.push(next)
    }
    transitiveWaitsCache.set(id, visited)
    return visited
  }

  let conflictPairs = 0
  for (let i = 0; i < activeCrCards.length; i++) {
    const a = activeCrCards[i]!
    const waitsA = getTransitiveWaits(a.id)
    for (let j = i + 1; j < activeCrCards.length; j++) {
      const b = activeCrCards[j]!
      const waitsB = getTransitiveWaits(b.id)
      if (waitsA.has(b.id) || waitsB.has(a.id)) continue
      const shared: string[] = []
      for (const pa of a.zonePaths) {
        for (const pb of b.zonePaths) {
          if (pathsOverlap(pa, pb)) {
            const label = pa.length >= pb.length ? pa : pb
            if (!shared.includes(label)) shared.push(label)
          }
        }
      }
      if (shared.length > 0) {
        conflictPairs++
        a.zoneConflicts.push({ id: b.id, displayId: b.displayId, title: b.title, queue: b.queue, column: b.column, sharedPaths: shared })
        b.zoneConflicts.push({ id: a.id, displayId: a.displayId, title: a.title, queue: a.queue, column: a.column, sharedPaths: shared })
      }
    }
  }

  cards.sort((a, b) =>
    a.priority - b.priority
    || b.unblocks.length - a.unblocks.length
    || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  )

  const milestoneMap = new Map<string, KanbanMilestone>()
  for (const it of items) {
    if (it.issue_type !== 'milestone' || it.status !== 'open') continue
    milestoneMap.set(it.id, {
      id: it.id,
      displayId: shown(it.id),
      title: it.title,
      status: it.status,
      total: 0,
      done: 0,
      accept: 0,
      review: 0,
      inProgress: 0,
      ready: 0,
      blocked: 0,
    })
  }
  const cardById = new Map(cards.map(c => [c.id, c]))
  for (const it of items) {
    if (it.issue_type !== 'change-request' || !it.milestoneId) continue
    const summary = milestoneMap.get(it.milestoneId)
    if (!summary) continue
    summary.total++
    if (it.status === 'closed') {
      summary.done++
    } else {
      const card = cardById.get(it.id)
      if (card?.column === 'accept') summary.accept++
      else if (card?.column === 'review') summary.review++
      else if (card?.column === 'in_progress') summary.inProgress++
      else if (card?.column === 'blocked') summary.blocked++
      else if (card?.column === 'ready') summary.ready++
    }
  }

  return {
    updatedAt: new Date().toISOString(),
    prefix,
    cards,
    milestones: [...milestoneMap.values()],
    topics: [...topicSet].sort(),
    queues: [...queueSet].sort(),
    counts,
    conflictPairs,
    uncheckedZoneCount,
    totals: {
      all: items.length,
      deferredShown: deferredShown.length,
      deferredTotal: deferredItems.length,
      doneShown: doneShown.length,
      doneTotal: closedItems.length,
    },
    error: null,
  }
}

export async function fetchKanbanSnapshot(opts: {
  cwd: string
  consoleBoard?: ConsoleBoard | null
  fullBoard?: FullBoardData | null
  regSessions?: RegistrySession[] | null
  isRoundRole?: boolean
  selectedSessionPulls?: string[]
}): Promise<KanbanSnapshot> {
  const emptyCounts: Record<KanbanColumn, number> = {
    ready: 0, in_progress: 0, review: 0, accept: 0, blocked: 0, deferred: 0, done: 0,
  }
  const [fullRes, regSessions, repoRoot] = await Promise.all([
    opts.fullBoard
      ? Promise.resolve({ board: opts.consoleBoard ?? null, full: opts.fullBoard, error: null })
      : fetchFullBoard(opts.cwd),
    opts.regSessions ? Promise.resolve(opts.regSessions) : readRegistrySessions(opts.cwd),
    resolveRepoRoot(opts.cwd),
  ])
  if (fullRes.error || !fullRes.full) {
    return {
      updatedAt: new Date().toISOString(),
      prefix: opts.consoleBoard?.prefix ?? fullRes.board?.prefix ?? null,
      cards: [],
      milestones: [],
      topics: [],
      queues: [],
      counts: emptyCounts,
      conflictPairs: 0,
      uncheckedZoneCount: 0,
      totals: { all: 0, deferredShown: 0, deferredTotal: 0, doneShown: 0, doneTotal: 0 },
      error: fullRes.error ?? 'Kein Board gefunden.',
    }
  }
  const board = fullRes.board ?? opts.consoleBoard
  const consoleCrById = new Map<string, ConsoleCr>((board?.crs ?? []).map(cr => [cr.id, cr]))
  const activeCrs = fullRes.full.items.filter(
    it => it.issue_type === 'change-request' && it.status !== 'closed' && it.status !== 'deferred',
  )
  const crRefsById = new Map<string, { baseTip: string | null; tip: string | null; base: string | null }>(
    activeCrs.map(it => {
      const ccr = consoleCrById.get(it.id)
      const metaBaseTip = typeof it.metadata?.check_base_tip === 'string'
        ? it.metadata.check_base_tip
        : (typeof it.metadata?.base_sha === 'string' ? it.metadata.base_sha : null)
      return [it.id, {
        baseTip: ccr?.baseTip ?? metaBaseTip,
        tip: ccr?.tip ?? null,
        base: ccr?.base ?? (typeof it.metadata?.base === 'string' ? it.metadata.base : null),
      }]
    }),
  )
  const gitDiffZonesByCr = await collectCrGitDiffZones(
    opts.cwd,
    activeCrs.map(it => it.id),
    crRefsById,
    fullRes.full.target || 'main',
  )
  const latestDispatchesByPid = latestReviewDispatchByPid(repoRoot)
  const latestLeadDispatchesByPid = latestLeadDispatchByPid(repoRoot)
  const reviewActivityById = new Map<string, ItemReviewActivity | null>()
  for (const it of activeCrs) {
    if (it.status !== 'in_review') continue
    const checkAtStr = typeof it.metadata?.check_at === 'string' ? it.metadata.check_at : null
    reviewActivityById.set(
      it.id,
      readItemReviewActivity(repoRoot, it.id, checkAtStr, latestDispatchesByPid, latestLeadDispatchesByPid),
    )
  }
  return buildKanbanSnapshot({
    items: fullRes.full.items,
    regSessions,
    consoleBoard: board,
    isRoundRole: opts.isRoundRole,
    selectedSessionPulls: opts.selectedSessionPulls,
    gitDiffZonesByCr,
    reviewActivityById,
  })
}
