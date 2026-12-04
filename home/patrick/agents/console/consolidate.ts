import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { displayId, envForSession, runBin, serializedRead, serializedWrite } from './data.ts'
import { extractZonePaths, pathsOverlap } from './kanban.ts'

export type ImportItemCategory = 'new' | 'overlap' | 'duplicate' | 'ignored'

export type ConsolidationPhase =
  | 'staged'
  | 'analyzing'
  | 'codex_review'
  | 'ready_for_approval'
  | 'approved'
  | 'applied'
  | 'error'

export type ConsolidationStepId =
  | 'stage1_code'
  | 'stage2_board'
  | 'stage3_zones'
  | 'stage4_codex'
  | 'stage5_approve'

export type ConsolidationStep = {
  id: ConsolidationStepId
  label: string
  status: 'pending' | 'running' | 'done' | 'error'
  detail: string
  updatedAt?: string
}

export type ConsolidationAction = 'adopt' | 'merge' | 'reject'

export type ConsolidationReviewItem = {
  sourceId: string
  title: string
  type: string
  status: string
  priority: number
  topic: string
  parentCrId?: string | null
  childCount?: number
  depCount?: number
  recommendation: ConsolidationAction
  userAction: ConsolidationAction
  targetQueue: string
  targetLiveId?: string | null
  mergeMode?: 'merge' | 'waits_on' | 'supersedes' | null
  reason: string
  evidence: string[]
  codexNote?: string | null
  userNote?: string | null
}

export type CodexReviewFinding = {
  id: string
  severity: 'high' | 'medium' | 'low' | 'info'
  title: string
  codexClaim: string
  leadVerdict: 'confirmed' | 'corrected' | 'rejected'
  leadEvidence: string
}

export type ConsolidationRunState = {
  version: 1
  runId: string
  person: string
  filename: string
  jsonlPath: string
  summaryPath: string
  createdAt: string
  updatedAt: string
  phase: ConsolidationPhase
  progressPct: number
  currentAction: string
  leadPrompt?: string
  steps: ConsolidationStep[]
  log: Array<{ at: string; text: string }>
  summary: {
    totalInExport: number
    ignoredCount: number
    stagedCount: number
    adoptCount: number
    mergeCount: number
    rejectCount: number
    openCount: number
    deferredCount: number
    crCount: number
    taskCount: number
    decisionCount: number
    gateCount: number
  }
  items: ConsolidationReviewItem[]
  codexReview: {
    status: 'pending' | 'running' | 'done' | 'error'
    ranAt?: string
    summary?: string
    findings: CodexReviewFinding[]
  }
  approval: {
    status: 'pending' | 'approved' | 'applied'
    approvedAt?: string
    approvedBy?: string
    note?: string
    counts?: { adopt: number; merge: number; reject: number }
    applyPrompt?: string
  }
}

export type ImportPreviewItem = {
  index: number
  sourceId: string
  title: string
  type: string
  status: string
  priority: number
  topics: string[]
  description: string
  design: string
  zonePaths: string[]
  category: ImportItemCategory
  defaultSelected: boolean
  duplicateOf: {
    id: string
    displayId: string
    title: string
    status: string
    reason: 'same_id' | 'similar_title'
  } | null
  zoneOverlaps: Array<{
    id: string
    displayId: string
    title: string
    queue: string | null
    sharedPaths: string[]
  }>
}

export type ConsolidatePreviewResult = {
  ok: boolean
  person: string
  filename: string
  totalLines: number
  parseErrors: number
  counts: Record<ImportItemCategory, number>
  items: ImportPreviewItem[]
  error?: string
}

type RawRecord = {
  id?: string
  title?: string
  description?: string
  design?: string
  issue_type?: string
  status?: string
  priority?: number
  labels?: string[]
  parent?: string | null
}

const ACTIVE_STATUSES = new Set(['open', 'in_progress', 'in_review', 'passed', 'in_force', 'decided'])
const STOPWORDS = new Set(['der', 'die', 'das', 'und', 'oder', 'mit', 'für', 'von', 'auf', 'aus', 'bei', 'nach', 'vor', 'the', 'and', 'for', 'with', 'from', 'ein', 'eine', 'einen', 'ist', 'sind', 'nicht', 'nur', 'als', 'im', 'in', 'am', 'an', 'zu', 'zur', 'zum'])

function normalizeTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(w => w.length >= 3 && !STOPWORDS.has(w))
  return new Set(words)
}

