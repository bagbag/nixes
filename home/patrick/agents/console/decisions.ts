import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'

import { displayId, fetchFullBoard } from './data.ts'
import type { ConsoleBoard, ConsoleRound, FullBoardData, FullBoardItem } from './data.ts'

export type DecisionOption = {
  key: string
  label: string
  body: string
  recommended: boolean
}

export type SourceRef = {
  raw: string
  path: string
  startLine: number | null
  endLine: number | null
  exists: boolean
}

export type DecisionImpactRef = {
  id: string
  displayId: string
  title: string
  type: string
  status: string
  priority: number
  milestoneTitle: string | null
  viaChildId?: string | null
}

export type DecisionSection = {
  heading: string
  body: string
}

export type DecisionContextItem = {
  id: string
  displayId: string
  title: string
  status: string
  canReply: boolean
  choiceAwaiting: boolean
  priority: number
  queue: string | null
  forPerson: string | null
  topics: string[]
  wave: string | null
  waveLabel: string | null
  milestoneId: string | null
  milestoneTitle: string | null
  inActiveRound: boolean
  roundQuestionId: string | null
  question: string
  scenarios: string | null
  rootCause: string | null
  premises: string | null
  priorRulings: string | null
  recommendation: string | null
  decisionText: string | null
  options: DecisionOption[]
  otherSections: DecisionSection[]
  rawDescription: string
  sourceRefs: SourceRef[]
  blocks: DecisionImpactRef[]
  waitsOn: DecisionImpactRef[]
  foundIn: DecisionImpactRef | null
  updatedAt: string | null
  commentCount: number
}

export type WaveSummary = {
  key: string
  label: string
  count: number
  openCount: number
}

export type DecisionsSnapshot = {
  updatedAt: string
  prefix: string | null
  decisions: DecisionContextItem[]
  queues: string[]
  waves: WaveSummary[]
  counts: {
    total: number
    open: number
    decided: number
    awaitingRelease: number
    inForce: number
    blocking: number
    inActiveRound: number
  }
  error: string | null
}

export type SourceSnippetResult = {
  ok: boolean
  error?: string
  path?: string
  startLine?: number
  endLine?: number
  highlightStart?: number | null
  highlightEnd?: number | null
  totalLines?: number
  lines?: Array<{ num: number; text: string; highlight: boolean }>
}

const ACTIVE_STATUSES = new Set(['open', 'in_progress', 'in_review', 'passed', 'in_force', 'decided'])
const DENIED_PATH_PATTERNS = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)(secrets?|credentials?)\b/i,
]

function isPathAllowed(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/')
  return !DENIED_PATH_PATTERNS.some(re => re.test(norm))
}

export function resolveSafeRepoFile(repoRoot: string, relPath: string): { absPath: string; relPath: string } | null {
  const cleaned = relPath.trim().replace(/^`+|`+$/g, '').replace(/^\.\//, '')
  if (!cleaned || isAbsolute(cleaned) || cleaned.includes('\0')) return null
  if (!isPathAllowed(cleaned)) return null

  const rootReal = realpathSync(repoRoot)
  const candidate = resolve(rootReal, cleaned)
  if (candidate !== rootReal && !candidate.startsWith(`${rootReal}/`)) return null
  if (!existsSync(candidate)) return null

  try {
    const real = realpathSync(candidate)
    if (real !== rootReal && !real.startsWith(`${rootReal}/`)) return null
    const st = statSync(real)
    if (!st.isFile() || st.size > 512 * 1024) return null
    const rel = relative(rootReal, real).replace(/\\/g, '/')
    if (!isPathAllowed(rel)) return null
    return { absPath: real, relPath: rel }
  } catch {
    return null
  }
}

export function readSourceSnippet(
  repoRoot: string,
  relPath: string,
  startLine?: number | null,
  endLine?: number | null,
): SourceSnippetResult {
  const resolved = resolveSafeRepoFile(repoRoot, relPath)
  if (!resolved) {
    return { ok: false, error: `Datei nicht lesbar oder außerhalb des Repos: ${relPath}` }
  }

  try {
    const raw = readFileSync(resolved.absPath)
    // Reject binary files (NUL byte in first 4 KB).
    for (let i = 0; i < Math.min(raw.length, 4096); i++) {
      if (raw[i] === 0) return { ok: false, error: 'Binärdatei wird nicht als Quelltext angezeigt' }
    }
    const allLines = raw.toString('utf8').split(/\r?\n/)
    const totalLines = allLines.length

    const hlStart = typeof startLine === 'number' && Number.isInteger(startLine) && startLine >= 1
      ? Math.min(startLine, totalLines)
      : null
    const hlEnd = typeof endLine === 'number' && Number.isInteger(endLine) && endLine >= 1
      ? Math.min(Math.max(endLine, hlStart ?? 1), totalLines)
      : hlStart

    let sliceStart = 1
    let sliceEnd = Math.min(totalLines, 45)
    if (hlStart !== null) {
      sliceStart = Math.max(1, hlStart - 8)
      sliceEnd = Math.min(totalLines, Math.max((hlEnd ?? hlStart) + 10, sliceStart + 24))
      if (sliceEnd - sliceStart > 65) sliceEnd = sliceStart + 65
    }

    const lines: Array<{ num: number; text: string; highlight: boolean }> = []
    for (let i = sliceStart; i <= sliceEnd; i++) {
      lines.push({
        num: i,
        text: allLines[i - 1] ?? '',
        highlight: hlStart !== null && hlEnd !== null && i >= hlStart && i <= hlEnd,
      })
    }

    return {
      ok: true,
      path: resolved.relPath,
      startLine: sliceStart,
      endLine: sliceEnd,
      highlightStart: hlStart,
      highlightEnd: hlEnd,
      totalLines,
      lines,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function extractSourceRefs(text: string, repoRoot: string): SourceRef[] {
  const noUrls = text.replace(/https?:\/\/\S+/gi, ' ')
  const re = /(?<![A-Za-z0-9_/:.-])([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._@-]+)+\.[a-z][a-z0-9]{0,5}|(?:CLAUDE|AGENTS|README)\.md|[A-Za-z0-9._-]+\.(?:nix|toml|ya?ml|json|sh|py|ts))(?::(\d+)(?:-(\d+))?)?/g
  const refs: SourceRef[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null
  while ((match = re.exec(noUrls)) !== null) {
    const filePath = match[1]!.replace(/^\.\//, '')
    if (filePath.startsWith('..')) continue
    const startLine = match[2] ? Number(match[2]) : null
    const endLine = match[3] ? Number(match[3]) : null
    const key = `${filePath}:${startLine ?? ''}-${endLine ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const ok = resolveSafeRepoFile(repoRoot, filePath) !== null
    if (!ok && !filePath.includes('/')) continue
    refs.push({
      raw: match[0],
      path: filePath,
      startLine,
      endLine,
      exists: ok,
    })
  }
  return refs
}

function parseMarkdownSections(md: string): Map<string, string> {
  const map = new Map<string, string>()
  const lines = md.split(/\r?\n/)
  let current = '_intro'
  let buf: string[] = []
  const flush = () => {
    const content = buf.join('\n').trim()
    if (content) {
      const prev = map.get(current)
      map.set(current, prev ? `${prev}\n\n${content}` : content)
    }
    buf = []
  }
  for (const line of lines) {
    const h = line.match(/^##\s+(.+?)\s*$/)
    if (h) {
      flush()
      current = h[1]!.trim()
    } else {
      buf.push(line)
    }
  }
  flush()
  return map
}

function findSection(sections: Map<string, string>, patterns: RegExp[]): { key: string; value: string } | null {
  for (const [k, v] of sections) {
    if (patterns.some(p => p.test(k))) return { key: k, value: v }
  }
  return null
}

function extractOptions(
  optionsSection: string | null,
  questionText: string,
  recommendationText: string | null,
): DecisionOption[] {
  const options: DecisionOption[] = []
  const recHint = (recommendationText ?? questionText).toLowerCase()

  if (optionsSection) {
    // Parse bulleted options: "- **Label:** body"
    const lines = optionsSection.split(/\r?\n/)
    let current: DecisionOption | null = null
    let idx = 0
    for (const rawLine of lines) {
      const line = rawLine.trim()
      const bullet = line.match(/^[-*]\s+\*\*(.+?)\*\*:?\s*(.*)$/)
      if (bullet) {
        if (current) options.push(current)
        idx++
        const rawLabel = bullet[1]!.replace(/:$/, '').trim()
        const body = bullet[2]!.trim()
        const letter = rawLabel.match(/^(?:Option\s+)?([A-F])\b/i)?.[1]?.toUpperCase()
          ?? String.fromCharCode(64 + idx)
        const isRec = /\b(empfohlen|empfehlung|recommended)\b/i.test(rawLabel)
          || /\b(empfohlen|empfehlung|recommended)\b/i.test(body.slice(0, 40))
        current = {
          key: letter,
          label: rawLabel.replace(/\s*\((?:empfohlen|empfehlung|recommended)\)\s*/gi, '').trim(),
          body,
          recommended: isRec,
        }
      } else if (current && line) {
        current.body = `${current.body}\n${line}`.trim()
      }
    }
    if (current) options.push(current)
  }

  // Fallback for compact inline packets like "A: ... B: ... C: ... Empfehlung A ..."
  if (options.length === 0 && questionText) {
    const inlineMatches = [...questionText.matchAll(/(?:^|\s)([A-D]):\s+([^]+?)(?=(?:\s+[A-D]:\s+|\s+(?:Empfehlung|Dazu:|Details:)|$))/g)]
    if (inlineMatches.length >= 2) {
      const recLetter = recHint.match(/empfehlung\s+([a-d])\b/i)?.[1]?.toUpperCase() ?? null
      for (const m of inlineMatches) {
        const key = m[1]!.toUpperCase()
        const body = m[2]!.trim().replace(/\.\s*$/, '')
        options.push({
          key,
          label: `Option ${key}`,
          body,
          recommended: recLetter === key,
        })
      }
    }
  }

  // If recommendation section explicitly names one option label/key and none marked yet, mark it.
  if (options.length > 0 && !options.some(o => o.recommended) && recommendationText) {
    const lowerRec = recommendationText.toLowerCase()
    for (const o of options) {
      if (
        lowerRec.includes(`option ${o.key.toLowerCase()}`)
        || lowerRec.includes(`**${o.key.toLowerCase()}**`)
        || (o.label.length >= 4 && lowerRec.includes(o.label.toLowerCase()))
      ) {
        o.recommended = true
        break
      }
    }
  }

  return options
}

function extractLabelValues(labels: string[], prefix: string): string[] {
  return labels.filter(l => l.startsWith(prefix)).map(l => l.slice(prefix.length)).filter(Boolean)
}

export function resolveWaveFromTopics(topics: string[]): { key: string | null; label: string | null } {
  for (const t of topics) {
    const m = t.match(/^(?:welle|wave)-([a-z0-9_-]+)$/i)
    if (m) {
      const key = m[1]!.toUpperCase()
      return { key, label: `Wave ${key}` }
    }
  }
  return { key: null, label: null }
}

function statusSortRank(status: string): number {
  if (status === 'decided') return 0
  if (status === 'open') return 1
  if (status === 'in_force') return 2
  return 3
}

export function buildDecisionsSnapshot(opts: {
  items: FullBoardItem[]
  repoRoot: string
  prefix?: string | null
  round?: ConsoleRound | null
}): DecisionsSnapshot {
  const items = opts.items
  const prefix = opts.prefix ?? null
  const shown = (id: string) => displayId(id, prefix)
  const byId = new Map<string, FullBoardItem>(items.map(i => [i.id, i]))

  const dependentsOf = new Map<string, FullBoardItem[]>()
  for (const it of items) {
    if (!ACTIVE_STATUSES.has(it.status)) continue
    for (const blockerId of it.openBlockers) {
      const list = dependentsOf.get(blockerId) ?? []
      list.push(it)
      dependentsOf.set(blockerId, list)
    }
  }

  const roundQByBoard = new Map<string, string>()
  for (const q of opts.round?.questions ?? []) {
    if (q.board) roundQByBoard.set(q.board, q.id)
  }

  const queueSet = new Set<string>()
  const decisions: DecisionContextItem[] = []

  for (const raw of items) {
    if (raw.issue_type !== 'decision') continue
    if (!ACTIVE_STATUSES.has(raw.status)) continue

    const labels = raw.labels ?? []
    const queues = extractLabelValues(labels, 'queue:')
    const forPersons = extractLabelValues(labels, 'for:')
    const topics = extractLabelValues(labels, 'topic:')
    for (const q of queues) queueSet.add(q)
    for (const fp of forPersons) queueSet.add(fp)

    const desc = raw.description ?? ''
    const sections = parseMarkdownSections(desc)
    const usedKeys = new Set<string>(['_intro'])

    const take = (patterns: RegExp[]): string | null => {
      const hit = findSection(sections, patterns)
      if (!hit) return null
      usedKeys.add(hit.key)
      return hit.value
    }

    const question = take([/^question$/i, /^frage$/i]) ?? sections.get('_intro') ?? raw.title
    const scenarios = take([/^consumer scenarios?$/i, /^szenarien?$/i])
    const rootCause = take([/^root cause/i, /^ursache/i])
    const premises = take([/^premises/i, /^evidence/i, /^belege/i, /^ist-stand/i])
    const priorRulings = take([/^prior rulings?/i, /^geltende regeln?/i])
    const optionsRaw = take([/^options?$/i, /^alternatives?/i, /^optionen$/i])
    const recommendation = take([/^recommendation$/i, /^empfehlung$/i])
    const decisionSection = findSection(sections, [/^decision$/i, /^entscheidung$/i])
    if (decisionSection) usedKeys.add(decisionSection.key)
    const decisionText = decisionSection && decisionSection.value.trim() ? decisionSection.value.trim() : null

    const otherSections: DecisionSection[] = []
    for (const [heading, body] of sections) {
      if (!usedKeys.has(heading) && body) {
        otherSections.push({ heading, body })
      }
    }

    const options = extractOptions(optionsRaw, question, recommendation)
    const sourceRefs = extractSourceRefs(desc, opts.repoRoot)

    const blocksMap = new Map<string, DecisionImpactRef>()
    for (const dep of dependentsOf.get(raw.id) ?? []) {
      const msTitle = dep.milestoneId ? (byId.get(dep.milestoneId)?.title ?? null) : null
      if (dep.parent) {
        const parent = byId.get(dep.parent)
        if (parent && parent.issue_type === 'change-request' && ACTIVE_STATUSES.has(parent.status)) {
          if (!blocksMap.has(parent.id)) {
            const pmsTitle = parent.milestoneId ? (byId.get(parent.milestoneId)?.title ?? null) : null
            blocksMap.set(parent.id, {
              id: parent.id,
              displayId: shown(parent.id),
              title: parent.title,
              type: parent.issue_type,
              status: parent.status,
              priority: parent.priority,
              milestoneTitle: pmsTitle,
              viaChildId: dep.id,
            })
          }
          continue
        }
      }
      if (!blocksMap.has(dep.id)) {
        blocksMap.set(dep.id, {
          id: dep.id,
          displayId: shown(dep.id),
          title: dep.title,
          type: dep.issue_type || 'task',
          status: dep.status,
          priority: dep.priority,
          milestoneTitle: msTitle,
        })
      }
    }

    const waitsOn: DecisionImpactRef[] = raw.openBlockers
      .map(id => byId.get(id))
      .filter((t): t is FullBoardItem => Boolean(t))
      .map(target => ({
        id: target.id,
        displayId: shown(target.id),
        title: target.title,
        type: target.issue_type || 'decision',
        status: target.status,
        priority: target.priority,
        milestoneTitle: target.milestoneId ? (byId.get(target.milestoneId)?.title ?? null) : null,
      }))

    let foundIn: DecisionImpactRef | null = null
    for (const dep of raw.dependencies ?? []) {
      if (dep.type !== 'discovered-from') continue
      const target = byId.get(dep.depends_on_id)
      if (!target) continue
      foundIn = {
        id: target.id,
        displayId: shown(target.id),
        title: target.title,
        type: target.issue_type || 'change-request',
        status: target.status,
        priority: target.priority,
        milestoneTitle: target.milestoneId ? (byId.get(target.milestoneId)?.title ?? null) : null,
      }
      break
    }

    const ms = raw.milestoneId ? byId.get(raw.milestoneId) ?? null : null
    const roundQId = roundQByBoard.get(raw.id) ?? null
    const waveInfo = resolveWaveFromTopics(topics)

    decisions.push({
      id: raw.id,
      displayId: shown(raw.id),
      title: raw.title,
      status: raw.status,
      canReply: raw.status === 'open',
      choiceAwaiting: raw.choiceAwaiting,
      priority: raw.priority,
      queue: queues[0] ?? null,
      forPerson: forPersons[0] ?? null,
      topics,
      wave: waveInfo.key,
      waveLabel: waveInfo.label,
      milestoneId: ms?.id ?? raw.milestoneId,
      milestoneTitle: ms?.title ?? null,
      inActiveRound: roundQId !== null,
      roundQuestionId: roundQId,
      question,
      scenarios,
      rootCause,
      premises,
      priorRulings,
      recommendation,
      decisionText,
      options,
      otherSections,
      rawDescription: desc,
      sourceRefs,
      blocks: [...blocksMap.values()].sort((a, b) => a.priority - b.priority),
      waitsOn,
      foundIn,
      updatedAt: raw.updated_at,
      commentCount: raw.comment_count,
    })
  }

  decisions.sort((a, b) =>
    Number(b.inActiveRound) - Number(a.inActiveRound)
    || statusSortRank(a.status) - statusSortRank(b.status)
    || Number(b.blocks.length > 0) - Number(a.blocks.length > 0)
    || b.blocks.length - a.blocks.length
    || a.priority - b.priority
    || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  )

  const waveBuckets = new Map<string, WaveSummary>()
  for (const d of decisions) {
    const k = d.wave ?? 'none'
    const label = d.waveLabel ?? 'No Wave'
    const cur = waveBuckets.get(k) ?? { key: k, label, count: 0, openCount: 0 }
    cur.count++
    if (d.status === 'open') cur.openCount++
    waveBuckets.set(k, cur)
  }
  const waves = [...waveBuckets.values()].sort((a, b) => {
    if (a.key === 'none') return 1
    if (b.key === 'none') return -1
    return a.key.localeCompare(b.key, undefined, { numeric: true })
  })

  return {
    updatedAt: new Date().toISOString(),
    prefix,
    decisions,
    queues: [...queueSet].sort(),
    waves,
    counts: {
      total: decisions.length,
      open: decisions.filter(d => d.status === 'open').length,
      decided: decisions.filter(d => d.status === 'decided').length,
      awaitingRelease: decisions.filter(d => d.status === 'decided').length,
      inForce: decisions.filter(d => d.status === 'in_force').length,
      blocking: decisions.filter(d => d.blocks.length > 0).length,
      inActiveRound: decisions.filter(d => d.inActiveRound).length,
    },
    error: null,
  }
}

export async function fetchDecisionsSnapshot(opts: {
  cwd: string
  repoRoot: string
  consoleBoard?: ConsoleBoard | null
  fullBoard?: FullBoardData | null
  round?: ConsoleRound | null
}): Promise<DecisionsSnapshot> {
  const fullRes = opts.fullBoard
    ? { board: opts.consoleBoard ?? null, full: opts.fullBoard, error: null }
    : await fetchFullBoard(opts.cwd)
  if (fullRes.error || !fullRes.full) {
    return {
      updatedAt: new Date().toISOString(),
      prefix: opts.consoleBoard?.prefix ?? fullRes.board?.prefix ?? null,
      decisions: [],
      queues: [],
      waves: [],
      counts: { total: 0, open: 0, decided: 0, awaitingRelease: 0, inForce: 0, blocking: 0, inActiveRound: 0 },
      error: fullRes.error ?? 'Kein Board gefunden.',
    }
  }
  return buildDecisionsSnapshot({
    items: fullRes.full.items,
    repoRoot: opts.repoRoot,
    prefix: fullRes.board?.prefix ?? opts.consoleBoard?.prefix ?? null,
    round: opts.round,
  })
}

export function basenameShort(path: string): string {
  return basename(path)
}