function titleSimilarity(a: string, b: string): number {
  const na = a.trim().toLowerCase()
  const nb = b.trim().toLowerCase()
  if (!na || !nb) return 0
  if (na === nb) return 1
  const ta = normalizeTokens(na)
  const tb = normalizeTokens(nb)
  if (ta.size < 2 || tb.size < 2) return 0
  let inter = 0
  for (const w of ta) {
    if (tb.has(w)) inter++
  }
  const union = ta.size + tb.size - inter
  return union > 0 ? inter / union : 0
}

function extractLabels(labels: unknown, prefix: string): string[] {
  if (!Array.isArray(labels)) return []
  return labels
    .map(String)
    .filter(l => l.startsWith(prefix))
    .map(l => l.slice(prefix.length))
    .filter(Boolean)
}

function sanitizePerson(person: string): string | null {
  const clean = person.trim()
  return /^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(clean) ? clean : null
}

export async function previewConsolidation(opts: {
  cwd: string
  person: string
  filename: string
  jsonlText: string
  prefix?: string | null
}): Promise<ConsolidatePreviewResult> {
  const cleanPerson = sanitizePerson(opts.person)
  if (!cleanPerson) {
    return {
      ok: false, person: opts.person, filename: opts.filename, totalLines: 0, parseErrors: 0,
      counts: { new: 0, overlap: 0, duplicate: 0, ignored: 0 }, items: [],
      error: `Ungültiger Personenname: '${opts.person}'`,
    }
  }
  if (opts.jsonlText.length > 50 * 1024 * 1024) {
    return {
      ok: false, person: cleanPerson, filename: opts.filename, totalLines: 0, parseErrors: 0,
      counts: { new: 0, overlap: 0, duplicate: 0, ignored: 0 }, items: [],
      error: 'Exportdatei ist größer als 50 MB.',
    }
  }

  const lines = opts.jsonlText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const incoming: RawRecord[] = []
  let parseErrors = 0
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as RawRecord
      if (obj && typeof obj === 'object' && typeof obj.title === 'string' && obj.title.trim()) {
        incoming.push(obj)
      } else {
        parseErrors++
      }
    } catch {
      parseErrors++
    }
  }

  const liveRes = await serializedRead(() =>
    runBin('board', ['bd', 'list', '--all', '--limit', '0', '--json'], opts.cwd, undefined, 60_000),
  )
  if (liveRes.exitCode !== 0) {
    return {
      ok: false, person: cleanPerson, filename: opts.filename, totalLines: lines.length, parseErrors,
      counts: { new: 0, overlap: 0, duplicate: 0, ignored: 0 }, items: [],
      error: `Live-Board konnte nicht gelesen werden: ${(liveRes.stderr || liveRes.stdout).trim()}`,
    }
  }

  let liveItems: RawRecord[] = []
  try {
    const parsed = JSON.parse(liveRes.stdout)
    liveItems = Array.isArray(parsed) ? (parsed as RawRecord[]) : []
  } catch (err) {
    return {
      ok: false, person: cleanPerson, filename: opts.filename, totalLines: lines.length, parseErrors,
      counts: { new: 0, overlap: 0, duplicate: 0, ignored: 0 }, items: [],
      error: `Live-Board JSON-Fehler: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const shown = (id: string) => displayId(id, opts.prefix ?? null)
  const liveById = new Map<string, RawRecord>()
  const activeLiveCrs: Array<{ id: string; title: string; queue: string | null; zonePaths: string[] }> = []
  const childrenByParent = new Map<string, RawRecord[]>()

  for (const it of liveItems) {
    if (it.id) liveById.set(it.id, it)
    if (it.parent) {
      const list = childrenByParent.get(it.parent) ?? []
      list.push(it)
      childrenByParent.set(it.parent, list)
    }
  }
  for (const it of liveItems) {
    if (it.id && it.issue_type === 'change-request' && it.status && ACTIVE_STATUSES.has(it.status)) {
      const kids = (childrenByParent.get(it.id) ?? []).filter(c => c.status && ACTIVE_STATUSES.has(c.status))
      const zp = extractZonePaths([it.description, it.design, ...kids.flatMap(c => [c.design, c.description])])
      if (zp.length > 0) {
        const q = extractLabels(it.labels, 'queue:')[0] ?? null
        activeLiveCrs.push({ id: it.id, title: it.title ?? '', queue: q, zonePaths: zp })
      }
    }
  }

  const counts: Record<ImportItemCategory, number> = { new: 0, overlap: 0, duplicate: 0, ignored: 0 }
  const previewItems: ImportPreviewItem[] = []

  for (let i = 0; i < incoming.length; i++) {
    const rec = incoming[i]!
    const sourceId = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `import-${i + 1}`
    const title = (rec.title ?? '').trim()
    const type = typeof rec.issue_type === 'string' ? rec.issue_type : 'task'
    const status = typeof rec.status === 'string' ? rec.status : 'open'

    // Fast path: closed items, retired epics, and milestones are counted under `ignored`
    // without running O(N*M) title matching or bloating the browser preview payload.
    if (status === 'closed' || type === 'epic' || type === 'milestone') {
      counts.ignored++
      continue
    }

    const priority = typeof rec.priority === 'number' && Number.isInteger(rec.priority) ? Math.min(4, Math.max(0, rec.priority)) : 2
    const topics = extractLabels(rec.labels, 'topic:')
    const description = typeof rec.description === 'string' ? rec.description : ''
    const design = typeof rec.design === 'string' ? rec.design : ''
    const zonePaths = extractZonePaths([description, design])

    let duplicateOf: ImportPreviewItem['duplicateOf'] = null
    const exact = liveById.get(sourceId)
    if (exact && exact.id) {
      duplicateOf = {
        id: exact.id,
        displayId: shown(exact.id),
        title: exact.title ?? '',
        status: exact.status ?? 'unknown',
        reason: 'same_id',
      }
    } else {
      let best: { item: RawRecord; score: number } | null = null
      for (const live of liveItems) {
        if (!live.id || !live.title) continue
        if (live.issue_type === 'epic' || live.issue_type === 'milestone') continue
        const score = titleSimilarity(title, live.title)
        if (score >= 0.65 && (!best || score > best.score)) {
          best = { item: live, score }
        }
      }
      if (best?.item.id) {
        duplicateOf = {
          id: best.item.id,
          displayId: shown(best.item.id),
          title: best.item.title ?? '',
          status: best.item.status ?? 'unknown',
          reason: 'similar_title',
        }
      }
    }

    const zoneOverlaps: ImportPreviewItem['zoneOverlaps'] = []
    if (!duplicateOf && zonePaths.length > 0) {
      for (const liveCr of activeLiveCrs) {
        const shared: string[] = []
        for (const pa of zonePaths) {
          for (const pb of liveCr.zonePaths) {
            if (pathsOverlap(pa, pb)) {
              const label = pa.length >= pb.length ? pa : pb
              if (!shared.includes(label)) shared.push(label)
            }
          }
        }
        if (shared.length > 0) {
          zoneOverlaps.push({
            id: liveCr.id,
            displayId: shown(liveCr.id),
            title: liveCr.title,
            queue: liveCr.queue,
            sharedPaths: shared,
          })
        }
      }
    }

    let category: ImportItemCategory
    if (duplicateOf) {
      category = 'duplicate'
    } else if (zoneOverlaps.length > 0) {
      category = 'overlap'
    } else {
      category = 'new'
    }
    counts[category]++

    previewItems.push({
      index: i,
      sourceId,
      title,
      type,
      status,
      priority,
      topics,
      description: description.slice(0, 800),
      design: design.slice(0, 400),
      zonePaths,
      category,
      defaultSelected: category === 'new' || category === 'overlap',
      duplicateOf,
      zoneOverlaps,
    })
  }

  // Sort: overlap first, then new, then duplicate, then ignored.
  const order: Record<ImportItemCategory, number> = { overlap: 0, new: 1, duplicate: 2, ignored: 3 }
  previewItems.sort((a, b) => order[a.category] - order[b.category] || a.priority - b.priority)

  return {
    ok: true,
    person: cleanPerson,
    filename: opts.filename,
    totalLines: lines.length,
    parseErrors,
    counts,
    items: previewItems,
  }
}

export function stageConsolidationForLead(opts: {
  person: string
  filename: string
  jsonlText: string
  preview: ConsolidatePreviewResult
  selectedIndices?: number[]
}): { ok: boolean; runId?: string; jsonlPath?: string; summaryPath?: string; leadPrompt?: string; selectedCount?: number; error?: string } {
  const cleanPerson = sanitizePerson(opts.person)
  if (!cleanPerson) return { ok: false, error: 'Ungültiger Personenname' }

  const selectedSet = Array.isArray(opts.selectedIndices) && opts.selectedIndices.length > 0
    ? new Set(opts.selectedIndices)
    : null
  const chosenItems = selectedSet
    ? opts.preview.items.filter(i => selectedSet.has(i.index))
    : opts.preview.items.filter(i => i.defaultSelected)

  if (chosenItems.length === 0) {
    return { ok: false, error: 'Mindestens ein Eintrag muss für die Prüfung ausgewählt sein.' }
  }

  const nowIso = new Date().toISOString()
  const stamp = nowIso.replace(/[:.]/g, '-')
  const runId = `${stamp}-${cleanPerson.toLowerCase()}`
  const dir = join(consolidationRootDir(), runId)
  mkdirSync(dir, { recursive: true })
  try { chmodSync(dir, 0o700) } catch {}

  const safeName = opts.filename.replace(/[^A-Za-z0-9._-]/g, '_') || `${cleanPerson.toLowerCase()}-export.jsonl`
  const jsonlPath = join(dir, safeName)
  const summaryPath = join(dir, 'consolidation-brief.md')

  writeFileSync(jsonlPath, opts.jsonlText, 'utf8')
  try { chmodSync(jsonlPath, 0o600) } catch {}

  const briefLines = [
    `# Board-Konsolidierung — Geprüfter Prüfbrief (${cleanPerson})`,
    '',
    `- **Quelldatei (read-only):** \`${jsonlPath}\``,
    `- **Ziel-Queue:** \`queue:${cleanPerson}\` (bzw. je nach Befund bestehender CR / Ziel-Queue)`,
    `- **Ausgewählt zur Prüfung:** ${chosenItems.length} von ${opts.preview.items.length} Einträgen (Dry-Run gesamt: Neu ${opts.preview.counts.new}, Zonen-Überlappung ${opts.preview.counts.overlap}, Duplikat ${opts.preview.counts.duplicate}, Ignoriert ${opts.preview.counts.ignored})`,
    '',
    '## Verbindliche 4-Stufen-Prüfkette (strikt read-only vor Nutzer-Freigabe!)',
    '1. **Code- & Git-Prüfung (`main`):** Jedes ausgewählte Item gegen den heutigen Quellcode und `git log` prüfen (bereits geliefert, teils geliefert oder unverändert offen — jeweils mit `datei:zeile`-Beleg).',
    '2. **Board-, Daten- & Doku-Prüfung:** Gegen das Live-Board (`agents board bd list --all --limit 0 --json`), aktive CRs, offene Entscheidungen, geltende Rulings und `docs/`-Owner abgleichen (Dubletten, Teil-Überlappungen, Widersprüche zu neueren Rulings).',
    `3. **Konfliktfreier Zonen- & Wellen-Schnitt:** Für jedes wirklich neue oder zusammengeführte Item konkrete \`Zone:\`-Dateien, Ziel-Queue (\`queue:${cleanPerson}\` bzw. bestehende Team-Queue) und notwendige \`waits on\`-Kanten zu bestehenden CRs (auch über Queues hinweg) festlegen.`,
    '4. **Unabhängiges Codex-Review + Lead-Gegenprüfung:** Den vollständigen Konsolidierungs-Entwurf an **Codex (`codex exec -s read-only`)** zur kontradiktorischen Prüfung geben, jeden Codex-Befund anschließend wieder am Quellcode gegenprüfen und erst das doppelt validierte Ergebnis als 3-Gruppen-Tabelle (1. erledigt/Duplikat, 2. in bestehenden CR mergen / `waits on`, 3. neu anlegen) zur Freigabe vorlegen. **Keine Board-Schreibvorgänge vor ausdrücklicher Freigabe!**',
    '',
    '## Ausgewählte Einträge aus dem Export',
    ...chosenItems.map(i => [
      `- [${i.category}] \`${i.sourceId}\` (P${i.priority}, ${i.type}): **${i.title}**`,
      ...(i.duplicateOf ? [`  - Dry-Run-Hinweis Duplikat: \`${i.duplicateOf.id}\` (${i.duplicateOf.status}) — ${i.duplicateOf.title}`] : []),
      ...(i.zoneOverlaps.length ? [`  - ⚠ Zonen-Überlappung mit: ${i.zoneOverlaps.map(z => `\`${z.id}\` (${z.sharedPaths.join(', ')})`).join('; ')}`] : []),
    ].join('\n')),
  ]
  writeFileSync(summaryPath, briefLines.join('\n') + '\n', 'utf8')
  try { chmodSync(summaryPath, 0o600) } catch {}

  const leadPrompt = `Starte eine geprüfte Board-Konsolidierung nach dem 4-Stufen-Prüfbrief in ${summaryPath} (Run-ID: ${runId}, Quelle: ${jsonlPath}, ${chosenItems.length} ausgewählte Einträge von ${cleanPerson}): aktualisiere live ${join(dir, 'state.json')} pro Schritt, prüfe jedes Item gegen aktuellen main-Code, Live-Board-Daten und docs/, schneide konfliktfreie Dateizonen und waits-on-Kanten, lass den Entwurf unabhängig von Codex (codex exec -s read-only) reviewen, prüfe das Codex-Ergebnis nochmals am Code gegen und schalte den Run auf ready_for_approval (noch nichts ins Board schreiben).`

  const initialItems: ConsolidationReviewItem[] = chosenItems.map(i => {
    const rec: ConsolidationAction = i.category === 'duplicate' ? 'reject' : i.category === 'overlap' ? 'merge' : 'adopt'
    return {
      sourceId: i.sourceId,
      title: i.title,
      type: i.type,
      status: i.status,
      priority: i.priority,
      topic: i.topics[0] || 'sonstiges',
      recommendation: rec,
      userAction: rec,
      targetQueue: rec === 'reject' ? 'none' : cleanPerson,
      targetLiveId: i.duplicateOf?.id ?? i.zoneOverlaps[0]?.id ?? null,
      mergeMode: i.zoneOverlaps.length > 0 ? 'waits_on' : null,
      reason: i.duplicateOf
        ? `Dry-Run-Duplikat zu ${i.duplicateOf.id} (${i.duplicateOf.status}) — Detailprüfung ausstehend`
        : i.zoneOverlaps.length > 0
          ? `Zonen-Überlappung mit ${i.zoneOverlaps.map(z => z.id).join(', ')} — Detailprüfung ausstehend`
          : 'Zur 4-Stufen-Prüfung vorgemerkt (Code, Live-Board, Zonen, Codex)',
      evidence: i.zoneOverlaps.flatMap(z => z.sharedPaths).slice(0, 4),
    }
  })

  const initialState = buildRunState({
    runId,
    person: cleanPerson,
    filename: safeName,
    jsonlPath,
    summaryPath,
    createdAt: nowIso,
    totalInExport: opts.preview.totalLines,
    ignoredCount: opts.preview.counts.ignored,
    leadPrompt,
    items: initialItems,
  })
  writeConsolidationRunState(initialState)

  return { ok: true, runId, jsonlPath, summaryPath, leadPrompt, selectedCount: chosenItems.length }
}

export function consolidationRootDir(): string {
  const stateBase = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  const dir = join(stateBase, 'agents', 'scratch', 'board-consolidate')
  mkdirSync(dir, { recursive: true })
  return dir
}

function recomputeSummary(state: ConsolidationRunState): ConsolidationRunState['summary'] {
  let adoptCount = 0
  let mergeCount = 0
  let rejectCount = 0
  let openCount = 0
  let deferredCount = 0
  let crCount = 0
  let taskCount = 0
  let decisionCount = 0
  let gateCount = 0
  for (const it of state.items) {
    if (it.userAction === 'adopt') adoptCount++
    else if (it.userAction === 'merge') mergeCount++
    else rejectCount++
    if (it.status === 'deferred') deferredCount++
    else openCount++
    if (it.type === 'change-request') crCount++
    else if (it.type === 'task') taskCount++
    else if (it.type === 'decision') decisionCount++
    else if (it.type === 'gate') gateCount++
  }
  return {
    totalInExport: state.summary.totalInExport,
    ignoredCount: state.summary.ignoredCount,
    stagedCount: state.items.length,
    adoptCount,
    mergeCount,
    rejectCount,
    openCount,
    deferredCount,
    crCount,
    taskCount,
    decisionCount,
    gateCount,
  }
}

function buildRunState(opts: {
  runId: string
  person: string
  filename: string
  jsonlPath: string
  summaryPath: string
  createdAt: string
  totalInExport: number
  ignoredCount: number
  leadPrompt?: string
  items: ConsolidationReviewItem[]
}): ConsolidationRunState {
  const state: ConsolidationRunState = {
    version: 1,
    runId: opts.runId,
    person: opts.person,
    filename: opts.filename,
    jsonlPath: opts.jsonlPath,
    summaryPath: opts.summaryPath,
    createdAt: opts.createdAt,
    updatedAt: opts.createdAt,
    phase: 'staged',
    progressPct: 5,
    currentAction: 'Prüfbrief angelegt — wartet auf Start durch Lead-Session',
    leadPrompt: opts.leadPrompt,
    steps: [
      { id: 'stage1_code', label: '1. Code- & Git-Prüfung (main)', status: 'pending', detail: 'Wartet auf Start' },
      { id: 'stage2_board', label: '2. Live-Board & Doku (DE ↔ EN)', status: 'pending', detail: 'Wartet auf Stufe 1' },
      { id: 'stage3_zones', label: '3. Zonen, Queues & Abhängigkeiten', status: 'pending', detail: 'Wartet auf Stufe 2' },
      { id: 'stage4_codex', label: '4. Codex-Review & Gegenprüfung', status: 'pending', detail: 'Wartet auf Stufe 3' },
      { id: 'stage5_approve', label: '5. Deine Freigabe & Übernahme', status: 'pending', detail: 'Erst nach Stufe 4 aktiv' },
    ],
    log: [
      { at: opts.createdAt, text: `Prüfbrief erstellt (${opts.items.length} Einträge aus ${opts.filename}; ${opts.ignoredCount} ignoriert)` },
    ],
    summary: {
      totalInExport: opts.totalInExport,
      ignoredCount: opts.ignoredCount,
      stagedCount: opts.items.length,
      adoptCount: 0,
      mergeCount: 0,
      rejectCount: 0,
      openCount: 0,
      deferredCount: 0,
      crCount: 0,
      taskCount: 0,
      decisionCount: 0,
      gateCount: 0,
    },
    items: opts.items,
    codexReview: { status: 'pending', findings: [] },
    approval: { status: 'pending' },
  }
  state.summary = recomputeSummary(state)
  return state
}

export function writeConsolidationRunState(state: ConsolidationRunState): string {
  const dir = join(consolidationRootDir(), state.runId)
  mkdirSync(dir, { recursive: true })
  state.updatedAt = new Date().toISOString()
  state.summary = recomputeSummary(state)
  const target = join(dir, 'state.json')
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  try { chmodSync(tmp, 0o600) } catch {}
  renameSync(tmp, target)
  return target
}

export function readConsolidationRun(runId: string): ConsolidationRunState | null {
  if (!runId || runId.includes('..') || runId.includes('/')) return null
  const dir = join(consolidationRootDir(), runId)
  const statePath = join(dir, 'state.json')
  if (!existsSync(statePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as ConsolidationRunState
    if (parsed && parsed.runId) {
      parsed.summary = recomputeSummary(parsed)
      return parsed
    }
  } catch {
    return null
  }
  return null
}

export function listConsolidationRuns(): Array<{
  runId: string
  person: string
  filename: string
  phase: ConsolidationPhase
  progressPct: number
  updatedAt: string
  stagedCount: number
  adoptCount: number
  mergeCount: number
  rejectCount: number
  approvalStatus: 'pending' | 'approved' | 'applied'
}> {
  const root = consolidationRootDir()
  let entries: string[] = []
  try {
    entries = readdirSync(root).filter(n => !n.startsWith('.'))
  } catch {
    return []
  }
  const runs: Array<{
    runId: string
    person: string
    filename: string
    phase: ConsolidationPhase
    progressPct: number
    updatedAt: string
    stagedCount: number
    adoptCount: number
    mergeCount: number
    rejectCount: number
    approvalStatus: 'pending' | 'approved' | 'applied'
  }> = []
  for (const name of entries) {
    const st = readConsolidationRun(name)
    if (!st) continue
    runs.push({
      runId: st.runId,
      person: st.person,
      filename: st.filename,
      phase: st.phase,
      progressPct: st.progressPct,
      updatedAt: st.updatedAt,
      stagedCount: st.summary.stagedCount,
      adoptCount: st.summary.adoptCount,
      mergeCount: st.summary.mergeCount,
      rejectCount: st.summary.rejectCount,
      approvalStatus: st.approval.status,
    })
  }
  runs.sort((a, b) => b.runId.localeCompare(a.runId))
  return runs
}

export function updateConsolidationDecisions(opts: {
  runId: string
  sourceIds: string[]
  userAction?: ConsolidationAction
  targetQueue?: string
  userNote?: string | null
}): { ok: boolean; state?: ConsolidationRunState; updated?: number; error?: string } {
  const state = readConsolidationRun(opts.runId)
  if (!state) return { ok: false, error: `Konsolidierungs-Lauf '${opts.runId}' nicht gefunden.` }
  if (state.approval.status === 'applied') {
    return { ok: false, error: 'Dieser Lauf wurde bereits ins Board übernommen und ist schreibgeschützt.' }
  }
  const idSet = new Set(opts.sourceIds)
  let updated = 0
  for (const item of state.items) {
    if (!idSet.has(item.sourceId)) continue
    if (opts.userAction && (opts.userAction === 'adopt' || opts.userAction === 'merge' || opts.userAction === 'reject')) {
      item.userAction = opts.userAction
      if (opts.userAction === 'reject') item.targetQueue = 'none'
      else if (item.targetQueue === 'none') item.targetQueue = state.person
    }
    if (typeof opts.targetQueue === 'string' && opts.targetQueue.trim()) {
      item.targetQueue = opts.targetQueue.trim()
    }
    if (opts.userNote !== undefined) {
      item.userNote = opts.userNote ? String(opts.userNote).trim() : null
    }
    updated++
  }
  if (state.approval.status === 'approved') {
    // Editing after approval re-opens approval so the user must confirm the changed selection.
    state.approval.status = 'pending'
    state.phase = 'ready_for_approval'
  }
  writeConsolidationRunState(state)
  return { ok: true, state, updated }
}

export function approveConsolidationRun(opts: {
  runId: string
  approvedBy?: string
  note?: string
}): { ok: boolean; state?: ConsolidationRunState; applyPrompt?: string; error?: string } {
  const state = readConsolidationRun(opts.runId)
  if (!state) return { ok: false, error: `Konsolidierungs-Lauf '${opts.runId}' nicht gefunden.` }
  if (state.phase !== 'ready_for_approval' && state.phase !== 'approved') {
    return {
      ok: false,
      error: `Freigabe erst möglich nach abgeschlossener 4-Stufen-Prüfung (aktuell: ${state.phase}).`,
    }
  }
  const now = new Date().toISOString()
  state.summary = recomputeSummary(state)
  const counts = {
    adopt: state.summary.adoptCount,
    merge: state.summary.mergeCount,
    reject: state.summary.rejectCount,
  }
  const stateFile = join(consolidationRootDir(), state.runId, 'state.json')
  const applyPrompt = `Führe die freigegebene Board-Konsolidierung für Run ${state.runId} aus (${stateFile}): ${counts.adopt} neu übernehmen, ${counts.merge} zusammenführen/verknüpfen, ${counts.reject} nicht übernehmen. Schreibe ausschließlich gemäß der gespeicherten userAction/targetQueue-Auswahl über agents board, erhalte Abhängigkeiten/Parent-Links und setze state.json danach auf applied.`

  state.phase = 'approved'
  state.progressPct = 95
  state.currentAction = `Freigegeben (${counts.adopt} übernehmen, ${counts.merge} verknüpfen, ${counts.reject} ablehnen) — bereit für Board-Übernahme`
  state.approval = {
    status: 'approved',
    approvedAt: now,
    approvedBy: opts.approvedBy || state.person || 'user',
    note: opts.note?.trim() || undefined,
    counts,
    applyPrompt,
  }
  const step5 = state.steps.find(s => s.id === 'stage5_approve')
  if (step5) {
    step5.status = 'running'
    step5.detail = `Freigegeben (${counts.adopt} neu · ${counts.merge} verknüpfen · ${counts.reject} abgelehnt) — wartet auf Ausführung`
    step5.updatedAt = now
  }
  state.log.push({
    at: now,
    text: `✓ Nutzer-Freigabe gespeichert: ${counts.adopt} übernehmen, ${counts.merge} zusammenführen/verknüpfen, ${counts.reject} nicht übernehmen${opts.note ? ` (${opts.note.trim()})` : ''}`,
  })
  writeConsolidationRunState(state)
  return { ok: true, state, applyPrompt }
}

export async function exportBoardJsonl(opts: {
  cwd: string
  scope: 'open' | 'open_deferred'
  person: string | null
}): Promise<{ ok: boolean; filename?: string; count?: number; content?: string; error?: string }> {
  const res = await serializedRead(() =>
    runBin('board', ['bd', 'list', '--all', '--limit', '0', '--json'], opts.cwd, undefined, 60_000),
  )
  if (res.exitCode !== 0) {
    return { ok: false, error: `Export fehlgeschlagen (${res.exitCode}): ${(res.stderr || res.stdout).trim()}` }
  }
  let items: RawRecord[] = []
  try {
    const parsed = JSON.parse(res.stdout)
    items = Array.isArray(parsed) ? (parsed as RawRecord[]) : []
  } catch (err) {
    return { ok: false, error: `Board-JSON ungültig: ${err instanceof Error ? err.message : String(err)}` }
  }

  const allowedStatuses = opts.scope === 'open_deferred'
    ? new Set([...ACTIVE_STATUSES, 'deferred'])
    : ACTIVE_STATUSES

  const selected = items.filter(it =>
    it.status && allowedStatuses.has(it.status) && it.issue_type !== 'epic' && it.issue_type !== 'milestone',
  )
  const content = selected.map(it => JSON.stringify(it)).join('\n') + (selected.length > 0 ? '\n' : '')
  const slug = (opts.person || 'board').toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  const day = new Date().toISOString().slice(0, 10)
  const suffix = opts.scope === 'open_deferred' ? 'open-deferred' : 'open'
  return {
    ok: true,
    filename: `${slug}-${suffix}-${day}.jsonl`,
    count: selected.length,
    content,
  }
}

async function runCmdQuick(cwd: string, cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout: stdout.trim(), stderr: stderr.trim() }
}

export async function switchToSharedBoard(opts: {
  cwd: string
  repoRoot: string
  person: string
  remote?: string
}): Promise<{ ok: boolean; backupPath?: string; output?: string; error?: string }> {
  const cleanPerson = sanitizePerson(opts.person)
  if (!cleanPerson) {
    return { ok: false, error: `Ungültiger Personenname: '${opts.person}'` }
  }
  const remote = (opts.remote || 'origin').trim()
  if (!/^[A-Za-z0-9._-]+$/.test(remote)) {
    return { ok: false, error: `Ungültiger Git-Remote: '${remote}'` }
  }

  return serializedWrite(async () => {
    const beadsDir = join(opts.repoRoot, '.beads')
    const sharedFile = join(beadsDir, 'board-shared.json')

    // Guard 1: never overwrite a board that is already joined to the shared board.
    if (existsSync(sharedFile)) {
      return {
        ok: false,
        error: 'Dieses Board ist bereits mit dem gemeinsamen GitHub-Board verbunden (.beads/board-shared.json existiert). Kein Wechsel nötig — nutze einfach „⇅ Sync“.',
      }
    }

    // Guard 2: ensure no active items are currently held on this local board.
    if (existsSync(beadsDir)) {
      const consoleRes = await runBin('board', ['console'], opts.cwd, envForSession(null), 30_000)
      if (consoleRes.exitCode === 0) {
        try {
          const parsed = JSON.parse(consoleRes.stdout) as { held?: unknown[] }
          if (Array.isArray(parsed.held) && parsed.held.length > 0) {
            return {
              ok: false,
              error: `Es werden noch ${parsed.held.length} aktive Items auf diesem Board gehalten. Bitte laufende Agents zuerst pausieren/beenden.`,
            }
          }
        } catch {}
      }
    }

    // Guard 3: verify the remote actually publishes a shared board (refs/dolt/data) before touching .beads.
    const remoteCheck = await runCmdQuick(opts.repoRoot, ['git', 'ls-remote', remote, 'refs/dolt/data'])
    if (remoteCheck.code !== 0 || !remoteCheck.stdout.includes('refs/dolt/data')) {
      return {
        ok: false,
        error: `Auf Git-Remote '${remote}' wurde kein geteiltes Board (refs/dolt/data) gefunden. Bitte zuerst SSH-Zugang und Shared-Board prüfen.`,
      }
    }

    // Stop local Dolt server if running (best-effort; embedded boards ignore this).
    await runCmdQuick(opts.repoRoot, ['bd', 'dolt', 'stop']).catch(() => ({ code: 0, stdout: '', stderr: '' }))

    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const backupPath = join(opts.repoRoot, `.beads.backup-vor-join-${stamp}`)
    let movedOld = false

    if (existsSync(beadsDir)) {
      try {
        renameSync(beadsDir, backupPath)
        movedOld = true
      } catch (err) {
        return { ok: false, error: `Konnte .beads nicht sichern: ${err instanceof Error ? err.message : String(err)}` }
      }
    }

    const rollback = () => {
      if (!movedOld) return
      try {
        if (existsSync(beadsDir)) rmSync(beadsDir, { recursive: true, force: true })
        renameSync(backupPath, beadsDir)
      } catch {}
    }

    try {
      const cfg = await runCmdQuick(opts.repoRoot, ['git', 'config', 'agents.person', cleanPerson])
      if (cfg.code !== 0) {
        rollback()
        return { ok: false, error: `git config agents.person fehlgeschlagen: ${cfg.stderr || cfg.stdout}` }
      }

      const joinRes = await runBin('board', ['join'], opts.repoRoot, undefined, 120_000)
      if (joinRes.exitCode !== 0) {
        rollback()
        return {
          ok: false,
          error: `agents board join fehlgeschlagen (altes .beads wurde wiederhergestellt): ${(joinRes.stderr || joinRes.stdout).trim()}`,
        }
      }

      const setupRes = await runBin('board', ['setup'], opts.repoRoot, undefined, 60_000)
      const combined = [joinRes.stdout.trim(), setupRes.stdout.trim()].filter(Boolean).join('\n')
      if (setupRes.exitCode !== 0) {
        return {
          ok: true,
          backupPath: movedOld ? backupPath : undefined,
          output: `${combined}\nHinweis: setup meldete Exit ${setupRes.exitCode}: ${(setupRes.stderr || '').trim()}`,
        }
      }

      return {
        ok: true,
        backupPath: movedOld ? backupPath : undefined,
        output: combined,
      }
    } catch (err) {
      rollback()
      return {
        ok: false,
        error: `Unerwarteter Fehler (altes .beads wurde wiederhergestellt): ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  })
}
